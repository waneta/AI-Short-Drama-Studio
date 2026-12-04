import { namedModelGroups, type NamedEndpoint, useSettingsStore } from '@/stores'
import { comfyImageModelOption } from '@/services/ai/comfyImageWorkflow'
import { comfyImageReferenceIssue } from '@/services/ai/comfyImageReference'
import type { CanvasNode, Project, Subject } from '@/types'
import { isNodeRunning } from './jobs'
import { resolvedCanvasReferenceAssetIds } from './references'
import { collectShotRefIds, collectShotBoardRefIds, collectShotKeyframeRefIds } from '@/utils/consistency'
import { videoRequiresStoryboard } from '@/utils/storyboardGate'
import { imageModelCapabilities } from '@/services/ai/imageModelCapabilities'
import { IMAGE_NODE_TYPES, nodeImageResolution } from './nodeGeneration'

export function selectableImageModels(profile: NamedEndpoint) {
  const [{ models }] = namedModelGroups([profile])
  // A native Comfy workflow fixes its checkpoint, regardless of saved API aliases.
  return models.some(model => comfyImageModelOption(profile, model) !== model) ? models.slice(0, 1) : models
}

function subjectReferenceCount(project: Project, subject?: Subject) {
  return (subject?.referenceAssetIds?.length || 0) + (subject && (subject.fromReference || subject.kind === 'other')
    ? project.script?.referenceAssetIds?.length || 0 : 0)
}

export function supportsImageModel(node: CanvasNode) {
  return IMAGE_NODE_TYPES.includes(node.type)
}

export function imageReferenceCount(project: Project, node: CanvasNode): number | undefined {
  if (node.type === 'imageGen') return resolvedCanvasReferenceAssetIds(project, node).length
  if (node.type === 'subject') {
    const subject = project.subjects?.find(s => s.id === node.data.subjectId)
    return subject && subjectReferenceCount(project, subject)
  }
  if (node.type === 'prop') {
    const prop = project.props?.find(p => p.id === node.data.propId)
    return prop && (prop.referenceAssetIds?.length || 0)
  }
  if (node.type === 'scene' || node.type === 'sceneProps') {
    const scene = project.scenes?.find(s => s.id === node.data.sceneId)
    if (!scene) return
    return node.type === 'sceneProps' ? (scene.propReferenceAssetIds?.length || 0) + Number(!!scene.plateAssetId)
      : scene.referenceAssetIds?.length || 0
  }
  const shot = project.shots.find(s => s.id === node.data.shotId)
  if (!shot) return
  if (node.type === 'shotBoard') return collectShotBoardRefIds(shot, project).ids.length
  if (node.type === 'shotImage') return (videoRequiresStoryboard(project) ? collectShotRefIds(shot, project) : collectShotKeyframeRefIds(shot, project)).ids.length
  if (node.type === 'shotFrames') return collectShotRefIds(shot, project).ids.length
}

export function imageNodeSettings(node: CanvasNode) {
  const { images, activeImageId, image } = useSettingsStore().config
  const profile = images.find(item => item.id === (node.data.imageProfileId || activeImageId))
  const endpoint = node.data.imageProfileId ? profile : image
  return {
    profileName: profile?.name, provider: endpoint?.provider, model: node.data.imageModel || endpoint?.model,
    inherited: !node.data.imageProfileId && !node.data.imageModel, missingProfile: !!node.data.imageProfileId && !profile
  }
}

export function resolveImageNodeModel(profileName?: string, model?: string) {
  if (!profileName && !model) throw Error('请指定图片接入名称或图片模型')
  const profiles = useSettingsStore().config.images
  let candidates = profiles
  if (profileName) {
    const name = profileName.toLowerCase()
    candidates = profiles.filter(p => p.name.toLowerCase() === name)
    if (!candidates.length) candidates = profiles.filter(p => p.provider?.toLowerCase() === name)
    // Older tool calls sometimes put the model in imageProfileName.
    if (!candidates.length && !model) { candidates = profiles; model = profileName }
  }
  const matches = candidates.flatMap(profile => {
    const choices = selectableImageModels(profile)
    const chosen = model ?? profile.model
    return choices.filter(m => m === chosen || comfyImageModelOption(profile, m) === chosen)
      .map(imageModel => ({ profile, imageModel }))
  })
  if (!matches.length) throw Error('找不到对应的已配置图片接入和模型，请核对设置中的接入名称与模型名')
  if (matches.length !== 1) throw Error('匹配到多个图片接入，请用唯一的接入名称和模型名指定目标')
  return matches[0]
}

export function imageModelPatch(project: Project, node: CanvasNode, profile: NamedEndpoint, imageModel: string, count: number) {
  const currentRatio = node.data.aspectRatio || project.settings.aspectRatio || '16:9'
  const ratios = imageModelCapabilities(profile, imageModel).ratios
  const [w,h] = currentRatio.split(':').map(Number)
  const ratio = ratios.includes(currentRatio) ? currentRatio : ratios.find(value => {
    const [a,b] = value.split(':').map(Number)
    return Math.sign(a-b) === Math.sign(w-h)
  }) || ratios[0]
  const aspect = node.type === 'imageGen' ? ratio : ['subject','prop','scene','sceneProps'].includes(node.type) ? '16:9' : currentRatio
  return {
    ...(node.type === 'imageGen' ? {aspectRatio:ratio} : {}),
    imageProfileId: profile.id, imageModel,
    imageResolution: nodeImageResolution({ ...node.data, imageModel }, profile, aspect, count)
  }
}

export function setImageNodeModel(project: Project, node: CanvasNode, profile: NamedEndpoint, imageModel: string) {
  const count = imageReferenceCount(project,node)
  const name = node.data.label || node.id
  if (count === undefined) throw Error('图片节点缺少对应的项目数据：' + name)
  if (isNodeRunning(node.id) || node.status === 'running' || node.status === 'pending') throw Error(name + ' 正在生成')
  const issue = comfyImageReferenceIssue(profile, count)
  if (issue) throw Error(name + '：' + issue)
  Object.assign(node.data, imageModelPatch(project,node,profile,imageModel,count))
}
