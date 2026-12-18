import {
  runTextDelegation,
  type TextDelegation,
  type UntrustedChildResult,
} from "@/lib/agent/text-delegation";
import { throwIfCancelled } from "@/lib/runtime/cancellation";
import {
  resolveSkillContext,
  type SkillContextOptions,
} from "@/lib/skill-registry";
import {
  snapshotToolPolicyOptions,
  type ToolPolicyOptions,
} from "@/lib/agent/tool-policy";
import {
  Message,
  EndpointConfig,
  MCPServer,
  MessageAttachment,
} from "@/lib/store";
import { getToolsFromServers } from "@/lib/mcp-client";
import { isImageGenerationModel } from "@/lib/model-routing";
import { fetchProviderModels } from "@/lib/providers";
import { runAgentChat } from "@/lib/agent/core";
import { LLMResponseError } from "@/lib/agent/openai-driver";
import {
  createExecutionTrace,
  type ExecutionSubscriber,
  type RunOutcome,
} from "@/lib/agent/execution-trace";
import {
  MemorySettings,
  type MemoryStore,
  type MemoryScope,
  validateMemoryScope,
} from "@/lib/agent/memory";
import {
  type QueuedChatPayload,
  enqueueChatRequest,
  cancelQueuedChatRequest,
  flushQueuedChatRequests,
} from "@/lib/offline-queue";

const NETWORK_ERROR_HINTS = [
  "Network request failed",
  "Network timeout",
  "Failed to fetch",
  "NetworkError",
  "Request failed",
];

function isNetworkError(error: any): boolean {
  const message = error?.message || "";
  return NETWORK_ERROR_HINTS.some((hint) => message.includes(hint));
}

function isAutoEndpoint(endpoint: EndpointConfig) {
  return endpoint.providerId === "custom" && !endpoint.model;
}

async function discoverEndpoint(
  endpoint: EndpointConfig,
): Promise<EndpointConfig> {
  const result = await testConnection(endpoint);
  if (!result.success) throw new Error(result.message);
  const model = result.models?.find((id) => !isImageGenerationModel(id));
  if (!model) {
    throw new Error(
      "No compatible chat models were returned. Select a model in Settings.",
    );
  }
  return { ...endpoint, model };
}

class UnsafeChatReplayError extends Error {
  constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `Automatic replay stopped: a tool may already have performed an action. Check its result before retrying. ${detail}`,
      { cause },
    );
    this.name = "UnsafeChatReplayError";
  }
}

