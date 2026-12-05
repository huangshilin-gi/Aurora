export type IconfontName =
  | 'icon-48'
  | 'icon-jifen'
  | 'icon-huabu'
  | 'icon-chuangzuo'
  | 'icon-aigongju'
  | 'icon-shanchu'
  | 'icon-bianji'
  | 'icon-tuxiangshengcheng'
  | 'icon-chaifenfenjing'
  | 'icon-shipinshengcheng'
  | 'icon-bianzu'
  | 'icon-xiaoditu'
  | 'icon-ait_aizhushou'
  | 'icon-yushewenti4'
  | 'icon-guanlizhongxin-shezhi-04'
  | 'icon-tihuan'
  | 'icon-gengduogongju'
  | 'icon-AIxiaochubi'
  | 'icon-tupiancaijian'
  | 'icon-dingwei'
  | 'icon-wenbenyu';

export function Iconfont({ name, size = 16, className }: {
  name: IconfontName;
  size?: number;
  className?: string;
}) {
  return (
    <svg className={className ? `iconfont ${className}` : 'iconfont'} style={{ fontSize: size }} aria-hidden="true" focusable="false">
      <use href={`#${name}`} />
    </svg>
  );
}
