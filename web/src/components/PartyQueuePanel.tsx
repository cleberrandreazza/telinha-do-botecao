import { useEffect, useRef, useState } from 'react';
import { m } from 'motion/react';
import { canEditPartyQueue, canManagePartyQueue, isPartyStaff } from '../lib/party/partySteer';
import { moveId, watchHeading } from '../lib/party/partySessionView';
import type { PartyQueueItem, PartySource, PartyState } from '../lib/party/partyTypes';
import { youtubeDisplayTitle, youtubeThumbSources } from '../lib/party/youtube';
import { AccessSwitch } from './PartyPeoplePanel';
import { PartyThumb, sessionArt } from './PartySessions';
import Button from './ui/Button';
import { FeedbackBanner } from './ui/FeedbackBanner';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';

const QUEUE_LIMIT = 50;
const UNDO_MS = 8_000;

interface PartyQueuePanelProps {
  party: PartyState;
  myPeerId: string;
  error?: string | null;
  /** Item que outra pessoa acabou de pôr na fila. */
  added: PartyQueueItem | null;
  onDismissAdded: () => void;
  onRemove: (itemId: string) => void;
  onMove: (itemId: string, toIndex: number) => void;
  onClear: () => void;
  onUndo: () => void;
  onPlayNow: (itemId: string) => void;
  onClearError: () => void;
  onSelectContent: () => void;
  onAutoplay: (on: boolean) => void;
}

function sourceLabel(source: PartySource): string {
  if (source.kind === 'youtube') return 'YouTube';
  if (source.kind === 'vimeo') return 'Vimeo';
  if (source.kind === 'stream') return 'Vídeo';
  return source.kind === 'file' ? 'Arquivo' : 'Link';
}

function copyOf(source: PartySource): { title: string; from: string } {
  const heading = watchHeading(youtubeDisplayTitle(source.title, source.kind === 'youtube' ? source.videoId : undefined));
  return heading.episode ? { title: heading.episode, from: heading.main } : { title: heading.main, from: sourceLabel(source) };
}

function itemArt(item: PartyQueueItem): string[] {
  const art = [item.art?.background, item.art?.poster].filter((url): url is string => Boolean(url));
  return item.source.kind === 'youtube' ? [...art, ...youtubeThumbSources(undefined, item.source.videoId, 'card')] : art;
}

function Thumb({ sources }: { sources: string[] }) {
  return (
    <span className="relative grid h-9 w-16 shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container-high text-subtle">
      <Icon name="movie" size={16} />
      {sources.length > 0 && <PartyThumb sources={sources} className="absolute inset-0 h-full w-full object-cover" />}
    </span>
  );
}

