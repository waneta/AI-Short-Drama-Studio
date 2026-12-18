import {
  createApp,
  defineComponent,
  h,
  nextTick,
  ref,
  shallowRef,
  watch,
} from 'vue'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import Studio from './vendor/sceneStudio.vue'
import { createSceneDocument, type SceneAsset } from './vendor/sceneDocument'
import { parseSceneDocument } from './vendor/sceneValidation'
import { resolveAssetModel } from './vendor/assetModelResolver'
import { renderModel } from './vendor/modelGeometry'
import { validateModel, downloadAsset } from './vendor/assetLibrary'
import type { StudioEventName, StudioEventInput } from './vendor/editorEvents'
import { sceneDirector } from './director'
import { sceneFiles } from './storage'

const channel = 'juliu-truman-v1'
const send = (type: string, payload: Record<string, unknown> = {}) =>
  parent.postMessage({ channel, type, ...payload }, location.origin)
const problem = (error: unknown) =>
  send('error', {
    message: error instanceof Error ? error.message : String(error),
  })
let opening = false
let action: ((type: string, script?: string) => Promise<void>) | undefined
window.addEventListener('message', async (e) => {
  if (
    parent === window ||
    e.source !== parent ||
    e.origin !== location.origin ||
    e.data?.channel !== channel
  )
    return
  try {
    if (e.data.type !== 'open') {
      await action?.(e.data.type, e.data.script)
      return
    }
    if (opening) return
    opening = true
    const files = sceneFiles(e.data.project, e.data.node),
      saved = await files.read('scene.json')
    const doc = shallowRef(
        saved === null ? createSceneDocument() : parseSceneDocument(saved),
      ),
      studio = shallowRef<InstanceType<typeof Studio>>(),
      status = ref('')
    const lifetime = new AbortController()
    window.addEventListener('pagehide', () => lifetime.abort(), { once: true })
    const loadModel = async (asset: SceneAsset) => {
      if (asset.path) return files.loadModel(asset.path)
      const model = resolveAssetModel(asset)
      return model
        ? (await renderModel(model, lifetime.signal)).arrayBuffer()
        : downloadAsset(asset, lifetime.signal)
    }
    async function importModel(file: File, signal: AbortSignal) {
      if (!/\.glb$/i.test(file.name) || file.size > 50 * 1024 ** 2)
        throw Error('请选择 50 MB 以内的 GLB 文件')
      validateModel(await file.arrayBuffer())
      signal.throwIfAborted()
      return {
        id: crypto.randomUUID(),
        name: file.name.slice(0, -4).slice(0, 160) || '模型',
        category: '本地',
        kind: 'model' as const,
        path: await files.putModel(file),
        bytes: file.size,
      }
    }
    async function prepareAsset(asset: SceneAsset, signal: AbortSignal) {
      if (asset.path || asset.kind === 'primitive') return { ...asset }
      if (resolveAssetModel(asset)) return { ...asset, normalize: false }
      const bytes = await downloadAsset(asset, signal)
      validateModel(bytes)
      signal.throwIfAborted()
      const { url, ...local } = asset
      return {
        ...local,
        path: await files.putModel(new Blob([bytes])),
        bytes: bytes.byteLength,
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    async function persist() {
      await files.write('scene.json', parseSceneDocument(doc.value))
      status.value = '已保存到Mesa项目'
      return true
    }
    async function save() {
      studio.value?.flushView()
      await nextTick()
      clearTimeout(timer)
      return persist()
    }
    watch(doc, () => {
      clearTimeout(timer)
      timer = setTimeout(() => void persist().catch(problem), 700)
    })
    const close = async () => {
      await save()
      send('closed')
    }
    const model = {
      providerId: 'juliu',
      providerLabel: 'Mesa',
      modelId: 'project',
      label: 'Mesa当前文本模型',
    }
    const props = {
      loadModel,
      prepareAsset,
      importModel,
      aiModels: [model],
      generateAi: sceneDirector(loadModel, prepareAsset, () =>
        studio.value?.stageProbe(),
      ),
      saveAi: save,
      generateText: async (i: {
        systemPrompt: string
        prompt: string
        signal: AbortSignal
      }) =>
        (
          await window.juliuChat({
            messages: [
              { role: 'system', content: i.systemPrompt },
              { role: 'user', content: i.prompt },
            ],
            signal: i.signal,
          })
        ).content,
      conversationStore: {
        load: () => files.read('chat.json'),
        save: (v: unknown) => files.write('chat.json', v),
      },
      onSave: () => void save().catch(problem),
      onClose: () => void close().catch(problem),
    }
    createApp(
      defineComponent(
        () => () =>
          h(Studio, {
            ...props,
            ref: studio,
            modelValue: doc.value,
            statusMessage: status.value,
            'onUpdate:modelValue': (value) => {
              doc.value = value
            },
          }),
      ),
    )
      .use(ElementPlus)
      .mount('#app')
    await nextTick()
    await studio.value!.hostReady()
    const run = <Name extends StudioEventName>(
      name: Name,
      args: StudioEventInput<Name>,
    ) => studio.value!.runHostEvent(name, args)
    const format = e.data.ratio === '21:9' ? '2.39:1' : e.data.ratio
    if (saved === null && ['9:16', '4:3', '2.39:1'].includes(format))
      await run('editorCameras', { action: 'format', format })
    action = async (type, script) => {
      if (type === 'saveClose') {
        await close()
        return
      }
      if (type === 'script') {
        await run('editorPrevisScript', { script: script || '' })
        await save()
        send('done', { message: '已按剧本生成白模预演并保存' })
        return
      }
      if (!['view', 'overview', 'frames'].includes(type)) return
      await save()
      const result =
        type === 'view'
          ? await run('editorCapture', { width: 1280 })
          : await run('editorExport', {
              items: [type === 'frames' ? 'frames' : 'overview'],
              to: 'files',
              longEdge: 1280,
            })
      const images = (result.files || []).flatMap(({ file }) => {
        const match = /^第(\d+)镜-分镜图\.jpg$/.exec(file.name)
        if (
          (type === 'frames' && !match) ||
          (type === 'overview' && !file.name.startsWith('场景微缩图'))
        )
          return []
        return [{ shot: match ? Number(match[1]) : 0, blob: file }]
      })
      if (!images.length)
        throw Error('请先在时间轴排好镜头，或使用「取当前视角为场景草图」')
      send('images', { images, kind: type })
    }
    send('ready')
  } catch (error) {
    problem(error)
  }
})
if (parent !== window) send('hello')
