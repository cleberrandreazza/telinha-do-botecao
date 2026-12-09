import { useEffect, useState } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { DiagnosticsSnapshot } from '../lib/diagnostics/index';
import type { NativeStreamReport } from '../lib/diagnostics/export';
import type { NativePipFrame } from './BroadcasterSelfPip';
import StatsPanel from './StatsPanel';

type PetTool = 'preview' | 'diagnostics';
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

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void getCurrentWindow().close().catch(() => {});
    };
    window.addEventListener('keydown', closeOnEscape);
    if (tool === 'preview') {
      let cancelled = false;
      let stop: (() => void) | undefined;
      void listen<NativePipFrame>('telinha-pet-preview-frame', ({ payload }) => setFrame(payload))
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

  const close = () => void getCurrentWindow().close().catch(() => {});

  return (
    <main className="flex h-screen flex-col overflow-hidden bg-[#111114] text-white">
      <header data-tauri-drag-region className="flex h-12 shrink-0 items-center justify-between border-b border-white/10 px-4">
        <h1 className="text-sm font-semibold">{tool === 'preview' ? 'Prévia da transmissão' : 'Diagnóstico da transmissão'}</h1>
        <button type="button" onClick={close} aria-label="Fechar janela" className="rounded-md px-2 py-1 text-white/65 hover:bg-white/10 hover:text-white">×</button>
      </header>
      {tool === 'preview' ? (
        <section className="grid min-h-0 flex-1 place-items-center p-4">
          {frame?.dataUrl ? (
            <img src={frame.dataUrl} alt="Prévia da tela compartilhada" className="max-h-full max-w-full object-contain" />
          ) : (
            <p className="text-sm text-white/55">Aguardando quadro da transmissão…</p>
          )}
        </section>
      ) : (
        <section className="grid min-h-0 flex-1 place-items-center overflow-auto p-4">
          <StatsPanel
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
        </section>
      )}
    </main>
  );
}
