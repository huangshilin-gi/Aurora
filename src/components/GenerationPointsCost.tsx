import { Iconfont } from './Iconfont';

export function GenerationPointsCost({ points }: { points: number | undefined }) {
  if (points === undefined) return null;
  const label = `本次生成需要 ${points} 积分`;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs tabular-nums text-secondary" title={label}>
      <Iconfont name="icon-jifen" size={14} />
      <span className="sr-only">本次生成积分消耗</span>
      {points}
    </span>
  );
}
