/**
 * Temas do Telinha. Cada tema é um conjunto de variáveis CSS `--c-<token>` ("R G B") que o
 * tailwind.config.js lê como `rgb(var(--c-<token>) / <alpha-value>)`. O tema "Escuro" é o
 * padrão do index.css e não escreve nada; os outros só sobrescrevem o que muda.
 */

export type ThemeId =
  | 'light' | 'dark' | 'darker' | 'black'
  | 'ember' | 'amber' | 'ocean' | 'grape' | 'forest' | 'dusk'
  | 'aleq' | 'doomed';

export type ThemeGroup = 'base' | 'color';

export interface ThemeDef {
  id: ThemeId;
  label: string;
  group: ThemeGroup;
  scheme: 'dark' | 'light';
  /** Valores "R G B" por token. Vazio = usa o padrão do index.css. */
  tokens: Record<string, string>;
}

/** Mesmos valores do `:root` do index.css (tema Escuro). */
export const DEFAULT_TOKENS: Record<string, string> = {
  'surface': '17 19 24', 'surface-dim': '17 19 24', 'surface-bright': '55 57 63', 'surface-tint': '78 222 163',
  'surface-variant': '51 53 58', 'surface-container-lowest': '12 14 19', 'surface-container-low': '26 27 33',
  'surface-container': '30 32 37', 'surface-container-high': '40 42 47', 'surface-container-highest': '51 53 58',
  'background': '12 14 19', 'primary': '78 222 163', 'primary-container': '16 185 129', 'primary-fixed': '111 251 190',
  'primary-fixed-dim': '78 222 163', 'on-primary': '0 56 36', 'on-primary-container': '0 66 43',
  'on-primary-fixed': '0 33 19', 'on-primary-fixed-variant': '0 82 54', 'inverse-primary': '0 108 73',
  'secondary': '79 219 200', 'secondary-container': '4 180 162', 'secondary-fixed': '113 248 228',
  'secondary-fixed-dim': '79 219 200', 'on-secondary': '0 55 49', 'on-secondary-container': '0 63 56',
  'on-secondary-fixed': '0 32 28', 'on-secondary-fixed-variant': '0 80 72', 'tertiary': '255 185 95',
  'tertiary-container': '226 145 0', 'tertiary-fixed': '255 221 184', 'tertiary-fixed-dim': '255 185 95',
  'on-tertiary': '71 42 0', 'on-tertiary-container': '82 50 0', 'on-tertiary-fixed': '42 23 0',
  'on-tertiary-fixed-variant': '101 62 0', 'on-surface': '226 226 233', 'on-surface-variant': '187 202 191',
  'on-background': '226 226 233', 'inverse-surface': '226 226 233', 'inverse-on-surface': '46 48 54',
  'outline': '134 148 138', 'outline-variant': '60 74 66', 'line': '39 42 55', 'line-soft': '31 34 46',
  'line-strong': '51 56 66', 'subtle': '148 163 184', 'placeholder': '100 116 139',
  'primary-container-hover': '52 211 153', 'surface-base': '12 14 19', 'surface-lowest': '10 12 16',
  'surface-card': '20 22 32', 'surface-card-hover': '26 29 43', 'surface-input': '16 18 26',
  'surface-border': '30 34 53', 'overlay': '255 255 255',
};

// ── Cor ──────────────────────────────────────────────────────────

type Rgb = [number, number, number];

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const sat = Math.min(1, Math.max(0, s / 100));
  const light = Math.min(1, Math.max(0, l / 100));
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

const triplet = (rgb: Rgb) => `${rgb[0]} ${rgb[1]} ${rgb[2]}`;
const hsl = (h: number, s: number, l: number) => triplet(hslToRgb(h, s, l));

export function parseTriplet(value: string): Rgb {
  const [r, g, b] = value.trim().split(/\s+/).map(Number);
  return [r, g, b];
}

