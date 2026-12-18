import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {validId} from './files'
import type {Work,SourceInfo} from '../../src/services/knowledge/types'
import {validateMemoryAppend} from '../../src/services/knowledge/workMemories'
import {validateBeliefAppend} from '../../src/services/knowledge/beliefs'
import {validateBranchAppend} from '../../src/services/knowledge/memoryBranches'
import {personalLabId,validateLabAppend} from '../../src/services/knowledge/lab'
import {assertStoryMarks} from '../../src/services/knowledge/storyMarks'
import {validateScreenReleases} from '../../src/services/knowledge/screenReleases'
import {validateProductionSupplements} from '../../src/services/knowledge/productionReview'
import {validateFeedback} from '../../src/services/knowledge/feedback'
import {validateLedgerAppend} from '../../src/services/knowledge/factLedger'
import {validateGrants} from '../../src/services/knowledge/grants'

export function titleOf(input: unknown) {
  if (typeof input !== 'string' || !input.trim() || input.length > 300) throw Error('请输入有效作品名')
  return input.trim()
}

export function conflict(message: string): never {
  throw Object.assign(Error(message), {status: 409})
}

export function emptyWork(title:string) {
  const work: Work = {
    id: randomUUID(), title: titleOf(title), revision: 1, updatedAt: Date.now(),
    projectIds: [], style: '', episodes: [], entities: [], relations: [], events: [], bindings: {}, assets: []
  }
  return work
}

/** Shared optimistic concurrency and authoring rules for both storage adapters. */
export function prepareSave(existing:Work,input:Work,info:SourceInfo|null,expectedVersion?:number,counterpart?:Work,eventBranchOperation=false){
  if(!existing||input.id!==existing.id||existing.revision!==input.revision)
    conflict('作品已被其他窗口修改，当前草稿未覆盖，刷新后请重新核对')
  if(expectedVersion!==undefined&&expectedVersion!==(info?.version||0))
    conflict('原著已变更，请刷新后核对，草稿未覆盖。')
  validId(input?.id)
  if(counterpart?.id===personalLabId)throw Error('个人灵感夹不能作为授权目标。')
  if(existing.id===personalLabId){
    const {lab:before,...prior}=existing,{lab:after,...next}=input
    if(!isDeepStrictEqual(prior,next))throw Error('个人灵感夹只允许追加灵感。')
  }
  const projectIds: string[] = []
  for (const list of [input.episodes, input.entities, input.events, input.relations, input.assets]) {
    if (!Array.isArray(list) || list.some(item => !item || typeof item.id !== 'string' || !item.id)) throw Error('作品档案不完整')
    if (new Set(list.map(item => item.id)).size !== list.length) throw Error('作品中存在重复记录编号')
  }
  for (const episode of input.episodes) {
    if (!episode.projectId) continue
    validId(episode.projectId)
    projectIds.push(episode.projectId)
  }
  if (new Set(projectIds).size !== projectIds.length) throw Error('同一项目只能关联一集')
  const collections=['memories','memoryBranches','beliefs','lab','storyMarks','grants','receipts','screenReleases','productionSupplements','feedback','knowledgeLedger'] as const
  for(const key of collections)if(input[key]!==undefined&&!Array.isArray(input[key]))throw Error('知识记录格式无效。')
  if(expectedVersion===undefined&&collections.some(key=>!isDeepStrictEqual(input[key],existing[key])))
    conflict('保存记忆、角色认知或试验前需要核对原著版本，请刷新重试。')
  if(!eventBranchOperation&&!isDeepStrictEqual(input.eventBranches,existing.eventBranches))
    throw Error('剧情分支历史只能通过分叉或合并操作保存。')
  validateMemoryAppend(existing,input,info)
  if(!eventBranchOperation)validateBeliefAppend(existing,input,info)
  validateBranchAppend(existing,input,info)
  validateLabAppend(existing,input)
  validateScreenReleases(existing,input)
  assertStoryMarks(input,existing,info)
  validateGrants(existing,input,counterpart)
  validateFeedback(existing,input)
  validateProductionSupplements(existing,input)
  validateLedgerAppend(existing,input,info)
  const releases = new Map(input.assets.map(asset => [asset.id, asset]))
  for (const saved of existing.assets) {
    if (!isDeepStrictEqual(releases.get(saved.id), saved)) conflict('已发布的定稿不能移除或修改，请建立新版本')
  }
  const families = new Set<string>()
  for (const asset of input.assets) {
    const identity = asset.familyId + '/' + asset.version
    if (!asset.familyId || !Number.isSafeInteger(asset.version) || asset.version < 1 ||
        !Array.isArray(asset.parts) || !asset.parts.length || !asset.parts.some(part => part.libraryId === asset.libraryId) ||
        families.has(identity)) throw Error('定稿版本或素材引用无效')
    if (asset.entityId && !input.entities.some(e => e.id === asset.entityId)) throw Error('定稿仍在使用该档案')
    if (asset.parentId && !releases.has(asset.parentId)) throw Error('定稿父版本已失效')
    families.add(identity)
  }
  const update = {...input, title: titleOf(input.title), projectIds, revision: existing.revision + 1, updatedAt: Date.now()}
  const data = JSON.stringify(update)
  if (Buffer.byteLength(data) > 64 * 1024 * 1024) throw Error('作品档案超出 64 MiB 上限，请精简描述和多媒体元数据')
  return update
}
