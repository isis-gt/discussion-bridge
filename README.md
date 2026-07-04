# discussion-bridge

A read-only peer deliberation layer for AI-assisted development.

`discussion-bridge` lets a main AI agent talk with an independent peer AI about a technical question. The peer can inspect the project directly when `projectRoot` is provided, then help build shared understanding, surface disagreements, raise new questions, and identify the next minimal action.

It is not a worker queue, reviewer pipeline, oracle, or replacement decision maker. It is a protocol for dialogue.

## Why this exists

AI-assisted development often turns into one model proposing a plan and then acting on its own summary. That can hide weak assumptions, missing context, or unresolved tradeoffs.

This project exists so the main agent can discuss the real problem with another AI that reads the code for itself. The goal is not to win an argument. The goal is to improve the process before action happens.

First-principles rules:

- Process over conclusion. A useful discussion can end with uncertainty if that uncertainty is real.
- Dialogue over delegation. The peer AI is there to think with the main agent, not to take over the task.
- Disagreement is a first-class outcome. A clear disagreement is better than a shallow consensus.
- Read-only peer by default. The peer can inspect allowed files, but it does not edit code or run the project.
- Decision support, not decision ownership. The main agent or user still owns the final choice.

## What this is

`discussion-bridge` is an MCP server that connects an AI agent such as GLM, Claude, GPT, or another MCP client to a second LLM provider.

A discussion has a topic, an opening statement, follow-up rounds, optional direct project reading, current discussion state, and a concluding decision memo.

Good outputs include:

- Consensus that both sides can defend.
- Disagreements that need user judgment or more evidence.
- New questions that were not visible in the opening statement.
- The next minimal action that reduces uncertainty without expanding scope.

The peer may take an adversarial stance when that helps, but adversarial review is only one possible stance. The primary identity is independent peer deliberation.

## What this is not

`discussion-bridge` is not:

- A worker agent that implements tasks.
- A code reviewer that produces a pass or fail verdict.
- An oracle that gives authoritative answers.
- A replacement for explore, librarian, review-work, security-review, or visual-qa workflows.
- A way to outsource ownership of product or engineering decisions.
- A claim of production maturity.

Those tools are useful when the goal is delegation, review, testing, or specialized investigation. `discussion-bridge` is useful when the goal is shared reasoning between peers.

## When to use

Use `discussion-bridge` when:

- A technical direction has tradeoffs that deserve debate.
- The main agent may be over-trusting its own summary.
- You want a peer to read the code directly before responding.
- You need to separate known facts, assumptions, disagreements, and open questions.
- The right answer may be “pause and ask a better question.”

Example topics:

- “Should session storage move from an in-memory map to Redis?”
- “Is this refactor smaller if we change the call graph or the data shape?”
- “What is the minimal safe action before touching this authentication path?”

## When not to use

Do not use `discussion-bridge` when:

- You only need file discovery or codebase mapping. Use explore or librarian instead.
- You need a formal post-implementation review. Use review-work instead.
- You need security research. Use security-review or security-research instead.
- You need visual verification. Use visual-qa instead.
- You already know the next small implementation step and no tradeoff needs discussion.
- You need the peer AI to write files, run commands, install dependencies, or own the decision.

## How it works

1. The main agent calls `discuss_start` with a topic, opening statement, and optional `projectRoot`.
2. If `projectRoot` is provided, the peer AI can read allowed project files through controlled file tools.
3. The peer responds from its own reading and reasoning, not only from the main agent’s summary.
4. The main agent continues the dialogue with `discuss_respond`.
5. The current discussion state can be checked with `discuss_state`.
6. The discussion ends with `discuss_conclude`, which asks for a decision memo and archives the discussion.

The concluding memo should preserve consensus, disagreements, open questions, the next minimal action, and any items that need user judgment.

## Quick start

### 1. Install

```bash
git clone <repo-url> discussion-bridge
cd discussion-bridge
pnpm install
pnpm build
```

