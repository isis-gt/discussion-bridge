import { describe, expect, it } from "vitest"
import { SessionNotFoundError, SessionStore } from "../src/mcp/session.js"

describe("SessionStore", () => {
  it("create → get roundtrip", () => {
    const store = new SessionStore()
    const s = store.create("topic", undefined, 3)
    expect(store.get(s.id)?.topic).toBe("topic")
    expect(store.get(s.id)?.projectRoot).toBeUndefined()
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
    for (let i = 0; i < 4; i++) store.appendMessage(s.id, i % 2 === 0 ? "main" : "opponent", "m")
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
})
