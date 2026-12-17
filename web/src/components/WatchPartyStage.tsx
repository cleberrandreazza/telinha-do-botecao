import { canStartPartyPlayback } from '../lib/party/partyStart';
import { canEndParty, canManagePartyQueue, canSteerParty, isPartyStaff } from '../lib/party/partySteer';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { MODAL_TRANSITION, modalBackdrop, modalPanel } from './motionSurfaces';
import { rememberContinueWatching } from '../lib/party/continueWatching';
import { bindPartyCatalog, episodeItem, partyCatalog } from '../lib/party/partyCatalog';
import { loadPlaybackSources } from '../lib/party/playbackSourceCache';
import { discoverPlaybackSources } from '../lib/party/sourceDiscovery';
import type { PartyAdmin, PartySnapshot, PartyStartOptions } from '../lib/party/partyTypes';
import { partyEventTitle } from '../lib/party/partyPoster';
import { PARTY_PLUGINS_CHANGED_EVENT, type PartyPlugin, type PluginItem, type PluginSource } from '../lib/party/plugins';
import { episodeHeading, nextEpisode, nextEpisodeByTitle } from '../lib/party/titleShape';
import Button from './ui/Button';
import { PlayerErrorState } from './ui/PlayerErrorState';
import PartyMovieDetail from './PartyMovieDetail';
import PartyNewSession from './PartyNewSession';
import PartyPlaybackSheets from './PartyPlaybackSheets';
import PartyPlayer from './PartyPlayer';
import PartyVimeoPlayer from './PartyVimeoPlayer';
import PartyYouTubePlayer from './PartyYouTubePlayer';
import PartyQueuePanel from './PartyQueuePanel';
import PartySessions from './PartySessions';
import PartySessionSetup, { type PendingSessionStart } from './PartySessionSetup';
import { isTauriDesktop } from '../lib/utils';
import { invoke } from '@tauri-apps/api/core';
import { inviteResultLabel } from '../lib/party/partyInvite';
import type { PeerInfo, VoiceChannelInfo } from '../lib/types';
import PartyAdminsDialog from './PartyAdminsDialog';
import PartyInviteDialog from './PartyInviteDialog';
import Icon from './ui/Icon';
import ScreenTransition, { DetailPush, useScreenDirection } from './ScreenTransition';
import { AppTitlebar, AppWindowControls } from './ui/AppWindowControls';

