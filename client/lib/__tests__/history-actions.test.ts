import AsyncStorage from "@react-native-async-storage/async-storage";
import { useChatStore } from "../store";
import { localDayDifference } from "../calendar";
import { getTranslations } from "../translations";

const store = useChatStore.getState;
const current = () => store().getCurrentChat()!;
beforeEach(() => {
  useChatStore.setState({ chats: [], currentChatId: null });
  store().createNewChat();
  jest.clearAllMocks();
});

it("restores the deleted last chat instead of keeping the automatic replacement", () => {
  const original = current();
  store().deleteChat(original.id);
  expect(current().id).not.toBe(original.id);
  store().restoreChat(original);
  expect(store().chats).toEqual([original]);
  expect(current()).toEqual(original);
  expect(AsyncStorage.setItem).toHaveBeenCalledWith(
    expect.any(String),
    original.id,
  );
});

it("does not discard a replacement already in use", () => {
  const original = current();
  store().deleteChat(original.id);
  store().addMessage({ role: "user", content: "Keep me" });
  const replacement = current();
  store().restoreChat(original);
  expect(store().chats).toEqual([replacement, original]);
  expect(current()).toEqual(replacement);
});

it("replaces a deleted generated title using the next surviving question", () => {
  const first = store().addMessage({
    role: "user",
    content: "sensitive".repeat(10),
  });
  store().addMessage({ role: "assistant", content: "response" });
  const next = store().addMessage({ role: "user", content: "second" });
  store().deleteMessage(first);
  expect(current().title).toBe("second");
  store().deleteMessage(next);
  expect(current().title).toBe(getTranslations().newChat);
  store().addMessage({ role: "user", content: "third" });
  expect(current().title).toBe("third");
});

it("retains a title unrelated to the first question", () => {
  const first = store().addMessage({ role: "user", content: "original" });
  useChatStore.setState({ chats: [{ ...current(), title: "edited" }] });
  store().deleteMessage(first);
  expect(current().title).toBe("edited");
});

it("counts local dates even if less than 48 hours elapsed", () => {
  const monday = new Date(2026, 2, 16, 0, 1);
  expect(localDayDifference(monday, new Date(2026, 2, 14, 23, 59))).toBe(2);
  expect(localDayDifference(monday, new Date(2026, 2, 15, 23, 59))).toBe(1);
  expect(localDayDifference(monday, new Date(2026, 2, 16, 0, 0))).toBe(0);
});

it("falls back to the next image and ignores a repeated removal", () => {
  const id = store().addMessage({ role: "user", content: "remove me" });
  store().addMessage({
    role: "user",
    content: "",
    attachments: [
      {
        id: "image",
        type: "image",
        uri: "file:///test.png",
        mimeType: "image/png",
      },
    ],
  });
  store().deleteMessage(id);
  const surviving = current();
  expect(surviving.title).toBe("[Image]");
  store().deleteMessage(id);
  expect(current()).toBe(surviving);
});

it("recovers a stale active ID without associating a phantom undo", () => {
  useChatStore.setState({ chats: [], currentChatId: "stale" });
  store().deleteChat("stale");
  expect(current().id).not.toBe("stale");
  expect(current().messages).toEqual([]);
});
