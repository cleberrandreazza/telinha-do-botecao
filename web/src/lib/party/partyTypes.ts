export interface PartySubtitle {
  /** Nome da legenda no YouTube ou no Vimeo. */
  siteLabel?: string;
  lang: string;
  label: string;
  url: string;
  /** Nome do addon que mandou a legenda, quando se sabe. */
  origin?: string;
  /** Achada pelo hash do arquivo que está tocando: combina com ele. */
  matched?: true;
  /** Só local: faixa do próprio arquivo (detalhe, ex. "Faixa 3 · SRT"). Não vai à sala. */
  embedded?: string;
  /** Só local: traduzida neste PC (detalhe, ex. "Do inglês do arquivo"). Não vai à sala. */
  translated?: string;
}

/** Fonte do vídeo da watch party. Sempre algo que alguém da sala trouxe: não há catálogo. */
export type PartySource =
  | { kind: 'url'; title: string; url: string }
  | {
      kind: 'youtube';
      title: string;
      videoId: string;
      /** Link no formato de live (`/live/`, não um VOD). Qualquer pessoa da sessão pode iniciar. */
      live?: true;
      /** Prova do formato, só no envio. O servidor confere e não guarda o link. */
      url?: string;
    }
  | { kind: 'vimeo'; title: string; videoId: string; hash?: string }
  | {
      kind: 'file';
      title: string;
      size: number;
      pieceSize: number;
      mimeType: string;
      /** SHA-256 do manifesto (tamanho, tamanho do pedaço e hash de cada pedaço). */
      manifestHash: string;
    }
  | {
      kind: 'stream';
      title: string;
      /** BTIH de 40 hex, ou vazio quando a fonte é só um link. */
      infoHash: string;
      fileIdx: number;
      /** Link http(s) direto. Vazio quando o addon só manda infoHash. */
      url: string;
      subtitles: PartySubtitle[];
      /** Idioma original do título (`en`), quando a ficha informa. O player começa nesse áudio. */
      originalLang?: string;
    };

/** Item futuro da fila. Arquivos locais P2P ainda não entram na fila nesta fase. */
/** Arte do título que entrou na fila. Vira a arte da sessão quando o item tocar. */
export interface PartyQueueArt {
  poster?: string;
  background?: string;
  logo?: string;
  overview?: string;
}

export interface PartyQueueItem {
  id: string;
  source: Exclude<PartySource, { kind: 'file' | 'url' }>;
  art?: PartyQueueArt;
  addedById: string;
  addedByName: string;
  addedAt: number;
}

/** Opções da tela Nova sessão. O nome e a thumb vazios caem no título e no quadro do vídeo. */
export interface PartyStartOptions {
  name?: string;
  poster?: string;
  /** Imagem larga do catálogo. No destaque da sala ela cobre o fundo. */
  background?: string;
  /** Logo do addon, usada na abertura e na pausa. */
  logo?: string;
  /** Sinopse do filme ou do episódio. */
  overview?: string;
  /** false não abre canal de voz. Ausente ou true abre. */
  voiceChannel?: boolean;
  /** `channel` só aparece para quem está no canal de voz da sessão. */
  audience?: 'room' | 'channel';
  /** false: cria a sessão e deixa na lista (pausada) sem entrar nela. Ausente ou true entra. */
  joinNow?: boolean;
  /** Quem está na sessão pode tocar, pausar e buscar. Padrão: desligado. */
  viewersCanPlay?: boolean;
  /** Quem está na sessão pode adicionar, tirar e reordenar a fila. Padrão: desligado. */
  viewersCanQueue?: boolean;
  /** Administradores escolhidos entre quem está na sala. O anfitrião não entra aqui. */
  admins?: PartyAdmin[];
}

/** Administrador da sessão. Estar na lista já dá os poderes do anfitrião, menos encerrar. */
export interface PartyAdmin {
  peerId: string;
  /** Só o servidor guarda. O cliente recebe a lista sem isso. */
  clientId?: string;
}

/** Expulsão gravada na sessão. `until` null é banimento até a sessão acabar. */
export interface PartyKick {
  peerId: string;
  until: number | null;
}

