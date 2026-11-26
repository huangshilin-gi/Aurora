const { resolveDesktopUrl } = require('../electron/config.cjs');

try {
  console.log(`桌面发行版目标地址：${resolveDesktopUrl(true)}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
