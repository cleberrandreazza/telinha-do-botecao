import { useState } from 'react';
import { LIVE_MPV_KEY, liveMpvEnabled } from '../lib/liveMpv';
import { YOUTUBE_MPV_KEY, youtubeMpvEnabled } from '../lib/party/youtubeMpv';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';

/** Grava `on` ou `off`. Sem armazenamento, a troca vale só nesta sessão. */
function saveSwitch(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? 'on' : 'off');
  } catch { /* armazenamento indisponível */ }
}

function MpvSwitch({ title, description, on, onChange }: { title: string; description: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex items-center justify-between rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3">
      <div>
        <p className="font-body-md text-body font-medium">{title}</p>
        <p className="text-caption text-on-surface-variant">{description}</p>
      </div>
      <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className={switchTrackClass(on)}>
        <span className={switchKnobClass(on)} />
      </button>
    </div>
  );
}

/** Interruptores do vídeo no libmpv. Só aparecem no app desktop. */
export default function VideoMpvSettings() {
  const windows = /Windows/i.test(navigator.userAgent);
  const [live, setLive] = useState(() => liveMpvEnabled(true));
  const [youtube, setYoutube] = useState(() => youtubeMpvEnabled(windows));
  return (
    <div data-setting="video-mpv" className="flex flex-col gap-4">
      <h3 className="font-headline-sm text-title-sm font-semibold text-on-surface">Vídeo no mpv</h3>
      <MpvSwitch
        title="Lives no mpv"
        description="Lives de quem transmite tocam no mpv, com mais qualidade e fluidez."
        on={live}
        onChange={(next) => { saveSwitch(LIVE_MPV_KEY, next); setLive(next); }}
      />
      {windows && (
        <MpvSwitch
          title="YouTube no mpv"
          description="Vídeos do YouTube na watch party. Se não der, o player oficial assume sozinho."
          on={youtube}
          onChange={(next) => { saveSwitch(YOUTUBE_MPV_KEY, next); setYoutube(next); }}
        />
      )}
      <span className="font-body-sm text-label text-on-surface-variant">
        A troca vale na próxima vez que o vídeo abrir. Vídeo já aberto continua como está.
      </span>
    </div>
  );
}
