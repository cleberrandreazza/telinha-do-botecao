import { useState } from 'react';
import { canEditPartyQueue, canManagePartyQueue } from '../lib/party/partySteer';
import type { PartyQueueItem, PartyState } from '../lib/party/partyTypes';
import { youtubeDisplayTitle } from '../lib/party/youtube';
import Button from './ui/Button';
import { FeedbackBanner } from './ui/FeedbackBanner';
import IconButton from './ui/IconButton';

interface PartyQueuePanelProps {
  party: PartyState;
  myPeerId: string;
  error?: string | null;
  onAddUrl: (url: string, position: 'next' | 'end') => void;
  onRemove: (itemId: string) => void;
  onMove: (itemId: string, toIndex: number) => void;
  onClear: () => void;
  onNext: () => void;
  onPlayNow: (itemId: string) => void;
  onClearError: () => void;
  onBrowseAddons: () => void;
}

function sourceLabel(item: PartyQueueItem): string {
  if (item.source.kind === 'youtube') return 'YouTube';
  if (item.source.kind === 'vimeo') return 'Vimeo';
  if (item.source.kind === 'stream') return 'Vídeo / Addon';
  return 'Link';
}

export default function PartyQueuePanel({
  party,
  myPeerId,
  error,
  onAddUrl,
  onRemove,
  onMove,
  onClear,
  onNext,
  onPlayNow,
  onClearError,
  onBrowseAddons,
}: PartyQueuePanelProps) {
  const [expanded, setExpanded] = useState(false);
  const queue = party.queue ?? [];
  const canRun = canManagePartyQueue(party, myPeerId);
  const canEdit = canEditPartyQueue(party, myPeerId);

  return (
    <section className="shrink-0 border-t border-line bg-surface">
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-2 text-label font-semibold text-on-surface hover:text-primary"
        >
          <span>{expanded ? '▾' : '▸'}</span>
          <span>Fila da sala</span>
          <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-caption tabular-nums">{queue.length}</span>
        </button>
        {canRun && queue.length > 0 && (
          <Button size="sm" variant="ghost" onClick={onNext}>Pular para próximo</Button>
        )}
        {canEdit && queue.length > 0 && (
          <Button size="sm" variant="ghost" onClick={onClear}>Limpar</Button>
        )}
        {canEdit && (
          <Button size="sm" variant="primary" icon="add" disabled={queue.length >= 50} onClick={() => { onClearError(); onBrowseAddons(); }}>
            Selecionar conteúdo
          </Button>
        )}
      </div>
      {error && <FeedbackBanner tone="error" message={error} className="mx-3 mb-2" />}
      {expanded && (
        <div className="max-h-64 animate-fade-in overflow-y-auto border-t border-line px-3 py-3">
          {queue.length === 0 ? (
            <p className="py-5 text-center text-label text-on-surface-variant">
              {canEdit ? 'A fila está vazia. Use “Selecionar conteúdo” para escolher o próximo vídeo.' : 'A fila está vazia.'}
            </p>
          ) : (
            <ol className="mt-3 flex flex-col gap-1">
              {queue.map((item, index) => {
                const label = youtubeDisplayTitle(item.source.title, item.source.kind === 'youtube' ? item.source.videoId : undefined);
                return (
                <li key={item.id} className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-surface-container">
                  <span className="w-5 shrink-0 text-caption tabular-nums text-subtle">{index + 1}.</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-label font-semibold text-on-surface" title={label}>{label}</p>
                    <p className="text-caption text-on-surface-variant">{sourceLabel(item)} · adicionado por {item.addedByName}</p>
                  </div>
                  {(canEdit || canRun) && (
                    <div className="flex shrink-0 items-center gap-1">
                      {canRun && <IconButton icon="play_arrow" label={`Tocar agora: ${label}`} size="sm" onClick={() => onPlayNow(item.id)} />}
                      {canEdit && <IconButton icon="expand_less" label="Subir" size="sm" disabled={index === 0} onClick={() => onMove(item.id, index - 1)} />}
                      {canEdit && <IconButton icon="expand_more" label="Descer" size="sm" disabled={index === queue.length - 1} onClick={() => onMove(item.id, index + 1)} />}
                      {canEdit && <IconButton icon="close" label={`Remover ${label}`} size="sm" onClick={() => onRemove(item.id)} />}
                    </div>
                  )}
                </li>
                );
              })}
            </ol>
          )}
          <p className="mt-2 text-caption text-subtle">
            {canRun
              ? 'Você pode organizar a fila e tocar um item agora.'
              : canEdit
                ? 'Você pode adicionar, tirar e reordenar. Tocar agora fica com o anfitrião e os administradores.'
                : 'Só o anfitrião e os administradores mexem na fila.'}
          </p>
        </div>
      )}
    </section>
  );
}
