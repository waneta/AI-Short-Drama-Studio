import {
  createHolodeckDraft,
  createHolodeckPrompt,
} from './vendor/holodeckAgent'
import { createSceneObserver } from './vendor/sceneObservation'
import { rehearsePerformance } from './vendor/performanceRehearsal'
import { builtinAssets } from './vendor/assetLibrary'
import type { SceneAsset } from './vendor/sceneDocument'
import type SceneStudio from './vendor/sceneStudio.vue'

type Generate = NonNullable<
  InstanceType<typeof SceneStudio>['$props']['generateAi']
>
type Chat = typeof import('../../src/services/ai/client').callLLM
declare global {
  interface Window {
    juliuChat: Chat
  }
}
export function sceneDirector(
  loadModel: (asset: SceneAsset) => Promise<ArrayBuffer>,
  prepareAsset: (asset: SceneAsset, signal: AbortSignal) => Promise<SceneAsset>,
  stageGeometry: () => ReturnType<
    InstanceType<typeof SceneStudio>['stageProbe']
  >,
): Generate {
  return async (input) => {
    const observer = createSceneObserver(loadModel, input.signal)
    try {
      const draft = createHolodeckDraft({
        document: input.document,
        assets: [
          ...new Map(
            [...builtinAssets, ...input.assets].map((a) => [a.id, a]),
          ).values(),
        ],
        selectedId: input.selectedId,
        anchor: input.anchor,
        performanceOnly: input.performanceOnly,
        lifeGroupId: input.lifeGroupId,
        performanceClipId: input.performanceClipId,
        stageGeometry,
        observe: observer.observe,
        inspect: observer.inspect,
        rehearse: (doc, params, signal) =>
          rehearsePerformance(doc, loadModel, {
            ...params,
            signal: signal || input.signal,
            terrainObstacles: input.terrainObstacles,
          }),
        onPreviewDocument: input.onPreviewDocument,
      })
      const tools = draft.agentTools.map(
        ({ name, description, parameters }) => ({
          type: 'function' as const,
          function: { name, description, parameters },
        }),
      )
      const text = [
        input.prompt,
        ...(input.documents || []).map((d) => d.name + '\n' + d.text),
      ].join('\n')
      const messages: Parameters<Chat>[0]['messages'] = [
        {
          role: 'system',
          content: [
            createHolodeckPrompt(
              'scene',
              input.lifeGroupId,
              input.performanceOnly,
            ),
            input.historySummary,
          ]
            .filter(Boolean)
            .join('\n'),
        },
        ...(input.history || []).map(({ role, content }) => ({
          role,
          content,
        })),
        {
          role: 'user',
          content: input.images?.length
            ? [
                { type: 'text', text },
                ...input.images.map((i) => ({
                  type: 'image_url' as const,
                  image_url: { url: i.dataUrl },
                })),
              ]
            : text,
        },
      ]
      for (let turn = 0; turn < 24; turn++) {
        input.signal.throwIfAborted()
        const steering = input.takeSteering?.() || []
        if (steering.length) {
          messages.push({
            role: 'user',
            content: steering.map((s) => s.text).join('\n'),
          })
          input.onProgress({ type: 'steered', ids: steering.map((s) => s.id) })
        }
        const response = await window.juliuChat({
          messages,
          tools,
          toolChat: true,
          signal: input.signal,
        })
        const evidence: { type: 'image_url'; image_url: { url: string } }[] = []
        const calls = response.toolCalls || []
        if (!calls.length) {
          if (!draft.changed) {
            return {
              document: input.document,
              summary: response.content,
              changed: false,
            }
          }
          await draft.finalize(input.signal)
          const document = draft.getResult()
          const prepared = new Map<string, SceneAsset>()
          for (const object of document.objects) {
            input.signal.throwIfAborted()
            const asset = object.asset
            object.asset =
              prepared.get(asset.id) ??
              (await prepareAsset(asset, input.signal))
            prepared.set(asset.id, object.asset)
          }
          return {
            document,
            summary: response.content,
            changed: true,
          }
        }
        messages.push({
          role: 'assistant',
          content: response.content,
          tool_calls: calls,
          reasoning_content: response.reasoningContent,
        })
        for (const call of calls) {
          const name = call.function.name,
            tool = draft.agentTools.find((t) => t.name === name)
          input.onStatus(name)
          let content: string,
            images: { type: 'image_url'; image_url: { url: string } }[] = []
          try {
            if (!tool) throw Error('未知片场工具')
            const value = await tool.execute(
              JSON.parse(call.function.arguments),
              input.signal,
            )
            const parts = (
              value as {
                content?: {
                  type: string
                  data?: string
                  mimeType?: string
                  text?: string
                }[]
              }
            )?.content
            if (Array.isArray(parts)) {
              content = parts
                .filter((p) => p.type === 'text')
                .map((p) => p.text)
                .join('\n')
              images = parts
                .filter((p) => p.type === 'image')
                .map((p) => ({
                  type: 'image_url',
                  image_url: { url: `data:${p.mimeType};base64,${p.data}` },
                }))
            } else content = JSON.stringify(value) ?? '完成'
          } catch (error) {
            input.signal.throwIfAborted()
            content = String(error)
          }
          messages.push({ role: 'tool', tool_call_id: call.id, content })
          evidence.push(...images)
        }
        if (evidence.length)
          messages.push({ role: 'user', content: evidence.splice(0) })
      }
      throw Error('本轮达到工具调用上限，请缩小场景修改范围')
    } finally {
      observer.dispose()
    }
  }
}
