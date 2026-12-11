import type { CanvasNode } from '@/types'

export const canvasNodeLabels: Record<CanvasNode['type'], string> = {
  trumanMap: '白模预演 TrumanMap', directorStage: '3D 导演台', script: '剧本', subject: '角色', prop: '道具', subjectProps: '角色道具', scene: '场景',
  sceneProps: '场景道具', shotBoard: '故事看板', shotImage: '分镜图片',
  shotFrames: '首尾帧', shotVideo: '分镜视频', audio: '声音', audioGen: '音频', export: '剪辑',
  final: '成片', groupFrame: '分组', imageGen: '图片', videoGen: '视频'
}
