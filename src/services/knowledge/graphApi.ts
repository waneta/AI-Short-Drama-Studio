import {knowledgeRPC} from './api'
import type {Work,SourceInfo} from './types'
import type {GraphPage,GraphQuery} from './graphTypes'

/** Author data stays on the local knowledge endpoint. The server resolves the
 * saved work and its current edition again rather than trusting a UI snapshot. */
export function queryGraph(work:Work,info:SourceInfo|null,query:GraphQuery={}){
  return knowledgeRPC<GraphPage>({op:'graph',workId:work.id,revision:work.revision,expectedVersion:info?.version||0,query})
}

export type FactRevision={
  revision:number;observedAt:number;edition:number
  action:'baseline'|'update'|'create'|'delete'|'restore'
  payload:import('./types').StoryEvent|import('./types').Entity|import('./types').Relation|null
}
export type FactHistory={asOf:number;rows:FactRevision[];next?:number}
export function queryFactHistory(work:Work,info:SourceInfo|null,kind:string,factId:string,asOf:number,before?:number){
  return knowledgeRPC<FactHistory>({op:'history',scope:'author',workId:work.id,revision:work.revision,
    expectedVersion:info?.version||0,kind,factId,asOf,before})
}
