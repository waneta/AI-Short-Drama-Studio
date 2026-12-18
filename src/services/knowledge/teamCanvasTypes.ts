export interface TeamCanvasNode {
  id:string
  label:string
  type:string
  x:number
  y:number
}
export interface TeamCanvasAsset {
  id:string
  name:string
  kind:'image'|'video'|'audio'
  bytes:number
}
export interface TeamCanvasSummary {
  project:string
  episode:string
  title:string
  revision:number
}
export interface TeamCanvas extends TeamCanvasSummary {
  nodes:TeamCanvasNode[]
  edges:{source:string;target:string}[]
  assets:TeamCanvasAsset[]
}
export interface TeamCanvasSource extends TeamCanvasSummary {
  sourceTag:string
  active:boolean
  nodes:TeamCanvasNode[]
  assets:TeamCanvasAsset[]
}
