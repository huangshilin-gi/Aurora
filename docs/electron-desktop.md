# Electron 桌面运行

## 运行方式

开发时在仓库根目录运行：

```bash
npm run desktop
```

它会并行启动 Next 开发服务器和 Electron 窗口。Electron 从 `electron/config.cjs` 读取开发地址，网页和桌面开发版共用同一个 Next 服务。

打包当前操作系统的桌面安装包：

```bash
npm run desktop:dist
```

安装包生成在 `release/`。打包版会加载 `electron/config.cjs` 中的 `productionUrl`，也就是正式部署后的网站地址。正式地址必须是 HTTPS；未填写时打包命令会停止，避免生成指向错误地址的安装包。

## Electron 在这里做什么

Electron 应用有两个主要部分：

- **主进程**：`electron/main.cjs` 在 Node.js 环境运行。它创建窗口，并根据开发/打包状态选择配置中的网址。
- **渲染进程**：Next/React 页面在 Chromium 窗口里运行。窗口禁用 Node 集成并启用隔离和沙箱；页面通过 HTTP 调用所加载网站的 `/api/*` 路由。

`BrowserWindow` 是主进程和渲染进程的边界。页面禁用 Node 集成并启用上下文隔离和沙箱，不通过 preload 暴露系统 API。

## 配置和动作捕捉

API 密钥只由 Next 服务端读取，不会进入 `NEXT_PUBLIC_*` 浏览器变量。`electron/config.cjs` 中的 `developmentUrl` 默认是 `http://127.0.0.1:3101`，`productionUrl` 留给正式网站。运行 `npm run desktop` 时使用开发地址，Next 开发服务从仓库根目录读取 `.env.local`，用户不需要手动填写密钥。

打包版加载 `productionUrl` 指向的网站，由同一台 Next 服务读取服务器上的 `.env.local`；Electron 安装包不包含本地 Next 服务或 API 密钥。动作捕捉使用 Chromium 内的 WebGPU/WebCodecs，不需要终端用户安装 Python；本仓库的 Python 环境只用于维护者生成 ONNX 模型资源。

## 学习入口

建议按这个顺序阅读：

1. `electron/main.cjs` 的 `app.whenReady()` 和 `createWindow()`：应用启动与窗口生命周期。
2. `resolveDesktopUrl()`：Electron 如何按开发/打包状态选择目标网址。
3. `webPreferences`：主进程和页面隔离的安全边界。
4. `electron/config.cjs` 与 `package.json` 的 electron-builder 配置：桌面包如何连接正式网站。
