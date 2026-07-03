export type StopReason = "end_turn" | "max_tokens" | "tool_use" | "stop_sequence" | "unknown"

export interface ToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema: JsonObject
}

export type JsonObject = Readonly<Record<string, unknown>>

export class ProviderError extends Error {
  readonly provider: string
  readonly cause: unknown

  constructor(message: string, provider: string, cause?: unknown) {
    super(message)
    this.name = "ProviderError"
    this.provider = provider
    this.cause = cause
  }
}

export class ProviderTimeoutError extends ProviderError {
  constructor(provider: string, timeoutMs: number, cause?: unknown) {
    super(`${provider} timed out after ${timeoutMs}ms`, provider, cause)
    this.name = "ProviderTimeoutError"
  }
}

export class ProviderInvalidResponseError extends ProviderError {
  readonly rawResponse: string

  constructor(provider: string, message: string, rawResponse: string, cause?: unknown) {
    super(`${provider}: ${message}`, provider, cause)
    this.name = "ProviderInvalidResponseError"
    this.rawResponse = rawResponse
  }
}

// ── Chat types (for tool-use loop) ────────────────────────

/**
 * OpenAI-style generic chat message model.
 *
 * This is NOT a universal multi-provider message format. It follows OpenAI's
 * Chat Completions shape (role/content/toolCalls/toolCallId). Each provider is
 * responsible for translating between this shape and its native API format.
 *
 * Known limitation (intentional): `content` is `string | null`, not a content
 * blocks array. This means providers whose native format uses interleaved
 * content blocks (e.g. Anthropic `[text, tool_use, text]`) will lose block
 * ordering when round-tripped. For discussion-bridge's current use case
 * (text + file tool results) this loss is acceptable. If multimodal or
 * multi-block tool results are needed later, upgrade `content` to
 * `string | ContentBlock[]` as a backward-compatible union.
 */
export interface ChatMessage {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string | null
  readonly toolCalls?: readonly RawToolCall[]
  readonly toolCallId?: string
}

export interface RawToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: string
}

export interface ChatToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: Record<string, unknown>
}

export interface ChatResult {
  readonly text: string
  readonly toolCalls: readonly ChatToolCall[]
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number }
  readonly stopReason: StopReason
}

export interface ChatOptions {
  readonly messages: readonly ChatMessage[]
  readonly tools?: readonly ToolSpec[] | undefined
  readonly temperature: number
  readonly maxTokens: number
}

/**
 * Universal provider interface. server.ts depends only on this, not on any
 * specific provider implementation. Each provider translates ChatOptions to
 * its native API format and parses the response back to ChatResult.
 */
export interface Provider {
  readonly name: string
  chat(options: ChatOptions): Promise<ChatResult>
}

// ── OpenAI-compatible request/response types ──────────────

interface OpenAITool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: Record<string, unknown>
  }
}

interface ChatCompletionResponse {
  readonly choices: readonly {
    readonly message: {
      readonly role: string
      readonly content: string | null
      readonly tool_calls?: readonly {
        readonly id: string
        readonly type: "function"
        readonly function: { readonly name: string; readonly arguments: string }
      }[]
    }
    readonly finish_reason: string
  }[]
  readonly usage: { readonly prompt_tokens: number; readonly completion_tokens: number }
}

// ── Provider ──────────────────────────────────────────────

export interface OpenAICompatibleConfig {
  readonly apiKey: string
  readonly model: string
  readonly baseURL: string
  readonly providerName: string
  readonly timeoutMs?: number
}

export class OpenAICompatibleProvider implements Provider {
  readonly name: string
  private readonly apiKey: string
  private readonly model: string
  private readonly baseURL: string
  private readonly timeoutMs: number

  constructor(config: OpenAICompatibleConfig) {
    this.name = config.providerName
    this.apiKey = config.apiKey
    this.model = config.model
    this.baseURL = config.baseURL.replace(/\/$/, "")
    this.timeoutMs = config.timeoutMs ?? 120_000
  }

