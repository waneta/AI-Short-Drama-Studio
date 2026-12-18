import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {probeTimeline} from '../scripts/knowledge-engine/media-timeline.mjs'
const exec=promisify(execFile)
const root=await mkdtemp(path.join(tmpdir(),'mesa-media-timeline-'))
try{
  const fixture=path.join(root,'fixture.mp4')
  await exec('ffmpeg',['-hide_banner','-nostdin','-v','error','-f','lavfi','-i','color=c=red:s=160x90:r=12:d=1',
    '-f','lavfi','-i','color=c=blue:s=160x90:r=24:d=1',
    '-f','lavfi','-i','color=c=white:s=160x90:r=15:d=1',
    '-f','lavfi','-i','sine=frequency=440:duration=0.7',
    '-filter_complex','[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]apad=whole_dur=3[a]',
    '-map','[v]','-map','[a]','-c:v','libx264','-preset','veryfast','-g','12','-c:a','aac',
    '-vsync','vfr','-video_track_timescale','90000','-shortest',fixture])
  const directory=path.join(root,'results')
  const first=await probeTimeline(fixture,directory)
  const resumed=await probeTimeline(fixture,directory)
  assert.equal(first.run,resumed.run)
  assert.deepEqual(first.stages,resumed.stages)
  assert.deepEqual(new Set(resumed.reuse),new Set(['streams','keyframes','cuts','silence']))
  const {streams,cuts,keyframes,silence}=first.stages
  assert.ok(streams.streams.some(item=>item.codec_name==='h264'))
  assert.ok(streams.streams.some(item=>item.codec_name==='aac'))
  assert.ok(Math.abs(cuts[1]-1)<.1,JSON.stringify(cuts))
  assert.ok(Math.abs(cuts[2]-2)<.1,JSON.stringify(cuts))
  assert.ok(keyframes.length>=3&&keyframes[0]===0)
  assert.ok(silence.some(e=>e.kind==='start'&&Math.abs(e.seconds-.7)<.08))
  console.log(JSON.stringify({expectedCuts:[1,2],observedCuts:cuts.slice(1),keyframes,silence,inputs:first.inputs,
    coldMs:first.elapsedMs,resumedMs:resumed.elapsedMs,resumed:resumed.reuse,runnerRssKiB:first.rssKiB}))
}finally{
  await rm(root,{recursive:true,force:true})
}
