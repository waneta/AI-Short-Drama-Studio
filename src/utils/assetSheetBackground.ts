/** Asset sheets use a painted white background, independently of image-provider defaults. */
export const ASSET_SHEET_WHITE_BACKGROUND =
  '背景必须为不透明的无缝纯白（#FFFFFF），四格共用同一白底。禁止透明或半透明背景、抠图输出和棋盘格。'

/** Keep user-authored designs intact while applying the asset sheet's background contract. */
export function ensureAssetSheetWhiteBackground(prompt: string): string {
  const lock = `${ASSET_SHEET_WHITE_BACKGROUND}禁止灰色/米色影棚、渐变、地面线、阴影底板、风景、室内陈设、路人或任何环境。`
  const next = prompt
    .replace(/干净浅色棚拍背景（无风景、无路人）/g, lock)
    .replace(/中性灰影棚背景/g, '无缝纯白背景（#FFFFFF）')
    .replace(/浅色棚拍背景/g, '无缝纯白背景（#FFFFFF）')
    .replace(/浅色干净背景/g, '无缝纯白背景（#FFFFFF）')
    .trim()
  return next.includes(ASSET_SHEET_WHITE_BACKGROUND) ? next : `${lock}\n\n${next}`.trim()
}
