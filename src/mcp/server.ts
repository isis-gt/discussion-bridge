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
  "开始一场技术同侪讨论。主agent（你）提出方案或观点，同侪 AI 进行核对、追问或压力测试。提供 projectRoot 后同侪 AI 会自主读取项目文件获取一手信息，不会依赖你的描述。返回同侪 AI 的第一轮回应、sessionId 和 state。",
  {
    topic: z.string().describe("议题：一句话描述这次讨论要解决什么问题"),
    opening: z.string().describe("主agent的开场陈述：你的方案、观点、或问题"),
    projectRoot: z
      .string()
      .optional()
      .describe("项目根目录路径。提供后同侪 AI 会自主读取项目文件，基于真实代码而非你的描述来核对"),
    mode: z
      .enum(discussionModes)
      .optional()
      .describe(
        "讨论模式：peer 默认同侪推敲；socratic 延迟不稳共识并重构问题；adversarial 对具体计划做压力测试",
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
  "回应同侪 AI 的追问、核对或压力测试，继续讨论。每次调用 = 一轮对话。到达最大轮数后需调用 discuss_conclude 收束为决策备忘录。",
  {
    sessionId: z.string().describe("讨论 session ID（由 discuss_start 返回）"),
    response: z.string().describe("主agent的回应：反驳、澄清、修正方案等"),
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
  "读取一场同侪讨论的当前状态。只返回内存中的轮次、剩余轮数和决策备忘录骨架字段；不会调用同侪 AI、文件工具或写入讨论存档。",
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
  "结束同侪讨论并请求同侪 AI 输出决策备忘录，保留共识、分歧、开放问题、下一步最小行动和需要用户裁决的事项。讨论记录自动存档到 .discussion-logs/ 目录。",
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
