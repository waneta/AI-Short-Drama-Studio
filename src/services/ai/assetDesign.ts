import type { AssetArtDirection, AssetVisualDesign, Subject, StoryProp } from '@/types'

export type DesignAsset = { assetKey: string; name: string; kind: string; description: string; role?: string; appearanceOverride?: string }
export const assetDesignSystem = `你是影视美术设计师。本轮只为已确认名单完成一套可制作、可跨镜头复用的资产设计，不新增、合并、删除或重命名资产，不改故事、身份、关系、种类或件数。
先确定全片统一美术方向，再在同一方向下分别设计人物服装、动物坐骑和道具；共享材料工艺与形状语言，但每个角色需要独立剪影和辨识点，不能所有人套同色同款。已有 existingDirection 是锁定的全片美术方向，direction 必须原样返回；只设计 assets 中列出的待更新资产，reusedAssets 是一致性参考，不要再次输出它们。每个字段用一至两句具体描述，不重复抄写完整人物介绍。输出具体可画的结构，不堆“高级、精美、电影级、8K”等空泛词。
【事实与补全】sourceFacts 必须逐字引用 script 中与该资产相关的原句或短语，至少一条；只把原文明确内容记作事实。未指定的外观可以作美术补全，并逐项放 additions；不得把新增年龄、疤痕、服装颜色、文化符号伪称成原文。用户参考图已明确的外观、当前提示词中的手工要求和已有设定优先保留；没有图片像素只可依据提供的参考分析，不得声称看见图片。
【全片方向】direction.world 写题材、时代和真实制作依据；shapeLanguage 写轮廓与纹样规则；palette 写分组配色和主辅色关系；materials 写可信材料与工艺；rendering 写用户指定媒介。原文为西方史诗奇幻就保留此方向，不因角色中文名自动改成中式古装。资产设定板采用白底、中性均匀光、准确固有色，不把场景黄昏、暴风雪、青橙滤镜或浅景深烘焙进资产。
【人物】silhouette 写体型与轮廓差异；construction 写服装层次、裁片、连接方式和鞋靴，支持抬臂、骑乘等既定动作；palette 明确主辅色位置；materials 写面料/皮革/金属的粗糙度与旧化位置；distinctiveFeatures 选2–3个稳定识别点。不要凭空添加战绩、伤疤、武器或剧情关系。
【动物】写物种、体型比例、头部和毛色斑纹；坐骑写鞍、腹带、脚蹬的可用结构与固定位置。不得写成人类脸型、穿鞋或站立人形，原文明确拟人化的除外。
【道具】写形状、尺寸比例或有依据的尺寸、零件连接、材质分区、握持/使用位置与合理磨损；不要凭空断言精确厘米尺寸。成套道具锁定件数、彼此比例、共同制造语言与可区分细节；不要把一对双剑变成一把剑或在各视图随机换款。装饰服从功能和世界观，不靠堆纹样凑字。
continuity 只写稳定外观约束；湿、脏、结冰、破损等剧情变化保留在原角色状态信息，不画进干净基准设定。
只输出 JSON：{"direction":{"world":"","shapeLanguage":"","palette":"","materials":"","rendering":""},"designs":[{"assetKey":"输入中的原键","sourceFacts":["剧本原文片段"],"additions":["新增的具体设计决定；无则空数组"],"silhouette":"","construction":"","palette":"","materials":"","distinctiveFeatures":"","continuity":""}]}。每个输入 assetKey 恰好对应一个设计，所有描述字段必须有具体内容。`

const directionFields = ['world', 'shapeLanguage', 'palette', 'materials', 'rendering'] as const
const designFields = ['silhouette', 'construction', 'palette', 'materials', 'distinctiveFeatures', 'continuity'] as const
function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2400) throw Error(`美术设计缺少有效字段：${field}`)
  return value.trim()
}
export function designAssets(subjects: Subject[], props: StoryProp[]): DesignAsset[] {
  return [...subjects.map(s => ({assetKey:`subject:${s.id}`,name:s.name,kind:s.kind,description:s.description,role:s.role})),
    ...props.map(p => ({assetKey:`prop:${p.id}`,name:p.name,kind:'prop',description:p.description}))]
}
export function normalizeAssetDesign(raw: any, assets: DesignAsset[], script: string) {
  const direction = Object.fromEntries(directionFields.map(field => [field, text(raw?.direction?.[field], field)])) as unknown as AssetArtDirection
  if (!Array.isArray(raw?.designs) || raw.designs.length !== assets.length) throw Error('美术设计数量与资产名单不一致')
  const expected = new Set(assets.map(asset => asset.assetKey)), designs = new Map<string, AssetVisualDesign>()
  for (const row of raw.designs) {
    if (!expected.has(row?.assetKey) || designs.has(row.assetKey)) throw Error('美术设计出现重复或未知资产')
    if (!Array.isArray(row.sourceFacts) || !row.sourceFacts.length || row.sourceFacts.some((fact: unknown) => typeof fact !== 'string' || !fact.trim() || !script.includes(fact))) throw Error('美术设计的原文依据未在剧本中找到')
    if (!Array.isArray(row.additions) || row.additions.some((item: unknown) => typeof item !== 'string' || !item.trim())) throw Error('美术补全必须单独列出')
    const design = Object.fromEntries(designFields.map(field => [field,text(row[field],field)])) as unknown as AssetVisualDesign
    designs.set(row.assetKey,{...design,sourceFacts:[...new Set<string>(row.sourceFacts)],additions:[...new Set<string>(row.additions)]})
  }
  return { direction, designs }
}
export function applyAssetDesign<T extends Subject | StoryProp>(asset: T, design: AssetVisualDesign): T {
  return {...asset,visualDesign:design,description:[asset.description,design.silhouette,design.construction,design.palette,design.materials,design.distinctiveFeatures].join('；')}
}


