import { useEffect, useState } from 'react';
import type { DiagnosticsSnapshot } from '../lib/diagnostics/types';

export type SubscribeStats = (peerId: string, cb: (snapshot: DiagnosticsSnapshot) => void) => () => void;

/** "1920×1080 · 60 fps", ou `null` sem dados. */
function metaLine({ sample: { inbound } }: DiagnosticsSnapshot): string | null {
  const parts: string[] = [];
  if (inbound?.frameWidth && inbound.frameHeight) parts.push(`${inbound.frameWidth}×${inbound.frameHeight}`);
  if (inbound?.decodedFps != null && Number.isFinite(inbound.decodedFps)) parts.push(`${Math.round(inbound.decodedFps)} fps`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Resolução e fps de uma live, só enquanto há quem mostrar: a sala não redesenha a cada amostra. */
export function useStreamMetaLine(peerId: string | null, subscribeStats?: SubscribeStats): string | null {
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    setLine(null);
    if (!peerId || !subscribeStats) return;
    return subscribeStats(peerId, (snapshot) => setLine(metaLine(snapshot)));
  }, [peerId, subscribeStats]);
  return line;
}
