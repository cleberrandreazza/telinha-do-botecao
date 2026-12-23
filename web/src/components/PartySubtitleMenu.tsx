import { useEffect, useMemo, useRef, useState } from 'react';
import { groupPresentedSubtitles, subtitleLanguageKey, subtitleOptionText } from '../lib/party/subtitleLabels';
import { SUBTITLE_OFFSET_MAX, SUBTITLE_OFFSET_STEP, formatSubtitleOffset, nextSubtitleOffset, subtitleScaleLabel } from '../lib/party/subtitleOffset';
import type { PartySubtitle } from '../lib/party/partyTypes';
import type { SubtitleStyle } from '../lib/party/subtitleStyle';
import PartySubtitleLook from './PartySubtitleLook';
import Icon from './ui/Icon';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';
import IconButton from './ui/IconButton';

interface PartySubtitleMenuProps {
  tracks: PartySubtitle[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  onClose: () => void;
  /** Ajuste local de sincronia (s). Positivo = legenda aparece depois. */
  offset?: number;
  onOffsetChange?: (next: number) => void;
  /** Escala de framerate achada pela sincronia automática (1 = normal). */
  scale?: number;
  /** Zera offset e escala. */
  onReset?: () => void;
  /** Cor, fundo e tamanho. Sem isto (YouTube, Vimeo), o botão não aparece. */
  look?: { style: SubtitleStyle; onChange: (next: SubtitleStyle) => void };
  /** Sincronia automática contínua (chave ligada por padrão). */
  autoSync?: {
    on: boolean;
    state: 'off' | 'listening' | 'locked' | 'failed';
    heardSeconds: number;
    playing: boolean;
    available: boolean;
    /** Por que não se aplica a esta legenda. */
    note?: string;
    onToggle: (on: boolean) => void;
  };
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export default function PartySubtitleMenu({ tracks, selectedIndex, onSelect, onClose, offset = 0, onOffsetChange, scale = 1, onReset, look, autoSync }: PartySubtitleMenuProps) {
  const groups = useMemo(() => groupPresentedSubtitles(tracks), [tracks]);
  const activeKey = selectedIndex >= 0 ? subtitleLanguageKey(tracks[selectedIndex]?.lang || '') : '';
  const [lookOpen, setLookOpen] = useState(false);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const browseKey = groups.some((group) => group.key === pickedKey)
    ? pickedKey
    : groups.some((group) => group.key === activeKey)
      ? activeKey
      : groups[0]?.key ?? '';
  const browsed = groups.find((group) => group.key === browseKey) ?? groups[0];
  const listRef = useRef<HTMLDivElement>(null);
  const speedLabel = subtitleScaleLabel(scale);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-browsed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [browseKey]);

  const activeTrack = selectedIndex >= 0 ? tracks[selectedIndex] : undefined;
  // Legenda desligada e nenhum idioma aberto: a linha "Desativadas" fica em destaque.
  const offBrowsed = selectedIndex < 0 && !pickedKey;
  const syncStatus = autoSync && autoSync.available && autoSync.on
    ? autoSync.state === 'locked'
      ? { tone: 'ok' as const, text: 'Sincronizada' }
      : autoSync.state === 'failed'
        ? { tone: 'warn' as const, text: 'Não achou o ponto certo ainda · segue tentando' }
        : !autoSync.playing
          ? { tone: 'idle' as const, text: 'Dê play para começar a ouvir' }
          : { tone: 'idle' as const, text: `Ouvindo o filme… ${clock(autoSync.heardSeconds)}` }
    : null;
  const toneClass = { ok: 'text-primary', warn: 'text-tertiary', idle: 'text-on-surface-variant' };
  const dotClass = { ok: 'bg-primary', warn: 'bg-tertiary', idle: 'bg-outline' };

  if (tracks.length === 0) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center justify-between gap-3 pb-3">
          <p className="text-title font-semibold text-on-surface">Legendas</p>
          <IconButton icon="close" label="Fechar legendas" size="sm" onClick={onClose} />
        </div>
        <p className="m-auto text-body text-on-surface-variant">Nenhuma legenda disponível para este vídeo.</p>
      </div>
    );
  }

  if (look && lookOpen) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-2 pb-3">
          <IconButton icon="arrow_back" label="Voltar às legendas" size="sm" onClick={() => setLookOpen(false)} />
          <p className="flex-1 text-title font-semibold text-on-surface">Aparência da legenda</p>
          <IconButton icon="close" label="Fechar legendas" size="sm" onClick={onClose} />
        </div>
        <PartySubtitleLook style={look.style} onChange={look.onChange} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-3 pb-3">
        <p className="text-title font-semibold text-on-surface">Legendas</p>
        <span className="flex items-center gap-1">
          {look && (
            <button
              type="button"
              onClick={() => setLookOpen(true)}
              className="flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-label font-semibold text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
            >
              <Icon name="tune" size={16} />
              Aparência
            </button>
          )}
          <IconButton icon="close" label="Fechar legendas" size="sm" onClick={onClose} />
        </span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:gap-0">
        <section className="flex min-h-0 flex-col sm:pr-2">
          <p className="px-2 pb-2 text-caption uppercase tracking-wide text-subtle">Idiomas</p>
          <div ref={listRef} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain max-sm:max-h-36">
            <button
              type="button"
              aria-pressed={selectedIndex < 0}
              onClick={() => onSelect(-1)}
              className={`relative flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-body ${offBrowsed ? 'bg-surface-container-high font-medium text-on-surface' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'}`}
            >
              {offBrowsed && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-primary" />}
              <span>Desativadas</span>
              {selectedIndex < 0 && <Icon name="check" size={16} className="text-primary" />}
            </button>
            <div aria-hidden className="mx-2 my-1.5 h-px shrink-0 bg-line-soft" />
            {groups.map((group) => {
              const browsedRow = !offBrowsed && group.key === browsed?.key;
              const playing = selectedIndex >= 0 && group.tracks.some((item) => item.index === selectedIndex);
              return (
                <button
                  key={group.key}
                  type="button"
                  data-browsed={browsedRow ? 'true' : undefined}
                  aria-pressed={browsedRow}
                  onClick={() => {
                    setPickedKey(group.key);
                    // Idioma com uma opção só: não há o que escolher ao lado, então já liga.
                    const only = group.tracks.length === 1 ? group.tracks[0] : undefined;
                    if (only && only.index !== selectedIndex) onSelect(only.index);
                  }}
                  className={`relative flex items-center gap-2 rounded-lg px-3 py-2 text-left text-body ${browsedRow ? 'bg-surface-container-high font-medium text-on-surface' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'}`}
                >
                  {browsedRow && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-primary" />}
                  <span className="min-w-0 flex-1 truncate">{group.name}</span>
                  {playing && <span role="img" aria-label="em uso" className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
                  <span className="shrink-0 text-caption tabular-nums text-subtle">{group.tracks.length}</span>
                </button>
              );
            })}
          </div>
        </section>
        <section className="flex min-h-0 flex-col sm:border-l sm:border-line-soft sm:pl-4">
          {offBrowsed ? (
            <>
              <p className="px-1 pb-2 text-caption uppercase tracking-wide text-subtle">Legenda desligada</p>
              <div className="m-auto max-w-xs text-center text-body text-on-surface-variant">
                <p className="mb-1 font-semibold text-on-surface">Sem legenda</p>
                Escolha um idioma à esquerda para ligar.
              </div>
            </>
          ) : (
            <>
              <p className="px-1 pb-2 text-caption uppercase tracking-wide text-subtle">
                {browsed ? `${browsed.name} · ${browsed.tracks.length} ${browsed.tracks.length === 1 ? 'opção' : 'opções'}` : 'Legendas'}
              </p>
              <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain">
                {browsed?.tracks.map((item, position) => {
                  const active = item.index === selectedIndex;
                  const text = subtitleOptionText(item.track);
                  return (
                    <button
                      key={`${item.track.url}:${item.index}`}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onSelect(item.index)}
                      className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left ${active ? 'border-primary/55 bg-primary/[0.08]' : 'border-transparent hover:bg-surface-container'}`}
                    >
                      <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-lg text-caption tabular-nums ${active ? 'bg-primary text-on-primary' : 'bg-surface-container-high text-on-surface-variant'}`}>
                        {position + 1}
                      </span>
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="truncate text-body font-semibold text-on-surface">{text.title}</span>
                        {text.detail && <span className="truncate text-caption text-on-surface-variant">{text.detail}</span>}
                      </span>
                      {item.track.matched && (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-primary/15 px-2 py-0.5 text-micro font-semibold text-primary">Combina com o arquivo</span>
                      )}
                      {active && <Icon name="check" size={16} className="shrink-0 text-primary" />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </section>
      </div>
      {selectedIndex >= 0 && onOffsetChange && (
        <div className="-mx-4 -mb-4 mt-3 grid gap-2.5 border-t border-line-soft bg-surface-container-low px-4 py-3">
          {autoSync && (
            <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
              <button
                type="button"
                role="switch"
                aria-checked={autoSync.available && autoSync.on}
                aria-label="Sincronia automática"
                disabled={!autoSync.available}
                onClick={() => autoSync.onToggle(!autoSync.on)}
                className={`${switchTrackClass(autoSync.available && autoSync.on, 'sm')} disabled:cursor-not-allowed disabled:opacity-40`}
              >
                <span className={switchKnobClass(autoSync.available && autoSync.on, 'sm')} />
              </button>
              <span className="text-body font-semibold text-on-surface">Sincronia automática</span>
              {!autoSync.available ? (
                <span className="text-label text-on-surface-variant">
                  {autoSync.note ? autoSync.note : activeTrack?.embedded !== undefined || activeTrack?.translated !== undefined ? 'Esta já segue os horários do vídeo' : 'Só para legendas baixadas'}
                </span>
              ) : syncStatus ? (
                <span aria-live="polite" className={`inline-flex min-w-0 items-center gap-1.5 text-label tabular-nums ${toneClass[syncStatus.tone]}`}>
                  <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass[syncStatus.tone]}`} />
                  {syncStatus.text}
                </span>
              ) : (
                <span className="text-label text-on-surface-variant">Desligada</span>
              )}
            </div>
          )}
          <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-label text-on-surface-variant">Ajuste</span>
            <span className="inline-flex items-center rounded-lg bg-surface-container-high">
              <IconButton
                icon="remove"
                label="Mostrar legenda antes (0,5 s)"
                size="sm"
                disabled={offset <= -SUBTITLE_OFFSET_MAX}
                onClick={() => onOffsetChange(nextSubtitleOffset(offset, -SUBTITLE_OFFSET_STEP))}
              />
              <span aria-live="polite" className="min-w-16 text-center text-label font-semibold tabular-nums text-on-surface">{formatSubtitleOffset(offset)}</span>
              <IconButton
                icon="add"
                label="Mostrar legenda depois (0,5 s)"
                size="sm"
                disabled={offset >= SUBTITLE_OFFSET_MAX}
                onClick={() => onOffsetChange(nextSubtitleOffset(offset, SUBTITLE_OFFSET_STEP))}
              />
            </span>
            <button
              type="button"
              disabled={offset === 0 && !speedLabel}
              onClick={() => (onReset ? onReset() : onOffsetChange(0))}
              className="h-7 rounded-lg px-2.5 text-label text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface disabled:pointer-events-none disabled:opacity-40"
            >
              Zerar
            </button>
            {speedLabel && <span className="text-caption tabular-nums text-on-surface-variant">Velocidade {speedLabel}</span>}
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-caption text-subtle sm:ml-auto">
              <kbd className="inline-grid h-[18px] min-w-[18px] place-items-center rounded bg-surface-container-high px-1 font-mono text-micro text-on-surface-variant">G</kbd>
              <kbd className="inline-grid h-[18px] min-w-[18px] place-items-center rounded bg-surface-container-high px-1 font-mono text-micro text-on-surface-variant">H</kbd>
              ajuste fino de 0,1 s
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