/** Aba "Fila" do painel da sessão. */
export default function PartyQueuePanel({
  party, myPeerId, error, added, onDismissAdded, onRemove, onMove, onClear, onUndo, onPlayNow, onClearError, onSelectContent, onAutoplay,
}: PartyQueuePanelProps) {
  const queue = party.queue ?? [];
  const canRun = canManagePartyQueue(party, myPeerId);
  const canEdit = canEditPartyQueue(party, myPeerId);
  const full = queue.length >= QUEUE_LIMIT;
  const [confirmClear, setConfirmClear] = useState(false);
  const [undo, setUndo] = useState<{ text: string } | null>(null);
  useEffect(() => {
    if (!undo) return undefined;
    const timer = window.setTimeout(() => setUndo(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);

  // Ordem local enquanto arrasta e até o servidor responder, para a lista não pular de volta.
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const orderRef = useRef<string[]>([]);
  useEffect(() => {
    if (!dragging) setOrder(null);
  }, [party.queueSeq]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!order || dragging) return undefined;
    // Comando recusado (muito rápido, sem permissão): volta à ordem da sala.
    const timer = window.setTimeout(() => setOrder(null), 1_500);
    return () => window.clearTimeout(timer);
  }, [order, dragging]);
  const ids = queue.map((item) => item.id);
  const byId = new Map(queue.map((item) => [item.id, item]));
  const shownIds = order ? [...order.filter((id) => byId.has(id)), ...ids.filter((id) => !order.includes(id))] : ids;
  orderRef.current = shownIds;

  useEffect(() => {
    if (!dragging) return undefined;
    const onPointerMove = (event: PointerEvent) => {
      const list = listRef.current;
      if (!list) return;
      const scroller = list.closest('[data-party-scroll]');
      const box = scroller?.getBoundingClientRect();
      if (scroller && box) {
        if (event.clientY > box.bottom - 32) scroller.scrollTop += 12;
        if (event.clientY < box.top + 32) scroller.scrollTop -= 12;
      }
      const rows = [...list.children].map((row) => row.getBoundingClientRect());
      const from = orderRef.current.indexOf(dragging);
      const above = rows[from - 1];
      const below = rows[from + 1];
      if (above && event.clientY < above.top + above.height / 2) setOrder(moveId(orderRef.current, dragging, from - 1));
      else if (below && event.clientY > below.top + below.height / 2) setOrder(moveId(orderRef.current, dragging, from + 1));
    };
    const finish = () => {
      setDragging(null);
      const to = orderRef.current.indexOf(dragging);
      if (to >= 0 && to !== ids.indexOf(dragging)) onMove(dragging, to);
      else setOrder(null);
    };
    const cancel = () => {
      setDragging(null);
      setOrder(null);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
    };
  }); // cada render lê a fila e a ordem atuais

  const current = copyOf(party.source);
  return (
    <>
      <div data-party-scroll className="min-h-0 flex-1 overflow-y-auto p-3">
        {error && (
          <div className="mb-3 flex items-start gap-1">
            <FeedbackBanner tone="warning" message={error} />
            <IconButton icon="close" label="Dispensar" size="sm" onClick={onClearError} />
          </div>
        )}
        {added && (
          <div role="status" className="mb-3 flex items-center gap-2 rounded-xl bg-surface-container-high py-2 pl-3 pr-2 text-label">
            <span className="min-w-0 flex-1 break-words">{added.addedByName} adicionou “{copyOf(added.source).title}”.</span>
            <IconButton icon="close" label="Dispensar" size="sm" onClick={onDismissAdded} />
          </div>
        )}
        <h3 className="mb-1 px-1 text-caption font-semibold text-subtle">{party.ended ? 'Acabou de tocar' : 'Tocando agora'}</h3>
        <div className="flex items-center gap-3 rounded-xl bg-surface-container-low p-2">
          <Thumb sources={sessionArt(party, 'hero')} />
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 break-words text-label font-semibold">{current.title}</p>
            <p className="truncate text-caption text-subtle">{current.from}</p>
          </div>
        </div>
        {isPartyStaff(party, myPeerId) && (
          <div className="mt-2">
            <AccessSwitch
              checked={party.queueAutoplay !== false}
              label="Próximo já começa tocando"
              hint={party.queueAutoplay !== false ? 'Toca quando carregar para todos' : 'Carrega e espera o play'}
              onChange={onAutoplay}
            />
          </div>
        )}
        {queue.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <Icon name="queue" size={28} className="mx-auto text-subtle" />
            <p className="mt-3 text-callout font-semibold">Nada na fila</p>
            <p className="mt-1 text-label text-on-surface-variant">
              {canEdit ? 'Escolha o que a sala vai ver depois deste vídeo.' : 'Quando alguém escolher o próximo vídeo, ele aparece aqui.'}
            </p>
          </div>
        ) : (
          <>
            <div className="mb-1 mt-3 flex min-h-7 items-center justify-between px-1">
              <h3 className="text-caption font-semibold text-subtle">A seguir · {queue.length}{full ? ` de ${QUEUE_LIMIT}` : ''}</h3>
              {canEdit && queue.length > 1 && (
                <Button size="sm" variant="ghost" onClick={() => { setUndo(null); setConfirmClear(true); }}>Limpar fila</Button>
              )}
            </div>
            <ol ref={listRef}>
              {shownIds.map((id, index) => {
                const item = byId.get(id)!;
                const copy = copyOf(item.source);
                const lifted = dragging === id;
                return (
                  <li
                    key={id}
                    className={`flex items-center gap-2 rounded-xl py-2 pr-1 ${canEdit ? 'pl-1' : 'pl-2'} ${lifted ? 'relative z-[1] bg-surface-container-high shadow-modal ring-1 ring-primary' : added?.id === id ? 'bg-primary/10' : 'hover:bg-surface-container-low'}`}
                  >
                    {canEdit && (
                      <button
                        type="button"
                        aria-label={`Mover ${copy.title}, posição ${index + 1} de ${queue.length}. Use as setas para cima e para baixo.`}
                        onPointerDown={(event) => {
                          if (event.button !== 0) return;
                          setOrder(shownIds);
                          setDragging(id);
                        }}
                        onKeyDown={(event) => {
                          const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
                          if (!step) return;
                          event.preventDefault();
                          event.stopPropagation();
                          const to = index + step;
                          if (to < 0 || to >= shownIds.length || event.repeat) return;
                          setOrder(moveId(shownIds, id, to));
                          onMove(id, to);
                        }}
                        className={`grid h-9 w-5 shrink-0 touch-none place-items-center rounded ${lifted ? 'cursor-grabbing text-primary' : 'cursor-grab text-subtle hover:text-on-surface'}`}
                      >
                        <Icon name="drag_indicator" size={16} />
                      </button>
                    )}
                    <Thumb sources={itemArt(item)} />
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 break-words text-label font-semibold" title={copy.title}>{copy.title}</p>
                      <p className="truncate text-caption text-subtle">{copy.from} · por {item.addedByName}</p>
                    </div>
                    {canRun && <IconButton icon="play_arrow" label={`Tocar agora: ${copy.title}`} size="sm" onClick={() => onPlayNow(id)} />}
                    {canEdit && (
                      <IconButton
                        icon="close"
                        label={`Tirar da fila: ${copy.title}`}
                        size="sm"
                        onClick={() => {
                          onRemove(id);
                          setUndo({ text: `“${copy.title}” saiu da fila.` });
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>
      <footer className="shrink-0 border-t border-line-soft p-3">
        {confirmClear && queue.length > 0 ? (
          <div role="alertdialog" aria-label="Limpar a fila">
            <p className="text-callout font-semibold">Tirar os {queue.length} vídeos da fila?</p>
            <p className="mt-1 text-label text-on-surface-variant">O vídeo que está tocando continua.</p>
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="ghost" autoFocus onClick={() => setConfirmClear(false)}>Cancelar</Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmClear(false);
                  onClear();
                  setUndo({ text: 'A fila foi limpa.' });
                }}
              >
                Limpar fila
              </Button>
            </div>
          </div>
        ) : canEdit ? (
          <>
            {undo && (
              <m.div
                role="status"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2 }}
                className="mb-3 flex items-center gap-2 rounded-xl bg-surface-container-high py-2 pl-3 pr-2 text-label"
              >
                <span className="line-clamp-2 min-w-0 flex-1 break-words">{undo.text}</span>
                <Button size="sm" variant="secondary" onClick={() => { onUndo(); setUndo(null); }}>Desfazer</Button>
              </m.div>
            )}
            {full && <p className="mb-3 text-label text-on-surface-variant">A fila está cheia. Tire um vídeo para adicionar outro.</p>}
            <Button fullWidth variant={queue.length === 0 ? 'primary' : 'secondary'} icon="add" disabled={full} onClick={() => { onClearError(); onSelectContent(); }}>
              Selecionar conteúdo
            </Button>
          </>
        ) : (
          <p className="text-label text-on-surface-variant">Só quem conduz a sessão mexe na fila.</p>
        )}
      </footer>
    </>
  );
}
