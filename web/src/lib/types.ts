import type { PartyAdmin, PartyQueueArt, PartySource, PartyState, PartySubtitle } from './party/partyTypes';
import type { DiscordGuild } from './discordGuild';
// ── Peers & Room ───────────────────────────────────────
export interface PeerInfo {
  id: string;
  nickname: string;
  isSharing: boolean;
  /** App desktop Tauri. Ausente em clientes antigos, que seguem no WebRTC direto. */
  isDesktop?: boolean;
  /** Foto pública do Discord. Ausente fora da sala do Discord. */
  avatarUrl?: string;
  /** Live que este peer está assistindo (espectador), quando conhecida. */
  watchingSharerId?: string | null;
  /** Canal de voz da sala. Nulo: entrou e ainda não escolheu canal. */
  voiceChannelId?: string | null;
  /** Quem pode pedir a transmissão. Ausente vale como a sala inteira. */
  streamAudience?: 'room' | 'channel';
  micMuted?: boolean;
  /** Áudio da sala desligado (fone mutado): ele não está ouvindo ninguém. */
  deafened?: boolean;
  camOn?: boolean;
  speaking?: boolean;
}

export interface PeerTelemetryReport {
  rttMs: number;
  jitterMs: number;
  loss: number;
  uploadKbps: number;
  cpuPercent: number;
  /** Volta mais lenta do laço de vídeo nativo desde a leitura anterior. Ausente sem medida. */
  loopGapMs?: number;
  activeChildren: number;
  isDesktop: boolean;
  /** Já é a raiz de uma das lives da sala. */
  isCurrentlyBroadcasting?: boolean;
  /** Streams diferentes que este peer já retransmite. */
  activeRelayedStreams?: number;
  /** Pares (live, pai) cujo relay não entregou vídeo: a árvore não repete esse pai. */
  relayFailedLinks?: { sharerId: string; parentId: string }[];
  /** Pares (live, pai) cujo relay já entrega vídeo a este espectador: quem transmite avisa o host. */
  relayReadyLinks?: { sharerId: string; parentId: string }[];
  /** Lives com vídeo chegando agora pela árvore, inclusive durante a troca de pai. */
  relayVideoSharerIds?: string[];
  /** Live que o nó relay desta máquina atende. Só há um nó: ele não repassa outra. */
  relayNodeSharerId?: string;
  /** Versão do relay deste app. Ausente em app antigo, que fica fora da árvore. */
  relayProtocol?: number;
  /** A pessoa desligou o repasse: só recebe. */
  relayOptOut?: boolean;
}

export interface RelayHopReport {
  peerId: string;
  parentId: string;
  hop: number;
}

export interface RelayPlanReport {
  streamId?: number;
  primaryRelayId: string | null;
  secondaryRelayId: string | null;
  splitEvenOdd: boolean;
  canLocalNodeRelay: boolean;
  hops?: RelayHopReport[];
  /** Vagas para navegador atrás de quem repassa: o servidor soma às 2 diretas. */
  webTreeSlots?: number;
}

export interface VoiceChannelInfo {
  id: string;
  name: string;
  kind: 'voice' | 'party' | 'away';
  partyId?: string;
  /** Quem criou o canal. Só essa pessoa vê a engrenagem de renomear. */
  ownerId?: string;
}

export interface RoomState {
  code: string;
  peerId: string;
  peers: PeerInfo[];
}

// ── Grade de transmissões ───────────────────────────────

/**
 * Modo da grade: 1 (a live ocupa o palco inteiro), 2 (duas lado a lado,
 * altura total) ou 4 (2x2). O valor 3 não existe.
 */
export type GridMode = 1 | 2 | 4;

// ── Chat ───────────────────────────────────────────────
export interface ChatFileAttachment {
  fileId: string;
  name: string;
  size: number;
  mimeType: string;
}

