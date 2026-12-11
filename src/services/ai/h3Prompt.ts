/** MiniMax H3 提示词：按素材用途选择基础三字段或参考六字段；台词只进 <d>。 */

import { ambientVideoPrompt } from './videoSpeechPolicy'
import writingGuide from '@/skills/h3-prompt-writing.md?raw'
import type { AspectRatio, Shot } from '@/types'
import { englishOrOmit, h3NameMap, h3UniqueName } from '@/utils/h3Names'
import { stripFrameLead, type VideoPromptStyle } from '@/utils/shotPrompt'
import {
  isPlaceholderSpokenLine,
  looksLikeShotDirection,
  spokenTextOnly,
  stripSpokenStageDirection
} from './dialogue'
import { normalizeForSpeech } from './tts'
import { callLLM, getAIMode } from './client'
import { parseJsonRobust } from '@/utils/jsonRepair'

export interface H3ImageSlot {
  index: number
  kind: 'character' | 'scene' | 'board' | 'extra'
  name: string
  sourceName?: string
  job: string
}

export interface H3PromptInput {
  skillPrompt?: string
  productionNotes?: string
  /** 中文内容表现，或用户已写好的官方全文。 */
  prompt: string
  aesthetic?: string
  audioDescription?: string
  voiceover?: string
  voiceMode?: 'dialogue' | 'voiceover' | 'none'
  speakerHint?: string
  /**
   * 说话角色的音色描述（中文，来自人物节点 voicePrompt）。
   * 台词本身是中文，所以这里不进 englishOrOmit，直接跟在说话人后面。
   */
  speakerVoice?: string
  /**
   * 本镜出场人物各自的声音描述（中文，来自人物卡 voicePrompt）。
   * 必须写在提示词最开头，紧跟「图几是谁」，否则会被正文中文清洗一起抹掉。
   */
  voiceRoster?: string
  speakerName?: string
  /** 画面里实际出镜的人，画外音时必须闭嘴。 */
  onScreenNames?: string[]
  sceneName?: string
  sceneDescription?: string
  sceneLighting?: string
  sceneAnchor?: string
  shotTitle?: string
  imageAssignments?: string[]
  /** 按提交顺序的图槽：图1是谁、哪张是场景、哪张是看板。 */
  imageSlots?: H3ImageSlot[]
  duration: number
  width?: number
  height?: number
  aspectRatio?: AspectRatio
  cameraMovement?: Shot['cameraMovement']
  shotSize?: string
  blocking?: string
  eyeline?: string
  continuity?: string
  purpose?: string
  mode?: 'I2VA' | 'T2VA' | 'R2VA' | 'FL2VA' | 'L2VA'
  audioReferenceCount?: number
  promptStyle?: VideoPromptStyle
  signal?: AbortSignal
}

type LabeledSlot = {
  kind: 'character' | 'scene' | 'board' | 'extra'
  picture: number
  subject?: number
  name: string
  sourceName?: string
}

export function detectDialogueLanguage(text: string): string {
  const value = text.trim()
  if (/[぀-ヿ]/.test(value)) return 'Japanese'
  if (/[가-힯]/.test(value)) return 'Korean'
  if (/[㐀-鿿]/.test(value)) return 'Chinese'
  return 'English'
}

/** 台词/旁白原词进入标签，语言按实际内容确定。 */
export function h3SpokenTag(spoken: string): string {
  const line = sanitizeDialogue(spoken, true)
  if (!line) return ''
  return `<d>[${detectDialogueLanguage(line)}] ${line}</d>`
}

export function isOfficialH3Prompt(text: string): boolean {
  if (isH3FillTemplate(text)) return false
  const fields = /^subject_definitions\s*:/im.test(text) ? refFields : baseFields
  const headers = [...text.matchAll(/^(subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music)\s*:/gim)]
  return headers.length === fields.length && fields.every((field, i) => headers[i][1].toLowerCase() === field && !!extractField(text, field))
}

/** 官方 FL2VA 首行：Picture 1=0.00s，Picture 2=片尾。 */
export function ensureFl2vaLead(prompt: string, duration: number): string {
  const body = stripAlignment(prompt)
  const last = lastShotNumber(body)
  return `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot ${last}) aligns with the ${duration.toFixed(2)}-second mark of the target video.\n\n${body}`

}

/** 只有槽位和套话、没有这一镜具体戏的空模板 */
export function isH3FillTemplate(text: string): boolean {
  const t = String(text || '')
  return (
    /hands, clothing and the air in the place start to move/i.test(t) ||
    /brows, eyes and mouth show a specific emotion, not a blank stare/i.test(t) ||
    /the core action completes, residual breath and eye motion remain/i.test(t) ||
    /Play the following director notes/i.test(t)
  )
}

/** Spoken words and quoted lettering retain their original language. */
const originalLanguageFragments = /<d>[\s\S]*?<\/d>|"[^"\n]*"|“[^”\n]*”/gi

