import { OpenAICompatibleDriver } from "../openai-driver";
import { EndpointConfig } from "@/lib/store";
import { OpenAIFunction } from "@/lib/agent/types";

const mockFetch = global.fetch as jest.Mock;

describe("OpenAICompatibleDriver", () => {
  const endpoint: EndpointConfig = {
    id: "endpoint",
    name: "Test",
    providerId: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "key",
    model: "gpt-4",
    systemPrompt: "",
  };

  const tools: OpenAIFunction[] = [
    {
      type: "function",
      function: {
        name: "server1__tool",
        description: "Tool",
        parameters: { type: "object" },
      },
    },
  ];

  const createMockStream = (chunks: (string | Uint8Array)[]) => {
    let index = 0;
    return {
      getReader: () => ({
        read: async () => {
          if (index < chunks.length) {
            const encoder = new TextEncoder();
            const chunk = chunks[index++];
            return {
              done: false,
              value: typeof chunk === "string" ? encoder.encode(chunk) : chunk,
            };
          }
          return { done: true, value: undefined };
        },
      }),
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("streams content and tool calls", async () => {
    const chunks = [
      "event: message\n",
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"server1__","arguments":"{\\"a\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"tool","arguments":"\\"b\\"}"}}]}}]}\n\n',
      "data: [DONE]\n\n",
    ];

    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: createMockStream(chunks),
    });

    const driver = new OpenAICompatibleDriver();
    const onChunk = jest.fn();

    const result = await driver.streamChat({
      endpoint,
      messages: [{ role: "user", content: "Hi" }],
      tools,
      onChunk,
    });

    expect(onChunk).toHaveBeenCalledWith("Hello");
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].function.name).toBe("server1__tool");
    expect(result.toolCalls[0].function.arguments).toBe('{"a":"b"}');

    const requestBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(requestBody.tools).toBeDefined();
    expect(requestBody.tool_choice).toBe("auto");
  });

  it("uses Bearer authentication for Claude Chat Completions", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: createMockStream([
        'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    });

    await new OpenAICompatibleDriver().streamChat({
      endpoint: {
        ...endpoint,
        providerId: "anthropic",
        model: "claude-sonnet-4-6",
      },
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      onChunk: jest.fn(),
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.anthropic.com/v1/chat/completions",
      expect.objectContaining({
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer key",
        },
      }),
    );
  });

  it("handles non-streaming SSE response", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: null,
      text: () =>
        Promise.resolve(
          'data: {"choices":[{"delta":{"content":"SSE"}}]}\n\ndata: [DONE]\n\n',
        ),
    });

    const driver = new OpenAICompatibleDriver();
    const onChunk = jest.fn();

    const result = await driver.streamChat({
      endpoint,
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      onChunk,
    });

    expect(onChunk).toHaveBeenCalledWith("SSE");
    expect(result.fullContent).toBe("SSE");
  });

  it("handles non-streaming JSON response with tool calls", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: null,
      text: () =>
        Promise.resolve(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "Hello there",
                  tool_calls: [
                    {
                      id: "call_1",
                      function: {
                        name: "server1__tool",
                        arguments: "{}",
                      },
                    },
                  ],
                },
              },
            ],
          }),
        ),
    });

    const driver = new OpenAICompatibleDriver();

    const result = await driver.streamChat({
      endpoint,
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      onChunk: jest.fn(),
    });

    expect(result.fullContent).toBe("Hello there");
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].function.name).toBe("server1__tool");
  });

  const event = (value: object) => `data: ${JSON.stringify(value)}\n\n`;
  const responsesCall = {
    type: "function_call",
    id: "fc_1",
    call_id: "call_1",
    status: "completed",
    name: "server1__tool",
    arguments: '{"a":"тест"}',
  };

  it.each([
    "gpt-5.6",
    "gpt-5.6-sol",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ])(
    "routes %s through Responses and preserves encrypted tool continuation",
    async (model) => {
      const reasoning = {
        type: "reasoning",
        id: "rs_1",
        summary: [],
        encrypted_content: "encrypted-reasoning",
      };
      const output = [reasoning, responsesCall];
      const first = event({
        type: "response.completed",
        response: { status: "completed", output },
      });
      const next = event({
        type: "response.output_text.delta",
        delta: "Готово",
      });
      const completed = event({
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "Готово" }],
            },
          ],
          usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
        },
      });
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          body: createMockStream([first.slice(0, 40), first.slice(40)]),
        })
        .mockResolvedValueOnce({
          ok: true,
          body: null,
          text: async () => next + completed,
        });
      const driver = new OpenAICompatibleDriver();
      const onChunk = jest.fn();
      const input = {
        endpoint: { ...endpoint, model },
        tools,
        onChunk,
      };
      const userMessage = {
        role: "user" as const,
        content: [
          { type: "text" as const, text: "Check the image" },
          {
            type: "image_url" as const,
            image_url: { url: "data:image/png;base64,abc" },
          },
        ],
      };

      const firstResult = await driver.streamChat({
        ...input,
        messages: [userMessage],
      });
      expect(firstResult.toolCalls).toEqual([
        {
          id: "call_1",
          type: "function",
          function: { name: "server1__tool", arguments: '{"a":"тест"}' },
        },
      ]);

      const secondResult = await driver.streamChat({
        ...input,
        messages: [
          userMessage,
          {
            role: "assistant",
            content: null,
            tool_calls: firstResult.toolCalls,
            responsesOutput: firstResult.responsesOutput,
          },
          { role: "tool", tool_call_id: "call_1", content: "tool-result" },
        ],
      });

      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        "https://api.openai.com/v1/responses",
        "https://api.openai.com/v1/responses",
      ]);
      const firstRequest = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(firstRequest).toMatchObject({
        model,
        store: false,
        include: ["reasoning.encrypted_content"],
        tools: [{ type: "function", name: "server1__tool", strict: false }],
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: "Check the image" },
              {
                type: "input_image",
                image_url: "data:image/png;base64,abc",
                detail: "auto",
              },
            ],
          },
        ],
      });
      const secondRequest = JSON.parse(mockFetch.mock.calls[1][1].body);
      expect(secondRequest.input.slice(1)).toEqual([
        ...output,
        {
          type: "function_call_output",
          call_id: "call_1",
          output: "tool-result",
        },
      ]);
      expect(onChunk).toHaveBeenCalledWith("Готово");
      expect(secondResult).toEqual({
        fullContent: "Готово",
        toolCalls: [],
        usage: { promptTokens: 10, completionTokens: 3, totalTokens: 13 },
      });
    },
  );

  it.each([
    [
      "missing terminal event",
      event({ type: "response.output_item.done", item: responsesCall }),
    ],
    ["incomplete response", event({ type: "response.incomplete" })],
    [
      "duplicate call ID",
      event({
        type: "response.completed",
        response: {
          status: "completed",
          output: [responsesCall, responsesCall],
        },
      }),
    ],
  ])("rejects Responses tool calls on %s", async (_scenario, payload) => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: createMockStream([payload]),
    });

    await expect(
      new OpenAICompatibleDriver().streamChat({
        endpoint: { ...endpoint, model: "gpt-6.2-sol" },
        messages: [{ role: "user", content: "Hi" }],
        tools,
        onChunk: jest.fn(),
      }),
    ).rejects.toThrow(/Incomplete|did not complete|Invalid/);
  });

  it.each([
    [
      { type: "response.output_text.delta", delta: 7 },
      "Invalid OpenAI Responses text delta",
    ],
    [
      {
        type: "response.completed",
        response: { status: "incomplete", output: [] },
      },
      "Incomplete OpenAI Responses stream",
    ],
    [
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [{ ...responsesCall, arguments: "[]" }],
        },
      },
      "Tool call arguments must be a JSON object",
    ],
    [
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [{ ...responsesCall, name: "unadvertised" }],
        },
      },
      "Unexpected OpenAI Responses tool call",
    ],
  ])("rejects invalid Responses output %#", async (payload, error) => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: createMockStream([event(payload)]),
    });

    await expect(
      new OpenAICompatibleDriver().streamChat({
        endpoint: { ...endpoint, model: "gpt-6.2-sol" },
        messages: [{ role: "user", content: "Hi" }],
        tools,
        onChunk: jest.fn(),
      }),
    ).rejects.toThrow(error);
  });

  it("reads a buffered Responses refusal and maps prior tool calls", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: null,
      text: async () =>
        JSON.stringify({
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "refusal", refusal: "Cannot comply" }],
            },
          ],
        }),
    });

    const onChunk = jest.fn();
    const result = await new OpenAICompatibleDriver().streamChat({
      endpoint: { ...endpoint, model: "gpt-6.2-sol" },
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "lookup", arguments: "{}" },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "result" },
      ],
      tools: [],
      onChunk,
    });

    const [, request] = mockFetch.mock.calls[0];
    expect(JSON.parse(request.body).input).toEqual([
      {
        type: "function_call",
        call_id: "call_1",
        name: "lookup",
        arguments: "{}",
      },
      { type: "function_call_output", call_id: "call_1", output: "result" },
    ]);
    expect(result.fullContent).toBe("Cannot comply");
    expect(onChunk).toHaveBeenCalledWith("Cannot comply");
    expect(result.toolCalls).toEqual([]);
  });

  const toolEvent = (args = "{}", name = "server1__tool", id = "call_1") =>
    event({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id, function: { name, arguments: args } }],
          },
        },
      ],
    });
  const runStream = (chunks: (string | Uint8Array)[], onChunk = jest.fn()) => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: createMockStream(chunks),
    });
    return new OpenAICompatibleDriver().streamChat({
      endpoint,
      messages: [],
      tools,
      onChunk,
    });
  };

  it("preserves text, tool calls and usage at every byte boundary", async () => {
    const wire =
      event({ choices: [{ delta: { content: "Привет 🌍" } }] }) +
      toolEvent('{"city":"Москва"}') +
      event({
        choices: [],
        usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
      }) +
      "data: [DONE]\n\n";
    const bytes = new TextEncoder().encode(wire);
    const expected = {
      fullContent: "Привет 🌍",
      toolCalls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "server1__tool", arguments: '{"city":"Москва"}' },
        },
      ],
      usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
    };
    for (let i = 1; i < bytes.length; i++) {
      expect(await runStream([bytes.slice(0, i), bytes.slice(i)])).toEqual(
        expected,
      );
    }
    expect(
      await runStream(Array.from(bytes, (b) => new Uint8Array([b]))),
    ).toEqual(expected);
  });

  it.each(["\n", "\r\n", "\r"])(
    "handles multiline data and byte-split %j delimiters",
    async (newline) => {
      const wire = [
        ": heartbeat",
        "event: message",
        'data:{"choices":',
        'data: [{"delta":{"content":"OK"}}]}',
        "",
        "data:[DONE]",
        "",
        "",
      ].join(newline);
      const bytes = new TextEncoder().encode(wire);
      expect(
        (await runStream(Array.from(bytes, (b) => new Uint8Array([b]))))
          .fullContent,
      ).toBe("OK");
    },
  );

  it("rejects corrupted UTF-8 rather than changing tool arguments", async () => {
    const bytes = new TextEncoder().encode(
      toolEvent('{"city":"Москва"}') + "data: [DONE]\n\n",
    );
    const position = bytes.findIndex((byte) => byte > 127);
    bytes[position] = 0xff;
    await expect(runStream([bytes])).rejects.toThrow();
  });

  it("assembles interleaved tool indices and fragmented identifiers", async () => {
    const delta = (calls: object[]) =>
      event({ choices: [{ delta: { tool_calls: calls } }] });
    const wire =
      delta([
        {
          index: 1,
          id: "call_",
          function: { name: "second", arguments: '{"b":' },
        },
        { index: 0, id: "first", function: { name: "first", arguments: "{}" } },
      ]) +
      delta([{ index: 1, id: "2", function: { arguments: "2}" } }]) +
      event({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
    expect((await runStream([wire])).toolCalls).toEqual([
      {
        id: "first",
        type: "function",
        function: { name: "first", arguments: "{}" },
      },
      {
        id: "call_2",
        type: "function",
        function: { name: "second", arguments: '{"b":2}' },
      },
    ]);
  });

  it.each([
    ["missing completion", toolEvent()],
    ["unfinished event", toolEvent().trimEnd()],
    ["unfinished arguments", toolEvent('{"a":') + "data: [DONE]\n\n"],
    ["missing name", toolEvent("{}", "") + "data: [DONE]\n\n"],
    ["missing id", toolEvent("{}", "server1__tool", "") + "data: [DONE]\n\n"],
    ["array arguments", toolEvent("[]") + "data: [DONE]\n\n"],
    ["null arguments", toolEvent("null") + "data: [DONE]\n\n"],
    [
      "length limit",
      toolEvent() +
        event({ choices: [{ delta: {}, finish_reason: "length" }] }),
    ],
    [
      "malformed event",
      "data: {broken}\n\n" + toolEvent() + "data: [DONE]\n\n",
    ],
  ])("rejects %s before returning executable calls", async (_name, wire) => {
    await expect(runStream([wire])).rejects.toThrow();
  });

  describe("SSE completion semantics", () => {
    const args = '{ "city": "Москва", "count": 1e2 }';
    const completed =
      event({
        choices: [{ delta: { content: "original" } }],
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
      }) +
      toolEvent(args) +
      "data: [DONE]\n\n";

    it.each(["reader", "text"])(
      "ignores post-DONE events and unfinished tails via %s",
      async (transport) => {
        const expected = await runStream([completed]);
        for (const tail of [
          ": heartbeat",
          "event: ignored",
          "data: {unfinished",
          "data: {unfinished\n",
          "data: {broken}\n\n",
          toolEvent('{"changed":true}', "other", "other") +
            event({
              choices: [{ delta: { content: "ignored" } }],
              usage: {
                prompt_tokens: 99,
                completion_tokens: 99,
                total_tokens: 198,
              },
            }),
        ]) {
          const wire = completed + tail;
          const onChunk = jest.fn();
          if (transport === "reader") {
            expect(await runStream([completed, tail], onChunk)).toEqual(
              expected,
            );
          } else {
            mockFetch.mockResolvedValueOnce({
              ok: true,
              body: null,
              text: async () => wire,
            });
            expect(
              await new OpenAICompatibleDriver().streamChat({
                endpoint,
                messages: [],
                tools,
                onChunk,
              }),
            ).toEqual(expected);
          }
          expect(expected.toolCalls[0].function.arguments).toBe(args);
          expect(onChunk).toHaveBeenCalledTimes(1);
          expect(onChunk).toHaveBeenCalledWith("original");
        }
      },
    );

    it.each(["data: {unfinished", toolEvent().trimEnd() + "\n"])(
      "rejects unfinished SSE before completion: %j",
      async (tail) => {
        await expect(runStream([toolEvent(), tail])).rejects.toThrow(
          "Incomplete SSE event",
        );
      },
    );

    it("rejects malformed JSON after a valid call before DONE", async () => {
      await expect(
        runStream([toolEvent(), "data: {broken}\n\n", "data: [DONE]\n\n"]),
      ).rejects.toThrow();
    });

    it.each(["stop", "length", "content_filter"])(
      "does not let DONE override finish_reason %s for tools",
      async (finishReason) => {
        await expect(
          runStream([
            toolEvent(),
            event({ choices: [{ delta: {}, finish_reason: finishReason }] }),
            "data: [DONE]\n\n",
          ]),
        ).rejects.toThrow("Incomplete tool call stream");
      },
    );

    it.each([-1, 0.5, "0"])("rejects invalid tool index %j", async (index) => {
      await expect(
        runStream([
          event({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index,
                      id: "call",
                      function: { name: "tool", arguments: "{}" },
                    },
                  ],
                },
              },
            ],
          }),
        ]),
      ).rejects.toThrow("Invalid tool call index");
    });

    it("rejects an unfinished UTF-8 sequence at EOF", async () => {
      await expect(
        runStream([toolEvent(), new Uint8Array([0xd0])]),
      ).rejects.toThrow();
    });

    it("accepts the default tool index and an empty SSE data field in multiline JSON", async () => {
      const wire =
        'data\ndata: {"choices":[{"delta":{"tool_calls":[{"id":"call","function":{"name":"tool","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n';
      expect((await runStream([wire])).toolCalls[0]).toEqual({
        id: "call",
        type: "function",
        function: { name: "tool", arguments: "{}" },
      });
    });
  });

  it("throws API error with message", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: () =>
        Promise.resolve(JSON.stringify({ error: { message: "Bad key" } })),
    });

    const driver = new OpenAICompatibleDriver();

    await expect(
      driver.streamChat({
        endpoint,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        onChunk: jest.fn(),
      }),
    ).rejects.toThrow("Bad key");
  });

  it("throws API error with plain text", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: () => Promise.resolve("Server error"),
    });

    const driver = new OpenAICompatibleDriver();

    await expect(
      driver.streamChat({
        endpoint,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        onChunk: jest.fn(),
      }),
    ).rejects.toThrow("Server error");
  });
});
