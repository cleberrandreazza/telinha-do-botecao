// ── Links no texto do chat ──────────────────────────────

/** Captura http(s) sem incluir pontuação comum ao final. */
export const CHAT_URL_PATTERN = /https?:\/\/[^\s<>"]+/gi;

export type ChatTextPart =
  | { kind: 'text'; value: string }
  | { kind: 'url'; value: string; href: string };

export function stripTrailingUrlPunctuation(url: string): string {
  return url.replace(/[.,;:!?)}\]]+$/u, '');
}

export function splitChatTextParts(text: string): ChatTextPart[] {
  if (!text) return [];
  const parts: ChatTextPart[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(CHAT_URL_PATTERN)) {
    const raw = match[0] ?? '';
    const index = match.index ?? 0;
    if (index > lastIndex) {
      parts.push({ kind: 'text', value: text.slice(lastIndex, index) });
    }
    const href = stripTrailingUrlPunctuation(raw);
    parts.push({ kind: 'url', value: raw, href });
    lastIndex = index + raw.length;
  }
  if (lastIndex < text.length) {
    parts.push({ kind: 'text', value: text.slice(lastIndex) });
  }
  return parts.length ? parts : [{ kind: 'text', value: text }];
}

export function firstHttpUrl(text: string): string | null {
  const match = text.match(CHAT_URL_PATTERN);
  if (!match?.[0]) return null;
  return stripTrailingUrlPunctuation(match[0]);
}