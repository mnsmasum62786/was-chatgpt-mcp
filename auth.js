/**
 * Interactive & headless ChatGPT / Codex CLI authentication setup.
 *
 * Delegates OAuth sign-in, PKCE loopback / device-code flow, and token storage
 * to the official OpenAI Codex CLI ($CODEX_HOME/auth.json) so refresh tokens
 * never go stale, while saving sanitized workspace metadata to
 * ~/.was-chatgpt-mcp/config.json (mode 0600).
 */

import { mkdir, writeFile, chmod, readFile, unlink } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import {
  CONFIG_DIR,
  CONFIG_FILE,
  getCodexHome,
  discoverCodexBinary,
  discoverFallbackModel,
  readCodexAuthInfo,
  prepareChildSpawn,
} from './config.js';

/**
 * Windows-safe browser opener (rundll32 url.dll,FileProtocolHandler).
 * Kept available for fallback URL opening across platforms.
 */
export function openBrowser(url) {
  const cmds = {
    darwin: { cmd: 'open', args: [url] },
    linux: { cmd: 'xdg-open', args: [url] },
    win32: { cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] },
  };
  const c = cmds[process.platform];
  if (!c) {
    console.error(`Unsupported platform: ${process.platform}. Open this URL manually:\n${url}`);
    return;
  }
  try {
    const child = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore' });
    child.on('error', (err) => {
      console.error(`Browser open failed (${err.message}). Copy the URL above and paste into your browser manually.`);
    });
    child.unref();
  } catch (err) {
    console.error(`Couldn't auto-open browser (${err.message}). Open this URL manually:\n${url}`);
  }
}

