import {
  type ChatMessage,
  type ChatOptions,
  type ChatResult,
  type ChatToolCall,
  type JsonObject,
  type Provider,
  ProviderError,
  ProviderInvalidResponseError,
  ProviderTimeoutError,
  type RawToolCall,
  type StopReason,
  type ToolSpec,
} from "./openai-compatible.js"

export interface AnthropicConfig {
  readonly apiKey: string
  readonly model: string
  readonly baseURL: string
  readonly providerName: string
  readonly timeoutMs?: number
}

interface AnthropicContentBlock {
  readonly type: string
  readonly text?: string
  readonly id?: string
  readonly name?: string
  readonly input?: unknown
  readonly tool_use_id?: string
  readonly content?: string
}

interface AnthropicMessage {
  readonly role: "user" | "assistant"
  readonly content: readonly AnthropicContentBlock[] | string
}

interface AnthropicResponse {
  readonly id: string
  readonly role: string
  readonly content: readonly AnthropicContentBlock[]
  readonly model: string
  readonly stop_reason: string | null
  readonly usage: { readonly input_tokens: number; readonly output_tokens: number }
}

export class AnthropicProvider implements Provider {
  readonly name: string
  private readonly apiKey: string
  private readonly model: string
  private readonly baseURL: string
  private readonly timeoutMs: number

  constructor(config: AnthropicConfig) {
    this.name = config.providerName
    this.apiKey = config.apiKey
    this.model = config.model
    this.baseURL = config.baseURL.replace(/\/$/, "")
    this.timeoutMs = config.timeoutMs ?? 180_000
  }

  async chat(options: ChatOptions): Promise<ChatResult> {
    const systemPrompt = extractSystem(options.messages)
    const apiMessages = toAnthropicMessages(options.messages)

    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: options.maxTokens,
      temperature: options.temperature,
      messages: apiMessages,
    }
    if (systemPrompt) body["system"] = systemPrompt
    if (options.tools) body["tools"] = options.tools.map(toAnthropicTool)

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)

    let response: Response
    try {
      response = await fetch(`${this.baseURL}/messages`, {
        method: "POST",
        headers: {
          "x-api-key": this.apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (e) {
      clearTimeout(timeout)
      if (e instanceof Error && e.name === "AbortError") {
        throw new ProviderTimeoutError(this.name, this.timeoutMs, e)
      }
      throw new ProviderError(e instanceof Error ? e.message : String(e), this.name, e)
    }
    clearTimeout(timeout)

    if (response.status === 429) {
      const retryAfter = response.headers.get("retry-after") ?? "unknown"
      throw new ProviderError(`${this.name} rate limited (retry-after: ${retryAfter}s)`, this.name)
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "")
      throw new ProviderError(
        `${this.name} HTTP ${response.status}: ${text.slice(0, 500)}`,
        this.name,
      )
    }

    const data: unknown = await response.json()
    return parseAnthropicResponse(this.name, data)
  }
}

// ── Translation functions (exported for snapshot tests) ──

export function extractSystem(messages: readonly ChatMessage[]): string {
  return messages
    .filter((m) => m.role === "system")
    .map((m) => m.content ?? "")
    .filter(Boolean)
    .join("\n\n")
}

export function toAnthropicMessages(messages: readonly ChatMessage[]): readonly AnthropicMessage[] {
  const result: AnthropicMessage[] = []

  for (const msg of messages) {
    if (msg.role === "system") continue

    if (msg.role === "tool") {
      const blocks: AnthropicContentBlock[] = [
        { type: "tool_result", tool_use_id: msg.toolCallId ?? "", content: msg.content ?? "" },
      ]
      result.push({ role: "user", content: blocks })
      continue
    }

    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const blocks: AnthropicContentBlock[] = []
      if (msg.content) blocks.push({ type: "text", text: msg.content })
      for (const tc of msg.toolCalls) {
        let input: unknown
        try {
          input = JSON.parse(tc.arguments)
        } catch {
          input = {}
        }
        blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input })
      }
      result.push({ role: "assistant", content: blocks })
      continue
    }

    result.push({ role: msg.role as "user" | "assistant", content: msg.content ?? "" })
  }

  return mergeConsecutiveSameRole(result)
}

function mergeConsecutiveSameRole(messages: readonly AnthropicMessage[]): AnthropicMessage[] {
  if (messages.length === 0) return []
  const merged: AnthropicMessage[] = []
  for (const msg of messages) {
    const last = merged[merged.length - 1]
    if (last && last.role === msg.role) {
      const lastBlocks =
        typeof last.content === "string"
          ? [{ type: "text", text: last.content }]
          : [...last.content]
      const msgBlocks =
        typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : [...msg.content]
      merged[merged.length - 1] = { role: msg.role, content: [...lastBlocks, ...msgBlocks] }
    } else {
      merged.push(msg)
    }
  }
  return merged
}

export function toAnthropicTool(tool: ToolSpec): JsonObject {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: { type: "object", ...tool.inputSchema },
  }
}

export function parseAnthropicResponse(providerName: string, data: unknown): ChatResult {
  if (!isAnthropicResponse(data)) {
    throw new ProviderInvalidResponseError(
      providerName,
      "Invalid Anthropic response shape",
      JSON.stringify(data).slice(0, 1000),
    )
  }

  let text = ""
  const toolCalls: ChatToolCall[] = []

  for (const block of data.content) {
    if (block.type === "text" && block.text) {
      text += block.text
    } else if (block.type === "tool_use" && block.id && block.name) {
      toolCalls.push({
        id: block.id,
        name: block.name,
        arguments: (block.input as Record<string, unknown>) ?? {},
      })
    }
  }

  return {
    text,
    toolCalls,
    usage: {
      inputTokens: data.usage.input_tokens,
      outputTokens: data.usage.output_tokens,
    },
    stopReason: mapStopReason(data.stop_reason),
  }
}

export function mapStopReason(reason: string | null): StopReason {
  switch (reason) {
    case "end_turn":
      return "end_turn"
    case "tool_use":
      return "tool_use"
    case "max_tokens":
      return "max_tokens"
    case "stop_sequence":
      return "stop_sequence"
    default:
      return "unknown"
  }
}

function isAnthropicResponse(data: unknown): data is AnthropicResponse {
  return (
    typeof data === "object" &&
    data !== null &&
    "content" in data &&
    Array.isArray((data as { content: unknown }).content) &&
    "usage" in data
  )
}

// ── Preset factory ──

export function anthropicProvider(apiKey: string, model: string): AnthropicProvider {
  const baseURL = process.env["ANTHROPIC_BASE_URL"] ?? "https://api.anthropic.com"
  return new AnthropicProvider({
    apiKey,
    model,
    baseURL,
    providerName: "anthropic",
    timeoutMs: 180_000,
  })
}

// Re-export RawToolCall type alias for translation test convenience
export type { RawToolCall }
