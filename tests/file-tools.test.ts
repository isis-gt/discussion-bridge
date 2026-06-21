import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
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
