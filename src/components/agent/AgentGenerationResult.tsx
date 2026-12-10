import { Film, ImageIcon } from 'lucide-react';
import { Iconfont } from '@/components/Iconfont';
import { getImagePreviewUrl } from '@/lib/media-url';
import type { AgentGeneratedOutput, AgentMessage, AgentWorkflowTask, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { getAgentOutputNodeId } from '@/features/agent/workflows';
import { getImagePointsCost, getVideoPointsCost } from '@/features/points/pricing';
import { MarkdownMessage } from './MarkdownMessage';
import type { PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';

export function AgentOutputThumbnail({ media }: { media?: WorkflowMediaAsset }) {
  if (!media || media.kind !== 'image') {
    const Icon = media?.kind === 'video' ? Film : ImageIcon;
    return <Icon size={15} className="shrink-0 text-muted" aria-hidden="true" />;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={getImagePreviewUrl(media)} alt="" className="size-[18px] shrink-0 rounded-[4px] object-cover" loading="lazy" />;
}

export function getAgentTaskOutputs(task: AgentWorkflowTask, node: WorkflowNode | undefined, nodes: Map<string, WorkflowNode>): AgentGeneratedOutput[] {
  if (task.result) return task.result.outputs;
  const media = node?.data.media;
  if (!node || !media) return [];
  const { generatedImages, group, generatedAt } = node.data;
  const first = { nodeId: node.id, title: task.plan.title, media };
  if (task.kind === 'storyboard') {
    return (node.data.storyboardFrames ?? []).map((frame) => ({ nodeId: node.id, title: frame.referenceName, media: frame.media }));
  }
  if (task.kind === 'motion-capture' || task.kind === 'video') return [first];
  if (generatedImages?.length) return generatedImages.map((image) => ({ ...first, media: image }));
  if ((task.plan.count ?? 1) <= 1 || !group || generatedAt === undefined) return [first];

  // Older batches share a group and generation timestamp across their successful output nodes.
  const siblings = Array.from(nodes.values()).flatMap(({ id, data }) =>
    id !== node.id && data.group?.id === group.id && data.generatedAt === generatedAt
    && data.imageGenerationStatus === 'succeeded' && data.media?.kind === 'image'
      ? [{ nodeId: id, title: data.title, media: data.media }] : []);
  return [{ ...first, title: node.data.title }, ...siblings];
}

export function AgentGenerationResult({ message, tasks, nodes, candidates, onFocus }: {
  message: AgentMessage;
  tasks: AgentWorkflowTask[];
  nodes: Map<string, WorkflowNode>;
  candidates: PromptReferenceCandidate[];
  onFocus: (nodeId: string) => void;
}) {
  const rows = tasks.map((task) => {
    const node = nodes.get(getAgentOutputNodeId(task));
    const data = node?.data;
    const resumedStatus = task.kind === 'video' && data?.videoTaskId ? data.videoGenerationStatus : undefined;
    const status = task.result || task.status === 'cancelled' ? task.status : resumedStatus ?? task.status;
    const outputs = status === 'succeeded' ? getAgentTaskOutputs(task, node, nodes) : [];
    const outputPoints = outputs.length
      ? task.kind === 'video' ? getVideoPointsCost(task.plan.model)
        : task.kind === 'image' || task.kind === undefined ? getImagePointsCost(task.plan.model, outputs.length) : undefined
      : undefined;
    const points = task.result?.pointsSpent
      ?? (task.kind === 'video' && (status === 'succeeded' || status === 'cancelled') ? data?.videoPointsSpent : undefined)
      ?? outputPoints;
    return { task, outputs, points, status };
  });
  const localCanvasToolsOnly = rows.length > 0 && rows.every(({ task }) => task.kind === 'storyboard' || task.kind === 'motion-capture');
  if (rows.some(({ status }) => status === 'ready' || status === 'generating')) return null;
  if (!rows.some(({ status, points }) => status === 'succeeded' || status === 'failed' || (status === 'cancelled' && points !== undefined))) return null;
  const outputs = rows.flatMap((row) => row.outputs);
  const imageCount = outputs.filter(({ media }) => media.kind === 'image').length;
  const videoCount = outputs.filter(({ media }) => media.kind === 'video').length;
  const failed = rows.filter(({ status }) => status === 'failed').length;
  const stopped = rows.some(({ status }) => status === 'cancelled');
  const missingImages = rows.reduce((count, { task, outputs: generated }) => task.kind !== 'image' && task.kind !== undefined ? count
    : count + Math.max(0, (task.plan.count ?? 1) - generated.length), 0);
  const pointsSpent = rows.some(({ points, status }) => points === undefined && status === 'succeeded')
    ? undefined : rows.reduce((total, { points }) => total + (points ?? 0), 0);
  const mediaCounts = [imageCount ? `${imageCount} 张图片` : '', videoCount ? `${videoCount} 段视频` : ''].filter(Boolean).join('、');
  const resultText = message.resultSummary?.text ?? (mediaCounts
    ? `${tasks[0]?.revision ? '已更新' : '已生成'} ${mediaCounts}。${missingImages ? `另有 ${missingImages} 张图片未生成。` : failed ? `另有 ${failed} 个工单未完成。` : ''}`
    : '本次生成没有产出。');
  const pointsLabel = localCanvasToolsOnly ? '本地处理 · 无积分消耗'
    : pointsSpent === undefined ? '本次消耗积分暂无记录'
      : `${stopped ? '本次已记录消耗' : '本次消耗'} ${pointsSpent} 积分`;
  const resultTable = message.resultSummary?.table ?? (message.workflows?.length ? {
    headers: ['序号', '素材', '结果'],
    rows: rows.map(({ task, outputs, status }, index) => [String(index + 1), task.plan.title,
      outputs.length ? `已生成。设计方向：${task.plan.summary}` : status === 'cancelled' ? '已停止' : task.error || '未生成']),
  } : undefined);

  return (
    <section aria-label="生成结果" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 text-[14px] leading-[1.65] text-secondary">
      {resultTable ? (
        <div role="region" aria-label="结果表格" tabIndex={0} className="w-full min-w-0 overflow-x-auto rounded-md border border-white/10 focus-visible:outline-2 focus-visible:outline-white [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]">
          <table className="w-max min-w-[max(100%,520px)] border-collapse text-left">
            <thead className="bg-white/[.045] text-ink">
              <tr>{resultTable.headers.map((header, index) =>
                <th scope="col" key={index} className="border-b border-white/10 px-2.5 py-1.5 font-medium first:whitespace-nowrap">{header}</th>)}</tr>
            </thead>
            <tbody>{resultTable.rows.map((row, index) => (
              <tr key={index} className="border-b border-white/[.08] even:bg-white/[.035] last:border-0">{row.map((cell, cellIndex) =>
                <td key={cellIndex} className="max-w-[40ch] px-2.5 py-1.5 align-top [overflow-wrap:anywhere]">{cell}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
      <MarkdownMessage content={resultText} candidates={candidates} />
      {outputs.length ? <ul aria-label="生成节点" className="flex flex-wrap gap-1.5">{outputs.map(({ nodeId, media, title }, index) => (
        <li key={`${nodeId}-${index}`} className="min-w-0 max-w-full">
          <button type="button" onClick={() => onFocus(nodeId)} disabled={!nodes.has(nodeId)} title={title}
            aria-label={`定位节点 ${title}`}
            className="group flex min-h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-md bg-white/[.08] px-1.5 text-left enabled:hover:bg-white/[.13] enabled:hover:text-white focus-visible:outline-2 focus-visible:outline-white disabled:cursor-default disabled:text-muted">
            <span className="relative grid size-[18px] shrink-0 place-items-center">
              <span className="group-hover:group-enabled:invisible group-focus-visible:invisible"><AgentOutputThumbnail media={media} /></span>
              <span className="absolute inset-0 hidden place-items-center text-white group-hover:group-enabled:grid group-focus-visible:grid"><Iconfont name="icon-dingwei" size={15} /></span>
            </span>
            <span className="truncate">{title}</span>
          </button>
        </li>
      ))}</ul> : null}
      <p className="text-[13px] tabular-nums text-secondary">{pointsLabel}</p>
    </section>
  );
}
