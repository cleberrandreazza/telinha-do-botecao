import type { DeviceFeature, DeviceSupport } from './deviceSupport.ts';

/**
 * Índice das Configurações: seções do menu lateral e o que cada opção chama, para a busca.
 * `anchor` é o `data-setting` do elemento que recebe o foco e o destaque.
 */
export type SectionId = 'profile' | 'stream' | 'voice' | 'video' | 'sounds' | 'appearance' | 'pet' | 'integrations' | 'party' | 'app' | 'diagnostics' | 'report';

export interface SectionDef {
  id: SectionId;
  label: string;
  icon: string;
  /** Subtítulo curto no topo da seção. */
  description: string;
  /** Só no app desktop. */
  desktopOnly?: boolean;
  /** Some quando o navegador não oferece o recurso. */
  needs?: DeviceFeature;
}

export const SECTIONS: SectionDef[] = [
  { id: 'profile', label: 'Perfil', icon: 'badge', description: 'Como os outros veem você na sala.' },
  { id: 'stream', label: 'Transmissão', icon: 'screen_share', description: 'Qualidade e áudio de quem transmite a tela.', needs: 'screen' },
  { id: 'voice', label: 'Voz e áudio', icon: 'mic', description: 'Microfone, saída, sensibilidade e Push-to-Talk.' },
  { id: 'video', label: 'Vídeo e webcam', icon: 'videocam', description: 'Câmera usada na sala e ajustes da imagem.', needs: 'camera' },
  { id: 'sounds', label: 'Sons', icon: 'volume_up', description: 'Avisos sonoros de eventos da sala.' },
  { id: 'appearance', label: 'Aparência', icon: 'tune', description: 'Tema e cores do app.' },
  { id: 'pet', label: 'Pet', icon: 'pets', description: 'Personalização, posição e visibilidade do Pet.', desktopOnly: true },
  { id: 'integrations', label: 'Integrações', icon: 'link', description: 'Conta e atividade no Discord.', desktopOnly: true },
  { id: 'party', label: 'Watch party', icon: 'theaters', description: 'Plugins de catálogo para escolher filmes.' },
  { id: 'app', label: 'Aplicativo', icon: 'settings', description: 'Inicialização com o Windows e bandeja.', desktopOnly: true },
  { id: 'diagnostics', label: 'Diagnóstico', icon: 'activity', description: 'Controlar a coleta local e exportar os diagnósticos.' },
  { id: 'report', label: 'Reportar problema', icon: 'warning', description: 'Relate um problema ou crie uma issue manualmente.' },
];

export interface SettingItem {
  anchor: string;
  section: SectionId;
  title: string;
  /** Texto de apoio e sinônimos que a busca também encontra. */
  keywords: string;
  /** Só no app desktop. */
  desktopOnly?: boolean;
  /** Some quando o navegador não oferece o recurso. */
  needs?: DeviceFeature;
}