### 2. Configure peer provider

discussion-bridge supports two API formats. Pick the one your LLM endpoint speaks.

**OpenAI-compatible** (most providers: OpenAI, DeepSeek, GLM, Volcengine ark, OpenRouter, etc.):

```bash
export OPPONENT_PROVIDER=<provider-name>       # deepseek | glm | volcengine | anthropic
export <PROVIDER>_API_KEY=your-key-here
export <PROVIDER>_MODEL=your-model             # optional
```

**Anthropic-compatible** (Anthropic Claude, or any endpoint exposing the Messages API):

```bash
export OPPONENT_PROVIDER=anthropic
export ANTHROPIC_API_KEY=your-key-here
export ANTHROPIC_BASE_URL=https://api.anthropic.com   # override for Anthropic-compatible gateways
export ANTHROPIC_MODEL=claude-sonnet-4-20250514       # optional
```

### 3. Connect to your MCP client

discussion-bridge is a standard MCP server — it works with **any MCP-compatible client**: opencode, Claude Desktop, Cursor, Cline, Continue, and others. The config shape varies slightly per client; the common parts are `command`, `args`, and `env`.

**opencode** (`~/.config/opencode/opencode.json`):

```json
{
  "mcp": {
    "discussion-bridge": {
      "type": "local",
      "command": ["node", "/path/to/discussion-bridge/dist/mcp/server.js"],
      "environment": {
        "OPPONENT_PROVIDER": "anthropic",
        "ANTHROPIC_API_KEY": "your-key-here",
        "ANTHROPIC_BASE_URL": "https://your-anthropic-compatible-endpoint",
        "ANTHROPIC_MODEL": "your-model"
      },
      "enabled": true,
      "timeout": 180000
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "discussion-bridge": {
      "command": "node",
      "args": ["/path/to/discussion-bridge/dist/mcp/server.js"],
      "env": {
        "OPPONENT_PROVIDER": "anthropic",
        "ANTHROPIC_API_KEY": "your-key-here"
      }
    }
  }
}
```

**Cursor / Cline / Continue** — use the same `command` + `args` + `env` shape, consult each client's MCP config docs for the exact file location.

## For the main agent

The main agent does not need a human to fill in the form. When a user says something like "let's discuss this deeper", "challenge my plan", or "help me think", the main agent should call `discuss_start` itself and pick the mode from the signal in the user's message:

- `peer` (default) — normal technical discussion, the agent already has a judgment and wants it examined by a peer. Signals: "what do you think of this", "let's discuss", "help me look at this".
- `socratic` — the user's goal or requirement is not defined yet, or the agent notices it jumped to a solution too early. Signals: "I want to build X", "I'm wondering whether", "something feels off".
- `adversarial` — a concrete plan already exists and the user wants failure modes probed. Signals: "stress test this", "find holes", "does this plan have a hard flaw".

Do not call discussion-bridge for single-file fixes, known bug fixes, pure lookups, or typos.

After `discuss_start` returns a `sessionId`, read the peer's first response and the `state`. Decide per round: call `discuss_respond` to continue, `discuss_state` to check progress without a new round, or `discuss_conclude` when the disagreement is resolved or clearly needs the user. The peer may suggest a mode change or a conclude; that is a suggestion, the main agent still decides.


## Tools

Four MCP tools are available. Each tool description tells the main agent when to call it; the summaries below are for human readers.

### `discuss_start`

Start a peer discussion. Provide a topic, the main agent’s opening statement, and optionally a `projectRoot` path so the peer can inspect the project directly.

```text
topic: "Should we use Redis for session storage?"
opening: "I think we should migrate from in-memory Map to Redis because..."
projectRoot: "/path/to/your/project"
mode: "peer" | "socratic" | "adversarial"   # optional, defaults to "peer"
```

Available modes:

