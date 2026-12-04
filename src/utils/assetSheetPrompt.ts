import { ASSET_SHEET_WHITE_BACKGROUND } from './assetSheetBackground'
import type { AssetVisualDesign, Script, StoryProp, Subject } from '@/types'
import { isPhotographicLook, lookFromScript, lookFromTexts, professionalQualityLock, type VisualLook } from './visualStyle'

/** Read explicit style metadata only; dialogue mentioning another medium must not change the art direction. */
export function assetStyleBrief(script?: Pick<Script,'content' | 'style' | 'topic' | 'aesthetic' | 'styleBrief'> | null): string {
  const lines = (script?.content || '').replace(/\*\*/g,'').split('\n').filter(line => /^\s*(?:>\s*)?(?:[-*]\s*)?(?:视觉(?:风格)?|影像|画风|风格|美术(?:风格|方向)?|类型)[：:]/.test(line))
  return lines.flatMap(line => line.replace(/^\s*(?:>\s*)?(?:[-*]\s*)?/,'').split(/[。；，,]/)).filter(part => !/夕阳|黄昏|逆光|湖面|天气|暴风雪|浅景深|青橙/.test(part)).join('；').slice(0,1500)
}
export function visualDesignText(design?: AssetVisualDesign): string {
  if (!design) return ''
  return [`轮廓与比例：${design.silhouette}`,`结构与连接：${design.construction}`,`固有色分区：${design.palette}`,`材料与表面：${design.materials}`,`稳定辨识点：${design.distinctiveFeatures}`,`连续性：${design.continuity}`].join('\n')
}
export function compileAssetSheetPrompt(asset: Subject | StoryProp, kind: 'subject' | 'prop', script?: Script | null, reference = false, fallback?: VisualLook): string {
  const explicit = assetStyleBrief(script)
  const look = explicit ? lookFromTexts(script?.style || fallback?.style || 'cinematic',explicit) : fallback || lookFromScript(script)
  const direction = script?.assetArtDirection
  const style = [explicit || `绘制媒介：${look.medium}`, direction && `全片美术方向：${direction.world}；形状语言：${direction.shapeLanguage}；配色关系：${direction.palette}；材料工艺：${direction.materials}；呈现：${direction.rendering}`].filter(Boolean).join('\n')
  const animal = kind === 'subject' && 'kind' in asset && asset.kind === 'animal'
  const layouts = kind === 'prop'
    ? '1. 完整道具全貌，成套物件全套同框；2. 侧面，交代厚度与零件层次；3. 背面或连接结构；4. 关键功能部位近景。每格保持相同件数、相对比例与款式，不额外添加不同型号。'
    : animal
      ? '1. 头部近景，清楚展示物种、眼鼻与毛色斑纹；2. 全身侧面，四足和尾部完整；3. 全身正面；4. 后侧四分之三视角，展示背部、斑纹及已有鞍具连接。保持动物自然体态，不画成人类站姿。'
      : '1. 面部或身份识别部位特写；2. 全身正面；3. 全身侧面；4. 全身背面。身体完整入框，脚部不裁切，正侧背保持同一比例与中性站姿，手臂略离躯干以看清服装结构。'
  const identity = kind === 'prop' ? `唯一道具：${asset.name}` : `唯一角色：${asset.name}`
  const details = asset.visualDesign ? `已确定外观：${asset.description}\n${visualDesignText(asset.visualDesign)}` : `已确定外观：${asset.description}`
  const material = isPhotographicLook(look)
    ? '保留真人或实物的可信比例、皮肤/毛发/织物/金属微细节；中性均匀柔光，固有色准确，各视图清晰合焦，无戏剧滤镜、浅景深或场景光污染。'
    : `${professionalQualityLock(look.style)} 使用该媒介表现清晰的资产结构，各视图保留同样的材料技法和色彩。`
  return [`【16:9】${identity}的四视图设定板。横向等宽四格，从左到右：${layouts}`,ASSET_SHEET_WHITE_BACKGROUND,style,
    reference ? '已有附件作为身份和外观参考，严格保持其可见特征；文字只补充未被参考图规定的部分。' : '',
    details,`同一资产在所有视图中保持轮廓、结构、配色、纹样位置与磨损一致。${material}`,
    '不画场景、地平线、人物陪衬、文字、编号或水印，不把剧情中的临时湿脏、结冰、破损画进基准设定。'].filter(Boolean).join('\n\n')
}

/** Four-view list ordinals are formatting, unlike dimensions, counts and reference IDs. */
export function stripAssetViewEnumeration(prompt: string): string {
  const views = /(^|[\s；;：:])([1-4])[.．、][ \t]*(?=面部(?:或身份识别部位)?(?:特写|近景)|头像(?:特写|近景)|全身(?:正面|侧面|背面)|头部近景|完整道具全貌|侧面[，,；;。\n]|背面或连接结构|关键功能部位近景|后侧四分之三视角)/gm
  const matches = [...prompt.matchAll(views)]
  if (matches.length !== 4 || new Set(matches.map(match => match[2])).size !== 4) return prompt
  return prompt.replace(views, '$1')
}
