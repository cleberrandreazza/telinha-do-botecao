import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useRelayTopology } from '../lib/relayStatus';
import { nativeStreamRows, type NativeStreamReport } from '../lib/diagnostics/export';
import {
  diagnosisSummary,
  effectiveResolution,
  formatBitrate,
  formatMeasuredFps,
  formatOptional,
  fpsColor,
  pipelineFps,
  routeLabel,
  UNAVAILABLE_LABEL,
  type ChartPoint,
  type DiagnosisState,
  type AudioDiagnosis,
  type AudioPlaybackReport,
  type DiagnosticsSnapshot,
  type MetricSample,
  type PlaybackSample,
} from '../lib/diagnostics/index';
import { HoverHint } from './HoverHint';

import Icon from './ui/Icon';
import Select from './ui/Select';
import { AppTitlebar } from './ui/AppWindowControls';
interface StatsPanelProps {
  snapshot: DiagnosticsSnapshot | null;
  /** FPS de track.getSettings(), só como valor solicitado. Nunca substitui o medido. */
  trackRequestedFps?: number | null;
  livePlayback?: PlaybackSample | null;
  liveAudio?: AudioPlaybackReport | null;
  onClose: () => void;
  onExport: () => void;
  /** O host exporta o envelope mesmo sem conexão de espectador. */
  canExportWithoutSnapshot?: boolean;
  connections?: { connectionId: string; label: string }[];
  selectedConnectionId?: string | null;
  onSelectConnection?: (connectionId: string) => void;
  emptyHint?: string;
  /** Expande o painel para ocupar uma janela auxiliar inteira. */
  standalone?: boolean;
  /** Caminho da captura no desktop: nativo ou o pipeline atual. */
  captureLabel?: string | null;
  /** Motivo técnico, só no diagnóstico. Não substitui métrica ausente. */
  captureReason?: string | null;
  /** Relatório do encode nativo. null antes da primeira leitura. */
  nativeStream?: NativeStreamReport | null;
}

