import { type Dirent, readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import type { ToolSpec } from "../providers/openai-compatible.js"

export const FILE_TOOLS: readonly ToolSpec[] = [
  {
    name: "read_file",
    description: "读取项目中指定文件的内容",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "文件路径，相对于项目根目录" },
      },
      required: ["path"],
    },
  },
  {
    name: "list_all_files",
    description:
      "一次性返回整个项目所有文件的扁平路径列表（忽略 node_modules/dist/.git 等）。用于建立全局视图，了解项目有哪些文件",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "list_directory",
    description: "列出指定目录下的文件和子目录（单层）",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "目录路径，相对于项目根目录，默认为根目录",
        },
      },
    },
  },
  {
    name: "search_files",
    description: "在项目文件内容中搜索包含指定关键词的文件（类似 grep）",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "搜索关键词" },
        path: {
          type: "string",
          description: "搜索范围，相对于项目根目录，默认为整个项目",
        },
      },
      required: ["pattern"],
    },
  },
]

const IGNORED_PATTERNS: readonly RegExp[] = [
  /^node_modules$/,
  /^dist$/,
  /^\.git$/,
  /^\.discussion-logs$/,
  /^\.env/,
  /\.pem$/,
  /\.key$/,
  /^credentials/,
  /^secrets$/,
]

function isIgnored(name: string): boolean {
  return IGNORED_PATTERNS.some((re) => re.test(name))
}

function isIgnoredPath(relPath: string): boolean {
  return relPath
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((segment) => isIgnored(segment))
}

const MAX_FILE_SIZE = 50_000
const MAX_SEARCH_RESULTS = 20

function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

function realRelativePath(root: string, target: string): string {
  return relative(root, target).split(sep).join("/")
}

function safeResolve(projectRoot: string, relPath: string): string {
  if (isIgnoredPath(relPath)) {
    throw new Error(`${relPath} is a sensitive path, access denied`)
  }

  const root = realpathSync(resolve(projectRoot))
  const target = resolve(join(root, relPath))
  if (!isInsideRoot(root, target)) {
    throw new Error(`Path escapes project root: ${relPath}`)
  }

  const realTarget = realpathSync(target)
  if (!isInsideRoot(root, realTarget)) {
    throw new Error(`Path escapes project root: ${relPath}`)
  }
  const realRelPath = realRelativePath(root, realTarget)
  if (isIgnoredPath(realRelPath)) {
    throw new Error(`${relPath} resolves to a sensitive path, access denied`)
  }

  return realTarget
}

export function executeFileTool(
  name: string,
  args: Record<string, unknown>,
  projectRoot: string,
): string {
  switch (name) {
    case "read_file":
      return readFile(args, projectRoot)
    case "list_all_files":
      return listAllFiles(projectRoot)
    case "list_directory":
      return listDirectory(args, projectRoot)
    case "search_files":
      return searchFiles(args, projectRoot)
    default:
      return `Unknown tool: ${name}`
  }
}

function readFile(args: Record<string, unknown>, projectRoot: string): string {
  const relPath = String(args["path"] ?? "")
  if (!relPath) return "Error: path is required"

  try {
    const fullPath = safeResolve(projectRoot, relPath)
    const stat = statSync(fullPath)
    if (!stat.isFile()) {
      return `Error: ${relPath} is not a file`
    }
    if (stat.size > MAX_FILE_SIZE) {
      return `Error: file too large (${stat.size} bytes, max ${MAX_FILE_SIZE})`
    }
    const content = readFileSync(fullPath, "utf-8")
    const rel = relative(projectRoot, fullPath)
    return `--- ${rel} (${stat.size} bytes) ---\n${content}`
  } catch (e) {
    return `Error reading ${relPath}: ${e instanceof Error ? e.message : String(e)}`
  }
}

function listAllFiles(projectRoot: string): string {
  const results: string[] = []
  const root = realpathSync(resolve(projectRoot))
  collectFiles(root, "", results, root)
  return `--- 全部文件 (${results.length}) ---\n${results.sort().join("\n")}`
}

