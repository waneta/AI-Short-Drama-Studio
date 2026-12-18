export type MemoryKind='idea'|'rule'|'preference'|'experience'
export const memoryKinds:Record<MemoryKind,string>={idea:'创意',rule:'设定',preference:'偏好',experience:'经验'}
export interface WorkMemory {
  id:string; version:number; kind:MemoryKind; text:string; evidence:string; status:'draft'|'confirmed'|'archived'
  entityId?:string; branch:string; start:number; end?:number; reveal:number; createdAt:number
}
