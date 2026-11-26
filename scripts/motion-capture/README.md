# 动作捕捉模型资源

应用在浏览器内使用 WebGPU 和 WebCodecs 本地处理动作捕捉视频，终端用户无需安装 Python。运行方式和发布资源见 [WEBGPU.md](WEBGPU.md)。

只有维护者重新导出浏览器 ONNX 模型时才需要 Python。运行 `npm run setup:motion` 创建独立的模型导出环境，再运行 `npm run setup:motion:webgpu` 将模型写入 `public/models/video-depth-anything/v1/`。
