import { useEffect, useState } from 'react';
import { rememberContinueWatching } from '../lib/party/continueWatching';
import type { PartySnapshot } from '../lib/party/partyTypes';
import { PARTY_PLUGINS_CHANGED_EVENT, type PartyPlugin, type PluginItem, type PluginSource } from '../lib/party/plugins';
import Button from './ui/Button';
import PartyMovieDetail from './PartyMovieDetail';
import PartyNewSession from './PartyNewSession';
import PartyPlayer from './PartyPlayer';
import PartyYouTubePlayer from './PartyYouTubePlayer';
import PartyQueuePanel from './PartyQueuePanel';
import PartySessions from './PartySessions';

export interface WatchPartyActions {
  startFile: (file: File) => void;
  startUrl: (url: string, title?: string) => void;
  startPlayback: (source: PluginSource, title: string) => void;
  join: (partyId: string) => void;
  leave: () => void;
  end: () => void;
  control: (playing: boolean, position: number, playbackRate?: number) => void;
  addQueueUrl: (url: string, position?: 'next' | 'end') => void;
  addPlaybackToQueue: (source: PluginSource, title: string, position?: 'next' | 'end') => void;
  removeQueueItem: (itemId: string) => void;
  moveQueueItem: (itemId: string, toIndex: number) => void;
  clearQueue: () => void;
  nextQueue: () => void;
  playQueueItem: (itemId: string) => void;
  queueEnded: (expectedSeq: number, position: number) => void;
  clearQueueError: () => void;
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
}

type View = { name: 'list' } | { name: 'new' } | { name: 'detail'; plugin: PartyPlugin; item: PluginItem };

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full w-full items-center justify-center overflow-auto bg-background p-4">{children}</div>;
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 text-center shadow-modal">{children}</div>;
}

function ProgressBar({ value }: { value: number }) {
  return (
    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
      <div className="h-full bg-primary-container transition-[width] duration-quick" style={{ width: `${value}%` }} />
    </div>
  );
}

/** O palco do modo Watch party: sessões, nova sessão, detalhe, download e player. */
export default function WatchPartyStage({ snapshot, actions, myPeerId, forceMuted = false, onBack, onOpenSettings }: WatchPartyStageProps) {
  const { party, joined, media, parties } = snapshot;
  const [view, setView] = useState<View>({ name: 'list' });
  const [browseEpoch, setBrowseEpoch] = useState(0);
  const [queueBrowseOpen, setQueueBrowseOpen] = useState(false);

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

  // Dentro de uma sessão: baixar, assistir ou ver o erro.
  if (joined && party) {
    if (media.status === 'error') {
      return (
        <Panel>
          <Card>
            <p role="alert" className="text-body text-red-200">{media.error ?? 'Não consegui carregar o vídeo.'}</p>
            <div className="mt-4 flex justify-center">
              <Button variant="secondary" onClick={actions.leave}>Sair da sessão</Button>
            </div>
          </Card>
        </Panel>
      );
    }
    if (media.status !== 'ready' || (party.source.kind !== 'youtube' && !media.src)) {
      const searching = media.links === 0 && media.progress === 0;
      return (
        <Panel>
          <Card>
            <p className="break-words text-body font-semibold text-on-surface">{party.source.title}</p>
            <p className="mt-1 text-label text-on-surface-variant">
              {party.source.kind === 'stream'
                ? 'Abrindo o vídeo neste computador…'
                : searching
                  ? 'Procurando quem tem o arquivo…'
                  : `Baixando da sala (${media.progress}%) de ${media.links} ${media.links === 1 ? 'par' : 'pares'}. Quando terminar, o filme começa no ponto em que todo mundo está.`}
            </p>
            <ProgressBar value={media.progress} />
            <div className="mt-4 flex justify-center">
              <Button variant="ghost" onClick={actions.leave}>Sair</Button>
            </div>
          </Card>
        </Panel>
      );
    }
    return (
      <div className="relative h-full w-full">
        <div className="flex h-full w-full flex-col bg-background">
          <div className="min-h-0 flex-1">
            {party.source.kind === 'youtube' ? (
              <PartyYouTubePlayer
                key={party.source.videoId}
                party={party}
                serverNow={actions.serverNow}
                forceMuted={forceMuted}
                onControl={actions.control}
                onQueueEnded={actions.queueEnded}
                onLeave={actions.leave}
                onEnd={actions.end}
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
                onLeave={actions.leave}
                onEnd={actions.end}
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
              setView({ name: 'new' });
              setQueueBrowseOpen(true);
            }}
          />
        </div>
        {queueBrowseOpen && (
          <div className="absolute inset-3 z-40 overflow-hidden rounded-2xl border border-line bg-background shadow-modal">
            {view.name === 'detail' ? (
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
            ) : (
              <PartyNewSession
                key={browseEpoch}
                queueMode
                onBack={() => {
                  setQueueBrowseOpen(false);
                  setView({ name: 'list' });
                }}
                onPickFile={() => undefined}
                onPickUrl={(url) => {
                  actions.addQueueUrl(url, 'end');
                  setQueueBrowseOpen(false);
                  setView({ name: 'list' });
                }}
                onOpenSettings={onOpenSettings}
                onOpenItem={(plugin, item) => setView({ name: 'detail', plugin, item })}
                error={snapshot.queueError}
              />
            )}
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

  if (view.name === 'detail') {
    return (
      <PartyMovieDetail
        key={`${view.plugin.id}:${view.item.id}`}
        plugin={view.plugin}
        item={view.item}
        onBack={() => setView({ name: 'new' })}
        onWatch={(source, title) => {
          if (view.name === 'detail') rememberContinueWatching(view.plugin, view.item, title);
          actions.startPlayback(source, title);
        }}
      />
    );
  }

  if (view.name === 'new') {
    return (
      <PartyNewSession
        key={browseEpoch}
        onBack={() => {
          actions.dismissError();
          setView({ name: 'list' });
        }}
        onPickFile={actions.startFile}
        onPickUrl={actions.startUrl}
        onOpenSettings={onOpenSettings}
        onOpenItem={(plugin, item) => setView({ name: 'detail', plugin, item })}
        error={media.status === 'error' ? media.error : null}
      />
    );
  }

  return (
    <PartySessions
      parties={parties}
      serverNow={actions.serverNow}
      onBack={onBack}
      onCreate={() => setView({ name: 'new' })}
      onJoin={actions.join}
    />
  );
}
