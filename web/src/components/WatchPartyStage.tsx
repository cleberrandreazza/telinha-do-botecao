import { canSteerParty } from '../lib/party/partySteer';
import { useEffect, useRef, useState } from 'react';
import { rememberContinueWatching } from '../lib/party/continueWatching';
import { bindPartyCatalog, episodeItem, partyCatalog } from '../lib/party/partyCatalog';
import { loadPlaybackSources } from '../lib/party/playbackSourceCache';
import { discoverPlaybackSources } from '../lib/party/sourceDiscovery';
import type { PartySnapshot, PartyStartOptions } from '../lib/party/partyTypes';
import { partyEventTitle } from '../lib/party/partyPoster';
import { PARTY_PLUGINS_CHANGED_EVENT, type PartyPlugin, type PluginItem, type PluginSource } from '../lib/party/plugins';
import { episodeHeading, nextEpisode, nextEpisodeByTitle } from '../lib/party/titleShape';
import Button from './ui/Button';
import PartyMovieDetail from './PartyMovieDetail';
import PartyNewSession from './PartyNewSession';
import PartyPlaybackSheets from './PartyPlaybackSheets';
import PartyPlayer from './PartyPlayer';
import PartyYouTubePlayer from './PartyYouTubePlayer';
import PartyQueuePanel from './PartyQueuePanel';
import PartySessions from './PartySessions';
import PartySessionSetup, { type PendingSessionStart } from './PartySessionSetup';
import { formatWarning } from '../lib/party/partyFormats';
import { inviteResultLabel } from '../lib/party/partyInvite';
import type { PeerInfo, VoiceChannelInfo } from '../lib/types';
import PartyInviteDialog from './PartyInviteDialog';
import Icon from './ui/Icon';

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
  dismissInvite: () => void;
  dismissError: () => void;
  serverNow: () => number;
}

interface WatchPartyStageProps {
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
}

