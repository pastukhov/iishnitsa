import {
  getProviders,
  getProviderConfig,
  formatAuthHeaderLabel,
  buildAuthHeaders,
  buildProviderHeaders,
  normalizeBaseUrl,
  resolveBaseUrl,
  fetchProviderModels,
  ProviderId,
  providerRequiresApiKey,
} from "../providers";

describe("providers", () => {
  describe("getProviders", () => {
    it("returns array of provider configs", () => {
      const providers = getProviders();
      expect(Array.isArray(providers)).toBe(true);
      expect(providers.length).toBeGreaterThan(0);
    });

    it("includes all expected providers", () => {
      const providers = getProviders();
      const ids = providers.map((p) => p.id);
      expect(ids).toContain("openai");
      expect(ids).toContain("anthropic");
      expect(ids).toContain("together");
      expect(ids).toContain("mistral");
      expect(ids).toContain("perplexity");
      expect(ids).toContain("yandex");
      expect(ids).toContain("replicate");
      expect(ids).toContain("deepseek");
      expect(ids).toContain("groq");
      expect(ids).toContain("dashscope");
      expect(ids).toContain("openrouter");
      expect(ids).toContain("custom");
    });

    it("returns a copy, not the original array", () => {
      const providers1 = getProviders();
      const providers2 = getProviders();
      expect(providers1).not.toBe(providers2);
    });
  });

  describe("getProviderConfig", () => {
    it("returns correct config for openai", () => {
      const config = getProviderConfig("openai");
      expect(config.id).toBe("openai");
      expect(config.name).toBe("OpenAI");
      expect(config.baseUrl).toBe("https://api.openai.com/v1");
      expect(config.authHeader).toBe("Authorization");
      expect(config.authFormat).toBe("Bearer <KEY>");
    });

    it("returns correct config for anthropic", () => {
      const config = getProviderConfig("anthropic");
      expect(config.id).toBe("anthropic");
      expect(config.authHeader).toBe("x-api-key");
      expect(config.authFormat).toBe("<KEY>");
    });

    it("returns correct config for yandex", () => {
      const config = getProviderConfig("yandex");
      expect(config.authFormat).toBe("Api-Key <KEY>");
    });

    it("returns correct config for replicate", () => {
      const config = getProviderConfig("replicate");
      expect(config.authFormat).toBe("Token <KEY>");
    });

    it("returns first provider for unknown id", () => {
      const config = getProviderConfig("unknown" as ProviderId);
      expect(config.id).toBe("openai");
    });

    it("returns custom provider with empty baseUrl", () => {
      const config = getProviderConfig("custom");
      expect(config.baseUrl).toBe("");
    });
  });

  describe("formatAuthHeaderLabel", () => {
    it("formats openai header correctly", () => {
      const label = formatAuthHeaderLabel("openai");
      expect(label).toBe("Authorization: Bearer <KEY>");
    });

    it("formats anthropic header correctly", () => {
      const label = formatAuthHeaderLabel("anthropic");
      expect(label).toBe("x-api-key: <KEY>");
    });

    it("formats yandex header correctly", () => {
      const label = formatAuthHeaderLabel("yandex");
      expect(label).toBe("Authorization: Api-Key <KEY>");
    });
  });

  describe("buildAuthHeaders", () => {
    it("builds correct headers for openai", () => {
      const headers = buildAuthHeaders("openai", "test-key");
      expect(headers).toEqual({
        Authorization: "Bearer test-key",
      });
    });

    it("builds correct headers for anthropic", () => {
      const headers = buildAuthHeaders("anthropic", "test-key");
      expect(headers).toEqual({
        "x-api-key": "test-key",
      });
    });

    it("builds correct headers for yandex", () => {
      const headers = buildAuthHeaders("yandex", "test-key");
      expect(headers).toEqual({
        Authorization: "Api-Key test-key",
      });
    });

    it("builds correct headers for replicate", () => {
      const headers = buildAuthHeaders("replicate", "test-key");
      expect(headers).toEqual({
        Authorization: "Token test-key",
      });
    });

    it("returns empty object for empty api key", () => {
      const headers = buildAuthHeaders("openai", "");
      expect(headers).toEqual({});
    });
  });

  describe("buildProviderHeaders", () => {
    it("includes x-folder-id for yandex with folderId", () => {
      const headers = buildProviderHeaders("yandex", "test-key", "b1abc123");
      expect(headers).toEqual({
        Authorization: "Api-Key test-key",
        "x-folder-id": "b1abc123",
      });
    });

    it("does not include x-folder-id for yandex without folderId", () => {
      const headers = buildProviderHeaders("yandex", "test-key");
      expect(headers).toEqual({
        Authorization: "Api-Key test-key",
      });
    });

    it("does not include x-folder-id for non-yandex providers", () => {
      const headers = buildProviderHeaders("openai", "test-key", "ignored");
      expect(headers).toEqual({
        Authorization: "Bearer test-key",
      });
    });

    it("returns empty object for empty api key", () => {
      const headers = buildProviderHeaders("yandex", "", "b1abc123");
      expect(headers).toEqual({});
    });
  });

  describe("providerRequiresApiKey", () => {
    it("requires API key for hosted providers", () => {
      expect(providerRequiresApiKey("openai")).toBe(true);
    });

    it("does not require API key for custom provider", () => {
      expect(providerRequiresApiKey("custom")).toBe(false);
    });
  });

  describe("normalizeBaseUrl", () => {
    it("returns empty string for empty input", () => {
      expect(normalizeBaseUrl("")).toBe("");
      expect(normalizeBaseUrl("   ")).toBe("");
    });

    it("adds https protocol if missing", () => {
      expect(normalizeBaseUrl("api.example.com")).toBe(
        "https://api.example.com",
      );
    });

    it("preserves http protocol", () => {
      expect(normalizeBaseUrl("http://localhost:3000")).toBe(
        "http://localhost:3000",
      );
    });

    it("preserves https protocol", () => {
      expect(normalizeBaseUrl("https://api.example.com")).toBe(
        "https://api.example.com",
      );
    });

    it("removes trailing slashes", () => {
      expect(normalizeBaseUrl("https://api.example.com/")).toBe(
        "https://api.example.com",
      );
      expect(normalizeBaseUrl("https://api.example.com///")).toBe(
        "https://api.example.com",
      );
    });

    it("appends /v1 when option is set and not present", () => {
      expect(
        normalizeBaseUrl("https://api.example.com", { appendV1: true }),
      ).toBe("https://api.example.com/v1");
    });

    it("does not append /v1 if already present", () => {
      expect(
        normalizeBaseUrl("https://api.example.com/v1", { appendV1: true }),
      ).toBe("https://api.example.com/v1");
    });

    it("does not append /v1 when option is false", () => {
      expect(
        normalizeBaseUrl("https://api.example.com", { appendV1: false }),
      ).toBe("https://api.example.com");
    });

    it("trims whitespace", () => {
      expect(normalizeBaseUrl("  https://api.example.com  ")).toBe(
        "https://api.example.com",
      );
    });
  });

  describe("resolveBaseUrl", () => {
    it("returns provider baseUrl for non-custom providers", () => {
      expect(resolveBaseUrl("openai", "ignored")).toBe(
        "https://api.openai.com/v1",
      );
      expect(resolveBaseUrl("anthropic", "ignored")).toBe(
        "https://api.anthropic.com/v1",
      );
    });

    it("returns custom baseUrl for custom provider", () => {
      expect(resolveBaseUrl("custom", "https://my-server.com")).toBe(
        "https://my-server.com/v1",
      );
    });

    it("adds /v1 to custom provider url if missing", () => {
      expect(resolveBaseUrl("custom", "https://my-server.com")).toBe(
        "https://my-server.com/v1",
      );
    });

    it("does not duplicate /v1 for custom provider", () => {
      expect(resolveBaseUrl("custom", "https://my-server.com/v1")).toBe(
        "https://my-server.com/v1",
      );
    });
  });

  describe("fetchProviderModels", () => {
    beforeEach(() => {
      (global.fetch as jest.Mock).mockReset();
    });

    it("returns error for missing base URL", async () => {
      const result = await fetchProviderModels({
        providerId: "custom",
        baseUrl: "",
        apiKey: "test",
      });
      expect(result.error).toBe("Base URL is missing.");
      expect(result.models).toEqual([]);
    });

    it("returns fallback models for perplexity without API call", async () => {
      const result = await fetchProviderModels({
        providerId: "perplexity",
        baseUrl: "https://api.perplexity.ai",
        apiKey: "test",
      });
      expect(result.models).toContain("sonar");
      expect(result.models).toContain("sonar-pro");
      expect(result.message).toContain("Perplexity");
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("loads the Claude catalog without making a completion", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [{ id: "claude-sonnet-4-6" }] }),
      });

      const result = await fetchProviderModels({
        providerId: "anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "test",
      });

      expect(global.fetch).toHaveBeenCalledWith(
        "https://api.anthropic.com/v1/models?limit=1000",
        expect.objectContaining({
          method: "GET",
          headers: expect.objectContaining({
            "anthropic-version": "2023-06-01",
            "x-api-key": "test",
          }),
        }),
      );
      expect(result.models).toEqual(["claude-sonnet-4-6"]);
    });

    it("returns error for failed Claude catalog requests", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        text: () => Promise.resolve("Invalid API key"),
      });

      const result = await fetchProviderModels({
        providerId: "anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "bad-key",
      });

      expect(result.error).toBe("Invalid API key");
      expect(result.models).toEqual([]);
    });

    it("fetches models from /models endpoint for openai-like providers", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: [{ id: "gpt-4" }, { id: "gpt-3.5-turbo" }],
          }),
      });

      const result = await fetchProviderModels({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test",
      });

      expect(global.fetch).toHaveBeenCalledWith(
        "https://api.openai.com/v1/models",
        expect.objectContaining({
          method: "GET",
        }),
      );
      expect(result.models).toContain("gpt-4");
      expect(result.models).toContain("gpt-3.5-turbo");
    });

    it("shortens the official OpenAI catalog and keeps the selected snapshot", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            "gpt-4o",
            "gpt-4o-2024-08-06",
            "gpt-6.2-sol",
            "gpt-6.2-sol-2026-11-10",
            "gpt-5.6-sol-2026-08-15",
            "gpt-image-1",
            "gpt-image-2",
            "dall-e-3",
            "text-embedding-3-small",
            "omni-moderation-latest",
            "gpt-4o-mini-transcribe",
            "gpt-realtime",
            "gpt-5-codex",
          ].map((id) => ({ id })),
        }),
      });

      const result = await fetchProviderModels({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test",
        currentModel: "gpt-4o-2024-08-06",
      });

      expect(result.models).toEqual([
        "gpt-6.2-sol",
        "gpt-5.6-sol-2026-08-15",
        "gpt-4o-2024-08-06",
        "gpt-4o",
        "gpt-image-2",
      ]);
    });

    it.each([
      {
        providerId: "openrouter" as const,
        rows: [
          {
            id: "vendor/vision-model",
            endpoints: ["/api/v1/chat/completions"],
            architecture: {
              input_modalities: ["image", "text"],
              output_modalities: ["text"],
            },
          },
          {
            id: "vendor/image-model",
            endpoints: ["/api/v1/chat/completions"],
            architecture: { output_modalities: ["image"] },
          },
          { id: "vendor/unusable", endpoints: ["/api/v1/responses"] },
          { id: "vendor/stale", active: false },
        ],
        expected: ["vendor/vision-model"],
      },
      {
        providerId: "mistral" as const,
        rows: [
          {
            id: "mistral-small-latest",
            capabilities: { completion_chat: true, function_calling: true },
          },
          {
            id: "tool-less",
            capabilities: { completion_chat: true, function_calling: false },
          },
          { id: "opaque-123", capabilities: { completion_chat: false } },
        ],
        expected: ["mistral-small-latest"],
      },
      {
        providerId: "together" as const,
        rows: [
          { id: "qwen/Qwen-Instruct", type: "chat" },
          { id: "unlabelled-vector-model", type: "embedding" },
          { id: "black-forest-labs/FLUX.2-dev", type: "image" },
          { id: "opaque-ranker", type: "rerank" },
        ],
        expected: ["qwen/Qwen-Instruct", "black-forest-labs/FLUX.2-dev"],
      },
      {
        providerId: "groq" as const,
        rows: [{ id: "llama-compatible" }, { id: "whisper-large-v3" }],
        expected: ["llama-compatible"],
      },
      {
        providerId: "custom" as const,
        rows: [
          "qwen-local-Instruct",
          "opaque-id",
          "opaque-unsupported",
          { id: "opaque-unsupported", endpoints: ["/v1/embeddings"] },
          "my-bge-embedding",
          "whisper-local",
        ],
        expected: ["qwen-local-Instruct", "opaque-id"],
      },
    ])(
      "filters $providerId by supported routes and capabilities",
      async ({ providerId, rows, expected }) => {
        (global.fetch as jest.Mock).mockResolvedValueOnce({
          ok: true,
          json: async () => ({ data: rows }),
        });

        const result = await fetchProviderModels({
          providerId,
          baseUrl:
            getProviderConfig(providerId).baseUrl || "http://localhost:8080/v1",
          apiKey: "test",
          currentModel: "opaque-unsupported",
        });

        expect(result.models).toEqual(expected);
        expect(global.fetch).toHaveBeenCalledTimes(1);
      },
    );

    it("reports a reachable catalog without compatible models", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: ["text-embedding-3-small"] }),
      });
      const result = await fetchProviderModels({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test",
        currentModel: "text-embedding-3-small",
      });
      expect(result).toEqual({
        models: [],
        message: "Connected. No compatible models found.",
      });
    });

    it("does not advertise models from a predictions-only provider", async () => {
      const result = await fetchProviderModels({
        providerId: "replicate",
        baseUrl: "https://api.replicate.com/v1",
        apiKey: "test",
      });
      expect(result.models).toEqual([]);
      expect(result.error).toContain("Predictions API");
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("fetches models for custom provider without API key", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: [{ id: "local-model" }],
          }),
      });

      const result = await fetchProviderModels({
        providerId: "custom",
        baseUrl: "http://192.168.11.128:8000/v1",
        apiKey: "",
      });

      expect(global.fetch).toHaveBeenCalledWith(
        "http://192.168.11.128:8000/v1/models",
        expect.objectContaining({
          method: "GET",
          headers: { "Content-Type": "application/json" },
        }),
      );
      expect(result.models).toEqual(["local-model"]);
    });

    it("extracts models from various response formats", async () => {
      // Test with 'models' array
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            models: [{ id: "model1" }, { id: "model2" }],
          }),
      });

      let result = await fetchProviderModels({
        providerId: "together",
        baseUrl: "https://api.together.ai/v1",
        apiKey: "test",
      });
      expect(result.models).toContain("model1");

      // Test with 'results' array
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            results: [{ name: "model3" }],
          }),
      });

      result = await fetchProviderModels({
        providerId: "together",
        baseUrl: "https://api.together.ai/v1",
        apiKey: "test",
      });
      expect(result.models).toContain("model3");

      // Test with owner/name format (replicate style)
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            results: [{ owner: "meta", name: "llama-2" }],
          }),
      });

      result = await fetchProviderModels({
        providerId: "together",
        baseUrl: "https://api.together.ai/v1",
        apiKey: "test",
      });
      expect(result.models).toContain("meta/llama-2");
    });

    it("returns error when no models found", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ data: [] }),
      });

      const result = await fetchProviderModels({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test",
      });

      expect(result.error).toBe("No models found. Enter a model manually.");
    });

    it("handles network errors", async () => {
      (global.fetch as jest.Mock).mockRejectedValueOnce(
        new Error("Network error"),
      );

      const result = await fetchProviderModels({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test",
      });

      expect(result.error).toBe("Failed to load models: Network error");
    });

    it("handles API error responses", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
        text: () => Promise.resolve("Server error"),
      });

      const result = await fetchProviderModels({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test",
      });

      expect(result.error).toBe("Server error");
    });

    it("deduplicates model ids", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: [{ id: "gpt-4" }, { id: "gpt-4" }, { id: "gpt-3.5-turbo" }],
          }),
      });

      const result = await fetchProviderModels({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test",
      });

      const gpt4Count = result.models.filter((m) => m === "gpt-4").length;
      expect(gpt4Count).toBe(1);
    });

    it("extracts model from 'model' field", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: [{ model: "custom-model" }],
          }),
      });

      const result = await fetchProviderModels({
        providerId: "together",
        baseUrl: "https://api.together.ai/v1",
        apiKey: "test",
      });

      expect(result.models).toContain("custom-model");
    });

    it("handles string array in response", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(["model1", "model2"]),
      });

      const result = await fetchProviderModels({
        providerId: "together",
        baseUrl: "https://api.together.ai/v1",
        apiKey: "test",
      });

      expect(result.models).toContain("model1");
      expect(result.models).toContain("model2");
    });

    it("filters out invalid model entries", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: [
              { id: "valid-model" },
              { invalid: "no id field" },
              null,
              undefined,
              { foo: "bar" },
            ],
          }),
      });

      const result = await fetchProviderModels({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test",
      });

      expect(result.models).toContain("valid-model");
      expect(result.models).toHaveLength(1);
    });

    it("pings yandex API and returns fallback models on success", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({}),
      });

      const result = await fetchProviderModels({
        providerId: "yandex",
        baseUrl: "https://llm.api.cloud.yandex.net/v1",
        apiKey: "test",
        folderId: "b1abc123",
      });

      expect(global.fetch).toHaveBeenCalledWith(
        "https://llm.api.cloud.yandex.net/v1/chat/completions",
        expect.objectContaining({
          method: "POST",
        }),
      );
      expect(result.models).toContain("gpt://b1abc123/yandexgpt-lite/latest");
      expect(result.models).toContain("gpt://b1abc123/yandexgpt/latest");
      expect(result.message).toContain("Yandex");
    });

    it("returns error for failed yandex API ping", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        text: () => Promise.resolve("Invalid API key"),
      });

      const result = await fetchProviderModels({
        providerId: "yandex",
        baseUrl: "https://llm.api.cloud.yandex.net/v1",
        apiKey: "bad-key",
        folderId: "b1abc123",
      });

      expect(result.error).toBe("Invalid API key");
      expect(result.models).toEqual([]);
    });

    it("derives yandex folderId from current model when missing", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({}),
      });

      const result = await fetchProviderModels({
        providerId: "yandex",
        baseUrl: "https://llm.api.cloud.yandex.net/v1",
        apiKey: "test",
        currentModel: "gpt://b1abc123/yandexgpt-lite/latest",
      });

      expect(global.fetch).toHaveBeenCalledWith(
        "https://llm.api.cloud.yandex.net/v1/chat/completions",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            "x-folder-id": "b1abc123",
          }),
        }),
      );
      expect(result.models).toContain("gpt://b1abc123/yandexgpt-lite/latest");
      expect(result.models).toContain("gpt://b1abc123/yandexgpt/latest");
    });

    it("returns error for yandex without folderId", async () => {
      const result = await fetchProviderModels({
        providerId: "yandex",
        baseUrl: "https://llm.api.cloud.yandex.net/v1",
        apiKey: "test",
      });
      expect(result.error).toBe("Folder ID is required for Yandex Cloud.");
      expect(result.models).toEqual([]);
    });

    it("handles JSON parse error in response", async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.reject(new Error("Invalid JSON")),
      });

      const result = await fetchProviderModels({
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test",
      });

      expect(result.error).toContain("Failed to load models");
    });
  });
});
