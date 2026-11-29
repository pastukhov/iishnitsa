import type {
  AgentDecision,
  ChatCompletionMessage,
  OpenAIFunction,
  ResponsesOutputItem,
  ToolCall,
} from "@/lib/agent/types";

export function buildResponsesRequest(
  model: string,
  messages: ChatCompletionMessage[],
  tools: OpenAIFunction[],
  toolChoice: AgentDecision["toolChoice"],
  textOnly?: boolean,
) {
  const input: object[] = [];
  for (const message of messages) {
    if (message.responsesOutput) {
      input.push(...message.responsesOutput);
      continue;
    }
    const { role, content } = message;
    if (role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.tool_call_id,
        output: typeof content === "string" ? content : JSON.stringify(content),
      });
      continue;
    }
    if (content !== null) {
      input.push({
        role,
        content: Array.isArray(content)
          ? content.map((part) =>
              part.type === "image_url"
                ? {
                    type: "input_image",
                    image_url: part.image_url.url,
                    detail: "auto",
                  }
                : {
                    type: role === "assistant" ? "output_text" : "input_text",
                    text: part.text,
                  },
            )
          : content,
      });
    }
    for (const call of message.tool_calls ?? []) {
      input.push({
        type: "function_call",
        call_id: call.id,
        ...call.function,
      });
    }
  }

  return {
    model,
    input,
    stream: true,
    store: false,
    ...(textOnly
      ? { max_output_tokens: 1024 }
      : { include: ["reasoning.encrypted_content"] }),
    ...(tools.length
      ? {
          tools: tools.map(({ type, function: definition }) => ({
            type,
            ...definition,
            strict: false,
          })),
          tool_choice: toolChoice ?? "auto",
        }
      : {}),
  };
}

interface CompletedResponse {
  status: string;
  output: ResponsesOutputItem[];
  usage?: { input_tokens: number; output_tokens: number; total_tokens: number };
}

export function readCompletedResponse(
  response: CompletedResponse,
  textOnly?: boolean,
) {
  if (response?.status !== "completed" || !Array.isArray(response.output)) {
    throw new Error("Incomplete OpenAI Responses stream");
  }

  const toolCalls: ToolCall[] = [];
  const ids = new Set<string>();
  let text = "";
  for (const item of response.output) {
    if (item.type === "message") {
      for (const part of item.content ?? []) {
        if (part.type === "output_text" && typeof part.text === "string") {
          text += part.text;
        }
        if (part.type === "refusal" && typeof part.refusal === "string") {
          text += part.refusal;
        }
      }
    }
    if (item.type !== "function_call") continue;
    if (textOnly) throw new Error("Text-only tools denied");
    const { call_id: id, name, arguments: args } = item;
    if (
      (item.status != null && item.status !== "completed") ||
      typeof id !== "string" ||
      !id.trim() ||
      ids.has(id) ||
      typeof name !== "string" ||
      !name.trim() ||
      typeof args !== "string"
    ) {
      throw new Error("Invalid OpenAI Responses tool call");
    }
    const parsed: unknown = JSON.parse(args);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Tool call arguments must be a JSON object");
    }
    ids.add(id);
    toolCalls.push({
      id,
      type: "function",
      function: { name, arguments: args },
    });
  }

  const usage = response.usage;
  return {
    text,
    toolCalls,
    responsesOutput: response.output,
    usage: usage && {
      promptTokens: usage.input_tokens,
      completionTokens: usage.output_tokens,
      totalTokens: usage.total_tokens,
    },
  };
}