/** Estado da party, guardado e repetido pelo servidor de sinalização. */
export interface PartyState {
  partyId: string;
  /** Nome do evento, quando a pessoa preencheu. O título do vídeo continua em source. */
  name?: string;
  /** Thumb escolhida, pôster do catálogo, quadro do YouTube ou frame gerado. */
  poster?: string;
  /** Fundo largo do catálogo. O destaque da sala usa esta imagem. */
  background?: string;
  /** Logo do addon. */
  logo?: string;
  /** Sinopse mostrada enquanto o vídeo está pausado. */
  overview?: string;
  /** false: esta sessão não tem canal de voz. */
  voiceChannel?: boolean;
  /** `channel`: só quem está no canal de voz desta sessão vê o evento. Ausente é público. */
  audience?: 'room' | 'channel';
  /** Canal em que a sessão "só o canal" vale. Pode ser o canal atual ou um criado para o evento. */
  channelId?: string;
  /** Sobe a cada play, pause ou seek. Quem chega com número menor perdeu a corrida. */
  seq: number;
  source: PartySource;
  playing: boolean;
  /** O vídeo chegou ao fim. A sala espera tocar de novo ou passar para o próximo. */
  ended?: boolean;
  /** Velocidade compartilhada (0.25x a 2x). */
  playbackRate?: number;
  /** Posição (segundos) no instante `serverTs`. */
  position: number;
  /** Relógio do servidor (ms) em que `position` valia. */
  serverTs: number;
  byId: string;
  byName: string;
  hostId: string;
  /** Quem abriu o evento. Só essa pessoa encerra. */
  createdById?: string;
  /** Administradores. Os mesmos poderes do anfitrião, menos encerrar a sessão. */
  admins?: PartyAdmin[];
  /** Viewers da sessão podem tocar, pausar e buscar. Ausente vale como desligado. */
  viewersCanPlay?: boolean;
  /** Viewers da sessão podem adicionar, tirar e reordenar a fila. Ausente vale como desligado. */
  viewersCanQueue?: boolean;
  /** Desligado, o próximo da fila carrega e espera o play. Ausente vale como ligado. */
  queueAutoplay?: boolean;
  /** Expulsões e banimentos desta sessão. */
  kicks?: PartyKick[];
  /** O vídeo atual já tocou alguma vez. Servidor antigo não manda. */
  started?: boolean;
  /** Ajuste que alguém da sala já achou para uma das legendas da fonte: todos usam o mesmo. */
  subtitleTiming?: { url: string; offset: number; scale: number };
  participants: string[];
  /** Quem já carregou o vídeo nesta fonte (o servidor limpa ao trocar o vídeo). */
  readyPeerIds?: string[];
  /** Quem está com o player aberto e ainda carregando. Enquanto houver alguém, o play espera. */
  readyPendingIds?: string[];
  /** Quem carrega com o vídeo já iniciado. Entra no ponto da sala sozinho; ninguém espera. */
  readyLateIds?: string[];
  /** Próximas fontes; o item atual continua em source. */
  queue?: PartyQueueItem[];
  /** Muda quando a fila muda, sem forçar seek no player atual. */
  queueSeq?: number;
  currentQueueItemId?: string | null;
}

export type PartyMediaStatus = 'idle' | 'preparing' | 'downloading' | 'ready' | 'error';

export interface PartyMedia {
  status: PartyMediaStatus;
  /** 0 a 100. */
  progress: number;
  /** URL que o <video> toca quando `status` é `ready`. */
  src: string | null;
  error: string | null;
  /** Com `status: 'error'`: o app já marcou outra tentativa e segue tentando sozinho. */
  recovering?: boolean;
  /** Pedaços que este cliente já entregou a outros (só arquivo local). */
  uploadedPieces: number;
  /** Quantos pares estão ligados no swarm agora. */
  links: number;
  /** Legendas .vtt que o player pode ligar. No desktop, URLs locais. */
  subtitles: PartySubtitle[];
  /** Optional MIME type of the media. */
  mimeType?: string;
}

export interface PartySnapshot {
  /** Todas as sessões abertas na sala. */
  parties: PartyState[];
  /** Sessão em que esta pessoa está (a que ela assiste), ou null. */
  party: PartyState | null;
  /** Esta pessoa entrou numa sessão (baixa e toca). */
  joined: boolean;
  media: PartyMedia;
  queueError?: string | null;
}

export const EMPTY_PARTY_MEDIA: PartyMedia = {
  status: 'idle',
  progress: 0,
  src: null,
  error: null,
  uploadedPieces: 0,
  links: 0,
  subtitles: [],
};

export const EMPTY_PARTY_SNAPSHOT: PartySnapshot = {
  parties: [],
  party: null,
  joined: false,
  media: EMPTY_PARTY_MEDIA,
  queueError: null,
};
