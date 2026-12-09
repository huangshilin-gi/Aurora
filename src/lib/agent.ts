import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages';
import { END, MessagesAnnotation, START, StateGraph } from '@langchain/langgraph';
import { formatAgentContent, type ClientAgentMessage } from '@/features/agent/messages';
import type { AgentPlanningContext } from '@/features/agent/plans';
import {
  AGENT_SYSTEM_PROMPT, agentPlanningContextPrompt, agentResultSummaryPrompt, agentRoutingPrompts,
  agentSkillPrompt, agentToolPrompts, productEvidencePrompt, supportingAgentSkillPrompt,
} from '@/features/agent/prompt';
import { createAgentResponseTool } from '@/features/agent/responses';
import { agentToolDeclarations, type AgentSkill, type AgentSkillTool } from '@/features/agent/skill-registry';
import { Validator, type Schema } from '@cfworker/json-schema';
import type { AgentResultSummary } from '@/lib/workflow-types';
import { getAgentTextModel, type AgentChatModelId } from './agent-models';
import type { DoubaoImageSearchCandidate } from './doubao-search';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function getAgentGraph(context: AgentPlanningContext, models: string[], videoModel = '', skill?: AgentSkill,
  supportingSkills: AgentSkill[] = [], chatModel?: AgentChatModelId) {
  const { strict, callTool } = await getAgentTextModel(chatModel);
  const tool = createAgentResponseTool(context, models, strict, videoModel, skill);

  // The only tool prepares a declarative plan; this graph has no image-generation tool.
  return new StateGraph(MessagesAnnotation)
    .addNode('assistant', async (state, config) => {
      const modelInput = [
        new SystemMessage(AGENT_SYSTEM_PROMPT),
        ...(skill ? [new SystemMessage(agentSkillPrompt(skill))] : []),
        ...supportingSkills.map((support) => new SystemMessage(supportingAgentSkillPrompt(support))),
        ...state.messages,
      ];
      return { messages: [await callTool(tool, modelInput, config)] };
    })
    .addEdge(START, 'assistant')
    .addEdge('assistant', END)
    .compile();
}

export async function routeAgentSkill(userText: string, canvasSummary: unknown, skills: AgentSkill[], signal?: AbortSignal,
  continuations: string[] = [], chatModel?: AgentChatModelId) {
  const { strict, callTool } = await getAgentTextModel(chatModel);
  const candidates = skills;
  const declaredToolIds = Object.keys(agentToolDeclarations);
  const supportingIds = candidates.filter(({ executor }) => executor === 'image-workflow').map(({ id }) => id);
  const toolName = 'select_agent_skill';
  const parameters: Schema = {
    type: 'object', additionalProperties: false,
    required: ['skillId', 'toolIds', 'searchQuery', 'confidence', 'reason', ...(supportingIds.length ? ['supportingSkillIds'] : []), ...(continuations.length ? ['continuation'] : [])],
    properties: {
      skillId: { type: 'string', enum: ['general', ...candidates.map((skill) => skill.id)] },
      toolIds: { type: 'array', uniqueItems: true, items: { type: 'string', enum: declaredToolIds } },
      searchQuery: { type: 'string', maxLength: 200, description: agentToolPrompts.routing.searchQuery },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      reason: { type: 'string', minLength: 1, maxLength: 300 },
      ...(supportingIds.length ? { supportingSkillIds: { type: 'array', uniqueItems: true, items: { type: 'string', enum: supportingIds } } } : {}),
      ...(continuations.length ? { continuation: { type: 'string', enum: ['none', 'clarify', ...continuations], description: agentToolPrompts.routing.continuation } } : {}),
    },
  };
  const tool = {
    type: 'function' as const,
    function: {
      name: toolName,
      description: agentToolPrompts.routing.tool,
      parameters,
      ...(strict ? { strict: true } : {}),
    },
  };
  const routerInput = [
    ...agentRoutingPrompts(candidates, continuations.length > 0).map((prompt) => new SystemMessage(prompt)),
    new HumanMessage(JSON.stringify({ userText, canvasSummary })),
  ];
  const result = await callTool(tool, routerInput, { signal });
  signal?.throwIfAborted();
  const calls = result.tool_calls ?? [];
  const rawSelection = calls.length === 1 && calls[0].name === toolName ? calls[0].args : undefined;
  const selectionArgs = isRecord(rawSelection) ? {
    searchQuery: '', ...(supportingIds.length ? { supportingSkillIds: [] } : {}), ...rawSelection,
    // OpenAI-compatible providers may return a skill outside the enum. Validate the tool choices independently.
    skillId: typeof rawSelection.skillId === 'string' && !candidates.some(({ id }) => id === rawSelection.skillId)
      ? 'general' : rawSelection.skillId,
  } : rawSelection;
  if (calls.length !== 1 || calls[0].name !== toolName || !new Validator(parameters).validate(selectionArgs).valid) {
    throw new Error('技能路由未返回有效结果。');
  }
  const selection = selectionArgs as { skillId: string; toolIds: AgentSkillTool[]; searchQuery: string; confidence: number; reason: string; continuation?: string; supportingSkillIds?: string[] };
  const supportingSkills = candidates.filter(({ id }) => selection.supportingSkillIds?.includes(id));
  const tools = selection.toolIds;
  const searchQuery = tools.includes('web-search') ? selection.searchQuery.trim() : undefined;
  if (selection.continuation && selection.continuation !== 'none') return { continuation: selection.continuation, tools, searchQuery, supportingSkills };
  const skill = selection.confidence >= 0.6 ? candidates.find(({ id }) => id === selection.skillId) : undefined;
  return skill || tools.length ? { skill, tools, searchQuery, supportingSkills: skill ? supportingSkills : [] } : undefined;
}

