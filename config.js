import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export const CONFIG_DIR = join(homedir(), '.was-chatgpt-mcp');
export const CONFIG_FILE = join(CONFIG_DIR, 'config.json');

export const OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const OAUTH_TOKEN_URL = 'https://auth.openai.com/oauth/token';
export const CODEX_RESPONSES_URL = 'https://chatgpt.com/backend-api/codex/responses';
export const OPENAI_API_BASE_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
export const DEFAULT_MODEL = 'gpt-6-luna';

/**
 * Quote an argument safely for Windows cmd.exe (.cmd/.bat shim -> CommandLineToArgvW),
 * matching the battle-tested cross-spawn algorithm without triggering Node 22/24+ DEP0190
 * (`shell: true` with args array) or breaking on spaces/quotes in Windows paths & TOML flags.
 */
function quoteWinCmdArg(arg) {
  let str = String(arg ?? '');
  str = str
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\*)$/, '$1$1');
  str = `"${str}"`;
  str = str.replace(/([()\][%!^"`<>&|;, *?])/g, '^$1');
  return str;
}

/**
 * Prepare cross-platform spawn arguments. On Windows .cmd/.bat shims, wraps via
 * `%ComSpec% /d /s /c "..."` with `windowsVerbatimArguments: true` so spaces, quotes,
 * and CVE-2024-27980 / DEP0190 are all handled cleanly.
 */
export function prepareChildSpawn(bin, args = []) {
  const isWinCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
  if (!isWinCmdShim) {
    return {
      command: bin,
      args,
      shell: false,
      windowsVerbatimArguments: false,
    };
  }
  const comspec = process.env.ComSpec || 'cmd.exe';
  const quotedBin = `"${String(bin).replace(/"/g, '')}"`;
  const quotedArgs = args.map(quoteWinCmdArg);
  const cmdLine = `"${[quotedBin, ...quotedArgs].join(' ')}"`;
  return {
    command: comspec,
    args: ['/d', '/s', '/c', cmdLine],
    shell: false,
    windowsVerbatimArguments: true,
  };
}

/**
 * Resolve CODEX_HOME directory across env override, saved config, or default ~/.codex
 */
export function getCodexHome(savedConfig = null) {
  return process.env.CODEX_HOME || savedConfig?.codex_home || join(homedir(), '.codex');
}

/**
 * Discover default/fallback model from $CODEX_HOME/models_cache.json or $CODEX_HOME/config.toml
 */
export function discoverFallbackModel(codexHome) {
  const home = codexHome || getCodexHome();

  // 1. Check models_cache.json
  try {
    const cachePath = join(home, 'models_cache.json');
    if (existsSync(cachePath)) {
      const parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
      const models = Array.isArray(parsed?.models) ? parsed.models : [];
      if (models.some((m) => m?.slug === DEFAULT_MODEL)) {
        return DEFAULT_MODEL;
      }
      const listed = models
        .filter((m) => m?.slug && m?.visibility === 'list')
        .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));
      if (listed.length > 0) {
        return listed[0].slug;
      }
      if (models.length > 0 && models[0]?.slug) {
        return models[0].slug;
      }
    }
  } catch {}

  // 2. Check config.toml for top-level model = "..."
  try {
    const tomlPath = join(home, 'config.toml');
    if (existsSync(tomlPath)) {
      const raw = readFileSync(tomlPath, 'utf8');
      const match = raw.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
      if (match && match[1]) {
        return match[1].trim();
      }
    }
  } catch {}

  return DEFAULT_MODEL;
}

function isUsableBinary(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    const st = statSync(filePath);
    return st.isFile();
  } catch {
    return false;
  }
}

function scanOpenBotRuntimes(home) {
  const baseDir = join(home, 'Library', 'Application Support', 'OpenBot', 'provider-runtimes', 'codex');
  if (!existsSync(baseDir)) return [];
  const results = [];
  try {
    for (const v1 of readdirSync(baseDir).sort().reverse()) {
      const d1 = join(baseDir, v1);
      try {
        if (!statSync(d1).isDirectory()) continue;
        for (const v2 of readdirSync(d1).sort().reverse()) {
          const candidate = join(d1, v2, 'bin', 'codex');
          if (isUsableBinary(candidate)) results.push(candidate);
        }
      } catch {}
    }
  } catch {}
  return results;
}

function scanIdeExtensionBinaries(home) {
  const ideRoots = [
    join(home, '.vscode', 'extensions'),
    join(home, '.cursor', 'extensions'),
    join(home, '.windsurf', 'extensions'),
  ];
  const isWin = process.platform === 'win32';
  const found = [];

  for (const root of ideRoots) {
    if (!existsSync(root)) continue;
    try {
      const extDirs = readdirSync(root)
        .filter((name) => name.startsWith('openai.chatgpt-'))
        .sort()
        .reverse();
      for (const ext of extDirs) {
        const binRoot = join(root, ext, 'bin');
        if (!existsSync(binRoot)) continue;
        try {
          for (const platDir of readdirSync(binRoot)) {
            const pDir = join(binRoot, platDir);
            try {
              if (!statSync(pDir).isDirectory()) continue;
              const files = readdirSync(pDir);
              for (const f of files) {
                if (isWin) {
                  if (/^codex(\.exe|\.cmd)$/i.test(f)) {
                    const full = join(pDir, f);
                    if (isUsableBinary(full)) found.push(full);
                  }
                } else if (f === 'codex' || f.startsWith('codex-')) {
                  const full = join(pDir, f);
                  if (isUsableBinary(full)) found.push(full);
                }
              }
            } catch {}
          }
        } catch {}
      }
    } catch {}
  }
  return found;
}

