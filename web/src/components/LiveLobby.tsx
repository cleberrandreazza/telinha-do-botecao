import type { PeerInfo, StreamPreviewSnapshot } from '../lib/types';
import StreamPreviewStage from './StreamPreviewStage';
import IconButton from './ui/IconButton';

export interface LobbyLive {
  peer: PeerInfo;
  preview: StreamPreviewSnapshot | null;
  viewerCount: number;
}

interface LiveLobbyProps {
  lives: LobbyLive[];
  onWatch: (peerId: string) => void;
  onBack: () => void;
  /** Lives que já estão no mini player: o cartão volta para elas. */
  watchingIds: readonly string[];
}

/** Escolha de lives quando nenhuma está no palco: uma grade de cartões, sem destaque. */
export default function LiveLobby({ lives, onWatch, onBack, watchingIds }: LiveLobbyProps) {
  return (
    <div className="relative flex h-full w-full flex-col overflow-y-auto overscroll-contain px-4 pb-6 md:px-10">
      <IconButton icon="arrow_back" label="Voltar para a Home" size="md" className="absolute left-3 top-3 z-10" onClick={onBack} />
      <div className="flex min-h-full shrink-0 flex-col justify-center pt-14">
        <h2 className="text-title font-semibold text-on-surface">Ao vivo agora</h2>
        {lives.length === 0 ? (
          <p className="py-12 text-center text-body text-subtle">Nenhuma transmissão aberta</p>
        ) : (
          <ul className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 min-[1600px]:grid-cols-4">
            {lives.map((live) => (
              <li key={live.peer.id}>
                <StreamPreviewStage
                  peer={live.peer}
                  preview={live.preview}
                  viewerCount={live.viewerCount}
                  watching={watchingIds.includes(live.peer.id)}
                  onWatch={() => onWatch(live.peer.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
