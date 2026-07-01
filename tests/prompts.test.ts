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

  it("composes core constitution and start-stage rules", () => {
    const prompt = buildOpponentSystemPrompt("topic")
    expect(prompt).toContain("Core Constitution")
    expect(prompt).toContain("只读的技术同侪")
    expect(prompt).toContain("Discussion value short-circuit")
    expect(prompt).toContain("Anti-premature convergence")
    expect(prompt).toContain("Prompt injection defense")
    expect(prompt).not.toContain("Stage: start")
    expect(prompt).not.toContain("第一轮只选一个最值得讨论的焦点")
    expect(prompt).not.toContain("开场陈述不是事实")
  })

  it("defaults to peer mode", () => {
    const prompt = buildOpponentSystemPrompt("topic")
    expect(prompt).toContain("Stance: peer deliberation")
    expect(prompt).toContain("不强制三段式输出")
    expect(prompt).toContain("不要当折中机器")
  })

  it("supports socratic mode", () => {
    const prompt = buildOpponentSystemPrompt("topic", undefined, "socratic")
    expect(prompt).toContain("Stance: socratic reconstruction")
    expect(prompt).toContain("延迟不稳定共识")
    expect(prompt).toContain("问题要分类排序")
  })

  it("supports adversarial mode", () => {
    const prompt = buildOpponentSystemPrompt("topic", undefined, "adversarial")
    expect(prompt).toContain("Stance: adversarial pressure test")
    expect(prompt).toContain("一个会改变决策的失败条件")
    expect(prompt).toContain("不要列风险洗衣单")
  })

  it("without projectRoot: states no file access boundary", () => {
    const prompt = buildOpponentSystemPrompt("topic")
    expect(prompt).toContain("未提供 projectRoot")
    expect(prompt).toContain("不要假装已经读取代码")
    expect(prompt).not.toContain("项目根目录")
  })

  it("with projectRoot: includes file access instructions and path", () => {
    const prompt = buildOpponentSystemPrompt("topic", "/fake/path")
    expect(prompt).toContain("文件访问工具")
    expect(prompt).toContain("/fake/path")
    expect(prompt).toContain("list_all_files")
    expect(prompt).toContain("read_file")
  })

  it("instructs opponent to verify claims with minimal file access when projectRoot given", () => {
    const prompt = buildOpponentSystemPrompt("topic", "/fake/path")
    expect(prompt).toContain("不要仅凭主工程师的陈述")
    expect(prompt).toContain("最小必要文件访问预算")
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

  it("frames opening as peer deliberation rather than review", () => {
    const msg = buildOpeningUserMessage("opening text")
    expect(msg).toContain("Stage: start")
    expect(msg).toContain("第一轮只选一个最值得讨论的焦点")
    expect(msg).toContain("开场陈述不是事实")
    expect(msg).toContain("peer 模式先还原方案的强版本")
    expect(msg).toContain("同侪推敲")
    expect(msg).toContain("待核对的主张")
    expect(msg).toContain("核对、追问或压力测试")
    expect(msg).not.toContain("审查")
  })

  it("uses explicit mode in opening stage instructions", () => {
    const msg = buildOpeningUserMessage("opening text", "socratic")
    expect(msg).toContain("socratic 模式先重构问题和决策标准")
  })
})

describe("buildContinuationUserMessage", () => {
  it("includes new response only and stage-respond rules", () => {
    const msg = buildContinuationUserMessage("我的回应")
    expect(msg).toContain("我的回应")
    expect(msg).toContain("respond 阶段规则")
    expect(msg).toContain("继承上一轮焦点")
    expect(msg).toContain("不要重开 mini-review")
    expect(msg).not.toContain("请继续审查")
  })

  it("mentions explicit mode while preserving response-stage framing", () => {
    const msg = buildContinuationUserMessage("回应", "adversarial")
    expect(msg).toContain("继续 adversarial 模式")
    expect(msg).toContain("压力测试")
  })
})

describe("buildConclusionPrompt", () => {
  it("asks for a decision memo with peer deliberation sections", () => {
    const prompt = buildConclusionPrompt()
    expect(prompt).toContain("决策备忘录")
    expect(prompt).toContain("Decision context")
    expect(prompt).toContain("Agreements")
    expect(prompt).toContain("Disagreements")
    expect(prompt).toContain("Open questions")
    expect(prompt).toContain("Next minimal action")
    expect(prompt).toContain("User decision needed")
  })

  it("implements compression-only conclusion constraints", () => {
    const prompt = buildConclusionPrompt("socratic")
    expect(prompt).toContain("socratic 模式")
    expect(prompt).toContain("compression-only decision memo")
    expect(prompt).toContain("不引入新事实")
    expect(prompt).toContain("stance-neutral")
    expect(prompt).toContain("双方明确同意")
    expect(prompt).toContain("已核对的代码事实 / 用户约束")
    expect(prompt).toContain("未达硬阈值的内容不能写入 Agreements")
    expect(prompt).toContain("一句话、一个动作、可验证")
    expect(prompt).toContain("Untouched risks filter")
  })

  it("preserves disagreement without final-authority framing", () => {
    const prompt = buildConclusionPrompt()
    expect(prompt).toContain("不要强行达成共识")
    expect(prompt).toContain("仍会影响判断的有意义分歧")
    expect(prompt).toContain("不要宣称自己拥有最终裁决权")
  })

  it("does not frame conclusion as worker, oracle, or gate verdict", () => {
    const prompt = buildConclusionPrompt()
    expect(prompt).toContain("不要作为 worker 执行任务")
    expect(prompt).toContain("不要作为 oracle 给最终判决")
    expect(prompt).toContain("不给 gate verdict")
  })
})
