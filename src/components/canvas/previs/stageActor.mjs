import * as THREE from 'three'
import { standingPose } from '@/types/previs'

// Articulated blocking mannequin, in normalized units with +Z facing forward.
export function makeActor(group, shell) {
  const joints = {}
  const joint = (parent, name, x, y, z) => {
    const node = new THREE.Group()
    node.position.set(x, y, z)
    node.rotation.order = 'YXZ'
    parent.add(node)
    joints[name] = node
    return node
  }
  const bearing = new THREE.MeshStandardMaterial({ color: 0x9ca7b2, roughness: 0.7 })
  function oval(parent, material, x, y, z, w, h, d) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.5, 20, 14), material)
    mesh.position.set(x, y, z)
    mesh.scale.set(w, h, d)
    parent.add(mesh)
    return mesh
  }
  const shellPart = (parent, ...shape) => oval(parent, shell, ...shape)
  const pivot = (parent, ...shape) => oval(parent, bearing, ...shape)
  const hips = joint(group, 'hips', 0, 0.51, 0)
  shellPart(hips, 0, 0.025, 0, 0.65, 0.145, 0.77)
  const torso = joint(hips, 'torso', 0, 0.075, 0)
  shellPart(torso, 0, 0.025, 0, 0.53, 0.125, 0.65)
  shellPart(torso, 0, 0.133, 0, 0.8, 0.203, 0.8)
  pivot(torso, 0, 0.246, 0, 0.22, 0.08, 0.37)
  const head = joint(torso, 'head', 0, 0.25, 0)
  shellPart(head, 0, 0.083, 0.023, 0.41, 0.163, 0.64)
  shellPart(head, 0, 0.063, 0.315, 0.105, 0.043, 0.14)
  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    const shoulder = joint(torso, side + 'Shoulder', sign * 0.399, 0.176, 0)
    pivot(shoulder, 0, 0, 0, 0.248, 0.08, 0.38)
    shellPart(shoulder, 0, -0.08, 0, 0.20, 0.176, 0.32)
    const elbow = joint(shoulder, side + 'Elbow', 0, -0.165, 0)
    pivot(elbow, 0, 0, 0, 0.17, 0.052, 0.27)
    shellPart(elbow, 0, -0.068, 0, 0.166, 0.14, 0.27)
    shellPart(elbow, 0, -0.148, 0.014, 0.145, 0.075, 0.19)

    const hip = joint(hips, side + 'Hip', sign * 0.175, 0, 0)
    pivot(hip, 0, 0, 0, 0.28, 0.08, 0.42)
    shellPart(hip, 0, -0.114, 0, 0.32, 0.243, 0.51)
    const knee = joint(hip, side + 'Knee', 0, -0.245, 0)
    pivot(knee, 0, 0, 0, 0.24, 0.065, 0.39)
    shellPart(knee, 0, -0.112, -0.022, 0.25, 0.227, 0.37)
    const ankle = joint(knee, side + 'Ankle', 0, -0.22, 0)
    shellPart(ankle, 0, -0.013, 0.104, 0.248, 0.064, 0.56)
  }
  const feet = [joints.leftAnkle.children[0], joints.rightAnkle.children[0]]
  const floor = new THREE.Box3()
  const inverse = new THREE.Matrix4()
  const local = new THREE.Matrix4()
  for (const foot of feet) foot.geometry.computeBoundingBox()
  return {
    apply(pose, highlight) {
      for (const [name, node] of Object.entries(joints)) {
        const [x, y, z] = pose?.[name] ?? standingPose[name] ?? [0, 0, 0]
        node.rotation.set(x * Math.PI / 180, y * Math.PI / 180, z * Math.PI / 180)
      }
      bearing.color.set(highlight ? 0x57d8f1 : 0x9ca7b2)
      bearing.emissive.set(highlight ? 0x19798f : 0x000000)
      // Lower the pelvis as the legs bend so sitting and kneeling stay near the ground.
      hips.position.y = 0.51
      group.updateWorldMatrix(true, true)
      inverse.copy(group.matrixWorld).invert()
      const min = Math.min(...feet.map((foot) => {
        local.multiplyMatrices(inverse, foot.matrixWorld)
        return floor.copy(foot.geometry.boundingBox).applyMatrix4(local).min.y
      }))
      hips.position.y -= min
    }
  }
}