export interface ChatMessage {
  id: string;
  from: string;
  nickname: string;
  text: string;
  ts: number;
  /**
   * Identificador estável do cliente (sessionStorage). Sobrevive ao F5, ao
   * contrário do `from` (peerId), que muda a cada conexão.
   */
  clientId?: string;
  /** Foto do Discord de quem escreveu. Aviso de entrada e saída não usa. */
  avatarUrl?: string;
  /** Linha do sistema: alguém entrou ou saiu. Não é mensagem digitada. */
  notice?: 'join' | 'leave';
  /** Mensagem otimista: enviada pelo cliente, aguardando o eco do servidor. */
  pending?: boolean;
  /** O eco do servidor não chegou — a mensagem pode ter sido descartada. */
  failed?: boolean;
  /** Foto embutida (data URL webp/jpeg). */
  imageDataUrl?: string;
  /** Metadados de arquivo — bytes via WebRTC ao baixar. */
  attachment?: ChatFileAttachment;
  /** Estado local do download P2P (não vem do servidor). */
  downloadProgress?: number;
  downloadActive?: boolean;
  downloadError?: string;
  /** O arquivo já foi salvo nesta máquina. */
  downloadDone?: boolean;
  /** Onde o app desktop salvou. O navegador não diz. */
  downloadPath?: string;
  /** Canal de voz desta conversa. Ausente em aviso de entrada/saída e em cliente antigo. */
  channelId?: string | null;
}

export type ChatOutgoing =
  | { kind: 'text'; text: string }
  | { kind: 'image'; text: string; imageDataUrl: string }
  | { kind: 'file'; text: string; attachment: ChatFileAttachment; file: File };

