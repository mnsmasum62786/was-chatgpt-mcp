#!/usr/bin/env node

import {
  existsSync,
  readFileSync,
  mkdirSync,
  copyFileSync,
  statSync,
} from 'node:fs';
import { dirname, extname, basename, join, resolve } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  CONFIG_FILE,
  getCodexHome,
  discoverCodexBinary,
  readCodexAuthInfo,
} from './config.js';
import {
  getCliVersion,
  listAvailableModels,
  resolveDefaultModel,
  discoverGeneratedImages,
  runCodexExec,
  callDirectResponsesApi,
} from './codex-client.js';

// Load saved metadata config (env vars always take precedence)
let saved = null;
try {
  if (existsSync(CONFIG_FILE)) {
    saved = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
  }
} catch {}

const CODEX_HOME = getCodexHome(saved);
const discoveredBin = discoverCodexBinary(saved);
const startupAuth = readCodexAuthInfo(CODEX_HOME);

if (!saved && !startupAuth.authenticated && !process.env.OPENAI_API_KEY) {
  console.error(
    'ChatGPT / Codex MCP — not configured yet.\n\n' +
      'Run:  npx -y github:mnsmasum62786/was-chatgpt-mcp auth\n'
  );
  process.exit(1);
}

function getRuntimeContext() {
  let currentSaved = saved;
  try {
    if (existsSync(CONFIG_FILE)) {
      currentSaved = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
    }
  } catch {}
  const codexHome = getCodexHome(currentSaved);
  const binInfo = discoverCodexBinary(currentSaved) || discoveredBin;
  const codexBin = binInfo?.bin || null;
  const defaultModel = resolveDefaultModel(codexHome, currentSaved);
  return { saved: currentSaved, codexHome, codexBin, defaultModel };
}

function mimeTypeFromPath(filePath) {
  const ext = extname(filePath || '').toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

function copyGeneratedImagesToDestination(generatedImages, outputPath) {
  if (!outputPath || !Array.isArray(generatedImages) || generatedImages.length === 0) {
    return [];
  }
  const resolvedOut = resolve(outputPath);
  mkdirSync(dirname(resolvedOut), { recursive: true });

  const ext = extname(resolvedOut) || extname(generatedImages[0].path) || '.png';
  const baseNoExt = extname(resolvedOut)
    ? resolvedOut.slice(0, -extname(resolvedOut).length)
    : resolvedOut;

  const savedPaths = [];
  generatedImages.forEach((img, index) => {
    const dest = index === 0 ? `${baseNoExt}${ext}` : `${baseNoExt}-${index + 1}${ext}`;
    copyFileSync(img.path, dest);
    savedPaths.push(dest);
  });
  return savedPaths;
}

// Universal response wrapper — enforces 60 KB max on text to protect AI context window
function asTextResult(data, extraContent = []) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  const MAX = 60000;
  const textBlock =
    text.length > MAX
      ? {
          type: 'text',
          text:
            text.slice(0, MAX) +
            `\n\n... [truncated ${text.length - MAX} chars; narrow your query]`,
        }
      : { type: 'text', text };
  return { content: [textBlock, ...extraContent] };
}

// Redact any accidental JWTs, OpenAI API keys, or OAuth token fields from error payloads
function redactSecrets(str) {
  if (typeof str !== 'string' || !str) return str;
  return str
    .replace(
      /("?(?:access_token|refresh_token|id_token|OPENAI_API_KEY)"?\s*:\s*")([^"]+)(")/gi,
      '$1[REDACTED]$3'
    )
    .replace(/eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, '[REDACTED_JWT]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]');
}

// Vendor-specific error decoder — never produces "[object Object]" and never leaks tokens
function asError(err) {
  const rawMessage =
    typeof err?.message === 'string' && err.message !== '[object Object]'
      ? err.message
      : err?.body?.error?.message ||
        (Array.isArray(err?.body?.errors) && err.body.errors[0]) ||
        String(err?.name || 'Unknown ChatGPT / Codex error');

  const formatted = JSON.stringify(
    {
      message: rawMessage,
      status: err?.status ?? null,
      exit_code: err?.exitCode ?? err?.body?.exitCode ?? null,
      vendor_code: err?.body?.error?.code ?? null,
      vendor_class: err?.body?.error?.type ?? null,
      request_id: err?.body?.error?.request_id || err?.body?.request_id || null,
      stderr: err?.body?.stderr ?? null,
      raw: err?.body ?? null,
    },
    null,
    2
  );

  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: 'ChatGPT / Codex MCP error:\n' + redactSecrets(formatted),
      },
    ],
  };
}

