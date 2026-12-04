/** Composite only explicitly requested asset sheets; preserve already opaque files byte for byte. */
export async function ensureOpaqueWhiteBackground(blob: Blob): Promise<Blob> {
  let bitmap: ImageBitmap | undefined
  let canvas: HTMLCanvasElement | undefined
  try {
    bitmap = await createImageBitmap(blob)
    canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('无法创建图片画布')
    ctx.drawImage(bitmap, 0, 0)
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let transparent = false
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] < 255) { transparent = true; break }
    }
    if (!transparent) return blob
    // Fill behind the subject so antialiased edges and translucent materials blend into white.
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas!.toBlob(result => result ? resolve(result) : reject(new Error('白底图片编码失败')), 'image/png')
    })
  } catch (error) {
    throw new Error(`图片已生成，但不透明白底处理失败：${error instanceof Error ? error.message : String(error)}。请勿直接重复提交生图请求。`)
  } finally {
    bitmap?.close()
    if (canvas) { canvas.width = 0; canvas.height = 0 }
  }
}
