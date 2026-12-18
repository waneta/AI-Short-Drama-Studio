export type Settings = {title:string;style:string}
export type SettingsField = keyof Settings
export type SettingsDraft = {
  id:string
  workId:string
  createdAt:number
  revision:number
  sourceVersion:number
  base:Settings
  edited:Settings
}
export type SettingsConflict = {field:SettingsField;base:string;current:string;edited:string}
export type SettingsPreview = {token:string;conflicts:SettingsConflict[];appliedRevision?:number}
export type SettingsChoices = Partial<Record<SettingsField,'current'|'edited'>>

export const settingsDraftAge = 7*24*60*60*1000
