import { useEffect, useState } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import type { DiagnosticsSnapshot } from '../lib/diagnostics/index';
import type { NativeStreamReport } from '../lib/diagnostics/export';
import BroadcasterSelfPip, { type NativePipFrame } from './BroadcasterSelfPip';
import StatsPanel from './StatsPanel';
import { useNativePreviewStream } from '../hooks/useNativePreviewStream';

export type PetTool = 'preview' | 'diagnostics';
type DiagnosticsWindowData = {
  snapshot: DiagnosticsSnapshot | null;
  nativeStream: NativeStreamReport | null;
  connections: { connectionId: string; label: string }[];
  selectedConnectionId: string | null;
  captureLabel: string | null;
  captureReason: string | null;
};

export default function PetToolWindow({ tool }: { tool: PetTool }) {
  const [frame, setFrame] = useState<NativePipFrame | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsWindowData | null>(null);
  // Fim da transmissão: derruba o vídeo na hora, sem esperar o ICE perceber.
  const [streamEpoch, setStreamEpoch] = useState(0);
  const stream = useNativePreviewStream(tool === 'preview', streamEpoch);
  const live = stream != null;

  useEffect(() => {
    // Com o vídeo real na tela, a `main` para de gerar os JPEGs.
    if (tool === 'preview') void emitTo('main', 'telinha-pet-preview-live', { live }).catch(() => {});
  }, [tool, live]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void getCurrentWebviewWindow().close().catch(() => {});
    };
    window.addEventListener('keydown', closeOnEscape);
    if (tool === 'preview') {
      let cancelled = false;
      let stop: (() => void) | undefined;
      void listen<NativePipFrame | null>('telinha-pet-preview-frame', ({ payload }) => {
        setFrame(payload);
        if (!payload) setStreamEpoch((epoch) => epoch + 1);
      })
        .then((unlisten) => {
          if (cancelled) unlisten();
          else {
            stop = unlisten;
            void emitTo('main', 'telinha-pet-tool-ready', { tool });
          }
        })
        .catch(() => {});
      return () => { cancelled = true; window.removeEventListener('keydown', closeOnEscape); stop?.(); };
    }

    let cancelled = false;
    let stop: (() => void) | undefined;
    void listen<DiagnosticsWindowData>('telinha-pet-diagnostics-data', ({ payload }) => setDiagnostics(payload))
      .then((unlisten) => {
        if (cancelled) unlisten();
        else {
          stop = unlisten;
          void emitTo('main', 'telinha-pet-tool-ready', { tool });
        }
      })
      .catch(() => {});
    return () => { cancelled = true; stop?.(); window.removeEventListener('keydown', closeOnEscape); };
  }, [tool]);

  const close = () => void getCurrentWebviewWindow().close().catch(() => {});

  return (
    <main className="h-screen w-full overflow-hidden bg-background font-body text-on-surface">
      {tool === 'preview' ? (
        <BroadcasterSelfPip
          open
          variant="thumb"
          fillWindow
          onClose={close}
          localStream={stream}
          nativeFrame={frame}
          nativeMode
        />
      ) : (
        <StatsPanel
          standalone
          snapshot={diagnostics?.snapshot ?? null}
          nativeStream={diagnostics?.nativeStream ?? null}
          connections={diagnostics?.connections ?? []}
          selectedConnectionId={diagnostics?.selectedConnectionId}
          onSelectConnection={(connectionId) => void emitTo('main', 'telinha-pet-diagnostics-select', { connectionId })}
          onClose={close}
          onExport={() => void emitTo('main', 'telinha-pet-tool-export', {})}
          canExportWithoutSnapshot
          captureLabel={diagnostics?.captureLabel ?? null}
          captureReason={diagnostics?.captureReason ?? null}
          emptyHint="Aguardando métricas da transmissão."
        />
      )}
    </main>
  );
}
