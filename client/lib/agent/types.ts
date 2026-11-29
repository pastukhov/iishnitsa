export type AgentState =
  | "IDLE"
  | "RECEIVE_INPUT"
  | "BUILD_CONTEXT"
  | "THINK"
  | "DECIDE"
  | "ACT"
  | "OBSERVE"
  | "UPDATE_STATE";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ResponsesOutputItem {
  type: string;
  status?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  content?: (
    | { type: "output_text"; text: string }
    | { type: "refusal"; refusal: string }
  )[];
}

export interface ChatCompletionMessage {
  role: "user" | "assistant" | "system" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** Retained within a run to continue a stateless Responses tool turn. */
  responsesOutput?: ResponsesOutputItem[];
}

export interface OpenAIFunction {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: any;
  };
}

export type AgentMode = "chat" | "tool" | "observe";

export type ModelTier = "cheap" | "standard" | "premium";

export interface ModelCapabilities {
  supportsVision: boolean;
  supportsTools: boolean;
  supportsAudio: boolean;
  supportsStreaming: boolean;
  maxContextTokens?: number;
  tier?: ModelTier;
}

export interface ModelCatalogEntry {
  model: string;
  providerId: string;
  capabilities: ModelCapabilities;
  priority?: number;
}

export interface LLMUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface AgentDecision {
  model: string;
  toolChoice?: "auto" | "none";
  mode: AgentMode;
  capabilities: ModelCapabilities;
  reason?: string;
}
