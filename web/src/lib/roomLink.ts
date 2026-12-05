const ALPHABET = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

export interface RoomLink {
  code: string;
  /** `/abrir/<codigo>` tenta o aplicativo antes do formulário. */
  openApp: boolean;
}

/** Código de sala, sem I/1/O/0. Traço e espaço saem. */
export function normalizeRoomCode(raw: string): string | null {
  const code = raw.replace(/[-\s]/g, '').toUpperCase();
  return ALPHABET.test(code) ? code : null;
}

/**
 * Código na URL do site: `/ABC234`, `/abrir/ABC234` ou `?sala=ABC234`.
 * Devolve null quando o caminho não é uma sala.
 */
export function roomCodeFromLocation(pathname: string, search: string): RoomLink | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const fromQuery = params.get('sala') || params.get('code');
  if (fromQuery) {
    const code = normalizeRoomCode(fromQuery);
    if (code) return { code, openApp: false };
  }
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 2 && parts[0].toLowerCase() === 'abrir') {
    const code = normalizeRoomCode(parts[1]);
    if (code) return { code, openApp: true };
  }
  if (parts.length === 1) {
    const code = normalizeRoomCode(parts[0]);
    if (code) return { code, openApp: false };
  }
  return null;
}

/** `telinha://sala/<CODIGO>`. O código ignora maiúsculas; parâmetros extras são ignorados. */
export function roomTargetFromDesktopUrl(raw: string): { code: string } | null {
  const text = raw.trim().replace(/^"|"$/g, '');
  const lower = text.toLowerCase();
  const body = lower.startsWith('telinha://')
    ? lower.slice('telinha://'.length)
    : lower.startsWith('telinha:')
      ? lower.slice('telinha:'.length)
      : null;
  if (body == null) return null;
  let rest = body.replace(/^\/+/, '');
  if (rest.startsWith('sala/')) rest = rest.slice('sala/'.length);
  else if (rest.startsWith('sala')) rest = rest.slice('sala'.length);
  else return null;
  rest = rest.replace(/^\/+/, '');
  const code = normalizeRoomCode((rest.split(/[/?#& ]/)[0] ?? ''));
  if (!code) return null;
  return { code };
}

export function desktopRoomUrl(code: string): string {
  return `telinha://sala/${code}`;
}

export function browserRoomUrl(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/${code}`;
}

/**
 * Texto colado no campo de código: link do site, `telinha://` ou o código solto.
 * Acha o link mesmo no meio de uma mensagem ("Entra aí: https://…").
 */
export function codeFromPastedText(raw: string): string | null {
  const text = raw.trim();
  const desktop = text.match(/telinha:\S+/i);
  if (desktop) {
    const target = roomTargetFromDesktopUrl(desktop[0]);
    if (target) return target.code;
  }
  const web = text.match(/https?:\/\/\S+/i);
  if (web) {
    try {
      const url = new URL(web[0]);
      const link = roomCodeFromLocation(url.pathname, url.search);
      if (link) return link.code;
    } catch {
      // Link quebrado: tenta como código solto.
    }
  }
  return normalizeRoomCode(text);
}
