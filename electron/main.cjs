const { app, BrowserWindow, dialog, Menu, shell } = require('electron');
const { resolveDesktopUrl } = require('./config.cjs');

const hasSingleInstance = app.requestSingleInstanceLock();
if (!hasSingleInstance) app.quit();

let appUrl;
let mainWindow;

function showAboutDialog() {
  const options = {
    type: 'info',
    title: '关于 Aurora',
    message: 'Aurora',
    detail: `版本 ${app.getVersion()}`,
  };
  if (mainWindow && !mainWindow.isDestroyed()) void dialog.showMessageBox(mainWindow, options);
  else void dialog.showMessageBox(options);
}

function installApplicationMenu() {
  const template = [];

  if (process.platform === 'darwin') {
    template.push({
      label: 'Aurora',
      submenu: [
        { label: '关于 Aurora', click: showAboutDialog },
        { type: 'separator' },
        { label: '隐藏 Aurora', role: 'hide' },
        { label: '隐藏其他应用', role: 'hideOthers' },
        { label: '显示全部', role: 'unhide' },
        { type: 'separator' },
        { label: '退出 Aurora', role: 'quit' },
      ],
    });
  }

  template.push(
    {
      label: '文件',
      submenu: [
        { label: '关闭窗口', role: 'close' },
        ...(process.platform === 'darwin' ? [] : [
          { type: 'separator' },
          { label: '退出', role: 'quit' },
        ]),
      ],
    },
    {
      label: '编辑',
      // 保留原生编辑角色的快捷键，但不在菜单栏显示。
      visible: false,
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '粘贴并匹配样式', role: 'pasteAndMatchStyle' },
        { label: '删除', role: 'delete' },
        { type: 'separator' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', role: 'reload' },
        ...(!app.isPackaged ? [
          { label: '强制重新加载', role: 'forceReload' },
          { label: '开发者工具', role: 'toggleDevTools' },
          { type: 'separator' },
        ] : []),
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '缩放窗口', role: 'zoom' },
        ...(process.platform === 'darwin' ? [
          { type: 'separator' },
          { label: '前置所有窗口', role: 'front' },
        ] : []),
      ],
    },
  );

  if (process.platform !== 'darwin') {
    template.push({
      label: '帮助',
      submenu: [{ label: '关于 Aurora', click: showAboutDialog }],
    });
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openExternalUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') void shell.openExternal(parsed.href);
  } catch { /* Ignore invalid or non-web URLs. */ }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0b0d0c',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== new URL(appUrl).origin) {
      event.preventDefault();
      openExternalUrl(url);
    }
  });
  if (!app.isPackaged) mainWindow.webContents.openDevTools({ mode: 'detach' });
  void mainWindow.loadURL(appUrl);
  mainWindow.on('closed', () => { mainWindow = undefined; });
}

async function startApp() {
  appUrl = resolveDesktopUrl(app.isPackaged);
  createWindow();
}

if (hasSingleInstance) {
  app.whenReady().then(() => {
    installApplicationMenu();
    return startApp();
  }).catch((error) => {
    console.error('[desktop] Startup failed:', error);
    dialog.showErrorBox('Aurora 启动失败', error instanceof Error ? error.message : String(error));
    app.quit();
  });
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && appUrl) createWindow();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
