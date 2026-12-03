import type { PeerInfo } from '../lib/types';
import type { StreamPreviewSnapshot } from '../lib/types';
import AvatarFace from './AvatarFace';

interface StreamPreviewStageProps {
  peer: PeerInfo;
  preview: StreamPreviewSnapshot | null;
  onWatch: () => void;
}

export default function StreamPreviewStage({ peer, preview, onWatch }: StreamPreviewStageProps) {
  return (
    <div className="relative h-full w-full min-h-0 overflow-hidden bg-background">
      {preview?.dataUrl ? (
        <img
          src={preview.dataUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          draggable={false}
        />
      ) : (
        <div className="absolute inset-0 bg-background" />
      )}
      <div className="absolute inset-0 bg-black/55" aria-hidden />

      <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center z-10">
        <AvatarFace
          nickname={peer.nickname}
          avatarUrl={peer.avatarUrl}
          className="w-16 h-16 rounded-full ring-2 ring-white/20 shadow-modal"
          initialsClassName="text-title font-bold"
        />
        <p className="text-title font-semibold text-on-surface">{peer.nickname}</p>
        <button
          type="button"
          onClick={onWatch}
          className="mt-1 px-5 py-3 rounded-xl bg-primary-container hover:bg-primary-container-hover text-on-primary text-body font-semibold cursor-pointer shadow-float transition-colors"
        >
          Assistir live
        </button>
      </div>
    </div>
  );
}