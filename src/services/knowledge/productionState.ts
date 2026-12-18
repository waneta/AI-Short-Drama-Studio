import type {Cursor, Work} from './types'
import type {Period} from './design'

export function inPeriod(p:Period,c:Cursor) {
  return p.branch===c.branch && p.start<=c.time && (p.end==null || c.time<p.end) && p.reveal<=c.reveal
}

export function decisionValues(w:Work,id:string,c:Cursor) {
  return (w.decisions||[]).filter(d=>d.entityId===id&&d.field&&inPeriod(d,c))
}

export const costumeField=(key?:string)=>!!key&&/衣|服|造型|装束|穿着|发型|发色|配饰|妆容/.test(key)
export const settingField=(key?:string)=>!!key&&/布景|场景|光线|灯光|天气|环境|时辰/.test(key)
export const visualField=(key?:string)=>costumeField(key)||settingField(key)

// Apply only to a freshly reconstructed projection. Event history and original
// quotations remain intact, so expiring a decision restores the story state.
export function applyDecisions(w:Work,c:Cursor,ids:Set<string>,values:Record<string,Record<string,string>>) {
  for(const d of w.decisions||[]){
    if(!d.field||!ids.has(d.entityId)||!inPeriod(d,c))continue
    const state=values[d.entityId]??=Object.create(null)
    state[d.field]=d.text
  }
}