export function isMessyH3Prompt(text: string): boolean {
  return isH3FillTemplate(text) || cjkOutsideSpokenTags(text)
}

function cjkOutsideSpokenTags(text: string): boolean {
  return /[㐀-鿿]/.test(text.replace(originalLanguageFragments, ''))
}

export function stripCjkOutsideSpokenTags(text: string): string {
  return text.split(/(<d>[\s\S]*?<\/d>|"[^"\n]*"|“[^”\n]*”)/gi)
    .map((part, i) => i % 2 ? part : part.replace(/[㐀-鿿]+/g, '')).join('')
}

function looksLikeSpokenDialogue(text: string): boolean {
  const line = String(text || '').trim()
  if (!line || isPlaceholderSpokenLine(line) || looksLikeShotDirection(line)) return false
  if (line.length > 48) return false
  if (/图\s*\d+|Camera language|Performance direction|时长|画风|场记|integrated_multimodal|Reference pictures/i.test(line)) {
    return false
  }
  if (line.length <= 4 && !/[。！？!?，、]/.test(line)) return false
  return /[\u3400-\u9fff]/.test(line)
}

function sanitizeDialogue(text: string, trusted = false): string {
  const line = stripSpokenStageDirection(
    normalizeForSpeech(spokenTextOnly(trusted ? text.replace(/^[A-Za-z][A-Za-z .'-]{0,40}[：:]\s*/, '') : text))
      .replace(/<\/?d>/gi, '')
      .replace(/\[[^\]]{0,120}\]/g, '')
  )
    .replace(/\s+/g, ' ')
    .trim()
  if (!line || isPlaceholderSpokenLine(line) || looksLikeShotDirection(line)) return ''
  if (!trusted && !looksLikeSpokenDialogue(line)) return ''
  return line
}

/** 已写成官方稿时，把 <d> 里的场记清掉；标本格式的说话人/口型提示保留在括号里。 */
export function sanitizeDTagContents(text: string): string {
  return String(text || '')
    .replace(/<d>\s*(\[[^\]]*\])?\s*([\s\S]*?)<\/d>/gi, (_, bracket, inner) => {
      const line = sanitizeDialogue(inner, true)
      if (!line) return ''
      const meta = String(bracket || '').trim()
      if (meta.includes(',')) return migrateDescription(`<d>${meta} ${line}</d>`)
      return `<d>[${detectDialogueLanguage(line)}] ${line}</d>`
    })
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 按行拆对白，去掉「人物名：」后只留要进 <d> 的原词。场记/时长轴/图号不能当台词。 */
export function spokenCueLines(voiceover: string): string[] {
  return String(voiceover || '')
    .split(/\r?\n/)
    .map((line) => sanitizeDialogue(line, true))
    .filter((line) => line && !isPlaceholderSpokenLine(line) && !looksLikeShotDirection(line))
}

export function formatH3Timestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(Number(seconds) * 1000))
  const m = Math.floor(totalMs / 60_000)
  const rest = totalMs % 60_000
  const s = Math.floor(rest / 1000)
  const ms = rest % 1000
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`
}

/** 一条成片内部的 [Shot 1/2/3] 时间切分，不是画布上的多个分镜节点。 */
export function h3InternalShotPlan(
  duration: number,
  spokenCount = 0
): Array<{ index: number; at?: string; beat: string }> {
  const total = Math.max(5, Math.min(10, Number(duration) || 5))
  const want = spokenCount >= 3 ? 3 : spokenCount === 2 ? 2 : total >= 8 ? 3 : total >= 6 ? 2 : 1
  const count = Math.min(3, Math.max(1, want))
  if (count === 1) return [{ index: 1, beat: total.toFixed(2) }]
  if (count === 2) {
    const cut = Math.min(3, Math.max(2, Math.round(total / 2)))
    return [
      { index: 1, beat: cut.toFixed(2) },
      { index: 2, at: formatH3Timestamp(cut), beat: (total - cut).toFixed(2) }
    ]
  }
  return [
    { index: 1, beat: '3.00' },
    { index: 2, at: formatH3Timestamp(3), beat: '3.00' },
    { index: 3, at: formatH3Timestamp(6), beat: Math.max(1, total - 6).toFixed(2) }
  ]
}

function extractField(text: string, name: string): string {
  const re = new RegExp(
    `${name}\\s*:\\s*([\\s\\S]*?)(?=\\n\\s*(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music)\\s*:|$)`,
    'i'
  )
  return (text.match(re)?.[1] || '').trim()
}

export function buildH3ImageSlots(
  entries: Array<{ kind: 'character' | 'scene' | 'board' | 'extra' | 'keyframe'; name?: string }>
): H3ImageSlot[] {
  const map = h3NameMap(entries.filter((entry) => entry.kind === 'character').map((entry) => entry.name))
  let place = 0
  let extra = 0
  return entries.map((entry, i) => {
    const index = i + 1
    if (entry.kind === 'character') {
      const name = (entry.name && map[entry.name]) || h3UniqueName(entry.name, index, 'person')
      return {
        index,
        kind: 'character',
        name,
        sourceName: entry.name,
        job: `<Subject identity from Picture ${index}> ${name} is the person in <Picture ${index}>. Lock only this person's face, hair, body, age and outfit. Do not generate a four-view grid or extra people.`
      }
    }
    if (entry.kind === 'scene') {
      place += 1
      const name = h3UniqueName(entry.name, place, 'place')
      return {
        index,
        kind: 'scene',
        name,
        sourceName: entry.name,
        job: `${name} is the location in <Picture ${index}>. Lock only space, materials, weather and light. Use ONE unified place. Do not generate a four-panel grid.`
      }
    }
    if (entry.kind === 'keyframe') {
      return {
        index,
        kind: 'board' as const,
        name: 'the four-panel keyframe',
        sourceName: entry.name,
        job: `<Picture ${index}> is a 2x2 four-panel keyframe for [Shot 1] (exactly 4 cells). Action order only. Never copy the grid, borders, or play four stills as a slideshow.`
      }
    }
    if (entry.kind === 'extra') {
      extra += 1
      return {
        index,
        kind: 'extra',
        name: `user reference ${extra}`,
        sourceName: entry.name,
        job: `<Picture ${index}> is an additional user reference. Match people, clothing, product, setting or style from this image. Do not treat it as another first frame, a grid, or a slideshow.`
      }
    }
    return {
      index,
      kind: 'board',
      name: 'the storyboard',
      job: `<Picture ${index}> is a storyboard reference for [Shot 1], defining viewpoint, subject placement, and shot order. Never copy panels, borders, sketches, or a slideshow of stills.`
    }
  })
}