  async chat(options: ChatOptions): Promise<ChatResult> {
    const body = {
      model: this.model,
      messages: options.messages.map(this.toAPIMessage.bind(this)),
      temperature: options.temperature,
      max_tokens: options.maxTokens,
      ...(options.tools && {
        tools: options.tools.map((t) => this.toOpenAITool(t)),
        tool_choice: "auto" as const,
      }),
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)

    let response: Response
    try {
      response = await fetch(`${this.baseURL}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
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
    return this.parseChatResponse(data)
  }

  private toAPIMessage(msg: ChatMessage): Record<string, unknown> {
    const out: Record<string, unknown> = { role: msg.role, content: msg.content }
    if (msg.toolCalls) {
      out["tool_calls"] = msg.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.arguments },
      }))
    }
    if (msg.toolCallId) {
      out["tool_call_id"] = msg.toolCallId
    }
    return out
  }

  private parseChatResponse(data: unknown): ChatResult {
    if (!this.isChatCompletionResponse(data)) {
      throw new ProviderInvalidResponseError(
        this.name,
        "Invalid response shape",
        JSON.stringify(data).slice(0, 1000),
      )
    }

    const choice = data.choices[0]
    if (!choice) {
      throw new ProviderInvalidResponseError(
        this.name,
        "No choices in response",
        JSON.stringify(data).slice(0, 1000),
      )
    }

    const text = choice.message.content ?? ""
    const toolCalls: ChatToolCall[] = []

    const rawToolCalls = choice.message.tool_calls
    if (rawToolCalls) {
      for (const tc of rawToolCalls) {
        let args: Record<string, unknown>
        try {
          args = JSON.parse(tc.function.arguments) as Record<string, unknown>
        } catch {
          throw new ProviderInvalidResponseError(
            this.name,
            "Failed to parse tool_call arguments as JSON",
            tc.function.arguments,
          )
        }
        toolCalls.push({ id: tc.id, name: tc.function.name, arguments: args })
      }
    }

    return {
      text,
      toolCalls,
      usage: {
        inputTokens: data.usage.prompt_tokens,
        outputTokens: data.usage.completion_tokens,
      },
      stopReason: this.mapFinishReason(choice.finish_reason),
    }
  }

  private toOpenAITool(tool: ToolSpec): OpenAITool {
    return {
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: { type: "object", ...tool.inputSchema },
      },
    }
  }

  private isChatCompletionResponse(data: unknown): data is ChatCompletionResponse {
    return (
      typeof data === "object" &&
      data !== null &&
      "choices" in data &&
      Array.isArray((data as { choices: unknown }).choices) &&
      "usage" in data
    )
  }

  private mapFinishReason(reason: string): StopReason {
    switch (reason) {
      case "stop":
        return "end_turn"
      case "tool_calls":
      case "function_call":
        return "tool_use"
      case "length":
        return "max_tokens"
      case "content_filter":
        return "unknown"
      default:
        return "unknown"
    }
  }
}

// ── Preset configs for known OpenAI-compatible providers ──

export function deepseekProvider(apiKey: string, model: string): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    apiKey,
    model,
    baseURL: "https://api.deepseek.com/v1",
    providerName: "deepseek",
    timeoutMs: 180_000,
  })
}

export function glmProvider(apiKey: string, model: string): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    apiKey,
    model,
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    providerName: "glm",
    timeoutMs: 180_000,
  })
}

export function volcengineProvider(apiKey: string, model: string): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    apiKey,
    model,
    baseURL: "https://ark.cn-beijing.volces.com/api/coding/v3",
    providerName: "volcengine",
    timeoutMs: 180_000,
  })
}

import { anthropicProvider } from "./anthropic.js"

type ProviderFactory = (apiKey: string, model: string) => Provider

const PROVIDER_CONFIGS: Readonly<
  Record<string, { factory: ProviderFactory; apiKeyEnv: string; defaultModel: string }>
> = {
  deepseek: {
    factory: deepseekProvider,
    apiKeyEnv: "DEEPSEEK_API_KEY",
    defaultModel: "deepseek-chat",
  },
  glm: { factory: glmProvider, apiKeyEnv: "GLM_API_KEY", defaultModel: "glm-4-flash" },
  volcengine: {
    factory: volcengineProvider,
    apiKeyEnv: "VOLCENGINE_API_KEY",
    defaultModel: "kimi-k2.7-code",
  },
  anthropic: {
    factory: anthropicProvider,
    apiKeyEnv: "ANTHROPIC_API_KEY",
    defaultModel: "claude-sonnet-4-20250514",
  },
}

export function getOpponentProvider(): Provider {
  const providerName = process.env["OPPONENT_PROVIDER"] ?? "deepseek"
  const config = PROVIDER_CONFIGS[providerName]
  if (!config) {
    throw new Error(
      `Unknown OPPONENT_PROVIDER: ${providerName}. Supported: ${Object.keys(PROVIDER_CONFIGS).join(", ")}`,
    )
  }
  const apiKey = process.env[config.apiKeyEnv]
  if (!apiKey) {
    throw new Error(`${config.apiKeyEnv} environment variable is required`)
  }
  const model = process.env[`${providerName.toUpperCase()}_MODEL`] ?? config.defaultModel
  return config.factory(apiKey, model)
}
