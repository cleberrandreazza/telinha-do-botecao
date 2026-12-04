import { useEffect, useMemo, useRef, useState } from 'react';
import { groupPresentedSubtitles, subtitleLanguageKey } from '../lib/party/subtitleLabels';
import type { PartySubtitle } from '../lib/party/partyTypes';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';

interface PartySubtitleMenuProps {
  tracks: PartySubtitle[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  onClose: () => void;
}

export default function PartySubtitleMenu({ tracks, selectedIndex, onSelect, onClose }: PartySubtitleMenuProps) {
  const groups = useMemo(() => groupPresentedSubtitles(tracks), [tracks]);
  const activeKey = selectedIndex >= 0 ? subtitleLanguageKey(tracks[selectedIndex]?.lang || '') : '';
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const browseKey = groups.some((group) => group.key === pickedKey)
    ? pickedKey
    : groups.some((group) => group.key === activeKey)
      ? activeKey
      : groups[0]?.key ?? '';
  const browsed = groups.find((group) => group.key === browseKey) ?? groups[0];
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-browsed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [browseKey]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-3 pb-3">
        <p className="text-title font-semibold text-on-surface">Legendas</p>
        <IconButton icon="close" label="Fechar legendas" size="sm" onClick={onClose} />
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-[14.5rem_minmax(0,1fr)] sm:gap-0">
        <section className="flex min-h-0 flex-col sm:pr-3">
          <p className="px-1 pb-2 text-caption uppercase tracking-wide text-on-surface-variant">Idiomas</p>
          <div ref={listRef} className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain max-sm:max-h-36">
            <button
              type="button"
              onClick={() => onSelect(-1)}
              className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-label ${selectedIndex < 0 ? 'bg-surface-container text-on-surface' : 'text-on-surface-variant hover:bg-surface-container'}`}
            >
              <span>Desativadas</span>
              {selectedIndex < 0 && <Icon name="check" size={14} />}
            </button>
            {groups.map((group) => {
              const browsedRow = group.key === browsed?.key;
              const playing = selectedIndex >= 0 && group.tracks.some((item) => item.index === selectedIndex);
              return (
                <button
                  key={group.key}
                  type="button"
                  data-browsed={browsedRow ? 'true' : undefined}
                  aria-pressed={browsedRow}
                  onClick={() => setPickedKey(group.key)}
                  className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-label ${browsedRow ? 'bg-inverse-surface text-inverse-on-surface' : playing ? 'bg-surface-container text-on-surface' : 'text-on-surface hover:bg-surface-container'}`}
                >
                  <span className="min-w-0 truncate">{group.name}</span>
                  <span className={`grid h-6 min-w-6 shrink-0 place-items-center rounded-full px-1.5 text-caption tabular-nums ${browsedRow ? 'bg-inverse-on-surface/15 text-inverse-on-surface' : 'bg-surface-container-high text-on-surface-variant'}`}>
                    {group.tracks.length}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
        <section className="flex min-h-0 flex-col sm:border-l sm:border-line sm:pl-4">
          <p className="px-1 pb-2 text-caption uppercase tracking-wide text-on-surface-variant">{browsed?.name ?? 'Legendas'}</p>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain">
            {browsed?.tracks.map((item, position) => {
              const active = item.index === selectedIndex;
              return (
                <button
                  key={`${item.track.url}:${item.index}`}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelect(item.index)}
                  className={`flex items-start justify-between gap-3 rounded-xl px-3 py-3 text-left ${active ? 'bg-surface-container ring-1 ring-primary' : 'hover:bg-surface-container'}`}
                >
                  <span className="grid min-w-0 gap-1">
                    <span className="w-fit rounded-full bg-surface-container-high px-2 py-0.5 text-micro text-on-surface-variant">Opção {position + 1}</span>
                    <span className="truncate text-body font-semibold text-on-surface">{browsed.name}</span>
                  </span>
                  {active && <Icon name="check" size={16} className="mt-1 text-primary" />}
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