function slotsOf(input: H3PromptInput): H3ImageSlot[] {
  if (input.imageSlots?.length) return input.imageSlots
  const assigns = input.imageAssignments ?? []
  if (!assigns.length) return []
  return assigns.map((text, i) => {
    const index = i + 1
    const cleaned = String(text || '').trim()
    if (/storyboard/i.test(cleaned)) {
      return { index, kind: 'board' as const, name: 'the storyboard', job: cleaned }
    }
    if (/scene plate|location|SCENE PLATE/i.test(cleaned)) {
      return { index, kind: 'scene' as const, name: `Place ${index}`, job: cleaned }
    }
    return { index, kind: 'character' as const, name: `Person ${index}`, job: cleaned }
  })
}

function labeledSlots(input: H3PromptInput): LabeledSlot[] {
  let subject = 0
  return slotsOf(input).map((slot) => {
    if (slot.kind === 'board' || slot.kind === 'extra') {
      return { kind: slot.kind, picture: slot.index, name: slot.name, sourceName: slot.sourceName }
    }
    subject += 1
    return {
      kind: slot.kind,
      picture: slot.index,
      subject,
      name: slot.name,
      sourceName: slot.sourceName
    }
  })
}

/** 人设/场景/看板多图参考走 Ref2VA；单张作为成片第一帧才走 I2VA。 */
export function isRef2VA(input?: H3PromptInput): boolean {
  if (!input) return false
  if (input.mode) return input.mode === 'R2VA'
  const slots = slotsOf(input)
  return slots.length > 0 || Boolean(input.audioReferenceCount)
}

function identityLabel(slot: LabeledSlot): string {
  const source = String(slot.sourceName || '').trim()
  const en = String(slot.name || '').trim()
  const zh = source && /[㐀-鿿]/.test(source) ? `「${source}」` : ''
  if (zh && (!en || /^Person\s+\d+$/i.test(en) || /^Place\s+\d+$/i.test(en))) return zh
  if (zh) return `${en}${zh}`
  if (source && source !== en) return `${en}「${source}」`
  return en || `reference ${slot.picture}`
}

/** 必须写进成片提示词：图1是谁、图2是谁。身份锁定，不是首帧。 */
export function pictureIdentityBlock(input: H3PromptInput): string {
  const slots = labeledSlots(input)
  if (!slots.length) return ''
  const lines = slots.map((slot) => {
    const who = identityLabel(slot)
    if (slot.kind === 'character') {
      return `图${slot.picture}：${who} / <Picture ${slot.picture}> is this person's character design. Lock face, hair, body, age and outfit. Identity reference only, not the first frame.`
    }
    if (slot.kind === 'scene') {
      return `图${slot.picture}：${who} / <Picture ${slot.picture}> is the location. Lock space, materials, weather and light. One unified place.`
    }
    if (slot.kind === 'board') {
      return `图${slot.picture} / <Picture ${slot.picture}> is a storyboard or keyframe for blocking and order only. Never show the grid, panels or labels on screen.`
    }
    return `图${slot.picture}：${who} / <Picture ${slot.picture}> is additional reference. Match people, clothing, product, setting or style from this image.`
  })
  return `Reference pictures (follow this mapping exactly):\n${lines.join('\n')}`
}

