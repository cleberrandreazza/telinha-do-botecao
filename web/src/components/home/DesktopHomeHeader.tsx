type OnlineStats = { total: number; web: number; desktop: number } | null;

function OnlineNow({ stats }: { stats: OnlineStats }) {
  if (!stats) {
    return <p className="mt-3 text-label font-medium text-outline">Conectando...</p>;
  }
  return (
    <p className="mt-3 inline-flex items-center gap-2 text-label font-semibold text-on-surface">
      <span className="relative flex h-2 w-2" aria-hidden="true">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
      </span>
      {stats.total} online agora
    </p>
  );
}

/** Marca da Home no app desktop: logo, nome, frase e quem está online. */
export default function DesktopHomeHeader({ onlineNow }: { onlineNow: OnlineStats }) {
  return (
    <header className="flex flex-col items-center text-center gap-3">
      <div className="relative">
        <div className="w-[52px] h-[52px] rounded-2xl bg-gradient-to-br from-surface-container-high to-surface-container-lowest border border-emerald-500/30 flex items-center justify-center shadow-float shadow-emerald-950/40">
          <svg
            className="w-7 h-7 text-emerald-400 drop-shadow-[0_0_8px_rgba(16,185,129,0.5)]"
            fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75}
            viewBox="0 0 24 24"
          >
            <path d="m8 3 4 4 4-4" />
            <rect width={20} height={15} x={2} y={7} rx={3} />
            <rect className="fill-emerald-950/40" width={12} height={9} x={4} y={10} rx={1.5} />
            <circle cx={18} cy={11.5} r={1} fill="currentColor" />
            <circle cx={18} cy={15.5} r={1} fill="currentColor" />
            <path className="stroke-emerald-300/70" d="M6 13h8" strokeLinecap="round" strokeWidth={1.2} />
          </svg>
        </div>
        <span className="absolute -top-1 -right-1 flex h-3 w-3">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500 border-2 border-surface-base" />
        </span>
      </div>
      <h1 className="text-hero font-extrabold tracking-tight text-white leading-tight">
        Telinha{' '}
        <span className="text-transparent bg-clip-text bg-gradient-to-r from-primary via-secondary to-tertiary">do Botecão</span>
      </h1>
      <p className="text-subtle text-callout font-medium max-w-md">Compartilhe sua tela sem travar, sem conta, sem custo.</p>
      <OnlineNow stats={onlineNow} />
    </header>
  );
}