export interface WatchPartyActions {
  startFile: (file: File, options?: PartyStartOptions) => void;
  startUrl: (url: string, options?: PartyStartOptions) => void;
  startPlayback: (source: PluginSource, title: string, options?: PartyStartOptions) => void;
  join: (partyId: string) => void;
  leave: () => void;
  end: () => void;
  control: (playing: boolean, position: number, playbackRate?: number) => void;
  addQueueUrl: (url: string, position?: 'next' | 'end') => void;
  addPlaybackToQueue: (source: PluginSource, title: string, position?: 'next' | 'end') => void;
  replacePlayback: (source: PluginSource, title: string, overview?: string) => void;
  removeQueueItem: (itemId: string) => void;
  moveQueueItem: (itemId: string, toIndex: number) => void;
  clearQueue: () => void;
  nextQueue: () => void;
  playQueueItem: (itemId: string) => void;
  queueEnded: (expectedSeq: number, position: number) => void;
  clearQueueError: () => void;
  /** Convida um canal de voz inteiro ou pessoas escolhidas para a sessão em que estou. */
  invite: (target: { channelId: string } | { peerIds: string[] }) => void;
  /** O anfitrião escolhe os administradores. */
  setAdmins: (admins: PartyAdmin[]) => void;
  /** Anfitrião e administradores mudam o que os viewers podem fazer. */
  setAccess: (patch: { viewersCanPlay?: boolean; viewersCanQueue?: boolean }) => void;
  dismissInvite: () => void;
  dismissError: () => void;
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
  /** Gente e canais de voz da sala, para o Convidar. */
  roomPeers?: readonly PeerInfo[];
  voiceChannels?: readonly VoiceChannelInfo[];
  /**
   * Para onde esta abertura do palco vai.
   * `list` é a listagem de sessões, `new` é criar, `session` é o player.
   * `seq` sobe a cada pedido para a mesma tela poder ser pedida de novo.
   */
  entry?: PartyStageEntry;
  /** O player da sessão está na tela. Lista, Nova sessão e o PiP não contam. */
  onPlayerOpenChange?: (open: boolean) => void;
  /** Fecha o fluxo Pet/Desktop e oculta a janela principal. */
  onCloseFlow?: () => void;
  /** Room escondida pelo PET: sem atalhos de teclado próprios. */
  hidden?: boolean;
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
export default function WatchPartyStage({ embeddedInRoom = false, snapshot, actions, myPeerId, forceMuted = false, onBack, onOpenSettings, roomPeers = [], voiceChannels = [], entry = DEFAULT_ENTRY, onPlayerOpenChange, onCloseFlow, hidden = false }: WatchPartyStageProps) {
  const myVoiceChannelId = roomPeers.find((peer) => peer.id === myPeerId)?.voiceChannelId ?? null;
  const myVoiceChannel = voiceChannels.find((channel) => channel.id === myVoiceChannelId) ?? null;
  const inVoiceChannel = Boolean(myVoiceChannel && myVoiceChannel.kind !== 'away');
  const { party, joined, media, parties } = snapshot;
  // Convite manual: a janela fica fora do player (o canto do player some com os controles parados).
  const [inviteOpen, setInviteOpen] = useState(false);
  const [adminsOpen, setAdminsOpen] = useState(false);
  const [inviteSentAt, setInviteSentAt] = useState(0);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const inviteResult = snapshot.inviteResult;
  useEffect(() => {
    if (!inviteResult || inviteResult.at < inviteSentAt) return undefined;
    setInviteNotice(inviteResultLabel(inviteResult));
    const timer = window.setTimeout(() => setInviteNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [inviteResult, inviteSentAt]);
  const canInvite = Boolean(party && isPartyStaff(party, myPeerId));
  useEffect(() => {
    if (!joined) {
      setInviteOpen(false);
      setAdminsOpen(false);
    }
  }, [joined]);
  useEffect(() => {
    if (!canInvite) setInviteOpen(false);
  }, [canInvite]);
  const [view, setView] = useState<View>(() => viewForEntry(entry.mode));
  const seenEntry = useRef(entry.seq);
  useEffect(() => {
    if (joined && party && entry.mode === 'session' && view.name !== 'session') {
      setView({ name: 'session' });
    }
  }, [joined, party, entry.mode, view.name]);
  // Último passo de todos os fluxos: confirmar nome, capa e canal antes de abrir a sessão.
  const [pendingStart, setPendingStart] = useState<PendingSessionStart | null>(null);
  /** Sessões que já existiam ao confirmar. A lista só abre quando a nova entra de fato. */
  const [createWatch, setCreateWatch] = useState<{ joinNow: boolean; ids: ReadonlySet<string> } | null>(null);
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
  const [resumeCatalog, setResumeCatalog] = useState(false);
  const [librarySheet, setLibrarySheet] = useState<'episodes' | 'sources' | null>(null);
  // O pedido vem de fora (cartão, + da barra, convite). Um token antigo não pode
  // reabrir "Nova sessão" quando a pessoa volta para a listagem.
  useLayoutEffect(() => {
    if (seenEntry.current === entry.seq) return;
    seenEntry.current = entry.seq;
    setResumeCatalog(false);
    setPendingStart(null);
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
      if (canEndParty(party, myPeerId)) actions.end();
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
      actions.addPlaybackToQueue(source, title, 'end');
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
    if (media.status === 'error') {
      return present(
        <Panel>
          <Card>
            <PlayerErrorState
              placement="inline"
              message={media.error ?? 'Não consegui carregar o vídeo.'}
              actionLabel="Sair da sessão"
              onAction={leaveSession}
            />
          </Card>
        </Panel>,
        true,
      );
    }
    const streamVisual = party.source.kind === 'stream';
    const embedVisual = party.source.kind === 'youtube' || party.source.kind === 'vimeo';
    if (!streamVisual && (media.status !== 'ready' || (!embedVisual && !media.src))) {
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
            <div className="mt-4 flex justify-center">
              <Button variant="ghost" onClick={leaveSession}>Sair</Button>
            </div>
          </Card>
        </Panel>,
        true,
      );
    }
    const catalog = partyCatalog(party.partyId);
    const canManage = canManagePartyQueue(party, myPeerId);
    const host = canEndParty(party, myPeerId);
    const staff = isPartyStaff(party, myPeerId);
    const adminPeers = roomPeers
      .filter((peer) => peer.id !== myPeerId)
      .map((peer) => ({ id: peer.id, nickname: peer.nickname }));
    for (const admin of party.admins ?? []) {
      if (admin.peerId !== myPeerId && !adminPeers.some((peer) => peer.id === admin.peerId)) {
        adminPeers.push({ id: admin.peerId, nickname: 'Fora da sala' });
      }
    }
    const inviteButton = isTauriDesktop() && !embeddedInRoom ? (
      <AppWindowControls tone="overlay" onClose={closeFlow} />
    ) : (
      <>
        {staff && (
          <Button variant="secondary" size="sm" icon="security" onClick={() => setAdminsOpen(true)}>
            Permissões
          </Button>
        )}
        {staff && (
          <Button
            variant="secondary"
            size="sm"
            icon="group"
            onClick={() => setInviteOpen(true)}
          >
            Convidar
          </Button>
        )}
        {Boolean(onCloseFlow) && !embeddedInRoom && (
          <AppWindowControls tone="overlay" onClose={closeFlow} />
        )}
      </>
    );
    const hasEpisodes = catalog?.shape?.kind === 'series' && catalog.shape.episodes.length > 0;
    // O iframe do YouTube/Vimeo entra parado: opacidade animada por cima faz ele achar que está coberto.
    return present(
      <div className="relative h-full w-full">
        {/* Sem contêiner com rolagem em volta do player: no WebView2 o vídeo dentro de área rolável
            era pintado pela metade (faixas pretas cortando a cena). */}
        <div className="flex h-full w-full flex-col bg-background">
          <div className="relative min-h-0 flex-1">
            {party.source.kind === 'youtube' ? (
              <PartyYouTubePlayer
                key={party.source.videoId}
                party={party}
                serverNow={actions.serverNow}
                forceMuted={forceMuted}
                onControl={actions.control}
                onQueueEnded={actions.queueEnded}
                onLeave={leaveSession}
                onEnd={actions.end}
                canEnd={canEndParty(party, myPeerId)}
                canSteer={canSteerParty(party, myPeerId)}
                canStart={canStartPartyPlayback(party, myPeerId)}
                topActions={inviteButton}
                onNext={canManage && (party.queue?.length ?? 0) > 0 ? actions.nextQueue : undefined}
              />
            ) : party.source.kind === 'vimeo' ? (
              <PartyVimeoPlayer
                key={`${party.source.videoId}:${party.source.hash ?? ''}`}
                party={party}
                serverNow={actions.serverNow}
                forceMuted={forceMuted}
                onControl={actions.control}
                onQueueEnded={actions.queueEnded}
                onLeave={leaveSession}
                onEnd={actions.end}
                canEnd={canEndParty(party, myPeerId)}
                canSteer={canSteerParty(party, myPeerId)}
                canStart={canStartPartyPlayback(party, myPeerId)}
                topActions={inviteButton}
                onNext={canManage && (party.queue?.length ?? 0) > 0 ? actions.nextQueue : undefined}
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
                onQueueEnded={actions.queueEnded}
                onLeave={leaveSession}
                onEnd={actions.end}
                canEnd={canEndParty(party, myPeerId)}
                canSteer={canSteerParty(party, myPeerId)}
                canStart={canStartPartyPlayback(party, myPeerId)}
                topActions={inviteButton}
                cinema={{
                  background: party.background || catalog?.shape?.background || catalog?.item.background,
                  logo: party.logo || catalog?.shape?.logo || catalog?.item.logo,
                  description: party.overview || catalog?.item.description,
                }}
                openingLabel={streamVisual && !media.src ? 'Buscando os dados do vídeo…' : null}
                onOpenEpisodes={hasEpisodes && canManage ? () => setLibrarySheet('episodes') : undefined}
                onOpenSources={catalog && canManage ? () => setLibrarySheet('sources') : undefined}
                onNext={canManage && (party.queue?.length ?? 0) > 0 ? actions.nextQueue : undefined}
              />
            )}
            <AnimatePresence>
            {adminsOpen && staff && (
              <PartyAdminsDialog
                key="admins"
                peers={adminPeers}
                admins={party.admins ?? []}
                viewersCanPlay={party.viewersCanPlay === true}
                viewersCanQueue={party.viewersCanQueue === true}
                canEditAdmins={host}
                onAdmins={actions.setAdmins}
                onAccess={actions.setAccess}
                onClose={() => setAdminsOpen(false)}
              />
            )}
            </AnimatePresence>
            <AnimatePresence>
            {inviteOpen && staff && (
              <PartyInviteDialog
                key="invite"
                party={party}
                myPeerId={myPeerId}
                peers={roomPeers}
                channels={voiceChannels}
                onSend={(target) => {
                  setInviteSentAt(Date.now());
                  actions.invite(target);
                }}
                onClose={() => setInviteOpen(false)}
              />
            )}
            </AnimatePresence>
            {inviteNotice && (
              <div role="status" className="pointer-events-none absolute left-1/2 top-28 z-50 flex max-w-[90%] -translate-x-1/2 animate-fade-in items-center gap-2 rounded-xl border border-primary/30 bg-surface/95 px-3 py-2 shadow-modal backdrop-blur-xl">
                <Icon name="check_circle" size={16} className="shrink-0 text-primary" />
                <span className="text-label leading-snug text-on-surface">{inviteNotice}</span>
              </div>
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
          <PartyQueuePanel
            party={party}
            myPeerId={myPeerId}
            error={snapshot.queueError}
            onAddUrl={actions.addQueueUrl}
            onRemove={actions.removeQueueItem}
            onMove={actions.moveQueueItem}
            onClear={actions.clearQueue}
            onNext={actions.nextQueue}
            onPlayNow={actions.playQueueItem}
            onClearError={actions.clearQueueError}
            onBrowseAddons={() => {
              setResumeCatalog(false);
              setView({ name: 'new' });
              setQueueBrowseOpen(true);
            }}
          />
        </div>
        <AnimatePresence>
        {queueBrowseOpen && (
          <m.div
            key="queue-browse"
            className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 p-4 md:p-8"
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
                  onQueue={(source, title, position) => {
                    actions.addPlaybackToQueue(source, title, position);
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
            onPickUrl={(url) => setPendingStart({
              title: decodeURIComponent(url.split(/[?#]/)[0]?.split('/').pop() || url),
              kind: 'link',
              start: (options) => actions.startUrl(url, options),
            })}
            onPickUrls={(urls) => {
              const [first, ...rest] = urls;
              if (!first) return;
              const name = decodeURIComponent(first.split(/[?#]/)[0]?.split('/').pop() || first);
              setPendingStart({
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
              setPendingStart({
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
        <AnimatePresence>
        {pendingStart && (
          <PartySessionSetup
            key="session-setup"
            pending={pendingStart}
            inVoiceChannel={inVoiceChannel}
            peers={roomPeers.filter((peer) => peer.id !== myPeerId).map((peer) => ({ id: peer.id, nickname: peer.nickname }))}
            onCancel={() => setPendingStart(null)}
            onConfirm={(joinNow) => {
              setCreateWatch({ joinNow, ids: new Set(parties.map((item) => item.partyId)) });
              setPendingStart(null);
            }}
          />
        )}
        </AnimatePresence>
      </div>
    );
  }

  if (view.name === 'session' && !joined) {
    return present(
      <Panel>
        <Card>
          <p className="text-body font-semibold text-on-surface">Entrando na sessão…</p>
          <div className="mt-4 flex justify-center">
            <Button variant="ghost" onClick={closeFlow}>Cancelar</Button>
          </div>
        </Card>
      </Panel>,
      true,
    );
  }

  return present(
    <PartySessions
      parties={parties}
      onBack={onBack}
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
