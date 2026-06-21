import { describe, expect, it } from "vitest"
import {
  buildConclusionPrompt,
  buildContinuationUserMessage,
  buildOpeningUserMessage,
  buildOpponentSystemPrompt,
} from "../src/mcp/prompts.js"

describe("buildOpponentSystemPrompt", () => {
  it("contains topic", () => {
    const prompt = buildOpponentSystemPrompt("测试议题")
    expect(prompt).toContain("测试议题")
  })

  it("without projectRoot: no file access instructions", () => {
    const prompt = buildOpponentSystemPrompt("topic")
    expect(prompt).not.toContain("文件访问工具")
    expect(prompt).not.toContain("项目根目录")
  })

  it("with projectRoot: includes file access instructions and path", () => {
    const prompt = buildOpponentSystemPrompt("topic", "/fake/path")
    expect(prompt).toContain("文件访问工具")
    expect(prompt).toContain("/fake/path")
    expect(prompt).toContain("list_all_files")
    expect(prompt).toContain("read_file")
  })

  it("instructs opponent to read files before responding when projectRoot given", () => {
    const prompt = buildOpponentSystemPrompt("topic", "/fake/path")
    expect(prompt).toContain("不要仅凭主工程师的陈述")
  })
})

describe("buildOpeningUserMessage", () => {
  it("contains opening text", () => {
    const msg = buildOpeningUserMessage("我的方案是 X")
    expect(msg).toContain("我的方案是 X")
  })

  it("does not include any context field (opponent must read files itself)", () => {
    const msg = buildOpeningUserMessage("opening text")
    expect(msg).not.toContain("背景上下文")
  })
})

describe("buildContinuationUserMessage", () => {
  it("includes new response only (history is in opponentMessages, not re-sent)", () => {
    const msg = buildContinuationUserMessage("我的回应")
    expect(msg).toContain("我的回应")
    expect(msg).toContain("请继续审查")
  })
})

describe("buildConclusionPrompt", () => {
  it("asks for 5 sections including untouched risks", () => {
    const prompt = buildConclusionPrompt()
    expect(prompt).toContain("发现的问题")
    expect(prompt).toContain("已解决")
    expect(prompt).toContain("仍有分歧")
    expect(prompt).toContain("建议")
    expect(prompt).toContain("未触及的风险")
  })
})
