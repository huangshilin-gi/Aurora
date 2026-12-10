import { CircleAlert, LoaderCircle } from 'lucide-react';

export function UploadStatusOverlay({ status, className = '' }: {
  status: 'uploading' | 'failed';
  className?: string;
}) {
  const uploading = status === 'uploading';
  return (
    <span role={uploading ? 'status' : 'img'} aria-label={uploading ? '素材上传中' : '素材上传失败'}
      className={`pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] bg-black/60 ${className}`}>
      {uploading ? <LoaderCircle size={20} className="animate-spin text-white" aria-hidden="true" />
        : <CircleAlert size={20} className="text-red-200" aria-hidden="true" />}
    </span>
  );
}