export function luminance([r, g, b]: Rgb): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Razão de contraste WCAG entre dois "R G B". */
export function contrast(a: string, b: string): number {
  const la = luminance(parseTriplet(a));
  const lb = luminance(parseTriplet(b));
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// ── Construtores ─────────────────────────────────────────────────

interface DarkSpec {
  /** Matiz e saturação do fundo. */
  h: number;
  s: number;
  /** Luminosidades (%) de: lowest, background, surface, low, container, high, highest, bright. */
  levels: [number, number, number, number, number, number, number, number];
  /** Matiz do destaque. */
  accentH: number;
  accentS?: number;
  /** Sobrescritas finais (ex.: cores de apoio próprias do tema). */
  extra?: Record<string, string>;
}

function accentTokens(ah: number, as: number, scheme: 'dark' | 'light'): Record<string, string> {
  if (scheme === 'dark') {
    const onPrimary = hsl(ah, 100, 9);
    // O botão primário usa texto escuro: sobe a luminosidade até dar pelo menos 5:1.
    let l = 44;
    while (l < 70 && contrast(onPrimary, hsl(ah, as, l)) < 5) l += 1;
    return {
      'primary': hsl(ah, Math.min(100, as + 4), 68),
      'primary-fixed-dim': hsl(ah, Math.min(100, as + 4), 68),
      'primary-fixed': hsl(ah, 90, 80),
      'primary-container': hsl(ah, as, l),
      'primary-container-hover': hsl(ah, as, Math.min(75, l + 8)),
      'on-primary': onPrimary,
      'on-primary-container': hsl(ah, 100, 12),
      'on-primary-fixed': hsl(ah, 100, 7),
      'on-primary-fixed-variant': hsl(ah, 100, 18),
      'inverse-primary': hsl(ah, 100, 24),
      'surface-tint': hsl(ah, Math.min(100, as + 4), 68),
    };
  }
  // Claro: botão com texto branco; escurece o fundo do botão até dar 5:1.
  const white = '255 255 255';
  let l = 40;
  while (l > 18 && contrast(white, hsl(ah, as, l)) < 5) l -= 1;
  return {
    'primary': hsl(ah, as, Math.max(18, l - 4)),
    'primary-fixed-dim': hsl(ah, as, Math.max(18, l - 4)),
    'primary-fixed': hsl(ah, as - 10, 36),
    'primary-container': hsl(ah, as, l),
    'primary-container-hover': hsl(ah, as, Math.max(16, l - 5)),
    'on-primary': white,
    'on-primary-container': hsl(ah, 100, 97),
    'on-primary-fixed': white,
    'on-primary-fixed-variant': hsl(ah, 100, 96),
    'inverse-primary': hsl(ah, 70, 62),
    'surface-tint': hsl(ah, as, Math.max(18, l - 4)),
  };
}

function darkTokens(spec: DarkSpec): Record<string, string> {
  const { h, s, levels, accentH, accentS = 72, extra = {} } = spec;
  const [lowest, bg, surface, low, container, high, highest, bright] = levels;
  // Fundo sem matiz (s = 0): textos e knob ficam neutros, senão o matiz 0 vira rosado.
  const ts = (value: number) => (s === 0 ? 0 : value);
  const tokens: Record<string, string> = {
    'surface-container-lowest': hsl(h, s, lowest),
    'background': hsl(h, s, bg),
    'surface': hsl(h, s, surface),
    'surface-dim': hsl(h, s, surface),
    'surface-container-low': hsl(h, s, low),
    'surface-container': hsl(h, s, container),
    'surface-container-high': hsl(h, s, high),
    'surface-container-highest': hsl(h, s, highest),
    'surface-variant': hsl(h, s, highest),
    'surface-bright': hsl(h, s, bright),
    'on-surface': hsl(h, ts(12), 90),
    'on-background': hsl(h, ts(12), 90),
    'inverse-surface': hsl(h, ts(12), 90),
    'inverse-on-surface': hsl(h, s, 19),
    'on-surface-variant': hsl(h, ts(14), 79),
    'outline': hsl(h, ts(10), 58),
    'outline-variant': hsl(h, Math.round(s * 0.8), 27),
    'line': hsl(h, s, Math.round(bg + 11)),
    'line-soft': hsl(h, s, Math.round(bg + 7)),
    'line-strong': hsl(h, s, Math.round(bg + 17)),
    'subtle': hsl(h, ts(15), 72),
    'placeholder': hsl(h, ts(10), 54),
    'surface-base': hsl(h, s, bg),
    'surface-lowest': hsl(h, s, Math.max(0, lowest - 1)),
    'surface-card': hsl(h, s, Math.round(bg + 5)),
    'surface-card-hover': hsl(h, s, Math.round(bg + 9)),
    'surface-input': hsl(h, s, Math.round(bg + 2)),
    'surface-border': hsl(h, s, Math.round(bg + 9)),
    'overlay': '255 255 255',
  };
  return { ...tokens, ...accentTokens(accentH, accentS, 'dark'), ...extra };
}

function lightTokens(): Record<string, string> {
  const h = 220;
  const tokens: Record<string, string> = {
    'surface-container-lowest': hsl(h, 25, 100),
    'background': hsl(h, 22, 96),
    'surface': hsl(h, 22, 98),
    'surface-dim': hsl(h, 18, 92),
    'surface-container-low': hsl(h, 22, 97),
    'surface-container': hsl(h, 20, 94),
    'surface-container-high': hsl(h, 18, 91),
    'surface-container-highest': hsl(h, 16, 88),
    'surface-variant': hsl(h, 16, 88),
    'surface-bright': hsl(h, 25, 100),
    'on-surface': hsl(h, 28, 12),
    'on-background': hsl(h, 28, 12),
    'inverse-surface': hsl(h, 20, 20),
    'inverse-on-surface': hsl(h, 20, 95),
    'on-surface-variant': hsl(h, 14, 30),
    'outline': hsl(h, 10, 44),
    'outline-variant': hsl(h, 14, 78),
    'line': hsl(h, 16, 86),
    'line-soft': hsl(h, 16, 90),
    'line-strong': hsl(h, 14, 78),
    'subtle': hsl(h, 14, 36),
    'placeholder': hsl(h, 10, 44),
    'surface-base': hsl(h, 22, 96),
    'surface-lowest': hsl(h, 25, 100),
    'surface-card': hsl(h, 25, 100),
    'surface-card-hover': hsl(h, 22, 97),
    'surface-input': hsl(h, 25, 100),
    'surface-border': hsl(h, 16, 86),
    'overlay': '0 0 0',
    // Cores de apoio escurecidas para ler sobre fundo claro.
    'secondary': hsl(172, 90, 24),
    'secondary-fixed': hsl(172, 80, 32),
    'secondary-fixed-dim': hsl(172, 80, 28),
    'secondary-container': hsl(172, 90, 28),
    'on-secondary': '255 255 255',
    'tertiary': hsl(32, 95, 30),
    'tertiary-fixed': hsl(36, 90, 36),
    'tertiary-fixed-dim': hsl(32, 90, 32),
    'tertiary-container': hsl(32, 95, 34),
    'on-tertiary': '255 255 255',
  };
  return { ...tokens, ...accentTokens(160, 84, 'light') };
}

function doomedTokens(): Record<string, string> {
  const h = 340;
  return {
    'surface-container-lowest': hsl(h, 30, 100),
    'background': hsl(h, 100, 91),
    'surface': hsl(h, 45, 99),
    'surface-dim': hsl(h, 70, 88),
    'surface-container-low': hsl(h, 40, 98),
    'surface-container': hsl(h, 55, 96),
    'surface-container-high': hsl(h, 70, 93),
    'surface-container-highest': hsl(h, 80, 90),
    'surface-variant': hsl(h, 80, 90),
    'surface-bright': hsl(h, 30, 100),
    'on-surface': hsl(h, 25, 8),
    'on-background': hsl(h, 25, 8),
    'inverse-surface': hsl(h, 25, 14),
    'inverse-on-surface': hsl(h, 40, 96),
    'on-surface-variant': hsl(h, 16, 22),
    'outline': hsl(h, 12, 34),
    'outline-variant': hsl(h, 40, 70),
    'line': hsl(h, 38, 76),
    'line-soft': hsl(h, 45, 84),
    'line-strong': hsl(h, 20, 30),
    'subtle': hsl(h, 14, 30),
    'placeholder': hsl(h, 10, 40),
    'surface-base': hsl(h, 100, 91),
    'surface-lowest': hsl(h, 30, 100),
    'surface-card': hsl(h, 30, 100),
    'surface-card-hover': hsl(h, 60, 98),
    'surface-input': hsl(h, 30, 100),
    'surface-border': hsl(h, 38, 76),
    'overlay': '0 0 0',
    // Rosa médio nos botões (texto branco, 4.5:1); links usam um rosa um pouco mais fundo.
    'primary': hsl(h, 78, 36),
    'primary-fixed': hsl(h, 95, 86),
    'primary-fixed-dim': hsl(h, 80, 70),
    'primary-container': hsl(h, 84, 45),
    'primary-container-hover': hsl(h, 84, 39),
    'on-primary': '255 255 255',
    'on-primary-container': '255 255 255',
    'on-primary-fixed': hsl(h, 45, 8),
    'on-primary-fixed-variant': hsl(h, 60, 22),
    'inverse-primary': hsl(h, 90, 72),
    'surface-tint': hsl(h, 78, 36),
    // Vermelho do laço.
    'secondary': hsl(350, 80, 38),
    'secondary-fixed': hsl(350, 85, 90),
    'secondary-fixed-dim': hsl(350, 80, 60),
    'secondary-container': hsl(350, 82, 46),
    'on-secondary': '255 255 255',
    'on-secondary-container': '255 255 255',
    'on-secondary-fixed': hsl(350, 80, 14),
    'on-secondary-fixed-variant': hsl(350, 80, 28),
    // Toque de amarelo.
    'tertiary': hsl(38, 95, 26),
    'tertiary-fixed': hsl(46, 100, 80),
    'tertiary-fixed-dim': hsl(46, 100, 66),
    'tertiary-container': hsl(46, 100, 60),
    'on-tertiary': '255 255 255',
    'on-tertiary-container': hsl(40, 100, 9),
    'on-tertiary-fixed': hsl(40, 100, 9),
    'on-tertiary-fixed-variant': hsl(40, 100, 20),
  };
}

const LEVELS = {
  darker: [2, 3, 5, 7, 9, 12, 16, 19],
  black: [0, 0, 2, 4, 6, 10, 14, 17],
  tint: [4.5, 6, 8, 10.5, 12.5, 16, 20, 23],
  graphite: [3, 5, 8, 11, 14, 18, 22, 26],
  berry: [7, 9, 11.5, 14, 16.5, 20.5, 25, 29],
} satisfies Record<string, DarkSpec['levels']>;

export const THEMES: ThemeDef[] = [
  { id: 'light', label: 'Claro', group: 'base', scheme: 'light', tokens: lightTokens() },
  { id: 'dark', label: 'Escuro', group: 'base', scheme: 'dark', tokens: {} },
  { id: 'darker', label: 'Mais escuro', group: 'base', scheme: 'dark',
    tokens: darkTokens({ h: 224, s: 22, levels: LEVELS.darker, accentH: 160, accentS: 78 }) },
  { id: 'black', label: 'Preto', group: 'base', scheme: 'dark',
    tokens: darkTokens({ h: 0, s: 0, levels: LEVELS.black, accentH: 160, accentS: 78 }) },
  { id: 'ember', label: 'Brasa', group: 'color', scheme: 'dark',
    tokens: darkTokens({ h: 352, s: 26, levels: LEVELS.tint, accentH: 352, accentS: 78 }) },
  { id: 'amber', label: 'Âmbar', group: 'color', scheme: 'dark',
    tokens: darkTokens({ h: 28, s: 26, levels: LEVELS.tint, accentH: 38, accentS: 90 }) },
  { id: 'ocean', label: 'Oceano', group: 'color', scheme: 'dark',
    tokens: darkTokens({ h: 208, s: 34, levels: LEVELS.tint, accentH: 198, accentS: 82 }) },
  { id: 'grape', label: 'Uva', group: 'color', scheme: 'dark',
    tokens: darkTokens({ h: 268, s: 28, levels: LEVELS.tint, accentH: 270, accentS: 80 }) },
  { id: 'forest', label: 'Floresta', group: 'color', scheme: 'dark',
    tokens: darkTokens({ h: 150, s: 26, levels: LEVELS.tint, accentH: 142, accentS: 62 }) },
  { id: 'dusk', label: 'Crepúsculo', group: 'color', scheme: 'dark',
    tokens: darkTokens({ h: 285, s: 30, levels: LEVELS.tint, accentH: 22, accentS: 88 }) },
  // Aleq: preto e cinza neutros, laranja como destaque.
  { id: 'aleq', label: 'Aleq', group: 'color', scheme: 'dark',
    tokens: darkTokens({
      h: 0, s: 0, levels: LEVELS.graphite, accentH: 24, accentS: 96,
      extra: {
        'secondary': hsl(24, 12, 74), 'secondary-fixed': hsl(24, 12, 82), 'secondary-fixed-dim': hsl(24, 12, 74),
        'secondary-container': hsl(24, 8, 34), 'on-secondary': hsl(24, 20, 10),
        'on-secondary-container': hsl(24, 30, 94), 'on-secondary-fixed': hsl(24, 20, 8),
        'on-secondary-fixed-variant': hsl(24, 20, 20),
      },
    }) },
  // Doomed: tema CLARO. Rosa-pastel de fundo, superfícies brancas, rosa médio de destaque,
  // contornos e texto quase pretos, vermelho do laço e um toque de amarelo. Só a paleta.
  { id: 'doomed', label: 'Doomed', group: 'color', scheme: 'light', tokens: doomedTokens() },
];

export function getTheme(id: string): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES[1];
}