export function promptHasPictureIdentity(text: string, count: number): boolean {
  if (count <= 0) return true
  const src = String(text || '')
  for (let i = 1; i <= count; i++) {
    const hit = new RegExp(
      `(?:图\\s*${i}\\s*[/：:=是]|<Picture\\s*${i}>\\s+is this person's|<Picture\\s*${i}>\\s+is the location|<Picture\\s*${i}>\\s+is additional|<Picture\\s*${i}>\\s+is a storyboard)`,
      'i'
    ).test(src)
    if (!hit) return false
  }
  return true
}

/** 用代码写死的图1/图2/图3 身份块覆盖模型稿；不依赖模型自觉写。 */
export function ensurePictureIdentity(prompt: string, input: H3PromptInput): string {
  if (isOfficialH3Prompt(prompt)) return prompt
  const block = pictureIdentityBlock(input)
  if (!block) return String(prompt || '').trim()
  let src = String(prompt || '').trim()
  // 清掉旧的 Reference pictures / 残缺图号段，再强制插入权威映射
  src = src
    .replace(/Reference pictures\s*\([^)]*\)\s*:[\s\S]*?(?=\n\s*\[Shot\s*\d+\]|\n\s*(?:镜头|景别与运镜|画面与动作依据)\s*[：:]|\n\s*Camera language\s*:|\n\s*overall_soundscape\s*:|$)/i, '')
    .replace(/(?:^|\n)(?:图\s*\d+\s*[/：:=是][^\n]*\n)+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (/integrated_multimodal_description\s*:/i.test(src)) {
    return src.replace(/(integrated_multimodal_description\s*:\s*)/i, `$1${block}\n\n`)
  }
  return `${block}\n\n${src}`
}

/**
 * 人物声音必须紧跟「图几是谁」写清楚：谁的声音是什么样，开口就按这个来。
 * 用代码插入，不依赖模型自觉，也不让旧稿里残缺的音色段落留在正文中间。
 */
export function ensureVoiceRoster(prompt: string, roster: string): string {
  if (isOfficialH3Prompt(prompt)) return prompt
  const block = String(roster || '').trim()
  if (!block) return String(prompt || '')
  const src = String(prompt || '')
    .replace(/人物声音[^\n]*(?:\r?\n(?!\r?\n)[^\n]*)*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!src) return block
  const lines = src.split('\n')
  let last = -1
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s*图\s*\d+\s*[/：:=是]/.test(line)) {
      last = i
      continue
    }
    // 图号块结束（遇到空行或正文起手）就停，别把正文里的图号也算进来
    if (last >= 0 && (!line.trim() || /^\[Shot\s*\d+\]/i.test(line))) break
  }
  if (last >= 0) {
    lines.splice(last + 1, 0, '', block)
    return lines.join('\n').replace(/\n{3,}/g, '\n\n')
  }
  return `${block}\n\n${src}`
}

function englishSpeaker(input: H3PromptInput, fallback: string): string {
  const raw = String(input.speakerName || '').trim()
  if (!raw) return fallback
  const hit = slotsOf(input).find(
    (slot) => slot.kind === 'character' && (slot.sourceName === raw || slot.name === raw)
  )
  if (hit) return hit.name
  const map = h3NameMap([raw, ...(input.onScreenNames ?? [])])
  return map[raw] || h3UniqueName(raw, 1)
}

function subjectDefinitions(input: H3PromptInput): string {
  const lines: string[] = []
  for (const slot of labeledSlots(input)) {
    const pic = `<Picture ${slot.picture}>`
    if (slot.kind === 'board') {
      lines.push(
        `${pic} is a storyboard reference for [Shot 1], defining viewpoint, subject placement, and shot order.`
      )
      continue
    }
    if (slot.kind === 'extra') {
      lines.push(
        `${pic} is an additional user reference. Match people, clothing, product, setting or style from this image. Do not copy a grid or treat it as another first frame.`
      )
      continue
    }
    if (slot.kind === 'scene') {
      const extra = englishOrOmit(input.sceneLighting)
      lines.push(
        extra
          ? `<Subject ${slot.subject}> is ${slot.name} in ${pic}, a unified location with ${extra}.`
          : `<Subject ${slot.subject}> is ${slot.name} in ${pic}, the location for [Shot 1].`
      )
      continue
    }
    lines.push(
      `<Subject ${slot.subject}> is ${slot.name} in ${pic}, the person whose face, hair, body, age and outfit must stay locked.`
    )
  }
  return lines.join('\n')
}

function retentionAnalysis(input: H3PromptInput): string {
  return labeledSlots(input)
    .map((slot) => {
      if (slot.kind === 'board') {
        return `<Picture ${slot.picture}> (storyboard for [Shot 1]): weak_reference - viewpoint, blocking and order only; the panel grid never appears on screen.`
      }
      if (slot.kind === 'extra') {
        return `<Picture ${slot.picture}> (additional user reference): fully_preserved - people, clothing, product, setting or style from this image.`
      }
      if (slot.kind === 'scene') {
        return `<Subject ${slot.subject}> (appears in [Shot 1]): fully_preserved - space, materials, weather and light from <Picture ${slot.picture}>.`
      }
      return `<Subject ${slot.subject}> (appears in [Shot 1]): fully_preserved - face, hair, body, age and outfit from <Picture ${slot.picture}>.`
    })
    .join('\n')
}

