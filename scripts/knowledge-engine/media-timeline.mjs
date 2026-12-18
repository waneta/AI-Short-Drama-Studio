import {parseArgs} from 'node:util'
import {ocrSamples,recognizeInputs,recognizeSpeech,searchMediaText} from './media-recognition.mjs'
import {createHash,randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {lstat,mkdir,readFile,rename,writeFile} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'

async function command(program,args,stream='stdout',consume){
  let captured=''
  let errorOutput=''
  const child=spawn(program,args,{stdio:['ignore','pipe','pipe']})
  const done=new Promise((resolve,reject)=>{
    child.once('error',reject)
    child.once('close',code=>code===0?resolve():reject(Error(program+' failed with exit '+code+' '+errorOutput)))
  })
  child[stream==='stdout'?'stderr':'stdout'].on('data',chunk=>{
    if(stream==='stdout'&&errorOutput.length<1024)errorOutput+=chunk.toString().slice(0,1024-errorOutput.length)
  })
  const lines=createInterface({input:child[stream],crlfDelay:Infinity})
  const read=(async()=>{
    for await(const line of lines){
      if(consume)consume(line)
      else {
        captured+=line+'\n'
        if(captured.length>1024*1024)throw Error(program+' returned more metadata than expected')
      }
    }
  })()
  try{await Promise.all([read,done])}
  catch(error){child.kill('SIGTERM');throw error}
  return captured
}

const sha256=v=>createHash('sha256').update(v).digest('hex')
async function digest(input){
  const stat=await lstat(input)
  if(!stat.isFile()||stat.isSymbolicLink())throw Error('Input must be a regular local file')
  const hash=createHash('sha256')
  for await(const block of createReadStream(input))hash.update(block)
  const after=await lstat(input)
  if(stat.ino!==after.ino||stat.size!==after.size||stat.mtimeMs!==after.mtimeMs||stat.ctimeMs!==after.ctimeMs)
    throw Error('Media changed while hashing')
  return {sha256:hash.digest('hex'),bytes:stat.size}
}

function addTime(values,text){
  if(!text?.trim())return
  const point=Number(text)
  if(Number.isFinite(point)&&point>=0)values.add(point)
}

const subtitleCodecs=new Set(['ass','ssa','subrip','mov_text','webvtt','text'])
function cueTime(text){
  const parts=text.split(':').map(Number)
  return parts.reduce((sum,value)=>sum*60+value,0)
}
async function subtitleTrack(input,stream){
  if(!subtitleCodecs.has(stream.codec_name))return {stream:stream.index,codec:stream.codec_name,status:'requires-ocr'}
  const cues=[]
  let cue
  function finish(){
    if(cue?.text.length)cues.push({start:cue.start,end:cue.end,text:cue.text.join('\n')})
    cue=undefined
  }
  await command('ffmpeg',['-hide_banner','-nostdin','-v','error','-protocol_whitelist','file','-i',input,
    '-map','0:'+stream.index,'-f','webvtt','pipe:1'],'stdout',line=>{
    const times=line.match(/^(\d{2,}:\d{2}(?::\d{2})?\.\d{3}) --> (\d{2,}:\d{2}(?::\d{2})?\.\d{3})(?: |$)/)
    if(times&&!cue){
      const start=cueTime(times[1]),end=cueTime(times[2])
      if(Number.isFinite(start)&&end>start)cue={start,end,text:[]}
    }else if(!line.trim())finish()
    else if(cue)cue.text.push(line)
  })
  finish()
  return {stream:stream.index,codec:stream.codec_name,status:'extracted',cues}
}

export async function probeTimeline(input,output,sceneThreshold=.35,options={}){
  assert.ok(input&&output&&Number.isFinite(sceneThreshold)&&sceneThreshold>0&&sceneThreshold<1)
  const original=path.resolve(input)
  const identity=await lstat(original)
  const metadata=await digest(original)
  async function assertSource(){
    const current=await lstat(original)
    if(current.dev!==identity.dev||current.ino!==identity.ino||current.size!==identity.size||
      current.mtimeMs!==identity.mtimeMs||current.ctimeMs!==identity.ctimeMs)throw Error('Media changed while it was being analyzed')
  }
  await assertSource()
  const versions=await Promise.all([
    command('ffprobe',['-version']),
    command('ffmpeg',['-version']),
  ])
  const recognition=await recognizeInputs(options)
  const inputs={format:3,...metadata,sceneThreshold,tools:versions.map(lines=>lines.split('\n')[0]),
    ...(Object.keys(recognition).length?{recognition}:{})}
  const run=sha256(JSON.stringify(inputs))
  const folder=path.join(path.resolve(output),run)
  await mkdir(folder,{recursive:true,mode:0o700})
  const stages={}
  const reuse=[]
  async function stage(name,job){
    const file=path.join(folder,name+'.json')
    try{
      const old=JSON.parse(await readFile(file,'utf8'))
      if(old.run!==run||old.stage!==name)throw Error('Cached media stage does not match input fingerprint')
      stages[name]=old.value
      reuse.push(name)
    }catch(error){
      if(error.code!=='ENOENT')throw error
      const value=await job()
      await assertSource()
      const temporary=path.join(folder,'.'+randomUUID()+'.tmp')
      await writeFile(temporary,JSON.stringify({run,stage:name,value})+'\n',{flag:'wx',mode:0o600})
      await rename(temporary,file)
      stages[name]=value
    }
  }
  const start=performance.now()
  await stage('streams',async()=>JSON.parse(await command('ffprobe',[
    '-v','error','-show_entries','format=duration:stream=index,codec_name,codec_type,time_base,avg_frame_rate,r_frame_rate',
    '-of','json','-protocol_whitelist','file','-i',original,
  ])))
  const streams=stages.streams.streams
  if(streams.some(s=>s.codec_type==='video')){
    await stage('keyframes',async()=>{
      const frames=new Set()
      await command('ffprobe',['-v','error','-select_streams','v:0',
        '-show_packets','-show_entries','packet=pts_time,flags','-of','csv=p=0','-protocol_whitelist','file','-i',original],
      'stdout',line=>{
        const [pts,flags]=line.split(',')
        if(flags?.includes('K'))addTime(frames,pts)
      })
      return [...frames].sort((a,b)=>a-b)
    })
    await stage('cuts',async()=>{
      const points=new Set([0])
      await command('ffmpeg',['-hide_banner','-nostdin','-v','info','-protocol_whitelist','file','-i',original,
        '-an','-vf',`select=gt(scene\\,${sceneThreshold}),showinfo`,'-f','null','-'],
      'stderr',line=>{
        const match=line.match(/showinfo.*\bpts_time:([\d.]+)/)
        if(match)addTime(points,match[1])
      })
      return [...points].sort((a,b)=>a-b)
    })
  }
  if(streams.some(s=>s.codec_type==='audio')){
    await stage('silence',async()=>{
      const events=[]
      await command('ffmpeg',['-hide_banner','-nostdin','-v','info','-protocol_whitelist','file','-i',original,
        '-vn','-af','silencedetect=n=-45dB:d=0.35','-f','null','-'],
      'stderr',line=>{
        const event=line.match(/silencedetect.*silence_(start|end):\s*([\d.]+)/)
        if(event)events.push({kind:event[1],seconds:Number(event[2])})
      })
      return events
    })
  }
  const subtitles=streams.filter(s=>s.codec_type==='subtitle')
  if(subtitles.length)await stage('subtitles',async()=>{
    const tracks=[]
    for(const stream of subtitles)tracks.push(await subtitleTrack(original,stream))
    return tracks
  })
  if(recognition.ocr&&streams.some(stream=>stream.codec_type==='video'))
    await stage('ocr',()=>ocrSamples(original,folder,options.ocr,recognition.ocr,run,assertSource))
  if(recognition.asr&&streams.some(stream=>stream.codec_type==='audio'))
    await stage('asr',()=>recognizeSpeech(original,options.asr,recognition.asr))
  const ending=await digest(original)
  await assertSource()
  if(ending.sha256!==metadata.sha256)throw Error('Media changed while it was being analyzed')
  return {run,inputs,stages,reuse,elapsedMs:+(performance.now()-start).toFixed(2),rssKiB:process.resourceUsage().maxRSS}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {positionals,values}=parseArgs({allowPositionals:true,options:{
    'ocr-language':{type:'string'},'tessdata':{type:'string'},'ocr-bin':{type:'string'},'ocr-interval':{type:'string'},
    'asr-model-root':{type:'string'},query:{type:'string'}
  }})
  const [input,output,threshold,...extra]=positionals
  assert.ok(!extra.length)
  const options={}
  if(values['ocr-language'])options.ocr={language:values['ocr-language'],tessdata:values.tessdata,bin:values['ocr-bin'],
    interval:values['ocr-interval']===undefined?undefined:Number(values['ocr-interval'])}
  if(values['asr-model-root'])options.asr={modelRoot:path.resolve(values['asr-model-root'])}
  const result=await probeTimeline(input,output,threshold===undefined?.35:Number(threshold),options)
  if(values.query)result.matches=searchMediaText(result.stages,values.query)
  console.log(JSON.stringify(result,null,2))
}
