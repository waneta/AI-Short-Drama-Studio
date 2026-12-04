/** Persisted source anchors and camera-independent world state for planned storyboards. */
export interface StoryDialogue {
  id: string
  speaker: string
  subjectId?: string
  mode: 'dialogue' | 'voiceover'
  text: string
}
export interface StoryBeat {
  id: string
  text: string
  sceneHint?: string
  sourceStart: number
  sourceEnd: number
  dialogues: StoryDialogue[]
}
export interface ShotWorldState {
  positions: Record<string,string>
  gaze: Record<string,string>
  propOwners: Record<string,string>
  environment: string
}
export interface PlannedShot {
  id: string
  sourceKey: string
  sourceBeatIds: string[]
  title: string
  purpose: string
  cutReason: string
  transition: 'continuous' | 'time-jump' | 'scene-change'
  duration: number
  sceneId: string
  subjectIds: string[]
  propIds: string[]
  shotSize: string
  cameraMovement: 'push' | 'pull' | 'pan' | 'tilt' | 'static' | 'orbit'
  startState: ShotWorldState
  endState: ShotWorldState
}
export interface StoryboardPlan {
  shots: PlannedShot[]
}
export interface ShotPerformanceBeat {
  start: number
  end: number
  action: string
  camera: string
  environment: string
  dialogueIds: string[]
}
export interface PlannedShotDetail {
  shotId: string
  visualPrompt: string
  blocking: string
  eyeline: string
  propFocus: string
  audioDescription: string
  performance: ShotPerformanceBeat[]
}
export interface ShotPlanCheckpoint {
  version: 1
  inputKey: string
  plan: StoryboardPlan
  details: Record<string,PlannedShotDetail>
  reviewed?: boolean
}