/** 从节点原文里抠台词：只认 d 标签、引号、「台词/对白」行、喊出「…」。整段场记绝不拆成台词。 */
export function extractSpokenFromNotes(text: string): string[] {
  const raw = String(text || '')
  if (!raw.trim()) return []
  const fromTags = [...raw.matchAll(/<d>\s*(?:\[[^\]]*\]\s*)?([\s\S]*?)<\/d>/gi)].map(m => m[1].trim()).filter(Boolean)
  if (fromTags.length || /(?:integrated_multimodal_description|detailed_description)\s*:/i.test(raw)) return fromTags
  const out: string[] = []
  const cues = /^(?:[ \t]*)(?:台词|对白|口播|旁白|Dialogue|Voiceover)\s*[：:]\s*([^\n]+)|(?:轻声说|小声说|喊道|叫道|说道|喊出|问道|回答|说|问|答|\basks|\bwhispers|\bshouts)\s*[：:]?\s*[“「"‘]([^”」"’\n]+)[”」"’]/gim
  for (const match of raw.matchAll(cues)) {
    const line = (match[2] || match[1].replace(/^[^：:\n]{1,24}[：:]\s*/, ''))
      .trim().replace(/^[“「"](.+)[”」"]$/, '$1')
    if (line && !isPlaceholderSpokenLine(line)) out.push(line)
  }
  return out
}

export function nodeTextHasSpeech(text: string): boolean {
  const t = String(text || '')
  if (extractSpokenFromNotes(t).length) return true
  if (/没有台词|无对白|不说话|无口播|No dialogue/i.test(t)) return false
  if (/<d\s*>/i.test(t) && !/<d>\s*\[[^\]]+\]\s*(?:无|没有|无对白|none|N\/A)\s*<\/d>/i.test(t)) return true
  return /(?:喊出|喊道|叫道|叫着|轻声说|小声说|小声喊)/.test(t)
}

export function nodeTextForbidsSpeech(text: string): boolean {
  const t = String(text || '')
  if (extractSpokenFromNotes(t).length) return false
  return /没有台词|无对白|不说话|无口播|No dialogue/i.test(t)
}

/** 空台词套话、脏稿或缺图号身份时，打开节点/出视频要重写。 */
export function compiledH3PromptNeedsRebuild(text: string | undefined): boolean {
  const t = String(text || '').trim()
  if (!t) return true
  if (isOfficialH3Prompt(t)) return false
  if (isLifelessH3Prompt(t)) return true
  if (/<d>\s*\[(?:Chinese|English|Japanese|Korean)\]\s*(?:无|没有|无对白|无台词|none|N\/A)\s*<\/d>/i.test(t)) {
    return true
  }
  if (/says(?: in an off-screen voiceover)?:\s*<d>\s*\[Chinese\]\s*无\s*<\/d>/i.test(t)) return true
  if (/Person 1 \(S1\) in Place 1\.\s*The camera holds a static shot\.\s*Gaze stays on the scene/i.test(t)) {
    return true
  }
  // 有参考图却完全没写 图1/图2，视为残稿（身份块由 ensurePictureIdentity 再补）

  return false
}

/** 识别旧版“按模板填词”的无生机成片稿。 */
export function isLifelessH3Prompt(text: string | undefined): boolean {
  const t = String(text || '')
  if (!t.trim()) return true
  const repeatedStatic = (t.match(/camera holds a static shot/gi) || []).length >= 2
  const genericTimeline =
    /Begin with the opening frame[\s\S]*Faces show a specific reaction[\s\S]*Hold the last expression and let the frame breathe/i.test(t)
  const restrainedConflict =
    /no pan, tilt, or zoom/i.test(t) && /restrained camera move|push-in|pull-out|pan right|tilt up|arc around/i.test(t)
  const genericPerformance =
    /Play the emotional change of this beat in order[\s\S]*Avoid calm exposition/i.test(t)
  return isH3FillTemplate(t) || (repeatedStatic && genericTimeline) || genericPerformance || restrainedConflict
}

export interface H3PromptValidation {
  valid: boolean
  issues: string[]
}

