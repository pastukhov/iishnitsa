import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { TextInput } from "react-native";
import { runAgentChat } from "@/lib/agent/core";
import { getQueuedChatRequests } from "@/lib/offline-queue";
import { useChatStore } from "@/lib/store";
import ChatScreen from "../ChatScreen";

jest.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock("@expo/vector-icons", () => ({ MaterialIcons: () => null }));
jest.mock("react-native-markdown-display", () => () => null);
jest.mock("@/lib/agent/core", () => ({ runAgentChat: jest.fn() }));
jest.mock("@/components/PromptSelectorModal", () => ({
  PromptSelectorModal: () => null,
}));
jest.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US" }],
}));

const state = useChatStore.getState;
const messages = () => state().getCurrentChat()!.messages;
const agent = jest.mocked(runAgentChat);
let screen: ReactTestRenderer;
const online = async (isConnected: boolean) => {
  await act(async () => {
    jest
      .mocked(NetInfo.addEventListener)
      .mock.calls.at(-1)![0]({ isConnected } as Parameters<
        Parameters<typeof NetInfo.addEventListener>[0]
      >[0]);
  });
};
beforeEach(async () => {
  const data = new Map<string, string>();
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (k, v) => {
    data.set(k, v);
  });
  jest
    .mocked(AsyncStorage.getItem)
    .mockImplementation(async (k) => data.get(k) ?? null);
  useChatStore.setState(
    { ...useChatStore.getInitialState(), loadFromStorage: async () => {} },
    true,
  );
  state().createNewChat();
  state().updateEndpoint({
    providerId: "openai",
    apiKey: "fake",
    model: "gpt-4o",
  });
  agent.mockReset().mockImplementation(async (_messages, _endpoint, chunk) => {
    chunk("done");
  });
  await act(async () => {
    screen = create(<ChatScreen />);
  });
  await online(false);
});
afterEach(async () => {
  await act(async () => screen.unmount());
});
async function enqueue(question: string) {
  agent.mockRejectedValueOnce(new Error("Network request failed"));
  await act(async () =>
    screen.root.findByType(TextInput).props.onChangeText(question),
  );
  await act(async () => {
    screen.root
      .findAllByProps({ accessibilityLabel: "Send message" })
      .find((el) => typeof el.props.onPress === "function")!
      .props.onPress();
  });
  expect(messages().at(-1)?.content).toMatch(/Queued/);
}
it("replaces the persisted notice in place for each delivered item", async () => {
  await enqueue("first");
  await enqueue("second");
  const ids = messages().map((m) => m.id);
  await online(true);
  expect(messages().map((m) => m.content)).toEqual([
    "first",
    "done",
    "second",
    "done",
  ]);
  expect(messages().map((m) => m.id)).toEqual(ids);
  expect(await getQueuedChatRequests()).toEqual([]);
});
it("never dispatches a deleted offline question, including as context for later items", async () => {
  await enqueue("private");
  await enqueue("second");
  await act(async () => state().deleteMessage(messages()[0].id));
  await online(true);
  expect(agent).toHaveBeenCalledTimes(3);
  expect(agent.mock.calls.at(-1)![0].map((m) => m.content)).toEqual(["second"]);
  expect(messages().map((m) => m.content)).toEqual(["second", "done"]);
  expect(await getQueuedChatRequests()).toEqual([]);
});

it("reuses notices from queues saved before assistant IDs were recorded", async () => {
  await enqueue("legacy");
  const [entry] = await getQueuedChatRequests();
  delete entry.payload.assistantId;
  await AsyncStorage.setItem(
    "@ai_agent_offline_queue",
    JSON.stringify([entry]),
  );
  await online(true);
  expect(messages().map((m) => m.content)).toEqual(["legacy", "done"]);
});

it("discards a superseded request when its assistant placeholder is removed", async () => {
  await enqueue("superseded");
  await act(async () => state().deleteMessagesFromIndex(1));
  await online(true);
  expect(agent).toHaveBeenCalledTimes(1);
  expect(await getQueuedChatRequests()).toEqual([]);
});
