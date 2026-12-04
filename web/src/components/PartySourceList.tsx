import { useMemo, useState, type ReactNode } from 'react';
import type { DiscoveredPlaybackSource } from '../lib/party/sourceDiscovery';
import { SOURCE_RESOLUTIONS, sourceCard, sourceResolution, sourceSeeders, type SourceResolution } from '../lib/party/sourceCard';
import Icon from './ui/Icon';
import { pluginSourceDesktopOnly } from '../lib/party/browserSupport';
import { isTauriDesktop } from '../lib/utils';

interface PartySourceListProps {
  sources: DiscoveredPlaybackSource[];
  selected: number;
  onSelect: (index: number) => void;
  onRefresh?: () => void;
  /** Atualizando com a lista na tela: a lista fica e só o ícone gira. */
  refreshing?: boolean;
  /** O card escolhido está abrindo o player. */
  opening?: boolean;
}

function resolutionOf(entry: DiscoveredPlaybackSource): SourceResolution | null {
  return sourceResolution(`${entry.source.name ?? ''}\n${entry.source.label}`);
}

const LANGUAGE_LIMIT = 6;

/** Fontes agrupadas por addon, com chips de filtro fixos no topo. */
export default function PartySourceList({ sources, selected, onSelect, onRefresh, refreshing = false, opening = false }: PartySourceListProps) {
  // No navegador, fonte só-torrent não abre: o cartão aparece travado, com o motivo.
  const desktop = isTauriDesktop();
  const [filter, setFilter] = useState('all');
  const [quality, setQuality] = useState<SourceResolution | 'all'>('all');
  const providers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of sources) {
      const name = entry.providers[0] || 'Fonte';
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [sources]);
  const active = providers.some(([name]) => name === filter) ? filter : 'all';
  const qualities = useMemo(() => {
    const present = new Set(sources.map(resolutionOf).filter((item): item is SourceResolution => item !== null));
    return SOURCE_RESOLUTIONS.filter((item) => present.has(item));
  }, [sources]);
  const activeQuality = qualities.includes(quality as SourceResolution) ? quality : 'all';
  const visible = sources
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => active === 'all' || (entry.providers[0] || 'Fonte') === active)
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
      <div className="-mx-1 flex shrink-0 items-center gap-2 overflow-x-auto px-1 pb-3">
        {onRefresh && (
          <button
            type="button"
            aria-label="Atualizar fontes"
            title="Atualizar fontes"
            onClick={onRefresh}
            disabled={refreshing}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-container-high text-on-surface transition-colors duration-quick hover:bg-surface-container-highest disabled:cursor-wait"
          >
            <Icon name="sync" size={15} className={refreshing ? 'animate-spin' : ''} />
          </button>
        )}
        <FilterChip pressed={active === 'all' && activeQuality === 'all'} onClick={() => { setFilter('all'); setQuality('all'); }} count={sources.length}>Todas</FilterChip>
        {providers.length > 1 && providers.map(([provider, count]) => (
          <FilterChip key={provider} pressed={active === provider} onClick={() => setFilter(active === provider ? 'all' : provider)} count={count}>{provider}</FilterChip>
        ))}
      </div>
      {qualities.length > 1 && (
        <div className="-mx-1 flex shrink-0 items-center gap-2 overflow-x-auto px-1 pb-3">
          {qualities.map((item) => (
            <FilterChip key={item} pressed={activeQuality === item} onClick={() => setQuality(activeQuality === item ? 'all' : item)}>{item}</FilterChip>
          ))}
        </div>
      )}
      <div className="-mx-1 min-h-0 flex-1 space-y-5 overflow-y-auto px-1 pb-1">
        {visible.length === 0 && (
          <p className="flex flex-col items-start gap-2 px-1 py-6 text-label text-on-surface-variant">
            Nenhuma fonte com esses filtros.
            <button type="button" onClick={() => { setFilter('all'); setQuality('all'); }} className="font-semibold text-on-surface underline-offset-2 hover:underline">Limpar filtros</button>
          </p>
        )}
        {[...groups.entries()].map(([provider, items]) => (
          <section key={provider} style={{ contentVisibility: 'auto', containIntrinsicSize: `auto ${items.length * 112}px` }}>
            <h3 className="flex items-baseline gap-2 px-1 text-label font-semibold text-on-surface">
              {provider}
              <span className="font-normal text-subtle">{items.length}</span>
            </h3>
            <ul className="mt-2 flex flex-col gap-2">
              {items.map(({ entry, index }) => (
                <li key={`${provider}:${entry.source.url || entry.source.infoHash || entry.source.ytId || index}:${index}`}>
                  <SourceCard entry={entry} provider={provider} picked={index === selected} opening={opening && index === selected} desktopOnly={!desktop && pluginSourceDesktopOnly(entry.source)} onPick={() => onSelect(index)} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function SourceCard({ entry, provider, picked, opening, desktopOnly = false, onPick }: { entry: DiscoveredPlaybackSource; provider: string; picked: boolean; opening: boolean; desktopOnly?: boolean; onPick: () => void }) {
  const card = sourceCard(entry.source, provider);
  const languages = card.languages ?? [];
  const extraLanguages = languages.length - LANGUAGE_LIMIT;
  return (
    <button
      type="button"
      aria-pressed={picked}
      aria-busy={opening || undefined}
      aria-disabled={desktopOnly || undefined}
      title={desktopOnly ? 'Fonte torrent: só abre no app desktop' : undefined}
      onClick={desktopOnly ? undefined : onPick}
      className={`relative w-full rounded-2xl border p-3 text-left transition-colors duration-quick ${
        desktopOnly
          ? 'cursor-not-allowed border-line-soft bg-surface-container opacity-55'
          : picked
          ? 'border-primary bg-primary/10'
          : 'border-line-soft bg-surface-container hover:border-line hover:bg-surface-container-high'
      }`}
    >
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0 text-callout font-bold leading-tight text-on-surface">{card.quality}</span>
        {desktopOnly ? (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-surface-container-highest px-2 py-0.5 text-caption font-semibold text-on-surface-variant">
            <Icon name="lock" size={12} />
            Só no app desktop
          </span>
        ) : (
        <span
          aria-hidden
          className={`grid h-5 w-5 shrink-0 place-items-center rounded-full transition-colors duration-quick ${
            picked ? 'bg-primary text-on-primary' : 'border border-line text-transparent'
          }`}
        >
          <Icon name={opening ? 'sync' : 'check'} size={12} className={opening ? 'animate-spin' : ''} />
        </span>
        )}
      </span>
      {card.lines.map((line, lineIndex) => (
        <span key={lineIndex} className="mt-1 line-clamp-2 block text-label leading-snug text-on-surface-variant [overflow-wrap:anywhere]">{line}</span>
      ))}
      {(card.peers || card.size || card.tag) && (
        <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-subtle">
          {card.peers && <Meta icon="group" label="Seeders">{card.peers}</Meta>}
          {card.size && <Meta icon="hard_drive" label="Tamanho">{card.size}</Meta>}
          {card.tag && <Meta icon="folder" label="Origem">{card.tag}</Meta>}
        </span>
      )}
      {languages.length > 0 && (
        <span className="mt-2 flex flex-wrap items-center gap-1" aria-label={`Idiomas: ${languages.join(', ')}`}>
          <Icon name="translate" size={13} className="mr-0.5 text-subtle" />
          {languages.slice(0, LANGUAGE_LIMIT).map((language) => (
            <span key={language} className="rounded border border-line px-1.5 text-micro font-semibold leading-4 text-on-surface-variant">{language}</span>
          ))}
          {extraLanguages > 0 && <span className="text-micro text-subtle">+{extraLanguages}</span>}
        </span>
      )}
    </button>
  );
}

function FilterChip({ pressed, onClick, count, children }: { pressed: boolean; onClick: () => void; count?: number; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`inline-flex h-8 max-w-[11rem] shrink-0 items-center gap-1.5 rounded-full px-3 text-label font-semibold transition-colors duration-quick ${
        pressed ? 'bg-on-surface text-background' : 'bg-surface-container-high text-on-surface hover:bg-surface-container-highest'
      }`}
    >
      <span className="truncate">{children}</span>
      {count !== undefined && <span className={pressed ? 'opacity-60' : 'text-subtle'}>{count}</span>}
    </button>
  );
}

function Meta({ icon, label, children }: { icon: string; label: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1" title={label}>
      <Icon name={icon} size={13} />
      {children}
    </span>
  );
}

/** Esqueleto do card, mesma altura do card real: a lista não pula quando chega. */
export function SourceCardSkeleton() {
  return (
    <div aria-hidden className="rounded-2xl border border-line-soft bg-surface-container p-3">
      <div className="h-4 w-20 animate-pulse rounded bg-surface-container-highest" />
      <div className="mt-2 h-3 w-full animate-pulse rounded bg-surface-container-high" />
      <div className="mt-1.5 h-3 w-2/3 animate-pulse rounded bg-surface-container-high" />
      <div className="mt-3 h-3 w-1/2 animate-pulse rounded bg-surface-container-high" />
    </div>
  );
}
