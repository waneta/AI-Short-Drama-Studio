import type { Cursor, Entity, Episode, Work } from './types'
import { visibleSource } from './state'
import type { StageSet } from './stageScene'

export interface StageState {
  id: string
  name: string
  branch: string
  /** Closed on the left, open on the right. */
  start: number
  end?: number
  reveal: number
  weather: string
  changes: string
  assetId: string
  setId: string
}

export interface StagePlace {
  entityId: string
  parentId: string
  layout: string
  links: { to: string; via: string }[]
  /** Additional appearances. Event-based appearances are kept on the events. */
  episodeIds: string[]
  states: StageState[]
}

export interface StageLibrary {
  places: StagePlace[]
  sets: StageSet[]
}

export function stagePlace(work: Work, entityId: string): StagePlace {
  return work.stages?.places.find(p => p.entityId === entityId) ||
    { entityId, parentId: '', layout: '', links: [], episodeIds: [], states: [] }
}

export function isPlace(entity: Entity) {
  return entity.kind === '地点' && !entity.inferred && !entity.rejected
}

export function placeVisible(work: Work, id: string, at: Cursor) {
  const entity = work.entities.find(e => e.id === id)
  return !!entity && isPlace(entity) && entity.reveal <= at.reveal &&
    (entity.time ?? 0) <= at.time && visibleSource(entity.source, at)
}

export function stageAt(work: Work, entityId: string, at: Cursor): StageState | undefined {
  if (!placeVisible(work,entityId,at)) return
  const matches = stagePlace(work,entityId).states.filter(s =>
    s.branch === at.branch && s.start <= at.time && (s.end == null || at.time < s.end) && s.reveal <= at.reveal)
  // A corrupted or concurrent overlapping edit must not silently choose a version.
  return matches.length === 1 ? matches[0] : undefined
}

export function stageDescription(work: Work, entityId: string, at: Cursor): string {
  if (!work.stages || !placeVisible(work,entityId,at)) return ''
  const p = stagePlace(work, entityId)
  const state = stageAt(work, entityId, at)
  const name = (id: string) => work.entities.find(e => e.id === id)?.name
  const parts: string[] = []
  if (p.parentId && placeVisible(work, p.parentId, at)) parts.push('所属地点 ' + name(p.parentId))
  if (p.layout) parts.push('固定布局 ' + p.layout)
  for (const link of p.links) {
    if (placeVisible(work, link.to, at)) parts.push(link.via + ' → ' + name(link.to))
  }
  if (state) {
    parts.push(...[state.name, state.weather, state.changes].filter(Boolean))
    const asset = work.assets.find(a => a.id === state.assetId && a.entityId === entityId)
    if (asset) parts.push('场景定稿 ' + asset.name + ' V' + asset.version)
    const set = work.stages.sets.find(s => s.workId === work.id && s.id === state.setId && s.entityId === entityId)
    if (set) parts.push('片场 ' + set.name + ' V' + set.version)
  }
  return parts.join(' · ')
}

/** Direct event links and explicit checks are separate, so a later edit to
 * the episode's events removes an inherited association automatically. */
export function eventPlaces(work: Work, episode: Episode): Set<string> {
  const eventIds = new Set(episode.eventIds)
  const locations = new Set(work.entities.filter(isPlace).map(e => e.id))
  const ids = new Set<string>()
  for (const event of work.events) {
    if (event.inferred || event.rejected || !eventIds.has(event.id)) continue
    for (const id of event.entityIds) if (locations.has(id)) ids.add(id)
  }
  return ids
}

export function stageIssues(work: Work, episode: Episode): string[] {
  const used = eventPlaces(work, episode)
  for (const place of work.stages?.places || []) {
    if (place.episodeIds.includes(episode.id)) used.add(place.entityId)
  }
  const problems: string[] = []
  for (const id of used) {
    const title = work.entities.find(e => e.id === id)?.name || '原地点档案已失效'
    if (!placeVisible(work, id, episode)) {
      problems.push(title + ' · 请核对本集时刻与地点揭示位置')
      continue
    }
    const state = stageAt(work, id, episode)
    if (!state) problems.push(title + ' · 缺少此时的场景状态')
    else {
      if (!work.assets.some(a => a.id === state.assetId && a.entityId === id &&
        a.parts.some(p => p.kind === 'image' && p.libraryId === a.libraryId))) {
        problems.push(title + ' · ' + state.name + ' 尚未关联场景定稿图')
      }
      if (state.setId && !work.stages?.sets.some(s => s.workId === work.id && s.id === state.setId && s.entityId === id)) {
        problems.push(title + ' · 请重新选择片场版本')
      }
    }
  }
  return problems
}

export function withStagePlace(work: Work, edited: StagePlace): Work {
  const locations = new Set(work.entities.filter(isPlace).map(e => e.id))
  if (!locations.has(edited.entityId)) throw Error('地点档案已变更，请先到「核对资料」查看。')
  const seen = new Set([edited.entityId])
  const parents = new Map(work.stages?.places.map(p => [p.entityId, p.parentId]))
  for (let id = edited.parentId; id; id = parents.get(id) || '') {
    if (!locations.has(id)) throw Error('上级地点已失效，请重新选择。')
    if (seen.has(id)) throw Error('地点不能包含自己，请调整上级地点。')
    seen.add(id)
  }
  for (const link of edited.links) {
    if (!locations.has(link.to) || link.to === edited.entityId || !link.via.trim()) {
      throw Error('请为每条路线选择其他地点，并写明如何到达。')
    }
  }
  const episodes = new Set(work.episodes.map(e => e.id))
  if (edited.episodeIds.some(id => !episodes.has(id))) throw Error('分集已变更，请重新检查出现集次。')
  const states = [...edited.states].sort((a,b) => a.branch.localeCompare(b.branch) || a.start - b.start)
  for (const [i,s] of states.entries()) {
    if (!s.name.trim() || !s.branch.trim()) throw Error('请填写场景状态名称和故事线。')
    if (![s.start,s.reveal].every(n => Number.isFinite(n) && n >= 0) ||
        (s.end != null && (!Number.isFinite(s.end) || s.end <= s.start))) {
      throw Error('时间和揭示位置不能为负数，结束时刻须晚于开始时刻。')
    }
    const last = states[i-1]
    if (last && s.branch === last.branch && (last.end == null || last.end > s.start)) {
      throw Error('「' + last.name + '」和「' + s.name + '」时间重叠，请将前一个状态的结束时刻设为 ' + s.start + ' 或更早。')
    }
    if (s.assetId && !work.assets.some(a => a.id === s.assetId && a.entityId === edited.entityId &&
        a.parts.some(p => p.kind === 'image' && p.libraryId === a.libraryId))) {
      throw Error('场景定稿须为当前地点的已发布图片。')
    }
    if (s.setId && !work.stages?.sets.some(t => t.workId === work.id && t.id === s.setId && t.entityId === edited.entityId)) {
      throw Error('请选择当前地点的片场版本。')
    }
  }
  const places = (work.stages?.places || []).filter(p => p.entityId !== edited.entityId)
  return {...work, stages: { places: [...places, {...edited, states}], sets: work.stages?.sets || [] }}
}
