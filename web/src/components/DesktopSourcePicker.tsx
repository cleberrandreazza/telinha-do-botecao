import { useCallback, useEffect, useState, useRef } from 'react';
import { m } from 'motion/react';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';
import { FeedbackBanner } from './ui/FeedbackBanner';
import { HoverHint } from './HoverHint';
import {
  captureQualityFromSettings,
  listCaptureSources,
  type CaptureSource,
  type NativeShareRequest,
} from '../lib/nativeCapture';
import { loadSettings, setShareResolutionPreference } from './SettingsModal';
import { frameRateForNative, shareErrorText, type NativeFpsMode } from '../lib/nativeSharePath';
import { isTauriDesktop } from '../lib/utils';
import { AppTitlebar } from './ui/AppWindowControls';

interface DesktopSourcePickerProps {
  onCancel: () => void;
  skipEntrance?: boolean;
  externalTransition?: boolean;
  /** Áudio marcado ao abrir (na troca de fonte, a escolha da live). */
  initialCaptureAudio?: boolean;
  /** Linux: quem lista telas e janelas é o sistema, depois de `onNativeStart`. */
  systemPicker?: boolean;
  /** A janela ou tela vai para a transmissão nativa (Rust + encoder H.264 de hardware). */
  onNativeStart: (request: NativeShareRequest) => Promise<void>;
}

