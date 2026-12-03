import type { PartySnapshot } from '../lib/party/partyTypes';
import Button from './ui/Button';
import PartyPlayer from './PartyPlayer';
import PartySourcePicker from './PartySourcePicker';

export interface WatchPartyActions {
  startFile: (file: File) => void;
  startUrl: (url: string, title?: string) => void;
  join: () => void;
  leave: () => void;
  end: () => void;
  control: (playing: boolean, position: number) => void;
  dismissError: () => void;
  sharePlugin: (pluginId: string) => void;
  serverNow: () => number;
}

interface WatchPartyStageProps {
  snapshot: PartySnapshot;
  actions: WatchPartyActions;
  myPeerId: string;
  forceMuted?: boolean;
}

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full w-full items-center justify-center overflow-auto bg-background p-4 pt-16">
      {children}
    </div>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 text-center shadow-modal">{children}</div>
  );
}

/** O palco do modo Watch party: escolher o vídeo, entrar, baixar e assistir em sincronia. */
export default function WatchPartyStage({ snapshot, actions, myPeerId, forceMuted = false }: WatchPartyStageProps) {
  const { party, joined, media } = snapshot;

  if (!party) {
    if (media.status === 'preparing') {
      return (
        <Panel>
          <Card>
            <p className="text-body font-semibold text-on-surface">Preparando o arquivo…</p>
            <p className="mt-1 text-label text-on-surface-variant">
              Conferindo o vídeo para repartir com a sala ({media.progress}%).
            </p>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
              <div className="h-full bg-primary-container transition-[width] duration-quick" style={{ width: `${media.progress}%` }} />
            </div>
          </Card>
        </Panel>
      );
    }
    return (
      <Panel>
        <PartySourcePicker
          onPickFile={actions.startFile}
          onPickUrl={actions.startUrl}
          error={media.status === 'error' ? media.error : null}
          sharedPlugins={snapshot.sharedPlugins}
          onSharePlugin={actions.sharePlugin}
        />
      </Panel>
    );
  }

  if (!joined) {
    return (
      <Panel>
        <Card>
          <p className="text-caption uppercase tracking-wide text-subtle">Watch party aberta</p>
          <p className="mt-1 break-words text-callout font-semibold text-on-surface">{party.source.title}</p>
          <p className="mt-1 text-label text-on-surface-variant">
            {party.byName} começou. Você entra no ponto em que a sala está agora.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="primary" onClick={actions.join}>Entrar</Button>
            <Button variant="ghost" onClick={actions.end}>Encerrar para todos</Button>
          </div>
        </Card>
      </Panel>
    );
  }

  if (media.status === 'error') {
    return (
      <Panel>
        <Card>
          <p role="alert" className="text-body text-red-200">{media.error ?? 'Não consegui carregar o vídeo.'}</p>
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" onClick={actions.leave}>Sair da watch party</Button>
          </div>
        </Card>
      </Panel>
    );
  }

  if (media.status !== 'ready' || !media.src) {
    const searching = media.links === 0 && media.progress === 0;
    return (
      <Panel>
        <Card>
          <p className="break-words text-body font-semibold text-on-surface">{party.source.title}</p>
          <p className="mt-1 text-label text-on-surface-variant">
            {searching
              ? 'Procurando quem tem o arquivo…'
              : `Baixando da sala (${media.progress}%) de ${media.links} ${media.links === 1 ? 'par' : 'pares'}. Quando terminar, o filme começa no ponto em que todo mundo está.`}
          </p>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
            <div className="h-full bg-primary-container transition-[width] duration-quick" style={{ width: `${media.progress}%` }} />
          </div>
          <div className="mt-4 flex justify-center">
            <Button variant="ghost" onClick={actions.leave}>Sair</Button>
          </div>
        </Card>
      </Panel>
    );
  }

  return (
    <PartyPlayer
      party={party}
      src={media.src}
      media={media}
      myPeerId={myPeerId}
      serverNow={actions.serverNow}
      forceMuted={forceMuted}
      onControl={actions.control}
      onLeave={actions.leave}
      onEnd={actions.end}
    />
  );
}
