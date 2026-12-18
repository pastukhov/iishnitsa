import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";
import * as Clipboard from "expo-clipboard";
import { Alert, ActionSheetIOS, FlatList, TextInput } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { PromptSelectorModal } from "@/components/PromptSelectorModal";
import ChatScreen from "../ChatScreen";
import { sendChatMessage, flushQueuedChatMessages } from "@/lib/api";
import { requestImageGeneration } from "@/lib/tool-dispatch";
import { pickImageFromLibrary } from "@/lib/image-utils";
import { useChatStore, type Chat, type MessageAttachment } from "@/lib/store";

jest.mock("@/lib/image-utils", () => ({ pickImageFromLibrary: jest.fn() }));
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ dispatch: jest.fn(), navigate: jest.fn() }),
  DrawerActions: { openDrawer: jest.fn() },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@expo/vector-icons", () => ({ MaterialIcons: () => null }));
jest.mock("expo-linear-gradient", () => ({
  LinearGradient: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("react-native-markdown-display", () => ({
  __esModule: true,
  default: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock("@/components/PromptSelectorModal", () => ({
  PromptSelectorModal: () => null,
}));
jest.mock("@/lib/api", () => ({
  sendChatMessage: jest.fn(),
  flushQueuedChatMessages: jest.fn(async () => ({
    processed: 0,
    failed: 0,
    remaining: 0,
  })),
  testConnection: jest.fn(),
}));
jest.mock("@/lib/tool-dispatch", () => ({ requestImageGeneration: jest.fn() }));
jest.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US" }],
}));

const send = jest.mocked(sendChatMessage);
const queue = jest.mocked(flushQueuedChatMessages);
const generateImage = jest.mocked(requestImageGeneration);
const initial = useChatStore.getState();
let screen: ReactTestRenderer;
let runs: {
  messages: Parameters<typeof sendChatMessage>[0];
  chunk: Parameters<typeof sendChatMessage>[2];
  options: NonNullable<Parameters<typeof sendChatMessage>[5]>;
  complete: () => void;
  fail: (error: Error) => void;
}[];

function chat(id: string): Chat {
  return {
    id,
    title: id,
    messages: [],
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    promptSelection: "none",
  };
}

beforeEach(async () => {
  runs = [];
  send.mockImplementation(
    (messages, _endpoint, chunk, _servers, _enabled, options) =>
      new Promise<void>((complete, fail) => {
        runs.push({ messages, chunk, options: options!, complete, fail });
      }),
  );
  useChatStore.setState({
    ...initial,
    loadFromStorage: async () => {},
    isStreaming: false,
    currentChatId: "one",
    chats: [chat("one"), chat("two")],
    settings: {
      ...initial.settings,
      memoryAccountId: "account",
      endpoint: {
        ...initial.settings.endpoint,
        providerId: "custom",
        baseUrl: "https://example.test/v1",
        model: "fixture-chat",
      },
    },
  });
  await act(async () => {
    screen = create(<ChatScreen />);
  });
});

afterEach(async () => {
  await act(async () => screen.unmount());
  jest.restoreAllMocks();
});

function button(label: string) {
  return screen.root
    .findAllByProps({ accessibilityLabel: label })
    .find((element) => typeof element.props.onPress === "function");
}

async function press(label: string) {
  const target = button(label);
  expect(target).toBeDefined();
  await act(async () => {
    void target!.props.onPress();
  });
}

async function ask(text: string) {
  await act(async () => {
    screen.root.findByType(TextInput).props.onChangeText(text);
  });
  await press("Send message");
}

const messages = () => useChatStore.getState().getCurrentChat()!.messages;

it("skips queue notices in foreground and restores earlier replies at replay time", async () => {
  await ask("first");
  await act(async () => {
    runs[0].options.onQueued?.("queued");
    runs[0].complete();
  });
  await ask("follow-up");
  const pending = runs[1];
  await act(async () => {
    pending.options.onQueued?.("queued2");
    pending.complete();
    const state = useChatStore.getState();
    state.updateAssistantMessage("one", messages()[1].id, {
      content: "first answer",
    });
    useChatStore.getState().addMessage({ role: "user", content: "later" });
  });
  const replay = queue.mock.calls.at(-1)![0].prepareReplay!({
    messages: pending.messages,
    assistantId: pending.options.assistantId,
    endpoint: initial.settings.endpoint,
    mcpEnabled: false,
    mcpServers: [],
  });
  expect(replay?.map((m) => m.content)).toEqual([
    "first",
    "first answer",
    "follow-up",
  ]);
});

it("never sends a pending queue notice as an assistant reply", async () => {
  await ask("first");
  await act(async () => {
    runs[0].options.onQueued?.("queue-1");
    runs[0].complete();
  });
  await ask("second");
  expect(runs[1].messages.map((m) => m.content)).toEqual(["first", "second"]);
});

it("keeps the image draft and warns when the new provider cannot accept images", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await act(async () =>
    useChatStore
      .getState()
      .updateEndpoint({ providerId: "openai", apiKey: "fake" }),
  );
  jest.mocked(pickImageFromLibrary).mockResolvedValueOnce({
    id: "img",
    type: "image",
    uri: "file:///img",
    mimeType: "image/png",
  });
  jest
    .spyOn(ActionSheetIOS, "showActionSheetWithOptions")
    .mockImplementation((_, choose) => choose(1));
  await press("Attach image");
  await act(async () =>
    useChatStore
      .getState()
      .updateEndpoint({ providerId: "deepseek", model: "deepseek-chat" }),
  );
  await ask("identify");
  expect(alert).toHaveBeenCalledWith(expect.stringMatching(/image/i));
  expect(messages()).toEqual([]);
  expect(runs).toHaveLength(0);
  expect(button("Remove image")).toBeDefined();
  expect(screen.root.findByType(TextInput).props.value).toBe("identify");
  await act(async () =>
    useChatStore
      .getState()
      .updateEndpoint({ providerId: "openai", model: "gpt-4o" }),
  );
  await press("Send message");
  expect(runs[0].messages[0].attachments?.[0].id).toBe("img");
});

it("passes custom auto discovery to the queue-aware chat transport", async () => {
  await act(async () => useChatStore.getState().updateEndpoint({ model: "" }));
  await ask("offline");
  expect(runs).toHaveLength(1);
  expect(runs[0].options.queueOnFailure).toBe(true);
});

it("keeps text and attachments with their original chat, even across a delayed picker", async () => {
  const input = () => screen.root.findByType(TextInput).props;
  let finishPick!: (value: MessageAttachment) => void;
  jest.mocked(pickImageFromLibrary).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishPick = resolve;
      }),
  );
  jest
    .spyOn(ActionSheetIOS, "showActionSheetWithOptions")
    .mockImplementation((_, cb) => cb(1));
  await act(async () => {
    useChatStore.getState().updateEndpoint({ providerId: "openai" });
    input().onChangeText("private");
  });
  const staleSend = button("Send message")!.props.onPress;
  await press("Attach image");
  await act(async () => {
    useChatStore.getState().selectChat("two");
  });
  await act(async () => {
    staleSend();
    finishPick({
      id: "img",
      type: "image",
      uri: "file:///img",
      mimeType: "image/png",
    });
  });
  expect(input().value).toBe("");
  expect(button("Remove image")).toBeUndefined();
  expect(messages()).toHaveLength(0);
  await act(async () => {
    useChatStore.getState().selectChat("one");
  });
  expect(input().value).toBe("private");
  expect(button("Remove image")).toBeDefined();
  await act(async () => {
    useChatStore.getState().createNewChat();
  });
  expect(input().value).toBe("");
  expect(button("Remove image")).toBeUndefined();
  await act(async () => {
    useChatStore.getState().updateSettings({ memoryAccountId: "other" });
    useChatStore.getState().selectChat("one");
  });
  expect(input().value).toBe("");
  expect(button("Remove image")).toBeUndefined();
});

