import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtemp,rm,readdir} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {probeTimeline} from '../scripts/knowledge-engine/media-timeline.mjs'
import {searchMediaText} from '../scripts/knowledge-engine/media-recognition.mjs'

const exec=promisify(execFile)
const root=await mkdtemp(path.join(tmpdir(),'mesa-media-recognition-'))
const tessdata=process.env.MESA_TEST_TESSDATA
const speech=process.env.MESA_TEST_ASR_ROOT||'/usr/share/pocketsphinx/model/en-us'
const font=process.env.MESA_TEST_OCR_FONT||'/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
const words=text=>text.toLowerCase().match(/[a-z]+/g)||[]
function errors(expected,actual){
  let row=Array.from({length:actual.length+1},(_,i)=>i)
  for(const [i,word] of expected.entries()){
    const formerly=row
    row=[i+1]
    for(const [j,value] of actual.entries())
      row.push(Math.min(row[j]+1,formerly[j+1]+1,formerly[j]+Number(word!==value)))
  }
  return row.at(-1)
}
try{
  assert.ok(tessdata,'Set MESA_TEST_TESSDATA to a local directory with eng and chi_sim data')
  const input=path.join(root,'caption.mov'),output=path.join(root,'result')
  const statement='the lighthouse is blue and the ship is coming home'
  const filter=`drawtext=fontfile=${font}:text='港口灯光 中国字幕':fontsize=38:fontcolor=black:x=(w-tw)/2:y=(h-th)/2:enable='between(t,1,3)'`
  await exec('ffmpeg',['-hide_banner','-nostdin','-v','error','-f','lavfi','-i','color=c=white:s=640x360:r=8:d=5',
    '-f','lavfi','-i',`flite=text='${statement}':voice=slt`,'-vf',filter,'-af','adelay=500:all=1,apad=whole_dur=5',
    '-c:v','libx264','-threads','2','-c:a','pcm_s16le','-t','5',input])
  const options={ocr:{language:'chi_sim',tessdata,bin:process.env.MESA_TEST_TESSERACT,interval:1},
    asr:{modelRoot:speech}}
  const first=await probeTimeline(input,output,.35,options)
  const {ocr,asr}=first.stages
  assert.equal(ocr.samples.length,5)
  assert.equal(ocr.decodedFrames,5)
  const matches=searchMediaText(first.stages,'港口灯光')
  assert.ok(matches.length>0,JSON.stringify(ocr.samples.map(row=>row.text)))
  assert.ok(matches.every(row=>row.start>=1&&row.start<=3))
  assert.deepEqual(searchMediaText(first.stages,'港口灯光',3.1,4),[])
  assert.ok(ocr.samples.flatMap(row=>row.words).some(word=>word.confidence>0&&word.width>0))
  const transcript=asr.segments.map(row=>row.text).join(' ')
  assert.ok(words(transcript).includes('lighthouse'),transcript)
  assert.ok(asr.segments.every(row=>row.recognizedAt>=.5&&row.recognizedAt<=5.5))
  // A missing summary should reuse every per-frame checkpoint.
  const prior=await readdir(output)
  assert.deepEqual(prior,[first.run])
  const summary=path.join(output,first.run,'ocr.json')
  await rm(summary)
  const resumed=await probeTimeline(input,output,.35,options)
  assert.equal(resumed.run,first.run)
  assert.equal(resumed.stages.ocr.reused,ocr.samples.length)
  assert.deepEqual(resumed.stages.ocr.samples,ocr.samples)
  assert.equal(resumed.stages.ocr.decodedFrames,0)
  assert.ok(resumed.reuse.includes('asr'))
  await rm(summary)
  await rm(path.join(output,first.run,'ocr-frames','1.json'))
  const repaired=await probeTimeline(input,output,.35,options)
  assert.equal(repaired.stages.ocr.reused,4)
  assert.equal(repaired.stages.ocr.decodedFrames,5)
  assert.deepEqual(repaired.stages.ocr.samples,ocr.samples)
  console.log(JSON.stringify({status:'success',videoSeconds:5,ocrSamples:ocr.samples.length,
    burnedInCaption:'港口灯光',ocrHits:matches.map(row=>row.start),ocrResumedFrames:resumed.stages.ocr.reused,
    language:'en-US',referenceWords:words(statement).length,wordErrors:errors(words(statement),words(transcript)),
    recognizedSegments:asr.segments.map(row=>row.recognizedAt),asrResumed:true,
    coldMs:first.elapsedMs,resumeMs:resumed.elapsedMs,repairedMs:repaired.elapsedMs,
    fullResumeDecodedFrames:resumed.stages.ocr.decodedFrames,partialResumeReusedFrames:repaired.stages.ocr.reused,paidCalls:0}))
}finally{
  await rm(root,{recursive:true,force:true})
}
