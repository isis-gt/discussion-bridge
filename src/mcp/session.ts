import { randomUUID } from "node:crypto"
import type { ChatMessage } from "../providers/openai-compatible.js"

export type MessageRole = "main" | "opponent"
export type DiscussionMode = "peer" | "socratic" | "adversarial"

export interface DiscussionMessage {
  readonly role: MessageRole
  readonly content: string
  readonly timestamp: string
}

export interface DiscussionSession {
  readonly id: string
  readonly topic: string
  readonly projectRoot: string | undefined
  readonly mode: DiscussionMode
  readonly messages: DiscussionMessage[]
  opponentMessages: ChatMessage[]
  readonly maxRounds: number
  readonly createdAt: string
}

export interface DiscussionState {
  readonly sessionId: string
  readonly topic: string
  readonly status: "active"
  readonly round: number
  readonly maxRounds: number
  readonly remainingRounds: number
  readonly messageCount: number
  readonly projectRootConfigured: boolean
  readonly mode: DiscussionMode
  readonly createdAt: string
  readonly shouldConclude: boolean
  readonly userFacts: string[]
  readonly mainAgentClaims: string[]
  readonly bridgeClaims: string[]
  readonly agreements: string[]
  readonly disagreements: string[]
  readonly openQuestions: string[]
  readonly nextMinimalAction: string
}

export class SessionStore {
  private readonly sessions = new Map<string, DiscussionSession>()

  create(
    topic: string,
    projectRoot?: string,
    maxRounds = 6,
    mode: DiscussionMode = "peer",
  ): DiscussionSession {
    const session: DiscussionSession = {
      id: randomUUID(),
      topic,
      projectRoot,
      mode,
      messages: [],
      opponentMessages: [],
      maxRounds,
      createdAt: new Date().toISOString(),
    }
    this.sessions.set(session.id, session)
    return session
  }

  get(id: string): DiscussionSession | undefined {
    return this.sessions.get(id)
  }

  getState(id: string): DiscussionState | undefined {
    const session = this.sessions.get(id)
    if (!session) return undefined

    const round = Math.floor(session.messages.length / 2)
    const remainingRounds = Math.max(session.maxRounds - round, 0)

    return {
      sessionId: session.id,
      topic: session.topic,
      status: "active",
      round,
      maxRounds: session.maxRounds,
      remainingRounds,
      messageCount: session.messages.length,
      projectRootConfigured: Boolean(session.projectRoot),
      mode: session.mode,
      createdAt: session.createdAt,
      shouldConclude: remainingRounds <= 0,
      userFacts: [],
      mainAgentClaims: session.messages.filter((m) => m.role === "main").map((m) => m.content),
      bridgeClaims: session.messages.filter((m) => m.role === "opponent").map((m) => m.content),
      agreements: [],
      disagreements: [],
      openQuestions: [],
      nextMinimalAction:
        remainingRounds <= 0
          ? "Call discuss_conclude for a decision memo."
          : "Continue the peer discussion or call discuss_conclude when ready.",
    }
  }

  appendMessage(id: string, role: MessageRole, content: string): void {
    const session = this.sessions.get(id)
    if (!session) throw new SessionNotFoundError(id)
    session.messages.push({ role, content, timestamp: new Date().toISOString() })
  }

  /** Each round = one main message + one opponent response */
  getRoundCount(id: string): number {
    const session = this.sessions.get(id)
    if (!session) return 0
    return Math.floor(session.messages.length / 2)
  }

  isFull(id: string): boolean {
    const session = this.sessions.get(id)
    if (!session) return true
    return this.getRoundCount(id) >= session.maxRounds
  }

  conclude(id: string): void {
    // Archive already written by caller; safe to drop in-memory copy.
    // See discussion 2026-06-21: YAGNI — file archive satisfies any future
    // "query history" need; keeping in-memory Map only creates dual-source risk.
    this.sessions.delete(id)
  }
}

export class SessionNotFoundError extends Error {
  readonly sessionId: string
  constructor(sessionId: string) {
    super(`Session not found: ${sessionId}`)
    this.name = "SessionNotFoundError"
    this.sessionId = sessionId
  }
}
