import { AIMessage, type AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import type { RunnableConfig } from '@langchain/core/runnables';
import type { Schema } from '@cfworker/json-schema';
import type OpenAI from 'openai';
import { AgentResponseError } from '@/features/agent/errors';
import { agentResponseToolName, type AgentResponse } from '@/features/agent/responses';

const arkModels = [
  { id: 'doubao-seed-evolving', model: 'doubao-seed-evolving', label: 'doubao-seed-evolving' },
  { id: 'ark-deepseek-v4-pro', model: 'deepseek-v4-pro-ga-260813', label: '（Dou）deepseek-v4-pro' },
  { id: 'doubao-seed-2-1-lite', model: 'doubao-seed-2-1-lite-260915', label: 'doubao-seed-2-1-lite' },
] as const;

const planOnlyKinds = new Set<AgentResponse['kind']>([
  'image_workflow', 'video_workflow', 'image_revision', 'image_set_workflow', 'image_set_proposal',
  'image_set_confirmation', 'storyboard_workflow', 'motion_capture_workflow',
]);

export type AgentChatModelId = 'configured' | (typeof arkModels)[number]['id'];
export type AgentChatModelOption = { id: AgentChatModelId; label: string };

type AgentTool = {
  type: 'function';
  function: { name: string; description: string; parameters: Schema; strict?: boolean };
};

type AgentTextModel = {
  strict: boolean;
  callTool: (tool: AgentTool, messages: BaseMessage[], config?: RunnableConfig) => Promise<AIMessage | AIMessageChunk>;
};

function isOfficialDeepSeek(provider: string, baseUrl?: string) {
  return baseUrl ? /^https:\/\/api\.deepseek\.com(?:\/|$)/i.test(baseUrl) : provider === 'deepseek';
}

export function getAgentChatModels(): AgentChatModelOption[] {
  const arkOptions = process.env.ARK_API_KEY?.trim() ? arkModels.map(({ id, label }) => ({ id, label })) : [];
  const configured = process.env.CHAT_MODEL?.trim();
  if (!configured) return arkOptions;

  const official = isOfficialDeepSeek(process.env.CHAT_MODEL_PROVIDER?.trim() || 'openai', process.env.CHAT_MODEL_BASE_URL?.trim());
  const configuredOption: AgentChatModelOption = {
    id: 'configured',
    label: official && configured === 'deepseek-v4-pro' ? '（官）deepseek-v4-pro' : configured,
  };
  const [preferred, ...others] = arkOptions;
  return preferred ? [preferred, configuredOption, ...others] : [configuredOption];
}

export function resolveAgentChatModel(value: unknown): AgentChatModelId | undefined {
  const models = getAgentChatModels();
  return value === undefined ? models[0]?.id : models.find(({ id }) => id === value)?.id;
}

let configuredModel: Promise<AgentTextModel> | undefined;

async function createConfiguredModel(): Promise<AgentTextModel> {
  const name = process.env.CHAT_MODEL?.trim();
  if (!name) throw new Error('未配置 CHAT_MODEL。');
  const modelProvider = process.env.CHAT_MODEL_PROVIDER?.trim() || 'openai';
  const baseUrl = process.env.CHAT_MODEL_BASE_URL?.trim();
  const temperature = Number(process.env.CHAT_MODEL_TEMPERATURE ?? '0.2');
  const strictSetting = process.env.CHAT_MODEL_STRICT_TOOLS?.trim();
  if (strictSetting && strictSetting !== 'true' && strictSetting !== 'false') {
    throw new Error('CHAT_MODEL_STRICT_TOOLS 只能设置为 true 或 false。');
  }
  const strict = strictSetting ? strictSetting === 'true' : modelProvider === 'openai' && !baseUrl;
  const { initChatModel } = await import('langchain/chat_models/universal');
  const model = await initChatModel(name, {
    modelProvider,
    apiKey: process.env.CHAT_MODEL_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || undefined,
    temperature: Number.isFinite(temperature) ? temperature : 0.2,
    // DeepSeek requires thinking to be disabled for the forced function choice.
    ...(modelProvider === 'deepseek' || isOfficialDeepSeek(modelProvider, baseUrl)
      ? { modelKwargs: { thinking: { type: 'disabled' } } } : {}),
    ...(baseUrl ? { configuration: { baseURL: baseUrl } } : {}),
  });
  return {
    strict,
    async callTool(tool, messages, config) {
      const call = model.bindTools([tool], {
        tool_choice: { type: 'function', function: { name: tool.function.name } },
        parallel_tool_calls: false,
        ...(tool.function.strict ? { strict: true } : {}),
      });
      let response: AIMessageChunk | undefined;
      for await (const chunk of await call.stream(messages, config)) response = response ? response.concat(chunk) : chunk;
      config?.signal?.throwIfAborted();
      return response ?? new AIMessage('');
    },
  };
}

async function createArkModel(model: string): Promise<AgentTextModel> {
  const apiKey = process.env.ARK_API_KEY?.trim();
  if (!apiKey) throw new Error('未配置 ARK_API_KEY。');
  const { default: ArkClient } = await import('openai');
  const client = new ArkClient({ apiKey, baseURL: process.env.ARK_BASE_URL?.trim() || 'https://ark.cn-beijing.volces.com/api/v3' });
  return {
    strict: false,
    async callTool(tool, messages, config) {
      const input = messages.map((message): OpenAI.Responses.EasyInputMessage => {
        if (typeof message.content !== 'string') throw new AgentResponseError('invalid_response');
        const role = message.type === 'ai' ? 'assistant' : message.type === 'system' ? 'system' : 'user';
        return { role, content: message.content };
      });
      const { name, description, parameters } = tool.function;
      const payload = {
        model, input, store: false, stream: false, thinking: { type: 'disabled' }, parallel_tool_calls: false,
        tools: [{ type: 'function', name, description, parameters, strict: false }],
        tool_choice: { type: 'function', name },
      } satisfies OpenAI.Responses.ResponseCreateParamsNonStreaming & { thinking: { type: 'disabled' } };
      const response = await client.responses.create(payload, { signal: config?.signal });
      config?.signal?.throwIfAborted();
      if (response.status !== 'completed' || !Array.isArray(response.output)) throw new AgentResponseError('invalid_response');

      const toolCalls = [];
      const text = [];
      for (const item of response.output) {
        if (item.type === 'function_call') {
          if (item.status && item.status !== 'completed') throw new AgentResponseError('invalid_response');
          toolCalls.push({ id: item.call_id, name: item.name, args: parseArkToolArguments(item.name, item.arguments) });
        } else if (item.type === 'message') {
          for (const part of item.content) text.push(part.type === 'output_text' ? part.text : part.refusal);
        }
      }
      return new AIMessage({ content: text.join(''), tool_calls: toolCalls,
        response_metadata: { finish_reason: toolCalls.length ? 'tool_calls' : 'stop' } });
    },
  };
}

function parseArkToolArguments(name: string, rawArguments: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(rawArguments);
  } catch {
    throw new AgentResponseError('invalid_response');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AgentResponseError('invalid_response');
  const args = value as Record<string, unknown>;
  if (name !== agentResponseToolName) return args;

  // This field's value is fixed by the response kind. The route still validates the complete work order.
  if (planOnlyKinds.has(args.kind as AgentResponse['kind']) && (args.message === undefined || args.message === 'null')) {
    return { ...args, message: null };
  }
  if ((args.kind === 'reply' || args.kind === 'clarification') && (args.plan === undefined || args.plan === 'null')) {
    return { ...args, plan: null };
  }
  return args;
}

export function getAgentTextModel(id = resolveAgentChatModel(undefined)): Promise<AgentTextModel> {
  if (id === 'configured') {
    configuredModel ??= createConfiguredModel().catch((error: unknown) => { configuredModel = undefined; throw error; });
    return configuredModel;
  }
  const arkModel = arkModels.find((model) => model.id === id);
  if (!arkModel) throw new Error('未配置可用的 Agent 对话模型。');
  return createArkModel(arkModel.model);
}