const REASONING_ENUM = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const ASPECT_RATIO_ENUM = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'];

const tools = [
  {
    name: 'chatgpt_chat',
    description:
      'Send a prompt to ChatGPT / GPT models using your authenticated ChatGPT subscription via Codex CLI. Supports reasoning effort levels (low, medium, high, xhigh) and optional session persistence for multi-turn follow-ups.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'The user prompt, question, or task to send to ChatGPT.',
        },
        systemInstructions: {
          type: 'string',
          description: 'Optional system/developer persona or formatting instructions prepended to the prompt.',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override (e.g. "gpt-6-luna", "gpt-5.6-luna"). Defaults to active subscription flagship model.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort level: "low", "medium", "high", or "xhigh".',
        },
        persistSession: {
          type: 'boolean',
          default: false,
          description: 'Set true to persist the thread on disk so it can be continued later via chatgpt_resume_thread.',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 240,
          description: 'Execution timeout in seconds (default: 240).',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'chatgpt_generate_image',
    description:
      'Generate genuine raster bitmap images (PNG/WebP/JPEG) using ChatGPT native image generation (image_gen) via your ChatGPT subscription. Supports aspect ratios, artistic styles, transparent alpha backgrounds, reference images, saving directly to outputPath, and optional base64 MCP image blocks.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Detailed visual description of the image to generate.',
        },
        outputPath: {
          type: 'string',
          description: 'Optional destination file path where the generated PNG image should be saved (e.g. "/path/to/hero-banner.png").',
        },
        aspectRatio: {
          type: 'string',
          enum: ASPECT_RATIO_ENUM,
          description: 'Desired image aspect ratio: "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", or "2:3".',
        },
        style: {
          type: 'string',
          description: 'Optional visual style direction (e.g. "photorealistic editorial", "flat minimalist vector-style raster", "3D studio render").',
        },
        transparentBackground: {
          type: 'boolean',
          default: false,
          description: 'Set true to generate a PNG with genuine alpha-channel transparency (ideal for logos, icons, stickers, cutouts).',
        },
        referenceImages: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional array of local image file paths to attach as style/subject/brand references.',
        },
        includeBase64: {
          type: 'boolean',
          default: false,
          description: 'Set true to also return the generated image inline as an MCP base64 image content block.',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort override.',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 300,
          description: 'Execution timeout in seconds (default: 300).',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'chatgpt_edit_image',
    description:
      'Edit, composite, restyle, or remove backgrounds from an existing local image using ChatGPT native multimodal image editing (view_image + image_gen). Preserves specified visual invariants and saves the edited raster image.',
    inputSchema: {
      type: 'object',
      properties: {
        imagePath: {
          type: 'string',
          description: 'Local file path to the primary source image to edit.',
        },
        prompt: {
          type: 'string',
          description: 'Exact instructions describing how to modify the source image.',
        },
        outputPath: {
          type: 'string',
          description: 'Optional destination file path to save the edited image (e.g. "/path/to/edited.png").',
        },
        additionalImages: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional additional reference/logo/composite image file paths.',
        },
        preserveInvariants: {
          type: 'string',
          description: 'Optional explicit elements that MUST remain unchanged (e.g. "keep face identity, product geometry, and brand wordmark intact").',
        },
        transparentBackground: {
          type: 'boolean',
          default: false,
          description: 'Set true if the edited output should have a genuine transparent PNG alpha background.',
        },
        aspectRatio: {
          type: 'string',
          enum: ASPECT_RATIO_ENUM,
          description: 'Optional target aspect ratio for the edited image.',
        },
        includeBase64: {
          type: 'boolean',
          default: false,
          description: 'Set true to also return the edited image inline as an MCP base64 image content block.',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort override.',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 300,
          description: 'Execution timeout in seconds (default: 300).',
        },
      },
      required: ['imagePath', 'prompt'],
    },
  },
  {
    name: 'chatgpt_analyze_image',
    description:
      'Perform multimodal vision analysis, OCR text extraction, UI/UX design critique, chart reading, or visual comparison across one or more local image files.',
    inputSchema: {
      type: 'object',
      properties: {
        imagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of one or more local image file paths (.png, .jpg, .jpeg, .webp) to inspect.',
        },
        prompt: {
          type: 'string',
          description: 'Question or analysis instructions for the attached images. Defaults to a comprehensive visual & text breakdown.',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort level.',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 240,
          description: 'Execution timeout in seconds (default: 240).',
        },
      },
      required: ['imagePaths'],
    },
  },
  {
    name: 'chatgpt_web_search',
    description:
      'Run live web search research through ChatGPT / Codex built-in web search and return synthesized findings with inline URL citations and executed search queries.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search topic, research question, or live documentation query.',
        },
        instructions: {
          type: 'string',
          description: 'Optional formatting or depth instructions (e.g. "Return a comparison table with pricing and official links").',
        },
        domainFilter: {
          type: 'string',
          description: 'Optional preferred domain(s) to prioritize (e.g. "developers.openai.com").',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort level.',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 240,
          description: 'Execution timeout in seconds (default: 240).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'chatgpt_structured_output',
    description:
      'Generate schema-validated structured JSON output matching a strict JSON Schema (--output-schema). Supports optional image attachments for structured OCR/document extraction.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Prompt describing the data to extract, classify, or generate.',
        },
        jsonSchema: {
          type: 'object',
          description: 'Valid JSON Schema object describing the required shape of the final JSON output.',
        },
        imagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional local image paths for structured visual/receipt/screenshot extraction.',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort level.',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 240,
          description: 'Execution timeout in seconds (default: 240).',
        },
      },
      required: ['prompt', 'jsonSchema'],
    },
  },
  {
    name: 'chatgpt_code_task',
    description:
      'Delegate a codebase investigation, architecture audit, debugging session, or sandboxed file edit task to the Codex agent in a specified workingDirectory.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Detailed coding, investigation, or refactoring task instructions.',
        },
        workingDirectory: {
          type: 'string',
          description: 'Workspace directory path for Codex to inspect or modify (defaults to current working directory).',
        },
        sandbox: {
          type: 'string',
          enum: ['read-only', 'workspace-write'],
          default: 'read-only',
          description: 'Execution sandbox policy: "read-only" (safe analysis/audit) or "workspace-write" (allow file edits/tests in workspace).',
        },
        imagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional screenshots or UI design mockups to attach.',
        },
        persistSession: {
          type: 'boolean',
          default: false,
          description: 'Set true to persist the session thread for follow-ups via chatgpt_resume_thread.',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort level (e.g. "high" or "xhigh" for complex architecture/debugging).',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 300,
          description: 'Execution timeout in seconds (default: 300).',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'chatgpt_code_review',
    description:
      'Run a dedicated Git code review using `codex exec review` on uncommitted working-tree changes, against a base branch, or for a specific commit SHA.',
    inputSchema: {
      type: 'object',
      properties: {
        workingDirectory: {
          type: 'string',
          description: 'Path to the Git repository to review.',
        },
        uncommitted: {
          type: 'boolean',
          default: true,
          description: 'Review staged, unstaged, and untracked changes (--uncommitted). Used by default unless baseBranch or commitSha is specified.',
        },
        baseBranch: {
          type: 'string',
          description: 'Optional base branch name to diff against (e.g. "main" or "origin/main").',
        },
        commitSha: {
          type: 'string',
          description: 'Optional specific Git commit SHA to review.',
        },
        customInstructions: {
          type: 'string',
          description: 'Optional custom review focus instructions (e.g. "Focus on security regressions, race conditions, and Windows path handling").',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort level.',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 300,
          description: 'Execution timeout in seconds (default: 300).',
        },
      },
    },
  },
  {
    name: 'chatgpt_resume_thread',
    description:
      'Continue a previous persisted ChatGPT / Codex thread (from chatgpt_chat, chatgpt_generate_image, chatgpt_edit_image, or chatgpt_code_task) by threadId or --last. Automatically detects newly generated images in multi-turn image refinement sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Follow-up message or refinement instructions for the existing thread.',
        },
        threadId: {
          type: 'string',
          description: 'UUID of the thread to resume. Omit and set useLast=true to resume the most recent thread.',
        },
        useLast: {
          type: 'boolean',
          default: false,
          description: 'Set true to resume the most recent persisted session (--last) when threadId is omitted.',
        },
        imagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional new image files to attach to this follow-up turn.',
        },
        outputPath: {
          type: 'string',
          description: 'Optional file path to copy any newly generated image produced during this resumed turn.',
        },
        includeBase64: {
          type: 'boolean',
          default: false,
          description: 'Set true to include any newly generated image inline as a base64 MCP image block.',
        },
        sandbox: {
          type: 'string',
          enum: ['read-only', 'workspace-write'],
          default: 'read-only',
          description: 'Sandbox mode for the resumed turn.',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort override.',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 240,
          description: 'Execution timeout in seconds (default: 240).',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'chatgpt_list_models',
    description:
      'List all GPT / Codex models entitled on your authenticated ChatGPT subscription from $CODEX_HOME/models_cache.json, including supported reasoning levels, modalities, context windows, and the active default model.',
    inputSchema: {
      type: 'object',
      properties: {
        includeHidden: {
          type: 'boolean',
          default: false,
          description: 'Set true to also include internal/hidden model slugs alongside user-visible models.',
        },
      },
    },
  },
  {
    name: 'chatgpt_account_status',
    description:
      'Return sanitized ChatGPT / Codex authentication status, subscription plan type (plus, pro, team, enterprise, go), account email, token expiration timestamp, Codex CLI binary path & version, and active default model. Never exposes raw tokens.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'chatgpt_universal_api',
    description:
      'Universal escape-hatch tool supporting two execution modes: "cli" (invoke codex exec with custom features, config overrides, subcommands, and images) or "responses_http" (send a direct Responses API payload to https://chatgpt.com/backend-api/codex/responses using refreshed ChatGPT OAuth tokens, or https://api.openai.com/v1 when using an OpenAI API key).',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['cli', 'responses_http'],
          description: 'Execution mode: "cli" for Codex CLI JSONL runner, or "responses_http" for direct HTTP/SSE Responses API.',
        },
        prompt: {
          type: 'string',
          description: 'Prompt text when mode is "cli".',
        },
        subcommand: {
          type: 'string',
          enum: ['resume', 'review'],
          description: 'Optional subcommand when mode is "cli".',
        },
        subcommandArgs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional subcommand arguments when mode is "cli".',
        },
        model: {
          type: 'string',
          description: 'Optional model slug override.',
        },
        reasoningEffort: {
          type: 'string',
          enum: REASONING_ENUM,
          description: 'Optional reasoning effort override for mode="cli".',
        },
        sandbox: {
          type: 'string',
          enum: ['read-only', 'workspace-write'],
          default: 'read-only',
          description: 'Sandbox policy when mode is "cli".',
        },
        workingDirectory: {
          type: 'string',
          description: 'Working directory when mode is "cli".',
        },
        images: {
          type: 'array',
          items: { type: 'string' },
          description: 'Local image paths to attach when mode is "cli".',
        },
        enableFeatures: {
          type: 'array',
          items: { type: 'string' },
          description: 'Codex feature flags to enable (e.g. ["image_generation", "view_image"]) when mode is "cli".',
        },
        disableFeatures: {
          type: 'array',
          items: { type: 'string' },
          description: 'Codex feature flags to disable when mode is "cli".',
        },
        configOverrides: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional -c key=value TOML overrides when mode is "cli".',
        },
        ephemeral: {
          type: 'boolean',
          default: true,
          description: 'Run without persisting session files when mode is "cli".',
        },
        payload: {
          type: 'object',
          description: 'JSON request body when mode is "responses_http" (e.g. { model, instructions, input, tools }).',
        },
        endpointPath: {
          type: 'string',
          default: '/responses',
          description: 'Endpoint path when mode is "responses_http" with an OpenAI API key (default: "/responses").',
        },
        method: {
          type: 'string',
          enum: ['GET', 'POST', 'DELETE'],
          default: 'POST',
          description: 'HTTP method when mode is "responses_http" (default: "POST").',
        },
        timeoutSeconds: {
          type: 'integer',
          default: 240,
          description: 'Timeout in seconds for mode="cli" (default: 240).',
        },
      },
      required: ['mode'],
    },
  },
];

