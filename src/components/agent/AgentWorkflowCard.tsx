import { Check, Circle, CircleAlert, Clock3, ExternalLink, LoaderCircle } from 'lucide-react';
import type { AgentWorkflowTask } from '@/lib/workflow-types';

const statusLabels: Record<AgentWorkflowTask['status'], string> = {
  ready: '流程已准备', cancelled: '已取消', superseded: '已有新版本', generating: '正在生成图片',
  succeeded: '图片生成完成', failed: '生成未完成', stale: '画布已变更',
};

export function AgentWorkflowCard({ task, status, error, stage, resultCount, onFocus }: {
  task: AgentWorkflowTask;
  status: AgentWorkflowTask['status'];
  error?: string;
  stage?: string;
  resultCount?: number;
  onFocus: () => void;
}) {
  const { plan } = task;
  const video = task.kind === 'video' ? task.plan : undefined;
  const count = task.kind !== 'video' ? task.plan.count ?? 1 : 1;
  const label = video ? '视频工单' : '图片工单';
  const settings = video ? `${video.resolution} / ${video.aspectRatio} / ${video.duration}s` : `${task.kind !== 'video' ? task.plan.size : ''} / ${plan.aspectRatio} / ${count} 张`;
  const statusLabel = status === 'generating' && video ? stage || '正在生成视频' : status === 'succeeded' && video ? '视频生成完成' : statusLabels[status];
  return (
    <section className="w-full" aria-label={`${label} V${task.version}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="min-w-0 text-[14px] font-semibold text-ink">{label} <span className="ml-1 text-muted">V{task.version}</span></h3>
        <button type="button" className="flex min-h-11 items-center gap-1 rounded-md px-2 text-[14px] text-secondary hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-white" onClick={onFocus} aria-label={`查看 V${task.version} 画布`}><ExternalLink size={14} aria-hidden="true" />查看画布</button>
      </div>
      <p className="mt-1 break-words text-[14px] text-secondary">{plan.title}</p>
      <ol className="mt-3 grid gap-2.5 text-[14px] text-secondary" aria-label="Todo List">
        {[
          `准备参考素材 · ${plan.referenceNames.length} 个`,
          task.materialNodeIds.length ? '布置节点并完成连线' : '准备生成节点和引用素材',
          `填写提示词与参数 · ${settings}`,
        ].map((label) => <li key={label} className="flex items-center gap-2"><Check size={13} className="shrink-0 text-ink" aria-hidden="true" />{label}</li>)}
        <li className="flex items-center gap-2 text-ink">
          {status === 'generating' ? <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
            : status === 'succeeded' ? <Check size={13} aria-hidden="true" />
            : status === 'failed' || status === 'stale' ? <CircleAlert size={13} aria-hidden="true" />
            : status === 'ready' ? <Clock3 size={13} aria-hidden="true" /> : <Circle size={13} aria-hidden="true" />}
          <span role="status">{statusLabel}</span>
        </li>
      </ol>
      {video?.useDepth ? <p className="mt-3 text-[14px] leading-5 text-muted">自动执行顺序：深度捕捉 → 视频生成</p> : null}
      <details className="mt-3 pt-3 text-[14px] text-secondary">
        <summary className="cursor-pointer rounded py-1 focus-visible:outline-2 focus-visible:outline-white">查看提示词与生成设置</summary>
        <p className="mt-2 whitespace-pre-wrap break-words leading-relaxed">{plan.prompt}</p>
        <p className="mt-2 break-all text-muted">{plan.model} · {settings}{video ? ' · 1 段视频' : ''}</p>
      </details>
      {!video && status === 'succeeded' && resultCount !== undefined ? <p className="mt-3 text-[14px] text-muted">{resultCount === count ? `已生成 ${resultCount} 张图片，可在节点中切换查看。` : `本次返回 ${resultCount} / ${count} 张图片，已保留所有结果。`}</p> : null}
      {status === 'cancelled' || status === 'superseded' || status === 'stale' ? (
        <p className="mt-3 text-[14px] leading-relaxed text-muted">节点和参数已保留，可在画布中检查、修改后手动生成。</p>
      ) : null}
      {status === 'failed' ? <p role="alert" className="mt-3 break-words text-[14px] leading-relaxed text-red-200">{error || task.error || '生成已中断。请在画布中检查后手动重试。'}</p> : null}
    </section>
  );
}
