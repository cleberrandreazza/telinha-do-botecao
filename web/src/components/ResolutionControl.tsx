import { RESOLUTIONS } from './StreamSettings';
import { HoverHint } from './HoverHint';

/** Resoluções aceitas pelo encoder (mesma lista do StreamSettings). */
export type StreamResolution = '2160' | '1080' | '720' | '480';

const DETAIL: Record<StreamResolution, { label: string; badge: string; desc: string }> = {
  '2160': { label: '4K', badge: '2160p', desc: 'Máxima qualidade' },
  '1080': { label: 'Full HD', badge: '1080p', desc: 'Recomendado' },
  '720': { label: 'HD', badge: '720p', desc: 'Economiza banda' },
  '480': { label: 'SD', badge: '480p', desc: 'Conexão lenta' },
};

/** Mesmas opções do seletor do app: 720p, 1080p e o tamanho original da fonte. */
const DESKTOP_CHOICES: { value: StreamResolution; label: string; badge: string; desc: string }[] = [
  { value: '720', label: '720p', badge: 'HD', desc: 'Mais leve' },
  { value: '1080', label: '1080p', badge: 'Full HD', desc: 'Recomendado' },
  { value: '2160', label: 'Nativa', badge: 'Original', desc: 'Tamanho da fonte' },
];

/** Largura×altura, sem a taxa de quadros que o texto da captura às vezes cola no fim. */
export function measuredSizeLabel(measured: string | null): string | null {
  if (!measured) return null;
  const size = measured.split('·')[0]?.trim() ?? '';
  return /^\d+×\d+$/.test(size) ? size : null;
}

interface ResolutionControlProps {
  /** Resolução selecionada. */
  resolution: StreamResolution;
  /** Resolução medida na captura. null quando o navegador não informa. */
  measured: string | null;
  /** true enquanto a troca está sendo aplicada. */
  busy: boolean;
  /** Chamado com a resolução pedida. */
  onSelect: (resolution: StreamResolution) => void;
  /** Sem relay desktop, 1080p e 4K ficam fora do preset. */
  qualityLimited?: boolean;
  /** App: 720p, 1080p e Nativa, como no seletor de compartilhar. */
  desktop?: boolean;
}

/**
 * Controle de resolução de quem transmite.
 *
 * A resolução medida vem de fora (diagnóstico real da captura): quando o
 * navegador não informa a faixa capturada, o valor é null e a tela mostra
 * "n/d" — nada é estimado aqui.
 */
export default function ResolutionControl({
  resolution,
  measured,
  busy,
  onSelect,
  qualityLimited = false,
  desktop = false,
}: ResolutionControlProps) {
  const choices = desktop
    ? DESKTOP_CHOICES
    : qualityLimited
      ? RESOLUTIONS.filter((item) => item.value === '720' || item.value === '480')
      : RESOLUTIONS;
  const size = measuredSizeLabel(measured);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">
          Resolução
        </span>
        <span
          className="text-caption font-label-mono text-primary"
          aria-live="polite"
          aria-label="Resolução medida"
        >
          {busy ? 'Aplicando…' : size}
        </span>
      </div>
      <div className={`grid gap-3 ${desktop ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {choices.map((item) => {
          const detail = desktop
            ? DESKTOP_CHOICES.find((choice) => choice.value === item.value) ?? DETAIL[item.value]
            : DETAIL[item.value];
          const active = item.value === resolution;
          return (
            <HoverHint
              key={item.value}
              hint={busy ? 'Aplicando a nova resolução…' : `Mudar para ${detail.label} (${detail.badge})`}
              className="min-w-0"
            >
              <button
                type="button"
                onClick={() => onSelect(item.value)}
                disabled={busy}
                aria-label={`Resolução ${detail.badge}`}
                className={`flex w-full flex-col items-start px-3 py-3 rounded-xl text-left transition-[background-color,border-color,transform] duration-fast ease-out hover:-translate-y-px active:scale-[0.98] cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
 active
 ? 'bg-primary/10 border-2 border-primary animate-select-pop'
 : 'bg-surface-container border-2 border-transparent hover:border-outline-variant'
 }`}
              >
                <div className="flex items-center justify-between w-full gap-2">
                  <span className={`font-medium ${active ? 'text-primary font-semibold' : 'text-on-surface'}`}>
                    {detail.label}
                  </span>
                  <span className={`text-caption font-label-mono ${active ? 'text-primary font-semibold' : 'text-on-surface-variant'}`}>
                    {detail.badge}
                  </span>
                </div>
                <span className={`text-caption pt-0.5 ${active ? 'text-on-surface font-medium' : 'text-on-surface-variant'}`}>
                  {detail.desc}
                </span>
              </button>
            </HoverHint>
          );
        })}
      </div>
    </div>
  );
}
