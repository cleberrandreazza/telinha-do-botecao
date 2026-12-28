import { canStartPartyPlayback } from '../lib/party/partyStart';
import { canEditPartyQueue, canEndParty, canManagePartyQueue, canSteerParty } from '../lib/party/partySteer';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { MODAL_TRANSITION, modalBackdrop, modalPanel } from './motionSurfaces';
import { rememberContinueWatching } from '../lib/party/continueWatching';
import { bindPartyCatalog, episodeItem, partyCatalog, rememberQueuedCatalog, syncPartyCatalog, withOriginalLang } from '../lib/party/partyCatalog';
import { loadPlaybackSources } from '../lib/party/playbackSourceCache';
import { discoverPlaybackSources } from '../lib/party/sourceDiscovery';
import { partyTorrentWarmup } from '../lib/party/partyLocal';
import type { PartyAdmin, PartyQueueArt, PartySnapshot, PartyStartOptions } from '../lib/party/partyTypes';
import { partyEventTitle } from '../lib/party/partyPoster';
import { PARTY_PLUGINS_CHANGED_EVENT, type PartyPlugin, type PluginItem, type PluginSource } from '../lib/party/plugins';
import { episodeHeading, nextEpisode, nextEpisodeByTitle } from '../lib/party/titleShape';
import Button from './ui/Button';
import PartyOpenProblem, { SlowOpening } from './PartyOpenProblem';
import { EndSessionDialog, SessionPlayerHeader } from './PartySessionExit';
import PartyPeoplePanel from './PartyPeoplePanel';
import { PartyOverlay, PartySessionUiContext, partyPlayerClass, usePartyChanges, type PartyNotice, type PartyPanel, type PartySessionUiValue } from './PartySessionUi';
import { peopleOutside, sessionPeople, watchHeading } from '../lib/party/partySessionView';
import { youtubeDisplayTitle } from '../lib/party/youtube';
import IconButton from './ui/IconButton';
import PartyMovieDetail from './PartyMovieDetail';
import PartyNewSession from './PartyNewSession';
import PartyPlaybackSheets from './PartyPlaybackSheets';
import PartyPlayer from './PartyPlayer';
import PartyVimeoPlayer from './PartyVimeoPlayer';
import PartyYouTubeStage from './PartyYouTubeStage';
import PartyQueuePanel from './PartyQueuePanel';
import PartySessions from './PartySessions';
import type { PendingSessionStart } from './PartySessionSetup';
import { isTauriDesktop } from '../lib/utils';
import { invoke } from '@tauri-apps/api/core';
import ScreenTransition, { DetailPush, useScreenDirection } from './ScreenTransition';
import { AppTitlebar, AppWindowControls } from './ui/AppWindowControls';
import type { PeerInfo } from '../lib/types';

export interface WatchPartyActions {
  startFile: (file: File, options?: PartyStartOptions) => void;
  startUrl: (url: string, options?: PartyStartOptions) => void;
  startPlayback: (source: PluginSource, title: string, options?: PartyStartOptions) => void;
  join: (partyId: string) => void;
  leave: () => void;
  /** Encerra a sessão aberta ou, com o id, outra da lista. */
  end: (partyId?: string) => void;
  control: (playing: boolean, position: number, playbackRate?: number) => void;
  /** Estado do vídeo neste cliente: carregado, carregando ou fora do player (null). */
  reportReady: (partyId: string, ready: boolean | null) => void;
  /** Ajuste achado para uma legenda baixada: vale para a sala. */
  shareSubtitleTiming: (partyId: string, timing: { url: string; offset: number; scale: number }) => void;
  addQueueUrl: (url: string, position?: 'next' | 'end') => void;
  addPlaybackToQueue: (source: PluginSource, title: string, position?: 'next' | 'end', art?: PartyQueueArt) => void;
  replacePlayback: (source: PluginSource, title: string, overview?: string) => void;
  removeQueueItem: (itemId: string) => void;
  moveQueueItem: (itemId: string, toIndex: number) => void;
  clearQueue: () => void;
  /** Devolve o que esta pessoa acabou de tirar da fila. */
  undoQueueRemoval: () => void;
  nextQueue: (endedSeq?: number) => void;
  playQueueItem: (itemId: string) => void;
  queueEnded: (expectedSeq: number, position: number) => void;
  clearQueueError: () => void;
  /** O anfitrião escolhe os administradores. */
  setAdmins: (admins: PartyAdmin[]) => void;
  /** Anfitrião e administradores mudam o que os viewers podem fazer. */
  setAccess: (patch: { viewersCanPlay?: boolean; viewersCanQueue?: boolean; queueAutoplay?: boolean }) => void;
  dismissError: () => void;
  /** Reabre a fonte atual depois de um erro (torrent sem peers, rede caiu). */
  retryMedia?: () => void;
  serverNow: () => number;
}

