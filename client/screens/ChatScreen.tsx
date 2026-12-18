import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
} from "react";
import {
  View,
  StyleSheet,
  FlatList,
  TextInput,
  Pressable,
  Platform,
  KeyboardAvoidingView,
  ActivityIndicator,
  ScrollView,
  Alert,
  ActionSheetIOS,
  Image,
  Modal,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation, DrawerActions } from "@react-navigation/native";
import { MaterialIcons } from "@expo/vector-icons";
import Toast from "react-native-toast-message";
import * as Haptics from "expo-haptics";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import Markdown from "react-native-markdown-display";
import NetInfo from "@react-native-community/netinfo";

import { getQueuedChatRequests } from "@/lib/offline-queue";
import { useTheme } from "@/hooks/useTheme";
import { ThemedText } from "@/components/ThemedText";
import { ThemedView } from "@/components/ThemedView";
import { AttachedImage } from "@/components/AttachedImage";
import { Spacing, BorderRadius, Typography, Shadows } from "@/constants/theme";
import {
  useChatStore,
  Chat,
  Settings,
  Message,
  MessageAttachment,
  EndpointConfig,
  getEffectiveSystemPrompt,
} from "@/lib/store";
import {
  sendChatMessage,
  flushQueuedChatMessages,
  testConnection,
} from "@/lib/api";
import { PromptSelectorModal } from "@/components/PromptSelectorModal";
import { SystemPrompt, getPromptById } from "@/lib/prompts";
import {
  pickImageFromLibrary,
  pickImageFromCamera,
  deleteImage,
} from "@/lib/image-utils";
import { isImageGenerationModel } from "@/lib/image-generation";
import { requestImageGeneration } from "@/lib/tool-dispatch";
import { useTranslations } from "@/lib/translations";
import { LinearGradient } from "expo-linear-gradient";
import {
  getProviderDefaultCapabilities,
  getProviderDefaultModel,
} from "@/lib/agent/model-registry";
import { getProviderConfig, providerRequiresApiKey } from "@/lib/providers";

function regenerationStart(messages: Message[], index: number) {
  const answer = messages[index];
  if (answer?.role !== "assistant" || answer.questionDeleted) return -1;
  const previous = messages[index - 1];
  if (previous?.role === "user") return index;
  // Older clients appended the replay after a separate queued notice.
  // Only skip that exact marker, never an arbitrary intervening answer.
  if (
    previous?.role === "assistant" &&
    previous.content === queuedNotice &&
    !previous.questionDeleted &&
    messages[index - 2]?.role === "user"
  )
    return index - 1;
  return -1;
}

function endpointConfigurationError(endpoint: EndpointConfig) {
  const custom = endpoint.providerId === "custom";
  if (
    !(custom
      ? endpoint.baseUrl.trim()
      : getProviderConfig(endpoint.providerId).baseUrl)
  ) {
    return custom
      ? "Please configure the Base URL in Settings first."
      : "Please configure your API endpoint in Settings first.";
  }
  if (providerRequiresApiKey(endpoint.providerId) && !endpoint.apiKey?.trim()) {
    return "Please configure your API key in Settings first.";
  }
}