it("follows streaming content only while reading near the end", async () => {
  await ask("long answer");
  const list = screen.root.findByType(FlatList);
  const scroll = jest
    .spyOn(list.instance, "scrollToEnd")
    .mockImplementation(() => {});
  const move = (y: number, event = "onScroll") =>
    list.props[event]({
      nativeEvent: {
        contentOffset: { y },
        layoutMeasurement: { height: 500 },
        contentSize: { height: 2000 },
      },
    });
  list.props.onScrollBeginDrag();
  move(0);
  move(0, "onScrollEndDrag");
  await act(async () => runs[0].chunk("long".repeat(500)));
  list.props.onContentSizeChange(300, 2000);
  expect(scroll).not.toHaveBeenCalled();
  move(1490);
  list.props.onContentSizeChange(300, 2200);
  expect(scroll).toHaveBeenCalledWith({ animated: true });
  move(1000);
  list.props.onContentSizeChange(300, 2400);
  expect(scroll).toHaveBeenCalledTimes(2);
});

it.each(["success", "failure", "account switch"])(
  "routes delayed images by their original chat and message IDs: %s",
  async (outcome) => {
    let resolve!: (
      value: Awaited<ReturnType<typeof requestImageGeneration>>,
    ) => void;
    let reject!: (error: Error) => void;
    generateImage.mockImplementationOnce(
      () =>
        new Promise((ok, fail) => {
          resolve = ok;
          reject = fail;
        }),
    );
    await act(async () => {
      useChatStore.getState().updateEndpoint({ model: "gpt-image-1" });
    });
    await ask("draw");
    await act(async () => {
      const state = useChatStore.getState();
      state.selectChat("two");
      if (outcome === "account switch") {
        state.updateSettings({ memoryAccountId: "other" });
        state.updateSettings({ memoryAccountId: "account" });
      }
    });
    await act(async () => {
      if (outcome === "failure") reject(new Error("broken"));
      else
        resolve({
          attachment: {
            id: "image",
            type: "image",
            uri: "file:///image.png",
            mimeType: "image/png",
          },
        });
    });
    expect(messages()).toHaveLength(0);
    await act(async () => {
      useChatStore.getState().selectChat("one");
    });
    if (outcome === "success")
      expect(messages()[1].attachments?.[0].id).toBe("image");
    else if (outcome === "failure")
      expect(messages()[1].content).toBe("Error: broken");
    else expect(messages()[1].attachments).toBeUndefined();
  },
);

