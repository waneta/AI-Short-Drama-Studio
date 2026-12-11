import type { Placement, PrevisStage, StageCamera, StageObject, StageView } from '@/types/previs'

export type TransformMode = 'translate' | 'rotate' | 'scale'

export function frameDimensions(ratio: number, longEdge: number): [number, number]
export function createStageRenderer(
  canvas: HTMLCanvasElement,
  changed: (v: StageView) => void,
  picked: (id: string) => void,
  transformed: (id: string, change: Partial<Placement>) => void,
  interactive?: boolean
): {
  resize(width: number, height: number): void
  setNavigationEnabled(enabled: boolean): void
  setTransformMode(mode: TransformMode): void
  setEnvironment(settings?: PrevisStage['environment']): void
  update(objects: StageObject[], shot: StageCamera, activeId: string, overview: boolean,
    options?: { editable?: boolean; poseGuides?: boolean; guides?: boolean; hidePerformers?: boolean }): void
  setView(view: StageView, paint?: boolean): void
  capture(view: StageView, ratio: number): Promise<Blob>
  dispose(): void
}

export function renderStageCover(stage: PrevisStage): string