export function validateH3Prompt(prompt: string, expectedDialogue?: string | string[], duration?: number): H3PromptValidation {
  const issues: string[] = []
  if (!isOfficialH3Prompt(prompt)) issues.push('字段不完整或顺序错误')
  const summary = extractField(prompt, 'summary')
  if (summary && !/^\[?(?:reference generation|audio reference|audio reuse|keyframe completion|video editing|video continuation)/i.test(summary)) {
    issues.push('summary 缺少任务类型')
  }
  if (isMessyH3Prompt(prompt)) issues.push('正文须用英文，台词和双引号内的画内文字保留原文')
  if (isLifelessH3Prompt(prompt)) issues.push('请按剧情描述实际可见的镜头动作')
  const body = extractField(prompt, 'detailed_description') || extractField(prompt, 'integrated_multimodal_description')
  const shots = [...body.replace(originalLanguageFragments, '').matchAll(/\[Shot (\d+)\]([^\[]*)/gi)]
  if (!shots.length) issues.push('缺少 [Shot 1]')
  let lastCut = 0
  for (const [index, shot] of shots.entries()) {
    if (Number(shot[1]) !== index + 1) issues.push('镜号应从 1 开始顺排')
    if (!index) {
      if (/^\s*At \d{2}:\d{2}/i.test(shot[2])) issues.push('首镜不加时间码')
      continue
    }
    const cut = shot[2].match(/^\s*At (\d{2}):([0-5]\d)\.(\d{3}),?\s+the (?:camera|shot) (?:cuts|transitions|changes|switches) to\b/i)
    const seconds = cut && Number(cut[1]) * 60 + Number(cut[2]) + Number(cut[3]) / 1000
    if (seconds == null || seconds <= lastCut || (duration != null && seconds >= duration)) issues.push('后续切镜须用递增且位于段内的时间码和切镜短语')
    if (seconds != null) lastCut = seconds
  }
  if (/from\s+\d+(?:\.\d+)?s?\s+to\s+\d+(?:\.\d+)?s/i.test(prompt)) {
    issues.push('H3 正文不要写 From 0.00s to …；用连续叙事写开幅、动作起幅、发展和收住')
  }
  if (/【环境光影】|【画面演进】|【角色声音签名】/.test(prompt)) {
    issues.push('混入了中文分区，H3 不认这套格式')
  }
  if (/\bThis shot is\s*\./i.test(prompt)) issues.push('镜头标题形成残句 This shot is.')
  if (/\bLocation facts\s*:/i.test(prompt)) issues.push('场景资料被重复追加为 Location facts')
  if (/(?:台词|对白|旁白|口播)\s*[：:]\s*[^：:\n]{0,16}\s*[：:]\s*(?:$|\n|Location facts)/i.test(prompt)) {
    issues.push('正文残留空台词标签；台词只能出现在 d 标签内')
  }

  const expectedLines = Array.isArray(expectedDialogue) ? expectedDialogue : spokenCueLines(expectedDialogue || '')
  const expectedJoined = expectedLines.join(' ')
  const tagged = [...prompt.matchAll(/<d>\s*\[[A-Za-z][A-Za-z -]*\]\s*([\s\S]*?)<\/d>/gi)].map((m) =>
    m[1].replace(/\s+/g, ' ').trim()
  )
  if (tagged.length !== (prompt.match(/<d>/gi) || []).length || tagged.length !== (prompt.match(/<\/d>/gi) || []).length) {
    issues.push('每个 d 标签应仅包含语言标记和原词')
  }
  if (expectedJoined) {
    for (const match of body.matchAll(/<d>/gi)) {
      const lead = body.slice(0, match.index).split(/<\/d>|\[Shot \d+\]/i).pop() || ''
      if (!/\(S[1-9]\d*\)[^\n]{0,350}$/i.test(lead.trimEnd())) {
        issues.push('台词前须标明说话人 (S1)、(S2) 等')
        break
      }
    }
    if (!/<d>\s*\[Chinese\]/i.test(prompt) && /[㐀-鿿]/.test(expectedJoined)) {
      issues.push('中文台词/旁白必须写成 <d>[Chinese] 原词</d>')
    }
    const wanted = expectedLines.length ? expectedLines : [expectedJoined]
    if (wanted.length !== tagged.length || wanted.some((line, i) => tagged[i] !== line)) {
      issues.push('台词必须写在 <d>[Chinese] 原词</d> 里，且与口播原文一致')
    }
    if (tagged.some((line) => !wanted.some((e) => e === line))) {
      issues.push('d 标签里出现了不该朗读的内容')
    }
    const outsideTags = prompt.replace(originalLanguageFragments, '')
    if (wanted.some((line) => line.length >= 4 && outsideTags.includes(line))) {
      issues.push('台词原文在 d 标签外重复出现')
    }
  } else if (tagged.length) {
    issues.push('无对白镜头不得出现 <d> 台词标签')
  }
  return { valid: issues.length === 0, issues }
}


const baseFields = ['integrated_multimodal_description','overall_soundscape','non_diegetic_music'] as const
const refFields = ['subject_definitions','summary','retention_analysis','detailed_description','overall_soundscape','non_diegetic_music'] as const
type H3Fields = Partial<Record<typeof baseFields[number] | typeof refFields[number], string>>

function stripAlignment(text: string): string {
  return text.trim().replace(/^(?:For the target video, at 0\.00 seconds|How the reference pictures align with the target video)[^\n]*\n*/i,'').trim()
}

function lastShotNumber(prompt: string): number {
  const description = extractField(prompt, 'integrated_multimodal_description') || prompt
  const shots = description.replace(originalLanguageFragments, '').matchAll(/\[Shot (\d+)\]/gi)
  return Math.max(1, ...Array.from(shots, match => Number(match[1])))
}

function formatFields(fields: H3Fields, input: H3PromptInput) {
  const body = (isRef2VA(input) ? refFields : baseFields).map(key => key + ':\n' + fields[key]?.trim()).join('\n\n')
  if (input.mode === 'FL2VA') return ensureFl2vaLead(body, input.duration)
  if (input.mode === 'I2VA') return 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\n' + body
  if (input.mode === 'L2VA') {
    const last = lastShotNumber(body)
    return `How the reference pictures align with the target video — <Picture 1> (from [Shot ${last}]) aligns with the ${input.duration.toFixed(2)}-second mark of the target video.\n\n${body}`
  }
  return body
}

/** Convert the previous editor's roster and delivery brackets without dropping the shot or its dialogue. */
function migrateDescription(text: string) {
  return text.replace(/^Reference pictures \(follow this mapping exactly\):\s*$/gim,'')
    .replace(/^图\s*(\d+)\s*[/：:=是]\s*/gm, '<Picture $1> — ')
    .replace(/<d>\s*\[([^,\]]+),\s*([^\]]+)\]\s*([\s\S]*?)<\/d>/gi, (_tag, lang, delivery, words) => `(${delivery.trim()}) <d>[${lang.trim()}] ${words.trim()}</d>`)
    .replace(/\n{3,}/g,'\n\n').trim()
}