it("stops a streamed answer, retains partial history and ignores stale callbacks and finally", async () => {
  await ask("First question");
  expect(runs).toHaveLength(1);
  expect(runs[0].options.signal?.aborted).toBe(false);
  await act(async () => runs[0].chunk("Partial answer"));
  await press("Stop response");

  expect(runs[0].options.signal?.aborted).toBe(true);
  expect(messages()[1]).toMatchObject({
    content: "Partial answer",
    responseStatus: "stopped",
  });
  const savedChats = jest.mocked(AsyncStorage.setItem).mock.calls.at(-1)![1];
  expect(JSON.parse(savedChats)[0].messages[1]).toMatchObject({
    content: "Partial answer",
    responseStatus: "stopped",
  });
  expect(screen.root.findByType(TextInput).props.editable).toBe(true);

  await ask("Follow-up");
  expect(runs[1].messages.map((message) => message.content)).toEqual([
    "First question",
    "Partial answer",
    "Follow-up",
  ]);
  await act(async () => {
    runs[0].chunk("Late content");
    runs[0].options.onQueued?.("late-queue");
    runs[0].fail(new Error("Late failure"));
  });
  expect(messages()[1].content).toBe("Partial answer");
  expect(messages()[3].content).toBe("");
  expect(button("Stop response")).toBeDefined();
  expect(screen.root.findByType(TextInput).props.editable).toBe(false);
  await act(async () => {
    runs[1].chunk("New answer");
    runs[1].complete();
  });
  expect(messages()[3].content).toBe("New answer");
  expect(button("Stop response")).toBeUndefined();
});

