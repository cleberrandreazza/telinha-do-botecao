interface VideoWithSource {
  srcObject: MediaProvider | null;
}

/** Elemento de vídeo do receptor com o mínimo para tocar após setar o stream. */
export interface ReceiverVideoElement extends VideoWithSource {
  play?: () => Promise<void>;
  muted?: boolean;
  addEventListener?: HTMLVideoElement['addEventListener'];
  removeEventListener?: HTMLVideoElement['removeEventListener'];
}

type PlaybackWire = {
  stream: MediaStream;
  cleanup: () => void;
};

const playbackWire = new WeakMap<object, PlaybackWire>();

let placeholderReceiverStream: MediaStream | null = null;

/** Stream vazio: mantém o `<video>` montado enquanto o WebRTC ainda não publicou faixas. */
export function placeholderReceiverStreamForMount(): MediaStream {
  if (!placeholderReceiverStream) {
    placeholderReceiverStream = new MediaStream();
  }
  return placeholderReceiverStream;
}

/** Dispara play no elemento; no Chrome, cada srcObject novo exige play explícito. */
export function requestReceiverPlayback(video: ReceiverVideoElement): void {
  const play = video.play?.bind(video);
  if (!play) return;
  void play().catch(() => {
    const restoreMuted = video.muted === false ? false : video.muted;
    video.muted = true;
    void play().finally(() => {
      if (restoreMuted === false) {
        video.muted = false;
      }
    });
  });
}

/** O `<video>` não fica invisível se o decoder já entregou frames ou o elemento carregou. */
export function receiverVideoShouldShow(
  readyState: number,
  framesDecoded: number,
  hideWhileLoading: boolean,
): boolean {
  if (framesDecoded > 0 || readyState >= 2) return true;
  return !hideWhileLoading;
}

function attachReceiverPlayback(video: ReceiverVideoElement, stream: MediaStream): void {
  const key = video as object;
  const existing = playbackWire.get(key);
  if (existing?.stream === stream) {
    requestReceiverPlayback(video);
    return;
  }
  existing?.cleanup();

  const kick = () => requestReceiverPlayback(video);
  const onLoadedMetadata = kick;
  const onCanPlay = kick;
  // O `<video>` só pinta quando a faixa sai de `muted`: o sink precisa de um
  // `play()` novo nesse instante, mesmo que o `srcObject` não tenha mudado.
  const watchedTracks: MediaStreamTrack[] = [];
  const watchTrack = (track: MediaStreamTrack) => {
    if (track.kind !== 'video' || watchedTracks.includes(track)) return;
    if (typeof track.addEventListener !== 'function') return;
    watchedTracks.push(track);
    track.addEventListener('unmute', kick);
  };
  const currentTracks = typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : [];
  for (const track of currentTracks) watchTrack(track);
  const onAddTrack = (event: MediaStreamTrackEvent) => {
    if (event?.track) watchTrack(event.track);
    kick();
  };

  video.addEventListener?.('loadedmetadata', onLoadedMetadata);
  video.addEventListener?.('canplay', onCanPlay);
  const streamListens = typeof stream.addEventListener === 'function';
  if (streamListens) {
    stream.addEventListener('addtrack', onAddTrack);
  }

  playbackWire.set(key, {
    stream,
    cleanup: () => {
      video.removeEventListener?.('loadedmetadata', onLoadedMetadata);
      video.removeEventListener?.('canplay', onCanPlay);
      if (streamListens) {
        stream.removeEventListener('addtrack', onAddTrack);
      }
      for (const track of watchedTracks) track.removeEventListener('unmute', kick);
      watchedTracks.length = 0;
    },
  });
  kick();
}

function commitReceiverSource(video: ReceiverVideoElement, stream: MediaStream): void {
  if (video.srcObject !== stream) {
    video.srcObject = stream;
  }
  attachReceiverPlayback(video, stream);
}

/** Liga o MediaStream completo (vídeo + áudio) ao elemento. */
export function bindReceiverStream(video: ReceiverVideoElement, stream: MediaStream): void {
  commitReceiverSource(video, stream);
}

/** Live de tela: não vincular o `<video>` só com áudio. */
export function receiverStreamHasLiveVideo(
  stream: { getVideoTracks(): MediaStreamTrack[] },
): boolean {
  return stream.getVideoTracks().some((track) => receiverTrackShouldBind(track));
}

export interface ElementAssignment {
  ids: string[];
}