interface WatchPartyStageProps {
  /** O palco está dentro da Room e reutiliza a barra de janela dela. */
  embeddedInRoom?: boolean;
  snapshot: PartySnapshot;
  actions: WatchPartyActions;
  myPeerId: string;
  forceMuted?: boolean;
  /** Volta para a lista de opções do palco. */
  onBack: () => void;
  /** Abre Configurações > Watch party. */
  onOpenSettings?: () => void;
  /** Gente e canais de voz da sala, para o seletor de administradores. */
  roomPeers?: readonly PeerInfo[];
  /**
   * Para onde esta abertura do palco vai.
   * `list` é a listagem de sessões, `new` é criar, `session` é o player.
   * `seq` sobe a cada pedido para a mesma tela poder ser pedida de novo.
   */
  entry?: PartyStageEntry;
  /** O player da sessão está na tela. Lista, Nova sessão e o PiP não contam. */
  onPlayerOpenChange?: (open: boolean) => void;
  /** Painel Fila/Pessoas aberto: devolve como fechá-lo; null quando fecha. */
  onSidePanelChange?: (close: (() => void) | null) => void;
  /** Fecha o fluxo Pet/Desktop e oculta a janela principal. */
  onCloseFlow?: () => void;
  /** Room escondida pelo PET: sem atalhos de teclado próprios. */
  hidden?: boolean;
  /** Código da sala, para chamar alguém quando a sessão está vazia. */
  roomCode?: string;
  /** Tira alguém da sessão; `minutes` -1 não deixa voltar. */
  onKick?: (partyId: string, peerId: string, minutes: number) => void;
}

export type PartyStageEntry = { seq: number; mode: 'list' | 'new' | 'session' };

const DEFAULT_ENTRY: PartyStageEntry = { seq: 0, mode: 'list' };

type View = { name: 'list' } | { name: 'new' } | { name: 'session' } | { name: 'detail'; plugin: PartyPlugin; item: PluginItem };

function viewForEntry(mode: PartyStageEntry['mode']): View {
  if (mode === 'new') return { name: 'new' };
  if (mode === 'session') return { name: 'session' };
  return { name: 'list' };
}

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full w-full items-center justify-center overflow-auto bg-background p-4">{children}</div>;
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="w-full max-w-md animate-pop-in rounded-2xl border border-line bg-surface p-5 text-center shadow-modal">{children}</div>;
}

function ProgressBar({ value }: { value: number }) {
  return (
    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
      <div className="h-full bg-primary-container transition-[width] duration-quick" style={{ width: `${value}%` }} />
    </div>
  );
}

