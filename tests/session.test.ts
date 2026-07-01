import { describe, expect, it } from "vitest"
import { SessionNotFoundError, SessionStore } from "../src/mcp/session.js"

describe("SessionStore", () => {
  it("create → get roundtrip", () => {
    const store = new SessionStore()
    const s = store.create("topic", undefined, 3)
    expect(store.get(s.id)?.topic).toBe("topic")
    expect(store.get(s.id)?.projectRoot).toBeUndefined()
  })

  it("create defaults mode to peer", () => {
    const store = new SessionStore()
    const s = store.create("topic")
    expect(s.mode).toBe("peer")
    expect(store.getState(s.id)?.mode).toBe("peer")
  })

  it("create stores explicit mode", () => {
    const store = new SessionStore()
    const s = store.create("topic", undefined, 3, "socratic")
    expect(s.mode).toBe("socratic")
    expect(store.getState(s.id)?.mode).toBe("socratic")
  })

  it("appendMessage increments round count (2 msgs = 1 round)", () => {
    const store = new SessionStore()
    const s = store.create("t")
    store.appendMessage(s.id, "main", "hello")
    store.appendMessage(s.id, "opponent", "hi")
    expect(store.getRoundCount(s.id)).toBe(1)
    expect(store.isFull(s.id)).toBe(false)
  })

  it("isFull true at maxRounds", () => {
    const store = new SessionStore()
    const s = store.create("t", undefined, 2)
    for (let i = 0; i < 4; i++) {
      store.appendMessage(s.id, i % 2 === 0 ? "main" : "opponent", "m")
    }
    expect(store.getRoundCount(s.id)).toBe(2)
    expect(store.isFull(s.id)).toBe(true)
  })

  it("conclude removes session from store (no memory leak)", () => {
    const store = new SessionStore()
    const s = store.create("t")
    store.conclude(s.id)
    expect(store.get(s.id)).toBeUndefined()
  })

  it("appendMessage throws on unknown session", () => {
    const store = new SessionStore()
    expect(() => store.appendMessage("nope", "main", "x")).toThrow(SessionNotFoundError)
  })

  it("getRoundCount returns 0 for unknown session", () => {
    const store = new SessionStore()
    expect(store.getRoundCount("nope")).toBe(0)
  })

  it("isFull returns true for unknown session", () => {
    const store = new SessionStore()
    expect(store.isFull("nope")).toBe(true)
  })

  it("getState returns initial peer deliberation state", () => {
    const store = new SessionStore()
    const s = store.create("topic", "/repo", 3)
    expect(store.getState(s.id)).toEqual({
      sessionId: s.id,
      topic: "topic",
      status: "active",
      round: 0,
      maxRounds: 3,
      remainingRounds: 3,
      messageCount: 0,
      projectRootConfigured: true,
      mode: "peer",
      createdAt: s.createdAt,
      shouldConclude: false,
      userFacts: [],
      mainAgentClaims: [],
      bridgeClaims: [],
      agreements: [],
      disagreements: [],
      openQuestions: [],
      nextMinimalAction: "Continue the peer discussion or call discuss_conclude when ready.",
    })
  })

  it("getState updates after one complete round", () => {
    const store = new SessionStore()
    const s = store.create("t", undefined, 2)
    store.appendMessage(s.id, "main", "hello")
    store.appendMessage(s.id, "opponent", "hi")
    expect(store.getState(s.id)).toMatchObject({
      sessionId: s.id,
      topic: "t",
      round: 1,
      maxRounds: 2,
      remainingRounds: 1,
      messageCount: 2,
      projectRootConfigured: false,
      mode: "peer",
      shouldConclude: false,
      userFacts: [],
      mainAgentClaims: ["hello"],
      bridgeClaims: ["hi"],
      agreements: [],
      disagreements: [],
      openQuestions: [],
      nextMinimalAction: "Continue the peer discussion or call discuss_conclude when ready.",
    })
  })

  it("getState marks max rounds as ready to conclude", () => {
    const store = new SessionStore()
    const s = store.create("t", undefined, 1)
    store.appendMessage(s.id, "main", "hello")
    store.appendMessage(s.id, "opponent", "hi")
    expect(store.getState(s.id)).toMatchObject({
      round: 1,
      maxRounds: 1,
      remainingRounds: 0,
      messageCount: 2,
      shouldConclude: true,
      userFacts: [],
      mainAgentClaims: ["hello"],
      bridgeClaims: ["hi"],
      nextMinimalAction: "Call discuss_conclude for a decision memo.",
    })
  })

  it("getState returns undefined for unknown session", () => {
    const store = new SessionStore()
    expect(store.getState("nope")).toBeUndefined()
  })
})
