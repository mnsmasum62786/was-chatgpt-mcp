#!/usr/bin/env node

/**
 * ChatGPT / Codex MCP — CLI router
 *
 *   was-chatgpt-mcp          Start the MCP server (used by AI client via stdio)
 *   was-chatgpt-mcp auth     Connect / re-connect ChatGPT account via Codex CLI
 *   was-chatgpt-mcp status   Show saved config and live Codex subscription status
 *   was-chatgpt-mcp logout   Delete saved MCP config metadata
 *   was-chatgpt-mcp help     Show usage
 */

import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import {
  CONFIG_FILE,
  getCodexHome,
  discoverCodexBinary,
  discoverFallbackModel,
  readCodexAuthInfo,
} from './config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cmd = (process.argv[2] || '').toLowerCase();

// EVERY dynamic import() MUST be wrapped in pathToFileURL(...).href
// Otherwise Windows Node 24+ throws ERR_UNSUPPORTED_ESM_URL_SCHEME
// because "C:\Users\..." starts with "C:" which Node treats as a URL protocol.
if (cmd === 'auth') {
  const { runAuthFlow } = await import(pathToFileURL(join(__dirname, 'auth.js')).href);
  try {
    await runAuthFlow(process.argv.slice(3));
    process.exit(0);
  } catch (err) {
    console.error('\nAuth failed:', err?.message || err);
    process.exit(1);
  }
} else if (cmd === 'logout') {
  const { readConfigFile, deleteConfigFile } = await import(pathToFileURL(join(__dirname, 'auth.js')).href);
  const existing = await readConfigFile();
  const codexHome = getCodexHome(existing);
  const deleted = await deleteConfigFile();
  console.log(deleted ? `Removed ${CONFIG_FILE}` : `No saved config found at ${CONFIG_FILE}.`);
  console.log(
    `Note: ${join(codexHome, 'auth.json')} was preserved so ChatGPT Desktop / Codex CLI is not logged out unexpectedly.\n` +
      `To sign out of Codex globally as well, run: codex logout`
  );
  process.exit(0);
} else if (cmd === 'status') {
  const { readConfigFile } = await import(pathToFileURL(join(__dirname, 'auth.js')).href);
  const { getCliVersion } = await import(pathToFileURL(join(__dirname, 'codex-client.js')).href);

  const cfg = await readConfigFile();
  const codexHome = getCodexHome(cfg);
  const discovered = discoverCodexBinary(cfg);
  const authInfo = readCodexAuthInfo(codexHome);
  const version = discovered ? getCliVersion(discovered.bin) : null;
  const activeModel =
    process.env.CHATGPT_MODEL ||
    process.env.CODEX_MODEL ||
    cfg?.default_model ||
    discoverFallbackModel(codexHome);

  console.log('=== ChatGPT / Codex MCP — Status ===\n');
  console.log(`MCP Config File: ${CONFIG_FILE} (${cfg ? `saved ${cfg.saved_at}` : 'not created yet'})`);
  console.log(`Codex Home:      ${codexHome}`);
  console.log(`Codex Binary:    ${discovered ? discovered.bin : 'NOT FOUND (run `npm install -g @openai/codex`)'}`);
  if (version) console.log(`Codex Version:   ${version}`);
  console.log(`Authenticated:   ${authInfo.authenticated ? 'Yes' : 'No'}`);
  if (authInfo.authMode) console.log(`Auth Mode:       ${authInfo.authMode}`);
  if (authInfo.email) console.log(`Account Email:   ${authInfo.email}`);
  if (authInfo.planType) console.log(`Plan Type:       ${authInfo.planType}`);
  if (authInfo.accountId) console.log(`Account ID:      ${authInfo.accountId}`);
  if (authInfo.expiresAt) console.log(`Token Expires:   ${authInfo.expiresAt}`);
  if (authInfo.lastRefresh) console.log(`Last Refresh:    ${authInfo.lastRefresh}`);
  console.log(`Default Model:   ${activeModel}`);

  if (!cfg && !authInfo.authenticated) {
    console.log('\nRun `npx -y github:mnsmasum62786/was-chatgpt-mcp auth` to connect.');
  }
  process.exit(0);
} else if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(`
ChatGPT / Codex MCP — CLI (was-chatgpt-mcp)

Usage:
  npx -y github:mnsmasum62786/was-chatgpt-mcp                        Start MCP server (stdio)
  npx -y github:mnsmasum62786/was-chatgpt-mcp auth                   Interactive ChatGPT / Codex sign-in
  npx -y github:mnsmasum62786/was-chatgpt-mcp auth --yes             Non-interactive confirm active login
  npx -y github:mnsmasum62786/was-chatgpt-mcp auth --device-auth     Device-code sign-in (SSH / WSL / headless)
  npx -y github:mnsmasum62786/was-chatgpt-mcp auth --api-key         Authenticate with an OpenAI API key
  npx -y github:mnsmasum62786/was-chatgpt-mcp auth --install-cli     Auto-install @openai/codex if missing
  npx -y github:mnsmasum62786/was-chatgpt-mcp status                 Show saved config & live subscription status
  npx -y github:mnsmasum62786/was-chatgpt-mcp logout                 Remove ~/.was-chatgpt-mcp/config.json
  npx -y github:mnsmasum62786/was-chatgpt-mcp help                   Show this help message

Environment variable overrides (take precedence over saved config):
  CODEX_HOME        Override Codex home directory (default: ~/.codex)
  CODEX_BIN         Explicit path to the codex binary
  CHATGPT_MODEL     Override default model slug (e.g. gpt-6-luna, gpt-5.6-luna)
  CODEX_MODEL       Alias for CHATGPT_MODEL
  OPENAI_API_KEY    Optional OpenAI API key override

Requires Node 18+.
`);
  process.exit(0);
} else {
  // Default action: start the MCP stdio server
  await import(pathToFileURL(join(__dirname, 'server.js')).href);
}