export async function sendChatMessage(
  messages: Message[],
  endpoint: EndpointConfig,
  onChunk: (content: string) => void,
  mcpServers: MCPServer[] = [],
  mcpEnabled: boolean = false,
  options?: {
    textDelegation?: TextDelegation;
    signal?: AbortSignal;
    memoryStore?: MemoryStore;
    skillContext?: SkillContextOptions;
    toolPolicy?: ToolPolicyOptions;
    fallbackEndpoint?: EndpointConfig;
    onExecutionEvent?: ExecutionSubscriber;
    queueOnFailure?: boolean;
    assistantId?: string;
    chatId?: string | null;
    onQueued?: (id: string) => void;
    systemPrompt?: string;
    chatPrompt?: string;
    memorySettings?: MemorySettings;
    memoryScope?: MemoryScope;
    onMemoryError?: (code: "memory_write_failed") => void;
    onModelDetected?: (model: string) => void;
    onDecision?: (decision: { providerId: string; model: string }) => void;
    onAttachment?: (attachment: MessageAttachment) => void;
  },
): Promise<void | readonly UntrustedChildResult[]> {
  throwIfCancelled(options?.signal);
  const memoryScope =
    options?.memoryScope === undefined
      ? undefined
      : validateMemoryScope(options.memoryScope);
  const skillContext =
    options?.skillContext === undefined
      ? undefined
      : Object.freeze({ ...options.skillContext });
  resolveSkillContext(skillContext);
  const textDelegation = options?.textDelegation;
  const toolPolicy = snapshotToolPolicyOptions(options?.toolPolicy);
  const trace = createExecutionTrace(options?.onExecutionEvent);
  let outcome: RunOutcome = "failed";
  let childResults: readonly UntrustedChildResult[] | undefined;
  let toolExecutionAttempted = false;
  let outputStarted = false;
  const attemptEndpoint = async (selected: EndpointConfig) => {
    throwIfCancelled(options?.signal);
    const attempt = trace.attempt();
    try {
      // Resolve Auto inside the queue boundary, so offline discovery is retried
      // with the original endpoint instead of losing the question.
      let resolved = selected;
      if (isAutoEndpoint(selected)) {
        resolved = await discoverEndpoint(selected);
        throwIfCancelled(options?.signal);
        if (selected === endpoint) options?.onModelDetected?.(resolved.model);
      }
      await runAgentChat(
        messages,
        resolved,
        options?.fallbackEndpoint || options?.queueOnFailure
          ? (chunk) => {
              if (chunk) outputStarted = true;
              onChunk(chunk);
            }
          : onChunk,
        mcpServers,
        mcpEnabled,
        {
          signal: options?.signal,
          memoryStore: options?.memoryStore,
          skillContext,
          toolPolicy,
          systemPrompt: options?.systemPrompt,
          chatPrompt: options?.chatPrompt,
          memorySettings: options?.memorySettings,
          memoryScope,
          onMemoryError: options?.onMemoryError,
          onDecision: options?.onDecision
            ? (decision) =>
                options.onDecision?.({
                  providerId: selected.providerId,
                  model: decision.model,
                })
            : undefined,
          onAttachment: options?.onAttachment,
          onToolExecutionAttempt: () => {
            toolExecutionAttempted = true;
          },
          ...(options?.onExecutionEvent ? { trace: attempt } : {}),
        },
      );
      throwIfCancelled(options?.signal);
      attempt.finish("completed");
    } catch (error) {
      attempt.finish("failed");
      throw error;
    }
  };
  try {
    if (textDelegation !== undefined)
      childResults = await runTextDelegation(
        textDelegation,
        trace,
        options?.signal,
      );
    try {
      await attemptEndpoint(endpoint);
    } catch (error) {
      throwIfCancelled(options?.signal);
      if (
        options?.fallbackEndpoint &&
        !toolExecutionAttempted &&
        !outputStarted &&
        error instanceof LLMResponseError &&
        [429, 502, 503, 504].includes(error.status)
      ) {
        await attemptEndpoint(options.fallbackEndpoint);
      } else {
        throw error;
      }
    }
    outcome = "completed";
    return childResults;
  } catch (error: any) {
    throwIfCancelled(options?.signal);
    if (toolExecutionAttempted) throw new UnsafeChatReplayError(error);
    if (
      !skillContext &&
      textDelegation === undefined &&
      !outputStarted &&
      options?.queueOnFailure &&
      isNetworkError(error)
    ) {
      const payload = {
        chatId: options.chatId,
        assistantId: options.assistantId,
        messages,
        endpoint,
        mcpServers,
        mcpEnabled,
        systemPrompt: options.systemPrompt,
        memorySettings: options.memorySettings,
        ...(memoryScope ? { memoryScope } : {}),
        ...(options.chatPrompt !== undefined
          ? { chatPrompt: options.chatPrompt }
          : {}),
      };
      const queued = options?.signal
        ? await enqueueChatRequest(payload, options.signal)
        : await enqueueChatRequest(payload);
      const checkQueuedCancellation = async () => {
        if (options?.signal?.aborted) {
          await cancelQueuedChatRequest(queued.id);
          throwIfCancelled(options.signal);
        }
      };
      if (options?.signal?.aborted) await checkQueuedCancellation();
      try {
        options?.onQueued?.(queued.id);
      } finally {
        if (options?.signal?.aborted) await checkQueuedCancellation();
      }
      outcome = "queued";
      return;
    }
    throw error;
  } finally {
    trace.finish(outcome);
  }
}

function replayMemorySettings(
  saved?: MemorySettings,
  current?: MemorySettings,
) {
  if (!saved || !current) return saved ?? current;
  // A queued request cannot restore revoked permissions or acquire new ones.
  return {
    ...saved,
    enabled: saved.enabled && current.enabled,
    autoSave: saved.autoSave && current.autoSave,
    autoSummary: saved.autoSummary && current.autoSummary,
  };
}

