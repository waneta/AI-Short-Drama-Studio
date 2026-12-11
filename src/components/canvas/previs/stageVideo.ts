import { createStageRenderer, frameDimensions } from './stageRenderer.mjs'
import type { PrevisStage, StageCamera, StageObject } from '@/types/previs'

export async function recordStage(
  environment: PrevisStage['environment'],
  getFrame: (time: number) => { objects: StageObject[]; camera: StageCamera },
  ratio: number,
  duration: number,
  fps: number,
  onProgress: (progress: number) => void
) {
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
    throw new Error('当前浏览器无法录制白模动画。')
  }
  const canvas = document.createElement('canvas')
  const noop = () => {}
  const renderer = createStageRenderer(canvas, noop, noop, noop, false)
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let animation = 0
  let timeout = 0
  const draw = (time: number) => {
    const frame = getFrame(time)
    renderer.setView(frame.camera.view, false)
    renderer.update(frame.objects, frame.camera, '', false, { guides: false })
    onProgress(time / duration)
  }
  try {
    renderer.resize(...frameDimensions(ratio, 1280))
    renderer.setEnvironment(environment)
    draw(0)
    stream = canvas.captureStream(fps)
    const mimeType = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm']
      .find((type) => MediaRecorder.isTypeSupported(type))
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000 })
    const capture = recorder
    const blob = await new Promise<Blob>((resolve, reject) => {
      const chunks: Blob[] = []
      capture.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
      capture.onerror = () => reject(new Error('浏览器录制失败。'))
      capture.onstop = () => {
        const result = new Blob(chunks, { type: capture.mimeType })
        if (result.size) resolve(result)
        else reject(new Error('浏览器未录制到动画帧。'))
      }
      timeout = window.setTimeout(() => reject(new Error('录制超时，请让导演台保持在前台后重试。')), (duration + 10) * 1000)
      const start = performance.now()
      let last = -1
      function next(now: number) {
        const time = Math.max(0, (now - start) / 1000)
        const frame = Math.min(Math.round(duration * fps), Math.floor(time * fps))
        try {
          if (frame !== last) draw(frame / fps)
        } catch (error) {
          reject(error)
          return
        }
        last = frame
        if (time < duration + 1 / fps) animation = requestAnimationFrame(next)
        else if (capture.state === 'recording') capture.stop()
      }
      capture.start()
      animation = requestAnimationFrame(next)
    })
    return { blob, extension: blob.type.startsWith('video/mp4') ? 'mp4' : 'webm' }
  } finally {
    cancelAnimationFrame(animation)
    window.clearTimeout(timeout)
    if (recorder?.state === 'recording') recorder.stop()
    for (const track of stream?.getTracks() ?? []) track.stop()
    renderer.dispose()
  }
}
