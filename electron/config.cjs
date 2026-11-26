const desktopConfig = Object.freeze({
  developmentUrl: 'http://127.0.0.1:3101',
  // Fill this with the deployed website URL before creating a release package.
  productionUrl: '',
});

function resolveDesktopUrl(isPackaged, config = desktopConfig) {
  const field = isPackaged ? 'productionUrl' : 'developmentUrl';
  const value = config[field];
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`请先在 electron/config.cjs 中填写 ${field}。`);
  }

  let url;
  try { url = new URL(value); }
  catch { throw new Error(`electron/config.cjs 中的 ${field} 不是有效网址。`); }

  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (isPackaged ? url.protocol !== 'https:' : !localHttp)) {
    throw new Error(isPackaged
      ? 'productionUrl 必须是没有账号、查询参数或片段的 HTTPS 地址。'
      : 'developmentUrl 必须是本机 localhost 的 HTTP 地址。');
  }

  return url.href;
}

module.exports = { desktopConfig, resolveDesktopUrl };
