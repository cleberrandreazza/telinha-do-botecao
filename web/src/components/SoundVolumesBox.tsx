import { SOUND_KINDS, SOUND_LABELS, previewSound, type SoundKind, type SoundVolumes } from '../lib/sounds';
import IconButton from './ui/IconButton';
import VolumeSlider from './ui/VolumeSlider';

interface SoundVolumesBoxProps {
  /** Aberto quando "Sons de eventos" está ligado. */
  open: boolean;
  volumes: SoundVolumes;
  onChange: (next: SoundVolumes) => void;
}

/**
 * Volume de cada som de evento, com pré-escuta. Expande e recolhe com animação de altura
 * (grid 0fr → 1fr); recolhido, sai da ordem do Tab.
 */
export default function SoundVolumesBox({ open, volumes, onChange }: SoundVolumesBoxProps) {
  return (
    <div
      aria-hidden={!open}
      className={`grid transition-[grid-template-rows,opacity,visibility] duration-medium ease-out motion-reduce:transition-none ${
        open ? 'grid-rows-[1fr] opacity-100 visible' : 'grid-rows-[0fr] opacity-0 invisible'
      }`}
    >
      <div className="overflow-hidden min-h-0">
        <div className="mt-2 rounded-xl bg-surface-container/60 border border-outline-variant/30 p-3 flex flex-col gap-3">
          <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">
            Volume de cada som
          </span>
          {SOUND_KINDS.map((kind: SoundKind) => {
            const value = volumes[kind];
            return (
              <div key={kind} className="grid grid-cols-[minmax(0,7.5rem)_1fr_1.75rem] items-center gap-3">
                <span className="truncate text-label text-on-surface">{SOUND_LABELS[kind]}</span>
                <VolumeSlider
                  id={`sound-volume-${kind}`}
                  label={SOUND_LABELS[kind]}
                  min={0}
                  max={200}
                  step={5}
                  value={value}
                  disabled={!open}
                  tabIndex={open ? 0 : -1}
                  className="min-w-0 w-full"
                  inputClassName="w-full"
                  onChange={(next) => onChange({ ...volumes, [kind]: next })}
                  onPointerUp={() => previewSound(kind, value)}
                  onKeyUp={(event) => {
                    if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') previewSound(kind, value);
                  }}
                />
                <IconButton
                  icon="play_arrow"
                  label={`Ouvir: ${SOUND_LABELS[kind]}`}
                  size="sm"
                  tabIndex={open ? 0 : -1}
                  onClick={() => previewSound(kind, value)}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
