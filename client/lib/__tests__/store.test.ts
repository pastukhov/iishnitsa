import AsyncStorage from "@react-native-async-storage/async-storage";
import { useChatStore, getEffectiveSystemPrompt } from "../store";
import { getTranslations } from "../translations";

// Simple act replacement for state updates
const act = <T>(fn: () => T): T => {
  return fn();
};

// Helper to reset store state
const resetStore = () => {
  useChatStore.setState({
    chats: [],
    currentChatId: null,
    settings: {
      endpoint: {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "",
        model: "gpt-4o-mini",
        systemPrompt: "Test prompt",
        providerId: "openai",
      },
      mcpServers: [],
      mcpEnabled: false,
      skills: [],
      theme: "system",
      memoryAccountId: "",
      memoryEnabled: true,
      memoryAutoSave: true,
      memoryAutoSummary: false,
      memoryLimit: 8,
      memoryMinImportance: 0.5,
      memorySummaryTtlDays: 30,
      favoritePromptIds: [],
      recentPromptIds: [],
    },
    isLoading: false,
    isStreaming: false,
  });
};

describe("useChatStore", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetStore();
  });

  describe("initial state", () => {
    it("has correct default values", () => {
      const state = useChatStore.getState();
      expect(state.chats).toEqual([]);
      expect(state.currentChatId).toBeNull();
      expect(state.isLoading).toBe(false);
      expect(state.isStreaming).toBe(false);
      expect(state.settings.theme).toBe("system");
      expect(state.settings.mcpEnabled).toBe(false);
    });
  });

  describe("createNewChat", () => {
    it("creates a new chat and sets it as current", () => {
      const { createNewChat } = useChatStore.getState();

      act(() => {
        createNewChat();
      });

      const state = useChatStore.getState();
      expect(state.chats).toHaveLength(1);
      expect(state.currentChatId).toBe(state.chats[0].id);
      expect(state.chats[0].title).toBe(getTranslations().newChat);
      expect(state.chats[0].messages).toEqual([]);
    });

    it("adds new chat to the beginning of chats array", () => {
      const { createNewChat } = useChatStore.getState();

      act(() => {
        createNewChat();
        createNewChat();
      });

      const state = useChatStore.getState();
      expect(state.chats).toHaveLength(2);
      expect(state.currentChatId).toBe(state.chats[0].id);
    });

    it("persists to AsyncStorage", () => {
      const { createNewChat } = useChatStore.getState();

      act(() => {
        createNewChat();
      });

      expect(AsyncStorage.setItem).toHaveBeenCalledWith(
        "@ai_agent_chats",
        expect.any(String),
      );
      expect(AsyncStorage.setItem).toHaveBeenCalledWith(
        "@ai_agent_current_chat",
        expect.any(String),
      );
    });
  });

  describe("selectChat", () => {
    it("changes current chat id", () => {
      const { createNewChat, selectChat } = useChatStore.getState();

      act(() => {
        createNewChat();
        createNewChat();
      });

      const chats = useChatStore.getState().chats;
      const secondChatId = chats[1].id;

      act(() => {
        selectChat(secondChatId);
      });

      expect(useChatStore.getState().currentChatId).toBe(secondChatId);
    });

    it("persists selection to AsyncStorage", () => {
      const { createNewChat, selectChat } = useChatStore.getState();

      act(() => {
        createNewChat();
      });

      const chatId = useChatStore.getState().chats[0].id;
      jest.clearAllMocks();

      act(() => {
        selectChat(chatId);
      });

      expect(AsyncStorage.setItem).toHaveBeenCalledWith(
        "@ai_agent_current_chat",
        chatId,
      );
    });
  });

  it("captures persisted user IDs and original scope before async request preparation", async () => {
    const store = useChatStore.getState();
    store.updateSettings({ memoryAccountId: "original-account" });
    store.createNewChat();
    store.addMessage({ role: "user", content: "remember first" });
    const snapshot = useChatStore.getState();
    const chat = snapshot.getCurrentChat()!;
    const allMessages = [...chat.messages];
    store.addMessage({ role: "assistant", content: "" });
    store.addMessage({ role: "user", content: "remember second" });
    const second = useChatStore.getState().getCurrentChat()!.messages.at(-1)!;
    await Promise.resolve();
    store.updateSettings({ memoryAccountId: "different-account" });
    store.createNewChat();
    expect(allMessages).toHaveLength(1);
    expect(allMessages[0]).toMatchObject({
      role: "user",
      content: "remember first",
    });
    expect(allMessages[0].id).not.toBe("temp");
    expect(allMessages[0].id).not.toBe(second.id);
    expect(snapshot.settings.memoryAccountId).toBe("original-account");
    expect(chat.id).not.toBe(useChatStore.getState().currentChatId);
    expect(
      useChatStore.getState().chats.find((item) => item.id === chat.id)
        ?.messages[0].id,
    ).toBe(allMessages[0].id);
  });

  describe("deleteChat", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });
    it("removes chat from array", () => {
      const { createNewChat, deleteChat } = useChatStore.getState();

      act(() => {
        createNewChat();
        createNewChat();
      });

      const chats = useChatStore.getState().chats;
      const chatToDelete = chats[1].id;

      act(() => {
        deleteChat(chatToDelete);
      });

      expect(useChatStore.getState().chats).toHaveLength(1);
      expect(
        useChatStore.getState().chats.find((c) => c.id === chatToDelete),
      ).toBeUndefined();
    });

    it("selects next chat when deleting current", () => {
      const { createNewChat, deleteChat } = useChatStore.getState();

      act(() => {
        createNewChat();
        createNewChat();
      });

      const chats = useChatStore.getState().chats;
      const currentChat = chats[0].id;
      const otherChat = chats[1].id;

      act(() => {
        deleteChat(currentChat);
      });

      expect(useChatStore.getState().currentChatId).toBe(otherChat);
    });

    it("creates new chat when deleting last chat", () => {
      const { createNewChat, deleteChat } = useChatStore.getState();

      act(() => {
        createNewChat();
      });

      const chatId = useChatStore.getState().chats[0].id;

      act(() => {
        deleteChat(chatId);
      });

      expect(useChatStore.getState().chats).toHaveLength(1);
      expect(useChatStore.getState().currentChatId).not.toBe(chatId);
    });
  });

  describe("addMessage", () => {
    it("adds message to current chat", () => {
      const { createNewChat, addMessage } = useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "Hello" });
      });

      const chat = useChatStore.getState().chats[0];
      expect(chat.messages).toHaveLength(1);
      expect(chat.messages[0].role).toBe("user");
      expect(chat.messages[0].content).toBe("Hello");
      expect(chat.messages[0].id).toBeDefined();
      expect(chat.messages[0].timestamp).toBeDefined();
    });

    it("updates chat title from first user message", () => {
      const { createNewChat, addMessage } = useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({
          role: "user",
          content: "This is my first message to the assistant",
        });
      });

      const chat = useChatStore.getState().chats[0];
      expect(chat.title).toBe("This is my first message to the assistant");
    });

    it("truncates long messages in title", () => {
      const { createNewChat, addMessage } = useChatStore.getState();
      const longMessage = "A".repeat(100);

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: longMessage });
      });

      const chat = useChatStore.getState().chats[0];
      expect(chat.title.length).toBeLessThanOrEqual(53); // 50 chars + "..."
      expect(chat.title.endsWith("...")).toBe(true);
    });

    it("does not update title from assistant message", () => {
      const { createNewChat, addMessage } = useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({ role: "assistant", content: "Hello there" });
      });

      const chat = useChatStore.getState().chats[0];
      expect(chat.title).toBe(getTranslations().newChat);
    });

    it("does not update title after first message", () => {
      const { createNewChat, addMessage } = useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "First message" });
        addMessage({ role: "user", content: "Second message" });
      });

      const chat = useChatStore.getState().chats[0];
      expect(chat.title).toBe("First message");
    });

    it("does not affect other chats when adding message", () => {
      const { createNewChat, addMessage } = useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "First chat" });
      });

      const firstChatId = useChatStore.getState().chats[0].id;
      const firstChatMsgCount =
        useChatStore.getState().chats[0].messages.length;

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "Second chat message" });
      });

      // First chat should be unchanged
      const firstChat = useChatStore
        .getState()
        .chats.find((c) => c.id === firstChatId);
      expect(firstChat?.messages).toHaveLength(firstChatMsgCount);
    });
  });

  describe("updateLastAssistantMessage", () => {
    it("updates last assistant message content", () => {
      const { createNewChat, addMessage, updateLastAssistantMessage } =
        useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "Hello" });
        addMessage({ role: "assistant", content: "Hi" });
        updateLastAssistantMessage("Hello! How can I help?");
      });

      const chat = useChatStore.getState().chats[0];
      expect(chat.messages[1].content).toBe("Hello! How can I help?");
    });

    it("does not update if last message is not assistant", () => {
      const { createNewChat, addMessage, updateLastAssistantMessage } =
        useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "Hello" });
        updateLastAssistantMessage("Should not appear");
      });

      const chat = useChatStore.getState().chats[0];
      expect(chat.messages).toHaveLength(1);
      expect(chat.messages[0].content).toBe("Hello");
    });

    it("does not affect other chats", () => {
      const { createNewChat, addMessage, updateLastAssistantMessage } =
        useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "User 1" });
        addMessage({ role: "assistant", content: "Assistant 1" });
      });

      const firstChatId = useChatStore.getState().chats[0].id;

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "User 2" });
        addMessage({ role: "assistant", content: "Assistant 2" });
        updateLastAssistantMessage("Updated Assistant 2");
      });

      // First chat should be unchanged
      const firstChat = useChatStore
        .getState()
        .chats.find((c) => c.id === firstChatId);
      expect(firstChat?.messages[1].content).toBe("Assistant 1");
    });
  });

  describe("getCurrentChat", () => {
    it("returns current chat", () => {
      const { createNewChat } = useChatStore.getState();

      act(() => {
        createNewChat();
      });

      const chat = useChatStore.getState().getCurrentChat();
      expect(chat).not.toBeNull();
      expect(chat?.id).toBe(useChatStore.getState().currentChatId);
    });

    it("returns null when no current chat", () => {
      const chat = useChatStore.getState().getCurrentChat();
      expect(chat).toBeNull();
    });
  });

  describe("clearCurrentChat", () => {
    it("clears messages from current chat", () => {
      const { createNewChat, addMessage, clearCurrentChat } =
        useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "Hello" });
        addMessage({ role: "assistant", content: "Hi" });
        clearCurrentChat();
      });

      const chat = useChatStore.getState().chats[0];
      expect(chat.messages).toEqual([]);
      expect(chat.title).toBe(getTranslations().newChat);
    });

    it("does not affect other chats", () => {
      const { createNewChat, addMessage, clearCurrentChat } =
        useChatStore.getState();

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "First chat message" });
      });

      const firstChatId = useChatStore.getState().chats[0].id;

      act(() => {
        createNewChat();
        addMessage({ role: "user", content: "Second chat message" });
        clearCurrentChat();
      });

      // First chat should be unchanged
      const firstChat = useChatStore
        .getState()
        .chats.find((c) => c.id === firstChatId);
      expect(firstChat?.messages).toHaveLength(1);
      expect(firstChat?.title).toBe("First chat message");
    });
  });

  describe("updateSettings", () => {
    it("updates settings partially", () => {
      const { updateSettings } = useChatStore.getState();

      act(() => {
        updateSettings({ theme: "dark" });
      });

      expect(useChatStore.getState().settings.theme).toBe("dark");
      expect(useChatStore.getState().settings.mcpEnabled).toBe(false); // unchanged
    });

    it("persists to AsyncStorage", () => {
      const { updateSettings } = useChatStore.getState();

      act(() => {
        updateSettings({ mcpEnabled: true });
      });

      expect(AsyncStorage.setItem).toHaveBeenCalledWith(
        "@ai_agent_settings",
        expect.stringContaining("mcpEnabled"),
      );
    });
  });

  describe("updateEndpoint", () => {
    it("updates endpoint config partially", () => {
      const { updateEndpoint } = useChatStore.getState();

      act(() => {
        updateEndpoint({ model: "gpt-4" });
      });

      expect(useChatStore.getState().settings.endpoint.model).toBe("gpt-4");
      expect(useChatStore.getState().settings.endpoint.providerId).toBe(
        "openai",
      ); // unchanged
    });

    it("updates provider and baseUrl together", () => {
      const { updateEndpoint } = useChatStore.getState();

      act(() => {
        updateEndpoint({
          providerId: "anthropic",
          baseUrl: "https://api.anthropic.com/v1",
          model: "claude-3-opus",
        });
      });

      const endpoint = useChatStore.getState().settings.endpoint;
      expect(endpoint.providerId).toBe("anthropic");
      expect(endpoint.baseUrl).toBe("https://api.anthropic.com/v1");
      expect(endpoint.model).toBe("claude-3-opus");
    });
  });

  describe("setIsStreaming", () => {
    it("sets streaming state", () => {
      const { setIsStreaming } = useChatStore.getState();

      act(() => {
        setIsStreaming(true);
      });

      expect(useChatStore.getState().isStreaming).toBe(true);

      act(() => {
        setIsStreaming(false);
      });

      expect(useChatStore.getState().isStreaming).toBe(false);
    });
  });

  describe("MCP Server management", () => {
    describe("addMCPServer", () => {
      it("adds new MCP server", () => {
        const { addMCPServer } = useChatStore.getState();

        act(() => {
          addMCPServer({
            name: "Test Server",
            url: "http://localhost:3000",
            enabled: true,
          });
        });

        const servers = useChatStore.getState().settings.mcpServers;
        expect(servers).toHaveLength(1);
        expect(servers[0].name).toBe("Test Server");
        expect(servers[0].url).toBe("http://localhost:3000");
        expect(servers[0].enabled).toBe(true);
        expect(servers[0].id).toBeDefined();
      });
    });

    describe("updateMCPServer", () => {
      it("updates existing server", () => {
        const { addMCPServer, updateMCPServer } = useChatStore.getState();

        act(() => {
          addMCPServer({ name: "Test", url: "http://test.com", enabled: true });
        });

        const serverId = useChatStore.getState().settings.mcpServers[0].id;

        act(() => {
          updateMCPServer(serverId, { name: "Updated" });
        });

        expect(useChatStore.getState().settings.mcpServers[0].name).toBe(
          "Updated",
        );
      });
    });

    describe("removeMCPServer", () => {
      it("removes server by id", () => {
        const { addMCPServer, removeMCPServer } = useChatStore.getState();

        act(() => {
          addMCPServer({ name: "Test", url: "http://test.com", enabled: true });
        });

        const serverId = useChatStore.getState().settings.mcpServers[0].id;

        act(() => {
          removeMCPServer(serverId);
        });

        expect(useChatStore.getState().settings.mcpServers).toHaveLength(0);
      });
    });

    describe("toggleMCPServer", () => {
      it("toggles server enabled state", () => {
        const { addMCPServer, toggleMCPServer } = useChatStore.getState();

        act(() => {
          addMCPServer({ name: "Test", url: "http://test.com", enabled: true });
        });

        const serverId = useChatStore.getState().settings.mcpServers[0].id;

        act(() => {
          toggleMCPServer(serverId);
        });

        expect(useChatStore.getState().settings.mcpServers[0].enabled).toBe(
          false,
        );

        act(() => {
          toggleMCPServer(serverId);
        });

        expect(useChatStore.getState().settings.mcpServers[0].enabled).toBe(
          true,
        );
      });
    });
  });

  describe("Skill management", () => {
    describe("addSkill", () => {
      it("adds new skill", () => {
        const { addSkill } = useChatStore.getState();

        act(() => {
          addSkill({
            name: "Test Skill",
            description: "Does a thing",
            content: "Always do the thing.",
            enabled: true,
          });
        });

        const skills = useChatStore.getState().settings.skills;
        expect(skills).toHaveLength(1);
        expect(skills[0].name).toBe("Test Skill");
        expect(skills[0].description).toBe("Does a thing");
        expect(skills[0].content).toBe("Always do the thing.");
        expect(skills[0].enabled).toBe(true);
        expect(skills[0].id).toBeDefined();
      });
    });

    describe("updateSkill", () => {
      it("updates existing skill", () => {
        const { addSkill, updateSkill } = useChatStore.getState();

        act(() => {
          addSkill({
            name: "Test",
            description: "",
            content: "Content",
            enabled: true,
          });
        });

        const skillId = useChatStore.getState().settings.skills[0].id;

        act(() => {
          updateSkill(skillId, { name: "Updated", content: "New content" });
        });

        const skill = useChatStore.getState().settings.skills[0];
        expect(skill.name).toBe("Updated");
        expect(skill.content).toBe("New content");
      });
    });

    describe("removeSkill", () => {
      it("removes skill by id", () => {
        const { addSkill, removeSkill } = useChatStore.getState();

        act(() => {
          addSkill({
            name: "Test",
            description: "",
            content: "Content",
            enabled: true,
          });
        });

        const skillId = useChatStore.getState().settings.skills[0].id;

        act(() => {
          removeSkill(skillId);
        });

        expect(useChatStore.getState().settings.skills).toHaveLength(0);
      });
    });

    describe("toggleSkill", () => {
      it("toggles skill enabled state", () => {
        const { addSkill, toggleSkill } = useChatStore.getState();

        act(() => {
          addSkill({
            name: "Test",
            description: "",
            content: "Content",
            enabled: true,
          });
        });

        const skillId = useChatStore.getState().settings.skills[0].id;

        act(() => {
          toggleSkill(skillId);
        });

        expect(useChatStore.getState().settings.skills[0].enabled).toBe(false);

        act(() => {
          toggleSkill(skillId);
        });

        expect(useChatStore.getState().settings.skills[0].enabled).toBe(true);
      });
    });

    describe("restoreSkill", () => {
      it("restores a removed skill", () => {
        const { addSkill, removeSkill, restoreSkill } = useChatStore.getState();

        act(() => {
          addSkill({
            name: "Test",
            description: "",
            content: "Content",
            enabled: true,
          });
        });

        const skill = useChatStore.getState().settings.skills[0];

        act(() => {
          removeSkill(skill.id);
        });
        expect(useChatStore.getState().settings.skills).toHaveLength(0);

        act(() => {
          restoreSkill(skill);
        });

        expect(useChatStore.getState().settings.skills).toHaveLength(1);
        expect(useChatStore.getState().settings.skills[0].id).toBe(skill.id);
      });
    });
  });

  describe("getEffectiveSystemPrompt", () => {
    it("returns the base system prompt unchanged when there are no skills", () => {
      const settings = {
        ...useChatStore.getState().settings,
        systemPrompt: "  Base prompt  ",
        skills: [],
      };
      expect(getEffectiveSystemPrompt(settings)).toBe("Base prompt");
    });

    it("excludes disabled skills", () => {
      const settings = {
        ...useChatStore.getState().settings,
        systemPrompt: "Base prompt",
        skills: [
          {
            id: "1",
            name: "Disabled",
            description: "",
            content: "Should not appear",
            enabled: false,
          },
        ],
      };

      const result = getEffectiveSystemPrompt(settings);
      expect(result).toBe("Base prompt");
      expect(result).not.toContain("Should not appear");
    });

    it("excludes enabled legacy skills from the trusted system prompt", () => {
      const settings = {
        ...useChatStore.getState().settings,
        systemPrompt: "Base prompt",
        skills: [
          {
            id: "1",
            name: "First",
            description: "",
            content: "First content",
            enabled: true,
          },
          {
            id: "2",
            name: "Second",
            description: "",
            content: "Second content",
            enabled: true,
          },
        ],
      };

      const result = getEffectiveSystemPrompt(settings);
      expect(result).toBe("Base prompt");
      expect(result).not.toContain("First content");
      expect(result).not.toContain("Second content");
    });

    it("keeps an empty system prompt empty despite enabled legacy skills", () => {
      const settings = {
        ...useChatStore.getState().settings,
        systemPrompt: "",
        skills: [
          {
            id: "1",
            name: "Only",
            description: "",
            content: "Only content",
            enabled: true,
          },
        ],
      };

      const result = getEffectiveSystemPrompt(settings);
      expect(result).toBe("");
      expect(result.startsWith("\n")).toBe(false);
    });
  });

  describe("MCP YAML import/export", () => {
    describe("exportMCPServersYAML", () => {
      it("exports servers as YAML without tokens", () => {
        const { addMCPServer } = useChatStore.getState();

        act(() => {
          addMCPServer({
            name: "Server 1",
            url: "http://s1.com",
            enabled: true,
            token: "secret-token",
          });
        });

        const yaml = useChatStore.getState().exportMCPServersYAML();

        expect(yaml).toContain("servers:");
        expect(yaml).toContain("name: Server 1");
        expect(yaml).toContain("url: http://s1.com");
        expect(yaml).toContain("enabled: true");
        expect(yaml).not.toContain("secret-token");
        expect(yaml).not.toContain("token:");
        expect(yaml).not.toContain("id:");
      });

      it("exports empty servers list", () => {
        const yaml = useChatStore.getState().exportMCPServersYAML();
        expect(yaml).toContain("servers:");
      });

      it("exports multiple servers", () => {
        const { addMCPServer, exportMCPServersYAML } = useChatStore.getState();

        act(() => {
          addMCPServer({
            name: "Server 1",
            url: "http://s1.com",
            enabled: true,
          });
          addMCPServer({
            name: "Server 2",
            url: "http://s2.com",
            enabled: false,
          });
        });

        const yaml = exportMCPServersYAML();

        expect(yaml).toContain("Server 1");
        expect(yaml).toContain("Server 2");
        expect(yaml).toContain("http://s1.com");
        expect(yaml).toContain("http://s2.com");
      });
    });

    describe("importMCPServersYAML", () => {
      it.each([
        "{}",
        "null",
        "{name: ' ', url: 'https://test.com'}",
        "{name: X, url: fail}",
        "{name: X, url: 'https://test.com', enabled: 1}",
        "{name: X, url: 'https://test.com', id: 5}",
        "{name: X, url: 'https://test.com', id: duplicate}",
      ])("rejects invalid entries atomically: %s", (entry) => {
        const state = useChatStore.getState();
        state.addMCPServer({
          name: "old",
          url: "https://example.org",
          enabled: true,
        });
        const previous = useChatStore.getState().settings.mcpServers;
        (AsyncStorage.setItem as jest.Mock).mockClear();
        expect(() =>
          state.importMCPServersYAML(
            `servers: [{name: New, url: 'https://test.com', id: duplicate}, ${entry}]`,
          ),
        ).toThrow("Invalid YAML");
        expect(useChatStore.getState().settings.mcpServers).toBe(previous);
        expect(AsyncStorage.setItem).not.toHaveBeenCalled();
      });

      it("imports servers from YAML", () => {
        const { importMCPServersYAML } = useChatStore.getState();
        const yaml = `servers:
  - name: Imported Server
    url: http://imported.com
    enabled: true`;

        act(() => {
          importMCPServersYAML(yaml);
        });

        const servers = useChatStore.getState().settings.mcpServers;
        expect(servers).toHaveLength(1);
        expect(servers[0].name).toBe("Imported Server");
        expect(servers[0].url).toBe("http://imported.com");
        expect(servers[0].enabled).toBe(true);
        expect(servers[0].id).toBeDefined();
      });

      it("replaces existing servers on import", () => {
        const { addMCPServer, importMCPServersYAML } = useChatStore.getState();

        act(() => {
          addMCPServer({
            name: "Old Server",
            url: "http://old.com",
            enabled: true,
          });
        });

        const yaml = `servers:
  - name: New Server
    url: http://new.com`;

        act(() => {
          importMCPServersYAML(yaml);
        });

        const servers = useChatStore.getState().settings.mcpServers;
        expect(servers).toHaveLength(1);
        expect(servers[0].name).toBe("New Server");
      });

      it("defaults enabled to true if not specified", () => {
        const { importMCPServersYAML } = useChatStore.getState();
        const yaml = `servers:
  - name: Server
    url: http://test.com`;

        act(() => {
          importMCPServersYAML(yaml);
        });

        expect(useChatStore.getState().settings.mcpServers[0].enabled).toBe(
          true,
        );
      });

      it("preserves existing id if provided", () => {
        const { importMCPServersYAML } = useChatStore.getState();
        const yaml = `servers:
  - id: custom-id
    name: Server
    url: http://test.com`;

        act(() => {
          importMCPServersYAML(yaml);
        });

        expect(useChatStore.getState().settings.mcpServers[0].id).toBe(
          "custom-id",
        );
      });

      it("throws error for invalid YAML format", () => {
        const { importMCPServersYAML } = useChatStore.getState();

        expect(() => {
          importMCPServersYAML("name: just a name");
        }).toThrow("Invalid YAML: expected { servers: [...] }");
      });

      it("throws error when servers is not an array", () => {
        const { importMCPServersYAML } = useChatStore.getState();

        expect(() => {
          importMCPServersYAML("servers: not-an-array");
        }).toThrow("Invalid YAML: expected { servers: [...] }");
      });

      it("persists to AsyncStorage", () => {
        const { importMCPServersYAML } = useChatStore.getState();
        const yaml = `servers:
  - name: Server
    url: http://test.com`;

        act(() => {
          importMCPServersYAML(yaml);
        });

        expect(AsyncStorage.setItem).toHaveBeenCalledWith(
          "@ai_agent_settings",
          expect.stringContaining("mcpServers"),
        );
      });
    });
  });

  describe("loadFromStorage", () => {
    it.each(["{", "null"])(
      "preserves valid history and current chat when stored settings are malformed (%s)",
      async (record) => {
        const chats = [
          {
            id: "saved",
            messages: [{ id: "question", role: "user", content: "keep" }],
          },
        ];
        (AsyncStorage.getItem as jest.Mock).mockImplementation(
          async (key: string) => {
            if (key === "@ai_agent_chats") return JSON.stringify(chats);
            if (key === "@ai_agent_current_chat") return "saved";
            if (key === "@ai_agent_settings") return record;
            return null;
          },
        );
        await useChatStore.getState().loadFromStorage();
        expect(useChatStore.getState()).toMatchObject({
          chats,
          currentChatId: "saved",
          settings: { memoryAccountId: "" },
        });
        expect(AsyncStorage.setItem).not.toHaveBeenCalledWith(
          "@ai_agent_chats",
          expect.anything(),
        );
      },
    );

    it("loads chats from AsyncStorage", async () => {
      const mockChats: Chat[] = [
        {
          id: "chat1",
          title: "Saved Chat",
          messages: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ];

      (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) => {
        if (key === "@ai_agent_chats")
          return Promise.resolve(JSON.stringify(mockChats));
        if (key === "@ai_agent_current_chat") return Promise.resolve("chat1");
        return Promise.resolve(null);
      });

      await useChatStore.getState().loadFromStorage();

      expect(useChatStore.getState().chats).toHaveLength(1);
      expect(useChatStore.getState().currentChatId).toBe("chat1");
    });

    it("creates new chat if no saved chats", async () => {
      (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);

      await useChatStore.getState().loadFromStorage();

      expect(useChatStore.getState().chats).toHaveLength(1);
      expect(useChatStore.getState().settings.memoryAccountId).toBe("");
    });

    it("loads settings from AsyncStorage", async () => {
      const mockSettings = {
        theme: "dark",
        mcpEnabled: true,
        endpoint: {
          model: "gpt-4",
        },
      };

      (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) => {
        if (key === "@ai_agent_settings")
          return Promise.resolve(JSON.stringify(mockSettings));
        return Promise.resolve(null);
      });

      await useChatStore.getState().loadFromStorage();

      expect(useChatStore.getState().settings.theme).toBe("dark");
      expect(useChatStore.getState().settings.mcpEnabled).toBe(true);
      expect(useChatStore.getState().settings.endpoint.model).toBe("gpt-4");
    });

    it.each([undefined, "chosen-local-account"])(
      "loads explicit memory account %s without inferring credentials",
      async (memoryAccountId) => {
        (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) =>
          Promise.resolve(
            key === "@ai_agent_settings"
              ? JSON.stringify({
                  memoryAccountId,
                  endpoint: {
                    apiKey: "credential-not-identity",
                    baseUrl: "https://fake.invalid",
                  },
                })
              : null,
          ),
        );
        await useChatStore.getState().loadFromStorage();
        expect(useChatStore.getState().settings.memoryAccountId).toBe(
          memoryAccountId ?? "",
        );
      },
    );

    it.each([null, 7, { accountId: "not-an-explicit-string" }])(
      "leaves invalid persisted memory account %j unconfigured",
      async (memoryAccountId) => {
        (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) =>
          Promise.resolve(
            key === "@ai_agent_settings"
              ? JSON.stringify({ memoryAccountId })
              : null,
          ),
        );
        await useChatStore.getState().loadFromStorage();
        expect(useChatStore.getState().settings.memoryAccountId).toBe("");
      },
    );

    it("handles storage errors gracefully", async () => {
      (AsyncStorage.getItem as jest.Mock).mockRejectedValue(
        new Error("Storage error"),
      );

      expect(await useChatStore.getState().loadFromStorage()).toBe(false);
      expect(AsyncStorage.setItem).not.toHaveBeenCalled();
      expect(useChatStore.getState().chats).toEqual([]);
    });

    it("selects first chat if current chat id is invalid", async () => {
      const mockChats: Chat[] = [
        {
          id: "chat1",
          title: "Chat 1",
          messages: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ];

      (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) => {
        if (key === "@ai_agent_chats")
          return Promise.resolve(JSON.stringify(mockChats));
        if (key === "@ai_agent_current_chat")
          return Promise.resolve("invalid-id");
        return Promise.resolve(null);
      });

      await useChatStore.getState().loadFromStorage();

      expect(useChatStore.getState().currentChatId).toBe("chat1");
    });

    it("migrates yandex provider old baseUrl to new one", async () => {
      const mockSettings = {
        endpoint: {
          providerId: "yandex",
          baseUrl: "https://api.ai.yandex.net/v1",
          apiKey: "test-key",
          model: "yandexgpt-lite/latest",
        },
        mcpServers: [],
      };

      (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) => {
        if (key === "@ai_agent_settings")
          return Promise.resolve(JSON.stringify(mockSettings));
        return Promise.resolve(null);
      });

      await useChatStore.getState().loadFromStorage();

      const settings = useChatStore.getState().settings;
      expect(settings.endpoint.baseUrl).toBe(
        "https://llm.api.cloud.yandex.net/v1",
      );
    });

    it("migrates legacy settings with collections", async () => {
      const mockSettings = {
        mcpServers: [
          { id: "s1", name: "Server", url: "http://test.com", enabled: true },
        ],
        mcpCollections: [{ id: "col1", name: "Old Collection", servers: [] }],
        activeMcpCollectionId: "col1",
      };

      (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) => {
        if (key === "@ai_agent_settings")
          return Promise.resolve(JSON.stringify(mockSettings));
        return Promise.resolve(null);
      });

      await useChatStore.getState().loadFromStorage();

      // Should have servers but no collections (migrated away)
      // Also adds prompts.chat server during migration
      const settings = useChatStore.getState().settings;
      expect(settings.mcpServers).toHaveLength(2); // prompts.chat + existing server
      expect(settings.mcpServers[0].url).toBe("https://prompts.chat/api/mcp");
      expect(settings.mcpServers[1].id).toBe("s1");
      expect(
        (settings as Record<string, unknown>).mcpCollections,
      ).toBeUndefined();
      expect(
        (settings as Record<string, unknown>).activeMcpCollectionId,
      ).toBeUndefined();
    });
  });

  describe("prompt favorites", () => {
    it("toggles favorite prompt on", () => {
      act(() => {
        useChatStore.getState().toggleFavoritePrompt("prompt1");
      });

      const settings = useChatStore.getState().settings;
      expect(settings.favoritePromptIds).toContain("prompt1");
      expect(AsyncStorage.setItem).toHaveBeenCalled();
    });

    it("toggles favorite prompt off", () => {
      act(() => {
        useChatStore.getState().toggleFavoritePrompt("prompt1");
        useChatStore.getState().toggleFavoritePrompt("prompt1");
      });

      const settings = useChatStore.getState().settings;
      expect(settings.favoritePromptIds).not.toContain("prompt1");
    });

    it("maintains multiple favorites", () => {
      act(() => {
        useChatStore.getState().toggleFavoritePrompt("prompt1");
        useChatStore.getState().toggleFavoritePrompt("prompt2");
      });

      const settings = useChatStore.getState().settings;
      expect(settings.favoritePromptIds).toContain("prompt1");
      expect(settings.favoritePromptIds).toContain("prompt2");
      expect(settings.favoritePromptIds).toHaveLength(2);
    });
  });

  describe("recent prompts", () => {
    it("adds recent prompt", () => {
      act(() => {
        useChatStore.getState().addRecentPrompt("prompt1");
      });

      const settings = useChatStore.getState().settings;
      expect(settings.recentPromptIds).toContain("prompt1");
      expect(settings.recentPromptIds[0]).toBe("prompt1");
      expect(AsyncStorage.setItem).toHaveBeenCalled();
    });

    it("moves existing prompt to front", () => {
      act(() => {
        useChatStore.getState().addRecentPrompt("prompt1");
        useChatStore.getState().addRecentPrompt("prompt2");
        useChatStore.getState().addRecentPrompt("prompt1");
      });

      const settings = useChatStore.getState().settings;
      expect(settings.recentPromptIds[0]).toBe("prompt1");
      expect(settings.recentPromptIds[1]).toBe("prompt2");
      expect(settings.recentPromptIds).toHaveLength(2);
    });

    it("limits recent prompts to 10", () => {
      act(() => {
        for (let i = 0; i < 15; i++) {
          useChatStore.getState().addRecentPrompt(`prompt${i}`);
        }
      });

      const settings = useChatStore.getState().settings;
      expect(settings.recentPromptIds).toHaveLength(10);
      expect(settings.recentPromptIds[0]).toBe("prompt14");
    });
  });
});

