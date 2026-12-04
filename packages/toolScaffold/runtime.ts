export interface ToolContext {
  discussion: boolean
  canAsk: boolean
  toolNames: string[]
  call(action: Record<string, unknown>, signal?: AbortSignal, timeoutMs?: number): Promise<string>
}
export interface AgentToolDefinition {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
  promptGuidelines?: string[]
  execute(id: string, args: any, signal?: AbortSignal): Promise<{ content: { type: 'text'; text: string }[]; details?: unknown }>
}
export interface ToolPlugin {
  validateConfig(config: Record<string, unknown>): Record<string, unknown>
  createTools(context: ToolContext & { config: Record<string, unknown> }): AgentToolDefinition[] | Promise<AgentToolDefinition[]>
}
export const objectSchema = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: 'object', properties, required, additionalProperties: false })
export const textResult = (text: string) => ({ content: [{ type: 'text' as const, text }] })
