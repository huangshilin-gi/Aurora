export function LoginPanelBackground() {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-y-0 right-0 z-0 w-full bg-[#000] min-[1000px]:w-[var(--login-panel-width)]">
      <div className="absolute inset-0 bg-[radial-gradient(circle,rgba(255,255,255,.2)_0.7px,transparent_0.85px)] bg-size-[22px_22px]" />
    </div>
  );
}