// ── Signaling messages (client → server) ───────────────
export type ClientMessage =
  | { type: 'hello'; clientVersion?: string; isDesktop?: boolean; clientType?: 'desktop' | 'web' }
  | { type: 'create-room'; nickname: string; password?: string; discordSession?: string; isDesktop?: boolean; clientId?: string; clientVersion?: string; avatarUrl?: string | null }
  | { type: 'create-room-invite' }
  | { type: 'join-room'; code: string; nickname: string; password?: string; isDesktop?: boolean; ticket?: string; discordSession?: string; clientId?: string; clientVersion?: string; avatarUrl?: string | null }
  | { type: 'discord-voice-state'; discordSession: string; follow: boolean; guildId?: string | null; channelId?: string | null }
  | { type: 'update-profile'; nickname?: string; discordSession?: string; avatarUrl?: string | null }
  | { type: 'leave-room' }
  | { type: 'start-sharing'; audience?: 'room' | 'channel' }
  | { type: 'stop-sharing' }
  | { type: 'request-stream'; sharerId: string }
  | { type: 'leave-web-queue'; sharerId: string }
  | { type: 'stop-watching'; sharerId: string }
  /** Diário do servidor: a imagem da live chegou (`video`) ou não (`sem-video`). Nunca leva IP, porta, apelido, SDP nem candidato. */
  | { type: 'watch-result'; sharerId: string; outcome: 'video' | 'sem-video'; elapsedMs: number; ice: string | null; localRoute: string | null; remoteRoute: string | null; viaRelayPeer: boolean }
  /** Diário do servidor: a rota medida de novo 15 s depois da imagem. Mesma privacidade do `watch-result`. */
  | { type: 'watch-route'; sharerId: string; localRoute: string | null; remoteRoute: string | null; viaRelayPeer: boolean }
  | { type: 'stream-preview'; dataUrl: string; width: number; height: number; fps?: number | null }
  | { type: 'offer'; to: string; sdp: RTCSessionDescriptionInit; purpose?: 'relay-fanout' | 'chat-file' | 'room-comms' | 'native-relay' | 'party-swarm'; sharerId?: string; linkId?: string; transmissionId?: string }
  | { type: 'answer'; to: string; sdp: RTCSessionDescriptionInit; purpose?: 'relay-fanout' | 'chat-file' | 'room-comms' | 'native-relay' | 'party-swarm'; sharerId?: string; linkId?: string; transmissionId?: string }
  /** `linkRole` diz em que papel o candidato deve ser aplicado (ver lib/links.ts). `relay` é só o datachannel de fanout. */
  | { type: 'ice-candidate'; to: string; candidate: RTCIceCandidateInit; linkRole?: 'sender' | 'receiver' | 'relay'; purpose?: 'chat-file' | 'room-comms' | 'native-relay' | 'party-swarm'; sharerId?: string; linkId?: string }
  | { type: 'comms-state'; micMuted?: boolean; deafened?: boolean; camOn?: boolean; speaking?: boolean }
  | { type: 'chat-message'; text: string; clientId?: string; imageDataUrl?: string; attachment?: ChatFileAttachment; channelId?: string }
  | { type: 'voice-channel-create'; name: string }
  | { type: 'voice-channel-join'; channelId: string | null }
  | { type: 'voice-channel-rename'; channelId: string; name: string }
  | { type: 'party-start'; source: PartySource; name?: string; poster?: string; background?: string; logo?: string; overview?: string; voiceChannel?: boolean; audience?: 'room' | 'channel'; joinNow?: boolean; admins?: PartyAdmin[]; viewersCanPlay?: boolean; viewersCanQueue?: boolean }
  | { type: 'party-replace-source'; partyId: string; source: PartySource; overview?: string }
  | { type: 'party-source-subtitles'; partyId: string; infoHash: string; fileIdx: number; url: string; subtitles: PartySubtitle[] }
  /** Atraso e velocidade achados para uma legenda baixada: a sala inteira usa os mesmos. */
  | { type: 'party-subtitle-timing'; partyId: string; infoHash: string; fileIdx: number; url: string; subtitleUrl: string; offset: number; scale: number }
  | { type: 'party-control'; partyId: string; playing: boolean; position: number; playbackRate?: number }
  /** Estado do vídeo neste cliente: `true` carregado, `false` carregando, `null` fora do player. */
  | { type: 'party-ready'; partyId: string; ready: boolean | null }
  | { type: 'party-join'; partyId: string }
  | { type: 'party-leave'; partyId: string }
  | { type: 'party-end'; partyId: string }
  | { type: 'party-admins'; partyId: string; admins: PartyAdmin[] }
  | { type: 'party-access'; partyId: string; viewersCanPlay?: boolean; viewersCanQueue?: boolean; queueAutoplay?: boolean }
  | { type: 'party-kick'; partyId: string; peerId: string; minutes: number; ban?: boolean }
  | { type: 'room-kick'; peerId: string; minutes: number }
  | { type: 'party-queue-add'; partyId: string; source: PartySource; position?: 'next' | 'end'; art?: PartyQueueArt }
  | { type: 'party-queue-remove'; partyId: string; itemId: string }
  | { type: 'party-queue-move'; partyId: string; itemId: string; toIndex: number }
  | { type: 'party-queue-clear'; partyId: string }
  /** Desfaz a última retirada desta pessoa (um item ou a fila toda). */
  | { type: 'party-queue-undo'; partyId: string }
  | { type: 'party-queue-next'; partyId: string; expectedSeq: number; position: number }
  | { type: 'party-queue-play'; partyId: string; itemId: string; expectedSeq: number }
  | { type: 'party-queue-ended'; partyId: string; expectedSeq: number; position: number }
  | { type: 'chat-sync'; channelId: string }
  | { type: 'heartbeat' }
  | ({ type: 'peer-telemetry' } & PeerTelemetryReport)
  | ({ type: 'relay-plan' } & RelayPlanReport);