async function handleCall(name, args) {
  const ctx = getRuntimeContext();
  const activeModel = args.model || ctx.defaultModel;
  const timeoutMs = Math.max(10, Number(args.timeoutSeconds || 240)) * 1000;

  switch (name) {
    case 'chatgpt_chat': {
      const fullPrompt = args.systemInstructions
        ? `<system_instructions>\n${args.systemInstructions}\n</system_instructions>\n\n${args.prompt}`
        : args.prompt;

      const res = await runCodexExec({
        codexBin: ctx.codexBin,
        codexHome: ctx.codexHome,
        prompt: fullPrompt,
        model: activeModel,
        reasoningEffort: args.reasoningEffort || null,
        sandbox: 'read-only',
        ephemeral: !args.persistSession,
        timeoutMs,
      });

      return asTextResult({
        response: res.text,
        threadId: res.threadId,
        persisted: Boolean(args.persistSession),
        model: activeModel,
        reasoning: res.reasoning.length > 0 ? res.reasoning : undefined,
        usage: res.usage,
      });
    }

    case 'chatgpt_generate_image': {
      const specs = [];
      if (args.aspectRatio) specs.push(`Aspect ratio: ${args.aspectRatio}.`);
      if (args.style) specs.push(`Visual style: ${args.style}.`);
      if (args.transparentBackground) {
        specs.push(
          'Background: genuine transparent PNG alpha channel (true transparency, DO NOT draw a checkerboard pattern or solid white box).'
        );
      }
      if (Array.isArray(args.referenceImages) && args.referenceImages.length > 0) {
        specs.push('Use the attached reference image(s) to guide visual fidelity, palette, or subject consistency.');
      }

      const imagePrompt = [
        'Use your built-in `image_gen` (`image_generation`) tool immediately to generate a high-quality raster bitmap image matching the specification below.',
        'CRITICAL RULES:',
        '- Invoke the native `image_gen` tool directly. Do NOT write SVG, HTML, Canvas, Python, or shell scripts, and do NOT execute any terminal commands.',
        '- Once `image_gen` finishes generating the image, reply with a concise 1-2 sentence confirmation describing what was generated.',
        '',
        `Image prompt: ${args.prompt}`,
        ...(specs.length > 0 ? ['', 'Specifications:', ...specs.map((s) => `- ${s}`)] : []),
      ].join('\n');

      const res = await runCodexExec({
        codexBin: ctx.codexBin,
        codexHome: ctx.codexHome,
        prompt: imagePrompt,
        model: activeModel,
        reasoningEffort: args.reasoningEffort || null,
        sandbox: 'read-only',
        ephemeral: false,
        enableFeatures: ['image_generation', 'view_image'],
        images: Array.isArray(args.referenceImages) ? args.referenceImages : [],
        timeoutMs: Math.max(10, Number(args.timeoutSeconds || 300)) * 1000,
      });

      const codexGeneratedPaths = res.generatedImages.map((g) => g.path);
      if (codexGeneratedPaths.length === 0) {
        throw new Error(
          `Image generation completed without producing a raster file in $CODEX_HOME/generated_images/${res.threadId || ''}. Model message: ${res.text || '(none)'}`
        );
      }

      const copiedPaths = args.outputPath
        ? copyGeneratedImagesToDestination(res.generatedImages, args.outputPath)
        : [];
      const finalPaths = copiedPaths.length > 0 ? copiedPaths : codexGeneratedPaths;

      const extraContent = [];
      if (args.includeBase64 && finalPaths[0] && existsSync(finalPaths[0])) {
        extraContent.push({
          type: 'image',
          data: readFileSync(finalPaths[0]).toString('base64'),
          mimeType: mimeTypeFromPath(finalPaths[0]),
        });
      }

      return asTextResult(
        {
          success: true,
          savedPaths: finalPaths,
          codexGeneratedPaths,
          files: res.generatedImages,
          threadId: res.threadId,
          model: activeModel,
          message: res.text,
          usage: res.usage,
        },
        extraContent
      );
    }

    case 'chatgpt_edit_image': {
      if (!args.imagePath || !existsSync(args.imagePath)) {
        throw new Error(`Source image file does not exist: ${args.imagePath}`);
      }

      const allImages = [
        args.imagePath,
        ...(Array.isArray(args.additionalImages) ? args.additionalImages : []),
      ];

      const editSpecs = [];
      if (args.preserveInvariants) {
        editSpecs.push(`Preserve strictly without alteration: ${args.preserveInvariants}.`);
      }
      if (args.aspectRatio) {
        editSpecs.push(`Target aspect ratio: ${args.aspectRatio}.`);
      }
      if (args.transparentBackground) {
        editSpecs.push(
          'Output background: genuine transparent PNG alpha channel (true transparency, DO NOT render a fake checkerboard).'
        );
      }

      const editPrompt = [
        `Inspect the attached source image (${basename(args.imagePath)}) and immediately invoke your built-in \`image_gen\` (\`image_generation\`) tool to produce the edited raster image described below.`,
        'CRITICAL RULES:',
        '- Use the native `image_gen` tool directly on the attached source image(s). Do NOT write Python/ImageMagick/SVG/HTML code or run shell scripts.',
        '- Maintain high visual fidelity and preserve unedited regions cleanly.',
        '- Reply with a brief confirmation once `image_gen` completes.',
        '',
        `Requested edit: ${args.prompt}`,
        ...(editSpecs.length > 0 ? ['', 'Constraints:', ...editSpecs.map((s) => `- ${s}`)] : []),
      ].join('\n');

      const res = await runCodexExec({
        codexBin: ctx.codexBin,
        codexHome: ctx.codexHome,
        prompt: editPrompt,
        model: activeModel,
        reasoningEffort: args.reasoningEffort || null,
        sandbox: 'read-only',
        ephemeral: false,
        enableFeatures: ['image_generation', 'view_image'],
        images: allImages,
        timeoutMs: Math.max(10, Number(args.timeoutSeconds || 300)) * 1000,
      });

      const codexGeneratedPaths = res.generatedImages.map((g) => g.path);
      if (codexGeneratedPaths.length === 0) {
        throw new Error(
          `Image edit completed without producing a raster file in $CODEX_HOME/generated_images/${res.threadId || ''}. Model message: ${res.text || '(none)'}`
        );
      }

      const copiedPaths = args.outputPath
        ? copyGeneratedImagesToDestination(res.generatedImages, args.outputPath)
        : [];
      const finalPaths = copiedPaths.length > 0 ? copiedPaths : codexGeneratedPaths;

      const extraContent = [];
      if (args.includeBase64 && finalPaths[0] && existsSync(finalPaths[0])) {
        extraContent.push({
          type: 'image',
          data: readFileSync(finalPaths[0]).toString('base64'),
          mimeType: mimeTypeFromPath(finalPaths[0]),
        });
      }

      return asTextResult(
        {
          success: true,
          sourceImage: args.imagePath,
          savedPaths: finalPaths,
          codexGeneratedPaths,
          files: res.generatedImages,
          threadId: res.threadId,
          model: activeModel,
          message: res.text,
          usage: res.usage,
        },
        extraContent
      );
    }

    case 'chatgpt_analyze_image': {
      if (!Array.isArray(args.imagePaths) || args.imagePaths.length === 0) {
        throw new Error('imagePaths must be a non-empty array of local image file paths.');
      }

      const analysisPrompt =
        args.prompt ||
        'Analyze the attached image(s) thoroughly. Describe visual composition, key subjects, extracted text (OCR), UI/UX layout details if applicable, and notable observations.';

      const res = await runCodexExec({
        codexBin: ctx.codexBin,
        codexHome: ctx.codexHome,
        prompt: analysisPrompt,
        model: activeModel,
        reasoningEffort: args.reasoningEffort || null,
        sandbox: 'read-only',
        ephemeral: true,
        enableFeatures: ['view_image'],
        images: args.imagePaths,
        timeoutMs,
      });

      return asTextResult({
        analysis: res.text,
        analyzedImages: args.imagePaths,
        model: activeModel,
        usage: res.usage,
      });
    }

    case 'chatgpt_web_search': {
      const searchPrompt = [
        'Use your built-in live web search tool to research the following query thoroughly with current, authoritative sources.',
        'Include inline markdown URL citations for every factual claim, version number, date, or statistic.',
        args.domainFilter ? `Prioritize authoritative sources from: ${args.domainFilter}` : '',
        args.instructions ? `Additional instructions: ${args.instructions}` : '',
        '',
        `Search Query: ${args.query}`,
      ]
        .filter(Boolean)
        .join('\n');

      const res = await runCodexExec({
        codexBin: ctx.codexBin,
        codexHome: ctx.codexHome,
        prompt: searchPrompt,
        model: activeModel,
        reasoningEffort: args.reasoningEffort || null,
        sandbox: 'read-only',
        ephemeral: true,
        enableFeatures: [],
        timeoutMs,
      });

      return asTextResult({
        answer: res.text,
        webSearches: res.webSearches,
        model: activeModel,
        usage: res.usage,
      });
    }

    case 'chatgpt_structured_output': {
      if (!args.jsonSchema || typeof args.jsonSchema !== 'object') {
        throw new Error('jsonSchema must be a valid JSON Schema object.');
      }

      const res = await runCodexExec({
        codexBin: ctx.codexBin,
        codexHome: ctx.codexHome,
        prompt: args.prompt,
        model: activeModel,
        reasoningEffort: args.reasoningEffort || null,
        sandbox: 'read-only',
        ephemeral: true,
        images: Array.isArray(args.imagePaths) ? args.imagePaths : [],
        outputSchemaObj: args.jsonSchema,
        timeoutMs,
      });

      let parsedData = null;
      try {
        parsedData = JSON.parse(res.text);
      } catch (parseErr) {
        throw new Error(
          `Model output was not valid JSON (${parseErr.message}). Raw output: ${res.text?.slice(0, 1000)}`
        );
      }

      return asTextResult({
        data: parsedData,
        model: activeModel,
        usage: res.usage,
      });
    }

    case 'chatgpt_code_task': {
      const sandboxMode = args.sandbox === 'workspace-write' ? 'workspace-write' : 'read-only';
      const res = await runCodexExec({
        codexBin: ctx.codexBin,
        codexHome: ctx.codexHome,
        prompt: args.prompt,
        model: activeModel,
        reasoningEffort: args.reasoningEffort || null,
        sandbox: sandboxMode,
        workingDirectory: args.workingDirectory || process.cwd(),
        images: Array.isArray(args.imagePaths) ? args.imagePaths : [],
        ephemeral: !args.persistSession,
        timeoutMs: Math.max(10, Number(args.timeoutSeconds || 300)) * 1000,
      });

      return asTextResult({
        response: res.text,
        sandbox: sandboxMode,
        workingDirectory: args.workingDirectory || process.cwd(),
        commandsExecuted: res.commands,
        threadId: res.threadId,
        persisted: Boolean(args.persistSession),
        model: activeModel,
        usage: res.usage,
      });
    }

    case 'chatgpt_code_review': {
      const reviewArgs = ['--skip-git-repo-check'];
      if (args.commitSha) {
        reviewArgs.push('--commit', args.commitSha);
      } else if (args.baseBranch) {
        reviewArgs.push('--base', args.baseBranch);
      } else if (args.uncommitted !== false) {
        reviewArgs.push('--uncommitted');
      }

      const workDir = args.workingDirectory || process.cwd();
      const customPrompt =
        typeof args.customInstructions === 'string' && args.customInstructions.trim()
          ? args.customInstructions.trim()
          : null;

      let res;
      try {
        res = await runCodexExec({
          codexBin: ctx.codexBin,
          codexHome: ctx.codexHome,
          subcommand: 'review',
          subcommandArgs: reviewArgs,
          prompt: customPrompt,
          model: activeModel,
          reasoningEffort: args.reasoningEffort || null,
          workingDirectory: workDir,
          ephemeral: true,
          timeoutMs: Math.max(10, Number(args.timeoutSeconds || 300)) * 1000,
        });
      } catch (err) {
        // Fallback if CLI rejects simultaneous diff flag (--uncommitted/--base/--commit) + custom prompt
        if (customPrompt && /cannot be used with|conflict|unexpected argument/i.test(err?.message || '')) {
          res = await runCodexExec({
            codexBin: ctx.codexBin,
            codexHome: ctx.codexHome,
            subcommand: 'review',
            subcommandArgs: ['--skip-git-repo-check'],
            prompt: customPrompt,
            model: activeModel,
            reasoningEffort: args.reasoningEffort || null,
            workingDirectory: workDir,
            ephemeral: true,
            timeoutMs: Math.max(10, Number(args.timeoutSeconds || 300)) * 1000,
          });
        } else {
          throw err;
        }
      }

      return asTextResult({
        review: res.text,
        workingDirectory: workDir,
        target: args.commitSha
          ? `commit:${args.commitSha}`
          : args.baseBranch
          ? `base:${args.baseBranch}`
          : 'uncommitted',
        model: activeModel,
        usage: res.usage,
      });
    }

    case 'chatgpt_resume_thread': {
      if (!args.threadId && !args.useLast) {
        throw new Error('Provide either threadId (UUID) or set useLast: true to resume the most recent thread.');
      }

      // Snapshot existing generated image mtimes before resuming so we can detect newly generated images
      const beforeFiles = new Map();
      if (args.threadId) {
        for (const img of discoverGeneratedImages(ctx.codexHome, args.threadId)) {
          try {
            beforeFiles.set(img.path, statSync(img.path).mtimeMs);
          } catch {}
        }
      }

      const subArgs = args.threadId ? [args.threadId] : ['--last'];
      const res = await runCodexExec({
        codexBin: ctx.codexBin,
        codexHome: ctx.codexHome,
        subcommand: 'resume',
        subcommandArgs: subArgs,
        prompt: args.prompt,
        model: args.model || null,
        reasoningEffort: args.reasoningEffort || null,
        sandbox: args.sandbox === 'workspace-write' ? 'workspace-write' : 'read-only',
        enableFeatures: ['image_generation', 'view_image'],
        images: Array.isArray(args.imagePaths) ? args.imagePaths : [],
        timeoutMs,
      });

      const newImages = res.generatedImages.filter((img) => {
        if (!beforeFiles.has(img.path)) return true;
        try {
          return statSync(img.path).mtimeMs > beforeFiles.get(img.path);
        } catch {
          return false;
        }
      });

      const copiedPaths =
        args.outputPath && newImages.length > 0
          ? copyGeneratedImagesToDestination(newImages, args.outputPath)
          : [];
      const primaryNewImage = copiedPaths[0] || newImages[0]?.path || null;

      const extraContent = [];
      if (args.includeBase64 && primaryNewImage && existsSync(primaryNewImage)) {
        extraContent.push({
          type: 'image',
          data: readFileSync(primaryNewImage).toString('base64'),
          mimeType: mimeTypeFromPath(primaryNewImage),
        });
      }

      return asTextResult(
        {
          response: res.text,
          threadId: res.threadId,
          newGeneratedImages: newImages,
          savedPaths: copiedPaths.length > 0 ? copiedPaths : undefined,
          allThreadGeneratedImages: res.generatedImages.length > 0 ? res.generatedImages : undefined,
          commandsExecuted: res.commands.length > 0 ? res.commands : undefined,
          usage: res.usage,
        },
        extraContent
      );
    }

    case 'chatgpt_list_models': {
      const catalog = listAvailableModels(ctx.codexHome, Boolean(args.includeHidden));
      return asTextResult({
        defaultModel: ctx.defaultModel,
        totalModels: catalog.models.length,
        fetchedAt: catalog.fetched_at,
        clientVersion: catalog.client_version,
        source: catalog.source,
        models: catalog.models,
      });
    }

    case 'chatgpt_account_status': {
      const authInfo = readCodexAuthInfo(ctx.codexHome);
      const version = ctx.codexBin ? getCliVersion(ctx.codexBin) : null;
      return asTextResult({
        authenticated: authInfo.authenticated,
        authMode: authInfo.authMode,
        email: authInfo.email,
        name: authInfo.name,
        planType: authInfo.planType,
        accountId: authInfo.accountId,
        expiresAt: authInfo.expiresAt,
        lastRefresh: authInfo.lastRefresh,
        defaultModel: ctx.defaultModel,
        codexBin: ctx.codexBin,
        codexVersion: version,
        codexHome: ctx.codexHome,
        mcpConfigFile: existsSync(CONFIG_FILE) ? CONFIG_FILE : null,
      });
    }

    case 'chatgpt_universal_api': {
      if (args.mode === 'cli') {
        const res = await runCodexExec({
          codexBin: ctx.codexBin,
          codexHome: ctx.codexHome,
          subcommand: args.subcommand || null,
          subcommandArgs: Array.isArray(args.subcommandArgs) ? args.subcommandArgs : [],
          prompt: args.prompt ?? '',
          model: args.model || activeModel,
          reasoningEffort: args.reasoningEffort || null,
          sandbox: args.sandbox || 'read-only',
          workingDirectory: args.workingDirectory || null,
          images: Array.isArray(args.images) ? args.images : [],
          enableFeatures: Array.isArray(args.enableFeatures) ? args.enableFeatures : [],
          disableFeatures: Array.isArray(args.disableFeatures) ? args.disableFeatures : [],
          configOverrides: Array.isArray(args.configOverrides) ? args.configOverrides : [],
          ephemeral: args.ephemeral !== false,
          timeoutMs,
        });
        return asTextResult(res);
      }

      if (args.mode === 'responses_http') {
        const payload = { ...(args.payload || {}) };
        if (args.model && !payload.model) {
          payload.model = args.model;
        }
        const httpRes = await callDirectResponsesApi({
          codexHome: ctx.codexHome,
          payload,
          endpointPath: args.endpointPath || '/responses',
          method: args.method || 'POST',
        });
        return asTextResult(httpRes);
      }

      throw new Error(`Unsupported mode "${args.mode}". Expected "cli" or "responses_http".`);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// Wire up MCP stdio server
const server = new Server(
  { name: 'was-chatgpt-mcp', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    return await handleCall(req.params.name, req.params.arguments || {});
  } catch (err) {
    return asError(err);
  }
});

await server.connect(new StdioServerTransport());
console.error(`was-chatgpt-mcp v1.0.0 ready — ${tools.length} tools loaded`);
