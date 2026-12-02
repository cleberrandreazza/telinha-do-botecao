interface VideoWithSource {
  srcObject: MediaProvider | null;
}

/** O player recebe o MediaStream original do ontrack, não uma cópia. */
export function bindReceiverStream(video: VideoWithSource, stream: MediaStream): void {
  if (video.srcObject === stream) return;
  video.srcObject = stream;
}

export interface ElementAssignment {
  ids: string[];
}

/**
 * O Chromium não passa a exibir uma faixa adicionada no MediaStream que o
 * elemento já usa. A transmissão nativa manda o áudio primeiro: o elemento
 * fica com só o áudio, o decoder de vídeo anda e o readyState não sai de 0.
 * Um MediaStream novo, com as faixas de agora, entra uma vez por conjunto.
 */
/**
 * O WebView2 não pinta uma faixa que foi parar no elemento ainda muda.
 * Quando ela solta, e a imagem continua em 0, o elemento recebe um stream novo.
 * Não zera o srcObject: isso gera o AbortError e o readyState não volta.
 */
export function presentUnmutedVideo(
  video: { srcObject: MediaProvider | null; videoWidth: number },
  source: { getTracks(): MediaStreamTrack[] },
  create: (tracks: MediaStreamTrack[]) => MediaStream,
): boolean {
  const tracks = source.getTracks();
  const videoTrack = tracks.find((track) => track.kind === 'video' && track.readyState === 'live' && !track.muted);
  if (!videoTrack || video.videoWidth > 0) return false;
  video.srcObject = create(tracks);
  return true;
}

export function assignElementStream(
  video: VideoWithSource,
  source: { getTracks(): MediaStreamTrack[] },
  assigned: ElementAssignment,
  create: (tracks: MediaStreamTrack[]) => MediaStream,
): boolean {
  const ids = source.getTracks().map((track) => track.id).sort();
  if (ids.length === assigned.ids.length && ids.every((id, index) => id === assigned.ids[index])) return false;
  const tracks = source.getTracks();
  if (tracks.length === 0) return false;
  video.srcObject = create(tracks);
  assigned.ids = ids;
  return true;
}

/**
 * Garante o stream original no elemento. Não zera o srcObject: um load novo
 * interrompe o play() e o Chrome fica em readyState 0 mesmo com quadros decodificados.
 */
export function rebindReceiverStream(video: VideoWithSource, stream: MediaStream): void {
  bindReceiverStream(video, stream);
}

/** A faixa nativa chega muda. O elemento recebe o stream na hora; esperar o unmute deixa o readyState em 0. */
export function shouldWaitForUnmute(
  _track: Pick<MediaStreamTrack, 'readyState' | 'muted'> | null,
  _alreadyAttached: boolean,
): boolean {
  return false;
}

/** Só considera a imagem pronta quando a faixa está viva e já soltou o mute. */
export function receiverTrackCanPlay(track: Pick<MediaStreamTrack, 'readyState' | 'muted'>): boolean {
  return track.readyState === 'live' && !track.muted;
}

/**
 * A faixa muda ainda precisa ir para o `<video>`. Sem esse sink o Chrome não
 * decodifica nem pede outro quadro, e quem entra na sala no meio da live
 * fica em "conectando" até a transmissão recomeçar.
 */
export function receiverTrackShouldBind(track: Pick<MediaStreamTrack, 'readyState'>): boolean {
  return track.readyState === 'live';
}

/**
 * No Chrome o elemento fica com o stream do ontrack, mesmo com a faixa muda.
 * Uma cópia local decodifica e não pinta. O app desktop continua na cópia.
 */
export function playerStreamChoice(desktop: boolean, eventHasTrack: boolean, _trackMuted: boolean): 'event' | 'local' {
  if (!desktop && eventHasTrack) return 'event';
  return 'local';
}

/** Loader e aviso só saem com quadro no elemento, não com a conexão sozinha. */
export function receiverHasPicture(probe: { videoWidth: number; readyState: number; framePresented?: boolean }): boolean {
  return probe.framePresented === true || probe.videoWidth > 0 || probe.readyState >= 2;
}