export default function StatsPanel({
  snapshot,
  trackRequestedFps = null,
  livePlayback = null,
  liveAudio = null,
  onClose,
  onExport,
  canExportWithoutSnapshot = false,
  connections,
  selectedConnectionId,
  onSelectConnection,
  emptyHint,
  standalone = false,
  captureLabel = null,
  captureReason = null,
  nativeStream = null,
}: StatsPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  const moveOffset = (x: number, y: number) => {
    const panel = panelRef.current;
    if (panel) {
      const rect = panel.getBoundingClientRect();
      const layoutLeft = rect.left - offsetRef.current.x;
      const layoutTop = rect.top - offsetRef.current.y;
      const minX = 8 - layoutLeft;
      const minY = 8 - layoutTop;
      const maxX = window.innerWidth - 48 - layoutLeft;
      const maxY = window.innerHeight - 48 - layoutTop;
      const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
      x = clamp(x, minX, maxX);
      y = clamp(y, minY, maxY);
    }
    offsetRef.current = { x, y };
    setOffset({ x, y });
  };

  const onDragStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('button, select, a, input')) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* o arrasto segue pelos eventos do próprio cabeçalho */ }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offsetRef.current.x,
      originY: offsetRef.current.y,
    };
  };

  const onDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    moveOffset(drag.originX + event.clientX - drag.startX, drag.originY + event.clientY - drag.startY);
  };

  const onDragEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
  };
  const sample = snapshot?.sample ?? null;
  const measured = sample ? pipelineFps(sample) : null;
  const livePresented = livePlayback && livePlayback.api !== 'none' ? livePlayback.presentedFps : null;
  const fps = {
    requested: measured?.requested ?? null,
    source: measured?.source ?? null,
    encoded: measured?.encoded ?? null,
    received: measured?.received ?? null,
    decoded: measured?.decoded ?? null,
    presented: measured?.presented ?? livePresented,
  };
  const requested = sample?.configuredFps ?? trackRequestedFps;
  const requestedLabel = sample?.configuredFps != null ? 'Solicitado' : 'Solicitado (track)';
  const resolution = sample ? effectiveResolution(sample) : { width: null, height: null };
  const diagnosis = snapshot?.diagnosis ?? null;
  const summary = diagnosis ? diagnosisSummary(diagnosis) : 'Dados insuficientes para diagnóstico';

  return (
    <div
      ref={panelRef}
      style={standalone
        ? { width: '100%', height: '100%', minWidth: 0, maxWidth: 'none', maxHeight: 'none' }
        : { transform: `translate(${offset.x}px, ${offset.y}px)` }}
      className={`${standalone ? 'h-full w-full bg-background' : 'bg-black/85 backdrop-blur-xl border border-overlay/10 rounded-xl shadow-modal'} p-3 text-caption font-label-mono text-on-surface flex flex-col gap-2 min-w-[250px] ${standalone ? '' : 'max-w-[340px] max-h-[min(72vh,580px)]'} overflow-y-auto`}
    >
      {standalone ? (
        <AppTitlebar className="pb-1 border-b border-overlay/10 select-none">
          <span className="text-micro uppercase tracking-wider text-primary font-bold">Estatísticas</span>
        </AppTitlebar>
      ) : (
        <div className="flex items-center justify-between gap-3 pb-1 border-b border-overlay/10 select-none">
          <HoverHint hint="Arrastar" className="min-w-0 flex-1">
            <div
              onPointerDown={onDragStart}
              onPointerMove={onDragMove}
              onPointerUp={onDragEnd}
              onPointerCancel={onDragEnd}
              className="flex items-center min-h-[28px] cursor-grab active:cursor-grabbing"
            >
              <span className="text-micro uppercase tracking-wider text-primary font-bold">Estatísticas</span>
            </div>
          </HoverHint>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onExport}
              disabled={!snapshot && !canExportWithoutSnapshot && !nativeStream}
              className="flex items-center gap-1 h-6 px-2 rounded-md border border-overlay/15 text-overlay/80 hover:text-white hover:bg-overlay/10 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-overlay/80 cursor-pointer"
            >
              <Icon name="download" size={12} />
              Exportar relatório
            </button>
            <HoverHint hint="Fechar">
              <button type="button" className="text-overlay/60 hover:text-white cursor-pointer ml-1" onClick={onClose} aria-label="Fechar">
                <Icon name="close" size={14} />
              </button>
            </HoverHint>
          </div>
        </div>
      )}

      {connections && connections.length > 1 && onSelectConnection && (
        <Select
          size="sm"
          ariaLabel="Conexão"
          className="min-w-40"
          value={selectedConnectionId ?? ''}
          options={connections.map((connection) => ({ value: connection.connectionId, label: connection.label }))}
          onChange={onSelectConnection}
        />
      )}

      {captureLabel && (
        <div className="flex flex-col gap-0.5">
          <span className="font-semibold text-on-surface">{captureLabel}</span>
          {captureReason && <span className="text-overlay/55 leading-snug">{captureReason}</span>}
        </div>
      )}

      {nativeStreamRows(nativeStream).map((row) => (
        <div key={row.label} className="flex flex-col gap-0.5">
          <span className="text-overlay/45">{row.label}</span>
          <span className="text-on-surface leading-snug">{row.value}</span>
        </div>
      ))}

      <div className="flex flex-col gap-0.5">
        <span className={`font-semibold ${stateClass(diagnosis?.state ?? 'INDETERMINADO')}`}>{summary}</span>
        {diagnosis && (
          <span className="text-overlay/55 leading-snug">
            {diagnosis.state} · confiança {diagnosis.confidence}
            {diagnosis.reason ? ` · ${diagnosis.reason}` : ''}
          </span>
        )}
        {!snapshot && emptyHint && <span className="text-overlay/55 leading-snug">{emptyHint}</span>}
      </div>

      <Unified
        sample={sample}
        fps={fps}
        requested={requested}
        requestedLabel={requestedLabel}
        resolution={resolution}
        adaptiveState={snapshot?.adaptiveState ?? null}
        chart={snapshot?.chart ?? []}
        events={snapshot?.recentEvents ?? []}
        livePlayback={livePlayback}
        audioDiagnosis={snapshot?.audioDiagnosis ?? null}
        liveAudio={liveAudio}
      />
    </div>
  );
}

function audioLabel(diagnosis: AudioDiagnosis | null, live: AudioPlaybackReport | null): string {
  if (diagnosis) return diagnosis.label;
  if (live?.blocked) return 'Reprodução com som bloqueada';
  if (live) return 'Sem RTP de áudio nesta vista';
  return UNAVAILABLE_LABEL;
}

function audioClass(code: AudioDiagnosis['code'] | null): string {
  if (code === 'PLAYING' || code === 'SENDING') return 'text-green-400';
  if (code === 'DISABLED' || code === 'INSUFFICIENT' || code === null) return 'text-overlay/70';
  if (code === 'RECEIVED_MUTED') return 'text-yellow-400';
  return 'text-red-400';
}