export const SETTING_ITEMS: SettingItem[] = [
  { anchor: 'display-name', section: 'profile', title: 'Nome de exibição', keywords: 'apelido nome nickname' },
  { anchor: 'avatar', section: 'profile', title: 'Foto de perfil', keywords: 'avatar imagem foto' },
  { anchor: 'resolution', section: 'stream', title: 'Resolução da transmissão', keywords: '720p 1080p 1440p qualidade tela', needs: 'screen' },
  { anchor: 'fps', section: 'stream', title: 'Taxa de quadros da transmissão', keywords: 'fps 30 60 quadros por segundo', needs: 'screen' },
  { anchor: 'audio-mode', section: 'stream', title: 'Áudio da transmissão', keywords: 'som do jogo sistema janela separado', desktopOnly: true, needs: 'screen' },
  { anchor: 'devices', section: 'voice', title: 'Microfone e saída de áudio', keywords: 'dispositivo entrada saída fone caixa de som alto-falante', needs: 'mic' },
  { anchor: 'volumes', section: 'voice', title: 'Volume de entrada e de saída', keywords: 'volume microfone ganho' },
  { anchor: 'mic-test', section: 'voice', title: 'Testar microfone e sensibilidade', keywords: 'medidor nível limite automático ruído gate', needs: 'mic' },
  { anchor: 'input-profile', section: 'voice', title: 'Perfil de entrada', keywords: 'isolamento de ruído estúdio personalizado cancelamento de eco ganho automático supressão', needs: 'mic' },
  { anchor: 'ptt', section: 'voice', title: 'Push to Talk', keywords: 'atalho tecla falar apertar para falar ptt', needs: 'keyboard' },
  { anchor: 'voice-advanced', section: 'voice', title: 'Configurações avançadas de voz', keywords: 'atenuação reduzir volume outros falando aviso sem áudio' },
  { anchor: 'webcam', section: 'video', title: 'Câmera e prévia', keywords: 'webcam camera dispositivo testar prévia', needs: 'camera' },
  { anchor: 'webcam', section: 'video', title: 'Resolução e quadros da câmera', keywords: 'camera webcam 360p 720p 1080p 15 30 fps', needs: 'camera' },
  { anchor: 'webcam', section: 'video', title: 'Espelhar minha câmera', keywords: 'camera webcam espelho invertida prévia', needs: 'camera' },
  { anchor: 'webcam', section: 'video', title: 'Brilho, contraste, zoom e foco', keywords: 'camera webcam ajustes imagem foco automático', needs: 'camera' },
  { anchor: 'event-sounds', section: 'sounds', title: 'Sons de eventos', keywords: 'bipes entrar sair mensagem avisos' },
  { anchor: 'event-sounds', section: 'sounds', title: 'Volume de cada som', keywords: 'volume por evento entrada saída transmissão mensagem' },
  { anchor: 'theme', section: 'appearance', title: 'Tema', keywords: 'claro escuro preto cores gradiente paleta' },
  { anchor: 'theme', section: 'appearance', title: 'Seguir o sistema', keywords: 'automático claro escuro windows' },
  { anchor: 'sidebar-expanded', section: 'appearance', title: 'Barra lateral expandida', keywords: 'lateral sidebar pessoas eventos antiga expandir menu recolher' },
  { anchor: 'titlebar', section: 'appearance', title: 'Barra da janela', keywords: 'barra de tarefas titulo janela nativa windows controles minimizar fechar', desktopOnly: true },
  { anchor: 'pet-visible', section: 'pet', title: 'Exibir Pet na tela', keywords: 'mascote pet janela flutuante bandeja' },
  { anchor: 'pet-skin', section: 'pet', title: 'Estilo do Pet', keywords: 'skin pixel art retro minimalista svg' },
  { anchor: 'pet-skin', section: 'pet', title: 'Escolher ou adicionar Pet', keywords: 'mascote personalizado importar imagem png webp próprio' },
  { anchor: 'pet-behavior', section: 'pet', title: 'Posição do Pet', keywords: 'ancorar discord janela monitor topo desktop' },
  { anchor: 'discord-account', section: 'integrations', title: 'Conta do Discord', keywords: 'conectar desconectar login sair vincular' },
  { anchor: 'discord-follow', section: 'integrations', title: 'Seguir o Discord', keywords: 'modo canal de voz sala automático acompanhar call sincronizar telinha' },
  { anchor: 'discord-hide', section: 'integrations', title: 'Ocultar atividade no Discord', keywords: 'status presença rich presence código', desktopOnly: true },
  { anchor: 'party-torrents', section: 'party', title: 'Pasta dos torrents', keywords: 'download salvar pasta abrir limpar cache manter apagar torrent', },
  { anchor: 'party-plugins', section: 'party', title: 'Plugins do Watch party', keywords: 'catálogo filmes instalar remover manifest addon stremio language region', },
  { anchor: 'autostart', section: 'app', title: 'Iniciar com o Windows', keywords: 'bandeja tray inicialização minimizado logon', desktopOnly: true },
  { anchor: 'relay-share', section: 'app', title: 'Ajudar a repassar as lives', keywords: 'relay upload internet p2p retransmitir banda', desktopOnly: true },
  { anchor: 'close-to-tray', section: 'app', title: 'Minimizar para a bandeja ao fechar', keywords: 'bandeja tray fechar x esconder janela', desktopOnly: true },
  { anchor: 'diagnostics-recording', section: 'diagnostics', title: 'Coleta de registros', keywords: 'ativar desativar gravar coletar logs diagnóstico automático' },
  { anchor: 'export-logs', section: 'diagnostics', title: 'Exportar logs ZIP', keywords: 'diagnóstico relatório zip json transmissão conexão webrtc fps bitrate áudio rede' },
  { anchor: 'delete-logs', section: 'diagnostics', title: 'Apagar registros', keywords: 'diagnóstico apagar limpar excluir deletar registros logs' },
  { anchor: 'report-problem', section: 'report', title: 'Reportar um problema', keywords: 'bug erro relatar problema issue github diagnóstico' },
  { anchor: 'report-manual', section: 'report', title: 'Criar issue manualmente', keywords: 'sugestão melhoria feedback bug issue github manual' },
];

/** Partes do app que ainda não existem no Linux. */
const MISSING_ON_LINUX = new Set(['pet', 'app']);

export function forLinux<T extends { id?: string; section?: string; anchor?: string }>(entries: T[], linux: boolean): T[] {
  if (!linux) return entries;
  return entries.filter((entry) => !MISSING_ON_LINUX.has(entry.id ?? entry.section ?? '') && entry.anchor !== 'titlebar');
}

/** O que aparece nesta plataforma: na web, sem o que é só do app; com `support`, sem o que o navegador não oferece. */
export function forPlatform<T extends { desktopOnly?: boolean; needs?: DeviceFeature }>(entries: T[], desktop: boolean, support?: DeviceSupport): T[] {
  return entries.filter((entry) => (!entry.desktopOnly || desktop) && (desktop || !support || !entry.needs || support[entry.needs]));
}

export function normalizeSearch(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Itens que contêm todos os termos digitados (sem acento, sem diferença de maiúsculas). Título pesa mais. */
export function searchSettings(query: string, items: SettingItem[] = SETTING_ITEMS): SettingItem[] {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const scored: Array<{ item: SettingItem; score: number }> = [];
  for (const item of items) {
    const title = normalizeSearch(item.title);
    const all = `${title} ${normalizeSearch(item.keywords)} ${item.section}`;
    if (!terms.every((t) => all.includes(t))) continue;
    const score = terms.reduce((sum, t) => sum + (title.startsWith(t) ? 3 : title.includes(t) ? 2 : 1), 0);
    scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
}
