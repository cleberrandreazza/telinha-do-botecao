import { useMemo, useState } from 'react';
import type { DiscoveredPlaybackSource } from '../lib/party/sourceDiscovery';
import { SOURCE_RESOLUTIONS, sourceCard, sourceResolution, sourceSeeders, type SourceResolution } from '../lib/party/sourceCard';
import Icon from './ui/Icon';

interface PartySourceListProps {
  sources: DiscoveredPlaybackSource[];
  selected: number;
  onSelect: (index: number) => void;
  onRefresh?: () => void;
}

function resolutionOf(entry: DiscoveredPlaybackSource): SourceResolution | null {
  return sourceResolution(`${entry.source.name ?? ''}\n${entry.source.label}`);
}

export default function PartySourceList({ sources, selected, onSelect, onRefresh }: PartySourceListProps) {
  const [filter, setFilter] = useState('all');
  const [quality, setQuality] = useState<SourceResolution | 'all'>('all');
  const providers = useMemo(
    () => [...new Set(sources.map((entry) => entry.providers[0]).filter((name): name is string => Boolean(name)))],
    [sources],
  );
  const active = providers.includes(filter) ? filter : 'all';
  const qualities = useMemo(() => {
    const present = new Set(sources.map(resolutionOf).filter((item): item is SourceResolution => item !== null));
    return SOURCE_RESOLUTIONS.filter((item) => present.has(item));
  }, [sources]);
  const activeQuality = qualities.includes(quality as SourceResolution) ? quality : 'all';
  const visible = sources
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => active === 'all' || entry.providers[0] === active)
    .filter(({ entry }) => activeQuality === 'all' || resolutionOf(entry) === activeQuality)
    .sort((a, b) => sourceSeeders(b.entry.source) - sourceSeeders(a.entry.source));
  const groups = new Map<string, typeof visible>();
  for (const item of visible) {
    const provider = item.entry.providers[0] || 'Fonte';
    const group = groups.get(provider) ?? [];
    group.push(item);
    groups.set(provider, group);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {onRefresh && (
          <button type="button" aria-label="Atualizar fontes" onClick={onRefresh} className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-container text-on-surface hover:bg-surface-container-high">
            <Icon name="sync" size={16} />
          </button>
        )}
        <FilterChip pressed={active === 'all' && activeQuality === 'all'} onClick={() => { setFilter('all'); setQuality('all'); }}>Todos</FilterChip>
        {providers.map((provider) => (
          <FilterChip key={provider} pressed={active === provider} onClick={() => setFilter(active === provider ? 'all' : provider)}>{provider}</FilterChip>
        ))}
      </div>
      {qualities.length > 0 && (
        <div className="mt-2 flex items-center gap-2 overflow-x-auto pb-1">
          {qualities.map((item) => (
            <FilterChip key={item} pressed={activeQuality === item} onClick={() => setQuality(activeQuality === item ? 'all' : item)}>{item}</FilterChip>
          ))}
        </div>
      )}
      <div className="mt-3 min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        {visible.length === 0 && <p className="px-1 text-label text-on-surface-variant">Nenhuma fonte com esse filtro.</p>}
        {[...groups.entries()].map(([provider, items]) => (
          <section key={provider}>
            <h3 className="px-1 text-label font-semibold text-on-surface">{provider}</h3>
            <ul className="mt-2 flex flex-col gap-2">
              {items.map(({ entry, index }) => {
                const card = sourceCard(entry.source, provider);
                const picked = index === selected;
                return (
                  <li key={`${card.provider}:${entry.source.url || entry.source.infoHash || entry.source.ytId || index}:${index}`}>
                    <button
                      type="button"
                      aria-pressed={picked}
                      onClick={() => onSelect(index)}
                      className={`w-full rounded-2xl px-3 py-3 text-left ${picked ? 'bg-surface-container-highest ring-1 ring-white/50' : 'bg-black/35 hover:bg-black/50'}`}
                    >
                      <span className="block text-micro text-on-surface-variant">{card.provider}</span>
                      <span className="mt-0.5 block text-body font-bold text-on-surface">{card.quality}</span>
                      {card.lines.map((line, lineIndex) => (
                        <span key={lineIndex} className="mt-1 line-clamp-2 block text-label leading-snug text-on-surface-variant">{line}</span>
                      ))}
                      {(card.peers || card.size || card.tag) && (
                        <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-on-surface-variant">
                          {card.peers && <Meta icon="group" tone="text-violet-300" value={card.peers} />}
                          {card.size && <Meta icon="hard_drive" tone="text-emerald-300" value={card.size} />}
                          {card.tag && <Meta icon="folder" tone="text-sky-300" value={card.tag} />}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function FilterChip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`shrink-0 rounded-full px-3 py-1 text-label font-semibold ${pressed ? 'bg-white text-black' : 'bg-surface-container text-on-surface hover:bg-surface-container-high'}`}
    >
      {children}
    </button>
  );
}

function Meta({ icon, tone, value }: { icon: string; tone: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <Icon name={icon} size={13} className={tone} />
      {value}
    </span>
  );
}
