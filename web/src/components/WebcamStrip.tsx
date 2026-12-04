import { useMemo, useState } from 'react';
import type { RemoteCommsState } from '../lib/roomComms';
import type { PeerInfo } from '../lib/types';

import Icon from './ui/Icon';
interface WebcamStripProps {
  myPeerId: string;
  peers: PeerInfo[];
  localCamStream: MediaStream | null;
  remoteCamStreams: Record<string, MediaStream>;
  remoteCommsState: Record<string, RemoteCommsState>;
  localSpeaking?: boolean;
  /** Só quem está neste canal aparece. Fora de um canal, a faixa some. */
  voiceChannelId?: string | null;
}

export default function WebcamStrip({
  myPeerId,
  peers,
  localCamStream,
  remoteCamStreams,
  remoteCommsState,
  localSpeaking = false,
  voiceChannelId = null,
}: WebcamStripProps) {
  const [collapsed, setCollapsed] = useState(false);

  const tiles = useMemo(() => {
    const items: { id: string; label: string; stream: MediaStream; mirror: boolean; speaking: boolean }[] = [];
    const self = peers.find((p) => p.id === myPeerId);
    const inChannel = (peer: PeerInfo | undefined) => Boolean(voiceChannelId) && peer?.voiceChannelId === voiceChannelId;
    const selfCamOn = self?.camOn === true && inChannel(self);
    if (localCamStream && selfCamOn && self) {
      items.push({
        id: myPeerId,
        label: self.nickname ? `${self.nickname} (você)` : 'Você',
        stream: localCamStream,
        mirror: true,
        speaking: localSpeaking,
      });
    }
    for (const [peerId, stream] of Object.entries(remoteCamStreams)) {
      const peer = peers.find((p) => p.id === peerId);
      const camOn = remoteCommsState[peerId]?.camOn === true || peer?.camOn === true;
      if (!camOn || !inChannel(peer)) continue;
      items.push({
        id: peerId,
        label: peer?.nickname ?? 'Participante',
        stream,
        mirror: false,
        speaking: remoteCommsState[peerId]?.speaking === true,
      });
    }
    return items;
  }, [localCamStream, remoteCamStreams, peers, myPeerId, remoteCommsState, localSpeaking, voiceChannelId]);

  if (tiles.length === 0) return null;

  return (
    <div className="pointer-events-none absolute top-3 right-3 z-30 flex flex-col items-end gap-1 max-w-[min(92vw,20rem)]">
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="pointer-events-auto flex items-center gap-2 px-3 py-1 rounded-full bg-surface/90 border border-line text-caption text-on-surface cursor-pointer"
      >
        <Icon name="videocam" size={16} />
        Câmeras ({tiles.length})
        <Icon name={collapsed ? 'expand_more' : 'expand_less'} size={16} />
      </button>
      {!collapsed && (
        <div className="pointer-events-auto flex flex-col gap-2 p-2 rounded-xl bg-surface/90 border border-line backdrop-blur-md max-h-[40vh] overflow-y-auto">
          {tiles.map((tile) => (
            <div
              key={tile.id}
              className={`relative rounded-lg overflow-hidden bg-black aspect-video w-44 ring-2 ${
 tile.speaking ? 'ring-primary' : 'ring-transparent'
 }`}
            >
              <video
                autoPlay
                playsInline
                muted
                ref={(node) => {
                  if (!node) return;
                  if (node.srcObject !== tile.stream) {
                    node.srcObject = tile.stream;
                    void node.play().catch(() => undefined);
                  }
                }}
                className={`w-full h-full object-cover ${tile.mirror ? '-scale-x-100' : ''}`}
              />
              <span className="absolute bottom-1 left-1 text-micro px-2 py-0.5 rounded bg-black/70 text-white truncate max-w-[90%]">
                {tile.label}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}