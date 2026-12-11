import {
  standingPose,
  type ActorPose, type Placement, type PoseJoint, type StageTrack, type StageView, type Vector
} from '@/types/previs'

export const posePresets: Record<string, ActorPose> = {
  站立: {},
  T型: { leftShoulder: [0, 0, 90], rightShoulder: [0, 0, -90], leftElbow: [0, 0, 0], rightElbow: [0, 0, 0] },
  行走: { leftHip: [-23, 0, 0], rightHip: [22, 0, 0], leftKnee: [12, 0, 0], rightKnee: [24, 0, 0], leftShoulder: [20, 0, 8], rightShoulder: [-24, 0, -8] },
  跑步: { torso: [20, 0, 0], leftHip: [-65, 0, 0], rightHip: [25, 0, 0], leftKnee: [30, 0, 0], rightKnee: [90, 0, 0], leftShoulder: [25, 0, 10], rightShoulder: [-50, 0, -10], leftElbow: [-90, 0, 0], rightElbow: [-84, 0, 0] },
  坐姿: { leftHip: [-90, 0, 7], rightHip: [-90, 0, -7], leftKnee: [90, 0, 0], rightKnee: [90, 0, 0], leftShoulder: [-35, 0, 6], rightShoulder: [-35, 0, -6], leftElbow: [-42, 0, 0], rightElbow: [-42, 0, 0] },
  蹲下: { torso: [28, 0, 0], leftHip: [-95, 0, 12], rightHip: [-95, 0, -12], leftKnee: [118, 0, 0], rightKnee: [118, 0, 0], leftAnkle: [-20, 0, 0], rightAnkle: [-20, 0, 0], leftShoulder: [-46, 0, 10], rightShoulder: [-46, 0, -10] },
  单膝跪: { leftHip: [-90, 0, 6], leftKnee: [90, 0, 0], rightHip: [6, 0, -6], rightKnee: [84, 0, 0], rightAnkle: [68, 0, 0] },
  双膝跪: { torso: [8, 0, 0], leftKnee: [88, 0, 0], rightKnee: [88, 0, 0], leftAnkle: [72, 0, 0], rightAnkle: [72, 0, 0] },
  叉腰: { leftShoulder: [0, -40, 38], rightShoulder: [0, 40, -38], leftElbow: [-65, 0, -28], rightElbow: [-65, 0, 28] },
  鞠躬: { torso: [56, 0, 0], head: [10, 0, 0], leftShoulder: [12, 0, 6], rightShoulder: [12, 0, -6] },
  思考: { head: [12, -13, 10], rightShoulder: [-31, 0, 9], rightElbow: [-131, 0, 12], leftShoulder: [-36, -26, 3], leftElbow: [-89, 0, -15] },
  格斗: { hips: [0, 23, 0], leftHip: [-29, 0, 10], rightHip: [21, 0, -14], leftKnee: [28, 0, 0], rightKnee: [38, 0, 0], leftShoulder: [-63, 0, 14], rightShoulder: [-40, 0, -14], leftElbow: [-83, 0, 0], rightElbow: [-105, 0, 0] },
  招手: { head: [0, -8, 5], rightShoulder: [-13, 0, -85], rightElbow: [0, 0, -77] },
  伸手: { torso: [9, 9, 0], leftShoulder: [-90, 0, 9], leftElbow: [-5, 0, 0] },
  抱臂: { leftShoulder: [-30, -40, 13], rightShoulder: [-30, 40, -13], leftElbow: [-112, 0, -17], rightElbow: [-110, 0, 17] },
  看手机: { head: [26, 0, 0], leftShoulder: [-26, 0, 9], rightShoulder: [-32, 0, -6], leftElbow: [-100, 0, 0], rightElbow: [-94, 0, 0] }
}

const zero: Vector = [0, 0, 0]
export const jointAngles = (pose: ActorPose | undefined, joint: PoseJoint) =>
  pose?.[joint] ?? standingPose[joint] ?? zero

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const angle = (a: number, b: number, t: number) => lerp(a, a + (((b - a + 180) % 360 + 360) % 360 - 180), t)
const vector = (a: Vector, b: Vector, t: number): Vector => a.map((value, i) => lerp(value, b[i], t)) as Vector

function sample<T>(keys: { time: number; value: T }[], time: number, blend: (a: T, b: T, t: number) => T) {
  const index = keys.findIndex((key) => key.time >= time)
  if (index === 0) return keys[0].value
  if (index < 0) return keys.at(-1)?.value
  const a = keys[index - 1], b = keys[index]
  return blend(a.value, b.value, (time - a.time) / (b.time - a.time))
}

export function sampleObject(track: Extract<StageTrack, { kind: 'object' }>, time: number) {
  return sample(track.keys, time, (a, b, t): Placement => {
    const angles: ActorPose = {}
    const joints = new Set([...Object.keys(a.actorPose || {}), ...Object.keys(b.actorPose || {})] as PoseJoint[])
    for (const joint of joints) angles[joint] = vector(jointAngles(a.actorPose, joint), jointAngles(b.actorPose, joint), t)
    return {
      position: vector(a.position, b.position, t),
      pitch: angle(a.pitch ?? 0, b.pitch ?? 0, t),
      yaw: angle(a.yaw, b.yaw, t),
      roll: angle(a.roll ?? 0, b.roll ?? 0, t),
      size: a.size && b.size ? vector(a.size, b.size, t) : a.size ?? b.size,
      actorPose: joints.size ? angles : undefined
    }
  })
}

export function sampleCamera(track: Extract<StageTrack, { kind: 'camera' }>, time: number) {
  return sample(track.keys, time, (a, b, t): StageView => ({
    eye: vector(a.eye, b.eye, t),
    target: vector(a.target, b.target, t),
    fov: lerp(a.fov, b.fov, t)
  }))
}
