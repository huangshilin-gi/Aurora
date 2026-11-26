import { Check, Circle, CircleAlert, Clock3, ExternalLink, LoaderCircle, Play } from 'lucide-react';
import type { AgentWorkflowTask } from '@/lib/workflow-types';

const statusLabels: Record<AgentWorkflowTask['status'], string> = {
  ready: '等待确认生成', cancelled: '已取消自动生成', superseded: '已有新版本', generating: '正在生成图片',
  succeeded: '图片生成完成', failed: '生成未完成', stale: '画布已变更',
};

export function AgentWorkflowCard({ task, status, error, stage, resultCount, disabled, onConfirm, onCancel, onFocus }: {
  task: AgentWorkflowTask;
  status: AgentWorkflowTask['status'];
  error?: string;
  stage?: string;
  resultCount?: number;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onFocus: () => void;
}) {
  const { plan } = task;
  const video = task.kind === 'video' ? task.plan : undefined;
  const count = task.kind !== 'video' ? task.plan.count ?? 1 : 1;
  const label = video ? '视频工单' : '图片工单';
  const settings = video ? `${video.resolution} / ${video.aspectRatio} / ${video.duration}s` : `${task.kind !== 'video' ? task.plan.size : ''} / ${plan.aspectRatio} / ${count} 张`;
  const statusLabel = status === 'generating' && video ? stage || '正在生成视频' : status === 'succeeded' && video ? '视频生成完成' : statusLabels[status];
  return (
    <section className="w-full rounded-[14px] border border-white/[.16] bg-black/20 p-3.5" aria-label={`${label} V${task.version}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="min-w-0 text-xs font-semibold text-ink">{label} <span className="ml-1 text-muted">V{task.version}</span></h3>
        <button type="button" className="flex min-h-11 items-center gap-1 rounded-md px-2 text-[11px] text-secondary hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-white" onClick={onFocus} aria-label={`查看 V${task.version} 画布`}><ExternalLink size={12} aria-hidden="true" />查看画布</button>
      </div>
      <p className="mt-1 break-words text-[11px] text-secondary">{plan.title}</p>
      <ol className="mt-3 grid gap-2.5 text-[11px] text-secondary" aria-label="Todo List">
        {[
          `准备参考素材 · ${plan.referenceNames.length} 个`,
          '布置节点并完成连线',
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
      {video?.useDepth ? <p className="mt-3 text-[10px] leading-5 text-muted">确认后依次执行：深度捕捉 → 视频生成</p> : null}
      <details className="mt-3 border-t border-line pt-3 text-[11px] text-secondary">
        <summary className="cursor-pointer rounded py-1 focus-visible:outline-2 focus-visible:outline-white">查看提示词与生成设置</summary>
        <p className="mt-2 whitespace-pre-wrap break-words leading-relaxed">{plan.prompt}</p>
        <p className="mt-2 break-all text-muted">{plan.model} · {settings}{video ? ' · 1 段视频' : ''}</p>
      </details>
      {!video && status === 'succeeded' && resultCount !== undefined ? <p className="mt-3 text-[10px] text-muted">{resultCount === count ? `已生成 ${resultCount} 张图片，可在节点中切换查看。` : `本次返回 ${resultCount} / ${count} 张图片，已保留所有结果。`}</p> : null}
      {status === 'ready' ? (
        <div className="mt-3 border-t border-line pt-3">
          <p className="text-xs font-medium text-ink">画布已准备好，是否立即生成？</p>
          <p className="mt-1 text-[10px] leading-relaxed text-muted">{video?.useDepth ? '点击后先处理深度，再提交视频生成。取消会保留画布。' : `点击后将提交${video ? '视频' : `${count} 张图片`}生成。取消会保留画布。`}</p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" className="min-h-11 rounded-[9px] border border-line-strong px-3 text-xs text-secondary hover:bg-white/[.06] focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50" disabled={disabled} onClick={onCancel}>取消</button>
            <button type="button" className="flex min-h-11 items-center gap-1.5 rounded-[9px] bg-ink px-3 text-xs font-semibold text-canvas hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50" disabled={disabled} onClick={onConfirm}><Play size={12} aria-hidden="true" />立即生成</button>
          </div>
        </div>
      ) : status === 'cancelled' || status === 'superseded' || status === 'stale' ? (
        <p className="mt-3 text-[10px] leading-relaxed text-muted">节点和参数已保留，可在画布中检查、修改后手动生成。</p>
      ) : null}
      {status === 'failed' ? <p role="alert" className="mt-3 break-words text-[11px] leading-relaxed text-red-200">{error || task.error || '生成已中断。请在画布中检查后手动重试。'}</p> : null}
    </section>
  );
}