it("dismisses the replacement prompt picker without changing the restored preset", async () => {
  const saved: Chat = {
    ...chat("one"),
    promptSelection: "preset",
    promptId: "preset1",
  };
  const modal = () => screen.root.findByType(PromptSelectorModal).props;
  await act(async () => {
    useChatStore.setState({ chats: [saved] });
  });
  await act(async () => useChatStore.getState().deleteChat(saved.id));
  expect(modal().visible).toBe(true);
  const staleClose = modal().onClose;
  await act(async () => useChatStore.getState().restoreChat(saved));
  expect(modal().visible).toBe(false);
  await act(async () => {
    staleClose();
    modal().onClose();
  });
  expect(useChatStore.getState().getCurrentChat()).toMatchObject({
    promptSelection: "preset",
    promptId: "preset1",
  });
});

it.each([false, true])(
  "restores a deleted draft only within its account (switch=%s)",
  async (switchAccount) => {
    const saved = useChatStore.getState().getCurrentChat()!;
    const input = () => screen.root.findByType(TextInput).props;
    await act(async () => {
      input().onChangeText("private");
    });
    await act(async () => useChatStore.getState().deleteChat(saved.id));
    expect(input().value).toBe("");
    if (switchAccount)
      await act(async () =>
        useChatStore.getState().updateSettings({ memoryAccountId: "other" }),
      );
    await act(async () => {
      useChatStore.getState().restoreChat(saved);
      useChatStore.getState().selectChat(saved.id);
    });
    expect(input().value).toBe(switchAccount ? "" : "private");
  },
);

it("warns that a dispatched MCP tool may have run and stops regeneration too", async () => {
  await ask("Use a tool");
  await act(async () => {
    runs[0].options.onExecutionEvent?.({
      type: "operation_dispatched",
      operation: "mcp",
      attemptId: "attempt",
      operationId: "operation",
      runId: "run",
      sequence: 1,
      timestampMs: 1,
    });
  });
  await press("Stop response");
  expect(messages()[1]).toMatchObject({
    content: "",
    responseStatus: "stopped-after-mcp-dispatch",
  });
  expect(JSON.stringify(screen.toJSON())).toContain(
    "A tool request was sent. It may have already run.",
  );

  await act(async () => {
    const list = screen.root.findByType(FlatList);
    const bubble = list.props.renderItem({ item: messages()[1], index: 1 });
    void bubble.props.onRegenerate();
  });
  expect(runs[1].messages.map((message) => message.content)).toEqual([
    "Use a tool",
  ]);
  await press("Stop response");
  expect(runs[1].options.signal?.aborted).toBe(true);
  expect(messages()[1].responseStatus).toBe("stopped");
});

it("cancels the owned run on chat or account change even when switching away and back in one batch", async () => {
  await ask("Original scope");
  await act(async () => {
    useChatStore.getState().selectChat("two");
    useChatStore.getState().selectChat("one");
  });
  expect(runs[0].options.signal?.aborted).toBe(true);
  expect(button("Stop response")).toBeUndefined();
  await ask("Same chat again");
  await act(async () => {
    useChatStore.getState().updateSettings({ memoryAccountId: "new-account" });
    runs[1].chunk("Wrong scope");
    runs[1].complete();
  });
  expect(runs[1].options.signal?.aborted).toBe(true);
  expect(messages().some((message) => message.content === "Wrong scope")).toBe(
    false,
  );
  expect(screen.root.findByType(TextInput).props.editable).toBe(true);
});

