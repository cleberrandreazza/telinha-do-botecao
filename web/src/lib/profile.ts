// ── Perfil do usuário (persistido no localStorage) ──────

export interface UserProfile {
  nickname: string;
  avatarColor: string;
  avatarImage: string | null; // data URL 96×96
}

const STORAGE_KEY = 'telinha-profile';
export const AVATAR_PIXEL_SIZE = 96;
/** Tamanho máximo salvo no cliente (antes do envio ao servidor). */
export const AVATAR_STORAGE_MAX_BYTES = 25_000;
/** Limite aceito pelo servidor na sinalização. */
export const AVATAR_SIGNAL_MAX_BYTES = 32_000;

// Paleta de cores para avatares
const AVATAR_COLORS = [
  '#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c',
  '#3498db', '#9b59b6', '#e84393', '#fd79a8', '#6c5ce7',
  '#00cec9', '#ff7675', '#a29bfe', '#ffeaa7', '#55efc4',
];

/** Gera uma cor determinística a partir de uma string */
export function colorFromString(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

/** Extrai as iniciais de um nome (máx 2 letras) */
export function getInitials(name: string): string {
  if (!name.trim()) return '?';
  return name
    .trim()
    .split(/\s+/)
    .map(w => w[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
}

/** data:image JPEG ou WebP permitido na sala. */
export function isLocalAvatarDataUrl(value: string): boolean {
  return (
    value.startsWith('data:image/jpeg;base64,')
    || value.startsWith('data:image/webp;base64,')
  );
}

/** Normaliza avatar vindo do servidor ou do localStorage. */
export function peerAvatarSrc(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  if (value.length > AVATAR_SIGNAL_MAX_BYTES) return undefined;
  if (isLocalAvatarDataUrl(value)) return value;
  try {
    const url = new URL(value);
    const pathOk = url.pathname.startsWith('/avatars/') || url.pathname.startsWith('/embed/avatars/');
    if (url.protocol === 'https:' && url.hostname === 'cdn.discordapp.com' && pathOk) {
      return url.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Gera um avatar SVG como data URL */
export function generateAvatarSvg(nickname: string, color?: string): string {
  const initials = getInitials(nickname);
  const bgColor = color || colorFromString(nickname);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="32" fill="${bgColor}"/>
    <text x="32" y="33" text-anchor="middle" dominant-baseline="central" fill="white" font-family="system-ui,sans-serif" font-size="22" font-weight="600">${initials}</text>
  </svg>`;

  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Avatar placeholder para quem não tem nickname */
export function getPlaceholderAvatar(): string {
  return generateAvatarSvg('?', '#555555');
}

function drawCenterCrop(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  size: number,
) {
  const side = Math.min(img.width, img.height);
  const sx = (img.width - side) / 2;
  const sy = (img.height - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
}

function dataUrlByteLength(dataUrl: string): number {
  return new Blob([dataUrl]).size;
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  mime: 'image/webp' | 'image/jpeg',
  quality: number,
): string | null {
  try {
    const data = canvas.toDataURL(mime, quality);
    return data.length > 32 ? data : null;
  } catch {
    return null;
  }
}

/** Recorta ao centro 96×96, WebP com fallback JPEG (qualidade até caber em 25 KB). */
export function encodeAvatarFromFile(file: File): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = AVATAR_PIXEL_SIZE;
        canvas.height = AVATAR_PIXEL_SIZE;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        drawCenterCrop(ctx, img, AVATAR_PIXEL_SIZE);

        const tryExport = (mime: 'image/webp' | 'image/jpeg', startQ: number): string | null => {
          for (let q = startQ; q >= 0.35; q -= 0.08) {
            const data = encodeCanvas(canvas, mime, q);
            if (data && dataUrlByteLength(data) <= AVATAR_STORAGE_MAX_BYTES) return data;
          }
          return null;
        };

        const webp = tryExport('image/webp', 0.75);
        if (webp) {
          resolve(webp);
          return;
        }
        const jpeg = tryExport('image/jpeg', 0.75);
        resolve(jpeg);
      };
      img.onerror = () => reject(new Error('Imagem inválida'));
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error('Falha ao ler arquivo'));
    reader.readAsDataURL(file);
  });
}

/** @deprecated use `encodeAvatarFromFile` */
export function resizeImage(file: File): Promise<string> {
  return encodeAvatarFromFile(file).then((url) => url ?? '');
}

/** Carrega o perfil salvo */
export function loadProfile(): UserProfile | null {
  try {
    const data = localStorage.getItem(STORAGE_KEY);
    if (data) {
      const profile = JSON.parse(data) as UserProfile;
      if (profile.nickname) return profile;
    }
  } catch {
    // localStorage indisponível ou corrompido
  }
  return null;
}

/** Salva o perfil */
export function saveProfile(nickname: string, avatarImage?: string | null): UserProfile {
  const existing = loadProfile();
  let nextImage: string | null;
  if (avatarImage === undefined) {
    nextImage = existing?.avatarImage ?? null;
  } else if (avatarImage && !isLocalAvatarDataUrl(avatarImage)) {
    nextImage = existing?.avatarImage ?? null;
  } else {
    nextImage = avatarImage;
  }
  const profile: UserProfile = {
    nickname: nickname.trim(),
    avatarColor: colorFromString(nickname.trim()),
    avatarImage: nextImage,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // localStorage indisponível
  }
  return profile;
}

/** Remove o perfil */
export function clearProfile(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

/** Retorna a URL do avatar (foto > iniciais > placeholder) */
export function getAvatarUrl(profile: UserProfile | null, nickname?: string): string {
  if (profile?.avatarImage) return profile.avatarImage;
  const name = profile?.nickname || nickname || '';
  if (name.trim()) return generateAvatarSvg(name);
  return getPlaceholderAvatar();
}

/** Avatar local para join/create (omitir se inválido ou ausente). */
export function clientAvatarForSignaling(): string | undefined {
  const image = loadProfile()?.avatarImage;
  if (!image) return undefined;
  return peerAvatarSrc(image);
}