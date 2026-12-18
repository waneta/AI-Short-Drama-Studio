import {createHash,randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createReadStream} from 'node:fs'
import {lstat,mkdir,readFile,readdir,rename,unlink,writeFile} from 'node:fs/promises'
import path from 'node:path'

const processResult=child=>new Promise((resolve,reject)=>{
  child.once('error',reject)
  child.once('close',code=>code===0?resolve():reject(Error('Local media recognition failed with exit '+code)))
})
const ffmpegInput=['-hide_banner','-nostdin','-protocol_whitelist','file']

async function fileHash(file){
  const meta=await lstat(file)
  if(!meta.isFile()||meta.isSymbolicLink())throw Error('Recognition weights must use regular local files')
  const sha=createHash('sha256')
  for await(const buffer of createReadStream(file))sha.update(buffer)
  return sha.digest('hex')
}
async function atomicSave(file,data){
  const temporary=file+'.'+randomUUID()+'.tmp'
  try{
    await writeFile(temporary,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600})
    await rename(temporary,file)
  }finally{await unlink(temporary).catch(()=>{})}
}
async function output(program,args,input){
  const child=spawn(program,args,{stdio:[input?'pipe':'ignore','pipe','ignore']})
  const completed=processResult(child)
  if(input){
    child.stdin.on('error',()=>{})
    child.stdin.end(input)
  }
  const chunks=[]
  let size=0
  const reading=(async ()=>{
    for await(const chunk of child.stdout){
      size+=chunk.length
      if(size>2*1024*1024)throw Error('A media recognition result exceeded the metadata limit')
      chunks.push(chunk)
    }
  })()
  try{await Promise.all([completed,reading])}
  catch(error){child.kill();throw error}
  return Buffer.concat(chunks).toString('utf8')
}

export async function recognizeInputs(options={}){
  const fingerprint={}
  if(options.ocr){
    const {language,tessdata,interval=2,bin='tesseract'}=options.ocr
    if(typeof language!=='string'||!/^[\w]+(?:\+[\w]+)*$/.test(language)||!tessdata||
      !Number.isFinite(interval)||interval<.25||interval>600)throw Error('Provide local OCR languages, model directory and sampling interval')
    const version=(await output(bin,['--version'])).split('\n')[0]
    const weights=await Promise.all(language.split('+').map(async lang=>[lang,await fileHash(path.join(tessdata,lang+'.traineddata'))]))
    fingerprint.ocr={language,weights,version,interval,width:1280,height:720,segmentation:11}
  }
  if(options.asr){
    const root=options.asr.modelRoot
    if(!root)throw Error('Provide a local PocketSphinx model directory')
    const fields=['cmudict-en-us.dict','en-us.lm.bin',
      ...(await readdir(path.join(root,'en-us'))).filter(name=>name!=='README').sort().map(name=>'en-us/'+name)]
    const weights=await Promise.all(fields.map(async name=>[name,await fileHash(path.join(root,name))]))
    fingerprint.asr={engine:'PocketSphinx',weights,rate:16000,padSeconds:1.2}
  }
  return fingerprint
}

function readOcr(result,timestamp){
  const entries=[]
  for(const line of result.split(/\r?\n/).slice(1)){
    const cells=line.split('\t')
    if(cells.length<12||cells[0]!=='5')continue
    const [x,y,width,height,confidence]=cells.slice(6,11).map(Number)
    const text=cells.slice(11).join(' ').trim()
    if(text&&[x,y,width,height,confidence].every(Number.isFinite)&&confidence>=0)
      entries.push({text,confidence,x,y,width,height})
  }
  return {timestamp,text:entries.map(entry=>entry.text).join(' '),words:entries}
}