it("does not offer Stop for direct image generation or offline replay", async () => {
  let finishImage!: (
    value: Awaited<ReturnType<typeof requestImageGeneration>>,
  ) => void;
  generateImage.mockImplementation(
    () => new Promise((resolve) => (finishImage = resolve)),
  );
  await act(async () => {
    useChatStore.getState().updateEndpoint({ model: "gpt-image-1" });
  });
  await ask("Draw a circle");
  expect(generateImage).toHaveBeenCalledTimes(1);
  expect(button("Stop response")).toBeUndefined();
  await act(async () => {
    finishImage({
      attachment: {
        id: "image",
        type: "image",
        uri: "file:///image.png",
        mimeType: "image/png",
      },
    });
  });

  const callbacks = queue.mock.calls.at(-1)![0];
  expect(callbacks.canStart?.()).toBe(true);
  await act(async () => callbacks.onItemStart?.());
  expect(screen.root.findByType(TextInput).props.editable).toBe(false);
  expect(button("Stop response")).toBeUndefined();
  await act(async () => callbacks.onItemFinish?.());
});

async function switchDuringReplay() {
  const replay = queue.mock.calls.at(-1)![0];
  await act(async () => replay.onItemStart?.());
  await act(async () => {
    useChatStore.getState().selectChat("two");
  });
  return replay;
}

it("leaves a different composer available and never clears its foreground run", async () => {
  const replay = await switchDuringReplay();
  expect(screen.root.findByType(TextInput).props.editable).toBe(true);
  expect(screen.root.findByType(FlatList).props.ListFooterComponent).toBeNull();
  await ask("Independent request");
  await act(async () => replay.onItemFinish?.());
  expect(screen.root.findByType(TextInput).props.editable).toBe(false);
  await press("Stop response");
});

it("persists a replay chunk in the original chat after navigation", async () => {
  const replay = await switchDuringReplay();
  await act(async () => {
    replay.onChunk("Delayed response");
  });
  expect(messages()).toHaveLength(0);
  await act(async () => {
    useChatStore.getState().selectChat("one");
  });
  expect(screen.root.findByType(TextInput).props.editable).toBe(false);
  await act(async () => replay.onItemFinish?.());
  expect(messages()[0].content).toBe("Delayed response");
  expect(screen.root.findByType(TextInput).props.editable).toBe(true);
});

it("stores an image-only replay on the original assistant message", async () => {
  const replay = await switchDuringReplay();
  const image: MessageAttachment = {
    id: "image",
    type: "image",
    uri: "file:///answer.png",
    mimeType: "image/png",
  };
  await act(async () => {
    replay.onAttachment?.(image);
    replay.onItemFinish?.();
  });
  expect(messages()).toHaveLength(0);
  expect(useChatStore.getState().chats[0].messages[0].attachments).toEqual([
    image,
  ]);
});

it("invalidates replay updates permanently when the account changes", async () => {
  const replay = await switchDuringReplay();
  await act(async () => {
    const state = useChatStore.getState();
    state.updateSettings({ memoryAccountId: "other" });
    state.updateSettings({ memoryAccountId: "account" });
    state.selectChat("one");
    expect(replay.getMCPSettings).toThrow(/no longer available/);
    replay.onChunk("stale");
    replay.onItemFinish?.();
  });
  expect(messages()[0].content).toBe("");
});

it("defers a pending replay during a foreground run, even if its probe began earlier", async () => {
  const replay = queue.mock.calls.at(-1)![0];
  expect(replay.canStart?.()).toBe(true);
  await ask("Keep this request separate");
  expect(replay.canStart?.()).toBe(false);
  expect(button("Stop response")).toBeDefined();
  await press("Stop response");
  expect(replay.canStart?.()).toBe(true);
});

