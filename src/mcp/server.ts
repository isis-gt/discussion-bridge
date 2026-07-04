#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"
import {
  type ChatMessage,
  type ChatResult,
  getOpponentProvider,
} from "../providers/openai-compatible.js"
import { FILE_TOOLS, executeFileTool } from "./file-tools.js"
import {
  buildConclusionPrompt,
  buildContinuationUserMessage,
  buildOpeningUserMessage,
  buildOpponentSystemPrompt,
} from "./prompts.js"
import { type DiscussionMode, SessionStore } from "./session.js"

const store = new SessionStore()
const discussionModes = [
  "peer",
  "socratic",
  "adversarial",
] as const satisfies readonly DiscussionMode[]
const MAX_TOOL_ITERATIONS = 15

async function chatWithOptionalFileAccess(
  messages: ChatMessage[],
  projectRoot: string | undefined,
  temperature: number,
  allowTools = true,
): Promise<string> {
  const opponent = getOpponentProvider()
  const tools = allowTools && projectRoot ? FILE_TOOLS : undefined

  for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
    const result: ChatResult = await opponent.chat({
      messages,
      tools,
      temperature,
      maxTokens: 8192,
    })

    if (result.toolCalls.length === 0) {
      return result.text
    }

    if (!allowTools && result.toolCalls.length > 0) {
      return result.text
    }

    messages.push({
      role: "assistant",
      content: result.text,
      toolCalls: result.toolCalls.map((tc) => ({
        id: tc.id,
        name: tc.name,
        arguments: JSON.stringify(tc.arguments),
      })),
    })

    for (const tc of result.toolCalls) {
      const toolResult = projectRoot
        ? executeFileTool(tc.name, tc.arguments, projectRoot)
        : "Error: no project root configured"
      messages.push({
        role: "tool",
        content: toolResult,
        toolCallId: tc.id,
      })
    }
  }

  return "（达到工具调用上限，强制返回）"
}

function archiveDiscussion(
  sessionId: string,
  topic: string,
  messages: readonly { role: string; content: string; timestamp: string }[],
  conclusion: string,
  projectRoot: string | undefined,
): string {
  const logDir = projectRoot ? join(projectRoot, ".discussion-logs") : ".discussion-logs"
  mkdirSync(logDir, { recursive: true })

  const date = new Date().toISOString().slice(0, 10)
  const slug = topic.slice(0, 30).replace(/[^\w\u4e00-\u9fff]+/g, "-")
  const filename = `${date}-${slug}.md`

  const archive = [
    `# 同侪讨论存档：${topic}`,
    "",
    `**日期**: ${new Date().toISOString()}`,
    `**Session**: ${sessionId}`,
    "",
    "---",
    "",
    "## 完整对话",
    "",
    ...messages.map((m) => `### ${m.role === "main" ? "主agent" : "同侪 AI"}\n\n${m.content}`),
    "",
    "---",
    "",
    "## 决策备忘录",
    "",
    conclusion,
    "",
  ].join("\n")

  const filepath = join(logDir, filename)
  writeFileSync(filepath, archive)
  return filepath
}

const server = new McpServer(
  { name: "discussion-bridge", version: "0.3.0" },
  { capabilities: { tools: {} } },
)

// ── Tool 1: discuss_start ─────────────────────────────────

