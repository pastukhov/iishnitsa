import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { useChatStore } from "@/lib/store";
import { testConnection } from "@/lib/api";
import SettingsScreen from "../SettingsScreen";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock("@expo/vector-icons", () => ({ MaterialIcons: "Icon" }));
jest.mock("react-native-toast-message", () => ({ show: jest.fn() }));
jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(),
  ImpactFeedbackStyle: {},
  notificationAsync: jest.fn(),
  NotificationFeedbackType: {},
}));
jest.mock("@/lib/api", () => ({ testConnection: jest.fn() }));

const state = useChatStore.getState;
let screen: ReactTestRenderer;
const field = (label: string) =>
  screen.root.findAll((node) => node.props.label === label)[0].props;
const pressTest = () =>
  screen.root
    .findAll((node) => node.props.onPress?.name === "handleTestConnection")[0]
    .props.onPress();
const run = async (fn: () => void) => {
  await act(async () => {
    fn();
  });
};

beforeEach(async () => {
  jest.useFakeTimers();
  jest
    .mocked(testConnection)
    .mockReset()
    .mockResolvedValue({ success: true, models: ["gpt-4o"], message: "ok" });
  useChatStore.setState(useChatStore.getInitialState(), true);
  state().createNewChat();
  state().updateSettings({ memoryEnabled: true, memoryMinImportance: 0.4 });
  state().updateEndpoint({
    providerId: "openai",
    apiKey: "fake",
    model: "gpt-4o",
  });
  await run(() => {
    screen = create(<SettingsScreen />);
  });
});
afterEach(async () => {
  await run(() => screen.unmount());
  jest.useRealTimers();
});

it.each(["0.5", "0.7", "0,7"])(
  "preserves partial decimal input for %s",
  async (value) => {
    const input = () => field("Minimum importance");
    await run(() => input().onChangeText(""));
    expect(state().settings.memoryMinImportance).toBe(0.4);
    for (const char of value)
      await run(() => input().onChangeText(input().value + char));
    expect(input().value).toBe(value);
    await run(() => input().onBlur());
    expect(input().value).toBe(value.replace(",", "."));
    expect(state().settings.memoryMinImportance).toBe(
      Number(value.replace(",", ".")),
    );
  },
);

it("restores a custom endpoint after a provider round trip", async () => {
  const provider = (id: string) => run(() => field("Provider").onSelect(id));
  await provider("custom");
  await run(() => field("Base URL").onChangeText("https://example.org"));
  await provider("openai");
  expect(state().settings.endpoint.baseUrl).not.toBe("https://example.org");
  await provider("custom");
  expect(field("Base URL").value).toBe("https://example.org");
});

it("drops a pending manual connection check when the model changes", async () => {
  await run(() => jest.advanceTimersByTime(600));
  expect(testConnection).toHaveBeenCalledTimes(1);
  let resolve!: () => void;
  jest.mocked(testConnection).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = () =>
          done({ success: true, models: ["obsolete"], message: "stale" });
      }),
  );
  await run(pressTest);
  await run(() => field("Model").onChangeText("other"));
  await run(resolve);
  expect(
    screen.root.findAll((node) => node.props.children === "Loading models..."),
  ).toHaveLength(0);
  expect(field("Model").value).toBe("other");
  expect(field("Model").options).toBeUndefined();
});