it("aborts on unmount and releases the shared stream even if the request never settles", async () => {
  await ask("Keep my partial answer");
  await act(async () => runs[0].chunk("Partial answer"));
  await act(async () => screen.unmount());
  expect(runs[0].options.signal?.aborted).toBe(true);
  expect(useChatStore.getState().isStreaming).toBe(false);
  expect(messages()[1]).toMatchObject({
    content: "Partial answer",
    responseStatus: "stopped",
  });
});

it("does not resurrect a deleted assistant message or change another one", async () => {
  await ask("Delete this answer");
  const removed = messages()[1];
  await act(async () => {
    const state = useChatStore.getState();
    state.deleteMessage(removed.id);
    state.addMessage({ role: "assistant", content: "Other message" });
    runs[0].chunk("Late content");
  });
  await press("Stop response");
  expect(messages().map((message) => message.content)).toEqual([
    "Delete this answer",
    "Other message",
  ]);
  expect(messages()[1].responseStatus).toBeUndefined();
  expect(runs[0].options.signal?.aborted).toBe(true);
});

it.each(["only question", "after another answer", "after another question"])(
  "disables regeneration after deleting its question (%s), even from an open menu",
  async (scenario) => {
    const state = useChatStore.getState();
    let question = "";
    await act(async () => {
      if (scenario !== "only question")
        state.addMessage({ role: "user", content: "earlier" });
      if (scenario === "after another answer")
        state.addMessage({ role: "assistant", content: "answer" });
      question = state.addMessage({ role: "user", content: "removed" });
      state.addMessage({ role: "assistant", content: "orphan" });
    });
    const action = () => {
      const index = messages().length - 1;
      return screen.root
        .findByType(FlatList)
        .props.renderItem({ item: messages()[index], index }).props
        .onRegenerate;
    };
    const stale = action();
    expect(stale).toBeDefined();
    await act(async () => {
      state.deleteMessage(question);
    });
    expect(action()).toBeUndefined();
    await act(async () => {
      stale();
    });
    expect(runs).toHaveLength(0);
    expect(messages().at(-1)?.content).toBe("orphan");
  },
);

it("regenerates a legacy replay without resending the queued notice", async () => {
  const state = useChatStore.getState();
  await act(async () => {
    state.addMessage({ role: "user", content: "original" });
    state.addMessage({
      role: "assistant",
      content: "Queued. Will retry when you're back online.",
    });
    state.addMessage({ role: "assistant", content: "replayed" });
  });
  await act(async () => {
    screen.root
      .findByType(FlatList)
      .props.renderItem({ item: messages()[2], index: 2 })
      .props.onRegenerate();
  });
  expect(runs[0].messages.map((m) => m.content)).toEqual(["original"]);
  expect(messages().map((m) => m.content)).toEqual(["original", ""]);
});

it("copies the visible stopped label when no text arrived", async () => {
  await ask("First");
  await press("Stop response");
  jest
    .spyOn(ActionSheetIOS, "showActionSheetWithOptions")
    .mockImplementation((_, choose) => choose(0));
  await act(async () => {
    screen.root
      .findAll((x) => !!x.props.onLongPress)
      .at(-1)!
      .props.onLongPress();
  });
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith("Response stopped");
});

it("keeps all later turns when regeneration requires a missing key", async () => {
  const state = useChatStore.getState();
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await act(async () => {
    state.updateEndpoint({ providerId: "openai", apiKey: "" });
    state.addMessage({ role: "user", content: "first" });
    state.addMessage({ role: "assistant", content: "answer" });
    state.addMessage({ role: "user", content: "later" });
  });
  const before = messages();
  await act(async () => {
    screen.root
      .findByType(FlatList)
      .props.renderItem({ item: before[1], index: 1 })
      .props.onRegenerate();
  });
  expect(messages()).toEqual(before);
  expect(runs).toHaveLength(0);
  expect(alert).toHaveBeenCalledWith(expect.stringContaining("API key"));
});