function MessageBubble({
  message,
  isUser,
  onDelete,
  onRegenerate,
}: {
  message: Message;
  isUser: boolean;
  onDelete?: () => void;
  onRegenerate?: () => void;
}) {
  const { theme } = useTheme();
  const t = useTranslations();

  const handleCopy = async () => {
    const text =
      message.content || (message.responseStatus ? t.responseStopped : "");
    if (!text) return;
    await Clipboard.setStringAsync(text);
    if (Platform.OS !== "web") {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
  };

  const handleLongPress = () => {
    if (Platform.OS !== "web") {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    }

    const options: string[] = [t.copy];
    if (onDelete) options.push(t.deleteMessage);
    if (onRegenerate) options.push(t.regenerate);
    options.push(t.cancel);
    const cancelIndex = options.length - 1;
    const destructiveIndex = onDelete ? 1 : -1;

    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options,
          cancelButtonIndex: cancelIndex,
          destructiveButtonIndex: destructiveIndex,
        },
        (buttonIndex) => {
          if (buttonIndex === 0) handleCopy();
          else if (onDelete && buttonIndex === 1) onDelete();
          else if (onRegenerate && buttonIndex === options.length - 2)
            onRegenerate();
        },
      );
    } else {
      const buttons: {
        text: string;
        style?: "cancel" | "destructive";
        onPress?: () => void;
      }[] = [{ text: t.copy, onPress: handleCopy }];
      if (onDelete) {
        buttons.push({
          text: t.deleteMessage,
          style: "destructive",
          onPress: onDelete,
        });
      }
      if (onRegenerate) {
        buttons.push({ text: t.regenerate, onPress: onRegenerate });
      }
      buttons.push({ text: t.cancel, style: "cancel" });
      Alert.alert("", "", buttons);
    }
  };

  const markdownStyles = {
    body: {
      color: isUser ? theme.userBubbleText : theme.aiBubbleText,
      fontSize: Typography.body.fontSize,
      lineHeight: 22,
    },
    link: { color: theme.primary },
    paragraph: { marginTop: 0, marginBottom: 8 },
    bullet_list: { marginVertical: 8 },
    ordered_list: { marginVertical: 8 },
    list_item: { marginVertical: 2 },
    code_inline: {
      backgroundColor: theme.surfaceVariant,
      borderRadius: 4,
      paddingHorizontal: 4,
      paddingVertical: 2,
      color: theme.text,
      fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    },
    fence: {
      backgroundColor: theme.surfaceVariant,
      borderRadius: 8,
      padding: 8,
      color: theme.text,
      fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    },
    blockquote: {
      borderLeftColor: theme.outlineVariant,
      borderLeftWidth: 3,
      paddingLeft: 8,
      color: theme.textSecondary,
    },
  };

  return (
    <Pressable
      onLongPress={handleLongPress}
      accessibilityRole="text"
      accessibilityHint="Long press for options"
      style={[
        styles.messageBubble,
        isUser ? styles.userBubble : styles.aiBubble,
        {
          backgroundColor: isUser ? theme.userBubble : theme.aiBubble,
          alignSelf: isUser ? "flex-end" : "flex-start",
        },
      ]}
    >
      {!isUser && (
        <View style={[styles.avatarSmall, { overflow: "hidden" }]}>
          <Image
            source={require("../../assets/images/icon.png")}
            style={{ width: 38, height: 38 }}
            resizeMode="cover"
          />
        </View>
      )}
      <View style={styles.messageContent}>
        {message.attachments && message.attachments.length > 0 && (
          <View style={styles.attachmentsContainer}>
            {message.attachments.map((attachment) => (
              <AttachedImage
                key={attachment.id}
                attachment={attachment}
                size="bubble"
              />
            ))}
          </View>
        )}
        {message.content ? (
          isUser ? (
            <ThemedText
              style={[
                styles.messageText,
                { color: isUser ? theme.userBubbleText : theme.aiBubbleText },
              ]}
            >
              {message.content}
            </ThemedText>
          ) : (
            <Markdown
              style={markdownStyles}
              onLinkPress={(url) => {
                Linking.openURL(url);
                return true;
              }}
            >
              {message.content}
            </Markdown>
          )
        ) : null}
        {message.responseStatus ? (
          <View accessibilityLiveRegion="polite">
            <ThemedText style={{ color: theme.textSecondary }}>
              {t.responseStopped}
            </ThemedText>
            {message.responseStatus === "stopped-after-mcp-dispatch" ? (
              <ThemedText style={{ color: theme.textSecondary }}>
                {t.stoppedToolWarning}
              </ThemedText>
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

function TypingIndicator() {
  const { theme } = useTheme();

  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityLabel="Assistant is typing"
      style={[styles.typingIndicatorContainer, { alignSelf: "flex-start" }]}
    >
      <View style={[styles.avatarSmall, { overflow: "hidden" }]}>
        <Image
          source={require("../../assets/images/icon.png")}
          style={{ width: 38, height: 38 }}
          resizeMode="cover"
        />
      </View>
      <View style={styles.typingDots}>
        <ActivityIndicator size="small" color={theme.primary} />
      </View>
    </View>
  );
}

function EmptyState() {
  const { theme } = useTheme();

  return (
    <View style={styles.emptyState}>
      <LinearGradient
        colors={[theme.primaryContainer, theme.surfaceVariant]}
        style={styles.emptyGradientIcon}
      >
        <MaterialIcons name="chat" size={56} color={theme.primary} />
      </LinearGradient>
      <ThemedText style={styles.emptyTitle}>Start a conversation</ThemedText>
      <ThemedText
        style={[styles.emptySubtitle, { color: theme.textSecondary }]}
      >
        Send a message to begin chatting with Iishnitsa
      </ThemedText>
    </View>
  );
}

function notifyMemoryWriteFailure() {
  Toast.show({
    type: "info",
    text1: "Memory could not be saved.",
    text2: "Your reply is unaffected.",
  });
}

const queuedNotice = "Queued. Will retry when you're back online.";

function isModelContext(message: Message) {
  return (
    message.role !== "assistant" ||
    (!message.diagnostic &&
      message.content !== queuedNotice &&
      Boolean(message.content || message.attachments?.length))
  );
}

type ForegroundRun = {
  chatId: string;
  accountId: string;
  assistantId: string;
  controller?: AbortController;
  mcpDispatched: boolean;
};

type Draft = { text: string; attachments: MessageAttachment[] };
const emptyDraft: Draft = { text: "", attachments: [] };

function matchesScope(chatId: string, accountId: string) {
  const state = useChatStore.getState();
  return (
    state.currentChatId === chatId &&
    state.settings.memoryAccountId.trim() === accountId
  );
}

export default function ChatScreen() {
  const { theme } = useTheme();
  const t = useTranslations();
  const mounted = useRef(false);
  const foreground = useRef<ForegroundRun | null>(null);
  const [stoppableRun, setStoppableRun] = useState<ForegroundRun | null>(null);
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const flatListRef = useRef<FlatList>(null);
  const followLatest = useRef(true);
  const dragging = useRef(false);
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const activeDrafts = useRef(drafts);
  const publishDrafts = useCallback((next: Map<string, Draft>) => {
    activeDrafts.current = next;
    setDrafts(next);
  }, []);
  const [modelSelectorVisible, setModelSelectorVisible] = useState(false);
  const [modelCatalog, setModelCatalog] = useState<{
    endpoint: EndpointConfig;
    models: string[];
  } | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [lastDecision, setLastDecision] = useState<{
    providerId: string;
    model: string;
  } | null>(null);
  const {
    getCurrentChat,
    addMessage,
    updateAssistantMessage,
    isStreaming,
    setIsStreaming,
    settings,
    setChatPromptSelection,
    updateEndpoint,
    deleteMessage,
    deleteMessagesFromIndex,
  } = useChatStore();

  const currentChat = getCurrentChat();
  const draftId = currentChat?.id ?? "";
  const { text: inputText, attachments: pendingAttachments } =
    drafts.get(draftId) ?? emptyDraft;
  const accountId = settings.memoryAccountId.trim();

  const editDraft = useCallback(
    (edit: (draft: Draft) => Draft) => {
      const state = useChatStore.getState();
      if (
        state.settings.memoryAccountId.trim() !== accountId ||
        (draftId && !state.chats.some((chat) => chat.id === draftId))
      )
        return;
      const next = new Map(activeDrafts.current);
      const draft = edit(next.get(draftId) ?? emptyDraft);
      if (draft.text || draft.attachments.length) next.set(draftId, draft);
      else next.delete(draftId);
      publishDrafts(next);
    },
    [accountId, draftId, publishDrafts],
  );

  useEffect(() => {
    // Undo restores the original Chat object. Never retain a deleted chat
    // or give a newly created chat with the same ID its private draft.
    let deleted = new WeakMap<Chat, Draft>();
    return useChatStore.subscribe((state, previous) => {
      if (
        previous.settings.memoryAccountId !== state.settings.memoryAccountId
      ) {
        deleted = new WeakMap();
        publishDrafts(new Map());
        return;
      }
      // Streaming updates change message content, not chat membership.
      if (
        state.chats === previous.chats ||
        (state.chats.length === previous.chats.length &&
          state.chats.every((chat, i) => chat.id === previous.chats[i].id))
      )
        return;
      let next: Map<string, Draft> | undefined;
      const active = activeDrafts.current;
      if (active.size) {
        const ids = new Set(state.chats.map((chat) => chat.id));
        for (const chat of previous.chats) {
          const draft = active.get(chat.id);
          if (draft && !ids.has(chat.id)) {
            deleted.set(chat, draft);
            (next ??= new Map(active)).delete(chat.id);
          }
        }
      }
      for (const chat of state.chats) {
        const draft = deleted.get(chat);
        if (draft) {
          deleted.delete(chat);
          (next ??= new Map(active)).set(chat.id, draft);
        }
      }
      if (next) publishDrafts(next);
    });
  }, [publishDrafts]);
  const modelOptions =
    modelCatalog?.endpoint === settings.endpoint ? modelCatalog.models : [];
  const messages = useMemo(() => currentChat?.messages || [], [currentChat]);
  const supportsVision = useMemo(
    () =>
      getProviderDefaultCapabilities(settings.endpoint.providerId)
        .supportsVision,
    [settings.endpoint.providerId],
  );
  const providerLabel = useMemo(() => {
    return getProviderConfig(settings.endpoint.providerId).name;
  }, [settings.endpoint.providerId]);
  const resolvedBaseUrl = useMemo(() => {
    return settings.endpoint.providerId === "custom"
      ? settings.endpoint.baseUrl.trim()
      : getProviderConfig(settings.endpoint.providerId).baseUrl;
  }, [settings.endpoint.baseUrl, settings.endpoint.providerId]);
  const requiresApiKey = useMemo(() => {
    return providerRequiresApiKey(settings.endpoint.providerId);
  }, [settings.endpoint.providerId]);
  const isEndpointConfigured = useMemo(() => {
    return (
      Boolean(resolvedBaseUrl) &&
      (!requiresApiKey || !!settings.endpoint.apiKey)
    );
  }, [requiresApiKey, resolvedBaseUrl, settings.endpoint.apiKey]);
  const displayedModel = useMemo(() => {
    if (!settings.endpoint.model) {
      return "Auto";
    }
    return settings.endpoint.model;
  }, [settings.endpoint.model]);
  const autoResolvedModel = useMemo(() => {
    if (settings.endpoint.model) {
      return settings.endpoint.model;
    }

    if (lastDecision?.model) {
      return lastDecision.model;
    }

    const fallback = getProviderDefaultModel(
      settings.endpoint.providerId,
      settings.endpoint.folderId,
    );
    return fallback || "";
  }, [
    lastDecision?.model,
    settings.endpoint.folderId,
    settings.endpoint.model,
    settings.endpoint.providerId,
  ]);
  const [foregroundBusy, setForegroundBusy] = useState(false);

  useEffect(() => {
    setLastDecision(null);
  }, [settings.endpoint.providerId]);

  useEffect(() => {
    setModelsLoading(false);
  }, [settings.endpoint]);

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      setIsOnline(Boolean(state.isConnected));
    });
    return unsubscribe;
  }, []);

  const finishForeground = useCallback(
    (run: ForegroundRun, stop = false) => {
      if (foreground.current !== run) return;
      foreground.current = null;
      if (stop && run.controller) {
        run.controller.abort();
        // A chat switch can still mark the original message. An account switch
        // must not write a response into the newly selected account's state.
        if (
          useChatStore.getState().settings.memoryAccountId.trim() ===
          run.accountId
        ) {
          updateAssistantMessage(run.chatId, run.assistantId, {
            responseStatus: run.mcpDispatched
              ? "stopped-after-mcp-dispatch"
              : "stopped",
          });
        }
      }
      if (mounted.current) {
        setStoppableRun(null);
        setForegroundBusy(false);
      }
      setIsStreaming(false);
    },
    [setIsStreaming, updateAssistantMessage],
  );

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = useChatStore.subscribe(() => {
      const run = foreground.current;
      if (run && !matchesScope(run.chatId, run.accountId)) {
        finishForeground(run, true);
      }
    });
    return () => {
      mounted.current = false;
      unsubscribe();
      const run = foreground.current;
      if (run) finishForeground(run, true);
    };
  }, [finishForeground]);

  useEffect(() => {
    if (!currentChat?.id || foregroundBusy || !isOnline) return;
    const flushQueued = async (requestChatId: string) => {
      const target = () =>
        useChatStore.getState().chats.find((chat) => chat.id === requestChatId);
      const requestAccountId = settings.memoryAccountId.trim();
      const isCurrentRequest = () =>
        mounted.current && matchesScope(requestChatId, requestAccountId);
      let assistantId: string | undefined;
      let validAccount = true;
      let unsubscribe: (() => void) | undefined;
      const isLive = () =>
        validAccount &&
        mounted.current &&
        useChatStore.getState().settings.memoryAccountId.trim() ===
          requestAccountId &&
        Boolean(target());
      const canStart = () => isLive() && !useChatStore.getState().isStreaming;
      const updateQueuedMessage = (content: string, diagnostic = false) => {
        if (assistantId && validAccount) {
          updateAssistantMessage(requestChatId, assistantId, {
            content,
            diagnostic,
          });
        }
      };
      return flushQueuedChatMessages({
        getMCPSettings: () => {
          if (!isLive()) throw new Error("Queued chat is no longer available");
          return useChatStore.getState().settings;
        },
        chatId: requestChatId,
        canStart,
        onMemoryError: () => {
          if (isCurrentRequest()) notifyMemoryWriteFailure();
        },
        memoryScope: requestAccountId
          ? { accountId: requestAccountId, chatId: requestChatId }
          : undefined,
        onChunk: updateQueuedMessage,
        onAttachment: (attachment) => {
          if (assistantId && validAccount) {
            updateAssistantMessage(requestChatId, assistantId, {
              attachments: [attachment],
            });
          }
        },
        prepareReplay: (payload) => {
          // Re-read after the queue lock: the user may have deleted the
          // question or regenerated the reply since the request was saved.
          const state = useChatStore.getState();
          const live = target()!.messages;
          const question = payload.messages.at(-1);
          const index = live.findIndex(
            (m) => m.id === question?.id && m.role === "user",
          );
          const reply = payload.assistantId
            ? live.find(
                (m) => m.id === payload.assistantId && m.role === "assistant",
              )
            : undefined;
          if (index < 0 || (payload.assistantId && !reply)) {
            if (reply) state.deleteMessage(reply.id, requestChatId);
            return null;
          }

          // Older persisted requests don't carry an assistant ID.
          const next = live[index + 1];
          assistantId =
            reply?.id ??
            (next?.role === "assistant" && next.content === queuedNotice
              ? next.id
              : undefined);
          // Earlier queue items may have completed since this question was saved.
          // Never include later messages from the same chat.
          return live.slice(0, index + 1).filter(isModelContext);
        },
        onItemStart: () => {
          if (!canStart()) return;
          // Queue dispatch is serialized. Keep writing to the original reply
          // after navigation, but only lock its own composer. Account changes
          // invalidate the dispatch even if the user later switches back.
          unsubscribe = useChatStore.subscribe((state, previous) => {
            if (!validAccount) return;
            if (state.settings.memoryAccountId.trim() !== requestAccountId) {
              validAccount = false;
            } else if (state.currentChatId === previous.currentChatId) {
              return;
            }
            if (!foreground.current) {
              setIsStreaming(
                validAccount && state.currentChatId === requestChatId,
              );
            }
          });
          if (isCurrentRequest()) setIsStreaming(true);
          if (assistantId) updateQueuedMessage("");
          else
            assistantId = addMessage(
              { role: "assistant", content: "" },
              requestChatId,
            );
        },
        onItemFinish: () => {
          unsubscribe?.();
          unsubscribe = undefined;
          assistantId = undefined;
          if (
            validAccount &&
            matchesScope(requestChatId, requestAccountId) &&
            !foreground.current
          ) {
            setIsStreaming(false);
          }
        },
        onItemError: (error, partial, toolAttempted) => {
          if (partial && assistantId && validAccount) {
            updateAssistantMessage(requestChatId, assistantId, {
              responseStatus: toolAttempted
                ? "stopped-after-mcp-dispatch"
                : "stopped",
            });
            return;
          }
          updateQueuedMessage(
            `Error: ${error?.message || "Failed to get response from AI"}`,
            true,
          );
        },
        memorySettings: {
          enabled: settings.memoryEnabled,
          autoSave: settings.memoryAutoSave,
          autoSummary:
            settings.memoryAutoSummary &&
            (target()?.memorySummaryEnabled ?? true),
          limit: settings.memoryLimit,
          minImportance: settings.memoryMinImportance,
          summaryTtlMs: settings.memorySummaryTtlDays * 24 * 60 * 60 * 1000,
        },
      });
    };

    const drain = async () => {
      const result = await flushQueued(currentChat.id);
      if (!result.remaining) return;
      const queued = await getQueuedChatRequests();
      const ids = new Set(queued.map((entry) => entry.payload.chatId));
      for (const id of ids)
        if (id && id !== currentChat.id) await flushQueued(id);
    };
    void drain();
  }, [
    currentChat?.id,
    foregroundBusy,
    isOnline,
    addMessage,
    updateAssistantMessage,
    setIsStreaming,
    settings.memoryAccountId,
    settings.memoryEnabled,
    settings.memoryAutoSave,
    settings.memoryAutoSummary,
    settings.memoryLimit,
    settings.memoryMinImportance,
    settings.memorySummaryTtlDays,
  ]);

  const promptSelectorVisible =
    currentChat?.messages.length === 0 &&
    currentChat.promptSelection === "unset";

  useEffect(() => {
    dragging.current = false;
    followLatest.current = true;
    if (draftId) flatListRef.current?.scrollToEnd({ animated: false });
  }, [draftId]);

  const runForeground = useCallback(
    async (
      requestChat: Chat,
      requestSettings: Settings,
      history: Message[],
      userText: string,
      original?: Message[],
    ) => {
      const effectiveModel =
        requestSettings.endpoint.model || autoResolvedModel;
      const generatesImage =
        Boolean(userText) && isImageGenerationModel(effectiveModel);
      const assistantId = addMessage({ role: "assistant", content: "" });
      const run: ForegroundRun = {
        chatId: requestChat.id,
        accountId: requestSettings.memoryAccountId.trim(),
        assistantId,
        controller: generatesImage ? undefined : new AbortController(),
        mcpDispatched: false,
      };
      foreground.current = run;
      setForegroundBusy(true);
      setIsStreaming(true);
      if (run.controller) setStoppableRun(run);

      const isCurrent = () =>
        foreground.current === run && matchesScope(run.chatId, run.accountId);
      const updateMessage = (
        content: string,
        attachments?: MessageAttachment[],
      ) => {
        if (isCurrent()) {
          updateAssistantMessage(run.chatId, run.assistantId, {
            content,
            ...(attachments ? { attachments } : {}),
          });
        }
      };
      const failMessage = (content: string) => {
        if (original) {
          useChatStore
            .getState()
            .restoreRegeneration(run.chatId, run.assistantId, original);
          if (isCurrent()) Alert.alert(content);
        } else {
          updateAssistantMessage(run.chatId, run.assistantId, {
            content,
            diagnostic: true,
          });
        }
      };
      let currentContent = "";
      try {
        const endpoint = requestSettings.endpoint;
        const configurationError = endpointConfigurationError(endpoint);
        if (configurationError) {
          failMessage(configurationError);
          return;
        }

        if (generatesImage) {
          updateMessage("Generating image...");
          // Image requests cannot be stopped. Route the result by original IDs
          // after navigation, but invalidate it permanently on account change.
          let valid = true;
          const unsubscribe = useChatStore.subscribe((state) => {
            if (state.settings.memoryAccountId.trim() !== run.accountId)
              valid = false;
          });
          try {
            const result = await requestImageGeneration(endpoint, userText);
            if (valid)
              updateAssistantMessage(run.chatId, run.assistantId, {
                content: result.revisedPrompt ?? "",
                attachments: [result.attachment],
              });
          } catch (error) {
            if (valid)
              failMessage(
                "Error: " +
                  (error instanceof Error
                    ? error.message
                    : "Image generation failed"),
              );
          } finally {
            unsubscribe();
          }
          return;
        }

        const messages = history.filter(isModelContext);
        const requestChatPrompt =
          requestChat.promptSelection === "preset" && requestChat.promptId
            ? getPromptById(requestChat.promptId)?.prompt
            : undefined;

        await sendChatMessage(
          messages,
          endpoint,
          (chunk) => {
            if (!isCurrent()) return;
            currentContent = chunk;
            updateMessage(chunk);
          },
          requestSettings.mcpServers,
          requestSettings.mcpEnabled,
          {
            signal: run.controller?.signal,
            queueOnFailure: !original,
            assistantId,
            chatId: run.chatId,
            onExecutionEvent: (event) => {
              if (
                isCurrent() &&
                event.type === "operation_dispatched" &&
                event.operation === "mcp"
              ) {
                run.mcpDispatched = true;
              }
            },
            onMemoryError: () => {
              if (isCurrent()) notifyMemoryWriteFailure();
            },
            memoryScope: run.accountId
              ? { accountId: run.accountId, chatId: run.chatId }
              : undefined,
            onQueued: () => {
              updateMessage(queuedNotice);
            },
            onModelDetected: (model) => {
              if (
                isCurrent() &&
                useChatStore.getState().settings.endpoint === endpoint
              ) {
                updateEndpoint({ model });
              }
            },
            onDecision: (decision) => {
              if (isCurrent()) setLastDecision(decision);
            },
            onAttachment: (attachment) => {
              updateMessage(currentContent, [attachment]);
            },
            systemPrompt: getEffectiveSystemPrompt(requestSettings),
            memorySettings: {
              enabled: requestSettings.memoryEnabled,
              autoSave: requestSettings.memoryAutoSave,
              autoSummary:
                requestSettings.memoryAutoSummary &&
                Boolean(requestChat.memorySummaryEnabled ?? true),
              limit: requestSettings.memoryLimit,
              minImportance: requestSettings.memoryMinImportance,
              summaryTtlMs:
                requestSettings.memorySummaryTtlDays * 24 * 60 * 60 * 1000,
            },
            chatPrompt: requestChatPrompt,
          },
        );
      } catch (error: any) {
        if (!isCurrent()) return;
        if (currentContent && !original) {
          finishForeground(run, true);
          return;
        }
        failMessage(
          `Error: ${error?.message || "Failed to get response from AI"}`,
        );
      } finally {
        finishForeground(run);
      }
    },
    [
      addMessage,
      updateAssistantMessage,
      setIsStreaming,
      autoResolvedModel,
      updateEndpoint,
      finishForeground,
    ],
  );

  const handleSend = useCallback(() => {
    const text = inputText.trim();
    const hasAttachments = pendingAttachments.length > 0;
    const state = useChatStore.getState();
    if ((!text && !hasAttachments) || state.isStreaming) return;
    if (
      hasAttachments &&
      !getProviderDefaultCapabilities(state.settings.endpoint.providerId)
        .supportsVision
    ) {
      Alert.alert(
        "This provider cannot receive images. Remove the image or select a compatible provider.",
      );
      return;
    }

    if (Platform.OS !== "web") {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }

    if (
      (state.currentChatId ?? "") !== draftId ||
      state.settings.memoryAccountId.trim() !== accountId
    )
      return;
    if (!state.getCurrentChat()) state.createNewChat();
    dragging.current = false;
    followLatest.current = true;
    editDraft(() => emptyDraft);
    addMessage({
      role: "user",
      content: text,
      attachments: hasAttachments ? pendingAttachments : undefined,
    });

    const requestChat = state.getCurrentChat();
    if (requestChat) {
      void runForeground(
        requestChat,
        state.settings,
        requestChat.messages,
        text,
      );
    }
  }, [
    accountId,
    draftId,
    editDraft,
    addMessage,
    inputText,
    pendingAttachments,
    runForeground,
  ]);

  const canSend =
    Boolean(inputText.trim() || pendingAttachments.length > 0) && !isStreaming;
  const composerActionEnabled = Boolean(stoppableRun) || canSend;

  const openDrawer = () => {
    navigation.dispatch(DrawerActions.openDrawer());
  };

  const handleRemoveAttachment = useCallback(
    async (id: string) => {
      const attachment = pendingAttachments.find((a) => a.id === id);
      editDraft((draft) => ({
        ...draft,
        attachments: draft.attachments.filter((a) => a.id !== id),
      }));
      if (attachment) await deleteImage(attachment.uri);
    },
    [editDraft, pendingAttachments],
  );

  const handleDeleteMessage = useCallback(
    (messageId: string) => {
      const active = foreground.current;
      if (active?.assistantId === messageId) finishForeground(active, true);
      deleteMessage(messageId);
      if (Platform.OS !== "web") {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    },
    [deleteMessage, finishForeground],
  );

  const handleRegenerateMessage = useCallback(
    (answerId: string) => {
      const state = useChatStore.getState();
      if (state.isStreaming) return;
      const requestChat = state.getCurrentChat();
      if (!requestChat) return;

      // A menu can outlive a deletion. Recheck the pair before truncating.
      const messageIndex = requestChat.messages.findIndex(
        (m) => m.id === answerId,
      );
      const start = regenerationStart(requestChat.messages, messageIndex);
      if (start < 0) return;
      const history = requestChat.messages.slice(0, start);
      const lastUserMsg = history[start - 1];

      const error = endpointConfigurationError(state.settings.endpoint);
      if (error) {
        Alert.alert(error);
        return;
      }
      deleteMessagesFromIndex(start);
      void runForeground(
        requestChat,
        state.settings,
        history,
        lastUserMsg.content,
        requestChat.messages.slice(start),
      );
    },
    [deleteMessagesFromIndex, runForeground],
  );

  const handlePickImage = useCallback(
    async (source: "library" | "camera") => {
      try {
        const attachment =
          source === "library"
            ? await pickImageFromLibrary()
            : await pickImageFromCamera();
        if (attachment) {
          editDraft((draft) => ({
            ...draft,
            attachments: [...draft.attachments, attachment],
          }));
        }
      } catch (error: any) {
        Alert.alert("Error", error.message || "Failed to pick image");
      }
    },
    [editDraft],
  );

  const showAttachOptions = useCallback(() => {
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: ["Cancel", "Photo Library", "Camera"],
          cancelButtonIndex: 0,
        },
        (buttonIndex) => {
          if (buttonIndex === 1) handlePickImage("library");
          else if (buttonIndex === 2) handlePickImage("camera");
        },
      );
    } else {
      Alert.alert("Add Image", "Choose image source", [
        { text: "Cancel", style: "cancel" },
        { text: "Photo Library", onPress: () => handlePickImage("library") },
        { text: "Camera", onPress: () => handlePickImage("camera") },
      ]);
    }
  }, [handlePickImage]);

  const handlePromptSelect = useCallback(
    (prompt: SystemPrompt | null) => {
      if (
        !currentChat ||
        !promptSelectorVisible ||
        useChatStore.getState().getCurrentChat() !== currentChat
      )
        return;
      setChatPromptSelection(currentChat.id, {
        mode: prompt ? "preset" : "none",
        promptId: prompt?.id ?? null,
      });
    },
    [currentChat, promptSelectorVisible, setChatPromptSelection],
  );

  const handleOpenModelSelector = useCallback(async () => {
    if (Platform.OS !== "web") {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
    setModelSelectorVisible(true);
    const endpoint = settings.endpoint;
    if (!isEndpointConfigured || modelCatalog?.endpoint === endpoint) return;

    setModelsLoading(true);
    const result = await testConnection(endpoint);
    if (useChatStore.getState().settings.endpoint === endpoint) {
      if (result.success)
        setModelCatalog({ endpoint, models: result.models ?? [] });
      setModelsLoading(false);
    }
  }, [isEndpointConfigured, modelCatalog?.endpoint, settings.endpoint]);

  const handleSelectModel = useCallback(
    (model: string) => {
      if (Platform.OS !== "web") {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
      updateEndpoint({ model });
      setModelSelectorVisible(false);
    },
    [updateEndpoint],
  );

  return (
    <ThemedView style={styles.container}>
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + Spacing.sm,
            backgroundColor: theme.backgroundRoot,
            borderBottomColor: theme.outlineVariant,
          },
        ]}
      >
        <Pressable
          onPress={openDrawer}
          accessibilityRole="button"
          accessibilityLabel="Open menu"
          android_ripple={{ color: theme.surfaceVariant, borderless: true }}
          style={({ pressed }) => [
            styles.headerButton,
            Platform.OS === "ios" && pressed && { opacity: 0.6 },
          ]}
        >
          <MaterialIcons name="menu" size={24} color={theme.text} />
        </Pressable>

        <Pressable
          style={({ pressed }) => [
            styles.headerCenter,
            { opacity: pressed ? 0.6 : 1 },
          ]}
          onPress={handleOpenModelSelector}
          accessibilityRole="button"
          accessibilityLabel={`Select model: ${displayedModel}`}
        >
          <View
            style={[
              styles.statusDot,
              {
                backgroundColor: isEndpointConfigured
                  ? theme.success
                  : theme.error,
              },
            ]}
          />
          <View style={styles.headerTitleGroup}>
            <ThemedText style={styles.headerTitle} numberOfLines={1}>
              {providerLabel} · {displayedModel}
            </ThemedText>
            {displayedModel === "Auto" && autoResolvedModel ? (
              <ThemedText
                style={[styles.headerSubtitle, { color: theme.textSecondary }]}
                numberOfLines={1}
              >
                Using {autoResolvedModel}
              </ThemedText>
            ) : null}
          </View>
          <MaterialIcons
            name="expand-more"
            size={20}
            color={theme.textSecondary}
          />
        </Pressable>
      </View>

      <KeyboardAvoidingView
        style={styles.keyboardContainer}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={0}
      >
        <FlatList
          ref={flatListRef}
          data={messages}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[
            styles.messageList,
            { paddingBottom: Spacing["2xl"] },
          ]}
          renderItem={({ item, index }) => {
            // Never render an assistant bubble with no content and no attachments
            // (e.g. a placeholder left behind by a failed/streaming response).
            // The active streaming placeholder is handled by TypingIndicator instead.
            const isEmptyAssistant =
              item.role === "assistant" &&
              !item.content &&
              !item.responseStatus &&
              (!item.attachments || item.attachments.length === 0);
            if (isEmptyAssistant) {
              return null;
            }
            return (
              <MessageBubble
                message={item}
                isUser={item.role === "user"}
                onDelete={() => handleDeleteMessage(item.id)}
                onRegenerate={
                  regenerationStart(messages, index) >= 0
                    ? () => handleRegenerateMessage(item.id)
                    : undefined
                }
              />
            );
          }}
          ListEmptyComponent={EmptyState}
          ListFooterComponent={isStreaming ? <TypingIndicator /> : null}
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={16}
          onScrollBeginDrag={() => {
            dragging.current = true;
            followLatest.current = false;
          }}
          onScrollEndDrag={({
            nativeEvent: { contentOffset, layoutMeasurement, contentSize },
          }) => {
            dragging.current = false;
            followLatest.current =
              contentSize.height - layoutMeasurement.height - contentOffset.y <=
              48;
          }}
          onScroll={({
            nativeEvent: { contentOffset, layoutMeasurement, contentSize },
          }) => {
            // Intermediate animated offsets must not disable following.
            if (
              !dragging.current &&
              contentSize.height - layoutMeasurement.height - contentOffset.y <=
                48
            )
              followLatest.current = true;
          }}
          onContentSizeChange={() => {
            if (followLatest.current)
              flatListRef.current?.scrollToEnd({ animated: true });
          }}
        />

        <View
          style={[
            styles.inputContainer,
            {
              paddingBottom: insets.bottom + Spacing.sm,
              backgroundColor: theme.backgroundRoot,
              borderTopColor: theme.outlineVariant,
            },
          ]}
        >
          {pendingAttachments.length > 0 && (
            <ScrollView
              horizontal
              style={styles.attachmentsPreview}
              showsHorizontalScrollIndicator={false}
            >
              {pendingAttachments.map((attachment) => (
                <AttachedImage
                  key={attachment.id}
                  attachment={attachment}
                  size="preview"
                  onRemove={() => handleRemoveAttachment(attachment.id)}
                />
              ))}
            </ScrollView>
          )}
          <View
            style={[
              styles.inputWrapper,
              {
                backgroundColor: theme.inputBackground,
                ...Shadows.elevation2,
              },
            ]}
          >
            {supportsVision && (
              <Pressable
                onPress={showAttachOptions}
                disabled={isStreaming}
                accessibilityRole="button"
                accessibilityLabel="Attach image"
                accessibilityState={{ disabled: isStreaming }}
                android_ripple={{
                  color: theme.surfaceVariant,
                  borderless: true,
                }}
                style={({ pressed }) => [
                  styles.attachButton,
                  Platform.OS === "ios" && pressed && { opacity: 0.6 },
                ]}
              >
                <MaterialIcons
                  name="add-photo-alternate"
                  size={24}
                  color={isStreaming ? theme.textSecondary : theme.primary}
                />
              </Pressable>
            )}
            <TextInput
              style={[styles.input, { color: theme.text }]}
              placeholder="Message Iishnitsa..."
              placeholderTextColor={theme.textSecondary}
              value={inputText}
              onChangeText={(text) =>
                editDraft((draft) => ({ ...draft, text }))
              }
              multiline
              maxLength={4000}
              editable={!isStreaming}
              onSubmitEditing={handleSend}
              blurOnSubmit={false}
              accessibilityLabel="Message input"
            />
            <Pressable
              onPress={
                stoppableRun
                  ? () => finishForeground(stoppableRun, true)
                  : handleSend
              }
              disabled={!composerActionEnabled}
              accessibilityRole="button"
              accessibilityLabel={
                stoppableRun ? t.stopResponse : "Send message"
              }
              accessibilityState={{ disabled: !composerActionEnabled }}
              android_ripple={{
                color: theme.primaryContainer,
                borderless: true,
              }}
              style={({ pressed }) => [
                styles.sendButton,
                {
                  backgroundColor: composerActionEnabled
                    ? theme.primary
                    : theme.surfaceVariant,
                },
                Platform.OS === "ios" && pressed && { opacity: 0.8 },
              ]}
            >
              <MaterialIcons
                name={stoppableRun ? "stop" : "send"}
                size={20}
                color={
                  composerActionEnabled ? theme.buttonText : theme.textSecondary
                }
              />
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
      <PromptSelectorModal
        visible={promptSelectorVisible}
        onClose={() => handlePromptSelect(null)}
        onSelect={handlePromptSelect}
      />
      <Modal
        visible={modelSelectorVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setModelSelectorVisible(false)}
      >
        <Pressable
          style={[styles.modelOverlay, { backgroundColor: theme.modalOverlay }]}
          onPress={() => setModelSelectorVisible(false)}
        >
          <View
            style={[
              styles.modelSheet,
              {
                backgroundColor: theme.backgroundDefault,
                paddingBottom: insets.bottom + Spacing.md,
              },
            ]}
          >
            <View style={styles.modelSheetHeader}>
              <ThemedText style={styles.modelSheetTitle}>Model</ThemedText>
              <Pressable
                onPress={() => setModelSelectorVisible(false)}
                accessibilityRole="button"
                accessibilityLabel="Close model selector"
              >
                <MaterialIcons name="close" size={24} color={theme.text} />
              </Pressable>
            </View>
            {modelsLoading ? (
              <ActivityIndicator
                size="small"
                color={theme.primary}
                style={{ paddingVertical: Spacing.xl }}
              />
            ) : (
              <ScrollView style={styles.modelList}>
                <Pressable
                  style={({ pressed }) => [
                    styles.modelOption,
                    {
                      backgroundColor: !settings.endpoint.model
                        ? theme.surfaceVariant
                        : pressed
                          ? theme.surfaceVariant
                          : "transparent",
                    },
                  ]}
                  onPress={() => handleSelectModel("")}
                  accessibilityRole="radio"
                  accessibilityState={{
                    selected: !settings.endpoint.model,
                  }}
                >
                  <ThemedText style={{ color: theme.text }}>Auto</ThemedText>
                  {!settings.endpoint.model && (
                    <MaterialIcons
                      name="check"
                      size={20}
                      color={theme.primary}
                    />
                  )}
                </Pressable>
                {modelOptions.map((model) => (
                  <Pressable
                    key={model}
                    style={({ pressed }) => [
                      styles.modelOption,
                      {
                        backgroundColor:
                          settings.endpoint.model === model
                            ? theme.surfaceVariant
                            : pressed
                              ? theme.surfaceVariant
                              : "transparent",
                      },
                    ]}
                    onPress={() => handleSelectModel(model)}
                    accessibilityRole="radio"
                    accessibilityState={{
                      selected: settings.endpoint.model === model,
                    }}
                  >
                    <ThemedText style={{ color: theme.text }} numberOfLines={1}>
                      {model}
                    </ThemedText>
                    {settings.endpoint.model === model && (
                      <MaterialIcons
                        name="check"
                        size={20}
                        color={theme.primary}
                      />
                    )}
                  </Pressable>
                ))}
                {modelOptions.length === 0 && !modelsLoading && (
                  <ThemedText
                    style={[
                      styles.modelEmptyText,
                      { color: theme.textSecondary },
                    ]}
                  >
                    {!resolvedBaseUrl
                      ? "Set Base URL in Settings"
                      : !isEndpointConfigured
                        ? "Set API key in Settings"
                        : "No models loaded"}
                  </ThemedText>
                )}
              </ScrollView>
            )}
          </View>
        </Pressable>
      </Modal>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: Spacing.sm,
    paddingBottom: Spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerButton: {
    padding: Spacing.sm,
    minWidth: 44,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  headerCenter: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: Spacing.sm,
    minWidth: 0,
  },
  headerTitleGroup: {
    flex: 1,
    minWidth: 0,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: Spacing.sm,
  },
  headerTitle: {
    ...Typography.titleMedium,
    fontWeight: "600",
    maxWidth: "100%",
  },
  headerSubtitle: {
    ...Typography.bodySmall,
  },
  keyboardContainer: {
    flex: 1,
  },
  messageList: {
    padding: Spacing.lg,
    flexGrow: 1,
  },
  messageBubble: {
    flexDirection: "row",
    maxWidth: "85%",
    marginBottom: Spacing.md,
    padding: Spacing.messagePadding,
    borderRadius: BorderRadius.message,
  },
  userBubble: {
    borderBottomRightRadius: Spacing.xs,
  },
  aiBubble: {
    borderBottomLeftRadius: Spacing.xs,
  },
  avatarSmall: {
    width: 28,
    height: 28,
    borderRadius: BorderRadius.full,
    justifyContent: "center",
    alignItems: "center",
    marginRight: Spacing.sm,
  },
  messageContent: {
    flex: 1,
  },
  attachmentsContainer: {
    marginBottom: Spacing.sm,
  },
  messageText: {
    ...Typography.bodyLarge,
  },
  typingDots: {
    paddingVertical: Spacing.xs,
  },
  typingIndicatorContainer: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: Spacing.md,
    paddingLeft: Spacing.lg,
    gap: Spacing.sm,
  },
  emptyState: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: Spacing["3xl"],
  },
  emptyGradientIcon: {
    width: 120,
    height: 120,
    borderRadius: 60,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: Spacing.xl,
  },
  emptyTitle: {
    ...Typography.headlineSmall,
    textAlign: "center",
    marginBottom: Spacing.sm,
  },
  emptySubtitle: {
    ...Typography.bodyMedium,
    textAlign: "center",
  },
  inputContainer: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  attachmentsPreview: {
    marginBottom: Spacing.sm,
    paddingLeft: Spacing.xs,
  },
  inputWrapper: {
    flexDirection: "row",
    alignItems: "flex-end",
    borderRadius: BorderRadius.xl,
    paddingLeft: Spacing.xs,
    paddingRight: Spacing.xs,
    paddingVertical: Spacing.xs,
  },
  attachButton: {
    width: 44,
    height: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  input: {
    flex: 1,
    ...Typography.bodyLarge,
    maxHeight: 120,
    paddingVertical: Spacing.sm,
  },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: BorderRadius.full,
    justifyContent: "center",
    alignItems: "center",
    marginLeft: Spacing.sm,
  },
  modelOverlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  modelSheet: {
    borderTopLeftRadius: BorderRadius["2xl"],
    borderTopRightRadius: BorderRadius["2xl"],
    paddingTop: Spacing.lg,
    maxHeight: "60%",
  },
  modelSheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: Spacing.lg,
    marginBottom: Spacing.md,
  },
  modelSheetTitle: {
    ...Typography.titleLarge,
    fontWeight: "600",
  },
  modelList: {
    paddingHorizontal: Spacing.sm,
  },
  modelOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.md,
  },
  modelEmptyText: {
    ...Typography.bodyMedium,
    textAlign: "center",
    paddingVertical: Spacing.xl,
  },
});