describe("bounded memory settings", () => {
  test.each([
    [101, 100],
    [500, 100],
    [1, 1],
    [100, 100],
    [0, 1],
    [-1, 1],
    [3.9, 3],
    ["100", 8],
    [null, 8],
    [undefined, 8],
    [100.9, 100],
  ])("normalizes persisted %s to %s", async (memoryLimit, expected) => {
    (AsyncStorage.getItem as jest.Mock).mockImplementation(
      async (key: string) =>
        key === "@ai_agent_settings" ? JSON.stringify({ memoryLimit }) : null,
    );
    await useChatStore.getState().loadFromStorage();
    expect(useChatStore.getState().settings.memoryLimit).toBe(expected);
  });
  test.each([
    [101, 100],
    [1, 1],
    [100, 100],
    [NaN, 8],
    [Infinity, 8],
  ])("normalizes input %s before persistence", (memoryLimit, expected) => {
    useChatStore.getState().updateSettings({ memoryLimit });
    expect(useChatStore.getState().settings.memoryLimit).toBe(expected);
    expect(AsyncStorage.setItem).toHaveBeenLastCalledWith(
      "@ai_agent_settings",
      expect.stringContaining('"memoryLimit":' + expected),
    );
  });
});

describe("invalid legacy memory namespaces", () => {
  test.each(["x".repeat(129), "bad\nnamespace", "bad\u007fnamespace"])(
    "deactivates invalid persisted namespace",
    async (memoryAccountId) => {
      (AsyncStorage.getItem as jest.Mock).mockImplementation(
        async (key: string) =>
          key === "@ai_agent_settings"
            ? JSON.stringify({ memoryAccountId })
            : null,
      );
      await useChatStore.getState().loadFromStorage();
      expect(useChatStore.getState().settings.memoryAccountId).toBe("");
    },
  );
  test.each([
    ["x".repeat(128), "x".repeat(128)],
    [" account ", "account"],
    ["", ""],
    ["x".repeat(129), ""],
  ])("normalizes account setting safely", (memoryAccountId, expected) => {
    useChatStore.getState().updateSettings({ memoryAccountId });
    expect(useChatStore.getState().settings.memoryAccountId).toBe(expected);
  });
});
