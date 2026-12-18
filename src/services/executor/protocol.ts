/** Versioned task protocol shared by the UI, immutable workers, and the local supervisor. */
export const TASK_PROTOCOL = 1
export type TaskStatus = 'queued'|'starting'|'running'|'waiting'|'cancelling'|'succeeded'|'failed'|'cancelled'|'interrupted'|'uncertain'
export const TERMINAL: readonly TaskStatus[] = ['succeeded','failed','cancelled','interrupted','uncertain']
export interface TaskEvent { sequence:number; kind:string; data:any; at:number }
export interface TaskRecord {
  id:string; projectId:string; operation:string; release:string; status:TaskStatus; label:string
  createdAt:number; startedAt?:number; finishedAt?:number; updatedAt:number; error?:string
  conversationId?:string; progress?:string; nodes?:string[]; question?:{id:string;path:string;args:any[]}; conflicts?:string[]
  result?:any; events?:TaskEvent[]; sequence?:number; recovery?:'query'|'stage'|'verify'
}
export interface TaskInput { requestKey:string; projectId:string; operation:string; args:any[]; settings:any; project:any; clientId:string; label?:string }
export const analysisProject=(id:string)=>'executor-kb-'+id
export const OPERATIONS = [
 'knowledge.analyze',
 'runner.grabVideoLastFrameNode','runner.rewriteShotPerformance','runner.optimizeShotVideoPrompt',
 'runner.archivePlayToScriptLibrary','runner.runSavePlay','runner.runGeneratePlay','runner.runExtractStoryboard',
 'runner.runGenerateGroup','runner.runExtractGroup','runner.runScriptNode','runner.runStoryboard','runner.runVideoRemake','runner.rerunVideoRemake',
 'runner.optimizeScenePlatePrompt','runner.optimizeAssetSheetPrompt','runner.optimizeFreeformImagePrompt','runner.optimizeFreeformVideoPrompt','runner.optimizeCoachedCanvasPrompt',
 'runner.runCanvasNode','runner.generateMissingSheets','runner.generateMissingPropSheets','runner.generateMissingBoards','runner.generateMissingPlates',
 'runner.generateMissingImages','runner.ensureShotFrames','runner.generateMissingVideos','runner.generateMissingAudio',
 'runner.generateSubjectSheet','runner.generatePropSheet','runner.generateScenePropSheet','runner.generateScenePlate','runner.generateShotBoard',
 'runner.generateShotImage','runner.generateShotFramePair','runner.generateShotVideo','runner.generateShotAudio','runner.generateFreeformAudio',
 'runner.generateFreeformImage','runner.generateFreeformVideo','runner.regenerateShotFrame','runner.generateSubjectPropSheet',
 'assistant.runAssistantTurn','final.generateFinalCut','speech.buildSpeechWorkflow','classic.generateAllImages',
 'classic.generateCast','classic.generateAllVoices','library.generatePlay','legacy.generateStoryboard'
] as const
export function isTaskOperation(value:unknown):value is typeof OPERATIONS[number] { return typeof value==='string' && (OPERATIONS as readonly string[]).includes(value) }
export function executorWorker() { return typeof window !== 'undefined' && !!(window as any).__JULIU_EXECUTOR_WORKER__ }
export function executorEnabled() { return !executorWorker() && import.meta.env.VITE_TASK_EXECUTOR === 'true' && !(window as any).desktop?.isDesktop }
