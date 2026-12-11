import type { AspectRatio } from './project'

export const models = {
  block: '方块',
  wall: '墙体',
  platform: '平台',
  pillar: '圆柱',
  sphere: '球体',
  cone: '圆锥',
  water: '水面',
  tree: '树',
  actor: '人物',
  mount: '坐骑'
} as const
export type ModelKind = keyof typeof models
export const isPerformer = (kind?: ModelKind) => kind === 'actor' || kind === 'mount'
export type Vector = [number, number, number]
export const poseJoints = {
  hips: '身体',
  torso: '躯干',
  head: '头部',
  leftShoulder: '左肩',
  rightShoulder: '右肩',
  leftElbow: '左肘',
  rightElbow: '右肘',
  leftHip: '左髋',
  rightHip: '右髋',
  leftKnee: '左膝',
  rightKnee: '右膝',
  leftAnkle: '左脚踝',
  rightAnkle: '右脚踝'
} as const
export type PoseJoint = keyof typeof poseJoints
export type ActorPose = Partial<Record<PoseJoint, Vector>>
export const standingPose: ActorPose = {
  leftShoulder: [-5, 0, 9], rightShoulder: [-5, 0, -9],
  leftElbow: [-12, 0, 0], rightElbow: [-12, 0, 0]
}
export interface Placement {
  position: Vector
  yaw: number
  pitch?: number
  roll?: number
  size?: Vector
  actorPose?: ActorPose
}
export interface StageObject extends Placement {
  id: string
  kind: ModelKind
  name: string
  size: Vector
  color: string
}
export interface StageView {
  eye: Vector
  target: Vector
  fov: number
}
export interface StageCamera {
  id: string
  name: string
  view: StageView
  ratio: AspectRatio
  autoFrame?: boolean
  role: 'scene' | 'start' | 'end'
  entityId: string
  poses: Record<string, Placement>
}
export type StageTrack =
  | { kind: 'object'; targetId: string; keys: { time: number; value: Placement }[] }
  | { kind: 'camera'; targetId: string; keys: { time: number; value: StageView }[] }
export interface StageTimelineData {
  duration: number
  fps: number
  loop: boolean
  tracks: StageTrack[]
}
export interface StageCapture {
  assetId: string
  name: string
  cameraId?: string
}
export const defaultEnvironment = { sky: '#dbe2e5', ground: '#aeb6b4', grid: true, light: 2 }
export interface PrevisStage {
  environment?: typeof defaultEnvironment
  objects: StageObject[]
  cameras: StageCamera[]
  activeId: string
  overview: StageView
  timeline?: StageTimelineData
  captures?: StageCapture[]
}
export const newTimeline = (): StageTimelineData => ({ duration: 10, fps: 30, loop: false, tracks: [] })
export const initialView = (): StageView => ({ eye: [7, 5, 9], target: [0, 0.8, 0], fov: 40 })
export function newCamera(ratio: AspectRatio): StageCamera {
  return {
    id: crypto.randomUUID(),
    name: '机位 1',
    role: 'scene',
    entityId: '',
    view: initialView(),
    ratio,
    poses: {}
  }
}
export function newStage(ratio: AspectRatio): PrevisStage {
  const camera = newCamera(ratio)
  return { objects: [], cameras: [camera], activeId: camera.id, overview: initialView() }
}
export function newObject(kind: ModelKind, name: string): StageObject {
  const sizes: Record<ModelKind, Vector> = {
    block: [1, 1, 1],
    wall: [4, 2.4, 0.25],
    platform: [4, 0.4, 2],
    pillar: [0.7, 2.5, 0.7],
    sphere: [1, 1, 1],
    cone: [1, 1.25, 1],
    water: [8, 0.05, 4],
    tree: [1.7, 3, 1.7],
    actor: [0.58, 1.8, 0.4],
    mount: [0.9, 2, 2.5]
  }
  const colors = {
    block: '#c4b9a9',
    wall: '#dccfbd',
    platform: '#a7a398',
    pillar: '#c6bcab',
    sphere: '#a3b9cb',
    cone: '#c5b391',
    water: '#739aa8',
    tree: '#899d86',
    actor: '#cb946f',
    mount: '#9b8172'
  }
  return {
    id: crypto.randomUUID(),
    kind,
    name,
    position: [0, 0, 0],
    yaw: 0,
    size: sizes[kind],
    color: colors[kind]
  }
}
