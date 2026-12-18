import AsyncStorage from "@react-native-async-storage/async-storage";
import { enqueueChatRequest, getQueuedChatRequests } from "../offline-queue";
import { useChatStore } from "../store";

const state = useChatStore.getState;
const data = new Map<string, string>();
const chatsKey = "@ai_agent_chats";
const queueKey = "@ai_agent_offline_queue";
const read = jest.mocked(AsyncStorage.getItem);

beforeEach(() => {
  jest.useFakeTimers();
  data.clear();
  read.mockImplementation(async (key) => data.get(key) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
    data.set(key, value);
  });
  useChatStore.setState(useChatStore.getInitialState(), true);
  state().createNewChat();
  state().addMessage({ role: "user", content: "saved" });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it.each([chatsKey, "@ai_agent_settings"])(
  "retries a transient read of %s without replacing history",
  async (key) => {
    const before = data.get(chatsKey);
    let failed = false;
    read.mockImplementation(async (k) => {
      if (k === key && !failed) {
        failed = true;
        throw Error("unavailable");
      }
      return data.get(k) ?? null;
    });
    useChatStore.setState(useChatStore.getInitialState(), true);
    await state().loadFromStorage();
    expect(failed).toBe(true);
    expect(data.get(chatsKey)).toBe(before);
    expect(state().getCurrentChat()?.messages[0].content).toBe("saved");
  },
);

async function enqueue(chatId: string, accountId?: string) {
  return enqueueChatRequest({
    chatId,
    messages: state().getCurrentChat()!.messages,
    endpoint: { ...state().settings.endpoint, apiKey: "secret" },
    mcpEnabled: false,
    mcpServers: [],
    memoryScope: accountId ? { accountId, chatId } : undefined,
  });
}

it("purges deleted chat payloads after undo expires without touching another chat or account", async () => {
  const id = state().currentChatId!;
  state().updateSettings({ memoryAccountId: "original" });
  await enqueue(id, "original");
  const other = await enqueue(id, "other");
  const second = await enqueue("second", "original");
  state().deleteChat(id);
  state().updateSettings({ memoryAccountId: "other" });
  await jest.advanceTimersByTimeAsync(4999);
  expect(await getQueuedChatRequests()).toHaveLength(3);
  await jest.advanceTimersByTimeAsync(1);
  expect(JSON.parse(data.get(queueKey)!)).toEqual([other, second]);
});

it("keeps an unscoped queue on undo and starts a fresh grace period on re-delete", async () => {
  const chat = state().getCurrentChat()!;
  const item = await enqueue(chat.id);
  state().deleteChat(chat.id);
  await jest.advanceTimersByTimeAsync(4000);
  state().restoreChat(chat);
  state().deleteChat(chat.id);
  await jest.advanceTimersByTimeAsync(2000);
  expect(await getQueuedChatRequests()).toEqual([item]);
  await jest.advanceTimersByTimeAsync(3000);
  expect(data.get(queueKey)).toBe("[]");
});

it("cleans up orphaned records after restart without deleting live ones", async () => {
  const live = await enqueue(state().currentChatId!);
  await enqueue("removed");
  await state().loadFromStorage();
  expect(await getQueuedChatRequests()).toEqual([live]);
});

it("retries cleanup on hydration if queue storage was unavailable", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const id = state().currentChatId!;
  await enqueue(id);
  const standalone = await enqueue("");
  state().deleteChat(id);
  await state().loadFromStorage();
  expect(await getQueuedChatRequests()).toHaveLength(2);
  read.mockRejectedValueOnce(Error("offline"));
  await jest.advanceTimersByTimeAsync(5000);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("offline storage"));
  await state().loadFromStorage();
  expect(await getQueuedChatRequests()).toEqual([standalone]);
});