export async function flushQueuedChatMessages(options: {
  toolPolicy?: ToolPolicyOptions;
  chatId?: string | null;
  canStart?: () => boolean;
  onChunk: (content: string) => void;
  onAttachment?: (attachment: MessageAttachment) => void;
  /** Called under the queue gate before dispatch. Null consumes a withdrawn request. */
  prepareReplay?: (payload: QueuedChatPayload) => Message[] | null;
  onItemStart?: () => void;
  onItemFinish?: () => void;
  getMCPSettings?: () => { mcpServers: MCPServer[]; mcpEnabled: boolean };
  onItemError?: (error: any, partial: boolean, toolAttempted: boolean) => void;
  memorySettings?: MemorySettings;
  memoryScope?: MemoryScope;
  onMemoryError?: (code: "memory_write_failed") => void;
}): Promise<{ processed: number; failed: number; remaining: number }> {
  const memoryScope =
    options.memoryScope === undefined
      ? undefined
      : validateMemoryScope(options.memoryScope);
  const toolPolicy = snapshotToolPolicyOptions(options.toolPolicy);
  let outputStarted = false;
  return await flushQueuedChatRequests({
    ...(options.canStart ? { canStart: options.canStart } : {}),
    filter: (item) => {
      if (options.chatId && item.payload.chatId !== options.chatId)
        return false;
      if (!memoryScope) return item.payload.memoryScope === undefined;
      try {
        const queuedScope = validateMemoryScope(item.payload.memoryScope!);
        return (
          queuedScope.accountId === memoryScope.accountId &&
          queuedScope.chatId === memoryScope.chatId
        );
      } catch {
        return false;
      }
    },
    shouldRetry: (error) => {
      if (outputStarted || error instanceof UnsafeChatReplayError) return false;
      // Replaying the same stored credentials cannot repair an auth failure.
      if (error && typeof error === "object" && "status" in error) {
        return error.status !== 401 && error.status !== 403;
      }
      return true;
    },
    handler: async (payload) => {
      outputStarted = false;
      let toolExecutionAttempted = false;
      const history = options.prepareReplay
        ? options.prepareReplay(payload)
        : payload.messages;
      if (!history) return;
      options.onItemStart?.();
      try {
        const replayEndpoint = isAutoEndpoint(payload.endpoint)
          ? await discoverEndpoint(payload.endpoint)
          : payload.endpoint;
        const live = options.getMCPSettings?.();
        const servers = live
          ? payload.mcpServers.filter(
              (saved) =>
                payload.mcpEnabled &&
                live.mcpEnabled &&
                saved.enabled &&
                live.mcpServers.some(
                  (current) =>
                    current.enabled &&
                    current.id === saved.id &&
                    current.url === saved.url &&
                    current.token === saved.token &&
                    current.name === saved.name,
                ),
            )
          : payload.mcpServers;
        await runAgentChat(
          history,
          replayEndpoint,
          (chunk) => {
            if (chunk) outputStarted = true;
            options.onChunk(chunk);
          },
          servers,
          live ? servers.length > 0 : payload.mcpEnabled,
          {
            toolPolicy,
            onAttachment: (attachment) => {
              outputStarted = true;
              options.onAttachment?.(attachment);
            },
            systemPrompt: payload.systemPrompt,
            chatPrompt: payload.chatPrompt,
            memorySettings: replayMemorySettings(
              payload.memorySettings,
              options.memorySettings,
            ),
            memoryScope,
            onMemoryError: options.onMemoryError,
            onToolExecutionAttempt: () => {
              toolExecutionAttempted = true;
            },
          },
        );
      } catch (error) {
        const failure = toolExecutionAttempted
          ? new UnsafeChatReplayError(error)
          : error;
        options.onItemError?.(failure, outputStarted, toolExecutionAttempted);
        throw failure;
      } finally {
        options.onItemFinish?.();
      }
    },
  });
}

export async function testConnection(endpoint: EndpointConfig): Promise<{
  success: boolean;
  message: string;
  models?: string[];
}> {
  try {
    const result = await fetchProviderModels({
      providerId: endpoint.providerId,
      baseUrl: endpoint.baseUrl,
      apiKey: endpoint.apiKey,
      currentModel: endpoint.model,
      folderId: endpoint.folderId,
    });

    if (result.error) {
      return {
        success: false,
        message: result.error,
      };
    }

    if (result.models.length === 0) {
      return {
        success: true,
        message: result.message || "Connected. Enter a model manually.",
      };
    }

    return {
      success: true,
      message:
        result.message || `Connected! Found ${result.models.length} models.`,
      models: result.models,
    };
  } catch (error: any) {
    return {
      success: false,
      message: `Connection error: ${error.message}`,
    };
  }
}

export async function testMCPServer(server: MCPServer): Promise<{
  success: boolean;
  message: string;
  tools?: string[];
}> {
  try {
    const { tools, errors } = await getToolsFromServers([
      { ...server, enabled: true },
    ]);

    if (errors.length > 0) {
      return {
        success: false,
        message: errors[0].error,
      };
    }

    return {
      success: true,
      message: `Connected! Found ${tools.length} tools.`,
      tools: tools.map((t) => t.name),
    };
  } catch (error: any) {
    return {
      success: false,
      message: `Connection error: ${error.message}`,
    };
  }
}
