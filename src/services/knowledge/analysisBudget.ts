import type {Chapter} from './types'

export const outputLimit=4200
export type AnalysisBudget={batches?:number;yuan?:number;inputPrice?:number;outputPrice?:number}
export type AnalysisRequest={
  id:string;revision:number;version:number;range:[number,number];budget:AnalysisBudget;expectedCodexRevision?:string
}
const price=(input:number,output:number,budget:AnalysisBudget)=>
  (input*(budget.inputPrice||0)+output*(budget.outputPrice||0))/1_000_000
export function validateBudget(budget:AnalysisBudget) {
  for(const n of [budget.inputPrice,budget.outputPrice,budget.yuan,budget.batches]){
    if(n!=null&&(!Number.isFinite(n)||n<0||n>1e9))throw Error('请检查单价与预算，不能填写负数或无效数字。')
  }
  if(budget.batches!=null&&(!Number.isSafeInteger(budget.batches)||budget.batches<1))
    throw Error('批次上限请填写正整数。')
  if(budget.yuan!=null&&(!budget.yuan||!budget.inputPrice||!budget.outputPrice))
    throw Error('设置金额上限时，请填写大于 0 的金额和两项模型单价。')
}
// Preview works without loading thousands of original chapters into the browser.
// Completed chapters are filtered by the caller. Partial chapters err high.
export function estimateAnalysis(eligible:Chapter[],budget:AnalysisBudget) {
  const batches=eligible.reduce((n,c)=>n+Math.ceil(c.chars/6300),0)
  const chars=eligible.reduce((n,c)=>n+c.chars,0)
  const input=Math.ceil(chars*1.2)+batches*1200
  const output=batches*outputLimit
  return {batches,input,output,yuan:price(input,output,budget),seconds:batches*60}
}
// Use the actual serialized messages including chapter summaries and aliases.
// Reserve UTF-8 bytes plus wrapper overhead and all requested output tokens.
// Provider-specific tokenization, reasoning and account charges remain external.
export function analysisMeter(budget:AnalysisBudget) {
  validateBudget(budget)
  let batches=0, yuan=0
  return (messages:unknown)=>{
    if(budget.batches!=null&&batches>=budget.batches)throw Error('已达到本轮 '+budget.batches+' 批上限。核对余量后可继续。')
    const bound=new TextEncoder().encode(JSON.stringify(messages)).length+1024
    const reserve=price(bound,outputLimit,budget)
    if(budget.yuan!=null&&yuan+reserve>budget.yuan+1e-12)
      throw Error('本轮已预留 '+yuan.toFixed(4)+' 元，下一批需再预留 '+reserve.toFixed(4)+' 元，超过 '+budget.yuan+' 元上限。本批未发送。')
    yuan+=reserve
    batches++
    return {batches,yuan}
  }
}
export function validateAnalysis(input:AnalysisRequest,count:number) {
  if(!input||!Array.isArray(input.range)||input.range.length!==2||
    !input.range.every(Number.isSafeInteger)||input.range[0]<1||input.range[1]<input.range[0]||input.range[1]>count)
    throw Error('分析范围不在当前原文中，请重新选章。')
  validateBudget(input.budget)
}
