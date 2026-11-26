export function LoginBrand({ paused = false }: { paused?: boolean }) {
  return (
    <div className="flex h-11 items-center gap-2.5 text-[15px] font-medium leading-none tracking-[.3px]">
      <span className="relative block size-11 shrink-0" aria-hidden="true">
        <img src="/brand/ai-assistant.svg" alt="" width={44} height={44}
          className={paused ? 'hidden' : 'block size-full object-contain motion-reduce:hidden'} />
        <img src="/brand/ai-assistant-still.svg" alt="" width={44} height={44}
          className={paused ? 'block size-full object-contain' : 'hidden size-full object-contain motion-reduce:block'} />
      </span>
      <span className="pt-2.5">Aurora</span>
    </div>
  );
}
