export function doubaoVisionPrompt(prompt: string) {
  return [
    '请结合用户的文字和全部素材进行分析，返回清晰、可执行的中文分析结果。',
    '说明素材中的主体、场景、动作、构图、风格、可见文字和需要注意的问题。',
    '区分图片中可见的内容与其他来源提供的信息。用户描述如下：',
    prompt.trim() || '（用户未提供额外文字）',
  ].join('\n');
}

export function doubaoMarkdownAssetPrompt(name: string, text: string) {
  return `Markdown 文件「${name}」内容如下\n\n${text}`;
}
