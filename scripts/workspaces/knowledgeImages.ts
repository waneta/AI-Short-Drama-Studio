/** Optional loopback vision embeddings. The client cannot choose a server or any file path. */
export async function knowledgeImages(input: { text?: string; image?: string; status?: boolean }) {
  const endpoint = process.env.MESA_KB_IMAGE_URL?.trim()
  const model = process.env.MESA_KB_IMAGE_MODEL?.trim()
  if (!endpoint || !model) {
    if (input.status) return { model: '' }
    throw Error('未配置本地多模态模型，请使用构图检索')
  }
  const url = new URL(endpoint)
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || !url.pathname.endsWith('/embeddings')) {
    throw Error('多模态模型仅支持本机 embeddings 地址')
  }
  if (input.status) return { model }
  const content = []
  if (typeof input.text === 'string' && input.text.trim()) {
    content.push({ type: 'text', text: input.text.slice(0, 2000) })
  }
  if (typeof input.image === 'string' && input.image.length < 1500000 &&
      /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(input.image)) {
    content.push({ type: 'image_url', image_url: { url: input.image } })
  }
  if (!content.length) throw Error('缺少查询文字或图片')
  const response = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
    body: JSON.stringify({ model, messages: [{ role: 'user', content }], encoding_format: 'float' }),
    signal: AbortSignal.timeout(45000)
  })
  if (!response.ok) throw Error('本地多模态模型调用失败 HTTP ' + response.status)
  const json = await response.json() as { data?: { embedding?: number[] }[] }
  const vector = json?.data?.[0]?.embedding
  if (!Array.isArray(vector) || !vector.length || vector.length > 32768 || !vector.every(Number.isFinite)) {
    throw Error('多模态模型返回无效向量')
  }
  return { model, vector }
}
