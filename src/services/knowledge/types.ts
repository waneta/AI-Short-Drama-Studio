export interface WorkSummary { id:string; title:string; revision:number; updatedAt:number; projectIds:string[] }
export interface Cursor {
  // story & audience positions, source access up to chapter (1 based), optionally paragraph
  time:number; reveal:number; chapter:number; paragraph?:number; branch:string
}
export interface Episode extends Cursor { sourceVersion?:number; plan?: import('./planning').EpisodePlan;  id:string; projectId:string; title:string; order:number; fromChapter:number; brief:string; handoff:string; eventIds:string[] }
export type EntityKind='角色'|'地点'|'道具'|'招式'|'势力'|'规则'
export interface SourceRef { hashAtSource?:string; reviewedThrough?:number;  chapter:number; paragraph:number; version:number; chunkId?:string }
export interface Entity { time?:number; id:string; name:string; kind:EntityKind; aliases:string[]; description:string; reveal:number; source?:SourceRef; inferred?:boolean; rejected?:boolean; edited?:boolean }
export interface Relation { edited?:boolean; inferred?:boolean; rejected?:boolean;id:string; from:string; to:string; label:string; reveal:number; time:number; end?:number; branch:string; source?:SourceRef}
export interface Change {entityId:string; key:string; value:string; end?:number; knownBy?:string[]}
export interface StoryEvent { causeIds?:string[]; boundary?:string; knownBy?:string[];id:string; title:string; description:string; time:number; reveal:number; branch:string; entityIds:string[]; changes:Change[]; source?:SourceRef; inferred?:boolean; rejected?:boolean; edited?:boolean}
export interface NodeBinding extends Partial<Cursor> { memoryBranch?:string; exceptions?:string[];  viewerId?:string; entityIds?:string[]; excluded?:string[]; note?:string; shotId?:string }
export interface Work extends WorkSummary {
  eventBranches?:import('./eventBranches').EventBranch[]
  knowledgeLedger?:import('./factLedger').LedgerRevision[]
  productionSupplements?:import('./productionReview').ProductionSupplement[]
  screenReleases?:import('./screenReleases').ScreenRelease[]
  lab?:import('./lab').LabEntry[]
  storyMarks?:import('./storyMarks').StoryMark[]
  feedback?:import('./feedback').AudienceNote[]
  grants?:import('./grants').Grant[]
  receipts?:import('./grants').Receipt[]
  beliefs?:import('./beliefs').CharacterBelief[]
  memoryBranches?:import('./memoryBranches').MemoryBranch[]
  memories?:import("./memoryTypes").WorkMemory[]
  planning?:import('./planning').Planning
  stages?:import('./stages').StageLibrary
  delivery?:import('./delivery').Delivery
  designs?:import('./design').DesignLibrary
  decisions?:import('./design').Decision[]
  style:string; episodes:Episode[]; entities:Entity[]; relations:Relation[]; events:StoryEvent[]
  // bindings keyed by projectId then nodeId
  bindings:Record<string,Record<string,NodeBinding>>
  assets:SeriesAsset[]
  analysis?:Record<string,unknown>
}
export type SeriesPartRole = 'portrait' | 'body' | 'turnaround' | 'expression' | 'main' | 'costume' | 'accessory'
export interface SeriesPart {
  role: SeriesPartRole
  libraryId: string
  filename: string
  kind: 'image' | 'video' | 'audio'
  sourceAssetId?: string
  signature?: number[]
}
export interface SeriesAsset {
  id: string
  familyId: string
  parentId?: string
  name: string
  entityId: string
  version: number
  description: string
  libraryId: string
  parts: SeriesPart[]
  sourceProjectId?: string
  createdAt: number
}
export interface Chapter { unchangedSince?:number;  number:number; title:string; paragraphs:number; chars:number; hash:string }
export interface SourceInfo {firstVersion?:number; version:number; name:string; chapters:Chapter[]; warnings:string[]; indexed:number; total:number; changedChapters?:number[]; newChunks?:number; hash?:string}
export interface Chunk extends SourceRef { chunkId:string; text:string; endParagraph:number }
export interface Hit extends Chunk {score:number; reason:string}

export type RecycleKind = 'clear' | 'source' | 'work'
export interface TrashEntry {
  id: string
  workId: string
  title: string
  kind: RecycleKind
  deletedAt: number
  revision: number
  version: number
  chapters: number
  chunks: number
  episodes: number
  projects: number
  facts: number
  assets: number
}
