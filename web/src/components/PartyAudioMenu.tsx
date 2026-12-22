import { audioTrackLines, type FileAudioTrack } from '../lib/party/audioTracks';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';

interface PartyAudioMenuProps {
  tracks: FileAudioTrack[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  onClose: () => void;
  emptyText?: string;
}

export default function PartyAudioMenu({ tracks, selectedIndex, onSelect, onClose, emptyText = 'Este vídeo tem um áudio só.' }: PartyAudioMenuProps) {
  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center justify-between gap-3 pb-3">
        <p className="text-title font-semibold text-on-surface">Áudio</p>
        <IconButton icon="close" label="Fechar áudio" size="sm" onClick={onClose} />
      </div>
      <div className="flex max-h-[min(18rem,60vh)] flex-col gap-2 overflow-y-auto overscroll-contain">
        {tracks.length === 0 && (
          <p className="px-3 py-4 text-label text-on-surface-variant">
            {emptyText}
          </p>
        )}
        {tracks.map((track, index) => {
          const lines = audioTrackLines(track);
          const active = index === selectedIndex;
          return (
            <button
              key={`${track.lang}:${track.codec}:${index}`}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(index)}
              className={`flex items-center justify-between gap-3 rounded-xl px-3 py-3 text-left ${active ? 'bg-inverse-surface text-inverse-on-surface' : 'bg-surface-container text-on-surface hover:bg-surface-container-high'}`}
            >
              <span className="grid min-w-0">
                <span className="truncate text-body font-semibold">{lines.title}</span>
                {lines.detail && (
                  <span className={`truncate text-caption ${active ? 'text-inverse-on-surface/70' : 'text-on-surface-variant'}`}>{lines.detail}</span>
                )}
              </span>
              {active && <Icon name="check" size={16} className={active ? '' : 'text-primary'} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
