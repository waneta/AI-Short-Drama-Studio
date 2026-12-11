export function sceneFiles(project: string, node: string) {
  const revisions = new Map<string, string>()
  async function request(file: string, init: RequestInit = {}) {
    const url =
      '/__juliu-workspace/previs?' +
      new URLSearchParams({ project, node, file })
    const response = await fetch(url, {
      ...init,
      headers: { 'x-juliu-workspace': '1', ...init.headers },
    })
    if (!response.ok)
      throw Error(
        (await response.json().catch(() => ({}))).error ||
          `片场存取失败 (${response.status})`,
      )
    const tag = response.headers.get('etag')
    if (tag) revisions.set(file, tag)
    return response
  }
  let writes = Promise.resolve()
  return {
    async read(file: string) {
      return (await request(file)).json()
    },
    write(file: string, value: unknown) {
      const json = JSON.stringify(value)
      const task = writes.then(async () => {
        await request(file, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'If-Match': revisions.get(file) || '',
          },
          body: json,
        })
      })
      writes = task.catch(() => {})
      return task
    },
    async loadModel(path: string) {
      return (await request(path.split('/').at(-1)!)).arrayBuffer()
    },
    async putModel(blob: Blob) {
      const id = crypto.randomUUID() + '.glb'
      await request(id, { method: 'PUT', body: blob })
      return 'assets/' + id
    },
  }
}
