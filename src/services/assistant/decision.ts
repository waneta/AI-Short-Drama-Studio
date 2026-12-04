export type DecisionValue = string | number | boolean | string[]
export type FieldType = 'radio' | 'checkbox' | 'select' | 'input' | 'textarea' | 'inputNumber' | 'switch'
export interface DecisionField {
  field: string
  title: string
  type: FieldType
  options?: string[]
  placeholder?: string
}
export interface AssistantQuestion { title?: string; question: string; options: string[]; fields?: DecisionField[] }
export interface AssistantAnswer { choice?: string; supplement?: string; values?: Record<string,DecisionValue>; skipped?: boolean }
export interface DecisionRecord { question: AssistantQuestion; answer: AssistantAnswer }

function shortText(value: unknown, limit: number, name: string) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) throw Error(name + '为空或过长')
  return value.trim()
}
function choices(raw: unknown) {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 12) throw Error('请提供最多 12 个选项')
  const result = raw.map(v => shortText(v, 300, '选项'))
  if (new Set(result).size !== result.length) throw Error('选项重复')
  return result
}
export function parseQuestion(args: Record<string, unknown>): AssistantQuestion {
  const question = shortText(args.question, 4000, '提问说明')
  const title = args.title === undefined ? undefined : shortText(args.title,100,'卡片标题')
  const options = choices(args.options)
  if (args.fields === undefined) return {title,question,options}
  if (!Array.isArray(args.fields) || args.fields.length > 12 || (args.fields.length && options.length)) throw Error('分组提问最多 12 项，请将选项写入对应字段')
  const seen = new Set<string>()
  const fields = args.fields.map((raw): DecisionField => {
    if (!raw || typeof raw !== 'object') throw Error('提问字段无效')
    const {field,type} = raw
    if (typeof field !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(field) || field in Object.prototype || field === 'prototype' || seen.has(field)) throw Error('字段标识无效或重复')
    seen.add(field)
    if (!['radio','checkbox','select','input','textarea','inputNumber','switch'].includes(type)) throw Error('提问字段类型无效')
    const opts = choices(raw.options)
    if (['radio','checkbox','select'].includes(type) !== !!opts.length) throw Error('选择题必须带选项，其余字段不接受选项')
    return {field,type,title:shortText(raw.title,200,'字段标题'),options:opts,
      placeholder:raw.placeholder === undefined ? undefined : shortText(raw.placeholder,300,'输入提示')}
  })
  return {title,question,options,fields}
}

export function validateAnswer(q: AssistantQuestion, a: AssistantAnswer): AssistantAnswer {
  if (a.skipped) return {skipped:true}
  const choice = a.choice === undefined ? undefined : shortText(a.choice,300,'答案')
  if (choice && !q.options.includes(choice)) throw Error('请选择卡片中提供的答案')
  if (a.supplement !== undefined && typeof a.supplement !== 'string') throw Error('补充回答应为文字')
  const supplement = a.supplement?.trim() || undefined
  if (supplement && supplement.length > 4000) throw Error('补充回答超过 4000 字')
  const values: Record<string,DecisionValue> = {}
  for (const f of q.fields || []) {
    const v = a.values?.[f.field]
    if (v === undefined || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length)) {
      continue
    }
    const valid = f.type === 'checkbox' ? Array.isArray(v) && new Set(v).size === v.length && v.every(s => f.options?.includes(s))
      : f.type === 'radio' || f.type === 'select' ? typeof v === 'string' && f.options?.includes(v)
      : f.type === 'inputNumber' ? typeof v === 'number' && Number.isFinite(v)
      : f.type === 'switch' ? typeof v === 'boolean' : typeof v === 'string' && v.length <= 4000
    if (!valid) throw Error('「' + f.title + '」的答案无效')
    values[f.field] = typeof v === 'string' ? v.trim() : v
  }
  if (Object.keys(a.values || {}).some(key => !q.fields?.some(f => f.field === key))) throw Error('回答含未知字段')
  if (!choice && !supplement && !Object.keys(values).length) return {skipped:true}
  return {choice,supplement,...(q.fields?.length ? {values} : {})}
}
export function decisionSummary(q: AssistantQuestion, a: AssistantAnswer) {
  if (a.skipped) return '已跳过「' + (q.title || q.question) + '」'
  const lines = [a.choice]
  for (const field of q.fields || []) {
    const v = a.values?.[field.field]
    if (v !== undefined) lines.push(field.title + '：' + (Array.isArray(v) ? v.join('、') : v === true ? '是' : v === false ? '否' : v))
  }
  if (a.supplement) lines.push('补充：' + a.supplement)
  return lines.filter(Boolean).join('\n')
}
export const decisionHint = '先读附件与当前阶段手册，沿用已确认内容。目标清楚直接推进。只问会改变结果的缺项：一个分歧用 options，多个相关决定合并为带 title、question 和 fields 的 askUser 卡。每项有唯一 field、title、type，选择题带贴合材料的 options。所有题都可留空，用户可以只写补充。按实际返回的 values 和 supplement 继续；留空的事项保持未定，避免重复追问。跳过不代表同意。确认任务范围与提交生成是两件事。'
export class AssistantTurnStopped extends Error {}
