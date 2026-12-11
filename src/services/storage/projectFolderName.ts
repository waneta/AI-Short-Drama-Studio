/** A single portable folder name, never an absolute or relative path. */
export function projectFolderNameError(name: string): string {
  if (!name.trim()) return '请输入项目文件夹名称'
  if (name !== name.trim() || /[. ]$/.test(name)) return '名称首尾不能有空格，末尾不能是句点'
  if (/^[._]/.test(name)) return '名称不能以句点或下划线开头'
  if (/[\x00-\x1f<>:"/\\|?*\x7f]/.test(name)) return '名称不能包含 / \\ : * ? " < > | 等字符'
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)) return '请换一个文件夹名称'
  if (new TextEncoder().encode(name).length > 240) return '文件夹名称太长，请缩短后重试'
  return ''
}
