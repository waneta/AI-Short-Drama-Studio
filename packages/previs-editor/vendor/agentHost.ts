export type HostSkill = {
  name: string
  displayName: string
  description: string
}
export function parseSkillCommand(
  text: string,
): { name: string; rest: string } | undefined {
  const match = /^\s*\/skill:(\S+)(?:\s+([\s\S]*))?$/.exec(text)
  return match ? { name: match[1]!, rest: (match[2] ?? '').trim() } : undefined
}

export type NodeAiTool = {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute(
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): unknown | Promise<unknown>
}
