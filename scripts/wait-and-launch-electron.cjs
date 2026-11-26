const { spawn } = require('node:child_process');
const path = require('node:path');
const { resolveDesktopUrl } = require('../electron/config.cjs');

const root = path.resolve(__dirname, '..');
const targetUrl = new URL(resolveDesktopUrl(false));
const healthUrl = new URL('/', targetUrl).href;
let electronProcess;

async function waitForDevelopmentServer() {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
    } catch { /* The Next process may still be starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`等待开发服务器超时：${healthUrl}`);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => electronProcess?.kill(signal));
}

waitForDevelopmentServer().then(() => {
  electronProcess = spawn(require('electron'), [path.join(root, 'electron/main.cjs')], {
    cwd: root,
    stdio: 'inherit',
  });
  electronProcess.once('error', (error) => {
    console.error('[desktop] Could not start Electron:', error);
    process.exitCode = 1;
  });
  electronProcess.once('exit', (code, signal) => {
    process.exitCode = signal ? 1 : code ?? 0;
  });
}).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
