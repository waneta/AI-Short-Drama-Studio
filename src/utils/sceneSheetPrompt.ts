import type { Scene, Script, SceneVisualDesign } from '@/types'
import { assetStyleBrief } from './assetSheetPrompt'
import { lookFromScript, type VisualLook } from './visualStyle'

export function sceneDesignText(design?: SceneVisualDesign): string {
  if (!design) return ''
  return [`空间布局：${design.layout}`,`尺度关系：${design.scale}`,`建筑与地形：${design.architecture}`,`材质与表面：${design.materials}`,`核心地标：${design.landmarks}`,`光源位置：${design.lighting}`,`连续性：${design.continuity}`,`状态选择：${design.stateVariants}`].join('\n')
}
export function compileSceneSheetPrompt(scene: Scene, script?: Script | null, fallback?: VisualLook): string {
  const direction = script?.assetArtDirection, look = fallback || lookFromScript(script)
  const main = scene.mainAnchor?.trim() || '剧本明确的主地标'
  return [`【16:9】「${scene.name}」无人场景锚点设定图。正好 4 格，2 列 × 2 行，等大细线分隔，左上→右上→左下→右下。`,
    assetStyleBrief(script) || `呈现媒介：${look.medium}`,
    direction && `全片美术方向：${direction.world}；形状语言：${direction.shapeLanguage}；配色关系：${direction.palette}；材料工艺：${direction.materials}；呈现：${direction.rendering}`,
    `已确定的环境：${scene.description}`,
    sceneDesignText(scene.visualDesign),
    `原有锚点清单：${scene.anchors || main}。时辰与光线：${scene.lighting || '遵循剧本环境；未定时四格共用同一基准光照'}。`,
    `1. 全景空镜，完整交代前中后景、入口、可通行区域与主锚「${main}」的相对位置；\n2. 主锚近景，保留周围结构衔接，展示地标轮廓、建筑或地形构造与材质；\n3. 地面与站位区，交代主锚到动线的距离比例、地面模块和高差；\n4. 光源或次锚，展示主光开口或天光方向、遮挡、阴影走向及次锚相对位置。`,
    '四格是同一地点、同一时段和同一天气状态的不同观察角度。以主地标为固定空间参照，入口、结构、地形、尺度、材料分区与光源世界方向不随机位翻转。原文有多种状态时只呈现同一基准状态，不把昼夜或破损前后混在一张图。',
    '保留真实环境背景与空间纵深，各格看清结构、接缝和材料；光照遵循本场景时辰、天气和光源，不额外套通用滤镜或浅景深。自然场景保持原有地貌，不凭空增添建筑或剧情通道。',
    '画面不得出现人物、人脸、手脚、剪影、路人、人群、模特、假人、人形雕像、玻璃或镜面人影、动物；不放人作比例尺。四格禁止标题、编号、说明文字、字幕、logo、水印、空白格，禁止合并成一张风景图。'
  ].filter(Boolean).join('\n\n')
}

/** Strip only a complete known view list, leaving measurements and @references intact. */
export function stripSceneViewEnumeration(prompt: string): string {
  const views = /(^|[\s；;：:])([1-4])[.．、][ \t]*(?=全景空镜|主锚(?:近景|特写)|地面(?:与站位区|\s*\/\s*站位区)|光源或次锚)/gm
  const matches = [...prompt.matchAll(views)]
  return matches.length===4 && new Set(matches.map(m=>m[2])).size===4 ? prompt.replace(views,'$1') : prompt
}