// ── Signaling messages (server → client) ───────────────
export type ServerMessage =
  | { type: 'room-invite-created'; token: string; url: string }
  | { type: 'room-created'; code: string; peerId: string; hasPassword: boolean; isPrivate?: boolean; roomOwner?: boolean; nickname?: string; avatarUrl?: string; relayTree?: boolean }
  | { type: 'room-joined'; code: string; peerId: string; peers: PeerInfo[]; isPrivate?: boolean; discordRoom?: boolean; discordGuild?: DiscordGuild; nickname?: string; avatarUrl?: string; voiceChannelId?: string | null; roomOwner?: boolean; relayTree?: boolean }
  | { type: 'discord-follow-room'; code: string | null; discordGuild?: DiscordGuild }
  | { type: 'left-room' }
  | { type: 'room-kicked'; minutes: number; by?: string }
  | { type: 'party-kicked'; partyId: string; minutes: number; by?: string; ban?: boolean }
  | { type: 'peer-joined'; peer: PeerInfo }
  | { type: 'peer-updated'; peer: PeerInfo }
  | { type: 'peer-left'; peerId: string }
  | { type: 'sharing-started'; peerId: string; nickname: string; audience?: 'room' | 'channel'; transmissionId?: string }
  | { type: 'sharing-stopped'; peerId: string; transmissionId?: string }
  | { type: 'stream-preview'; from: string; dataUrl: string; width: number; height: number; fps?: number | null }
  | { type: 'stream-requested'; from: string; nickname: string; transmissionId?: string; linkId?: string }
  | { type: 'stream-web-limit'; sharerId: string; limit: number; message: string }
  | { type: 'stream-web-ready'; sharerId: string }
  | { type: 'stream-channel-blocked'; sharerId: string; message: string }
  | { type: 'voice-channels'; channels: VoiceChannelInfo[] }
  | { type: 'stop-watching'; from: string }
  | { type: 'offer'; from: string; sdp: RTCSessionDescriptionInit; purpose?: 'relay-fanout' | 'chat-file' | 'room-comms' | 'native-relay' | 'party-swarm'; sharerId?: string; linkId?: string; transmissionId?: string }
  | { type: 'answer'; from: string; sdp: RTCSessionDescriptionInit; purpose?: 'relay-fanout' | 'chat-file' | 'room-comms' | 'native-relay' | 'party-swarm'; sharerId?: string; linkId?: string; transmissionId?: string }
  /** `linkRole` propagado pelo servidor; ausente significa "sem papel definido". */
  | { type: 'ice-candidate'; from: string; candidate: RTCIceCandidateInit; to?: string; linkRole?: 'sender' | 'receiver' | 'relay'; purpose?: 'chat-file' | 'room-comms' | 'native-relay' | 'party-swarm'; sharerId?: string; linkId?: string }
  | { type: 'peer-comms-state'; peerId: string; micMuted: boolean; deafened?: boolean; camOn: boolean; speaking: boolean }
  | { type: 'chat-message'; from: string; nickname: string; text: string; ts: number; clientId?: string; avatarUrl?: string; imageDataUrl?: string; attachment?: ChatFileAttachment; channelId?: string | null }
  | { type: 'room-notice'; id: string; from: string; nickname: string; text: string; ts: number; notice: 'join' | 'leave'; clientId?: string }
  | { type: 'chat-history'; messages: ChatMessage[]; channelId?: string | null }
  | { type: 'error'; message: string; code?: string }
  | { type: 'presence-stats'; total: number; web: number; desktop: number }
  | { type: 'parties-state'; parties: PartyState[]; serverNow: number }
  | { type: 'heartbeat-ack'; serverNow?: number }
  | ({ type: 'peer-telemetry'; from: string } & PeerTelemetryReport)
  | ({ type: 'relay-plan'; from: string } & RelayPlanReport);

// ── App state ──────────────────────────────────────────
export type AppScreen = 'home' | 'room';

export interface StreamInfo {
  peerId: string;
  nickname: string;
  stream: MediaStream;
}

export interface StreamPreviewSnapshot {
  peerId: string;
  dataUrl: string;
  width: number;
  height: number;
  fps?: number | null;
}

// ── PET ────────────────────────────────────────────────
/**
 * Comando de navegação explícita à Party, emitido pelo App para a Room depois
 * que a janela principal é revelada. `sequence` identifica a entrega: a Room
 * consome cada sequência uma única vez.
 */
export interface PetPartyNavigation {
  sequence: number;
  /** `party` abre uma sessão nova; `event` entra no evento `partyId`, como na barra lateral. */
  destination: 'party' | 'event';
  partyId?: string;
}
