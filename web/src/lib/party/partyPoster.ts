import type { PartySource } from './partyTypes';
import { titleExposesYouTubeId, youtubeDisplayTitle, youtubePosterUrl } from './youtube.ts';

const MAX_EDGE = 480;
const MAX_CHARS = 100_000;

export function partyEventTitle(party: { name?: string; source: { title: string; kind?: string; videoId?: string } }): string {
  const videoId = party.source.kind === 'youtube' ? party.source.videoId : undefined;
  const name = typeof party.name === 'string' ? party.name.replace(/[\u0000-\u001f]/g, ' ').trim() : '';
  if (name && !titleExposesYouTubeId(name, videoId)) return name;
  return youtubeDisplayTitle(party.source.title, videoId);
}

/** Thumb automática quando a pessoa não escolheu uma imagem. */
export function partyPosterForSource(source: PartySource): string {
  if (source.kind !== 'youtube') return '';
  return youtubePosterUrl(source.videoId) ?? '';
}

function paintSize(width: number, height: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  const scale = longest > 0 ? Math.min(1, MAX_EDGE / longest) : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function jpegDataUrl(canvas: HTMLCanvasElement): string | null {
  let quality = 0.72;
  let url = canvas.toDataURL('image/jpeg', quality);
  while (url.length > MAX_CHARS && quality > 0.35) {
    quality -= 0.1;
    url = canvas.toDataURL('image/jpeg', quality);
  }
  return url.startsWith('data:image/jpeg;base64,') && url.length <= MAX_CHARS ? url : null;
}

/** Reduz a imagem escolhida para um JPEG pequeno o bastante para a sinalização. */
export function imageFileToPoster(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    const finish = (value: string | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    image.onload = () => {
      const size = paintSize(image.naturalWidth, image.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext('2d');
      if (!context) {
        finish(null);
        return;
      }
      context.drawImage(image, 0, 0, size.width, size.height);
      finish(jpegDataUrl(canvas));
    };
    image.onerror = () => finish(null);
    image.src = url;
  });
}

/**
 * Tira um frame do arquivo local ou de um link direto.
 * Se o navegador não conseguir decodificar (CORS, formato), devolve null e a sessão segue sem thumb.
 */
export function captureVideoPoster(source: File | string): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    let objectUrl = '';
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.pause();
      video.removeAttribute('src');
      video.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 6000);
    const paint = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width || !height) {
        finish(null);
        return;
      }
      const size = paintSize(width, height);
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext('2d');
      if (!context) {
        finish(null);
        return;
      }
      try {
        context.drawImage(video, 0, 0, size.width, size.height);
        finish(jpegDataUrl(canvas));
      } catch {
        finish(null);
      }
    };
    video.addEventListener('error', () => finish(null));
    video.addEventListener('loadedmetadata', () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const at = duration > 0.2 ? Math.min(1, Math.max(0.1, duration * 0.08)) : 0;
      const seek = () => {
        if (at <= 0) {
          paint();
          return;
        }
        video.addEventListener('seeked', () => paint(), { once: true });
        try {
          video.currentTime = at;
        } catch {
          paint();
        }
      };
      const played = video.play();
      if (played && typeof played.then === 'function') played.then(() => { video.pause(); seek(); }).catch(seek);
      else seek();
    });
    if (typeof source === 'string') {
      video.crossOrigin = 'anonymous';
      video.src = source;
    } else {
      objectUrl = URL.createObjectURL(source);
      video.src = objectUrl;
    }
  });
}