/** Tokens completos do tema: o padrão com as sobrescritas dele por cima. */
export function resolveTokens(id: string): Record<string, string> {
  return { ...DEFAULT_TOKENS, ...getTheme(id).tokens };
}

/** Pré-visualização do swatch: base é cor lisa; os de cor vão do fundo ao destaque. */
export function swatchBackground(id: string): string {
  const tokens = resolveTokens(id);
  const rgb = (name: string) => `rgb(${tokens[name].split(' ').join(',')})`;
  const theme = getTheme(id);
  if (theme.group === 'base') return rgb('surface-container');
  return `linear-gradient(135deg, ${rgb('surface-container-high')} 0%, ${rgb('primary-container')} 100%)`;
}

// ── Preferência salva ────────────────────────────────────────────

export interface ThemePreference {
  /** Segue o claro/escuro do sistema. */
  followSystem: boolean;
  /** Tema escolhido (vale quando não segue o sistema). */
  id: ThemeId;
}

export const THEME_KEY = 'botecao-theme';
export const DEFAULT_THEME_PREFERENCE: ThemePreference = { followSystem: false, id: 'dark' };

export function normalizeThemePreference(raw: unknown): ThemePreference {
  const source = raw && typeof raw === 'object' ? (raw as Partial<ThemePreference>) : {};
  const known = typeof source.id === 'string' && THEMES.some((t) => t.id === source.id);
  return {
    followSystem: source.followSystem === true,
    id: known ? (source.id as ThemeId) : DEFAULT_THEME_PREFERENCE.id,
  };
}