function spokenForCompilation(input: H3PromptInput) {
  if (input.voiceMode === 'none') return []
  const tagged = extractSpokenFromNotes(input.prompt)
  if (input.voiceover?.trim()) {
    const speech = input.voiceover.trim()
    if (tagged.join('\n') === speech) return tagged
    return speech.split(/\r?\n/).map(line => line.replace(/^[^：:\n]{1,24}[：:]\s*/, '').trim()).filter(Boolean)
  }
  return tagged
}

function applySpokenPlan(body: string, input: H3PromptInput) {
  if (input.voiceMode === 'none') return ambientVideoPrompt(body.replace(/(\[Shot 1\]) +(?=(台词|对白|口播|旁白|Dialogue|Voiceover)\s*[：:])/i, '$1\n'))
  const lines = spokenForCompilation(input)
  if (!lines.length) return body
  const tags = [...body.matchAll(/<d>\s*\[[^\]]*\]\s*([\s\S]*?)<\/d>/gi)]
  const exact = lines.length === tags.length && tags.every((m,i) => m[1].trim() === lines[i])
  if (exact && (!input.voiceMode || (input.voiceMode === 'voiceover') === /says in an off-screen voiceover/i.test(body))) return body
  const speakers = new Map<string,number>()
  const spoken = lines.map((line,index) => {
    const name = input.voiceover?.split(/\r?\n/)[index]?.match(/^([^：:\n]{1,24})[：:]/)?.[1]?.trim() || input.speakerName
    const voiceover = input.voiceMode === 'voiceover'
    const who = englishSpeaker({...input,speakerName:name},voiceover ? 'The narrator' : 'The speaker')
    const speaker = name || who
    if (!speakers.has(speaker)) speakers.set(speaker, speakers.size + 1)
    const id = speakers.get(speaker)
    const tag = `<d>[${detectDialogueLanguage(line)}] ${line}</d>`
    return voiceover ? `${who} (S${id}) says in an off-screen voiceover: ${tag} while the visible lips remain completely closed.`
      : `${who} (S${id}) says: ${tag}`
  })
  // Strip declared lines before adding trusted speech, including a declaration at the head of a draft.
  const unspoken = body.replace(/(\[Shot 1\]) +(?=(台词|对白|口播|旁白|Dialogue|Voiceover)\s*[：:])/i, '$1\n')
  return [ambientVideoPrompt(unspoken), ...spoken].join('\n')
}