export function presentUnmutedVideo(
  video: ReceiverVideoElement & { videoWidth: number },
  source: { getTracks(): MediaStreamTrack[] },
  create: (tracks: MediaStreamTrack[]) => MediaStream,
): boolean {
  const tracks = source.getTracks();
  const videoTrack = tracks.find(
    (track) => track.kind === 'video' && receiverTrackShouldBind(track),
  );
  if (!videoTrack || video.videoWidth > 0) return false;
  commitReceiverSource(video, create(tracks));
  return true;
}

/** Garante que o elemento recebe as faixas atuais (vídeo incluso, mesmo mudo). */
export function attachReceiverStreamTracks(
  video: ReceiverVideoElement & { videoWidth: number },
  source: { getTracks(): MediaStreamTrack[] },
  assigned: ElementAssignment,
  create: (tracks: MediaStreamTrack[]) => MediaStream,
): boolean {
  const tracks = source.getTracks();
  const needsVideo = tracks.some(
    (track) => track.kind === 'video' && receiverTrackShouldBind(track),
  );
  if (!needsVideo && video.videoWidth === 0) return false;
  return assignElementStream(video, source, assigned, create);
}

export function assignElementStream(
  video: ReceiverVideoElement,
  source: { getTracks(): MediaStreamTrack[] },
  assigned: ElementAssignment,
  create: (tracks: MediaStreamTrack[]) => MediaStream,
): boolean {
  const tracks = source.getTracks();
  const ids = tracks.map((track) => track.id).sort();
  const currentStream = video.srcObject;
  const currentHasTracks = currentStream != null
    && typeof (currentStream as MediaStream).getTracks === 'function'
    && (currentStream as MediaStream).getTracks().length > 0;
  if (ids.length === assigned.ids.length && ids.every((id, index) => id === assigned.ids[index])) {
    const placeholderAttached = !currentHasTracks && (video.srcObject === source || video.srcObject == null);
    if (placeholderAttached) {
      commitReceiverSource(video, create(tracks));
      assigned.ids = ids;
      return true;
    }
    if (video.srcObject !== source && video.srcObject == null) {
      commitReceiverSource(video, create(tracks));
      assigned.ids = ids;
      return true;
    }
    return false;
  }
  if (tracks.length === 0) return false;
  commitReceiverSource(video, create(tracks));
  assigned.ids = ids;
  return true;
}

export function rebindReceiverStream(video: ReceiverVideoElement, stream: MediaStream): void {
  commitReceiverSource(video, stream);
}

export function shouldWaitForUnmute(
  _track: Pick<MediaStreamTrack, 'readyState' | 'muted'> | null,
  _alreadyAttached: boolean,
): boolean {
  return false;
}

export function receiverTrackCanPlay(track: Pick<MediaStreamTrack, 'readyState' | 'muted'>): boolean {
  return track.readyState === 'live' && !track.muted;
}

export function receiverTrackShouldBind(track: Pick<MediaStreamTrack, 'readyState'>): boolean {
  return track.readyState === 'live';
}

export function playerStreamChoice(
  desktop: boolean,
  eventHasTrack: boolean,
  _trackMuted: boolean,
): 'event' | 'local' {
  // No Desktop (WebView2) o `MediaStream` remoto que veio no `ontrack` não
  // pinta (a live recebida pelo relay fica preta). Um MediaStream local com a
  // faixa recebida pinta — é o que a v0.1.27 usava no app. No navegador a
  // fonte original (vídeo + áudio) continua sendo a melhor.
  if (!desktop && eventHasTrack) return 'event';
  return 'local';
}

export function receiverHasPicture(probe: { videoWidth: number; readyState: number; framePresented?: boolean }): boolean {
  return probe.framePresented === true || probe.videoWidth > 0 || probe.readyState >= 2;
}

function streamHasLiveVideo(source: { getVideoTracks(): MediaStreamTrack[] }): boolean {
  return source.getVideoTracks().some((track) => track.kind === 'video' && track.readyState === 'live');
}

export function receiverLoadingComplete(
  video: Pick<HTMLVideoElement, 'videoWidth' | 'readyState' | 'srcObject'>,
  stream: { getVideoTracks(): MediaStreamTrack[] },
): boolean {
  if (receiverHasPicture({ videoWidth: video.videoWidth, readyState: video.readyState })) {
    return true;
  }
  if (video.readyState >= 2 || video.videoWidth > 0) return true;
  if (streamHasLiveVideo(stream)) return true;
  const bound = video.srcObject;
  if (bound && typeof (bound as MediaStream).getVideoTracks === 'function') {
    return streamHasLiveVideo(bound as MediaStream);
  }
  return false;
}