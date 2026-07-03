import { describe, expect, it } from "vitest"
import {
  extractSystem,
  mapStopReason,
  parseAnthropicResponse,
  toAnthropicMessages,
  toAnthropicTool,
} from "../src/providers/anthropic.js"
import type { ChatMessage, ToolSpec } from "../src/providers/openai-compatible.js"

describe("extractSystem", () => {
  it("extracts system messages into a single prompt", () => {
    const messages: readonly ChatMessage[] = [
      { role: "system", content: "You are a peer." },
      { role: "system", content: "Be concise." },
      { role: "user", content: "hello" },
    ]
    expect(extractSystem(messages)).toBe("You are a peer.\n\nBe concise.")
  })

  it("returns empty string when no system messages", () => {
    const messages: readonly ChatMessage[] = [{ role: "user", content: "hello" }]
    expect(extractSystem(messages)).toBe("")
  })
})

describe("toAnthropicMessages", () => {
  it("strips system messages and maps user/assistant text", () => {
    const messages: readonly ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
    ]
    const result = toAnthropicMessages(messages)
    expect(result).toHaveLength(2)
    expect(result[0]).toEqual({ role: "user", content: "hello" })
    expect(result[1]).toEqual({ role: "assistant", content: "hi" })
  })

  it("translates assistant tool_calls into tool_use blocks", () => {
    const messages: readonly ChatMessage[] = [
      {
        role: "assistant",
        content: "Let me check.",
        toolCalls: [
          { id: "call_1", name: "read_file", arguments: JSON.stringify({ path: "a.ts" }) },
        ],
      },
    ]
    const result = toAnthropicMessages(messages)
    expect(result).toHaveLength(1)
    expect(result[0].role).toBe("assistant")
    const blocks = result[0].content as readonly {
      type: string
      text?: string
      id?: string
      name?: string
      input?: unknown
    }[]
    expect(blocks[0]).toEqual({ type: "text", text: "Let me check." })
    expect(blocks[1]).toEqual({
      type: "tool_use",
      id: "call_1",
      name: "read_file",
      input: { path: "a.ts" },
    })
  })

  it("translates tool results into user role with tool_result blocks", () => {
    const messages: readonly ChatMessage[] = [
      { role: "tool", content: "file contents", toolCallId: "call_1" },
    ]
    const result = toAnthropicMessages(messages)
    expect(result).toHaveLength(1)
    expect(result[0].role).toBe("user")
    const blocks = result[0].content as readonly {
      type: string
      tool_use_id?: string
      content?: string
    }[]
    expect(blocks[0]).toEqual({
      type: "tool_result",
      tool_use_id: "call_1",
      content: "file contents",
    })
  })

  it("merges consecutive same-role messages", () => {
    const messages: readonly ChatMessage[] = [
      { role: "tool", content: "result1", toolCallId: "call_1" },
      { role: "tool", content: "result2", toolCallId: "call_2" },
    ]
    const result = toAnthropicMessages(messages)
    expect(result).toHaveLength(1)
    expect(result[0].role).toBe("user")
    const blocks = result[0].content as readonly unknown[]
    expect(blocks).toHaveLength(2)
  })

  it("round-trips a full tool-use conversation correctly", () => {
    const messages: readonly ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "read a.ts" },
      {
        role: "assistant",
        content: "checking",
        toolCalls: [{ id: "c1", name: "read_file", arguments: JSON.stringify({ path: "a.ts" }) }],
      },
      { role: "tool", content: "export const x = 1", toolCallId: "c1" },
      { role: "assistant", content: "done" },
    ]
    const result = toAnthropicMessages(messages)
    expect(result).toHaveLength(4)
    expect(result[0]).toEqual({ role: "user", content: "read a.ts" })
    expect(result[1].role).toBe("assistant")
    expect(result[2].role).toBe("user")
    const toolResultBlocks = result[2].content as readonly { type: string; tool_use_id?: string }[]
    expect(toolResultBlocks[0].type).toBe("tool_result")
    expect(toolResultBlocks[0].tool_use_id).toBe("c1")
    expect(result[3]).toEqual({ role: "assistant", content: "done" })
  })
})

describe("toAnthropicTool", () => {
  it("maps ToolSpec to Anthropic tool schema", () => {
    const tool: ToolSpec = {
      name: "read_file",
      description: "read a file",
      inputSchema: { properties: { path: { type: "string" } }, required: ["path"] },
    }
    const result = toAnthropicTool(tool)
    expect(result.name).toBe("read_file")
    expect(result.description).toBe("read a file")
    expect(result.input_schema).toMatchObject({
      type: "object",
      properties: { path: { type: "string" } },
    })
  })
})

describe("parseAnthropicResponse", () => {
  it("parses text-only response", () => {
    const data = {
      id: "msg_1",
      role: "assistant",
      content: [{ type: "text", text: "hello world" }],
      model: "claude",
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5 },
    }
    const result = parseAnthropicResponse("anthropic", data)
    expect(result.text).toBe("hello world")
    expect(result.toolCalls).toHaveLength(0)
    expect(result.stopReason).toBe("end_turn")
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 })
  })

  it("parses tool_use response with text", () => {
    const data = {
      id: "msg_2",
      role: "assistant",
      content: [
        { type: "text", text: "Let me read that." },
        { type: "tool_use", id: "tu_1", name: "read_file", input: { path: "a.ts" } },
      ],
      model: "claude",
      stop_reason: "tool_use",
      usage: { input_tokens: 12, output_tokens: 8 },
    }
    const result = parseAnthropicResponse("anthropic", data)
    expect(result.text).toBe("Let me read that.")
    expect(result.toolCalls).toHaveLength(1)
    expect(result.toolCalls[0]).toEqual({
      id: "tu_1",
      name: "read_file",
      arguments: { path: "a.ts" },
    })
    expect(result.stopReason).toBe("tool_use")
  })

  it("throws on invalid response shape", () => {
    expect(() => parseAnthropicResponse("anthropic", { foo: "bar" })).toThrow()
  })
})

describe("mapStopReason", () => {
  it("maps known stop reasons", () => {
    expect(mapStopReason("end_turn")).toBe("end_turn")
    expect(mapStopReason("tool_use")).toBe("tool_use")
    expect(mapStopReason("max_tokens")).toBe("max_tokens")
    expect(mapStopReason("stop_sequence")).toBe("stop_sequence")
    expect(mapStopReason(null)).toBe("unknown")
    expect(mapStopReason("weird")).toBe("unknown")
  })
})
