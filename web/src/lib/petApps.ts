/** Apps que o Pet pode acompanhar. Os comuns têm nome próprio; o resto só aparece em "Mostrar todos". */
const COMMON_APPS: Record<string, string> = {
  'discord.exe': 'Discord',
  'discordptb.exe': 'Discord PTB',
  'discordcanary.exe': 'Discord Canary',
  'vesktop.exe': 'Vesktop',
  'brave.exe': 'Brave',
  'chrome.exe': 'Google Chrome',
  'msedge.exe': 'Microsoft Edge',
  'firefox.exe': 'Firefox',
  'opera.exe': 'Opera',
  'vivaldi.exe': 'Vivaldi',
  'zen.exe': 'Zen Browser',
  'arc.exe': 'Arc',
  'whatsapp.exe': 'WhatsApp',
  'whatsapp.root.exe': 'WhatsApp',
  'telegram.exe': 'Telegram',
  'slack.exe': 'Slack',
  'ms-teams.exe': 'Microsoft Teams',
  'zoom.exe': 'Zoom',
  'spotify.exe': 'Spotify',
  'vlc.exe': 'VLC',
  'obs64.exe': 'OBS Studio',
  'code.exe': 'VS Code',
  'notion.exe': 'Notion',
  'winword.exe': 'Word',
  'excel.exe': 'Excel',
  'powerpnt.exe': 'PowerPoint',
};

export const DEFAULT_PET_APP = 'discord.exe';

export interface PetAppOption {
  /** Nome do executável em minúsculas. */
  id: string;
  label: string;
}

export function petAppLabel(id: string): string {
  const known = COMMON_APPS[id];
  if (known) return known;
  const name = id.replace(/\.exe$/, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Um item por app, não por janela. O Discord e o app escolhido ficam na lista mesmo fechados. */
export function petAppOptions(
  openApps: readonly string[],
  selected: string,
  showAll: boolean,
): PetAppOption[] {
  const ids = new Set([DEFAULT_PET_APP, selected]);
  for (const appName of openApps) {
    const id = appName.trim().toLowerCase();
    if (id && (showAll || id in COMMON_APPS)) ids.add(id);
  }
  return [...ids]
    .map((id) => ({ id, label: petAppLabel(id) }))
    .sort((a, b) => Number(b.id === DEFAULT_PET_APP) - Number(a.id === DEFAULT_PET_APP) || a.label.localeCompare(b.label));
}

/** Versões antigas guardavam o título da janela ("#geral | Sala - Discord"): o app é o último trecho. */
export function petAppFromTitle(title: unknown): string | null {
  if (typeof title !== 'string') return null;
  const name = title.split(' - ').pop()!.trim().toLowerCase();
  return Object.keys(COMMON_APPS).find((id) => COMMON_APPS[id].toLowerCase() === name) ?? null;
}
