/**
 * Traduz mensagens técnicas para o texto que a pessoa vê.
 * O código interno pode continuar específico; a tela não mostra codec, rota ou stack.
 */

export interface FriendlyCopy {
  title: string;
  body: string;
  tone: 'warning' | 'error';
  /** O texto original foi trocado por uma frase pronta. */
  rewritten: boolean;
}

interface FriendlyRule {
  test: RegExp;
  title: string;
  body: string | ((match: RegExpExecArray) => string);
  tone: 'warning' | 'error';
}

const RULES: FriendlyRule[] = [
  {
    test: /Nenhuma fonte em MP4|não tem um arquivo que toque|nenhum complemento trouxe/i,
    title: 'Nenhuma fonte disponível',
    body: 'Este complemento não trouxe um vídeo que dê para tocar. Tente outro complemento ou outro título.',
    tone: 'error',
  },
  {
    test: /precisa do aplicativo|só abre no app desktop|só abre no aplicativo/i,
    title: 'Esta fonte precisa do aplicativo',
    body: 'Abra o título no app desktop para reproduzir, ou escolha outra fonte.',
    tone: 'error',
  },
  {
    test: /infoHash.*válido|URL HTTP\(S\).*infoHash|não trouxe.*(infoHash|torrent)/i,
    title: 'Esta fonte não pode ser usada',
    body: 'Ela não trouxe um arquivo ou link que dê para reproduzir. Escolha outra fonte.',
    tone: 'error',
  },
  {
    test: /sem espaço no disco: o arquivo tem ([\d,]+) GB e há ([\d,]+) GB livres/i,
    title: 'Este arquivo não cabe no seu computador',
    body: (match) => `Ele tem ${match[1]} GB e o disco tem ${match[2]} GB livres. Escolha uma fonte menor, libere espaço ou mude a pasta dos vídeos nas Configurações.`,
    tone: 'error',
  },
  {
    test: /os error 112|not enough space/i,
    title: 'Falta espaço no computador',
    body: 'Libere espaço no disco ou mude a pasta dos vídeos nas Configurações.',
    tone: 'error',
  },
  {
    test: /tempo esgotado ao inicializar o motor/i,
    title: 'Sem resposta da rede',
    body: 'Verifique sua internet e tente de novo.',
    tone: 'error',
  },
  {
    test: /tempo esgotado.*(torrent|BitTorrent)|metadados do torrent/i,
    title: 'Este vídeo não respondeu',
    body: 'Ninguém está enviando este arquivo agora. Escolha outra fonte ou tente mais tarde.',
    tone: 'error',
  },
  {
    test: /BitTorrent|torrent|infoHash/i,
    title: 'Não foi possível abrir esta fonte',
    body: 'Tente de novo ou escolha outra fonte.',
    tone: 'error',
  },
  {
    test: /formato não toca|H\.264|AAC|HEVC|x265|Prefira MP4|costumam não tocar|pode não tocar/i,
    title: 'Não foi possível reproduzir este vídeo',
    body: 'Este arquivo ou link não é compatível. Tente outro link ou arquivo MP4.',
    tone: 'error',
  },
  {
    test: /HLS é ao vivo|sincroniza HLS/i,
    title: 'Este vídeo é ao vivo',
    body: 'A sala só acompanha vídeos gravados.',
    tone: 'warning',
  },
  {
    test: /não reproduz HLS|abrir o HLS|buscar o HLS|codec desse/i,
    title: 'Não foi possível reproduzir este vídeo',
    body: 'Este arquivo ou link não é compatível. Tente outro link ou arquivo MP4.',
    tone: 'error',
  },
  {
    test: /CORS|m3u8/i,
    title: 'Não foi possível abrir o vídeo',
    body: 'O site do vídeo não deixa este app buscar o arquivo.',
    tone: 'error',
  },
  {
    test: /rede cortou|Failed to fetch|NetworkError|Load failed/i,
    title: 'A conexão caiu',
    body: 'Tente de novo em instantes.',
    tone: 'warning',
  },
  {
    test: /P2P|TURN|candidatos locais|WebRTC IP|Shields|rota P2P/i,
    title: 'A imagem não chegou',
    body: 'A conexão direta foi bloqueada. Atualize a página ou tente reconectar.',
    tone: 'warning',
  },
  {
    test: /Nenhuma imagem chegou/i,
    title: 'A imagem não chegou',
    body: 'Pode ser a conexão ou quem está transmitindo. Tente reconectar.',
    tone: 'warning',
  },
  {
    test: /decodificad|não apresentada|imagem não aparece/i,
    title: 'A imagem não apareceu',
    body: 'Peça para quem transmite parar e compartilhar de novo.',
    tone: 'warning',
  },
  {
    test: /VP9|transmissão nativa|modo compatível/i,
    title: 'A transmissão segue normalmente',
    body: 'A captura mais leve não pôde ser usada. A imagem continua no modo normal.',
    tone: 'warning',
  },
  {
    test: /ID do vídeo é inválido|link deste vídeo não parece válido/i,
    title: 'Não foi possível abrir este vídeo',
    body: 'O link não parece válido. Tente outro.',
    tone: 'error',
  },
  {
    test: /HTML5|player do YouTube|API oficial do YouTube|player do Vimeo|demorou para responder/i,
    title: 'O vídeo não abriu',
    body: 'Tente de novo em instantes.',
    tone: 'error',
  },
  {
    test: /removido|está privado|não está disponível/i,
    title: 'Este vídeo não está disponível',
    body: 'Ele foi removido ou está privado.',
    tone: 'error',
  },
  {
    test: /reprodução incorporada|não permite tocar aqui/i,
    title: 'Este vídeo não pode ser reproduzido aqui',
    body: 'Quem publicou não permite tocar dentro de outro site.',
    tone: 'error',
  },
  {
    test: /origem válida/i,
    title: 'O vídeo não abriu',
    body: 'Tente outro link.',
    tone: 'error',
  },
  {
    test: /pede senha|PasswordError/i,
    title: 'Este vídeo pede senha',
    body: 'Vídeos protegidos por senha não entram na sessão.',
    tone: 'warning',
  },
  {
    test: /NotAllowedError|play\(\) failed|reprodução bloqueada/i,
    title: 'O navegador bloqueou a reprodução',
    body: 'Toque na tela para continuar.',
    tone: 'warning',
  },
  {
    test: /conectar ao servidor|servidor está rodando/i,
    title: 'Sem conexão',
    body: 'Não foi possível entrar. Verifique sua internet e tente de novo.',
    tone: 'error',
  },
  {
    test: /compartilhar tela/i,
    title: 'Não foi possível compartilhar',
    body: 'Tente de novo ou escolha outra janela.',
    tone: 'error',
  },
  {
    test: /http\(s\)|usuário ou senha|rede local|não pode ser buscado/i,
    title: 'Este link não pode ser usado',
    body: 'Use um link público, começando com http ou https, sem senha no endereço.',
    tone: 'error',
  },
  {
    test: /manifest|schema|Stremio|addon não|não oferece o recurso|objeto meta|lista streams|lista metas/i,
    title: 'Não foi possível usar este complemento',
    body: 'O endereço não parece um complemento válido. Confira o link e tente de novo.',
    tone: 'error',
  },
  {
    test: /getUserMedia|DOMException|NotReadableError|Overconstrained/i,
    title: 'Não foi possível usar o dispositivo',
    body: 'Verifique a permissão do microfone ou da câmera e tente de novo.',
    tone: 'error',
  },
];

const TECHNICAL = /\b(CORS|codec|HLS|WebRTC|ICE|TURN|VP9|H\.264|AAC|m3u8|DOMException|TypeError|ReferenceError|NotAllowedError|getUserMedia)\b|^\s*at\s+\S+\s+\(/i;

export function friendlyCopy(raw: string): FriendlyCopy {
  const text = raw.replace(/\s+/g, ' ').trim();
  for (const rule of RULES) {
    const match = rule.test.exec(text);
    if (match) {
      return { title: rule.title, body: typeof rule.body === 'function' ? rule.body(match) : rule.body, tone: rule.tone, rewritten: true };
    }
  }
  if (!text || TECHNICAL.test(text) || text.length > 220) {
    return {
      title: 'Algo deu errado',
      body: 'Tente de novo. Se continuar, escolha outro arquivo ou link.',
      tone: 'error',
      rewritten: true,
    };
  }
  return { title: 'Algo deu errado', body: text, tone: 'error', rewritten: false };
}
