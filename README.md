# ChatGPT / Codex MCP (`was-chatgpt-mcp`)

Use your **ChatGPT subscription account** (Plus, Pro, Team, Enterprise, or Go — **no OpenAI API key billing required**) inside Claude Desktop, Cursor, Google Antigravity, Windsurf, VS Code, or any MCP client. Exposes **12 production tools** for flagship GPT reasoning models, native raster image generation & editing (`image_gen`), multimodal vision/OCR, live web search, strict structured JSON outputs, and sandboxed Codex coding & Git code review. Built by **Web Analytics Solution**.

## Prerequisites

| | Required | How to install |
|---|---|---|
| **Node.js 18+** | running `npx` | Mac: `brew install node` · Windows: https://nodejs.org · Linux: `apt install nodejs npm` |
| **Git** | letting `npx` clone from GitHub | Mac: `brew install git` (or first `git --version` triggers Xcode tools) · Windows: https://git-scm.com · Linux: `apt install git` |
| **Codex CLI** | ChatGPT OAuth & execution engine | `npm install -g @openai/codex` (or bundled with ChatGPT Desktop app; auto-installed during `auth`) |
| **ChatGPT Account** | subscription authentication (no API key needed) | [chatgpt.com](https://chatgpt.com/) (Plus, Pro, Team, Enterprise, or Go) |

---

## Quick start — 3 steps

### Step 1 — Ensure Codex CLI or ChatGPT Desktop is available
If you already have the **ChatGPT Desktop app**, **Codex CLI**, or the **OpenAI VS Code / Cursor extension** installed, `was-chatgpt-mcp` automatically discovers the `codex` binary and reuses your existing ChatGPT sign-in (`~/.codex/auth.json`). Otherwise, the `auth` wizard can install `@openai/codex` globally for you in one click.

### Step 2 — Connect your ChatGPT account
Run the interactive setup command once in your terminal:

```bash
npx -y github:mnsmasum62786/was-chatgpt-mcp auth
```

- **Already signed in to Codex / ChatGPT Desktop?** Confirm immediately (or pass `--yes` for zero-prompt setup).
- **Fresh sign-in?** Opens your browser to sign in with your ChatGPT account via official Codex PKCE OAuth.
- **Headless / SSH / WSL / Docker?** Use device-code authentication:
  ```bash
  npx -y github:mnsmasum62786/was-chatgpt-mcp auth --device-auth
  ```
- **Prefer an OpenAI Platform API key (`sk-...`)?**
  ```bash
  npx -y github:mnsmasum62786/was-chatgpt-mcp auth --api-key
  ```

Sanitized workspace metadata is saved locally at `~/.was-chatgpt-mcp/config.json` (mode `0600`), while OAuth tokens remain securely managed and auto-rotated by Codex in `~/.codex/auth.json` (mode `0600`) — **never** inside your AI client's config JSON.

### Step 3 — Add to your AI client

Paste these 4 lines into your MCP client configuration:

```json
{
  "mcpServers": {
    "ChatGPT MCP": {
      "command": "npx",
      "args": ["-y", "github:mnsmasum62786/was-chatgpt-mcp"]
    }
  }
}
```

Common client config file locations:
- **Claude Desktop (macOS):** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Claude Desktop (Windows):** `%APPDATA%\Claude\claude_desktop_config.json`
- **Cursor:** `~/.cursor/mcp.json`
- **Google Antigravity:** `~/.gemini/antigravity/mcp_config.json`
- **Claude Code CLI:** `claude mcp add "ChatGPT MCP" -- npx -y github:mnsmasum62786/was-chatgpt-mcp`

---

## What you can ask the AI

- **Flagship GPT Reasoning:** *"Ask ChatGPT with `high` reasoning effort to review this system architecture for distributed lock edge cases."*
- **Native Raster Image Generation:** *"Use ChatGPT to generate a 16:9 hero banner for a fintech analytics dashboard in editorial glassmorphism style and save it to `./public/hero.png`."*
- **Transparent PNG Logos & Icons:** *"Generate a minimalist 3D isometric rocket icon with a true transparent background and save it to `./assets/rocket-icon.png`."*
- **Image Editing & Invariant Preservation:** *"Edit `./assets/product-shot.png` with ChatGPT to replace the studio backdrop with a warm wooden desk at golden hour while keeping the bottle label and typography unchanged."*
- **Iterative Multi-Turn Image Refinement:** *"Resume that ChatGPT image thread and make the accent lighting slightly cooler cyan, saving the updated file to `./assets/product-shot-v2.png`."*
- **Vision & OCR Inspection:** *"Have ChatGPT analyze `./screenshots/checkout-mobile.png` and `./screenshots/checkout-desktop.png` for UI layout bugs and contrast issues."*
- **Live Web Research:** *"Use ChatGPT web search to find the latest Model Context Protocol specification updates and cite official URLs."*
- **Strict Structured Data Extraction:** *"Extract every line item, tax amount, and vendor detail from `./receipt.jpg` using `chatgpt_structured_output` with a strict JSON Schema."*
- **Git Diff & PR Code Review:** *"Run `chatgpt_code_review` on my uncommitted changes in `/path/to/repo` focusing on security and Windows compatibility."*

---

## All tools (12 total)

| Category | Tool | Description |
|---|---|---|
| **Chat & Reasoning** | `chatgpt_chat` | Query GPT models (`gpt-6-luna`, `gpt-5.6-luna`, etc.) with `low`/`medium`/`high`/`xhigh` reasoning effort and optional thread persistence. |
| **Chat & Reasoning** | `chatgpt_resume_thread` | Continue any persisted chat, coding, or image generation thread by `threadId` or `useLast: true`. |
| **Image Generation & Editing** | `chatgpt_generate_image` | Generate genuine raster bitmap images via ChatGPT's native `image_gen` tool with aspect ratio, style, transparent PNG alpha, reference images, `outputPath` saving, and optional base64 output. |
| **Image Generation & Editing** | `chatgpt_edit_image` | Edit, restyle, composite, or remove backgrounds from local images via `view_image` + `image_gen` while preserving specified invariants. |
| **Vision & Multimodal** | `chatgpt_analyze_image` | Multimodal vision analysis, OCR text extraction, chart reading, and UI review across one or more local images. |
| **Live Research** | `chatgpt_web_search` | Live web search through ChatGPT/Codex with synthesized answers, inline URL citations, and executed search metadata. |
| **Structured Data** | `chatgpt_structured_output` | Enforce a strict JSON Schema (`--output-schema`) for guaranteed machine-parseable JSON generation or multimodal document extraction. |
| **Coding & Review** | `chatgpt_code_task` | Run the Codex agent in `workingDirectory` under `read-only` or `workspace-write` sandboxing. |
| **Coding & Review** | `chatgpt_code_review` | Run `codex exec review` on `--uncommitted` changes, `--base <branch>`, or `--commit <sha>`. |
| **Discovery & Account** | `chatgpt_list_models` | List entitled GPT/Codex models from `$CODEX_HOME/models_cache.json` with reasoning levels and context windows. |
| **Discovery & Account** | `chatgpt_account_status` | Inspect sanitized ChatGPT account email, subscription plan (`plus`, `pro`, `team`, `go`), token expiry, Codex binary version, and active model. |
| **Escape Hatch** | `chatgpt_universal_api` | Invoke arbitrary `codex exec` CLI flags (`mode: "cli"`) or call `https://chatgpt.com/backend-api/codex/responses` / OpenAI v1 directly over SSE with auto-refreshed OAuth tokens (`mode: "responses_http"`). |

---

## CLI commands

- `npx -y github:mnsmasum62786/was-chatgpt-mcp` — Start the MCP server over stdio.
- `npx -y github:mnsmasum62786/was-chatgpt-mcp auth` — Interactive ChatGPT / Codex sign-in (`--yes`, `--device-auth`, `--api-key`, `--install-cli`).
- `npx -y github:mnsmasum62786/was-chatgpt-mcp status` — Display saved config path, discovered Codex binary/version, active model, and sanitized subscription status.
- `npx -y github:mnsmasum62786/was-chatgpt-mcp logout` — Remove `~/.was-chatgpt-mcp/config.json` (preserves `~/.codex/auth.json` so ChatGPT Desktop isn't unexpectedly signed out).
- `npx -y github:mnsmasum62786/was-chatgpt-mcp help` — Print CLI usage and environment variable overrides.

---

## Multi-account setup

Environment variables override `~/.was-chatgpt-mcp/config.json`, allowing you to run multiple isolated ChatGPT accounts (for example, a Personal Plus/Pro account and a Work Team/Enterprise account) side by side in the same AI client:

1. Authenticate a separate `CODEX_HOME` directory once:
   ```bash
   CODEX_HOME=~/.codex-work npx -y github:mnsmasum62786/was-chatgpt-mcp auth
   ```
2. Add two entries in your MCP client config:
   ```json
   {
     "mcpServers": {
       "ChatGPT Personal MCP": {
         "command": "npx",
         "args": ["-y", "github:mnsmasum62786/was-chatgpt-mcp"],
         "env": {
           "CODEX_HOME": "/Users/you/.codex",
           "CHATGPT_MODEL": "gpt-6-luna"
         }
       },
       "ChatGPT Work MCP": {
         "command": "npx",
         "args": ["-y", "github:mnsmasum62786/was-chatgpt-mcp"],
         "env": {
           "CODEX_HOME": "/Users/you/.codex-work"
         }
       }
     }
   }
   ```

Supported environment variable overrides: `CODEX_HOME`, `CODEX_BIN`, `CHATGPT_MODEL`, `CODEX_MODEL`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`.

---

## Security & Windows architecture notes

For easy security auditing:
- **Zero plain-text tokens in MCP client configs:** `~/.was-chatgpt-mcp` is created with `0o700` permissions and `config.json` is written at `0o600`. Raw JWTs (`access_token`, `refresh_token`, `id_token`) are never copied out of `$CODEX_HOME/auth.json` or returned by `status` / `chatgpt_account_status`.
- **Windows Node 24+ ESM loader safety:** Every dynamic `import()` in `cli.js` is wrapped with `pathToFileURL(join(__dirname, '...')).href` so Windows drive-letter paths (`C:\...`) never trigger `ERR_UNSUPPORTED_ESM_URL_SCHEME`.
- **Windows browser opener safety:** `openBrowser()` in `auth.js` uses `rundll32.exe url.dll,FileProtocolHandler` with `child.on('error', ...)` and `child.unref()` (avoiding broken `explorer.exe` spawn behavior and `cmd /c start` `&`-truncation bugs), and `.cmd`/`.bat` shims on Windows spawn safely.

---

## Troubleshooting

1. **`ChatGPT / Codex MCP — not configured yet`**
   Run `npx -y github:mnsmasum62786/was-chatgpt-mcp auth` in your terminal once to link your ChatGPT login.
2. **`Codex CLI binary not found`**
   Install the official Codex CLI globally via `npm install -g @openai/codex` (or run `npx -y github:mnsmasum62786/was-chatgpt-mcp auth --install-cli`), or point `CODEX_BIN` at your custom binary path.
3. **Headless Linux / SSH / WSL browser doesn't open during `auth`**
   Run `npx -y github:mnsmasum62786/was-chatgpt-mcp auth --device-auth` and approve the one-time code from any browser on your phone or laptop.
4. **Windows PowerShell: `npx.ps1 cannot be loaded because running scripts is disabled on this system`**
   Run once in PowerShell:
   ```powershell
   Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
   ```
5. **Windows `npx` serves a cached older version after an update**
   Clear the local npm/npx cache in PowerShell:
   ```powershell
   Remove-Item -Recurse -Force "$env:LOCALAPPDATA\npm-cache" -ErrorAction SilentlyContinue
   npm cache clean --force
   ```

---

## License

MIT © 2026 [Web Analytics Solution](https://github.com/mnsmasum62786/was-chatgpt-mcp)
