import { classifyPing, formatPing } from '../lib/connectionQuality';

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

/** Barras de sinal + status + ping (ms) da conexão com a sala, no estilo do painel de voz do Discord. */
export default function PingMeter({ latencyMs }: { latencyMs: number | null }) {
  const quality = classifyPing(latencyMs);
  const ping = formatPing(latencyMs);
  const tooltip =
    latencyMs == null ? 'Medindo a latência com o servidor da sala…' : `Latência com o servidor da sala: ${ping}`;

  return (
    <div title={tooltip} className="min-w-0">
      <p className={`flex items-center gap-1.5 text-label font-semibold whitespace-nowrap ${TONE_TEXT[quality.tone]}`}>
        <span
          role="img"
          aria-label={`Sinal ${quality.level} de 4`}
          className="flex items-end gap-[2px] h-[13px] shrink-0"
        >
          {BAR_HEIGHTS.map((h, i) => (
            <span
              key={h}
              style={{ height: h }}
              className={`w-[3px] rounded-[1px] ${i < quality.level ? TONE_BAR[quality.tone] : 'bg-overlay/15'}`}
            />
          ))}
        </span>
        {quality.label}
      </p>
      <p className="text-caption text-subtle truncate">
        Na sala{latencyMs != null ? ` · ${ping}` : ''}
      </p>
    </div>
  );
}
