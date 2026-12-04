import { averagePeerPing, classifyPing, formatPing } from '../lib/connectionQuality';
import { HoverHint } from './HoverHint';

/** Ping até uma pessoa da sala. `nickname` vem da lista de participantes; só o RTT é medido. */
export interface PeerPingRow {
  id: string;
  nickname: string;
  ms: number;
}

const TONE_TEXT = {
  good: 'text-primary',
  warn: 'text-tertiary',
  bad: 'text-red-300',
  idle: 'text-subtle',
} as const;

const TONE_BAR = {
  good: 'bg-primary',
  warn: 'bg-tertiary',
  bad: 'bg-red-300',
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
 * Qualidade da conexão: média do ping até as pessoas conectadas (sem ninguém medido, cai para a latência
 * com o servidor da sala). O hover lista o ping de cada pessoa. Só RTT e nome: nenhum endereço de rede.
 * `compact` mostra só as barras (usado enquanto a live está no ar, ao lado do "Transmitindo").
 */
export default function PingMeter({
  latencyMs,
  peerPings = [],
  compact = false,
}: {
  latencyMs: number | null;
  peerPings?: PeerPingRow[];
  compact?: boolean;
}) {
  const { avgMs } = averagePeerPing(Object.fromEntries(peerPings.map((p) => [p.id, p.ms])));
  const shown = avgMs ?? latencyMs;
  const quality = classifyPing(shown);
  const ping = formatPing(shown);
  const rows = [...peerPings].sort((a, b) => b.ms - a.ms);

  const content = (
    <div className="flex min-w-[160px] flex-col gap-1.5">
      <p className="text-caption font-semibold text-on-surface">
        {avgMs != null ? `Média até ${rows.length === 1 ? '1 pessoa' : `${rows.length} pessoas`}: ${ping}` : 'Ping'}
      </p>
      {rows.length > 0 ? (
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
          {rows.map((row) => (
            <li key={row.id} className="flex min-w-0 items-center justify-between gap-3 text-label text-on-surface">
              <span className="min-w-0 truncate">{row.nickname}</span>
              <span className="shrink-0 font-label-mono text-on-surface-variant">{formatPing(row.ms)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-caption text-on-surface-variant">
          {latencyMs == null ? 'Medindo a latência…' : `Servidor da sala: ${formatPing(latencyMs)}`}
        </p>
      )}
    </div>
  );

  return (
    <HoverHint align="start" placement="top" className="block min-w-0" content={content}>
      {compact ? (
        <span tabIndex={0} className={`flex h-8 w-6 items-center justify-center rounded-md ${TONE_TEXT[quality.tone]}`} aria-label={`${quality.label}. ${ping}`}>
          <Bars level={quality.level} tone={quality.tone} />
        </span>
      ) : (
        <div tabIndex={0} className="min-w-0 rounded-md" aria-label={`${quality.label}. ${ping}`}>
          <p className={`flex items-center gap-1.5 text-label font-semibold whitespace-nowrap ${TONE_TEXT[quality.tone]}`}>
            <Bars level={quality.level} tone={quality.tone} />
            {quality.label}
          </p>
          <p className="text-caption text-subtle truncate">
            {avgMs != null ? 'Média' : 'Na sala'}
            {shown != null ? ` · ${ping}` : ''}
          </p>
        </div>
      )}
    </HoverHint>
  );
}
