import { useEffect, useRef, useState } from 'react';
import NativeMpvPartyPlayer from './NativeMpvPartyPlayer';
import PartyYouTubePlayer, { type PartyYouTubePlayerProps } from './PartyYouTubePlayer';
import { EMPTY_PARTY_MEDIA } from '../lib/party/partyTypes';
import { createYouTubeMpvGate, youtubeMpvEnabled, youtubeMpvSource } from '../lib/party/youtubeMpv';
import { partyLog } from '../lib/party/partyLog';
import { isTauriDesktop } from '../lib/utils';

/** Uma única decisão por execução do app: o bloqueio e os vídeos que já caíram valem para todas as salas. */
const gate = createYouTubeMpvGate(() => Date.now());

function windowsDesktop(): boolean {
  return isTauriDesktop() && /Windows/i.test(navigator.userAgent);
}

export interface PartyYouTubeStageProps extends PartyYouTubePlayerProps {
  myPeerId: string;
  /** Avisa quando o vídeo está no mpv (o palco vira transparente só então). */
  onMpvChange?: (onMpv: boolean) => void;
}

/**
 * YouTube da watch party: tenta o libmpv e, se não der, troca para o player oficial
 * sem tirar a pessoa da sessão.
 */
export default function PartyYouTubeStage({ myPeerId, onMpvChange, ...props }: PartyYouTubeStageProps) {
  const { party } = props;
  const source = party.source.kind === 'youtube' ? party.source : null;
  const videoId = source?.videoId ?? '';
  const [onMpv, setOnMpv] = useState(() => Boolean(source)
    && youtubeMpvEnabled(windowsDesktop())
    && gate.wantsMpv({ videoId, live: source?.live }));
  const reportRef = useRef(onMpvChange);
  reportRef.current = onMpvChange;

  useEffect(() => {
    reportRef.current?.(onMpv);
  }, [onMpv]);

  useEffect(() => () => reportRef.current?.(false), []);

  const fallBack = (reason?: string) => {
    gate.failed(videoId, reason ?? 'falha');
    partyLog('youtube: troca para o player oficial', { reason: reason ?? 'falha' }, 'warn');
    setOnMpv(false);
  };

  if (!onMpv || !source) return <PartyYouTubePlayer {...props} />;

  return (
    <NativeMpvPartyPlayer
      party={party}
      src={youtubeMpvSource(videoId)}
      media={EMPTY_PARTY_MEDIA}
      myPeerId={myPeerId}
      serverNow={props.serverNow}
      onControl={props.onControl}
      onReadyChange={props.onReadyChange}
      onQueueEnded={props.onQueueEnded}
      onLeave={props.onLeave}
      onNext={props.onNext}
      canEnd={props.canEnd}
      canSteer={props.canSteer}
      canStart={props.canStart}
      forceMuted={props.forceMuted}
      topActions={props.topActions}
      hidden={props.hidden}
      onFallback={fallBack}
    />
  );
}