export async function ocrSamples(input,folder,options,fingerprint,run,assertSource){
  const {width,height,interval,language,segmentation}=fingerprint
  const bin=options.bin||'tesseract',checkpoints=path.join(folder,'ocr-frames')
  await mkdir(checkpoints,{recursive:true,mode:0o700})
  const completion=path.join(checkpoints,'complete.json')
  let complete
  try{complete=JSON.parse(await readFile(completion,'utf8'))}
  catch(error){if(error.code!=='ENOENT')throw error}

  async function checkpoint(index){
    const file=path.join(checkpoints,index+'.json')
    let saved
    try{saved=JSON.parse(await readFile(file,'utf8'))}
    catch(error){if(error.code!=='ENOENT')throw error;return undefined}
    if(saved.run!==run||saved.value?.timestamp!==index*interval)throw Error('OCR checkpoint does not match this media')
    return saved.value
  }

  // The marker is written after FFmpeg exits successfully. A missing frame
  // falls back to decoding, including for checkpoints made by older versions.
  if(complete){
    if(complete.run!==run||!Number.isSafeInteger(complete.frames)||complete.frames<0)
      throw Error('OCR completion marker does not match this media')
    const samples=[]
    for(let index=0;index<complete.frames;index++){
      const saved=await checkpoint(index)
      if(!saved)break
      samples.push(saved)
    }
    if(samples.length===complete.frames)return {samples,reused:samples.length,decodedFrames:0}
  }

  const filters=`setpts=PTS-STARTPTS,fps=1/${interval}:start_time=0:eof_action=pass,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`
  const ffmpeg=spawn('ffmpeg',[...ffmpegInput,'-loglevel','error','-i',input,
    '-map','0:v:0','-vf',filters,'-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
  {stdio:['ignore','pipe','ignore']})
  const completed=processResult(ffmpeg)
  const header=Buffer.from(`P6\n${width} ${height}\n255\n`)
  const frame=Buffer.alloc(width*height*3)
  const samples=[]
  let buffered=0,reused=0
  async function recognize(index){
    const timestamp=index*interval,file=path.join(checkpoints,index+'.json')
    const saved=await checkpoint(index)
    if(saved){
      reused++
      return saved
    }
    const result=await output(bin,['stdin','stdout','--tessdata-dir',options.tessdata,
      '-l',language,'--psm',String(segmentation),'tsv'],Buffer.concat([header,frame]))
    const value=readOcr(result,timestamp)
    await assertSource()
    await atomicSave(file,{run,value})
    return value
  }
  const reading=(async ()=>{
    for await(const chunk of ffmpeg.stdout){
      for(let offset=0;offset<chunk.length;){
        const bytes=Math.min(frame.length-buffered,chunk.length-offset)
        chunk.copy(frame,buffered,offset,offset+bytes)
        buffered+=bytes
        offset+=bytes
        if(buffered===frame.length){
          samples.push(await recognize(samples.length))
          buffered=0
        }
      }
    }
    if(buffered)throw Error('FFmpeg returned a partial OCR frame')
  })()
  try{await Promise.all([completed,reading])}
  catch(error){ffmpeg.kill();throw error}
  await assertSource()
  await atomicSave(completion,{run,frames:samples.length})
  return {samples,reused,decodedFrames:samples.length}
}

export async function recognizeSpeech(input,options,fingerprint){
  const segments=[]
  let timestamp
  const filter=`aresample=${fingerprint.rate},asetpts=PTS-STARTPTS,apad=pad_dur=${fingerprint.padSeconds},`+
    'asr=hmm=en-us:dict=cmudict-en-us.dict:lm=en-us.lm.bin,ametadata=mode=print:key=lavfi.asr.text'
  const child=spawn('ffmpeg',[...ffmpegInput,'-loglevel','info','-i',input,'-map','0:a:0',
    '-af',filter,'-f','null','-'],{cwd:options.modelRoot,stdio:['ignore','ignore','pipe']})
  const done=processResult(child)
  const {createInterface}=await import('node:readline')
  const reading=(async ()=>{
    for await(const line of createInterface({input:child.stderr,crlfDelay:Infinity})){
      const frame=line.match(/\[Parsed_ametadata_\d+ .*?\].*?pts_time:([\d.]+)/)
      if(frame)timestamp=Number(frame[1])
      const text=line.match(/\[Parsed_ametadata_\d+ .*?\] lavfi\.asr\.text=(.+)$/)?.[1].trim()
      if(text&&Number.isFinite(timestamp)){segments.push({recognizedAt:timestamp,text});timestamp=undefined}
    }
  })()
  try{await Promise.all([done,reading])}
  catch(error){child.kill();throw error}
  return {segments}
}

export function searchMediaText(stages,query,from=0,to=Infinity){
  const normalized=(text)=>text.normalize('NFKC').toLowerCase().replace(/\s+/g,'')
  const wanted=typeof query==='string'?normalized(query):''
  if(!wanted||!Number.isFinite(from)||from<0||to<from)return []
  const out=[]
  function add(kind,text,start,end){
    if(start>=from&&end<=to&&normalized(text).includes(wanted))out.push({kind,text,start,end})
  }
  for(const track of stages.subtitles||[])for(const cue of track.cues||[])add('subtitle',cue.text,cue.start,cue.end)
  for(const row of stages.ocr?.samples||[])add('ocr',row.text,row.timestamp,row.timestamp)
  for(const row of stages.asr?.segments||[])add('asr',row.text,row.recognizedAt,row.recognizedAt)
  return out.sort((a,b)=>a.start-b.start||a.end-b.end)
}