function Unified({
  sample,
  fps,
  requested,
  requestedLabel,
  resolution,
  adaptiveState,
  chart,
  events,
  livePlayback,
  audioDiagnosis,
  liveAudio,
}: {
  sample: MetricSample | null;
  fps: ReturnType<typeof pipelineFps> | null;
  requested: number | null;
  requestedLabel: string;
  resolution: { width: number | null; height: number | null };
  adaptiveState: string | null;
  chart: ChartPoint[];
  events: DiagnosticsSnapshot['recentEvents'];
  livePlayback: PlaybackSample | null;
  audioDiagnosis: AudioDiagnosis | null;
  liveAudio: AudioPlaybackReport | null;
}) {
  const sender = sample?.role === 'sender';
  const out = sample?.outbound;
  const inn = sample?.inbound;
  const net = sample?.network;
  const play = sample?.playback ?? livePlayback;
  const topology = useRelayTopology();
  const topologyLabel = topology.mode === 'ai-relay' ? 'Via Nó Relay IA' : topology.text;
  const relayNodeId = topology.relayNodeId ?? null;
  const bitrate = sender ? out?.bitrate ?? null : inn?.bitrate ?? null;
  const loss = sender ? sample?.remoteInbound?.lossPct ?? null : inn?.lossPct ?? null;
  const jitter = sender ? sample?.remoteInbound?.jitterMs ?? null : inn?.jitterMs ?? null;
  const ref = requested;
  const hasResolution = resolution.width !== null && resolution.height !== null;
  const audio = sample?.audio ?? null;
  const audioText = audioDiagnosis || liveAudio ? audioLabel(audioDiagnosis, liveAudio) : null;

  return (
    <div className="flex flex-col gap-2">
      <Layer title="Vídeo">
        <FpsRow label={requestedLabel} value={requested} color="text-overlay/80" />
        <FpsRow label="Origem" value={fps?.source ?? null} color={fpsColor(fps?.source ?? null, ref)} />
        <FpsRow label="Codificado" value={fps?.encoded ?? null} color={fpsColor(fps?.encoded ?? null, ref)} />
        <FpsRow label="Recebido" value={fps?.received ?? null} color={fpsColor(fps?.received ?? null, ref)} />
        <FpsRow label="Decodificado" value={fps?.decoded ?? null} color={fpsColor(fps?.decoded ?? null, ref)} />
        <FpsRow label="Compositor" value={fps?.presented ?? null} color={fpsColor(fps?.presented ?? null, ref)} />
        <Row label="Resolução" value={hasResolution ? `${resolution.width}×${resolution.height}` : UNAVAILABLE_LABEL} />
        <Row label="Codec" value={sample?.videoCodec ?? UNAVAILABLE_LABEL} />
        <Row label={sender ? 'Bitrate enviado' : 'Bitrate recebido'} value={formatBitrate(bitrate)} />
        {sender && <Row label="Bitrate alvo" value={formatBitrate(out?.targetBitrate ?? null)} />}
        {adaptiveState && <Row label="Bitrate adapt." value={adaptiveState} valueClass="text-secondary" />}
        {sender && out?.qualityLimitationReason && out.qualityLimitationReason !== 'none' && (
          <Row label="Limitação" value={out.qualityLimitationReason} valueClass="text-yellow-400" />
        )}
        {sender && <Row label="Encode / frame" value={formatOptional(out?.encodeTimePerFrameMs ?? null, 1, 'ms')} />}
        {!sender && <Row label="Decode / frame" value={formatOptional(inn?.decodeTimePerFrameMs ?? null, 1, 'ms')} />}
        {!sender && <Row label="Descartados/s" value={formatOptional(inn?.droppedFps ?? null, 1, '')} />}
        {!sender && <Row label="Congelamentos" value={formatOptional(inn?.freezes ?? null, 0, '')} />}
        {play?.freezeSuspected && <Row label="Reprodução" value="congelada" valueClass="text-red-400" />}
        {sample?.viewerCount != null && <Row label="Espectadores" value={String(sample.viewerCount)} />}
      </Layer>
      <Layer title="Rede">
        <Row label="Conexão" value={net ? routeLabel(net.route) : UNAVAILABLE_LABEL} />
        <Row label="Topologia" value={topologyLabel} />
        {relayNodeId && <Row label="Nó relay" value={relayNodeId} />}
        <Row label="RTT" value={formatOptional(net?.rttMs ?? null, 0, 'ms')} />
        <Row label={sender ? 'Jitter RTCP' : 'Jitter'} value={formatOptional(jitter, 1, 'ms')} />
        <Row label={sender ? 'Perda RTCP' : 'Perda'} value={loss === null ? UNAVAILABLE_LABEL : `${loss.toFixed(1)}%`} />
        <Row label="Banda de saída" value={formatBitrate(net?.availableOutgoingBitrate ?? null)} />
        <Row label="Banda de entrada" value={formatBitrate(net?.availableIncomingBitrate ?? null)} />
        <Row label="Estado" value={sample?.connectionState ?? UNAVAILABLE_LABEL} />
      </Layer>
      <Layer title="Áudio">
        {audioText && (
          <Row label="Estado" value={audioText} valueClass={audioClass(audioDiagnosis?.code ?? null)} />
        )}
        <Row label="Codec" value={audio?.codec ?? UNAVAILABLE_LABEL} />
        <Row label="Bitrate" value={formatBitrate(audio?.bitrate ?? null)} />
        {!sender && <Row label="Jitter" value={formatOptional(audio?.inbound?.jitterMs ?? null, 1, 'ms')} />}
        {!sender && <Row label="Perdidos no intervalo" value={formatOptional(audio?.inbound?.packetsLostDelta ?? null, 0, '')} />}
        {!sender && <Row label="Ocultação no intervalo" value={formatOptional(audio?.inbound?.concealedSamplesDelta ?? null, 0, '')} />}
        {audioDiagnosis && audioDiagnosis.reason && (
          <span className="text-overlay/55 leading-snug">{audioDiagnosis.reason}</span>
        )}
      </Layer>
      {chart.length > 1 && (
        <Layer title="Últimos 60 segundos">
          <Sparkline points={chart} />
        </Layer>
      )}
      {events.length > 0 && (
        <Layer title="Eventos recentes">
          {events.map((event, index) => (
            <div key={`${event.timestamp}-${index}`} className="flex flex-col border-t border-overlay/5 pt-1">
              <span className={event.severity === 'crítico' ? 'text-red-400' : event.severity === 'atenção' ? 'text-yellow-400' : 'text-overlay/80'}>
                {new Date(event.timestamp).toLocaleTimeString('pt-BR')} · {event.message}
              </span>
              <span className="text-overlay/45">{event.category}</span>
            </div>
          ))}
        </Layer>
      )}
    </div>
  );
}