export default function DesktopSourcePicker({ onCancel, onNativeStart, skipEntrance = false, externalTransition = false, initialCaptureAudio = true, systemPicker = false }: DesktopSourcePickerProps) {
  const [tab, setTab] = useState<'window' | 'monitor'>('window');
  const [sources, setSources] = useState<CaptureSource[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(!systemPicker);
  const [starting, setStarting] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fpsMode, setFpsMode] = useState<NativeFpsMode>('auto');
  const [quality, setQuality] = useState(() => captureQualityFromSettings(loadSettings().resolution));
  const [captureAudio, setCaptureAudio] = useState(initialCaptureAudio);
  const [showAll, setShowAll] = useState(false);
  const requestClose = () => {
    if (externalTransition) onCancel();
    else setClosing(true);
  };

  // Trocar de aba lista de novo. Uma listagem lenta que termina depois da mais nova é
  // descartada: ela julgava pela aba antiga e apagava a fonte já escolhida.
  const latestListing = useRef(0);
  const refresh = useCallback(async () => {
    const listing = ++latestListing.current;
    setLoading(true);
    setError(null);
    try {
      const next = await listCaptureSources(showAll);
      if (listing !== latestListing.current) return;
      setSources(next);
      setSelectedId((current) => (current && next.some((source) => source.id === current && source.kind === tab) ? current : null));
    } catch (cause) {
      if (listing !== latestListing.current) return;
      setError(cause instanceof Error ? cause.message : 'Não foi possível listar as fontes.');
    } finally {
      if (listing === latestListing.current) setLoading(false);
    }
  }, [tab, showAll]);

  // A primeira listagem captura a miniatura de cada janela e disputa a GPU: espera a entrada terminar.
  const listedRef = useRef(false);
  useEffect(() => {
    if (systemPicker) return;
    const timer = window.setTimeout(() => {
      listedRef.current = true;
      void refresh();
    }, listedRef.current ? 0 : 260);
    return () => window.clearTimeout(timer);
  }, [refresh, systemPicker]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !starting && !closing) requestClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closing, starting, externalTransition, onCancel]);

  const visible = sources.filter((source) => source.kind === tab);
  const selected = visible.find((source) => source.id === selectedId) ?? null;

  const transmit = async () => {
    if ((!selected && !systemPicker) || starting) return;
    setStarting(true);
    setError(null);
    const request = {
      sourceId: selected?.id ?? '',
      kind: selected?.kind ?? 'monitor' as const,
      quality,
      fps: frameRateForNative(true, fpsMode),
      fpsMode,
      captureAudio,
      audience: 'room' as const,
    };
    try {
      await onNativeStart(request);
      setShareResolutionPreference(quality === '720' ? '720p' : '1080p');
      setError(null);
      // Cancelado no seletor do sistema: a caixa continua aberta para tentar de novo.
      setStarting(false);
    } catch (cause) {
      setError(shareErrorText(cause));
      setStarting(false);
    }
  };

  return (
    <m.div
      initial={externalTransition || skipEntrance ? false : { opacity: 0 }}
      animate={{ opacity: closing ? 0 : 1 }}
      transition={{ duration: 0.18, ease: 'easeOut' }}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm sm:p-6" role="presentation"
    >
      <m.div
        initial={externalTransition || skipEntrance ? false : { opacity: 0, scale: 0.93, y: 14 }}
        animate={externalTransition ? { opacity: 1, scale: 1, y: 0 } : closing ? { opacity: 0, scale: 0.96, y: 8 } : { opacity: 1, scale: 1, y: 0 }}
        exit={externalTransition ? undefined : { opacity: 0, scale: 0.96, y: 8 }}
        transition={externalTransition ? { duration: 0 } : { type: 'spring', stiffness: 360, damping: 28 }}
        onAnimationComplete={() => { if (closing && !externalTransition) onCancel(); }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="desktop-source-title"
        className={`flex ${systemPicker ? '' : 'h-[min(90vh,680px)]'} max-h-[calc(100vh-2rem)] w-[min(56rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-overlay/15 bg-background shadow-2xl`}
      >
        <AppTitlebar onClose={requestClose} showMinimize={false} showMaximize={false} tone="overlay" className="border-b border-overlay/10 px-4 py-3">
          <div>
            <h2 id="desktop-source-title" className="font-sans text-callout font-semibold text-white">
              Compartilhar tela
            </h2>
            <p className="font-body text-label text-overlay/50">
              {systemPicker
                ? 'O sistema mostra as telas e janelas no próximo passo. O som é o do PC, sem o da sala.'
                : 'Uma janela leva só o som daquele programa; uma tela leva o som do Windows.'}
            </p>
          </div>
          {!isTauriDesktop() && <button
            type="button"
            onClick={requestClose}
            className="rounded-lg px-2 py-1 text-body text-overlay/70 hover:bg-overlay/10 hover:text-white"
          >
            Fechar
          </button>}
        </AppTitlebar>

        {systemPicker ? error && (
          <div className="px-4 py-3"><FeedbackBanner tone="error" message={error} /></div>
        ) : <>
        <div className="flex items-center gap-2 border-b border-overlay/10 bg-surface-container-low px-4 py-2">
          <div className="flex rounded-lg bg-black/30 p-1">
            <TabButton active={tab === 'window'} onClick={() => { setTab('window'); setSelectedId(null); }}>
              Aplicativos
            </TabButton>
            <TabButton active={tab === 'monitor'} onClick={() => { setTab('monitor'); setSelectedId(null); }}>
              Telas
            </TabButton>
          </div>
          {tab === 'window' && (
            <HoverHint hint="Use se o jogo não aparecer na lista" placement="bottom" className="ml-2">
              <label className="flex cursor-pointer items-center gap-2 text-label text-overlay/80">
                <button
                  type="button"
                  role="switch"
                  aria-checked={showAll}
                  onClick={() => setShowAll((value) => !value)}
                  className={switchTrackClass(showAll, 'sm')}
                >
                  <span className={switchKnobClass(showAll, 'sm')} />
                </button>
                Mostrar todas as janelas
              </label>
            </HoverHint>
          )}
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading || starting}
            className="ml-auto rounded-lg border border-overlay/10 px-3 py-2 text-label font-medium text-overlay/80 hover:bg-overlay/10 disabled:opacity-40"
          >
            {loading ? 'Atualizando…' : 'Atualizar'}
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-surface-container-low p-4">
          {error && <FeedbackBanner tone="error" message={error} className="mb-3" />}
          {loading && visible.length === 0 ? (
            <p className="py-16 text-center text-body text-overlay/50">Buscando miniaturas…</p>
          ) : visible.length === 0 ? (
            <p className="py-16 text-center text-body text-overlay/50">
              {tab === 'window' ? 'Nenhuma janela visível.' : 'Nenhuma tela encontrada.'}
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {visible.map((source) => {
                const active = source.id === selected?.id;
                const label = source.appName.trim() || source.title;
                return (
                  <button
                    key={`${source.kind}-${source.id}`}
                    type="button"
                    onClick={() => setSelectedId(source.id)}
                    onDoubleClick={() => {
                      setSelectedId(source.id);
                    }}
                    aria-pressed={active}
                    className={`overflow-hidden rounded-lg text-left transition ${
 active ? 'ring-2 ring-primary-container' : 'ring-1 ring-overlay/10 hover:ring-overlay/30'
 }`}
                  >
                    <div className="aspect-video bg-black">
                      {source.thumbnail ? (
                        <img src={source.thumbnail} alt="" className="h-full w-full object-contain" />
                      ) : (
                        <div className="flex h-full items-center justify-center text-label text-overlay/40">Sem miniatura</div>
                      )}
                    </div>
                    <div className="bg-background px-3 py-2">
                      <div className="truncate text-body font-medium text-white">{label}</div>
                      <div className="truncate text-caption text-overlay/45">
                        {source.minimized ? 'Minimizada · ' : ''}
                        {source.title !== label ? `${source.title} · ` : ''}
                        {source.width}x{source.height}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        </>}

        {selected?.minimized && (
          <div className="border-t border-overlay/10 px-4 py-3">
            <FeedbackBanner
              tone="warning"
              message="Essa janela está minimizada. Depois de clicar em Transmitir, volte para ela em até 15 segundos para a imagem começar."
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3 border-t border-overlay/10 bg-background px-4 py-3">
          <Segmented
            label="Resolução"
            value={quality}
            options={[
              { value: '720', label: '720p' },
              { value: '1080', label: '1080p' },
            ]}
            onChange={setQuality}
          />
          <Segmented
            label="FPS"
            value={fpsMode}
            options={[
              { value: 'auto', label: 'Auto (60)' },
              { value: '30', label: '30' },
              { value: '60', label: '60' },
            ]}
            onChange={setFpsMode}
          />
          <label className="flex items-center gap-2 text-body text-overlay/80">
            <input
              type="checkbox"
              checked={captureAudio}
              onChange={(event) => setCaptureAudio(event.target.checked)}
              className="accent-primary-container"
            />
            Compartilhar áudio
          </label>
          <button
            type="button"
            onClick={() => void transmit()}
            disabled={(!selected && !systemPicker) || starting}
            className="ml-auto rounded-lg bg-primary-container px-4 py-2 text-body font-semibold text-on-primary hover:bg-primary-container-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            {starting ? (systemPicker ? 'Escolha na janela do sistema…' : 'Conectando…') : systemPicker ? 'Escolher e transmitir' : 'Transmitir agora'}
          </button>
        </div>
      </m.div>
    </m.div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg px-3 py-2 text-body font-medium ${
 active ? 'bg-primary-container text-on-primary' : 'text-overlay/70 hover:text-white'
 }`}
    >
      {children}
    </button>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-caption font-semibold uppercase tracking-wider text-overlay/45">{label}</span>
      <div className="flex rounded-lg bg-surface-container-low p-0.5">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            className={`rounded-lg px-3 py-1 text-label font-medium ${
 value === option.value ? 'bg-primary-container text-on-primary' : 'text-overlay/70 hover:text-white'
 }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