export async function organizeImageSearchCandidates(
  candidates: DoubaoImageSearchCandidate[], input: unknown, skillRules: string, signal: AbortSignal, chatModel?: AgentChatModelId,
) {
  const { callTool } = await getAgentTextModel(chatModel);
  const name = 'select_product_evidence';
  const candidateIds: Schema = { type: 'array', uniqueItems: true, maxItems: 4,
    items: { type: 'integer', minimum: 1, maximum: candidates.length } };
  const confirmedCandidateIds: Schema = { ...candidateIds, maxItems: candidates.length };
  const parameters: Schema = {
    type: 'object', additionalProperties: false, required: ['needsVision', 'confirmedCandidateIds', 'candidateIds'],
    properties: {
      needsVision: { type: 'boolean', description: agentToolPrompts.productEvidence.needsVision },
      confirmedCandidateIds: { ...confirmedCandidateIds, description: agentToolPrompts.productEvidence.confirmedCandidateIds },
      candidateIds: { ...candidateIds, description: agentToolPrompts.productEvidence.candidateIds },
    },
  };
  const result = await callTool({ type: 'function', function: { name, description: agentToolPrompts.productEvidence.tool, parameters } }, [
    new SystemMessage(productEvidencePrompt(skillRules)),
    new HumanMessage(JSON.stringify({ input, candidates: candidates.map(({ title, url, excerpt, imageUrl }, index) => ({
      id: index + 1, title, url, excerpt, hasImage: Boolean(imageUrl),
    })) })),
  ], { signal });
  signal.throwIfAborted();
  const calls = result.tool_calls ?? [];
  if (calls.length !== 1 || calls[0].name !== name || !new Validator(parameters).validate(calls[0].args).valid) {
    throw new Error('候选商品资料整理格式无效。');
  }
  const selection = calls[0].args as { needsVision: boolean; candidateIds: number[]; confirmedCandidateIds: number[] };
  const confirmedIds = new Set(selection.confirmedCandidateIds);
  return {
    needsVision: selection.needsVision,
    confirmed: selection.confirmedCandidateIds.map((id) => candidates[id - 1]),
    candidates: selection.candidateIds.filter((id) => !confirmedIds.has(id)).map((id) => candidates[id - 1]),
  };
}

export async function getAgentResultSummary(data: unknown, skillRules?: string, signal?: AbortSignal, chatModel?: AgentChatModelId): Promise<AgentResultSummary> {
  const { callTool } = await getAgentTextModel(chatModel);
  const name = 'submit_generation_summary';
  const cell: Schema = { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' };
  const parameters: Schema = {
    type: 'object', additionalProperties: false, required: ['text', 'table'],
    properties: {
      text: { ...cell, maxLength: 1800, description: agentToolPrompts.resultSummary.text },
      table: { type: ['object', 'null'], required: ['headers', 'rows'], additionalProperties: false,
        properties: {
          headers: { type: 'array', minItems: 1, maxItems: 5, items: cell },
          rows: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'array', minItems: 1, maxItems: 5, items: cell } },
        } },
    },
  };
  const result = await callTool({ type: 'function', function: { name, description: agentToolPrompts.resultSummary.tool, parameters } }, [
    new SystemMessage(agentResultSummaryPrompt(skillRules)),
    new HumanMessage(JSON.stringify(data)),
  ], { signal });
  const calls = result.tool_calls ?? [];
  if (calls.length !== 1 || calls[0].name !== name || !new Validator(parameters).validate(calls[0].args).valid) throw new Error('生成总结格式无效。');
  const summary = calls[0].args as AgentResultSummary;
  if (summary.table?.rows.some((row) => row.length !== summary.table!.headers.length)) throw new Error('生成总结表格格式无效。');
  return { text: summary.text, ...(summary.table ? { table: summary.table } : {}) };
}

/** 将客户端的纯文本消息转换为 LangChain 消息，避免直接信任任意序列化对象。 */
export function toLangChainMessages(messages: ClientAgentMessage[]): BaseMessage[] {
  return messages.map((message) => (
    message.role === 'user'
      ? new HumanMessage(formatAgentContent(message))
      : new AIMessage(message.content)
  ));
}

export function planningContextMessage(context: AgentPlanningContext, requiredReferenceNames: string[], model: string, models: string[], video?: { model: string; profile: unknown }): SystemMessage {
  const { textNodes = [], visualAssets = [], visualAnalysis, ...workflowContext } = context;
  const requiredImageReferences = requiredReferenceNames.filter((name) => context.images.some((image) => image.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()));
  const safeContext = { ...workflowContext, textNodes, visualAnalysis,
    visualAssets: visualAssets.map(({ referenceName, fileName, selected }) => ({ referenceName, fileName, selected: Boolean(selected) })) };
  return new SystemMessage(agentPlanningContextPrompt(safeContext, requiredImageReferences, model, models, video));
}