export function loadThemePreference(storage: Pick<Storage, 'getItem'> | null = safeStorage()): ThemePreference {
  try {
    const raw = storage?.getItem(THEME_KEY);
    return raw ? normalizeThemePreference(JSON.parse(raw)) : { ...DEFAULT_THEME_PREFERENCE };
  } catch {
    return { ...DEFAULT_THEME_PREFERENCE };
  }
}

export function saveThemePreference(pref: ThemePreference, storage: Pick<Storage, 'setItem'> | null = safeStorage()) {
  try {
    storage?.setItem(THEME_KEY, JSON.stringify(normalizeThemePreference(pref)));
  } catch {
    // sem armazenamento: o tema vale só nesta sessão
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Tema que de fato vale: o do sistema (Claro/Escuro) ou o escolhido. */
export function effectiveThemeId(pref: ThemePreference, systemPrefersLight: boolean): ThemeId {
  return pref.followSystem ? (systemPrefersLight ? 'light' : 'dark') : pref.id;
}

// ── Aplicação no documento ───────────────────────────────────────

function systemPrefersLight(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches;
  } catch {
    return false;
  }
}

/** Escreve as variáveis do tema na raiz. Com `animate`, as cores fazem uma transição curta. */
export function applyTheme(id: ThemeId, options: { animate?: boolean } = {}): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const theme = getTheme(id);
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (options.animate && !reduce) {
    root.classList.add('theme-fade');
    window.setTimeout(() => root.classList.remove('theme-fade'), 380);
  }
  for (const name of Object.keys(DEFAULT_TOKENS)) {
    const value = theme.tokens[name];
    if (value) root.style.setProperty(`--c-${name}`, value);
    else root.style.removeProperty(`--c-${name}`);
  }
  root.dataset.theme = theme.id;
  root.style.colorScheme = theme.scheme;
  const bg = resolveTokens(id)['background'].split(' ').join(',');
  root.style.backgroundColor = `rgb(${bg})`;
  document.body?.style.setProperty('background-color', `rgb(${bg})`);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', `rgb(${bg})`);
}

/** Aplica a preferência salva (chame antes de montar o React, para não piscar). */
export function applyStoredTheme(): ThemePreference {
  const pref = loadThemePreference();
  applyTheme(effectiveThemeId(pref, systemPrefersLight()));
  return pref;
}

/** Com "seguir o sistema" ligado, acompanha a troca de claro/escuro do sistema. */
export function watchSystemTheme(getPref: () => ThemePreference): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const query = window.matchMedia('(prefers-color-scheme: light)');
  const onChange = () => {
    const pref = getPref();
    if (pref.followSystem) applyTheme(effectiveThemeId(pref, query.matches), { animate: true });
  };
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