/** Stable keys contain only the input facts and design context, never generated ids or timestamps. */
export async function assetInputKey(value: unknown): Promise<string> {
  const stable = (v:any):any => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,stable(v[k])])) : v
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(stable(value))))
  return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('')
}
type DesignedAsset = Subject | StoryProp
const sameAsset = (a:DesignedAsset,b:DesignedAsset) => a.name.trim()===b.name.trim() && ('kind' in a ? a.kind : 'prop')===('kind' in b ? b.kind : 'prop')
function appearanceOverride(old?:DesignedAsset) {
  const cache=old?.visualDesignCache
  return cache ? old!.description!==cache.outputDescription ? old!.description : cache.appearanceOverride || '' : ''
}
async function designKey(asset:DesignedAsset,context:unknown,old?:DesignedAsset) {
  const {assetKey,...facts}=designAssets('kind' in asset?[asset]:[],'kind' in asset?[]:[asset])[0]
  return assetInputKey({version:1,facts,context,stateVariants:(asset as Subject).stateVariants,props:(asset as Subject).props,fromReference:(asset as Subject).fromReference,references:old?.referenceAssetIds||[],appearanceOverride:appearanceOverride(old)})
}
function validPriorDesign(asset:DesignedAsset,script:string) {
  const d=asset.visualDesign
  return !!d && designFields.every(k=>typeof d[k]==='string'&&!!d[k].trim())
    && Array.isArray(d.additions) && d.additions.every(a=>typeof a==='string')
    && Array.isArray(d.sourceFacts) && d.sourceFacts.length>0 && d.sourceFacts.every(f=>typeof f==='string'&&!!f.trim()&&script.includes(f))
}
export function hasAssetDirection(direction?:AssetArtDirection): direction is AssetArtDirection {
  return !!direction && directionFields.every(k=>typeof direction[k]==='string'&&!!direction[k].trim())
}
export async function prepareAssetDesigns(subjects:Subject[],props:StoryProp[],oldSubjects:Subject[],oldProps:StoryProp[],context:unknown,script:string) {
  const pending:DesignAsset[]=[],reused:DesignAsset[]=[]
  const prepare=async<T extends DesignedAsset>(asset:T,previous:T[]):Promise<T>=>{
    const old=previous.find(p=>sameAsset(asset,p)),key=await designKey(asset,context,old)
    const target=designAssets('kind' in asset?[asset]:[],'kind' in asset?[]:[asset])[0]
    if(old?.visualDesignCache?.version===1 && old.visualDesignCache.inputKey===key && validPriorDesign(old,script)) {
      reused.push(target)
      return {...asset,description:old.description,visualDesign:old.visualDesign,visualDesignCache:old.visualDesignCache,visualDesignPending:false}
    }
    const override=appearanceOverride(old)
    pending.push({...target,...(override?{appearanceOverride:override}:{})})
    return {...asset,description:old?.description || asset.description,visualDesign:old?.visualDesign,visualDesignCache:old?.visualDesignCache,visualDesignPending:true}
  }
  return {subjects:await Promise.all(subjects.map(s=>prepare(s,oldSubjects))),props:await Promise.all(props.map(p=>prepare(p,oldProps))),pending,reused}
}
export async function completeAssetDesign<T extends DesignedAsset>(asset:T,design:AssetVisualDesign,context:unknown,old?:DesignedAsset):Promise<T> {
  const override=appearanceOverride(old),result=applyAssetDesign({...asset,description:override || asset.description},design)
  return {...result,visualDesignPending:false,visualDesignCache:{version:1,inputKey:await designKey(asset,context,old),sourceDescription:asset.description,outputDescription:result.description,...(override?{appearanceOverride:override}:{})}}
}