function collectFiles(dir: string, prefix: string, results: string[], projectRoot: string): void {
  let entries: readonly Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (isIgnored(entry.name)) continue
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name
    const fullPath = join(dir, entry.name)
    let realPath: string
    try {
      realPath = realpathSync(fullPath)
    } catch {
      continue
    }
    if (!isInsideRoot(projectRoot, realPath)) continue
    const realRelPath = realRelativePath(projectRoot, realPath)
    if (isIgnoredPath(realRelPath)) continue
    if (entry.isDirectory()) {
      collectFiles(realPath, relPath, results, projectRoot)
    } else if (entry.isFile()) {
      results.push(relPath)
    }
  }
}

function listDirectory(args: Record<string, unknown>, projectRoot: string): string {
  const relPath = String(args["path"] ?? ".")
  try {
    const fullPath = safeResolve(projectRoot, relPath)
    const entries = readdirSync(fullPath, { withFileTypes: true })
    const filtered = entries.filter((e) => !isIgnored(e.name))
    const formatted = filtered
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort()
      .join("\n")
    return `--- ${relPath || "."} ---\n${formatted}`
  } catch (e) {
    return `Error listing ${relPath}: ${e instanceof Error ? e.message : String(e)}`
  }
}

function searchFiles(args: Record<string, unknown>, projectRoot: string): string {
  const pattern = String(args["pattern"] ?? "")
  const searchPath = String(args["path"] ?? ".")
  if (!pattern) return "Error: pattern is required"

  try {
    const fullPath = safeResolve(projectRoot, searchPath)
    const stat = statSync(fullPath)
    const results: string[] = []
    if (stat.isDirectory()) {
      searchRecursive(fullPath, pattern, results, realpathSync(resolve(projectRoot)))
    } else if (stat.isFile()) {
      searchFile(fullPath, pattern, results, realpathSync(resolve(projectRoot)))
    }
    if (results.length === 0) {
      return `No files matching "${pattern}" found in ${searchPath}`
    }
    return results.slice(0, MAX_SEARCH_RESULTS).join("\n")
  } catch (e) {
    return `Error searching: ${e instanceof Error ? e.message : String(e)}`
  }
}

function searchFile(
  fullPath: string,
  pattern: string,
  results: string[],
  projectRoot: string,
): void {
  if (results.length >= MAX_SEARCH_RESULTS) return
  try {
    const realPath = realpathSync(fullPath)
    if (!isInsideRoot(projectRoot, realPath)) return
    const realRelPath = realRelativePath(projectRoot, realPath)
    if (isIgnoredPath(realRelPath)) return
    const stat = statSync(realPath)
    if (stat.size > MAX_FILE_SIZE || !stat.isFile()) return
    const content = readFileSync(realPath, "utf-8")
    if (content.includes(pattern)) {
      const rel = relative(projectRoot, realPath).split(sep).join("/")
      const lineNum = content.indexOf(pattern)
      const line = content.slice(0, lineNum).split("\n").length
      results.push(`${rel}:${line}`)
    }
  } catch {
    // skip unreadable files
  }
}

function searchRecursive(
  dir: string,
  pattern: string,
  results: string[],
  projectRoot: string,
): void {
  if (results.length >= MAX_SEARCH_RESULTS) return
  let entries: readonly Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (isIgnored(entry.name)) continue
    const fullPath = join(dir, entry.name)
    let realPath: string
    try {
      realPath = realpathSync(fullPath)
    } catch {
      continue
    }
    if (!isInsideRoot(projectRoot, realPath)) continue
    const realRelPath = realRelativePath(projectRoot, realPath)
    if (isIgnoredPath(realRelPath)) continue
    if (entry.isDirectory()) {
      searchRecursive(realPath, pattern, results, projectRoot)
    } else if (entry.isFile()) {
      searchFile(realPath, pattern, results, projectRoot)
    }
  }
}
