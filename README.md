# discussion-bridge

AI-to-AI technical discussion bridge — let two different LLMs discuss and challenge each other on technical decisions.

## What it does

An MCP (Model Context Protocol) server that lets an AI agent (e.g., GLM, Claude, GPT) start a structured technical discussion with another LLM (the "opponent"). The opponent reads your project's real source code via file tools, then challenges your proposals based on facts — not on your description.

**Key design**: the opponent reads your code itself. It doesn't rely on the main agent's summary. This prevents the main agent from selectively hiding issues through biased descriptions.

## Quick start

### 1. Install

```bash
git clone <repo-url> discussion-bridge
cd discussion-bridge
pnpm install
pnpm build
```

### 2. Configure opponent provider

Choose which LLM acts as the opponent. Set environment variables:

**DeepSeek** (default):

```bash
export OPPONENT_PROVIDER=deepseek
export DEEPSEEK_API_KEY=your-key-here
export DEEPSEEK_MODEL=deepseek-chat   # optional, defaults to deepseek-chat
```

**GLM** (Zhipu):

```bash
export OPPONENT_PROVIDER=glm
export GLM_API_KEY=your-key-here
export GLM_MODEL=glm-4-flash          # optional, defaults to glm-4-flash
```

### 3. Connect to your MCP client

Add to your MCP client config (e.g., `~/.config/opencode/opencode.json`):

```json
{
  "mcp": {
    "discussion-bridge": {
      "type": "local",
      "command": ["node", "/path/to/discussion-bridge/dist/mcp/server.js"],
      "environment": {
        "OPPONENT_PROVIDER": "deepseek",
        "DEEPSEEK_API_KEY": "your-key-here",
        "DEEPSEEK_MODEL": "deepseek-chat"
      },
      "enabled": true,
      "timeout": 180000
    }
  }
}
```

## How to use

Three MCP tools are available:

### `discuss_start`

Start a discussion. Provide a topic, your opening statement, and optionally a `projectRoot` path so the opponent can read your code.

```
topic: "Should we use Redis for session storage?"
opening: "I think we should migrate from in-memory Map to Redis because..."
projectRoot: "/path/to/your/project"
```

The opponent will autonomously read your project files, then respond with its review. Returns a `sessionId` for continuing the discussion.

### `discuss_respond`

Continue the discussion. Each call = one round (your response + opponent's reply). Max 6 rounds per session.

```
sessionId: "from discuss_start response"
response: "You're right about the complexity, but..."
```

### `discuss_conclude`

End the discussion and get a structured summary: problems found, resolved issues, remaining disagreements, suggestions, and untouched risks. The full discussion is archived to `.discussion-logs/` in your project root.

```
sessionId: "from discuss_start response"
```

## Security

- **Sensitive files are blocked**: `.env*`, `*.pem`, `*.key`, `credentials*`, `secrets/` cannot be read by the opponent
- **Path traversal protection**: the opponent cannot read files outside `projectRoot`
- **File size limit**: files over 50KB are not readable
- **Discussion archives are gitignored**: `.discussion-logs/` is in `.gitignore` by default

## Requirements

- Node.js >= 20
- An OpenAI-compatible API key (DeepSeek or GLM by default)
- An MCP client (e.g., [opencode](https://github.com/sst/opencode), Claude Desktop)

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

## Adding a new opponent provider

If your LLM has an OpenAI-compatible API, add it in `src/providers/openai-compatible.ts`:

1. Write a factory function (like `deepseekProvider`)
2. Add an entry to `PROVIDER_CONFIGS`

```typescript
const PROVIDER_CONFIGS = {
  deepseek: { factory: deepseekProvider, apiKeyEnv: "DEEPSEEK_API_KEY", defaultModel: "deepseek-chat" },
  glm: { factory: glmProvider, apiKeyEnv: "GLM_API_KEY", defaultModel: "glm-4-flash" },
  yourprovider: { factory: yourProvider, apiKeyEnv: "YOUR_API_KEY", defaultModel: "your-model" },
}
```

No abstraction layer, no registry — just a config table entry and a factory function.

## License

MIT
