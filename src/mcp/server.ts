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
import { SessionStore } from "./session.js"

const store = new SessionStore()
const MAX_TOOL_ITERATIONS = 15

async function chatWithFileAccess(
  messages: ChatMessage[],
  projectRoot: string | undefined,
  temperature: number,
): Promise<string> {
  const opponent = getOpponentProvider()
  const tools = projectRoot ? FILE_TOOLS : undefined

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
    `# 讨论存档：${topic}`,
    "",
    `**日期**: ${new Date().toISOString()}`,
    `**Session**: ${sessionId}`,
    "",
    "---",
    "",
    "## 完整对话",
    "",
    ...messages.map((m) => `### ${m.role === "main" ? "主agent" : "对手 AI"}\n\n${m.content}`),
    "",
    "---",
    "",
    "## 总结",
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
  "开始一场技术讨论。主agent（你）提出方案或观点，对手AI进行审查和质疑。提供 projectRoot 后对手会自主读取项目文件获取一手信息，不会依赖你的描述。返回对手的第一轮回应和 sessionId。",
  {
    topic: z.string().describe("议题：一句话描述这次讨论要解决什么问题"),
    opening: z.string().describe("主agent的开场陈述：你的方案、观点、或问题"),
    projectRoot: z
      .string()
      .optional()
      .describe("项目根目录路径。提供后对手AI会自主读取项目文件，基于真实代码而非你的描述来审查"),
  },
  async (args) => {
    const session = store.create(args.topic, args.projectRoot)
    try {
      const systemPrompt = buildOpponentSystemPrompt(args.topic, session.projectRoot)
      const userMessage = buildOpeningUserMessage(args.opening)

      session.opponentMessages = [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ]

      const responseText = await chatWithFileAccess(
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
  "回应对手AI的质疑或追问，继续讨论。每次调用 = 一轮对话。到达最大轮数后需调用 discuss_conclude 收束。",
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
              text: "Error: Max rounds reached. Use discuss_conclude to get summary.",
            },
          ],
          isError: true,
        }
      }

      const userMessage = buildContinuationUserMessage(args.response)
      session.opponentMessages.push({ role: "user", content: userMessage })

      const responseText = await chatWithFileAccess(
        session.opponentMessages,
        session.projectRoot,
        0.5,
      )

      store.appendMessage(args.sessionId, "main", args.response)
      store.appendMessage(args.sessionId, "opponent", responseText)

      const newRound = store.getRoundCount(args.sessionId)
      const remaining = session.maxRounds - newRound

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                round: newRound,
                remainingRounds: remaining,
                shouldConclude: remaining <= 0,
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

// ── Tool 3: discuss_conclude ──────────────────────────────

server.tool(
  "discuss_conclude",
  "结束讨论并获取总结。对手AI会总结：发现的问题、已解决的、仍有分歧的、是否需要修改方案、未触及的风险。讨论记录自动存档到 .discussion-logs/ 目录。",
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

      const userMessage = buildConclusionPrompt()
      session.opponentMessages.push({ role: "user", content: userMessage })

      const responseText = await chatWithFileAccess(
        session.opponentMessages,
        session.projectRoot,
        0.3,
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
