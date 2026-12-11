import { defaultEnvironment, isPerformer } from '@/types/previs'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { makeActor } from './stageActor.mjs'

// Models have a ground-level origin and a unit bounding box before scaling.
function makeObject(item) {
  const group = new THREE.Group()
  group.rotation.order = 'YXZ'
  let actor
  const material = new THREE.MeshStandardMaterial({ color: item.color, roughness: 1 })
  const part = (shape, x, y, z, w, h, d) => {
    const mesh = new THREE.Mesh(shape, material)
    mesh.position.set(x, y, z)
    mesh.scale.set(w, h, d)
    group.add(mesh)
    return mesh
  }
  const box = (...args) => part(new THREE.BoxGeometry(), ...args)
  const sphere = (...args) => part(new THREE.SphereGeometry(0.5, 16, 12), ...args)
  if (item.kind === 'actor') {
    actor = makeActor(group, material)
  } else if (item.kind === 'mount') {
    sphere(0, 0.55, -0.05, 1, 0.39, 0.78)
    box(0, 0.76, 0.25, 0.44, 0.34, 0.17)
    sphere(0, 0.91, 0.34, 0.52, 0.18, 0.3)
    for (const x of [-0.31, 0.31]) for (const z of [-0.29, 0.18]) box(x, 0.23, z, 0.17, 0.46, 0.09)
  } else if (item.kind === 'tree') {
    part(new THREE.CylinderGeometry(0.1, 0.15, 1, 12), 0, 0.25, 0, 1, 0.5, 1)
    part(new THREE.ConeGeometry(0.5, 1, 12), 0, 0.62, 0, 1, 0.76, 1)
  } else if (item.kind === 'pillar') part(new THREE.CylinderGeometry(0.5, 0.5, 1, 24), 0, 0.5, 0, 1, 1, 1)
  else if (item.kind === 'sphere') sphere(0, 0.5, 0, 1, 1, 1)
  else if (item.kind === 'cone') part(new THREE.ConeGeometry(0.5, 1, 24), 0, 0.5, 0, 1, 1, 1)
  else box(0, 0.5, 0, 1, 1, 1)
  group.userData.id = item.id
  return { group, actor }
}
function disposeGroup(group) {
  const materials = new Set()
  group.traverse((obj) => {
    obj.geometry?.dispose()
    if (obj.material) materials.add(obj.material)
  })
  for (const material of materials) material.dispose()
}
export function createStageRenderer(canvas, changed, picked, transformed, interactive = true) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  const world = new THREE.Scene()
  world.background = new THREE.Color('#dbe2e5')
  const camera = new THREE.PerspectiveCamera(40, 1, 0.03, 2500)
  const transform = interactive ? new TransformControls(camera, canvas) : undefined
  const gizmo = transform?.getHelper()
  if (gizmo) world.add(gizmo)
  transform?.setSize(0.86)
  const controls = new OrbitControls(camera, canvas)
  controls.minDistance = 0.25
  controls.maxDistance = 450
  controls.maxPolarAngle = Math.PI * 0.495
  world.add(new THREE.HemisphereLight(0xffffff, 0x92929a, 2))
  const sun = new THREE.DirectionalLight(0xfff4df, 2)
  sun.position.set(-4, 8, 5)
  world.add(sun)
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(4000, 4000),
    new THREE.MeshStandardMaterial({ color: '#aeb6b4' })
  )
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -0.025
  world.add(floor)
  const grid = new THREE.GridHelper(140, 140, 0x849499, 0x9aa6a7)
  grid.position.y = -0.02
  world.add(grid)
  const content = new THREE.Group()
  world.add(content)
  const cache = new Map()
  let syncing = false
  let selected
  let editEnabled = interactive
  let navigate = interactive
  let gridEnabled = true
  let overviewGuides = false
  const draw = () => renderer.render(world, camera)
  const emitView = () => {
    if (syncing) return
    changed({ eye: camera.position.toArray(), target: controls.target.toArray(), fov: camera.fov })
    draw()
  }
  controls.addEventListener('change', emitView)
  function resize(width, height) {
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
  }
  const resizeObserver = new ResizeObserver(() => {
    if (canvas.clientWidth && canvas.clientHeight) {
      resize(canvas.clientWidth, canvas.clientHeight)
      draw()
    }
  })
  resizeObserver.observe(canvas)
  function setView(view, paint = true) {
    syncing = true
    camera.position.fromArray(view.eye)
    controls.target.fromArray(view.target)
    camera.fov = view.fov
    camera.updateProjectionMatrix()
    controls.update()
    syncing = false
    if (paint) draw()
  }
  function update(objects, shot, activeId, overview, { editable = true, poseGuides = false, guides = true, hidePerformers = false } = {}) {
    editEnabled = interactive && editable
    selected = activeId
    const live = new Set()
    let selectedGroup
    for (const item of objects) {
      live.add(item.id)
      let entry = cache.get(item.id)
      if (!entry || entry.color !== item.color || entry.kind !== item.kind) {
        if (entry) {
          content.remove(entry.group)
          disposeGroup(entry.group)
        }
        entry = { color: item.color, kind: item.kind, ...makeObject(item) }
        cache.set(item.id, entry)
        content.add(entry.group)
      }
      const obj = entry.group,
        pose = (!overview && shot.poses[item.id]) || item
      obj.position.fromArray(pose.position)
      obj.rotation.set(
        THREE.MathUtils.degToRad(pose.pitch ?? item.pitch ?? 0),
        THREE.MathUtils.degToRad(pose.yaw),
        THREE.MathUtils.degToRad(pose.roll ?? item.roll ?? 0)
      )
      obj.scale.fromArray(pose.size ?? item.size)
      obj.visible = !hidePerformers || !isPerformer(item.kind)
      const highlight = guides && poseGuides && item.id === activeId
      const actorPose = pose.actorPose ?? item.actorPose
      if (entry.actor && (entry.pose !== actorPose || entry.highlight !== highlight)) {
        entry.actor.apply(actorPose, highlight)
        entry.pose = actorPose
        entry.highlight = highlight
      }
      if (obj.visible && item.id === activeId && editEnabled) selectedGroup = obj
    }
    for (const [id, entry] of cache)
      if (!live.has(id)) {
        content.remove(entry.group)
        disposeGroup(entry.group)
        cache.delete(id)
      }
    if (transform && transform.object !== selectedGroup) {
      if (selectedGroup) transform.attach(selectedGroup)
      else transform.detach()
    }
    if (gizmo) gizmo.visible = guides && !!selectedGroup && !poseGuides
    if (transform) transform.enabled = !!gizmo?.visible && !drag
    overviewGuides = guides && overview
    grid.visible = overviewGuides && gridEnabled
    draw()
  }
  const ray = new THREE.Raycaster(),
    ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  function point(event) {
    const b = canvas.getBoundingClientRect()
    ray.setFromCamera(
      new THREE.Vector2((2 * (event.clientX - b.left)) / b.width - 1, 1 - (2 * (event.clientY - b.top)) / b.height),
      camera
    )
  }
  function hitObject() {
    const roots = content.children.filter((child) => child.visible)
    let item = ray.intersectObjects(roots, true)[0]?.object
    while (item && !item.userData.id) item = item.parent
    return item
  }
  let down, drag
  function press(e) {
    if (e.button !== 0 || !editEnabled) return
    down = [e.clientX, e.clientY]
    point(e)
    const hit = hitObject()
    if (hit && selected === hit.userData.id && e.shiftKey) {
      const from = ray.ray.intersectPlane(ground, new THREE.Vector3())
      if (!from) return
      drag = { id: selected, offset: hit.position.clone().sub(from) }
      controls.enabled = false
      if (transform) transform.enabled = false
      canvas.setPointerCapture(e.pointerId)
    }
  }
  function move(e) {
    if (!drag) return
    point(e)
    const at = ray.ray.intersectPlane(ground, new THREE.Vector3())
    if (at) transformed(drag.id, { position: at.add(drag.offset).toArray() })
  }
  function release(e) {
    if (!drag && down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) {
      point(e)
      const hit = hitObject()
      if (hit) picked(hit.userData.id)
    }
    down = drag = undefined
    controls.enabled = navigate && !transform?.dragging
    if (transform) transform.enabled = !!gizmo.visible
  }
  function cancel() {
    if (transform?.dragging) transform.pointerUp(null)
    release({})
  }
  transform?.addEventListener('dragging-changed', (event) => {
    if (event.value) down = undefined
    controls.enabled = navigate && !event.value
  })
  transform?.addEventListener('change', draw)
  transform?.addEventListener('objectChange', () => {
    const item = transform.object
    if (!item) return
    if (transform.mode === 'translate') transformed(item.userData.id, { position: item.position.toArray() })
    if (transform.mode === 'rotate') {
      const degrees = THREE.MathUtils.radToDeg
      transformed(item.userData.id, { pitch: degrees(item.rotation.x), yaw: degrees(item.rotation.y), roll: degrees(item.rotation.z) })
    }
    if (transform.mode === 'scale') {
      const size = item.scale.toArray().map((value) => Math.max(0.02, value))
      item.scale.fromArray(size)
      transformed(item.userData.id, { size })
    }
  })
  canvas.addEventListener('pointerdown', press, true)
  canvas.addEventListener('pointermove', move)
  canvas.addEventListener('pointerup', release)
  canvas.addEventListener('pointercancel', cancel)
  return {
    resize,
    setTransformMode(mode) { transform?.setMode(mode) },
    setNavigationEnabled(enabled) {
      navigate = enabled
      controls.enabled = enabled && !drag && !transform?.dragging
    },
    setEnvironment(settings = defaultEnvironment) {
      world.background.set(settings.sky)
      floor.material.color.set(settings.ground)
      gridEnabled = settings.grid
      grid.visible = gridEnabled && overviewGuides
      sun.intensity = settings.light
      draw()
    },
    update,
    setView,
    async capture(view, ratio) {
      const width = canvas.width,
        height = canvas.height
      const prior = { eye: camera.position.toArray(), target: controls.target.toArray(), fov: camera.fov }
      const oldGrid = grid.visible, oldGizmo = gizmo?.visible
      resize(...frameDimensions(ratio, 1280))
      grid.visible = false
      if (gizmo) gizmo.visible = false
      let result
      try {
        setView(view)
        result = new Promise((resolve, reject) =>
          canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error('无法导出草图'))), 'image/png')
        )
      } finally {
        grid.visible = oldGrid
        if (gizmo) gizmo.visible = oldGizmo
        resize(width, height)
        setView(prior)
      }
      return result
    },
    dispose() {
      resizeObserver.disconnect()
      controls.dispose()
      if (gizmo) world.remove(gizmo)
      transform?.dispose()
      canvas.removeEventListener('pointerdown', press, true)
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', release)
      canvas.removeEventListener('pointercancel', cancel)
      disposeGroup(world)
      renderer.dispose()
      renderer.forceContextLoss()
    }
  }
}

export function frameDimensions(ratio, longEdge) {
  const fit = Math.max(ratio, 1)
  const even = (value) => Math.max(2, Math.round(value / 2) * 2)
  return [even(longEdge * ratio / fit), even(longEdge / fit)]
}

// Rasterize once so idle cards do not keep a WebGL context or an interactive viewport.
export function renderStageCover(stage) {
  const canvas = document.createElement('canvas')
  const noop = () => {}
  const preview = createStageRenderer(canvas, noop, noop, noop, false)
  try {
    preview.resize(600, 338)
    preview.setEnvironment(stage.environment)
    preview.setView(stage.overview)
    preview.update(stage.objects, stage.cameras[0], '', true)
    return canvas.toDataURL('image/jpeg', 0.85)
  } finally {
    preview.dispose()
  }
}