function runInteractiveChild(bin, args, env, stdinPayload = null) {
  return new Promise((resolve, reject) => {
    const sp = prepareChildSpawn(bin, args);
    const child = spawn(sp.command, sp.args, {
      stdio: stdinPayload !== null ? ['pipe', 'inherit', 'inherit'] : 'inherit',
      shell: sp.shell,
      windowsVerbatimArguments: sp.windowsVerbatimArguments,
      env,
    });
    child.on('error', (err) => {
      reject(new Error(`Failed to launch "${bin}": ${err.message}`));
    });
    if (stdinPayload !== null && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.write(stdinPayload);
      child.stdin.end();
    }
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Command "${bin} ${args.join(' ')}" exited with status ${code}`));
    });
  });
}

function checkCodexLoginStatus(codexBin, codexHome) {
  try {
    const sp = prepareChildSpawn(codexBin, ['login', 'status']);
    const res = spawnSync(sp.command, sp.args, {
      encoding: 'utf8',
      shell: sp.shell,
      windowsVerbatimArguments: sp.windowsVerbatimArguments,
      env: { ...process.env, CODEX_HOME: codexHome },
      timeout: 8000,
    });
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    return {
      ok: res.status === 0 && /logged in/i.test(combined),
      output: combined,
    };
  } catch (err) {
    return { ok: false, output: err?.message || '' };
  }
}

async function installCodexCliGlobally() {
  console.log('\nInstalling @openai/codex globally via npm...\n');
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  await runInteractiveChild(npmBin, ['install', '-g', '@openai/codex'], process.env);
}

export async function runAuthFlow(cliArgs = []) {
  const argsSet = new Set(cliArgs.map((a) => String(a).trim()));
  const autoYes = argsSet.has('--yes') || argsSet.has('-y');
  const forceDeviceAuth = argsSet.has('--device-auth');
  const forceApiKey = argsSet.has('--api-key');
  const forceInstallCli = argsSet.has('--install-cli');
  const isTTY = Boolean(input.isTTY && output.isTTY);

  console.log('\n=== ChatGPT / Codex MCP — Authentication Setup ===\n');

  const existingSaved = await readConfigFile();
  const codexHome = getCodexHome(existingSaved);

  // 1. Discover Codex CLI binary
  let discovered = discoverCodexBinary(existingSaved);

  // 2. Offer / run global @openai/codex install if missing
  if (!discovered) {
    if (forceInstallCli || autoYes) {
      await installCodexCliGlobally();
      discovered = discoverCodexBinary(existingSaved);
    } else if (isTTY) {
      const rl = readline.createInterface({ input, output });
      const ans = (
        await rl.question('Codex CLI binary not found. Install @openai/codex globally via npm now? [Y/n]: ')
      )
        .trim()
        .toLowerCase();
      rl.close();
      if (!ans || ans === 'y' || ans === 'yes') {
        await installCodexCliGlobally();
        discovered = discoverCodexBinary(existingSaved);
      }
    }

    if (!discovered) {
      throw new Error(
        'Codex CLI binary not found. Install it first with:\n  npm install -g @openai/codex\nThen re-run auth.'
      );
    }
  }

  const codexBin = discovered.bin;
  console.log(`Codex binary: ${codexBin}`);
  console.log(`Codex home:   ${codexHome}`);

  // 3. Check current auth state
  const cliStatus = checkCodexLoginStatus(codexBin, codexHome);
  let authInfo = readCodexAuthInfo(codexHome);
  const alreadyAuthed = authInfo.authenticated || cliStatus.ok;

  // Determine login choice:
  // 1 = use existing login, 2 = browser ChatGPT login, 3 = device-code login, 4 = OpenAI API key
  let choice = 2;

  if (forceDeviceAuth) {
    choice = 3;
  } else if (forceApiKey) {
    choice = 4;
  } else if (alreadyAuthed) {
    console.log('\nDetected active authentication:');
    console.log(`  Auth Mode:  ${authInfo.authMode || 'chatgpt'}`);
    if (authInfo.email) console.log(`  Email:      ${authInfo.email}`);
    if (authInfo.planType) console.log(`  Plan:       ${authInfo.planType}`);
    if (authInfo.accountId) console.log(`  Account ID: ${authInfo.accountId}`);
    if (cliStatus.output) console.log(`  CLI Status: ${cliStatus.output}`);

    if (autoYes || !isTTY) {
      console.log('\nUsing active ChatGPT / Codex authentication.');
      choice = 1;
    } else {
      const rl = readline.createInterface({ input, output });
      const rawChoice = (
        await rl.question(
          '\nUse this existing ChatGPT login (1), sign in with a different ChatGPT account in browser (2), device-code login (3), or OpenAI API key (4)? [1]: '
        )
      ).trim();
      rl.close();
      choice = rawChoice ? Number.parseInt(rawChoice, 10) || 1 : 1;
    }
  } else if (isTTY && !autoYes) {
    const rl = readline.createInterface({ input, output });
    const rawChoice = (
      await rl.question(
        '\nChoose sign-in method — ChatGPT subscription in browser (2), device-code login for SSH/WSL (3), or OpenAI API key (4)? [2]: '
      )
    ).trim();
    rl.close();
    choice = rawChoice ? Number.parseInt(rawChoice, 10) || 2 : 2;
  }

  const childEnv = { ...process.env, CODEX_HOME: codexHome };

  // 5. Execute login if needed
  if (choice === 2) {
    console.log('\nLaunching ChatGPT browser sign-in via Codex CLI...');
    console.log('If the browser does not open automatically, copy the URL printed below into your browser:\n');
    await runInteractiveChild(codexBin, ['login'], childEnv);
  } else if (choice === 3) {
    console.log('\nLaunching ChatGPT device-code login via Codex CLI...\n');
    await runInteractiveChild(codexBin, ['login', '--device-auth'], childEnv);
  } else if (choice === 4) {
    let apiKey = process.env.OPENAI_API_KEY || '';
    if (!apiKey) {
      if (!isTTY) {
        throw new Error('OPENAI_API_KEY environment variable is required for non-interactive --api-key auth.');
      }
      const rl = readline.createInterface({ input, output });
      apiKey = (await rl.question('\nPaste your OpenAI API key (sk-...): ')).trim();
      rl.close();
    }
    if (!apiKey) {
      throw new Error('OpenAI API key cannot be empty.');
    }
    console.log('\nSaving API key via Codex CLI...');
    await runInteractiveChild(codexBin, ['login', '--with-api-key'], childEnv, `${apiKey}\n`);
  }

  // 6. Re-verify authentication
  authInfo = readCodexAuthInfo(codexHome);
  const finalStatus = checkCodexLoginStatus(codexBin, codexHome);
  if (!authInfo.authenticated && !finalStatus.ok) {
    throw new Error(
      `Authentication verification failed. Codex CLI reported: ${finalStatus.output || 'not logged in'}`
    );
  }

  // 7. Resolve default model
  const defaultModel = discoverFallbackModel(codexHome);

  // 8. Save sanitized metadata config (mode 0700 dir, mode 0600 file)
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const payload = {
    codex_bin: codexBin,
    codex_home: codexHome,
    auth_mode: authInfo.authMode || 'chatgpt',
    account_email: authInfo.email || null,
    plan_type: authInfo.planType || null,
    account_id: authInfo.accountId || null,
    default_model: defaultModel,
    saved_at: new Date().toISOString(),
  };
  await writeFile(CONFIG_FILE, JSON.stringify(payload, null, 2), { mode: 0o600 });
  try {
    await chmod(CONFIG_FILE, 0o600);
  } catch {}

  console.log(`\n✓ Verified! Signed in (${payload.auth_mode})${payload.account_email ? ` as ${payload.account_email}` : ''}${payload.plan_type ? ` [${payload.plan_type}]` : ''}`);
  console.log(`✓ Default model: ${defaultModel}`);
  console.log(`✓ Saved metadata to ${CONFIG_FILE}\n`);

  // 9. Print ready-to-paste mcpServers snippet
  console.log('Add this to your AI client MCP config:\n');
  console.log(
    JSON.stringify(
      {
        mcpServers: {
          'ChatGPT MCP': {
            command: 'npx',
            args: ['-y', 'github:mnsmasum62786/was-chatgpt-mcp'],
          },
        },
      },
      null,
      2
    )
  );
  console.log('');
}

export async function readConfigFile() {
  try {
    return JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

export async function deleteConfigFile() {
  try {
    await unlink(CONFIG_FILE);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