type View = { name: 'list' } | { name: 'new' } | { name: 'detail'; plugin: PartyPlugin; item: PluginItem };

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
export default function WatchPartyStage({ snapshot, actions, myPeerId, forceMuted = false, onBack, onOpenSettings, roomPeers = [], voiceChannels = [] }: WatchPartyStageProps) {
  const { party, joined, media, parties } = snapshot;
  // Convite manual: a janela fica fora do player (o canto do player some com os controles parados).
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteSentAt, setInviteSentAt] = useState(0);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const inviteResult = snapshot.inviteResult;
  useEffect(() => {
    if (!inviteResult || inviteResult.at < inviteSentAt) return undefined;
    setInviteNotice(inviteResultLabel(inviteResult));
    const timer = window.setTimeout(() => setInviteNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [inviteResult, inviteSentAt]);
  useEffect(() => {
    if (!joined) setInviteOpen(false);
  }, [joined]);
  const [view, setView] = useState<View>({ name: 'list' });
  // Tela anterior, para a lista de sessões entrar pelo lado certo quando se volta da nova sessão.
  const previousView = useRef(view.name);
  const enteredFrom = previousView.current;
  useEffect(() => {
    previousView.current = view.name;
  });
  // Último passo de todos os fluxos: confirmar nome, capa e canal antes de abrir a sessão.
  const [pendingStart, setPendingStart] = useState<PendingSessionStart | null>(null);
  // Links extras da nova sessão: entram na fila da sala assim que a sessão abre.
  const startQueueRef = useRef<string[]>([]);
  const startQueueTimers = useRef<number[]>([]);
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
  const [resumeCatalog, setResumeCatalog] = useState(false);
  const [librarySheet, setLibrarySheet] = useState<'episodes' | 'sources' | null>(null);
  const queuedNextRef = useRef(new Map<string, 'pending' | 'done' | number>());
  const leaveSession = () => {
    actions.leave();
    onBack();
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
    const manageable = party.createdById === myPeerId || party.hostId === myPeerId;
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

  // Dentro de uma sessão: baixar, assistir ou ver o erro.
  if (joined && party) {
    if (media.status === 'error') {
      return (
        <Panel>
          <Card>
            <p role="alert" className="text-body text-red-200">{media.error ?? 'Não consegui carregar o vídeo.'}</p>
            <div className="mt-4 flex justify-center">
              <Button variant="secondary" onClick={leaveSession}>Sair da sessão</Button>
            </div>
          </Card>
        </Panel>
      );
    }
    const streamVisual = party.source.kind === 'stream';
    if (!streamVisual && (media.status !== 'ready' || (party.source.kind !== 'youtube' && !media.src))) {
      const searching = media.links === 0 && media.progress === 0;
      return (
        <Panel>
          <Card>
            <p className="break-words text-body font-semibold text-on-surface">{partyEventTitle(party)}</p>
            <p className="mt-1 text-label text-on-surface-variant">
              {party.source.kind === 'youtube' || party.source.kind === 'url'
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
        </Panel>
      );
    }
    const catalog = partyCatalog(party.partyId);
    const canManage = party.createdById === myPeerId || party.hostId === myPeerId;
    const inviteButton = (
      <Button
        variant="secondary"
        size="sm"
        icon="group"
        onClick={() => setInviteOpen(true)}
        className="!border-white/25 !bg-black/50 !text-white backdrop-blur-md hover:!bg-black/70"
      >
        Convidar
      </Button>
    );
    const hasEpisodes = catalog?.shape?.kind === 'series' && catalog.shape.episodes.length > 0;
    return (
      // Sem fade no YouTube: o iframe mede a própria visibilidade e, com opacidade animada por cima,
      // pode se achar coberto e mostrar a interface dele (título, "Mais vídeos").
      <div className={`relative h-full w-full ${party.source.kind === 'youtube' ? '' : 'animate-fade-in'}`}>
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
                canEnd={(party.createdById ?? party.hostId) === myPeerId}
                canSteer={canSteerParty(party, myPeerId)}
                topActions={inviteButton}
              />
            ) : (
              <PartyPlayer
                party={party}
                src={media.src ?? ''}
                media={media}
                myPeerId={myPeerId}
                serverNow={actions.serverNow}
                forceMuted={forceMuted}
                onControl={actions.control}
                onQueueEnded={actions.queueEnded}
                onLeave={leaveSession}
                onEnd={actions.end}
                canEnd={(party.createdById ?? party.hostId) === myPeerId}
                canSteer={canSteerParty(party, myPeerId)}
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
            {inviteOpen && (
              <PartyInviteDialog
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
            {inviteNotice && (
              <div role="status" className="pointer-events-none absolute left-1/2 top-4 z-50 flex max-w-[90%] -translate-x-1/2 animate-fade-in items-center gap-2 rounded-xl border border-primary/30 bg-surface/95 px-3 py-2 shadow-modal backdrop-blur-xl">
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
        {queueBrowseOpen && (
          <div
            className="absolute inset-0 z-40 flex animate-fade-in items-stretch justify-center bg-black/70 p-4 md:p-8"
            onClick={() => {
              setResumeCatalog(false);
              setQueueBrowseOpen(false);
              setView({ name: 'list' });
            }}
          >
            <div role="dialog" aria-modal="true" aria-label="Selecionar conteúdo para a fila" onClick={(event) => event.stopPropagation()} className="relative h-full w-full max-w-6xl animate-pop-in overflow-hidden rounded-3xl border border-line bg-background shadow-modal">
              <div className={view.name === 'detail' ? 'pointer-events-none invisible absolute inset-0 overflow-hidden' : 'h-full'} aria-hidden={view.name === 'detail'}>
                <PartyNewSession
                  key={browseEpoch}
                  queueMode
                  suspended={view.name === 'detail'}
                  initialScreen={resumeCatalog ? 'catalog' : 'home'}
                  onBack={() => {
                    setResumeCatalog(false);
                    setQueueBrowseOpen(false);
                    setView({ name: 'list' });
                  }}
                  onPickFile={() => undefined}
                  onPickUrl={(url) => {
                    actions.addQueueUrl(url, 'end');
                    setQueueBrowseOpen(false);
                    setView({ name: 'list' });
                  }}
                  onPickUrls={(urls, position = 'end') => {
                    // O servidor ignora comandos mais próximos que 60 ms: um por vez.
                    // "Tocar em seguida" entra de trás para a frente para a ordem da lista se manter na frente da fila.
                    const ordered = position === 'next' ? [...urls].reverse() : urls;
                    ordered.forEach((url, index) => {
                      startQueueTimers.current.push(window.setTimeout(() => actions.addQueueUrl(url, position), index * 150));
                    });
                    setQueueBrowseOpen(false);
                    setView({ name: 'list' });
                  }}
                  onOpenSettings={onOpenSettings}
                  onOpenItem={(plugin, item) => {
                    setResumeCatalog(true);
                    setView({ name: 'detail', plugin, item });
                  }}
                  error={snapshot.queueError}
                />
              </div>
              {view.name === 'detail' && (
                <PartyMovieDetail
                  key={`${view.plugin.id}:${view.item.id}`}
                  plugin={view.plugin}
                  item={view.item}
                  queueMode
                  onBack={() => setView({ name: 'new' })}
                  onWatch={() => undefined}
                  onQueue={(source, title, position) => {
                    actions.addPlaybackToQueue(source, title, position);
                    setQueueBrowseOpen(false);
                    setView({ name: 'list' });
                  }}
                />
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (media.status === 'preparing') {
    return (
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
    return (
      <div className="relative h-full w-full">
        {/* Abrir o detalhe empurra a listagem: ela sai para a esquerda com fade enquanto o detalhe
            entra pela direita. A visibilidade só some no fim da transição (nada de corte seco). */}
        <div
          className={showingDetail
            ? 'pointer-events-none invisible absolute inset-0 -translate-x-10 overflow-hidden opacity-0 transition-[opacity,transform,visibility] duration-300 ease-out motion-reduce:translate-x-0'
            : 'h-full'}
          aria-hidden={showingDetail}
        >
          <PartyNewSession
            key={browseEpoch}
            suspended={showingDetail}
            initialScreen={resumeCatalog ? 'catalog' : 'home'}
            onBack={() => {
              setResumeCatalog(false);
              actions.dismissError();
              setView({ name: 'list' });
            }}
            onPickFile={(file) => setPendingStart({
              title: file.name,
              kind: 'file',
              warning: formatWarning(file.name),
              start: (options) => actions.startFile(file, options),
            })}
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
        </div>
        {view.name === 'detail' && (
          <PartyMovieDetail
            key={`${view.plugin.id}:${view.item.id}`}
            plugin={view.plugin}
            item={view.item}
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
        )}
        {pendingStart && (
          <PartySessionSetup
            pending={pendingStart}
            onCancel={() => setPendingStart(null)}
            onConfirm={(joinNow) => {
              setPendingStart(null);
              // Sem "Iniciar agora": volta para a lista de sessões, onde a nova já aparece.
              if (!joinNow) setView({ name: 'list' });
            }}
          />
        )}
      </div>
    );
  }

  return (
    <PartySessions
      parties={parties}
      enter={enteredFrom === 'list' ? 'forward' : 'back'}
      onBack={onBack}
      onCreate={() => {
        setResumeCatalog(false);
        setView({ name: 'new' });
      }}
      onJoin={actions.join}
    />
  );
}
