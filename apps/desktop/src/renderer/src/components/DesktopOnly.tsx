/**
 * Shown when the renderer runs without the Electron preload bridge: someone
 * opened the Vite renderer URL in a browser, or the preload failed to execute.
 * Without this guard the app would throw on the first `window.rig` call.
 */
export function DesktopOnly() {
  return (
    <div className="grid h-screen w-screen place-items-center bg-background p-6">
      <div className="w-full max-w-[440px] rounded-xl border border-border/80 bg-card p-7 shadow-2xl shadow-(--shadow-card)">
        <div className="flex items-center gap-2.5">
          <div className="grid size-8 place-items-center rounded-lg border border-ring/40 bg-ring/10 font-mono text-[13px] font-bold text-ring">
            R
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-[16px] font-semibold tracking-tight">Rig</span>
            <span className="font-mono text-[10px] tracking-[0.12em] text-muted-foreground/70 uppercase">
              Desktop only
            </span>
          </div>
        </div>

        <h1 className="mt-6 text-[22px] font-semibold tracking-tight">
          Open this window in the desktop app
        </h1>
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
          This page is running without the Electron preload, so it cannot reach
          projects, sessions or the agent. Start Rig with the desktop shell
          instead of opening the renderer URL directly.
        </p>
        <p className="mt-4 rounded-md border border-border/70 bg-background/40 px-3 py-2 font-mono text-[11px] text-muted-foreground">
          pnpm dev
        </p>
      </div>
    </div>
  )
}