/**
 * Cross-platform discovery of the Codex CLI binary.
 * Returns { bin: '<resolved_path>', argsPrefix: [] } or null if not found.
 */
export function discoverCodexBinary(savedConfig = null) {
  const home = homedir();

  // 1. Explicit env override
  if (process.env.CODEX_BIN && isUsableBinary(process.env.CODEX_BIN)) {
    return { bin: process.env.CODEX_BIN, argsPrefix: [] };
  }

  // 2. Saved config path
  if (savedConfig?.codex_bin && isUsableBinary(savedConfig.codex_bin)) {
    return { bin: savedConfig.codex_bin, argsPrefix: [] };
  }

  // 3. PATH lookup via where / which
  try {
    const locator = process.platform === 'win32' ? 'where' : 'which';
    const res = spawnSync(locator, ['codex'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4000,
    });
    if (res.status === 0 && res.stdout) {
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (process.platform === 'win32') {
        const preferred =
          lines.find((l) => /\.(exe|cmd|bat)$/i.test(l) && isUsableBinary(l)) ||
          lines.find((l) => isUsableBinary(l));
        if (preferred) return { bin: preferred, argsPrefix: [] };
      } else {
        const preferred = lines.find((l) => isUsableBinary(l));
        if (preferred) return { bin: preferred, argsPrefix: [] };
      }
    }
  } catch {}

  // 4. Well-known OS paths
  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
      '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
      '/opt/homebrew/bin/codex',
      '/usr/local/bin/codex',
      join(home, '.local', 'bin', 'codex'),
      ...scanOpenBotRuntimes(home),
    );
  } else if (process.platform === 'win32') {
    if (process.env.APPDATA) {
      candidates.push(join(process.env.APPDATA, 'npm', 'codex.cmd'));
    }
    if (process.env.LOCALAPPDATA) {
      candidates.push(join(process.env.LOCALAPPDATA, 'Programs', 'codex', 'codex.exe'));
    }
    candidates.push(join(home, '.local', 'bin', 'codex.exe'));
  } else {
    candidates.push(
      '/usr/local/bin/codex',
      '/usr/bin/codex',
      join(home, '.local', 'bin', 'codex'),
      join(home, '.npm-global', 'bin', 'codex'),
    );
  }

  // 5. VS Code / Cursor / Windsurf extension binaries
  candidates.push(...scanIdeExtensionBinaries(home));

  for (const candidate of candidates) {
    if (isUsableBinary(candidate)) {
      return { bin: candidate, argsPrefix: [] };
    }
  }

  return null;
}

/**
 * Decode JWT middle payload safely without exposing raw tokens.
 */
export function decodeJwtPayload(jwt) {
  if (!jwt || typeof jwt !== 'string') return null;
  const parts = jwt.split('.');
  if (parts.length < 2) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = Buffer.from(padded, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * Safely read $CODEX_HOME/auth.json and return sanitized metadata only.
 * NEVER returns raw access_token, refresh_token, id_token, or API key strings.
 */
export function readCodexAuthInfo(codexHome) {
  const home = codexHome || getCodexHome();
  const authPath = join(home, 'auth.json');

  const empty = {
    authenticated: Boolean(process.env.OPENAI_API_KEY),
    authMode: process.env.OPENAI_API_KEY ? 'apikey_env' : null,
    email: null,
    name: null,
    accountId: null,
    planType: null,
    expiresAt: null,
    lastRefresh: null,
    authFileExists: false,
  };

  if (!existsSync(authPath)) {
    return empty;
  }

  try {
    const raw = JSON.parse(readFileSync(authPath, 'utf8'));
    const tokens = raw?.tokens || {};
    const hasAccess = Boolean(tokens?.access_token && String(tokens.access_token).trim());
    const hasRefresh = Boolean(tokens?.refresh_token && String(tokens.refresh_token).trim());
    const hasFileApiKey = Boolean(raw?.OPENAI_API_KEY && String(raw.OPENAI_API_KEY).trim());
    const hasEnvApiKey = Boolean(process.env.OPENAI_API_KEY && String(process.env.OPENAI_API_KEY).trim());

    const idClaims = decodeJwtPayload(tokens?.id_token) || {};
    const accessClaims = decodeJwtPayload(tokens?.access_token) || {};

    const idAuthNs = idClaims['https://api.openai.com/auth'] || {};
    const accessAuthNs = accessClaims['https://api.openai.com/auth'] || {};
    const accessProfileNs = accessClaims['https://api.openai.com/profile'] || {};

    const expSeconds = accessClaims?.exp || idClaims?.exp || null;
    const expiresAt = typeof expSeconds === 'number' ? new Date(expSeconds * 1000).toISOString() : null;

    let authMode = raw?.auth_mode || null;
    if (!authMode) {
      if (hasAccess || hasRefresh) authMode = 'chatgpt';
      else if (hasFileApiKey || hasEnvApiKey) authMode = 'apikey';
    }

    return {
      authenticated: hasAccess || hasRefresh || hasFileApiKey || hasEnvApiKey,
      authMode,
      email: idClaims?.email || accessProfileNs?.email || accessClaims?.email || null,
      name: idClaims?.name || accessProfileNs?.name || null,
      accountId:
        tokens?.account_id ||
        accessAuthNs?.chatgpt_account_id ||
        idAuthNs?.chatgpt_account_id ||
        null,
      planType:
        accessAuthNs?.chatgpt_plan_type ||
        idAuthNs?.chatgpt_plan_type ||
        null,
      expiresAt,
      lastRefresh: raw?.last_refresh || null,
      authFileExists: true,
    };
  } catch {
    return { ...empty, authFileExists: true };
  }
}
