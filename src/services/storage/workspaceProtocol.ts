import type { Asset, Project, ScriptDoc, LibraryFolder } from '../../types'
export interface WorkspaceInfo { id: string; root: string; version: 1 }
export type DiskProject = Project & { storageRevision?: number }
export interface LegacyAsset { meta: Asset; bytes: number; thumbBytes?: number }
export interface LegacySnapshot {
  projects: Project[]
  assets: LegacyAsset[]
  scripts: Array<{ meta: ScriptDoc; markdown: string }>
  folders: LibraryFolder[]
  memories: Record<string, string>
}
export interface ImportPlan {
  id: string; clientId: string; fingerprint: string; completed: boolean
  projects: Record<string, string>; assets: Record<string, string>; scripts: Record<string, string>
}
export interface AssetUpload { id: string; meta: Asset; bytes: number; thumbBytes?: number }

export interface WorkspaceProjectFolder {
  name: string
  path: string
  empty: boolean
  projectId?: string
  projectName?: string
  unavailableReason?: string
}
export interface WorkspaceProjectFolders {
  root: string
  folders: WorkspaceProjectFolder[]
}
