import { averagePeerPing, classifyPing, formatPing } from '../lib/connectionQuality';
import { HoverHint } from './HoverHint';

/** Ping até uma pessoa da sala. `nickname` vem da lista de participantes; só o RTT é medido. */
export interface PeerPingRow {
  id: string;
  nickname: string;
  ms: number;
}

// Cores fixas de sinal (verde/amarelo/vermelho): não seguem o tema, para o ping ler igual em todos.
const TONE_TEXT = {
  good: 'text-emerald-400',
  warn: 'text-amber-400',
  bad: 'text-red-400',
  idle: 'text-subtle',
} as const;

const TONE_BAR = {
  good: 'bg-emerald-400',
  warn: 'bg-amber-400',
  bad: 'bg-red-400',
  idle: 'bg-subtle',
} as const;

const BAR_HEIGHTS = [4, 7, 10, 13];

function Bars({ level, tone }: { level: number; tone: keyof typeof TONE_BAR }) {
  return (
    <span role="img" aria-label={`Sinal ${level} de 4`} className="flex items-end gap-[2px] h-[13px] shrink-0">
      {BAR_HEIGHTS.map((h, i) => (
        <span
          key={h}
          style={{ height: h }}
          className={`w-[3px] rounded-[1px] ${i < level ? TONE_BAR[tone] : 'bg-overlay/15'}`}
        />
      ))}
    </span>
  );
}

/**
 * Qualidade da conexão: média do ping até as pessoas conectadas. Sem ninguém medido não mostra número nem
 * barras: a latência do servidor da sala não passa pela live e parecia ping alto.
 * O hover lista o ping de cada pessoa. Só RTT e nome: nenhum endereço de rede.
 * `compact` mostra só as barras (usado enquanto a live está no ar, ao lado do "Transmitindo").
 */
export default function PingMeter({
  peerPings = [],
  compact = false,
}: {
  peerPings?: PeerPingRow[];
  compact?: boolean;
}) {
  const { avgMs } = averagePeerPing(Object.fromEntries(peerPings.map((p) => [p.id, p.ms])));
  const quality = classifyPing(avgMs);
  const ping = formatPing(avgMs);
  const rows = [...peerPings].sort((a, b) => b.ms - a.ms);

  const content = (
    <div className="flex min-w-[96px] max-w-[200px] flex-col">
      {rows.length > 0 ? (
        <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
          {rows.map((row) => (
            <li key={row.id} className="flex min-w-0 items-center justify-between gap-3 text-caption text-on-surface">
              <span className="min-w-0 truncate">{row.nickname}</span>
              <span className={`shrink-0 font-label-mono ${TONE_TEXT[classifyPing(row.ms).tone]}`}>{formatPing(row.ms)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-caption text-on-surface-variant">O ping aparece quando você se conectar com alguém.</p>
      )}
    </div>
  );

  if (avgMs == null) {
    if (compact) return null;
    return (
      <HoverHint align="start" placement="top" className="block min-w-0" content={content}>
        <p tabIndex={0} className="rounded-md text-label font-semibold whitespace-nowrap text-on-surface">Na sala</p>
      </HoverHint>
    );
  }

  return (
    <HoverHint align="start" placement="top" className="block min-w-0" content={content}>
      {compact ? (
        <span tabIndex={0} className={`flex h-8 w-6 items-center justify-center rounded-md ${TONE_TEXT[quality.tone]}`} aria-label={`${quality.label}. ${ping}`}>
          <Bars level={quality.level} tone={quality.tone} />
        </span>
      ) : (
        <div tabIndex={0} className="min-w-0 rounded-md" aria-label={`${quality.label}. ${ping}`}>
          <p className={`flex items-center gap-2 text-label font-semibold whitespace-nowrap ${TONE_TEXT[quality.tone]}`}>
            <Bars level={quality.level} tone={quality.tone} />
            {quality.label}
          </p>
          <p className="text-caption text-subtle truncate">
            Média · {ping}
          </p>
        </div>
      )}
    </HoverHint>
  );
}
