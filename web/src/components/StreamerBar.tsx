import { SOURCE_OPTIONS, sourceLabel, type DisplaySource } from '../lib/sourceSwitch';
import ResolutionControl, { type StreamResolution } from './ResolutionControl';
import { FRAMERATES, type StreamFrameRate } from './StreamSettings';
import { HoverHint } from './HoverHint';

interface StreamerBarProps {
  /** Superfície capturada de verdade ("browser"/"window"/"monitor") ou null. */
  measuredSurface: string | null;
  /** Pedido de troca de fonte. */
  onSelectSource: (source: DisplaySource) => void;
  /** Resolução selecionada. */
  resolution: StreamResolution;
  /** Resolução medida na captura. null quando o navegador não informa. */
  measuredResolution: string | null;
  /** Chamado com a resolução pedida. */
  onSelectResolution: (resolution: StreamResolution) => void;
  /** Taxa de quadros selecionada. */
  frameRate: StreamFrameRate;
  /** Taxa de quadros medida na captura. null quando o navegador não informa. */
  measuredFrameRate: number | null;
  /** Chamado com a taxa de quadros pedida. */
  onSelectFrameRate: (frameRate: StreamFrameRate) => void;
  /** true enquanto uma mudança está sendo aplicada. */
  busy: boolean;
  /** Aviso com o motivo real de uma falha (faixa âmbar). */
  notice: string | null;
  /** O aviso explica a captura; não é uma falha. */
  informative?: boolean;
  /** Sem relay desktop, a resolução não passa de 720p. */
  qualityLimited?: boolean;
  /** App desktop: a troca abre o seletor de janela, sem os alvos do navegador. */
  desktop?: boolean;
  /** Transmissão nativa: 30 FPS fica selecionado e 60 FPS não pode ser escolhido. */
  nativeLock?: boolean;
}

/**
 * Configurações de quem transmite — abertas pelo menu do preview local.
 *
 * Reúne as três coisas que o transmissor mexe durante a live: trocar o
 * conteúdo capturado, a resolução e a taxa de quadros.
 *
 * A fonte que aparece como ativa é a medida. Sem superfície, o rótulo fica
 * vazio. Taxa 0 da captura por canvas também fica vazia: não é um fps real.
 */
export default function StreamerBar({
  measuredSurface,
  onSelectSource,
  resolution,
  measuredResolution,
  onSelectResolution,
  frameRate,
  measuredFrameRate,
  onSelectFrameRate,
  busy,
  notice,
  informative = false,
  qualityLimited = false,
  desktop = false,
  nativeLock = false,
}: StreamerBarProps) {
  const activeSource = measuredSurface ?? null;
  const knownSource = sourceLabel(activeSource);
  const fpsLabel = measuredFrameRate !== null && measuredFrameRate > 0
    ? `${Math.round(measuredFrameRate)} fps`
    : null;

  return (
    <div className="flex flex-col gap-2 items-stretch w-[min(24rem,calc(100vw-2rem))]">
      {/* Falha: faixa âmbar. Aviso da captura: faixa neutra, não é defeito. */}
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className={`px-2.5 py-1.5 rounded-lg border text-[11px] leading-snug ${
            informative
              ? 'bg-surface-container/80 border-outline-variant/30 text-on-surface-variant'
              : 'bg-amber-500/10 border-amber-500/20 text-amber-200/90'
          }`}
        >
          {notice}
        </div>
      )}

      <div className="flex flex-col gap-4 rounded-2xl bg-[#18191c] border border-surface-container-highest p-3.5 shadow-2xl">
        {/* ── Trocar conteúdo ── */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">
              Trocar conteúdo
            </span>
            <span
              className="text-[11px] font-label-mono text-primary"
              aria-live="polite"
              aria-label="Fonte capturada"
            >
              {busy ? 'Trocando…' : knownSource === 'n/d' ? null : knownSource}
            </span>
          </div>
          {desktop ? (
            <button
              type="button"
              onClick={() => onSelectSource('window')}
              disabled={busy}
              className="px-3.5 py-2.5 rounded-xl bg-surface-container border border-transparent hover:border-outline-variant text-on-surface font-medium text-left transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
            >
              Trocar janela ou tela
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {SOURCE_OPTIONS.map((option) => {
                const active = option.value === activeSource;
                return (
                  <HoverHint key={option.value} hint={busy ? 'Aplicando a nova fonte…' : option.hint} className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSelectSource(option.value)}
                      disabled={busy}
                      aria-label={`Trocar conteúdo: ${option.label}`}
                      aria-pressed={active}
                      className={`w-full py-2.5 px-2 rounded-xl text-center transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                        active
                          ? 'bg-primary/10 border-2 border-primary text-primary font-semibold shadow-sm'
                          : 'bg-surface-container border border-transparent text-on-surface hover:border-outline-variant'
                      }`}
                    >
                      <span className="block text-[13px] font-medium leading-none">{option.label}</span>
                    </button>
                  </HoverHint>
                );
              })}
            </div>
          )}
          {!desktop && (
            <p className="text-[11px] leading-snug text-on-surface-variant">
              O navegador decide o que capturar no seletor nativo.
            </p>
          )}
        </div>

        {/* ── Qualidade (resolução) ── */}
        <ResolutionControl
          resolution={resolution}
          measured={measuredResolution}
          busy={busy}
          onSelect={onSelectResolution}
          qualityLimited={qualityLimited}
          desktop={desktop}
        />

        {/* ── Taxa de quadros ── */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">
              Taxa de quadros
            </span>
            <span
              className="text-[11px] font-label-mono text-primary"
              aria-live="polite"
              aria-label="Taxa de quadros medida"
            >
              {busy ? 'Aplicando…' : fpsLabel}
            </span>
          </div>
          <div className={`grid gap-2.5 ${desktop ? 'grid-cols-2' : 'grid-cols-3'}`}>
            {(desktop
              ? [
                { value: 30 as StreamFrameRate, label: '30 FPS', desc: nativeLock ? 'Pelo app' : 'Padrão', disabled: false },
                { value: 60 as StreamFrameRate, label: '60 FPS', desc: 'Fluido', disabled: nativeLock },
              ]
              : FRAMERATES.map((item) => ({
                value: item.value as StreamFrameRate,
                label: item.label,
                desc: item.value === 5 ? 'Só apresentação' : item.desc,
                disabled: false,
              }))
            ).map((item) => {
              const active = item.value === frameRate;
              const locked = item.disabled;
              const frameHint = locked
                ? '60 FPS ainda não está disponível na transmissão nativa.'
                : busy
                  ? 'Aplicando a nova taxa de quadros…'
                  : `${item.label} — ${item.desc}`;
              return (
                <HoverHint key={item.value} hint={frameHint} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => { if (!locked) onSelectFrameRate(item.value); }}
                    disabled={busy || locked}
                    aria-label={`Taxa de quadros ${item.label}`}
                    className={`flex w-full flex-col items-center justify-center py-2.5 px-2 rounded-xl text-center transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                      active
                        ? 'bg-primary/10 border-2 border-primary shadow-sm'
                        : 'bg-surface-container border border-transparent hover:border-outline-variant'
                    }`}
                  >
                    <span className={`font-medium ${active ? 'text-primary font-semibold' : 'text-on-surface'}`}>
                      {item.label}
                    </span>
                    <span className={`text-[11px] pt-0.5 ${active ? 'text-primary font-medium' : 'text-on-surface-variant'}`}>
                      {item.desc}
                    </span>
                  </button>
                </HoverHint>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
