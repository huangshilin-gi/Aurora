const { spawn } = require('node:child_process');
const { resolveDesktopUrl } = require('../electron/config.cjs');

const developmentUrl = new URL(resolveDesktopUrl(false));
const hostname = developmentUrl.hostname.replace(/^\[|\]$/g, '');
const port = developmentUrl.port || '3000';
const nextProcess = spawn(process.execPath, [
  require.resolve('next/dist/bin/next'),
  'dev',
  '--hostname', hostname,
  '--port', port,
], { stdio: 'inherit' });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => nextProcess.kill(signal));
}

nextProcess.once('error', (error) => {
  console.error('[web] Could not start Next.js:', error);
  process.exitCode = 1;
});
nextProcess.once('exit', (code, signal) => {
  process.exitCode = signal ? 1 : code ?? 0;
});
