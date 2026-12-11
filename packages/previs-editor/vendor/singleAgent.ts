
export type AgentContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type AgentToolResult = { content: AgentContent[]; details: unknown };
export type CreationImage = { name: string; dataUrl: string };
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
/** 宿主提问器（askUser）发来的提问，字段与宿主 QuestionRequest 一致；sessionId/callId 用来回答。 */
export type AgentQuestionField = { field: string; title: string; type: "input" | "textarea" | "radio" | "checkbox" | "select" | "inputNumber" | "switch"; required?: boolean; options?: string[]; placeholder?: string };
export type AgentQuestion = { sessionId: string; callId: string; title: string; question: string; options?: string[]; fields?: AgentQuestionField[] };
export type AgentQuestionAnswer = { answer?: string; values?: Record<string, string | number | boolean | string[] | null>; skipped?: boolean; cancelled?: boolean };
/** 生成途中用户发的“引导”：插件在下一次世界工具结果里交给模型（宿主 singleAgent 没有引导入口）。 */
export type AgentSteering = { id: string; text: string };
export type CreationProgress =
  | { type: "tool"; id: string; name: string; label: string; status: "running" | "success" | "error" | "interrupted"; detail?: string; args?: unknown; result?: string }
  | { type: "thinking"; id: string; text: string; done?: boolean }
  | { type: "text"; id: string; text: string; done?: boolean }
  | { type: "status"; message: string; warning?: boolean }
  | { type: "image"; id: string; label: string; src: string }
  | { type: "question"; id: string; question: AgentQuestion }
  | { type: "steered"; ids: string[] }
  | { type: "complete" };
export async function answerAgentQuestion(_question: AgentQuestion, _answer: AgentQuestionAnswer) { throw new Error("此问答属于旧版对话，请重新发送消息"); }