function Sparkline({ points }: { points: ChartPoint[] }) {
  const series = [
    { key: 'encodedFps' as const, color: 'rgb(var(--c-primary))', label: 'cod' },
    { key: 'receivedFps' as const, color: 'rgb(var(--c-secondary))', label: 'rec' },
    { key: 'decodedFps' as const, color: 'rgb(var(--c-tertiary))', label: 'dec' },
    { key: 'presentedFps' as const, color: 'rgb(var(--c-on-surface-variant))', label: 'apr' },
  ];
  const values = points.flatMap((point) => series.map((item) => point[item.key])).filter((value): value is number => value !== null);
  if (values.length < 2) return <span className="text-overlay/50">Sem histórico suficiente.</span>;
  const max = Math.max(5, ...values);
  const width = 300;
  const height = 52;
  return (
    <div className="flex flex-col gap-1">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-14">
        {series.map((item) => (
          <polyline
            key={item.key}
            fill="none"
            style={{ stroke: item.color }}
            strokeWidth="1.4"
            points={linePoints(points, item.key, width, height, max)}
          />
        ))}
      </svg>
      <div className="flex gap-2 text-micro text-overlay/60">
        {series.map((item) => (
          <span key={item.key} style={{ color: item.color }}>{item.label}</span>
        ))}
      </div>
    </div>
  );
}

function linePoints(points: ChartPoint[], key: keyof ChartPoint, width: number, height: number, max: number): string {
  const usable = points.map((point, index) => ({ index, value: point[key] })).filter((item): item is { index: number; value: number } => typeof item.value === 'number');
  return usable.map((item) => {
    const x = points.length <= 1 ? 0 : (item.index / (points.length - 1)) * width;
    const y = height - (item.value / max) * (height - 2) - 1;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
}

function Layer({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-0.5 [&:not(:has(>:nth-child(2)))]:hidden">
      <h4 className="text-micro uppercase tracking-wider text-primary font-bold pt-1">{title}</h4>
      {children}
    </section>
  );
}

function FpsRow({ label, value, color }: { label: string; value: number | null; color: string }) {
  if (value === null) return null;
  return (
    <div className="flex items-center justify-between gap-4">
      <span>{label}</span>
      <span className={`font-medium ${color}`}>{formatMeasuredFps(value)}</span>
    </div>
  );
}

function Row({ label, value, valueClass = 'text-white' }: { label: string; value: string; valueClass?: string }) {
  if (value === UNAVAILABLE_LABEL) return null;
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-overlay/70">{label}</span>
      <span className={`font-medium text-right ${valueClass}`}>{value}</span>
    </div>
  );
}

function stateClass(state: DiagnosisState): string {
  if (state === 'NORMAL') return 'text-green-400';
  if (state === 'ATENÇÃO') return 'text-yellow-400';
  if (state === 'CRÍTICO') return 'text-red-400';
  return 'text-overlay/60';
}
