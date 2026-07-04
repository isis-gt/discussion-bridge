import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { executeFileTool } from "../src/mcp/file-tools.js"

function makeSandbox(): string {
  const dir = mkdtempSync(join(tmpdir(), "db-test-"))
  writeFileSync(join(dir, "a.ts"), "export const x = 1")
  writeFileSync(join(dir, "b.md"), "# hello world")
  return dir
}

describe("executeFileTool", () => {
  it("read_file returns file content", () => {
    const root = makeSandbox()
    try {
      const out = executeFileTool("read_file", { path: "a.ts" }, root)
      expect(out).toContain("export const x = 1")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("read_file rejects path traversal outside projectRoot", () => {
    const root = makeSandbox()
    try {
      const out = executeFileTool("read_file", { path: "../../../etc/passwd" }, root)
      expect(out).toContain("Error")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("list_all_files returns flat file list", () => {
    const root = makeSandbox()
    try {
      const out = executeFileTool("list_all_files", {}, root)
      expect(out).toContain("a.ts")
      expect(out).toContain("b.md")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("search_files finds content matches", () => {
    const root = makeSandbox()
    try {
      const out = executeFileTool("search_files", { pattern: "hello", path: "." }, root)
      expect(out).toContain("b.md")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("read_file rejects files inside sensitive directories", () => {
    const root = makeSandbox()
    try {
      mkdirSync(join(root, "secrets"))
      writeFileSync(join(root, "secrets", "token.txt"), "super-secret")
      const out = executeFileTool("read_file", { path: "secrets/token.txt" }, root)
      expect(out).toContain("sensitive")
      expect(out).not.toContain("super-secret")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("read_file rejects sibling paths with the same projectRoot prefix", () => {
    const root = makeSandbox()
    const sibling = `${root}-secret`
    try {
      mkdirSync(sibling)
      writeFileSync(join(sibling, "outside.txt"), "outside-secret")
      const siblingName = sibling.split("/").pop()
      const out = executeFileTool("read_file", { path: `../${siblingName}/outside.txt` }, root)
      expect(out).toContain("Error")
      expect(out).not.toContain("outside-secret")
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(sibling, { recursive: true, force: true })
    }
  })

  it("read_file rejects symlinks escaping projectRoot", () => {
    const root = makeSandbox()
    const outside = mkdtempSync(join(tmpdir(), "db-outside-"))
    try {
      writeFileSync(join(outside, "outside.txt"), "symlink-secret")
      symlinkSync(join(outside, "outside.txt"), join(root, "outside-link.txt"))
      const out = executeFileTool("read_file", { path: "outside-link.txt" }, root)
      expect(out).toContain("Error")
      expect(out).not.toContain("symlink-secret")
    } catch (e) {
      if (!(e instanceof Error && e.message.includes("operation not permitted"))) {
        throw e
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it("list_all_files excludes files inside sensitive directories", () => {
    const root = makeSandbox()
    try {
      mkdirSync(join(root, "secrets"))
      writeFileSync(join(root, "secrets", "token.txt"), "super-secret")
      const out = executeFileTool("list_all_files", {}, root)
      expect(out).not.toContain("secrets/token.txt")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("search_files excludes files inside sensitive directories", () => {
    const root = makeSandbox()
    try {
      mkdirSync(join(root, "secrets"))
      writeFileSync(join(root, "secrets", "token.txt"), "needle-secret")
      const out = executeFileTool("search_files", { pattern: "needle", path: "." }, root)
      expect(out).not.toContain("secrets/token.txt")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("read_file rejects symlinks resolving to sensitive directories", () => {
    const root = makeSandbox()
    try {
      mkdirSync(join(root, "secrets"))
      writeFileSync(join(root, "secrets", "token.txt"), "linked-secret")
      symlinkSync(join(root, "secrets", "token.txt"), join(root, "public-link.txt"))
      const out = executeFileTool("read_file", { path: "public-link.txt" }, root)
      expect(out).toContain("sensitive")
      expect(out).not.toContain("linked-secret")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("search_files rejects explicit symlink targets resolving to sensitive directories", () => {
    const root = makeSandbox()
    try {
      mkdirSync(join(root, "secrets"))
      writeFileSync(join(root, "secrets", "token.txt"), "linked-needle")
      symlinkSync(join(root, "secrets", "token.txt"), join(root, "public-link.txt"))
      const out = executeFileTool(
        "search_files",
        { pattern: "needle", path: "public-link.txt" },
        root,
      )
      expect(out).toContain("sensitive")
      expect(out).not.toContain("linked-needle")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("unknown tool returns error", () => {
    const root = makeSandbox()
    try {
      const out = executeFileTool("bogus", {}, root)
      expect(out).toContain("Unknown tool")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
