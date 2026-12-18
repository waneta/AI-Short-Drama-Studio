import type {SourceRef} from './types'

export type GraphKind='entity'|'event'|'relation'|'episode'|'decision'|'asset'|'look'|'stage'|'skill'|'canvas'|'memory'
export const graphKinds:Record<GraphKind,string>={entity:'档案',event:'事件',relation:'关系',episode:'分集',decision:'制作决定',asset:'资产定稿',look:'角色造型',stage:'场景',skill:'技能',canvas:'画布节点',memory:'作品记忆'}
export type GraphNode={key:string;kind:GraphKind;id:string;title:string;detail:string;source?:SourceRef;episodeId?:string;
  relation?:{from:string;label:string;to:string}}
export type GraphLink={from:string;to:string;label:string}
export type GraphQuery={related?:boolean;episodeId?:string;viewerId?:string;query?:string;kind?:GraphKind;focus?:string;offset?:number;neighborOffset?:number}
export type GraphPage={related?:{node:GraphNode;why:string}[];indexHint?:string;counts:Partial<Record<GraphKind,number>>;total:number;items:GraphNode[];focus?:GraphNode;neighbors:{node:GraphNode;link:GraphLink}[];neighborTotal:number;episodes:GraphNode[]}
export const graphKey=(kind:GraphKind,id:string)=>kind+':'+id
export const GRAPH_PAGE=20
