import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtemp,rm,writeFile,stat} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {probeTimeline} from '../scripts/knowledge-engine/media-timeline.mjs'

const exec=promisify(execFile)
const root=await mkdtemp(path.join(tmpdir(),'mesa-media-tracks-'))
try{
  const sub=path.join(root,'caption.srt'),file=path.join(root,'long.webm')
  const expected=[{start:1,end:2.5,text:'灯亮了。'},{start:695.125,end:696.5,text:'字幕在末段。\n第二行。\n00:01.000 → 00:02.000'}]
  await writeFile(sub,'1\n00:00:01,000 --> 00:00:02,500\n灯亮了。\n\n2\n00:11:35,125 --> 00:11:36,500\n字幕在末段。\n第二行。\n00:01.000 → 00:02.000\n')
  await exec('ffmpeg',['-hide_banner','-nostdin','-v','error','-f','lavfi','-i','color=c=black:s=64x48:r=1:d=720',
    '-f','lavfi','-i','anullsrc=channel_layout=mono:sample_rate=48000:d=720','-i',sub,
    '-map','0:v','-map','1:a','-map','2:s','-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','8',
    '-c:a','libopus','-c:s','webvtt',file])
  const output=path.join(root,'results'),first=await probeTimeline(file,output)
  const repeat=await probeTimeline(file,output)
  const {streams,subtitles}=first.stages
  assert.ok(Number(streams.format.duration)>=720)
  assert.ok(streams.streams.some(row=>row.codec_name==='vp9'))
  assert.ok(streams.streams.some(row=>row.codec_name==='opus'))
  assert.ok(first.stages.silence.some(e=>e.kind==='start'&&Math.abs(e.seconds)<.01))
  assert.equal(subtitles[0].status,'extracted')
  assert.equal(subtitles[0].cues.length,expected.length)
  const errors=expected.flatMap((row,i)=>{
    const actual=subtitles[0].cues[i]
    assert.equal(actual.text,row.text)
    return [Math.abs(actual.start-row.start),Math.abs(actual.end-row.end)]
  })
  assert.ok(Math.max(...errors)<.04,JSON.stringify(errors))
  assert.deepEqual(repeat.stages,first.stages)
  assert.deepEqual(repeat.reuse,['streams','keyframes','cuts','silence','subtitles'])
  const silent=path.join(root,'silent.mkv')
  await exec('ffmpeg',['-hide_banner','-nostdin','-v','error','-f','lavfi','-i','color=c=green:s=64x48:r=2:d=1',
    '-c:v','ffv1',silent])
  const noAudio=await probeTimeline(silent,output)
  assert.equal(noAudio.stages.silence,undefined)
  assert.equal(noAudio.stages.subtitles,undefined)
  console.log(JSON.stringify({durationSeconds:Number(streams.format.duration),bytes:(await stat(file)).size,
    video:'vp9',audio:'opus',maxSubtitleErrorMs:Math.round(Math.max(...errors)*1000),verifiedCues:expected.length,
    resumed:repeat.reuse,absentAudioAndSubtitles:true,coldMs:first.elapsedMs,warmMs:repeat.elapsedMs,rssKiB:first.rssKiB}))
}finally{await rm(root,{recursive:true,force:true})}
