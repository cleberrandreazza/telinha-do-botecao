export interface PartySubtitle {
  lang: string;
  label: string;
  url: string;
}

/** Fonte do vídeo da watch party. Sempre algo que alguém da sala trouxe: não há catálogo. */
export type PartySource =
  | { kind: 'url'; title: string; url: string }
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
    };

/** Estado da party, guardado e repetido pelo servidor de sinalização. */
export interface PartyState {
  partyId: string;
  /** Sobe a cada play, pause ou seek. Quem chega com número menor perdeu a corrida. */
  seq: number;
  source: PartySource;
  playing: boolean;
  /** Posição (segundos) no instante `serverTs`. */
  position: number;
  /** Relógio do servidor (ms) em que `position` valia. */
  serverTs: number;
  byId: string;
  byName: string;
  hostId: string;
  participants: string[];
}

export type PartyMediaStatus = 'idle' | 'preparing' | 'downloading' | 'ready' | 'error';

export interface PartyMedia {
  status: PartyMediaStatus;
  /** 0 a 100. */
  progress: number;
  /** URL que o <video> toca quando `status` é `ready`. */
  src: string | null;
  error: string | null;
  /** Pedaços que este cliente já entregou a outros (só arquivo local). */
  uploadedPieces: number;
  /** Quantos pares estão ligados no swarm agora. */
  links: number;
  /** Legendas .vtt que o player pode ligar. No desktop, URLs locais. */
  subtitles: PartySubtitle[];
}

export interface PartySnapshot {
  /** Todas as sessões abertas na sala. */
  parties: PartyState[];
  /** Sessão em que esta pessoa está (a que ela assiste), ou null. */
  party: PartyState | null;
  /** Esta pessoa entrou numa sessão (baixa e toca). */
  joined: boolean;
  media: PartyMedia;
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
};
