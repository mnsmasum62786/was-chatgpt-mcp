# Changelog

## 1.0.0 — 2026-12-17

### New Features
- **Initial release of `was-chatgpt-mcp`** — shareable OpenAI / ChatGPT / Codex MCP server powered by your ChatGPT subscription via Codex CLI (zero API key required, with full OpenAI API key fallback).
- **Interactive & headless CLI setup (`auth`, `status`, `logout`, `help`)** — auto-discovers Codex CLI across macOS, Windows, Linux, ChatGPT Desktop app bundles, OpenBot runtimes, and VS Code / Cursor / Windsurf extensions, or installs `@openai/codex` on demand. Supports browser OAuth, `--device-auth` (SSH/WSL/headless), `--api-key`, and `--yes`.
- **`chatgpt_chat`** — query GPT subscription models (`gpt-6-luna`, `gpt-5.6-luna`, etc.) with configurable reasoning effort (`low`, `medium`, `high`, `xhigh`) and optional thread persistence.
- **`chatgpt_generate_image`** — native raster bitmap image generation (`image_gen`) supporting aspect ratios, styles, true transparent PNG alpha channels, reference images, automatic copying to `outputPath`, and optional inline base64 MCP image blocks.
- **`chatgpt_edit_image`** — multimodal raster image editing (`view_image` + `image_gen`) with visual invariant preservation, multi-image compositing, and transparent background output.
- **`chatgpt_analyze_image`** — multimodal vision inspection, OCR text extraction, chart reading, and UI/UX review across local images.
- **`chatgpt_web_search`** — live web research via built-in ChatGPT/Codex web search with inline URL citations.
- **`chatgpt_structured_output`** — strict JSON Schema-enforced (`--output-schema`) generation and multimodal extraction.
- **`chatgpt_code_task`** — delegate sandboxed (`read-only` or `workspace-write`) coding, debugging, and architectural analysis tasks to Codex.
- **`chatgpt_code_review`** — run `codex exec review` against uncommitted changes, base branches, or specific commits.
- **`chatgpt_resume_thread`** — multi-turn continuation for chat, coding, and iterative image refinement threads (`threadId` or `--last`).
- **`chatgpt_list_models` & `chatgpt_account_status`** — inspect entitled subscription models from `$CODEX_HOME/models_cache.json` and sanitized JWT account/plan metadata without exposing raw tokens.
- **`chatgpt_universal_api`** — universal escape hatch supporting arbitrary `codex exec` CLI options (`mode: "cli"`) and direct streaming HTTP/SSE Responses API calls to `https://chatgpt.com/backend-api/codex/responses` with automatic OAuth token refresh (`mode: "responses_http"`).
