import {
  sendChatMessage,
  flushQueuedChatMessages,
  testConnection,
  testMCPServer,
} from "../api";
import { Message, EndpointConfig, MCPServer } from "../store";
import * as mcpClient from "../mcp-client";
import * as providers from "../providers";
import { LLMResponseError } from "../agent/openai-driver";
import * as agentCore from "../agent/core";
import * as offlineQueue from "../offline-queue";

jest.mock("../mcp-client", () => ({
  getToolsFromServers: jest.fn(),
}));

jest.mock("../providers", () => ({
  fetchProviderModels: jest.fn(),
}));

jest.mock("../agent/core", () => ({
  runAgentChat: jest.fn(),
}));

jest.mock("../offline-queue", () => ({
  enqueueChatRequest: jest.fn(),
  flushQueuedChatRequests: jest.fn(),
}));

describe("api", () => {
  const mockEndpoint: EndpointConfig = {
    id: "test-endpoint",
    name: "Test Endpoint",
    providerId: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "test-key",
    model: "gpt-4",
  };

  const mockMessages: Message[] = [
    { id: "1", role: "user", content: "Hello", timestamp: Date.now() },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("sendChatMessage", () => {
    it("delegates to agent core", async () => {
      const onChunk = jest.fn();

      await sendChatMessage(mockMessages, mockEndpoint, onChunk);

      expect(agentCore.runAgentChat).toHaveBeenCalledWith(
        mockMessages,
        mockEndpoint,
        onChunk,
        [],
        false,
        {
          systemPrompt: undefined,
          chatPrompt: undefined,
          memorySettings: undefined,
          onToolExecutionAttempt: expect.any(Function),
        },
      );
    });

    it("passes MCP params when enabled", async () => {
      const onChunk = jest.fn();
      const mcpServers: MCPServer[] = [
        {
          id: "server1",
          name: "Test Server",
          url: "http://localhost:3000",
          enabled: true,
        },
      ];

      await sendChatMessage(
        mockMessages,
        mockEndpoint,
        onChunk,
        mcpServers,
        true,
      );

      expect(agentCore.runAgentChat).toHaveBeenCalledWith(
        mockMessages,
        mockEndpoint,
        onChunk,
        mcpServers,
        true,
        {
          systemPrompt: undefined,
          chatPrompt: undefined,
          memorySettings: undefined,
          onToolExecutionAttempt: expect.any(Function),
        },
      );
    });

    it("surfaces agent errors", async () => {
      (agentCore.runAgentChat as jest.Mock).mockRejectedValueOnce(
        new Error("Agent failed"),
      );

      await expect(
        sendChatMessage(mockMessages, mockEndpoint, jest.fn()),
      ).rejects.toThrow("Agent failed");
    });

    it("does not automatically replay a partially delivered answer", async () => {
      jest
        .mocked(agentCore.runAgentChat)
        .mockImplementationOnce(async (_messages, _endpoint, chunk) => {
          chunk("");
          chunk("Step one");
          chunk("");
          throw new Error("Network request failed");
        });
      await expect(
        sendChatMessage(mockMessages, mockEndpoint, jest.fn(), [], false, {
          queueOnFailure: true,
        }),
      ).rejects.toThrow("Network request failed");
      expect(offlineQueue.enqueueChatRequest).not.toHaveBeenCalled();
    });

    it("queues network timeouts before the first chunk", async () => {
      jest
        .mocked(agentCore.runAgentChat)
        .mockRejectedValueOnce(new Error("Network timeout"));
      (offlineQueue.enqueueChatRequest as jest.Mock).mockResolvedValueOnce({
        id: "timeout",
      });
      await sendChatMessage(mockMessages, mockEndpoint, jest.fn(), [], false, {
        queueOnFailure: true,
      });
      expect(offlineQueue.enqueueChatRequest).toHaveBeenCalledTimes(1);
    });

    it("queues offline custom discovery and resolves a chat model on replay", async () => {
      const auto: EndpointConfig = {
        ...mockEndpoint,
        providerId: "custom",
        model: "",
      };
      jest
        .mocked(providers.fetchProviderModels)
        .mockResolvedValueOnce({
          models: [],
          error: "Failed to load models: Network request failed",
        })
        .mockResolvedValueOnce({ models: ["gpt-image-1", "fixture"] });
      (offlineQueue.enqueueChatRequest as jest.Mock).mockResolvedValueOnce({
        id: "auto",
      });
      await sendChatMessage(mockMessages, auto, jest.fn(), [], false, {
        queueOnFailure: true,
      });
      expect(agentCore.runAgentChat).not.toHaveBeenCalled();
      const [payload] = jest.mocked(offlineQueue.enqueueChatRequest).mock
        .calls[0];
      expect(payload.endpoint.model).toBe("");
      jest
        .mocked(offlineQueue.flushQueuedChatRequests)
        .mockImplementationOnce(async ({ handler }) => {
          await handler(payload);
          return { processed: 1, failed: 0, remaining: 0 };
        });
      await flushQueuedChatMessages({ onChunk: jest.fn() });
      expect(jest.mocked(agentCore.runAgentChat).mock.calls[0][1].model).toBe(
        "fixture",
      );
    });

    it("reports the detected model and refuses image-only catalogs without retrying", async () => {
      const endpoint: EndpointConfig = {
        ...mockEndpoint,
        providerId: "custom",
        model: "",
      };
      jest
        .mocked(providers.fetchProviderModels)
        .mockResolvedValueOnce({ models: ["gpt-image-1"] })
        .mockResolvedValueOnce({ models: [] })
        .mockResolvedValueOnce({ models: ["chat"] });
      const onModelDetected = jest.fn();
      const send = () =>
        sendChatMessage(mockMessages, endpoint, jest.fn(), [], false, {
          queueOnFailure: true,
          onModelDetected,
        });
      await expect(send()).rejects.toThrow("No compatible chat models");
      await expect(send()).rejects.toThrow("No compatible chat models");
      expect(offlineQueue.enqueueChatRequest).not.toHaveBeenCalled();
      await send();
      expect(onModelDetected).toHaveBeenCalledWith("chat");
    });

    it("keeps the primary model when discovery runs on a fallback", async () => {
      jest
        .mocked(agentCore.runAgentChat)
        .mockRejectedValueOnce(new LLMResponseError("busy", 503));
      jest
        .mocked(providers.fetchProviderModels)
        .mockResolvedValueOnce({ models: ["backup"] });
      const onModelDetected = jest.fn();
      await sendChatMessage(mockMessages, mockEndpoint, jest.fn(), [], false, {
        fallbackEndpoint: { ...mockEndpoint, providerId: "custom", model: "" },
        onModelDetected,
      });
      expect(jest.mocked(agentCore.runAgentChat).mock.calls[1][1].model).toBe(
        "backup",
      );
      expect(onModelDetected).not.toHaveBeenCalled();
    });

    it("queues on network failure when enabled", async () => {
      (agentCore.runAgentChat as jest.Mock).mockRejectedValueOnce(
        new Error("Network request failed"),
      );
      (offlineQueue.enqueueChatRequest as jest.Mock).mockResolvedValueOnce({
        id: "queued-1",
      });

      const onQueued = jest.fn();
      await sendChatMessage(mockMessages, mockEndpoint, jest.fn(), [], false, {
        queueOnFailure: true,
        chatId: "chat-1",
        onQueued,
      });

      expect(offlineQueue.enqueueChatRequest).toHaveBeenCalledWith({
        chatId: "chat-1",
        messages: mockMessages,
        endpoint: mockEndpoint,
        mcpServers: [],
        mcpEnabled: false,
        memorySettings: undefined,
      });
      expect(onQueued).toHaveBeenCalledWith("queued-1");
    });

    it("queues chat prompt when provided", async () => {
      (agentCore.runAgentChat as jest.Mock).mockRejectedValueOnce(
        new Error("Network request failed"),
      );
      (offlineQueue.enqueueChatRequest as jest.Mock).mockResolvedValueOnce({
        id: "queued-2",
      });

      await sendChatMessage(mockMessages, mockEndpoint, jest.fn(), [], false, {
        queueOnFailure: true,
        chatId: "chat-2",
        chatPrompt: "Prompt text",
      });

      expect(offlineQueue.enqueueChatRequest).toHaveBeenCalledWith({
        chatId: "chat-2",
        messages: mockMessages,
        endpoint: mockEndpoint,
        mcpServers: [],
        mcpEnabled: false,
        chatPrompt: "Prompt text",
        memorySettings: undefined,
      });
    });

    it("passes chat prompt to agent core", async () => {
      const onChunk = jest.fn();

      await sendChatMessage(mockMessages, mockEndpoint, onChunk, [], false, {
        chatPrompt: "Prompt text",
      });

      expect(agentCore.runAgentChat).toHaveBeenCalledWith(
        mockMessages,
        mockEndpoint,
        onChunk,
        [],
        false,
        {
          systemPrompt: undefined,
          chatPrompt: "Prompt text",
          memorySettings: undefined,
          onToolExecutionAttempt: expect.any(Function),
        },
      );
    });

    it("passes memory settings to agent core", async () => {
      const onChunk = jest.fn();
      const memorySettings = {
        enabled: true,
        autoSave: true,
        autoSummary: true,
        limit: 6,
        minImportance: 0.4,
      };

      await sendChatMessage(mockMessages, mockEndpoint, onChunk, [], false, {
        memorySettings,
      });

      expect(agentCore.runAgentChat).toHaveBeenCalledWith(
        mockMessages,
        mockEndpoint,
        onChunk,
        [],
        false,
        {
          systemPrompt: undefined,
          chatPrompt: undefined,
          memorySettings,
          onToolExecutionAttempt: expect.any(Function),
        },
      );
    });

    it("rethrows network errors when queue disabled", async () => {
      (agentCore.runAgentChat as jest.Mock).mockRejectedValueOnce(
        new Error("Network request failed"),
      );

      await expect(
        sendChatMessage(mockMessages, mockEndpoint, jest.fn(), [], false, {
          queueOnFailure: false,
        }),
      ).rejects.toThrow("Network request failed");
    });
  });

  describe("testConnection", () => {
    it("returns success with models", async () => {
      (providers.fetchProviderModels as jest.Mock).mockResolvedValueOnce({
        models: ["gpt-4", "gpt-3.5-turbo"],
        message: "Connected!",
      });

      const result = await testConnection(mockEndpoint);

      expect(result.success).toBe(true);
      expect(result.models).toContain("gpt-4");
      expect(result.message).toBe("Connected!");
    });

    it("returns success with empty models", async () => {
      (providers.fetchProviderModels as jest.Mock).mockResolvedValueOnce({
        models: [],
        message: "Connected but no models",
      });

      const result = await testConnection(mockEndpoint);

      expect(result.success).toBe(true);
      expect(result.message).toBe("Connected but no models");
    });

    it("returns error from provider", async () => {
      (providers.fetchProviderModels as jest.Mock).mockResolvedValueOnce({
        error: "Invalid API key",
        models: [],
      });

      const result = await testConnection(mockEndpoint);

      expect(result.success).toBe(false);
      expect(result.message).toBe("Invalid API key");
    });

    it("handles exception", async () => {
      (providers.fetchProviderModels as jest.Mock).mockRejectedValueOnce(
        new Error("Network error"),
      );

      const result = await testConnection(mockEndpoint);

      expect(result.success).toBe(false);
      expect(result.message).toBe("Connection error: Network error");
    });

    it("uses default message when models found", async () => {
      (providers.fetchProviderModels as jest.Mock).mockResolvedValueOnce({
        models: ["model1", "model2", "model3"],
      });

      const result = await testConnection(mockEndpoint);

      expect(result.success).toBe(true);
      expect(result.message).toBe("Connected! Found 3 models.");
    });
  });

  describe("testMCPServer", () => {
    const mockServer: MCPServer = {
      id: "server1",
      name: "Test Server",
      url: "http://localhost:3000",
      enabled: false,
    };

    it("returns success with tools", async () => {
      (mcpClient.getToolsFromServers as jest.Mock).mockResolvedValueOnce({
        tools: [{ name: "tool1" }, { name: "tool2" }],
        errors: [],
      });

      const result = await testMCPServer(mockServer);

      expect(result.success).toBe(true);
      expect(result.message).toBe("Connected! Found 2 tools.");
      expect(result.tools).toContain("tool1");
      expect(result.tools).toContain("tool2");
    });

    it("forces server to enabled when testing", async () => {
      (mcpClient.getToolsFromServers as jest.Mock).mockResolvedValueOnce({
        tools: [],
        errors: [],
      });

      await testMCPServer(mockServer);

      expect(mcpClient.getToolsFromServers).toHaveBeenCalledWith([
        expect.objectContaining({ enabled: true }),
      ]);
    });

    it("returns error from server", async () => {
      (mcpClient.getToolsFromServers as jest.Mock).mockResolvedValueOnce({
        tools: [],
        errors: [{ serverName: "Test Server", error: "Connection refused" }],
      });

      const result = await testMCPServer(mockServer);

      expect(result.success).toBe(false);
      expect(result.message).toBe("Connection refused");
    });

    it("handles exception", async () => {
      (mcpClient.getToolsFromServers as jest.Mock).mockRejectedValueOnce(
        new Error("Network error"),
      );

      const result = await testMCPServer(mockServer);

      expect(result.success).toBe(false);
      expect(result.message).toBe("Connection error: Network error");
    });
  });

  describe("flushQueuedChatMessages", () => {
    it("forwards the attachment callback for replayed images", async () => {
      const onAttachment = jest.fn();
      jest
        .mocked(offlineQueue.flushQueuedChatRequests)
        .mockImplementationOnce(async ({ handler }) => {
          await handler({
            messages: mockMessages,
            endpoint: mockEndpoint,
            mcpEnabled: false,
            mcpServers: [],
          });
          return { processed: 1, failed: 0, remaining: 0 };
        });
      await flushQueuedChatMessages({ onAttachment, onChunk: jest.fn() });
      expect(agentCore.runAgentChat).toHaveBeenCalledWith(
        mockMessages,
        mockEndpoint,
        expect.any(Function),
        [],
        false,
        expect.objectContaining({ onAttachment: expect.any(Function) }),
      );
      const image = {
        id: "img",
        type: "image",
        uri: "file:///a.png",
        mimeType: "image/png",
      } as const;
      jest.mocked(agentCore.runAgentChat).mock.calls.at(-1)![5]!.onAttachment!(
        image,
      );
      expect(onAttachment).toHaveBeenCalledWith(image);
    });

    it("delegates to offline queue flush", async () => {
      (offlineQueue.flushQueuedChatRequests as jest.Mock).mockResolvedValueOnce(
        {
          processed: 1,
          failed: 0,
          remaining: 0,
        },
      );

      const result = await flushQueuedChatMessages({
        chatId: "chat-1",
        onChunk: jest.fn(),
      });

      expect(offlineQueue.flushQueuedChatRequests).toHaveBeenCalled();
      expect(result.processed).toBe(1);
    });
  });
});