- `peer`: default same-level deliberation for normal technical discussion.
- `socratic`: reconstruct unclear requirements or premature solution framing.
- `adversarial`: pressure-test an already concrete plan for decision-changing failure modes.

Returns a `sessionId`, the first peer response, round metadata, and current state.

### `discuss_respond`

Continue the discussion. Each call adds one main-agent response and one peer reply. Sessions have a maximum round count so the dialogue converges instead of drifting.

```text
sessionId: "from discuss_start response"
response: "You're right about the complexity, but..."
```

Returns the peer response, current round metadata, and updated state.

### `discuss_state`

View the current discussion state without calling the peer AI, reading files, or writing an archive.

```text
sessionId: "from discuss_start response"
```

Returns the in-memory state for the discussion, including round information and decision-memo fields.

### `discuss_conclude`

End the discussion and request a structured decision memo.

```text
sessionId: "from discuss_start response"
```

The memo should describe consensus, disagreements, open questions, next minimal action, and items that require user judgment. `discuss_conclude` does not expose file tools to the peer; it only compresses the prior discussion into a decision memo. The full discussion is archived to `.discussion-logs/` in the project root when available.

## Security

- Sensitive files are blocked: `.env*`, `*.pem`, `*.key`, `credentials*`, and `secrets/` cannot be read by the peer.
- Path traversal is blocked so the peer cannot read outside `projectRoot`.
- Files over 50KB are not readable.
- The peer has read-only file access through the MCP tool boundary.
- `discuss_state` only reads in-memory discussion state. It does not call the peer, read files, or write archives.
- `discuss_conclude` does not expose file tools to the peer. It only compresses prior discussion into a decision memo before archiving.
- Discussion archives are written to `.discussion-logs/`, which is gitignored by default.
- Do not put real API keys in committed config files. Use local environment variables or private client configuration.

## Known limitations

- **Session is in-memory only.** Discussion sessions live in the MCP server process memory. As long as the MCP client keeps the server subprocess alive, sessions persist across tool calls within the same session. But if the server process restarts, crashes, or the client disconnects, all active sessions are lost. There is no crash recovery or cross-restart persistence yet. Concluded discussions are still archived to `.discussion-logs/`.
- **`discuss_state` exposes only mechanical progress.** It returns round count, remaining rounds, mode, raw message history, and whether to conclude. It does not produce structured consensus/disagreement/open-question fields — those only appear in the `discuss_conclude` decision memo.
- **No mid-session mode switching.** The mode is chosen at `discuss_start` and persists. The peer may suggest a different mode, but switching requires starting a new session.
- **Provider scope.** Two API formats are supported: OpenAI-compatible (Chat Completions) and Anthropic-compatible (Messages API). Google Gemini's native API is not yet supported (use an OpenAI-compatible Gemini gateway if needed).

## Requirements

- Node.js >= 20
- pnpm
- An API key for an OpenAI-compatible or Anthropic-compatible LLM endpoint
- Any MCP-compatible client (opencode, Claude Desktop, Cursor, Cline, Continue, etc.)

## Development

```bash
pnpm install
pnpm build          # compile TypeScript
pnpm typecheck      # type-check without emitting
pnpm lint           # run biome linter
pnpm lint:fix       # auto-fix lint issues
pnpm test           # run vitest
pnpm mcp            # run MCP server directly
```

## Adding a provider

discussion-bridge ships with two provider formats. Each is a config-table entry plus a factory function.

**OpenAI-compatible** — add in `src/providers/openai-compatible.ts`:

```typescript
const PROVIDER_CONFIGS = {
  // existing entries...
  yourprovider: { factory: yourProvider, apiKeyEnv: "YOUR_API_KEY", defaultModel: "your-model" },
}
```

**Anthropic-compatible** — already handled by the `anthropic` entry. To point at a different Anthropic-compatible gateway, set `ANTHROPIC_BASE_URL` instead of adding code.

No abstraction layer beyond the `Provider` interface, no registry — just a config table entry and a factory function.

## License

MIT
