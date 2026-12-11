import type { StageObject } from './previs'

export interface DirectorImage {
  id: string
  name: string
}
export interface ObjectEdit {
  before: StageObject | null
  after: StageObject | null
}
export interface DirectorMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  images?: DirectorImage[]
  edits?: ObjectEdit[]
  applied?: boolean
}
export interface DirectorChat {
  messages: DirectorMessage[]
  draft: string
  images: DirectorImage[]
}
