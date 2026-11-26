import { getDrawingViewport } from '@/features/layer-editing/drawing';
import type { DrawingCrop } from '@/lib/workflow-types';

type Props = {
  dimensions: { width: number; height: number };
  selection?: DrawingCrop;
  onChange: (crop: DrawingCrop) => void;
  disabled: boolean;
};

export function DrawingCropControls({ dimensions, selection, onChange, disabled }: Props) {
  const bounds = getDrawingViewport(dimensions, selection);
  const update = (key: keyof typeof bounds, value: number) => {
    const next = { ...bounds, [key]: Math.round(value) };
    next.x = Math.max(0, Math.min(dimensions.width - 1, next.x));
    next.y = Math.max(0, Math.min(dimensions.height - 1, next.y));
    next.width = Math.max(1, Math.min(dimensions.width - next.x, next.width));
    next.height = Math.max(1, Math.min(dimensions.height - next.y, next.height));
    onChange({ x: next.x / dimensions.width, y: next.y / dimensions.height, width: next.width / dimensions.width, height: next.height / dimensions.height });
  };
  return <div className="mb-2 grid grid-cols-4 gap-2">
    {([['x', '左侧'], ['y', '顶部'], ['width', '宽度'], ['height', '高度']] as const).map(([key, label]) => <label key={key} className="min-w-0 text-[10px] text-secondary">
      <span className="mb-1 block">{label} / px</span>
      <input type="number" min={key === 'x' || key === 'y' ? 0 : 1} max={key === 'x' ? dimensions.width - 1 : key === 'y' ? dimensions.height - 1 : key === 'width' ? dimensions.width - bounds.x : dimensions.height - bounds.y} step={1}
        className="nodrag nowheel h-8 w-full rounded-[8px] border border-white/[.14] bg-black/25 px-2 text-xs tabular-nums text-ink outline-none focus:border-white/50 disabled:opacity-40"
        value={bounds[key]} onChange={(event) => { if (Number.isFinite(event.currentTarget.valueAsNumber)) update(key, event.currentTarget.valueAsNumber); }} aria-label={`裁剪${label}像素`} disabled={disabled} />
    </label>)}
  </div>;
}
