'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Check, ChevronDown, ChevronRight, Circle, CircleAlert, LoaderCircle, MessageSquarePlus, Minus, PanelBottom, PanelRight, ScanLine, Send, Square, Upload, X } from 'lucide-react';
import { Iconfont } from '@/components/Iconfont';
import { getImagePointsCost } from '@/features/points/pricing';
import type { AgentAttachment, AgentImageSetProposal, AgentMarketingVideoProposal, AgentMessage, AgentSession, AgentWorkflowTask, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import type { AgentChatModelId, AgentChatModelOption } from '@/lib/agent-models';
import { agentMaterialAccept } from '@/features/agent/materials';
import { getAgentOutputNodeId, getAgentTaskStatus } from '@/features/agent/workflows';
import { extractMentionedReferenceNames } from '@/features/image-generation/references';
import { useElasticPopover } from '@/components/elastic-dialog-motion';
import { getPromptNodeText } from '@/lib/workflow-prompts';
import { PromptReferenceEditor, PromptReferenceText, ReferenceVideoThumbnail, type PromptReferenceCandidate, type PromptReferenceEditorHandle, type PromptTextNodeReference } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { AgentMaterialTags, AgentTextReferences } from './AgentMaterialList';
import { AgentGenerationResult, AgentOutputThumbnail, getAgentTaskOutputs } from './AgentGenerationResult';
import { AgentGenerationPicker } from './AgentGenerationPicker';
import { AgentChatModelPicker } from './AgentChatModelPicker';
import { PromptLibraryButton } from '@/components/prompts/PromptLibraryButton';
import { MarkdownMessage } from './MarkdownMessage';
import type { useAgentGenerationSettings } from '@/features/agent/use-agent-generation-settings';
import styles from './AgentPanel.module.css';

const suggestions = ['帮我搭建一个文生图流程', '帮我搭建一个文生视频流程', '根据参考视频复刻人物动作'];

type AgentPromptCandidate = PromptReferenceCandidate & { canvasNodeId?: string };
export type AgentComposerReference =
  | { kind: 'media'; candidate: AgentPromptCandidate }
  | { kind: 'text'; reference: PromptTextNodeReference };
type AgentPromptSelectionState = {
  selectedNames: Set<string>;
  autoInsertedNames: Map<string, string>;
};

function appendPromptReference(prompt: string, referenceName: string) {
  const base = prompt.trimEnd();
  return `${base}${base ? ' ' : ''}@${referenceName} `;
}

function removePromptReference(prompt: string, referenceName: string) {
  const escapedName = referenceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [...prompt.matchAll(new RegExp(`@${escapedName}(?![\\p{L}\\p{N}_-])`, 'giu'))];
  if (!matches.length) return prompt;

  let result = prompt;
  for (const match of matches.reverse()) {
    let start = match.index!;
    let end = start + match[0].length;
    const previous = result[start - 1] ?? '';
    const next = result[end] ?? '';
    if (/\s/u.test(previous)) {
      start -= 1;
    } else if (!previous && /\s/u.test(next)) {
      end += 1;
    }
    result = result.slice(0, start) + result.slice(end);
  }

  return result;
}

function getSessionTitle(session: AgentSession) {
  const firstTask = session.messages.map((message) => message.workflow ?? message.workflows?.[0]).find((task) => task !== undefined);
  const hasUserQuestion = session.messages.some((message) => message.role === 'user');
  return firstTask?.plan.title.trim() || (session.title === '默认会话' || !hasUserQuestion ? '新会话' : session.title || '新会话');
}

function getVisibleMessageText(message: AgentMessage) {
  if (!message.skillCallout) return message.text;
  const prefixes = [
    `使用技能：${message.skillCallout.name}`,
    `使用技能: ${message.skillCallout.name}`,
  ];
  const prefix = prefixes.find((value) => message.text.startsWith(value));
  return prefix ? message.text.slice(prefix.length).trimStart() : message.text;
}

function getMessageMaterialTags(message: AgentMessage, candidates: PromptReferenceCandidate[]) {
  const mentionedNames = new Set(extractMentionedReferenceNames(message.text).map((name) => name.toLocaleLowerCase()));
  return (message.attachments ?? []).flatMap((asset) => {
    const referenceName = candidates.find((candidate) => candidate.nodeId === asset.url)?.referenceName;
    if (referenceName && mentionedNames.has(referenceName.toLocaleLowerCase())) return [];
    return [{ ...asset, name: referenceName ? `@${referenceName}` : asset.name }];
  });
}

function groupLegacyImageSetMessages(messages: AgentMessage[]) {
  const proposalByNode = new Map<string, string>();
  for (const { imageSetProposal } of messages) {
    if (imageSetProposal?.status !== 'confirmed') continue;
    for (const item of imageSetProposal.items) proposalByNode.set(`image-${imageSetProposal.id}-${item.id}`, imageSetProposal.id);
  }
  if (!proposalByNode.size) return messages;

  const visibleMessages: AgentMessage[] = [];
  let previousProposal: string | undefined;
  for (const message of messages) {
    const { workflow, ...rest } = message;
    const proposal = workflow && !workflow.revision && message.role === 'assistant' && !message.workflows?.length
      ? proposalByNode.get(getAgentOutputNodeId(workflow)) : undefined;
    if (proposal && workflow) {
      const previousGroup = visibleMessages.at(-1)?.workflows;
      if (proposal === previousProposal && previousGroup) previousGroup.push(workflow);
      else visibleMessages.push({ ...rest, workflows: [workflow] });
    } else {
      visibleMessages.push(message);
    }
    previousProposal = proposal;
  }
  return visibleMessages;
}

function getImageSetProductInfoRows(productInfo: AgentImageSetProposal['productInfo']) {
  if (!productInfo) return [];
  if (Array.isArray(productInfo)) return productInfo;
  return [
    { label: '商品', values: [productInfo.product] },
    { label: '类目', values: [productInfo.category] },
    { label: '卖点池', values: productInfo.sellingPoints },
    { label: '服务人群', values: [productInfo.audience] },
    { label: '使用场景', values: productInfo.usageScenarios },
  ];
}

function getLoadingLabel(message: AgentMessage) {
  const skill = message.skillCallout;
  const stage = skill?.stage ?? message.executionSteps?.at(-1)?.id;
  const progress = stage === 'research' ? '正在查找资料…'
    : stage === 'vision' ? '正在分析素材…'
      : stage === 'planning' ? '正在整理方案…'
        : stage === 'generation' ? '正在生成…' : '正在思考…';
  const skills = skill ? [skill.name, ...(skill.supportingSkills ?? []).map(({ name }) => name)] : [];
  return skills.length ? `使用技能：${skills.join(' + ')} · ${progress}` : progress;
}

function ImageWorkflowGroup({ tasks, nodes, nodesById, edges, onFocusNode }: {
  tasks: NonNullable<AgentMessage['workflows']>;
  nodes: WorkflowNode[];
  nodesById: Map<string, WorkflowNode>;
  edges: WorkflowEdge[];
  onFocusNode: (id: string) => void;
}) {
  const entries = tasks.flatMap((task) => {
    if (task.kind !== 'image' && task.kind !== undefined) return [];
    const node = nodesById.get(task.imageNodeId);
    const status = getAgentTaskStatus(task, nodes, edges);
    const outputs = status === 'succeeded' ? getAgentTaskOutputs(task, node, nodesById) : [];
    const count = task.plan.count ?? 1;
    const points = task.result?.pointsSpent ?? (outputs.length ? getImagePointsCost(task.plan.model, outputs.length) : undefined);
    return [{ task, node, status, outputs, count, points }];
  });
  const totalImages = entries.reduce((total, entry) => total + entry.count, 0);
  const completedImages = entries.reduce((total, entry) => total + (entry.status === 'succeeded' ? entry.outputs.length : 0), 0);
  const issueImages = entries.reduce((total, entry) => {
    const hasIssue = entry.status === 'failed' || entry.status === 'stale' || entry.status === 'cancelled' || entry.status === 'superseded';
    return total + (hasIssue ? Math.max(0, entry.count - entry.outputs.length)
      : entry.status === 'succeeded' ? Math.max(0, entry.count - entry.outputs.length) : 0);
  }, 0);
  const isGenerating = entries.some((entry) => entry.status === 'generating');
  const isWaiting = entries.some((entry) => entry.status === 'ready');
  const totalPoints = entries.every((entry) => entry.points !== undefined)
    ? entries.reduce((total, entry) => total + (entry.points ?? 0), 0) : undefined;
  const progressLabel = isGenerating
    ? `正在生成 · 已完成 ${completedImages}/${totalImages} 张`
    : isWaiting ? `等待生成 · 已完成 ${completedImages}/${totalImages} 张`
      : issueImages ? `已生成 ${completedImages}/${totalImages} 张 · ${issueImages} 张未完成`
        : `${completedImages} 张图片已生成`;
  const taskList = (
    <ol className="grid gap-4">
      {entries.map(({ task, node, status, outputs, count, points }) => (
        <li key={task.id} className="min-w-0">
          <div className="grid min-w-0 gap-2">
            <div className="flex min-h-8 min-w-0 items-center gap-2 text-[14px] text-secondary" role="status">
              <button type="button" onClick={() => onFocusNode(outputs[0]?.nodeId ?? task.imageNodeId)}
                disabled={!nodesById.has(outputs[0]?.nodeId ?? task.imageNodeId)}
                title={`在画布中定位${task.plan.title}`}
                aria-label={`在画布中定位${task.plan.title}`}
                className="group/target flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-white disabled:cursor-default">
                <span className="relative grid size-6 shrink-0 place-items-center">
                  <span className="group-hover/target:invisible group-focus-visible/target:invisible">
                    {status === 'succeeded' ? <AgentOutputThumbnail media={outputs[0]?.media} />
                      : status === 'failed' || status === 'stale' ? <CircleAlert size={15} className="text-red-300" aria-hidden="true" />
                        : status === 'cancelled' || status === 'superseded' ? <Circle size={15} className="text-muted" aria-hidden="true" />
                          : <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" />}
                  </span>
                  <Iconfont name="icon-dingwei" size={16} className="absolute hidden text-ink group-hover/target:block group-focus-visible/target:block" />
                </span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere] cursor-pointer">{status === 'generating' ? `正在生成：${task.plan.title}`
                  : status === 'ready' ? `正在准备：${task.plan.title}` : status === 'cancelled' ? `已停止：${task.plan.title}`
                    : status === 'superseded' ? `已有新版本：${task.plan.title}` : task.plan.title}{count > 1 ? ` · ${count} 张` : ''}</span>
              </button>
              {points !== undefined ? <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-muted"><Iconfont name="icon-jifen" size={14} />{points}</span> : null}
            </div>
            {status === 'failed' || status === 'stale' ? <p role="alert" className="break-words text-[14px] leading-relaxed text-red-200">{node?.data.imageError || task.error || '生成已停止，请检查画布后重试。'}</p> : null}
            {status === 'cancelled' ? <p className="text-[14px] text-muted">已停止</p> : null}
            {status === 'superseded' ? <p className="text-[14px] text-muted">已有新版本</p> : null}
          </div>
        </li>
      ))}
    </ol>
  );

  return (
    <section aria-label="图片生成状态" className="w-full min-w-0">
      {totalImages >= 4 ? (
        <details className="group/image-workflow min-w-0 text-[14px] text-secondary">
          <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-2 text-secondary transition-colors hover:bg-white/[.06] focus-visible:outline-2 focus-visible:outline-white [&::-webkit-details-marker]:hidden">
            {isGenerating ? <LoaderCircle size={15} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" />
              : issueImages ? <CircleAlert size={15} className="shrink-0 text-red-300" aria-hidden="true" />
                : isWaiting ? <Circle size={15} className="shrink-0 text-muted" aria-hidden="true" />
                  : <Check size={15} className="shrink-0 text-secondary" aria-hidden="true" />}
            <span className="min-w-0 flex-1 truncate">{progressLabel}</span>
            {totalPoints !== undefined ? <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-muted" title={`合计 ${totalPoints} 积分`}><Iconfont name="icon-jifen" size={14} />{totalPoints}</span> : null}
            <ChevronDown size={15} className="shrink-0 transition-transform group-open/image-workflow:rotate-180" aria-hidden="true" />
          </summary>
          <div className="mt-2">{taskList}</div>
        </details>
      ) : taskList}
    </section>
  );
}

function CanvasToolTaskStatus({ task, nodes, edges, candidates, onFocusNode }: {
  task: Extract<AgentWorkflowTask, { kind: 'storyboard' | 'motion-capture' }>;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  candidates: PromptReferenceCandidate[];
  onFocusNode: (id: string) => void;
}) {
  const nodeId = getAgentOutputNodeId(task);
  const node = nodes.find((item) => item.id === nodeId);
  const status = getAgentTaskStatus(task, nodes, edges);
  const isStoryboard = task.kind === 'storyboard';
  const detail = isStoryboard ? `${task.plan.rows}×${task.plan.columns} · ${task.plan.rows * task.plan.columns} 张分镜`
    : `${task.plan.quality === 'low' ? '低精度' : task.plan.quality === 'high' ? '高精度' : '中精度'} · ${task.plan.contrast.toFixed(2)}× · ${task.plan.invert ? '近黑远白' : '近白远黑'}`;
  const error = isStoryboard ? node?.data.storyboardError : node?.data.motionCaptureError;
  const locateLabel = `在画布中定位${task.plan.title}`;
  const locate = () => onFocusNode(nodeId);
  const title = status === 'generating' ? `正在处理：${task.plan.title}` : task.plan.title;
  const hasError = status === 'failed' || status === 'stale';
  const notice = hasError ? <p role="alert" className="mt-1 break-words text-[12px] leading-relaxed text-red-200">{error || task.error || '工具执行失败。'}</p>
    : status === 'cancelled' ? <p className="mt-1 text-[12px] text-muted">已停止</p> : null;

  if (!isStoryboard) {
    const source = node?.data.motionCaptureSourceIsDirect ? node.data.motionCaptureInputMedia
      : nodes.find(({ id }) => id === node?.data.motionCaptureSourceNodeId)?.data.media;
    const sourceCandidate = candidates.find(({ mediaKind, referenceName }) => mediaKind === 'video'
      && referenceName.toLowerCase() === task.plan.sourceVideoName.toLowerCase());
    const posterUrl = source?.kind === 'video' ? source.posterUrl : sourceCandidate?.posterUrl;
    const sourceExists = source?.kind === 'video' || Boolean(sourceCandidate);
    const preview = hasError ? <CircleAlert size={15} className="text-red-300" aria-hidden="true" />
      : status === 'cancelled' || status === 'superseded' ? <Circle size={15} className="text-muted" aria-hidden="true" />
        : sourceExists ? <ReferenceVideoThumbnail posterUrl={posterUrl} className="size-6 rounded-[4px]" />
          : status === 'generating' ? <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" />
            : <ScanLine size={15} aria-hidden="true" />;

    return (
      <div role="status" className="min-w-0 rounded-lg bg-white/[.04] text-[14px] text-secondary">
        <button type="button" onClick={locate} disabled={!node} aria-label={locateLabel} title={locateLabel}
          className="group/target flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left enabled:cursor-pointer focus-visible:outline-2 focus-visible:outline-white">
          <span className="relative grid size-6 shrink-0 place-items-center">
            <span className="group-enabled/target:group-hover/target:invisible group-focus-visible/target:invisible">{preview}</span>
            <Iconfont name="icon-dingwei" size={16} className="absolute hidden text-ink group-enabled/target:group-hover/target:block group-focus-visible/target:block" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block break-words font-medium text-ink">{title}</span>
            <span className="mt-0.5 block text-[12px] text-muted">{detail}</span>
          </span>
        </button>
        {notice ? <div className="pb-2 pl-[42px] pr-2.5">{notice}</div> : null}
      </div>
    );
  }

  return (
    <div role="status" className="flex min-w-0 items-start gap-2 rounded-lg bg-white/[.04] px-2.5 py-2 text-[14px] text-secondary">
      <button type="button" onClick={locate} disabled={!node} aria-label={locateLabel} title={locateLabel}
        className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-sm focus-visible:outline-2 focus-visible:outline-white disabled:cursor-default">
        {status === 'generating' ? <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" />
          : status === 'succeeded' ? <Check size={15} aria-hidden="true" />
            : status === 'cancelled' || status === 'superseded' ? <Circle size={15} className="text-muted" aria-hidden="true" />
              : status === 'failed' || status === 'stale' ? <CircleAlert size={15} className="text-red-300" aria-hidden="true" />
                : <Iconfont name="icon-chaifenfenjing" size={15} />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="break-words font-medium text-ink">{title}</div>
        <div className="mt-0.5 text-[12px] text-muted">{detail}</div>
        {notice}
      </div>
    </div>
  );
}

function ImageSetProposalCard({ proposal, candidates }: {
  proposal: AgentImageSetProposal;
  candidates: AgentPromptCandidate[];
}) {
  const productInfoRows = getImageSetProductInfoRows(proposal.productInfo);
  const rows = [...proposal.items.reduce((groups, item) => {
    const group = groups.get(item.slot) ?? [];
    group.push(item);
    groups.set(item.slot, group);
    return groups;
  }, new Map<string, AgentImageSetProposal['items']>())];

  if (proposal.status === 'replaced') return null;

  return (
    <section className="w-full min-w-0" aria-label="图片组方案">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <h3 className="min-w-0 text-[14px] font-semibold text-ink">{proposal.title} · {proposal.items.length} 张</h3>
        {proposal.status === 'confirmed' ? <span className="shrink-0 text-[12px] text-muted">已确认</span> : null}
      </div>
      <details open className="group/plan mt-2 min-w-0 text-[14px] text-secondary">
        <summary className="flex min-h-9 cursor-pointer items-center gap-2 text-secondary focus-visible:outline-2 focus-visible:outline-white">查看方案详情 <ChevronRight size={14} className="shrink-0 transition-transform group-open/plan:rotate-90" aria-hidden="true" /></summary>
        <div className="mt-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
          <MarkdownMessage content={proposal.summary} candidates={candidates} />
          {productInfoRows.length ? (
            <section aria-labelledby={`product-info-${proposal.id}`}>
              <h4 id={`product-info-${proposal.id}`} className="font-semibold text-ink">
                {proposal.skillId === 'ecommerce-image-set' ? '提取的商品信息' : '设计要点'}
              </h4>
              <dl className="mt-2 grid gap-2">
                {productInfoRows.map((row, index) => (
                  <div key={`${row.label}-${index}`} className="flex min-w-0 flex-wrap gap-x-2">
                    <dt className="shrink-0 font-semibold text-ink">
                      {row.referenceNames?.length ? <span className="mr-1 text-muted">{row.referenceNames.map((name) => `@${name}`).join('、')}</span> : null}
                      {row.label}
                    </dt>
                    <dd className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {row.values.length <= 1 ? row.values[0] || '未提供'
                        : <ol className="list-inside list-decimal space-y-1">{row.values.map((value, valueIndex) => <li key={valueIndex} className="break-words">{value}</li>)}</ol>}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
          <section aria-label="图片方案">
            <h4 className="font-semibold text-ink">图片方案（共 {proposal.items.length} 张）</h4>
            <div data-image-set-table-scroll className="canvas-hover-scrollbar mt-2 block w-full min-w-0 max-w-full overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-left">
                <thead>
                  <tr className="text-ink">
                    <th scope="col" className="border border-white/[.12] px-3 py-2 font-semibold">图位</th>
                    <th scope="col" className="w-20 border border-white/[.12] px-3 py-2 font-semibold">数量</th>
                    <th scope="col" className="border border-white/[.12] px-3 py-2 font-semibold">内容方向</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([slot, items]) => (
                    <tr key={slot}>
                      <th scope="row" className="border border-white/[.12] px-3 py-2 font-medium text-ink">{slot}</th>
                      <td className="border border-white/[.12] px-3 py-2 tabular-nums">{items.length}</td>
                      <td className="border border-white/[.12] px-3 py-2 [overflow-wrap:anywhere]">{items.map((item) => item.direction).join('；')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <p className="leading-relaxed"><span className="font-semibold text-ink">整体风格</span>：{proposal.globalStyle}</p>
          <p className="leading-relaxed">{proposal.status === 'confirmed'
            ? '已按此方案开始生成，进度和结果会显示在下方。'
            : '回复“确认”即可按此方案开始生成，也可以继续提出修改。'}</p>
        </div>
      </details>
    </section>
  );
}

function MarketingVideoProposalCard({ proposal, candidates }: { proposal: AgentMarketingVideoProposal; candidates: AgentPromptCandidate[] }) {
  if (proposal.status === 'replaced') return null;
  let elapsedSeconds = 0;
  const shots = proposal.shots.map((shot, index) => {
    const start = elapsedSeconds;
    elapsedSeconds += shot.durationSeconds;
    return { ...shot, index, start, end: elapsedSeconds };
  });
  const formatTimecode = (seconds: number) => `00:${String(seconds).padStart(2, '0')}`;

  return (
    <section className="w-full min-w-0" aria-label="营销视频方案">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <h3 className="min-w-0 text-[14px] font-semibold text-ink">{proposal.title} · {proposal.videoPlan.duration} 秒</h3>
        {proposal.status === 'confirmed' ? <span className="shrink-0 text-[12px] text-muted">已确认</span> : null}
      </div>
      <details open className="group/marketing-plan mt-2 min-w-0 text-[14px] text-secondary">
        <summary className="flex min-h-9 cursor-pointer items-center gap-2 text-secondary focus-visible:outline-2 focus-visible:outline-white">
          查看分镜与生成参数 <ChevronRight size={14} className="shrink-0 transition-transform group-open/marketing-plan:rotate-90" aria-hidden="true" />
        </summary>
        <div className="mt-2 grid min-w-0 gap-4">
          <MarkdownMessage content={proposal.summary} candidates={candidates} />
          <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
            {[
              ['推广目标', proposal.objective], ['表现形式', proposal.format], ['受众', proposal.audience],
              ['平台与市场', `${proposal.platform} · ${proposal.market}`],
            ].map(([label, value]) => (
              <div key={label} className="min-w-0 [overflow-wrap:anywhere]">
                <dt className="font-semibold text-ink">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {proposal.keySellingPoints.length ? <p className="leading-relaxed"><span className="font-semibold text-ink">核心卖点</span>：{proposal.keySellingPoints.join('、')}</p> : null}
          <p className="leading-relaxed"><span className="font-semibold text-ink">行动引导</span>：{proposal.callToAction}</p>
          <ol className="grid gap-2">
            {shots.map((shot) => (
              <li key={`${proposal.id}-shot-${shot.index}`} className="min-w-0 rounded-lg border border-white/[.1] bg-white/[.025] p-3">
                <h4 className="font-semibold text-ink">镜头 {shot.index + 1} · {formatTimecode(shot.start)}–{formatTimecode(shot.end)}</h4>
                <dl className="mt-2 grid gap-1.5">
                  <div><dt className="inline font-semibold text-ink">画面：</dt><dd className="inline [overflow-wrap:anywhere]">{shot.visual}</dd></div>
                  <div><dt className="inline font-semibold text-ink">拍法：</dt><dd className="inline [overflow-wrap:anywhere]">{shot.camera}</dd></div>
                  <div><dt className="inline font-semibold text-ink">产品动作：</dt><dd className="inline [overflow-wrap:anywhere]">{shot.productAction}</dd></div>
                  {shot.dialogue ? <div><dt className="inline font-semibold text-ink">口播/对白：</dt><dd className="inline [overflow-wrap:anywhere]">{shot.dialogue}</dd></div> : null}
                  {shot.onScreenText ? <div><dt className="inline font-semibold text-ink">屏幕文字：</dt><dd className="inline [overflow-wrap:anywhere]">{shot.onScreenText}</dd></div> : null}
                  {shot.sound ? <div><dt className="inline font-semibold text-ink">声音提示：</dt><dd className="inline [overflow-wrap:anywhere]">{shot.sound}</dd></div> : null}
                  <div><dt className="inline font-semibold text-ink">素材来源：</dt><dd className="inline [overflow-wrap:anywhere]">{shot.sourceNames.length
                    ? shot.sourceNames.map((name) => `@${name}`).join('、') : '无，按文字描述生成'}</dd></div>
                </dl>
              </li>
            ))}
          </ol>
          {proposal.continuityNotes ? <p className="leading-relaxed"><span className="font-semibold text-ink">一致性锚点</span>：{proposal.continuityNotes}</p> : null}
          <p className="leading-relaxed">
            <span className="font-semibold text-ink">生成参数</span>：{proposal.videoPlan.aspectRatio} · {proposal.videoPlan.resolution} · {proposal.videoPlan.model}
            {proposal.videoPlan.useDepth ? ' · 含深度捕捉' : ''}
          </p>
          <p className="leading-relaxed"><span className="font-semibold text-ink">引用素材</span>：{proposal.videoPlan.referenceNames.length
            ? proposal.videoPlan.referenceNames.map((name) => `@${name}`).join('、') : '无，按文字描述生成'}</p>
          <details className="group/prompt min-w-0">
            <summary className="flex min-h-9 cursor-pointer items-center gap-2 text-secondary focus-visible:outline-2 focus-visible:outline-white">
              查看完整视频提示词 <ChevronRight size={14} className="shrink-0 transition-transform group-open/prompt:rotate-90" aria-hidden="true" />
            </summary>
            <p className="whitespace-pre-wrap break-words rounded-lg bg-white/[.03] p-3 leading-relaxed">{proposal.videoPlan.prompt}</p>
          </details>
          <p className="leading-relaxed">{proposal.status === 'confirmed'
            ? '方案已确认，正在启动视频工作流。'
            : '回复“确认”即可按此方案开始生成，也可以继续提出修改。'}</p>
        </div>
      </details>
    </section>
  );
}

function AgentPanelResizeHandle({ bottom, panelId }: { bottom: boolean; panelId: string }) {
  const drag = useRef<{ pointerId: number; position: number; size: number } | null>(null);
  const dimension = bottom ? 'height' : 'width';
  const getSize = (panel: HTMLElement) => bottom ? panel.offsetHeight : panel.offsetWidth;
  const setSize = (handle: HTMLDivElement, size: number) => {
    const canvas = handle.parentElement?.parentElement;
    if (!canvas) return;
    const max = bottom ? canvas.clientHeight : canvas.clientWidth / 2;
    canvas.style.setProperty(`--canvas-agent-resize-${dimension}`, `${Math.max(0, Math.min(size, max))}px`);
  };
  const positionOf = (event: ReactPointerEvent<HTMLDivElement>) => bottom ? event.clientY : event.clientX;

  return (
    <div role="separator" aria-controls={panelId} aria-orientation={bottom ? 'horizontal' : 'vertical'}
      aria-label={bottom ? '调整 AI助手高度' : '调整 AI助手宽度'} tabIndex={0}
      className={`${styles.handle} ${bottom ? styles.heightHandle : styles.widthHandle} pointer-events-auto`}
      onPointerDown={(event) => {
        const handle = event.currentTarget;
        if (event.button !== 0 || drag.current || !handle.parentElement) return;
        event.preventDefault();
        event.stopPropagation();
        drag.current = { pointerId: event.pointerId, position: positionOf(event), size: getSize(handle.parentElement) };
        handle.setPointerCapture(event.pointerId);
        handle.dataset.dragging = '';
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointerId === event.pointerId) setSize(event.currentTarget, start.size + start.position - positionOf(event));
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current = null;
        delete event.currentTarget.dataset.dragging;
      }}
      onKeyDown={(event) => {
        const panel = event.currentTarget.parentElement;
        if (!panel) return;
        const size = getSize(panel);
        const bigger = bottom ? 'ArrowUp' : 'ArrowLeft';
        const smaller = bottom ? 'ArrowDown' : 'ArrowRight';
        const nextSize = event.key === bigger ? size + 24
          : event.key === smaller ? size - 24
          : event.key === 'Home' ? 0
          : event.key === 'End' ? Number.POSITIVE_INFINITY : undefined;
        if (nextSize === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        setSize(event.currentTarget, nextSize);
      }} />
  );
}

export function AgentPanel({
  isOpen, messages, prompt, isLoading, streamingMessageId, onPromptChange, onSend, onStop, onToggle, chatModel, chatModels, onChatModelChange,
  dockedBottom, onToggleDock,
  attachments, isUploading, uploadError, onUpload, onRemoveAttachment,
  imageCandidates, activeNodeId, nodes, edges, onFocusNode,
  generation, sessions, draftSession, activeSessionId, onSelectSession, onNewSession, onDeleteSession,
  composerReferences, onComposerReferencesAdded,
}: {
  isOpen: boolean;
  messages: AgentMessage[];
  prompt: string;
  isLoading: boolean;
  streamingMessageId: string | null;
  chatModel?: AgentChatModelOption;
  chatModels: AgentChatModelOption[];
  onChatModelChange: (id: AgentChatModelId) => void;
  onPromptChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onToggle: () => void;
  dockedBottom: boolean;
  onToggleDock: () => void;
  attachments: AgentAttachment[];
  isUploading: boolean;
  uploadError: string;
  onUpload: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  imageCandidates: AgentPromptCandidate[];
  activeNodeId: string | null;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  onFocusNode: (id: string) => void;
  generation: ReturnType<typeof useAgentGenerationSettings>;
  sessions: AgentSession[];
  draftSession: AgentSession | null;
  activeSessionId: string;
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
  onDeleteSession: (id: string) => void;
  composerReferences: { sessionId: string; items: AgentComposerReference[] } | null;
  onComposerReferencesAdded: (batch: NonNullable<typeof composerReferences>) => void;
}) {
  const materialInput = useRef<HTMLInputElement>(null);
  const promptEditor = useRef<PromptReferenceEditorHandle>(null);
  const uploadSession = useRef<string | null>(null);
  const conversation = useRef<HTMLDivElement>(null);
  const conversationContent = useRef<HTMLDivElement>(null);
  const followConversation = useRef(true);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const sessionSelector = useRef<HTMLDivElement>(null);
  const sessionTrigger = useRef<HTMLButtonElement>(null);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const panelId = useId();
  const sessionMenuId = useId();
  const panelPresent = useElasticPopover(isOpen, true, panel, trigger);
  const [textReferences, setTextReferences] = useState<PromptTextNodeReference[]>([]);
  const promptSelectionBySession = useRef(new Map<string, AgentPromptSelectionState>());
  const activeSession = sessions.find((session) => session.id === activeSessionId)
    ?? (draftSession?.id === activeSessionId ? draftSession : undefined);
  const activeTitle = activeSession ? getSessionTitle({ ...activeSession, messages }) : '新会话';
  const visibleMessages = useMemo(() => groupLegacyImageSetMessages(messages).filter((message) =>
    !(message.role === 'assistant' && message.text.trim() === '已确认方案。'
      && !message.workflow && !message.workflows?.length && !message.imageSetProposal)), [messages]);
  const textNodes = useMemo(() => nodes.flatMap((node) => {
    if (node.data.kind !== 'prompt') return [];
    const content = getPromptNodeText(node);
    return content ? [{ nodeId: node.id, title: node.data.title || '文本', content }] : [];
  }), [nodes]);
  const selectedMediaCandidates = useMemo(() => {
    if (!activeNodeId) return [];
    const foundNodeIds = new Set<string>();
    const foundReferenceNames = new Set<string>();
    return imageCandidates.filter((candidate) => {
      const nodeId = candidate.canvasNodeId;
      if (!nodeId || nodeId !== activeNodeId || !candidate.canReference || foundNodeIds.has(nodeId)) return false;
      foundNodeIds.add(nodeId);
      const referenceName = candidate.referenceName.toLocaleLowerCase();
      if (foundReferenceNames.has(referenceName)) return false;
      foundReferenceNames.add(referenceName);
      return true;
    });
  }, [activeNodeId, imageCandidates]);
  const draftMaterials = useMemo(() => {
    const candidatesByUrl = new Map(imageCandidates.map((candidate) => [candidate.nodeId, candidate]));
    return attachments.flatMap(({ id, url }) => {
      const candidate = candidatesByUrl.get(url);
      return candidate?.canReference || candidate?.uploadStatus ? [{ id, candidate }] : [];
    });
  }, [attachments, imageCandidates]);
  useLayoutEffect(() => {
    const atCursor = uploadSession.current === activeSessionId;
    if (!isUploading) uploadSession.current = null;
    if (!isOpen || !draftMaterials.length) return;
    const mentioned = new Set(extractMentionedReferenceNames(prompt).map((name) => name.toLowerCase()));
    const missing = draftMaterials.map(({ candidate }) => candidate).filter(({ referenceName }) => {
      const name = referenceName.toLowerCase();
      if (mentioned.has(name)) return false;
      mentioned.add(name);
      return true;
    });
    promptEditor.current?.insertReferences(missing, atCursor);
  }, [activeSessionId, draftMaterials, isOpen, isUploading, prompt]);
  // Canvas selections supply temporary tags. Explicit additions from the asset menu
  // enter the same draft as manual @ mentions and survive later canvas selections.
  useEffect(() => {
    let selectionState = promptSelectionBySession.current.get(activeSessionId);
    if (!selectionState) {
      selectionState = { selectedNames: new Set(), autoInsertedNames: new Map() };
      promptSelectionBySession.current.set(activeSessionId, selectionState);
    }

    const currentSelectedNames = new Map(selectedMediaCandidates.map((candidate) => [
      candidate.referenceName.toLocaleLowerCase(), candidate.referenceName,
    ]));
    const mentionedNames = new Set(extractMentionedReferenceNames(prompt).map((name) => name.toLocaleLowerCase()));
    let nextPrompt = prompt;

    for (const [key, autoInsertedName] of selectionState.autoInsertedNames) {
      if (currentSelectedNames.has(key)) continue;
      if (mentionedNames.has(key)) {
        nextPrompt = removePromptReference(nextPrompt, autoInsertedName);
        mentionedNames.delete(key);
      }
      selectionState.autoInsertedNames.delete(key);
    }

    for (const [referenceKey, referenceName] of currentSelectedNames) {
      if (selectionState.selectedNames.has(referenceKey) || mentionedNames.has(referenceKey)) continue;
      nextPrompt = appendPromptReference(nextPrompt, referenceName);
      mentionedNames.add(referenceKey);
      selectionState.autoInsertedNames.set(referenceKey, referenceName);
    }

    selectionState.selectedNames = new Set(currentSelectedNames.keys());
    if (nextPrompt !== prompt) onPromptChange(nextPrompt);
  }, [activeSessionId, onPromptChange, prompt, selectedMediaCandidates]);
  const addTextReference = (node: PromptTextNodeReference) => {
    setTextReferences((current) => current.some(({ nodeId }) => nodeId === node.nodeId) ? current : [...current, node]);
  };
  useEffect(() => { setTextReferences([]); }, [activeSessionId]);
  const addedComposerBatch = useRef<typeof composerReferences>(null);
  useEffect(() => {
    if (!isOpen || !composerReferences || composerReferences.sessionId !== activeSessionId
      || addedComposerBatch.current === composerReferences) return;
    // Let the opening panel and its initial selection finish mounting before moving the caret.
    const frame = requestAnimationFrame(() => {
      const editor = promptEditor.current;
      if (!editor) return;
      addedComposerBatch.current = composerReferences;
      const selectionState = promptSelectionBySession.current.get(activeSessionId);
      for (const request of composerReferences.items) {
        if (request.kind === 'text') {
          editor.insertTextReference(request.reference);
          continue;
        }
        const { candidate } = request;
        const key = candidate.referenceName.toLocaleLowerCase();
        const temporary = selectionState?.autoInsertedNames.has(key) ? new Set([key]) : undefined;
        if (editor.insertReferences([candidate], true, temporary)) selectionState?.autoInsertedNames.delete(key);
      }
      onComposerReferencesAdded(composerReferences);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeSessionId, composerReferences, isOpen, onComposerReferencesAdded]);
  const changePrompt = (value: string) => {
    const selectionState = promptSelectionBySession.current.get(activeSessionId);
    if (selectionState) {
      const remaining = new Set(extractMentionedReferenceNames(value).map((name) => name.toLocaleLowerCase()));
      for (const referenceKey of selectionState.autoInsertedNames.keys()) {
        if (!remaining.has(referenceKey)) selectionState.autoInsertedNames.delete(referenceKey);
      }
    }
    if (draftMaterials.length) {
      const remaining = new Set(extractMentionedReferenceNames(value).map((name) => name.toLowerCase()));
      const previous = new Set(extractMentionedReferenceNames(prompt).map((name) => name.toLowerCase()));
      for (const { id, candidate } of draftMaterials) {
        const name = candidate.referenceName.toLowerCase();
        if (previous.has(name) && !remaining.has(name)) onRemoveAttachment(id);
      }
    }
    onPromptChange(value);
  };
  useEffect(() => {
    if (!followConversation.current || !conversation.current) return;
    conversation.current.scrollTop = conversation.current.scrollHeight;
    setShowScrollToBottom(false);
  }, [messages, isLoading, isOpen]);
  useEffect(() => {
    const content = conversationContent.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      const element = conversation.current;
      if (!element) return;
      if (followConversation.current) {
        element.scrollTop = element.scrollHeight;
        setShowScrollToBottom(false);
        return;
      }
      setShowScrollToBottom(element.scrollHeight - element.scrollTop - element.clientHeight > 200);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [panelPresent]);
  useEffect(() => {
    if (!sessionMenuOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !sessionSelector.current?.contains(event.target)) setSessionMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setSessionMenuOpen(false);
      sessionTrigger.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [sessionMenuOpen]);
  const send = () => {
    if (isLoading || isUploading || attachments.some((attachment) => attachment.uploadStatus)) return;
    followConversation.current = true;
    setShowScrollToBottom(false);
    setTextReferences([]);
    onSend();
  };
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

  return (
    <>
      <button ref={trigger} type="button" data-canvas-assistant-trigger aria-expanded={isOpen} aria-controls={panelPresent ? panelId : undefined} onClick={onToggle}
        className={`absolute right-[18px] bottom-5 z-20 flex h-[34px] w-[100px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-linear-to-r from-white to-[#c4b5fd] text-[14px] font-semibold text-[#241e34] transition-[filter] hover:brightness-105 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none max-[760px]:right-2 max-[760px]:bottom-3 ${isOpen ? 'invisible' : ''}`}>
        <Iconfont name="icon-ait_aizhushou" size={20} className="text-[#6d28d9]" />
        <span>AI助手</span>
      </button>
      {panelPresent ? (
        <aside id={panelId} data-canvas-overlay={isOpen ? dockedBottom ? 'bottom' : 'right' : undefined} inert={!isOpen}
          className={`pointer-events-none absolute ${dockedBottom ? `${styles.bottom} z-30` : 'inset-y-[var(--canvas-edge-gap)] right-[var(--canvas-edge-gap)] z-20 w-[var(--canvas-agent-width)]'}`} aria-label="AI助手">
          {isOpen ? <AgentPanelResizeHandle key={String(dockedBottom)} bottom={dockedBottom} panelId={panelId} /> : null}
          <div ref={panel} className={`flex h-full min-h-0 flex-col rounded-[22px] border border-white/[.14] bg-panel/85 backdrop-blur-2xl ${isOpen ? 'pointer-events-auto' : ''}`}>
            <header className="flex h-[48px] shrink-0 items-center justify-between gap-3 border-b border-white/[.06] px-3">
              <div ref={sessionSelector} className="relative min-w-0 flex-1">
                <button ref={sessionTrigger} type="button" aria-expanded={sessionMenuOpen} aria-controls={sessionMenuId} aria-haspopup="true"
                  onClick={() => setSessionMenuOpen((open) => !open)}
                  className="flex h-10 w-full min-w-0 items-center justify-between gap-3 rounded-[10px] px-3 text-left text-[14px] font-medium text-ink transition-colors hover:bg-white/[.06] focus-visible:outline-2 focus-visible:outline-white">
                  <span className="min-w-0 flex-1 truncate" title={activeTitle}>{activeTitle}</span>
                  <ChevronDown size={17} className={`shrink-0 text-secondary transition-transform ${sessionMenuOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
                {sessionMenuOpen ? <div id={sessionMenuId} role="group" aria-label="Agent 会话" className="canvas-hover-scrollbar absolute left-0 top-[calc(100%+6px)] z-50 max-h-[min(45vh,320px)] w-full min-w-[220px] overflow-y-auto rounded-[12px] bg-[#242424] p-1.5 shadow-[0_16px_40px_rgba(0,0,0,.48)]">
                  {sessions.map((session) => {
                    const selected = session.id === activeSessionId;
                    const title = getSessionTitle(session);
                    return <div key={session.id} className={`group/session relative flex min-h-11 items-center rounded-[10px] transition-colors hover:bg-white/[.08] focus-within:bg-white/[.08] ${selected ? 'bg-white/[.09]' : ''}`}>
                      <button type="button" aria-current={selected ? 'true' : undefined} disabled={isLoading && !selected}
                        onClick={() => { onSelectSession(session.id); setSessionMenuOpen(false); }}
                        className="flex min-h-11 min-w-0 flex-1 items-center rounded-[10px] pl-3 pr-11 text-left text-[14px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white">
                        <span className="truncate" title={title}>{title}</span>
                      </button>
                      {selected ? <Check size={18} className="pointer-events-none absolute right-[13px] text-ink group-hover/session:hidden group-focus-within/session:hidden [@media(hover:none)]:hidden" aria-hidden="true" /> : null}
                      <button type="button" aria-label={`删除会话 ${title}`} title="删除会话"
                        onClick={() => { onDeleteSession(session.id); setSessionMenuOpen(false); sessionTrigger.current?.focus(); }}
                        className="pointer-events-none absolute right-0 grid size-11 cursor-pointer place-items-center rounded-[10px] text-secondary opacity-0 group-hover/session:pointer-events-auto group-hover/session:opacity-100 group-focus-within/session:pointer-events-auto group-focus-within/session:opacity-100 hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                        <X size={18} aria-hidden="true" />
                      </button>
                    </div>;
                  })}
                </div> : null}
              </div>
              <button type="button" className="grid size-10 shrink-0 place-items-center rounded-[9px] text-secondary transition-colors hover:bg-white/[.07] hover:text-ink focus-visible:outline-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50" onClick={onNewSession} disabled={isLoading || sessions.length >= 20 || Boolean(draftSession && (prompt.trim() || attachments.length))} aria-label="新建会话" title={draftSession && (prompt.trim() || attachments.length) ? '先发送问题或素材以创建会话' : '新建会话'}>
                <MessageSquarePlus size={21} aria-hidden="true" />
              </button>
              <button type="button" className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-[9px] text-secondary transition-colors hover:bg-white/[.07] hover:text-ink focus-visible:outline-2 focus-visible:outline-white"
                onClick={onToggleDock} aria-label={dockedBottom ? '停靠到右侧' : '停靠到底部中心'} title={dockedBottom ? '停靠到右侧' : '停靠到底部中心'}>
                {dockedBottom ? <PanelRight size={17} aria-hidden="true" /> : <PanelBottom size={17} aria-hidden="true" />}
              </button>
              <button type="button" className="grid size-8 place-items-center rounded-[10px] text-muted transition-colors hover:bg-white/[.07] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white" onClick={() => {
                onToggle();
                requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
              }} aria-label="收起 AI助手" title="收起 AI助手"><Minus size={17} aria-hidden="true" /></button>
            </header>
            <div className="relative min-h-0 flex-1">
              <div ref={conversation} className="canvas-hover-scrollbar absolute inset-0 overflow-x-hidden overflow-y-auto px-3 pb-3 pt-1"
              onScroll={() => {
                const element = conversation.current;
                if (!element) return;
                const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
                if (distanceFromBottom < 64) followConversation.current = true;
                setShowScrollToBottom(distanceFromBottom > 200);
              }}
              onWheel={(event) => { if (event.deltaY < 0) followConversation.current = false; }}
              onPointerDown={() => { followConversation.current = false; }}
              onTouchStart={() => { followConversation.current = false; }}
              onClick={(event) => {
                if (event.target instanceof Element && event.target.closest('summary')) followConversation.current = false;
              }}
              onKeyDown={(event) => {
                if (['PageUp', 'Home', 'ArrowUp'].includes(event.key)) followConversation.current = false;
                if (event.key === ' ' && event.target instanceof HTMLElement && event.target.matches('summary')) {
                  event.stopPropagation();
                }
              }}
              aria-live="polite" aria-busy={isLoading}>
              <div ref={conversationContent} className="min-w-0 max-w-full">
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[10px]">
                {visibleMessages.map((message, index) => {
                  const workflow = message.workflow;
                  const imageTasks = message.workflows?.length
                    ? message.workflows.filter((task) => task.kind === 'image' || task.kind === undefined)
                    : workflow && (workflow.kind === 'image' || workflow.kind === undefined) ? [workflow] : undefined;
                  const videoTask = workflow?.kind === 'video' ? workflow : undefined;
                  const canvasToolTask = workflow && (workflow.kind === 'storyboard' || workflow.kind === 'motion-capture') ? workflow : undefined;
                  const messageText = getVisibleMessageText(message);
                  const isStreamingMessage = message.id === streamingMessageId;
                  const materialTags = message.role === 'user' ? getMessageMaterialTags(message, imageCandidates) : [];
                  const videoNode = videoTask ? nodesById.get(videoTask.videoNodeId) : undefined;
                  const motionNode = videoTask?.motionNodeId ? nodesById.get(videoTask.motionNodeId) : undefined;
                  const videoStatus = videoTask ? getAgentTaskStatus(videoTask, nodes, edges) : undefined;
                  const showLoading = isLoading && index === visibleMessages.length - 1 && message.role === 'assistant'
                    && !imageTasks?.length && !videoTask && !canvasToolTask && !message.imageSetProposal && !message.marketingVideoProposal && !message.productProfile;
                  return (
                  <div className={`flex w-full min-w-0 flex-col gap-2 ${message.role === 'user' ? 'mt-[18px] mb-[34px] items-end' : 'items-stretch'}`} key={message.id ?? `${message.role}-${index}`}>
                    {showLoading ? <div role="status" className="flex min-h-8 items-center gap-2 text-[14px] text-secondary"><LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" />{getLoadingLabel(message)}</div> : null}
                    {!message.imageSetProposal && !message.marketingVideoProposal && (messageText || materialTags.length) ? <div data-agent-message-text className={`min-w-0 max-w-[92%] text-[14px] leading-[1.65] ${message.role === 'user' ? 'rounded-xl bg-white/[.08] px-2.5 py-2 text-[#f0f1f2]' : 'text-secondary'}`}>
                      {materialTags.length ? <div className="mb-1.5"><AgentMaterialTags attachments={materialTags} /></div> : null}
                      {message.role === 'assistant' && !isStreamingMessage
                        ? <MarkdownMessage content={messageText} candidates={imageCandidates} />
                        : <div className="whitespace-pre-wrap break-words"><PromptReferenceText value={messageText} candidates={imageCandidates} largeText /></div>}
                    </div> : null}
                    {message.imageSetProposal ? <ImageSetProposalCard proposal={message.imageSetProposal} candidates={imageCandidates} /> : null}
                    {message.marketingVideoProposal ? <MarketingVideoProposalCard proposal={message.marketingVideoProposal} candidates={imageCandidates} /> : null}
                    {imageTasks?.length ? <ImageWorkflowGroup tasks={imageTasks} nodes={nodes} nodesById={nodesById} edges={edges} onFocusNode={onFocusNode} />
                      : videoTask ? <div role="status" className="flex min-h-8 items-center gap-2 text-[14px] text-secondary">
                        {videoStatus === 'generating' || motionNode?.data.motionCaptureStatus === 'processing'
                          ? <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" />
                          : videoStatus === 'succeeded' ? <Check size={15} aria-hidden="true" />
                            : <CircleAlert size={15} className="text-red-300" aria-hidden="true" />}
                        <span>{videoStatus === 'generating' ? '正在生成视频'
                          : videoStatus === 'succeeded' ? '视频已生成'
                            : videoNode?.data.videoError || videoTask.error || '视频生成未完成'}</span>
                      </div> : canvasToolTask ? <CanvasToolTaskStatus task={canvasToolTask} nodes={nodes} edges={edges} candidates={imageCandidates} onFocusNode={onFocusNode} /> : null}
                    {videoTask ? <AgentGenerationResult message={message} tasks={[videoTask]} nodes={nodesById} candidates={imageCandidates} onFocus={onFocusNode} /> : null}
                  </div>
                  );
                })}
              </div>
              {messages.length <= 1 ? <div className="mt-4 grid gap-2" aria-label="建议提问">
                {suggestions.map((suggestion) => (
                  <button key={suggestion} className="flex items-center justify-between rounded-[10px] bg-white/[.03] px-3 py-[10px] text-left text-[14px] text-secondary transition-colors hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white" onClick={() => {
                    generation.setSettings((current) => ({ ...current, kind: suggestion.includes('视频') ? 'video' : 'image' }));
                    onPromptChange(suggestion);
                  }}>
                    {suggestion}<ChevronRight size={13} />
                  </button>
                ))}
              </div> : null}
              </div>
              </div>
              {showScrollToBottom ? <button type="button" onClick={() => {
                const element = conversation.current;
                if (!element) return;
                followConversation.current = true;
                element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
              }} aria-label="回到底部" title="回到底部"
                className="absolute bottom-3 left-1/2 z-10 grid size-11 -translate-x-1/2 place-items-center rounded-full border border-white/[.14] bg-[#242424] text-[#d0d0d0] shadow-[0_8px_24px_rgba(0,0,0,.45)] transition-colors hover:bg-[#323232] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                <ChevronDown size={20} aria-hidden="true" />
              </button> : null}
            </div>
            <form className="shrink-0 p-2.5" onSubmit={(event) => { event.preventDefault(); send(); }}>
              <input ref={materialInput} type="file" accept={agentMaterialAccept} multiple hidden aria-label="选择 Agent 素材" onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (files.length) {
                  uploadSession.current = activeSessionId;
                  onUpload(files);
                }
              }} />
              {textReferences.length ? <div className="canvas-hover-scrollbar mb-3 max-h-[min(9rem,22dvh)] overflow-y-auto overscroll-contain p-0.5"><AgentTextReferences textReferences={textReferences} /></div> : null}
              <PromptReferenceEditor key={activeSessionId} ref={promptEditor} value={prompt} candidates={imageCandidates} textNodes={textNodes} enableSavedPrompts
                onTextNodeReference={addTextReference}
                onChange={changePrompt} menuPlacement="top" largeText movableReferences
                ariaLabel="发送给 AI助手" placeholder="输入想法、产品信息或上传参考，支持“/”使用提示词，“@”添加已有素材" emptyHint="当前画布没有匹配的可用素材"
                onSubmit={send}
                footer={
                  <div className="flex items-center justify-between px-1.5 pb-1.5">
                    <button type="button" className="group grid size-11 shrink-0 place-items-center rounded-full text-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50" onMouseDown={(event) => event.preventDefault()} onClick={() => materialInput.current?.click()} disabled={isLoading || isUploading} aria-label={isUploading ? '上传中…' : '上传素材'} title={isUploading ? '上传中…' : '上传素材'}>
                      <span className="grid size-8 place-items-center cursor-pointer rounded-full transition-colors group-hover:bg-white/[.1] group-hover:text-white">
                        {isUploading ? <LoaderCircle size={17} className="animate-spin" aria-hidden="true" /> : <Upload size={17} aria-hidden="true" />}
                      </span>
                    </button>
                    <AgentGenerationPicker settings={generation.settings} onChange={generation.setSettings} imageConfig={generation.imageConfig} videoConfig={generation.videoConfig}
                      loading={generation.loading} disabled={isLoading} error={generation.error} onRetry={generation.retry} />
                    <PromptLibraryButton onUsePrompt={(content) => { promptEditor.current?.insertPromptContent(content); }} />
                    <div className="ml-auto flex min-w-0 items-center">
                      {chatModels.length > 1 && chatModel ? (
                        <AgentChatModelPicker selected={chatModel} models={chatModels} disabled={isLoading} onChange={onChatModelChange} />
                      ) : chatModel ? (
                        <span className="min-w-0 truncate px-1 text-[14px] leading-4 text-secondary" title={chatModel.label}>
                          <span className="sr-only">当前对话模型：</span>{chatModel.label}
                        </span>
                      ) : null}
                      <button type={isLoading ? 'button' : 'submit'} onClick={isLoading ? onStop : undefined} className="group grid size-11 shrink-0 cursor-pointer place-items-center rounded-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40" disabled={!isLoading && (isUploading || attachments.some((attachment) => attachment.uploadStatus) || (!prompt.trim() && !attachments.length))} aria-label={isLoading ? '停止执行' : '发送'} title={isLoading ? '停止执行' : attachments.some((attachment) => attachment.uploadStatus) ? '请等待素材上传完成或移除失败素材' : '发送'}>
                        <span className="grid size-8 place-items-center rounded-full bg-[#eceeef] text-[#171819] transition-colors group-hover:bg-white">
                          {isLoading ? <Square size={13} strokeWidth={0} fill="currentColor" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                        </span>
                      </button>
                    </div>
                  </div>
                }
              />
              {uploadError ? <p role="alert" className="mt-2 text-[14px] leading-5 text-red-200">{uploadError}</p> : null}
              {generation.error ? <p role="status" className="mt-2 text-[14px] text-secondary">{generation.error}<button type="button" className="ml-2 underline underline-offset-2" onClick={generation.retry}>重新读取</button></p> : null}
            </form>
          </div>
        </aside>
      ) : null}
    </>
  );
}