it("preserves partial output as stopped on a network failure", async () => {
  await ask("Instructions");
  await act(async () => {
    runs[0].chunk("Step one");
    runs[0].fail(new Error("Network request failed"));
  });
  expect(messages()[1]).toMatchObject({
    content: "Step one",
    responseStatus: "stopped",
  });
  expect(useChatStore.getState().isStreaming).toBe(false);
});

it("excludes local diagnostics but keeps genuine answers with error-like text", async () => {
  await ask("First");
  await act(async () => runs[0].fail(new Error("offline")));
  expect(messages()[1].content).toBe("Error: offline");
  await ask("Retry");
  await act(async () => {
    runs[1].chunk("Error: offline");
    runs[1].complete();
  });
  await ask("Next");
  expect(runs[2].messages.map((m) => m.content)).toEqual([
    "First",
    "Retry",
    "Error: offline",
    "Next",
  ]);
});

it("does not pass a missing-key diagnostic to the model after reconfiguration", async () => {
  const state = useChatStore.getState();
  await act(async () =>
    state.updateEndpoint({ providerId: "openai", apiKey: "" }),
  );
  await ask("One");
  expect(messages()[1].content).toContain("API key");
  await act(async () => state.updateEndpoint({ apiKey: "fixture" }));
  await ask("Two");
  expect(runs[0].messages.map((m) => m.content)).toEqual(["One", "Two"]);
});

it("aborts generation when deleting its partial response and ignores late chunks", async () => {
  await ask("Question");
  await act(async () => runs[0].chunk("partial"));
  await act(async () =>
    screen.root
      .findByType(FlatList)
      .props.renderItem({ item: messages()[1], index: 1 })
      .props.onDelete(),
  );
  expect(runs[0].options.signal?.aborted).toBe(true);
  expect(screen.root.findByType(TextInput).props.editable).toBe(true);
  await ask("Another question");
  await act(async () => {
    runs[0].chunk("late");
    runs[0].complete();
  });
  expect(messages().map((m) => m.content)).toEqual([
    "Question",
    "Another question",
    "",
  ]);
  expect(useChatStore.getState().isStreaming).toBe(true);
});

it.each([false, true])(
  "restores the original branch if regeneration fails (partial=%s)",
  async (partial) => {
    const state = useChatStore.getState();
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await act(async () => {
      state.addMessage({ role: "user", content: "one" });
      state.addMessage({ role: "assistant", content: "old" });
      state.addMessage({ role: "user", content: "two" });
      state.addMessage({ role: "assistant", content: "later" });
    });
    const before = messages();
    await act(async () =>
      screen.root
        .findByType(FlatList)
        .props.renderItem({ item: before[1], index: 1 })
        .props.onRegenerate(),
    );
    await act(async () => {
      if (partial) runs[0].chunk("incomplete");
      runs[0].fail(new Error("Network request failed"));
    });
    expect(messages()).toEqual(before);
    expect(runs[0].options.queueOnFailure).toBe(false);
    expect(alert).toHaveBeenCalledWith(
      expect.stringContaining("Network request failed"),
    );
    const persisted = jest.mocked(AsyncStorage.setItem).mock.calls.at(-1)![1];
    expect(JSON.parse(persisted)[0].messages).toEqual(before);
  },
);

it("restores only a still-live replacement without reviving a deleted question", async () => {
  const state = useChatStore.getState();
  await act(async () => {
    state.addMessage({ role: "user", content: "one" });
    state.addMessage({ role: "assistant", content: "before" });
  });
  const original = messages().slice(1);
  await act(async () => {
    state.deleteMessagesFromIndex(1);
    const id = state.addMessage({ role: "assistant", content: "replacement" });
    state.deleteMessage(messages()[0].id);
    state.restoreRegeneration("one", id, original);
    state.restoreRegeneration("one", id, original);
  });
  expect(messages()).toEqual([{ ...original[0], questionDeleted: true }]);
  expect(original[0].questionDeleted).toBeUndefined();
});