server.tool(
  "discuss_start",
  "开始一场技术同侪讨论。同侪 AI 独立审视你的方案、追问假设、暴露分歧，最后产出决策备忘录。它不是执行者，不会改代码或裁决方案。\n\n何时调用：用户明确要求「讨论/深入分析/挑战方案/帮我想想」，或用户目标模糊需要澄清，或你即将做重要技术决策想引入独立视角。\n\n不适用：单文件小修、明确 bug 修复、纯查资料、typo、纯执行任务。\n\n提供 projectRoot 后同侪 AI 会自主读取项目文件获取一手信息，不依赖你的描述。返回 sessionId、第一轮回应和当前 state。",
  {
    topic: z.string().describe("议题：一句话描述这次讨论要解决什么问题"),
    opening: z
      .string()
      .describe(
        "主agent的开场陈述：你的方案、观点、或问题。把当前判断和理由写清楚，方便同侪 AI 针对 substantive 点回应。",
      ),
    projectRoot: z
      .string()
      .optional()
      .describe(
        "项目根目录路径。提供后同侪 AI 会自主读取项目文件，基于真实代码而非你的描述来核对。",
      ),
    mode: z
      .enum(discussionModes)
      .optional()
      .describe(
        "讨论模式，默认 peer。peer：正常技术讨论，你已有初步判断想被平级审视，触发「你觉得这个方案怎么样/和我讨论一下」。socratic：用户目标或需求还没定义清楚，或你察觉自己过早跳到方案，触发「我想做一个 X/我在想要不要/感觉哪里不对」。adversarial：已有具体方案，想主动找失败条件和风险边界，触发「挑战一下/压力测试/找漏洞/这方案有硬伤吗」。",
      ),
  },
  async (args) => {
    const session = store.create(args.topic, args.projectRoot, undefined, args.mode)
    try {
      const systemPrompt = buildOpponentSystemPrompt(args.topic, session.projectRoot, session.mode)
      const userMessage = buildOpeningUserMessage(args.opening, session.mode)

      session.opponentMessages = [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ]

      const responseText = await chatWithOptionalFileAccess(
        session.opponentMessages,
        session.projectRoot,
        0.5,
      )

      store.appendMessage(session.id, "main", args.opening)
      store.appendMessage(session.id, "opponent", responseText)

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                sessionId: session.id,
                round: 1,
                remainingRounds: session.maxRounds - 1,
                state: store.getState(session.id),
                opponentResponse: responseText,
              },
              null,
              2,
            ),
          },
        ],
      }
    } catch (e) {
      store.conclude(session.id)
      return {
        content: [
          { type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` },
        ],
        isError: true,
      }
    }
  },
)

// ── Tool 2: discuss_respond ───────────────────────────────

server.tool(
  "discuss_respond",
  "回应同侪 AI 的追问、核对或压力测试，继续讨论。每次调用 = 一轮对话。\n\n何时调用：同侪 AI 提出了你需要回应的问题或质疑，且你认为继续讨论会改变判断时调用。回应要针对它上一轮留下的焦点，不要重开新话题。\n\n何时不要调用：如果同侪 AI 已经表示可以收束、或你看 state.shouldConclude=true、或剩余内容不足以改变决策，应直接调用 discuss_conclude。",
  {
    sessionId: z.string().describe("讨论 session ID（由 discuss_start 返回）"),
    response: z
      .string()
      .describe(
        "主agent的回应：反驳、澄清、修正方案等。针对同侪 AI 上一轮的焦点，不要重开 mini-review。",
      ),
  },
  async (args) => {
    try {
      const session = store.get(args.sessionId)
      if (!session) {
        return {
          content: [{ type: "text" as const, text: "Error: Session not found" }],
          isError: true,
        }
      }
      if (store.isFull(args.sessionId)) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: Max rounds reached. Use discuss_conclude to get a decision memo.",
            },
          ],
          isError: true,
        }
      }

      const userMessage = buildContinuationUserMessage(args.response, session.mode)
      session.opponentMessages.push({ role: "user", content: userMessage })

      const responseText = await chatWithOptionalFileAccess(
        session.opponentMessages,
        session.projectRoot,
        0.5,
      )

      store.appendMessage(args.sessionId, "main", args.response)
      store.appendMessage(args.sessionId, "opponent", responseText)

      const newRound = store.getRoundCount(args.sessionId)
      const remaining = session.maxRounds - newRound

      const state = store.getState(args.sessionId)

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                round: state?.round ?? newRound,
                remainingRounds: state?.remainingRounds ?? remaining,
                shouldConclude: state?.shouldConclude ?? remaining <= 0,
                state,
                opponentResponse: responseText,
              },
              null,
              2,
            ),
          },
        ],
      }
    } catch (e) {
      return {
        content: [
          { type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` },
        ],
        isError: true,
      }
    }
  },
)

server.tool(
  "discuss_state",
  "读取一场同侪讨论的当前状态。只返回机械可靠的进度字段：轮次、剩余轮数、mode、原始对话历史、是否该收束。不调用同侪 AI、不读文件、不写存档、不做语义抽取。共识/分歧/开放问题的结构化输出只在 discuss_conclude 的决策备忘录里产生，不在 state 里。\n\n何时调用：你想在不产生新一轮对话的情况下查看当前讨论进度，判断是继续 respond 还是收束 conclude。例如用户问「讨论到哪了」、或你想确认 remainingRounds/shouldConclude。",
  {
    sessionId: z.string().describe("讨论 session ID（由 discuss_start 返回）"),
  },
  async (args) => {
    const state = store.getState(args.sessionId)
    if (!state) {
      return {
        content: [{ type: "text" as const, text: "Error: Session not found" }],
        isError: true,
      }
    }

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ state }, null, 2),
        },
      ],
    }
  },
)

server.tool(
  "discuss_conclude",
  "结束同侪讨论并请求同侪 AI 输出决策备忘录，保留共识、分歧、开放问题、下一步最小行动和需要用户裁决的事项。讨论记录自动存档到 .discussion-logs/ 目录。\n\n何时调用：核心分歧已解决或已清晰到需要用户裁决、继续讨论只会重复、达到最大轮数、或同侪 AI 主动建议收束时。conclude 后该 session 不可继续，不暴露文件工具，只压缩已有讨论。",
  {
    sessionId: z.string().describe("讨论 session ID"),
  },
  async (args) => {
    try {
      const session = store.get(args.sessionId)
      if (!session) {
        return {
          content: [{ type: "text" as const, text: "Error: Session not found" }],
          isError: true,
        }
      }

      const userMessage = buildConclusionPrompt(session.mode)
      session.opponentMessages.push({ role: "user", content: userMessage })

      const responseText = await chatWithOptionalFileAccess(
        session.opponentMessages,
        session.projectRoot,
        0.3,
        false,
      )

      const archivePath = archiveDiscussion(
        session.id,
        session.topic,
        session.messages,
        responseText,
        session.projectRoot,
      )

      store.conclude(args.sessionId)

      return {
        content: [
          {
            type: "text" as const,
            text: `${responseText}\n\n---\n讨论记录已存档到: ${archivePath}`,
          },
        ],
      }
    } catch (e) {
      return {
        content: [
          { type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` },
        ],
        isError: true,
      }
    }
  },
)

const transport = new StdioServerTransport()
await server.connect(transport)