/** Deterministic mode conversion for existing editor drafts and provider submission. */
export function composeH3VideoPrompt(input: H3PromptInput): string {
  // Keep the editor's reference paragraph when an official draft is rebuilt field by field.
  const paragraphs = input.prompt.split(/\n[ \t]*\n/)
  const bindings: string[] = []
  const action = paragraphs.map(paragraph => {
    const lines = paragraph.split('\n')
    const start = lines.findIndex(line => /^(?:参考绑定[:：]|【资产绑定】)$/.test(line.trim()))
    if (start < 0) return paragraph
    let end = start + 1
    while (end < lines.length && !/^(?:【|[a-z_]+\s*:)/i.test(lines[end].trim())) end++
    bindings.push(lines.splice(start, end - start).join('\n'))
    return lines.filter(line => line.trim() !== '【资产绑定结束】').join('\n')
  }).filter(Boolean).join('\n\n')
  const source = stripAlignment(stripFrameLead(action)).replace(/【人声控制：(后期TTS|H3出镜对白|H3画外口播|无口播)】[\s\S]*?【剧流人声控制结束】/g, '').trim()
  const ref = isRef2VA(input)
  const previous = (field: string) => extractField(source,field)
  const structured = previous('detailed_description') || previous('integrated_multimodal_description')
  let body = migrateDescription(structured || source)
  if (!body && !bindings.length) return ''
  if (!/\[Shot 1\]/i.test(body)) body = '[Shot 1] ' + body
  const fields: H3Fields = {
    overall_soundscape: previous('overall_soundscape') || input.audioDescription || 'Scene ambience and synchronized physical sounds.',
    non_diegetic_music:previous('non_diegetic_music') || 'N/A'
  }
  body = applySpokenPlan(body, input)
  if (input.voiceMode === 'none') {
    const sound = fields.overall_soundscape || ''
    fields.overall_soundscape = /<d>|\b(dialogue|voiceover|speaking|speech|voices?|singing)\b|对白|旁白|说话/i.test(sound)
      ? 'Scene ambience and synchronized physical sounds.' : sound
  }
  if (ref) {
    const audio = Array.from({length:input.audioReferenceCount || 0},(_,i)=>`<Audio ${i+1}>`)
    fields.subject_definitions = previous('subject_definitions') || [subjectDefinitions(input),...audio.map(a => a+' supplies reference sound.')].filter(Boolean).join('\n') || 'N/A'
    fields.summary = previous('summary') || (audio.length ? '[reference generation + audio reference]' : '[reference generation]') + ' Render the described scene using the bound references.'
    fields.retention_analysis = previous('retention_analysis') || [retentionAnalysis(input),...audio.map(a => a+': reference.')].filter(Boolean).join('\n') || 'N/A'
    fields.detailed_description = body
    if (bindings.length) fields.subject_definitions += '\n' + bindings.join('\n\n')
  } else fields.integrated_multimodal_description = [body, ...bindings].filter(Boolean).join('\n\n')
  return formatFields(fields,input)
}

export async function compileH3OfficialPrompt(input: H3PromptInput): Promise<string> {
  if (getAIMode() === 'mock') return composeH3VideoPrompt(input)
  const referenceMode = isRef2VA(input)
  const keys = referenceMode ? refFields : baseFields
  const guide = referenceMode
    ? await import('@/skills/h3-prompt-writing/references/ref-en.txt?raw')
    : await import('@/skills/h3-prompt-writing/references/base-en.txt?raw')
  const dialogue = spokenForCompilation(input)
  const messages = [
    { role:'system' as const, content:writingGuide.slice(writingGuide.indexOf('# MiniMax')) + '\n\n' + guide.default +
      '\nReturn one JSON object of string fields for this mode only: ' + keys.join(', ') +
      '. The host writes the alignment line. Preserve source events, reference identities, motivated camera movement, dialogue ownership/order and voice delivery. Use the source language only for spoken words and quoted on-screen text. Do not narrate signs. Provide no additional keys.' },
    ...(input.skillPrompt ? [{role:'system' as const,content:input.skillPrompt}] : []),
    { role:'user' as const, content:JSON.stringify({mode:input.mode, seconds:input.duration, references:slotsOf(input),
      audioReferences:input.audioReferenceCount || 0, style:input.aesthetic, aspect:input.aspectRatio, camera:input.cameraMovement,
      shotSize:input.shotSize, blocking:input.blocking, eyeline:input.eyeline, continuity:input.continuity,
      place:[input.sceneName,input.sceneDescription,input.sceneAnchor,input.sceneLighting], sound:input.audioDescription,
      voiceMode:input.voiceMode, voice:input.speakerVoice, castVoices:input.voiceRoster, speechSource:input.voiceover, productionNotes:input.productionNotes,
      requiredDialogue:dialogue, source:input.prompt}) }
  ]
  let issue = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await callLLM({messages, jsonMode:true, temperature:0.45, maxTokens:5500, timeoutMs:240_000, signal:input.signal})
    try {
      const fields = parseJsonRobust(resp.content) as H3Fields
      for (const key of keys) if (typeof fields?.[key] !== 'string' || !fields[key]?.trim()) throw Error('缺少字段 '+key)
      const prompt = formatFields(fields,input)
      const check = validateH3Prompt(prompt, dialogue, input.duration)
      if (!check.valid) throw Error(check.issues.join('；'))
      if (input.voiceMode === 'voiceover' && dialogue.length && !/says in an off-screen voiceover/i.test(prompt)) throw Error('画外音缺少说话方式')
      return prompt
    } catch (e) {
      issue = e instanceof Error ? e.message : String(e)
      messages.push({role:'user',content:'请修正并完整返回对应字段。'+issue+'\n上一稿：'+resp.content})
    }
  }
  const local = composeH3VideoPrompt(input)
  if (validateH3Prompt(local, dialogue, input.duration).valid) return local
  throw Error('H3 提示词未通过格式校验，原稿已保留：' + issue)
}
