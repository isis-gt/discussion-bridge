import { randomUUID } from "node:crypto"
import type { ChatMessage } from "../providers/openai-compatible.js"

export type MessageRole = "main" | "opponent"

export interface DiscussionMessage {
  readonly role: MessageRole
  readonly content: string
  readonly timestamp: string
}

export interface DiscussionSession {
  readonly id: string
  readonly topic: string
  readonly projectRoot: string | undefined
  readonly messages: DiscussionMessage[]
  opponentMessages: ChatMessage[]
  readonly maxRounds: number
  readonly createdAt: string
}

export class SessionStore {
  private readonly sessions = new Map<string, DiscussionSession>()

  create(topic: string, projectRoot?: string, maxRounds = 6): DiscussionSession {
    const session: DiscussionSession = {
      id: randomUUID(),
      topic,
      projectRoot,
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
