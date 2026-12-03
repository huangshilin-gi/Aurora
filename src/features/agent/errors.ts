export class AgentResponseError extends Error {
  constructor(readonly code: 'invalid_response' | 'invalid_plan') {
    super(code);
    this.name = 'AgentResponseError';
  }
}

export function isAgentProviderTimeout(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return ('status' in error && (error.status === 408 || error.status === 504))
    || ('name' in error && (error.name === 'TimeoutError' || error.name === 'APIConnectionTimeoutError'));
}

/** Keep provider details and credentials out of the chat while distinguishing actionable failures. */
export function agentErrorMessage(error: unknown): string {
  const preserved = '画布未修改，也未提交生成。';
  if (error instanceof AgentResponseError) {
    return error.code === 'invalid_response'
      ? `对话模型未返回完整的结构化回复，请重试。${preserved}`
      : `对话模型返回的工单字段、素材引用或生成参数未通过校验，请重试。${preserved}`;
  }
  if (isAgentProviderTimeout(error)) return `对话模型请求超时，请重试。${preserved}`;
  const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
  if (status === 400 || status === 422) return `对话服务不接受当前模型调用参数，请检查模型与接口的兼容配置。${preserved}`;
  if (status === 401 || status === 403) return `对话服务鉴权失败，请检查模型密钥及访问权限。${preserved}`;
  if (status === 429) return `对话服务额度不足或请求过于频繁，请稍后重试并检查账户额度。${preserved}`;
  return `暂时无法完成对话规划，请检查模型服务连接后重试。${preserved}`;
}