/** O palco do modo Watch party: sessões, nova sessão, detalhe, download e player. */
export default function WatchPartyStage({ embeddedInRoom = false, snapshot, actions, myPeerId, forceMuted = false, onBack, onOpenSettings, roomPeers = [], entry = DEFAULT_ENTRY, onPlayerOpenChange, onSidePanelChange, onCloseFlow, hidden = false, roomCode, onKick }: WatchPartyStageProps) {
  const { party, joined, media, parties } = snapshot;
  const [panel, setPanel] = useState<PartyPanel | null>(null);
  const sidePanelOpen = panel !== null;
  useEffect(() => {
    if (!sidePanelOpen) return;
    onSidePanelChange?.(() => setPanel(null));
    return () => onSidePanelChange?.(null);
  }, [sidePanelOpen, onSidePanelChange]);
  const [menuOpen, setMenuOpen] = useState(false);
  /** YouTube tocando no libmpv: o palco fica transparente só enquanto isso durar. */
  const [youtubeOnMpv, setYoutubeOnMpv] = useState(false);
  const [endOpen, setEndOpen] = useState(false);
  const people = party ? sessionPeople(party, roomPeers, myPeerId) : [];
  const canEnd = (session: NonNullable<typeof party>) => canEndParty(session, myPeerId, roomPeers.map((peer) => peer.id));
  const changes = usePartyChanges(joined ? party : null, myPeerId, people);
  // Desktop: liga o motor BitTorrent (DHT) enquanto a pessoa escolhe o título.
  useEffect(() => {
    if (isTauriDesktop()) void partyTorrentWarmup().catch(() => {});
  }, []);
  useEffect(() => {
    if (joined) return;
    setPanel(null);
    setMenuOpen(false);
    setEndOpen(false);
  }, [joined]);
  const [view, setView] = useState<View>(() => viewForEntry(entry.mode));
  const seenEntry = useRef(entry.seq);
  useEffect(() => {
    if (joined && party && entry.mode === 'session' && view.name !== 'session') {
      setView({ name: 'session' });
    }
  }, [joined, party, entry.mode, view.name]);
  /** Sessões que já existiam ao confirmar. A lista só abre quando a nova entra de fato. */
  const [createWatch, setCreateWatch] = useState<{ joinNow: boolean; ids: ReadonlySet<string> } | null>(null);
  // Sem modal de confirmação: escolher o filme ou o vídeo já cria a sessão e entra nela.
  const startSession = (pending: PendingSessionStart) => {
    pending.start({ audience: 'room', voiceChannel: false, joinNow: true });
    setCreateWatch({ joinNow: true, ids: new Set(parties.map((item) => item.partyId)) });
  };
  // Links extras da nova sessão: entram na fila da sala assim que a sessão abre.
  const startQueueRef = useRef<string[]>([]);
  const startQueueTimers = useRef<number[]>([]);
  useEffect(() => {
    if (!createWatch) return;
    if (media.status === 'error' && media.error) {
      setCreateWatch(null);
      setView({ name: 'new' });
      return;
    }
    const created = parties.find((item) => (
      !createWatch.ids.has(item.partyId)
      && (item.createdById === myPeerId || item.byId === myPeerId)
    ));
    if (!created) return;
    setCreateWatch(null);
    setView(createWatch.joinNow ? { name: 'session' } : { name: 'list' });
  }, [createWatch, media.error, media.status, myPeerId, parties]);
  useEffect(() => {
    if (!joined || !party || startQueueRef.current.length === 0) return;
    const extra = startQueueRef.current;
    startQueueRef.current = [];
    // O servidor ignora comandos da sessão mais próximos que 60 ms: um por vez, na ordem.
    extra.forEach((url, index) => {
      startQueueTimers.current.push(window.setTimeout(() => actions.addQueueUrl(url, 'end'), 300 + index * 150));
    });
  }, [joined, party, actions]);
  useEffect(() => () => startQueueTimers.current.forEach((timer) => window.clearTimeout(timer)), []);
  const [browseEpoch, setBrowseEpoch] = useState(0);
  const [queueBrowseOpen, setQueueBrowseOpen] = useState(false);
  // O chat da sala só acompanha o player. Lista, Nova sessão e o catálogo da fila ficam sem ele.
  const playerOpen = Boolean(
    joined && party && !queueBrowseOpen && view.name !== 'list' && view.name !== 'new',
  );
  const onPlayerOpenChangeRef = useRef(onPlayerOpenChange);
  onPlayerOpenChangeRef.current = onPlayerOpenChange;
  useLayoutEffect(() => {
    onPlayerOpenChangeRef.current?.(playerOpen);
  }, [playerOpen]);
  useLayoutEffect(() => () => onPlayerOpenChangeRef.current?.(false), []);
  // Esc fecha o que estiver aberto por cima do vídeo, do mais novo para o mais antigo.
  useEffect(() => {
    if (hidden || (!panel && !menuOpen && !endOpen)) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (endOpen) setEndOpen(false);
      else if (menuOpen) setMenuOpen(false);
      else setPanel(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hidden, panel, menuOpen, endOpen]);
  const [resumeCatalog, setResumeCatalog] = useState(false);
  const [librarySheet, setLibrarySheet] = useState<'episodes' | 'sources' | null>(null);
  // Fim de sessão (encerrada pelo anfitrião, saída ou expulsão): a tela de "entrando" não pode ficar presa.
  const wasInSessionRef = useRef(false);
  useEffect(() => {
    if (joined && party) {
      wasInSessionRef.current = true;
      return;
    }
    if (!joined && wasInSessionRef.current) {
      wasInSessionRef.current = false;
      setQueueBrowseOpen(false);
      setResumeCatalog(false);
      setLibrarySheet(null);
      setView({ name: 'list' });
    }
  }, [joined, party]);
  // O pedido vem de fora (cartão, + da barra, convite). Um token antigo não pode
  // reabrir "Nova sessão" quando a pessoa volta para a listagem.
  useLayoutEffect(() => {
    if (seenEntry.current === entry.seq) return;
    seenEntry.current = entry.seq;
    setResumeCatalog(false);
    setCreateWatch(null);
    setQueueBrowseOpen(false);
    setLibrarySheet(null);
    setView(viewForEntry(entry.mode));
  }, [entry.seq, entry.mode]);
  const queuedNextRef = useRef(new Map<string, 'pending' | 'done' | number>());
  /** Sai só desta pessoa e volta para a lista de sessões. Não encerra para a sala. */
  const leaveSession = () => {
    actions.leave();
    setQueueBrowseOpen(false);
    setResumeCatalog(false);
    setLibrarySheet(null);
    setView({ name: 'list' });
  };
  const closeFlow = () => {
    if (playerOpen && joined && party) {
      // Fechar a janela só encerra o evento de quem criou; os outros apenas saem.
      if (party.createdById === myPeerId) actions.end();
      else leaveSession();
    }
    if (onCloseFlow) onCloseFlow();
    else {
      onBack();
      if (isTauriDesktop()) void invoke('hide_main_window').catch(() => {});
    }
  };

  // Instalar ou remover um plugin recarrega o catálogo sem sair da sala nem reiniciar o app.
  useEffect(() => {
    const restart = () => {
      if (joined) return;
      setBrowseEpoch((epoch) => epoch + 1);
      setView((current) => (current.name === 'list' ? current : { name: 'new' }));
    };
    window.addEventListener(PARTY_PLUGINS_CHANGED_EVENT, restart);
    return () => window.removeEventListener(PARTY_PLUGINS_CHANGED_EVENT, restart);
  }, [joined]);

  useEffect(() => {
    if (!joined || !party) return;
    bindPartyCatalog(party.partyId);
    syncPartyCatalog(party.partyId, party.currentQueueItemId, party.source);
    const manageable = canManagePartyQueue(party, myPeerId);
    if (!manageable) return;
    const catalog = partyCatalog(party.partyId);
    if (!catalog?.shape || catalog.shape.kind !== 'series') return;
    const next = nextEpisode(catalog.shape.episodes, catalog.episodeId)
      ?? nextEpisodeByTitle(catalog.shape.episodes, party.source.title);
    if (!next) return;
    const mark = `${party.partyId}:${next.id}`;
    const attempt = queuedNextRef.current.get(mark);
    if (attempt === 'pending' || attempt === 'done') return;
    if (typeof attempt === 'number' && Date.now() - attempt < 20_000) return;
    const title = episodeItem(catalog.item, next).title;
    if ((party.queue ?? []).some((item) => item.source.title === title || item.source.title.includes(episodeHeading(next)))) {
      queuedNextRef.current.set(mark, 'done');
      return;
    }
    queuedNextRef.current.set(mark, 'pending');
    void discoverPlaybackSources(catalog.plugin, episodeItem(catalog.item, next), undefined, undefined, { attachSubtitles: false }).then((result) => {
      const sources = result.sources.map((entry) => entry.source);
      const source = sources.find((item) => /^https?:\/\//i.test(item.url))
        ?? sources.find((item) => /^[0-9a-f]{40}$/i.test(item.infoHash ?? ''));
      if (!source) {
        queuedNextRef.current.set(mark, Date.now());
        return;
      }
      rememberQueuedCatalog(party.partyId, source, { ...catalog, episodeId: next.id });
      actions.addPlaybackToQueue(withOriginalLang(source, catalog.shape), title, 'end', {
        poster: next.thumbnail || catalog.shape?.poster || catalog.item.poster,
        background: catalog.shape?.background || catalog.item.background,
        logo: catalog.shape?.logo || catalog.item.logo,
        overview: next.overview || catalog.item.description,
      });
      queuedNextRef.current.set(mark, 'done');
    }).catch(() => {
      queuedNextRef.current.set(mark, Date.now());
    });
  }, [joined, party, myPeerId, actions]);

  const onPlayerSurface = Boolean(
    joined && party && (queueBrowseOpen || (view.name !== 'list' && view.name !== 'new')),
  );
  const embedPlayer = Boolean(
    onPlayerSurface && (party?.source.kind === 'youtube' || party?.source.kind === 'vimeo'),
  );
  const partyScreenKey = onPlayerSurface
    ? 'session'
    : media.status === 'preparing'
      ? 'preparing'
      : view.name === 'new' || view.name === 'detail'
        ? 'compose'
        : 'list';
  const partyDepth = partyScreenKey === 'session' || partyScreenKey === 'preparing'
    ? 3
    : view.name === 'detail'
      ? 2
      : view.name === 'new'
        ? 1
        : 0;
  const partyDirection = useScreenDirection(partyDepth);
  const detailDirection = useScreenDirection(view.name === 'detail' ? 1 : 0);
  const present = (child: ReactNode, showWindowControls = false) => (
    <ScreenTransition
      screenKey={partyScreenKey}
      direction={partyDirection}
      plain={embedPlayer}
      className="relative h-full w-full overflow-hidden"
    >
      {child}
      {showWindowControls && !embeddedInRoom && (isTauriDesktop() || Boolean(onCloseFlow)) && (
        <AppTitlebar onClose={closeFlow} tone="overlay" className="absolute inset-x-0 top-0 z-[100] h-8" />
      )}
    </ScreenTransition>
  );

  // A listagem continua acessível com uma sessão aberta. O player só entra ao escolher
  // uma sessão (ou pelo convite). Criar outro evento abre por cima; o catálogo da fila fica no player.
  if (joined && party && (queueBrowseOpen || (view.name !== 'list' && view.name !== 'new'))) {
    const streamVisual = party.source.kind === 'stream';
    const nativeMpvVisual = youtubeOnMpv || (streamVisual && isTauriDesktop() && /Windows/i.test(navigator.userAgent) && Boolean(media.src?.startsWith('http://127.0.0.1:')));
    const embedVisual = party.source.kind === 'youtube' || party.source.kind === 'vimeo';
    const failed = media.status === 'error';
    if (!failed && !streamVisual && (media.status !== 'ready' || (!embedVisual && !media.src))) {
      const searching = media.links === 0 && media.progress === 0;
      return present(
        <Panel>
          <Card>
            <p className="break-words text-body font-semibold text-on-surface">{partyEventTitle(party)}</p>
            <p className="mt-1 text-label text-on-surface-variant">
              {party.source.kind === 'youtube' || party.source.kind === 'vimeo' || party.source.kind === 'url'
                ? 'Entrando na sala…'
                : searching
                    ? 'Procurando quem tem o arquivo…'
                    : `Baixando da sala (${media.progress}%) de ${media.links} ${media.links === 1 ? 'par' : 'pares'}. Quando terminar, o filme começa no ponto em que todo mundo está.`}
            </p>
            {party.source.kind === 'file' && <ProgressBar value={media.progress} />}
            <div className="mt-4 flex justify-center gap-2">
              <Button variant="ghost" onClick={leaveSession}>Sair</Button>
              {canEnd(party) && <Button variant="danger" onClick={() => setEndOpen(true)}>Encerrar para todos</Button>}
            </div>
          </Card>
          <AnimatePresence>
            {endOpen && (
              <EndSessionDialog
                count={people.length}
                onCancel={() => setEndOpen(false)}
                onConfirm={() => {
                  setEndOpen(false);
                  actions.end();
                }}
              />
            )}
          </AnimatePresence>
        </Panel>,
        true,
      );
    }
    // Idempotente: o item da fila que entrou já aparece com a própria ficha neste render.
    syncPartyCatalog(party.partyId, party.currentQueueItemId, party.source);
    const catalog = partyCatalog(party.partyId);
    const canManage = canManagePartyQueue(party, myPeerId);
    const windowControls = !embeddedInRoom && (isTauriDesktop() || Boolean(onCloseFlow))
      ? <AppWindowControls tone="overlay" onClose={closeFlow} />
      : null;
    // Fontes, episódios e a escolha de conteúdo abrem fora do player: em tela cheia não apareceriam.
    const leaveFullscreen = () => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
    const openLibrary = (sheet: 'episodes' | 'sources') => {
      leaveFullscreen();
      setLibrarySheet(sheet);
    };
    const selectContent = () => {
      leaveFullscreen();
      setResumeCatalog(false);
      setView({ name: 'new' });
      setQueueBrowseOpen(true);
    };
    const hasEpisodes = catalog?.shape?.kind === 'series' && catalog.shape.episodes.length > 0;
    const cinema = {
      background: party.background || catalog?.shape?.background || catalog?.item.background,
      logo: party.logo || catalog?.shape?.logo || catalog?.item.logo,
      description: party.overview || catalog?.item.description,
    };
    const openSources = catalog && canManage ? () => openLibrary('sources') : undefined;
    const queue = party.queue ?? [];
    const notice: PartyNotice | null = snapshot.queueError && panel !== 'queue'
        ? { key: 'queue-error', icon: 'warning', text: 'Não deu para mexer na fila.', action: { label: 'Ver', run: () => setPanel('queue') } }
        : changes.notice
          ? {
            key: changes.notice.key,
            icon: changes.notice.kind === 'admin' ? 'security' : 'crown',
            text: changes.notice.text,
            ...(changes.notice.kind === 'admin' ? { action: { label: 'Ver o que mudou', run: () => { changes.clearNotice(); setPanel('people'); } } } : {}),
          }
          : null;
    const tabs = [
      { id: 'queue' as const, label: 'Fila', count: queue.length },
      { id: 'people' as const, label: 'Pessoas', count: people.length },
    ];
    const ui: PartySessionUiValue = {
      heading: watchHeading(party.name?.trim() || youtubeDisplayTitle(party.source.title, party.source.kind === 'youtube' ? party.source.videoId : undefined)),
      people,
      queue,
      panel,
      setPanel: (next) => {
        setMenuOpen(false);
        setPanel(next);
      },
      menuOpen,
      setMenuOpen,
      askEnd: () => setEndOpen(true),
      canEditQueue: canEditPartyQueue(party, myPeerId),
      selectContent,
      // Escolhendo outra coisa: a contagem do próximo espera.
      endedSeq: party.ended && !librarySheet && !queueBrowseOpen ? party.seq : null,
      playNextAfter: actions.nextQueue,
      pinned: Boolean(panel) || menuOpen || endOpen,
      overlay: (
        <PartyOverlay
          onClosePanel={() => setPanel(null)}
          notice={notice}
          panel={panel && (
            <>
              <div className="flex h-panel-head shrink-0 items-center gap-1 border-b border-line-soft px-2">
                <div role="tablist" aria-label="Painel da sessão" className="flex flex-1 gap-1">
                  {tabs.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={panel === tab.id}
                      onClick={() => setPanel(tab.id)}
                      className={`flex h-9 cursor-pointer items-center gap-2 rounded-lg px-3 text-label font-semibold transition-colors duration-quick ${panel === tab.id ? 'bg-surface-container-high text-on-surface' : 'text-on-surface-variant hover:bg-surface-container-low'}`}
                    >
                      {tab.label}
                      <span className="min-w-5 rounded-full bg-surface-container-highest px-1 text-center text-caption leading-5 tabular-nums">{tab.count}</span>
                    </button>
                  ))}
                </div>
                <IconButton icon="close" label="Fechar painel" onClick={() => setPanel(null)} />
              </div>
              {panel === 'queue' ? (
                <PartyQueuePanel
                  party={party}
                  myPeerId={myPeerId}
                  error={snapshot.queueError}
                  added={changes.added}
                  onDismissAdded={changes.clearAdded}
                  onRemove={actions.removeQueueItem}
                  onMove={actions.moveQueueItem}
                  onClear={actions.clearQueue}
                  onUndo={actions.undoQueueRemoval}
                  onPlayNow={actions.playQueueItem}
                  onClearError={actions.clearQueueError}
                  onSelectContent={selectContent}
                  onAutoplay={(on) => actions.setAccess({ queueAutoplay: on })}
                />
              ) : (
                <PartyPeoplePanel
                  party={party}
                  people={people}
                  outside={peopleOutside(party, roomPeers, myPeerId)}
                  roomCode={roomCode}
                  onAdmins={actions.setAdmins}
                  onAccess={actions.setAccess}
                  onKick={onKick ? (peerId, minutes) => onKick(party.partyId, peerId, minutes) : undefined}
                />
              )}
            </>
          )}
          dialog={endOpen && (
            <EndSessionDialog
              count={people.length}
              onCancel={() => setEndOpen(false)}
              onConfirm={() => {
                setEndOpen(false);
                actions.end();
              }}
            />
          )}
        />
      ),
    };
    // O iframe do YouTube/Vimeo entra parado: opacidade animada por cima faz ele achar que está coberto.
    return present(
      <PartySessionUiContext.Provider value={ui}>
      <div className="relative h-full w-full">
        {/* Sem contêiner com rolagem em volta do player: no WebView2 o vídeo dentro de área rolável
            era pintado pela metade (faixas pretas cortando a cena). */}
        <div className={`flex h-full w-full flex-col ${nativeMpvVisual ? "bg-transparent" : "bg-background"}`}>
          <div className="relative min-h-0 flex-1">
            {failed ? (
              <div className={`${partyPlayerClass(ui)} relative h-full w-full overflow-hidden`}>
                <SessionPlayerHeader
                  title={partyEventTitle(party)}
                  onBack={leaveSession}
                  canEnd={canEnd(party)}
                  actions={windowControls}
                  queueButton
                />
                <PartyOpenProblem
                  title={party.source.title || partyEventTitle(party)}
                  background={cinema.background}
                  logo={cinema.logo}
                  message={media.error ?? 'Não consegui carregar o vídeo.'}
                  recovering={media.recovering}
                  onRetry={party.source.kind !== 'file' ? actions.retryMedia : undefined}
                  onOpenSources={openSources}
                />
                {ui.overlay}
              </div>
            ) : party.source.kind === 'youtube' ? (
              <PartyYouTubeStage
                key={party.source.videoId}
                myPeerId={myPeerId}
                onMpvChange={setYoutubeOnMpv}
                party={party}
                serverNow={actions.serverNow}
                forceMuted={forceMuted}
                onControl={actions.control}
                onReadyChange={actions.reportReady}
                onQueueEnded={actions.queueEnded}
                onLeave={leaveSession}
                canEnd={canEnd(party)}
                canSteer={canSteerParty(party, myPeerId)}
                canStart={canStartPartyPlayback(party, myPeerId)}
                hidden={hidden}
                topActions={windowControls}
                onNext={canManage && (party.queue?.length ?? 0) > 0 ? () => actions.nextQueue() : undefined}
              />
            ) : party.source.kind === 'vimeo' ? (
              <PartyVimeoPlayer
                key={`${party.source.videoId}:${party.source.hash ?? ''}`}
                party={party}
                serverNow={actions.serverNow}
                forceMuted={forceMuted}
                onControl={actions.control}
                onReadyChange={actions.reportReady}
                onQueueEnded={actions.queueEnded}
                onLeave={leaveSession}
                canEnd={canEnd(party)}
                canSteer={canSteerParty(party, myPeerId)}
                canStart={canStartPartyPlayback(party, myPeerId)}
                hidden={hidden}
                topActions={windowControls}
                onNext={canManage && (party.queue?.length ?? 0) > 0 ? () => actions.nextQueue() : undefined}
              />
            ) : (
              <PartyPlayer
                party={party}
                hidden={hidden}
                src={media.src ?? ''}
                media={media}
                myPeerId={myPeerId}
                serverNow={actions.serverNow}
                forceMuted={forceMuted}
                onControl={actions.control}
                onReadyChange={actions.reportReady}
                onSubtitleTiming={actions.shareSubtitleTiming}
                onQueueEnded={actions.queueEnded}
                onLeave={leaveSession}
                canEnd={canEnd(party)}
                canSteer={canSteerParty(party, myPeerId)}
                canStart={canStartPartyPlayback(party, myPeerId)}
                topActions={windowControls}
                cinema={cinema}
                openingLabel={streamVisual && !media.src ? 'Buscando os dados do vídeo…' : null}
                onOpenEpisodes={hasEpisodes && canManage ? () => openLibrary('episodes') : undefined}
                onOpenSources={openSources}
                onNext={canManage && (party.queue?.length ?? 0) > 0 ? () => actions.nextQueue() : undefined}
              />
            )}
            {streamVisual && media.status === 'downloading' && openSources && (
              <SlowOpening key={party.currentQueueItemId ?? party.seq} afterMs={15_000} onOpenSources={openSources} />
            )}
            {librarySheet && catalog && (
              <PartyPlaybackSheets
                mode={librarySheet}
                context={catalog}
                partyId={party.partyId}
                onClose={() => setLibrarySheet(null)}
                onShowSources={() => setLibrarySheet('sources')}
                onPickSource={(source, title, overview) => {
                  actions.replacePlayback(source, title, overview);
                  setLibrarySheet(null);
                }}
              />
            )}
          </div>
        </div>
        <AnimatePresence>
        {queueBrowseOpen && (
          <m.div
            key="queue-browse"
            className="absolute inset-0 z-50 flex items-center justify-center bg-black/70 p-4 md:p-8"
            variants={modalBackdrop}
            initial="closed"
            animate="open"
            exit="closed"
            transition={MODAL_TRANSITION}
            onClick={() => {
              setResumeCatalog(false);
              setQueueBrowseOpen(false);
              setView({ name: 'session' });
            }}
          >
            <m.div
              role="dialog"
              aria-modal="true"
              aria-label="Selecionar conteúdo para a fila"
              variants={modalPanel}
              transition={MODAL_TRANSITION}
              onClick={(event) => event.stopPropagation()}
              className="relative h-[min(90vh,52rem)] max-h-full w-full max-w-6xl overflow-hidden rounded-3xl border border-line bg-background shadow-modal"
            >
              <DetailPush
                open={view.name === 'detail'}
                direction={detailDirection}
                list={(
                <PartyNewSession
                  embeddedInRoom={embeddedInRoom}
                  key={browseEpoch}
                  queueMode
                  suspended={view.name === 'detail'}
                  initialScreen={resumeCatalog ? 'catalog' : 'home'}
                  onBack={() => {
                    setResumeCatalog(false);
                    setQueueBrowseOpen(false);
                    setView({ name: 'session' });
                  }}
                  onPickUrl={(url) => {
                    actions.addQueueUrl(url, 'end');
                    setQueueBrowseOpen(false);
                    setView({ name: 'session' });
                  }}
                  onPickUrls={(urls, position = 'end') => {
                    // O servidor ignora comandos mais próximos que 60 ms: um por vez.
                    // "Tocar em seguida" entra de trás para a frente para a ordem da lista se manter na frente da fila.
                    const ordered = position === 'next' ? [...urls].reverse() : urls;
                    ordered.forEach((url, index) => {
                      startQueueTimers.current.push(window.setTimeout(() => actions.addQueueUrl(url, position), index * 150));
                    });
                    setQueueBrowseOpen(false);
                    setView({ name: 'session' });
                  }}
                  onOpenSettings={onOpenSettings}
                  onOpenItem={(plugin, item) => {
                    setResumeCatalog(true);
                    setView({ name: 'detail', plugin, item });
                  }}
                  error={snapshot.queueError}
                />
                )}
                detail={view.name === 'detail' ? (
                <PartyMovieDetail
                  embeddedInRoom={embeddedInRoom}
                  key={`${view.plugin.id}:${view.item.id}`}
                  plugin={view.plugin}
                  item={view.item}
                  queueMode
                  onBack={() => setView({ name: 'new' })}
                  onWatch={() => undefined}
                  onQueue={(source, title, position, { art, catalog: queuedCatalog }) => {
                    if (party) rememberQueuedCatalog(party.partyId, source, queuedCatalog);
                    actions.addPlaybackToQueue(source, title, position, art);
                    setQueueBrowseOpen(false);
                    setView({ name: 'session' });
                  }}
                />
                ) : null}
              />
            </m.div>
          </m.div>
        )}
        </AnimatePresence>
      </div>
      </PartySessionUiContext.Provider>
    );
  }

  if (media.status === 'preparing') {
    return present(
      <Panel>
        <Card>
          <p className="text-body font-semibold text-on-surface">Preparando o arquivo…</p>
          <p className="mt-1 text-label text-on-surface-variant">Conferindo o vídeo para repartir com a sala ({media.progress}%).</p>
          <ProgressBar value={media.progress} />
        </Card>
      </Panel>
    );
  }

  if (view.name === 'detail' || view.name === 'new') {
    const showingDetail = view.name === 'detail';
    return present(
      <div className="relative h-full w-full">
        <DetailPush
          open={showingDetail}
          direction={detailDirection}
          list={(
          <PartyNewSession
            embeddedInRoom={embeddedInRoom}
            key={browseEpoch}
            onClose={isTauriDesktop() || Boolean(onCloseFlow) ? closeFlow : undefined}
            suspended={showingDetail}
            initialScreen={resumeCatalog ? 'catalog' : 'home'}
            onBack={() => {
              setResumeCatalog(false);
              setCreateWatch(null);
              actions.dismissError();
              setView({ name: 'list' });
            }}
            onPickUrl={(url) => startSession({
              title: decodeURIComponent(url.split(/[?#]/)[0]?.split('/').pop() || url),
              kind: 'link',
              start: (options) => actions.startUrl(url, options),
            })}
            onPickUrls={(urls) => {
              const [first, ...rest] = urls;
              if (!first) return;
              const name = decodeURIComponent(first.split(/[?#]/)[0]?.split('/').pop() || first);
              startSession({
                title: name,
                ...(rest.length ? { note: `+ ${rest.length} ${rest.length === 1 ? 'link entra' : 'links entram'} na fila da sala, nesta ordem` } : {}),
                kind: 'link',
                start: (options) => {
                  startQueueRef.current = rest;
                  actions.startUrl(first, options);
                },
              });
            }}
            onOpenSettings={onOpenSettings}
            onOpenItem={(plugin, item) => {
              setResumeCatalog(true);
              setView({ name: 'detail', plugin, item });
            }}
            error={media.status === 'error' ? media.error : null}
          />
          )}
          detail={view.name === 'detail' ? (
          <PartyMovieDetail
            embeddedInRoom={embeddedInRoom}
            key={`${view.plugin.id}:${view.item.id}`}
            plugin={view.plugin}
            item={view.item}
            onClose={isTauriDesktop() || Boolean(onCloseFlow) ? closeFlow : undefined}
            onBack={() => setView({ name: 'new' })}
            onWatch={(source, title, art) => {
              if (view.name !== 'detail') return;
              const { plugin, item } = view;
              const poster = art?.poster || item.poster || '';
              const background = art?.background || item.background || '';
              const logo = art?.logo || item.logo || '';
              const overview = art?.overview || item.description || '';
              startSession({
                title,
                kind: 'catalog',
                art: background || poster,
                start: (options) => {
                  rememberContinueWatching(plugin, item, title);
                  actions.startPlayback(source, title, {
                    ...(poster ? { poster } : {}),
                    ...(background ? { background } : {}),
                    ...(logo ? { logo } : {}),
                    ...(overview ? { overview } : {}),
                    ...options,
                    ...(options.poster ? {} : poster ? { poster } : {}),
                  });
                },
              });
            }}
          />
          ) : null}
        />
        {createWatch && (
          <p role="status" className="pointer-events-none absolute inset-x-0 bottom-6 z-40 text-center">
            <span className="rounded-full bg-surface px-4 py-2 text-label text-on-surface shadow-modal">Criando a sessão…</span>
          </p>
        )}
      </div>
    );
  }

  if (view.name === 'session' && !joined) {
    return present(
      <Panel>
        <Card>
          <p className="text-body font-semibold text-on-surface">Entrando na sessão…</p>
          <div className="mt-4 flex justify-center">
            <Button variant="ghost" onClick={leaveSession}>Cancelar</Button>
          </div>
        </Card>
      </Panel>,
      true,
    );
  }

  return present(
    <PartySessions
      embeddedInRoom={embeddedInRoom}
      parties={parties}
      onBack={onBack}
      myPeerId={myPeerId}
      canEnd={canEnd}
      onEnd={actions.end}
      onCreate={() => {
        setResumeCatalog(false);
        setView({ name: 'new' });
      }}
      onJoin={(partyId) => {
        actions.join(partyId);
        setView({ name: 'session' });
      }}
    />
  );
}
