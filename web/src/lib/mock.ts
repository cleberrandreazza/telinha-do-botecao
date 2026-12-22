import { EMPTY_PARTY_MEDIA, type PartySnapshot, type PartySource, type PartyState } from './party/partyTypes';
import type { ChatMessage, PeerInfo, StreamInfo, VoiceChannelInfo } from './types';

/** Quem transmite no mock (?mock). */
const MOCK_BROADCASTERS = [
  { nickname: 'Matheus', color: '#e74c3c' },
  { nickname: 'Lucas', color: '#3498db' },
  { nickname: 'Bia', color: '#9b59b6' },
] as const;

/** Na sala sem compartilhar; cada um assiste outra live. */
const MOCK_VIEWERS = [
  { nickname: 'Thiago', watchingBroadcasterIndex: 0 },
  { nickname: 'Carol', watchingBroadcasterIndex: 1 },
  { nickname: 'Rafa', watchingBroadcasterIndex: 2 },
  { nickname: 'Dina', watchingBroadcasterIndex: 0 },
] as const;

export function mockBroadcasterId(index: number): string {
  return `mock-${index}`;
}

export function mockViewerId(index: number): string {
  return `mock-v-${index}`;
}

/** Canal de voz do ?mock. O Matheus fica aqui; o Lucas tem o canal dele. */
export const MOCK_VOICE_CHANNEL_ID = 'vc-mock-geral';
/** Canal do Lucas no ?mock, para duas lives abertas terem conversas diferentes. */
export const MOCK_LUCAS_CHANNEL_ID = 'vc-mock-lucas';
/** Canal do evento de watch party, listado abaixo do de voz. */
export const MOCK_PARTY_CHANNEL_ID = 'vc-mock-party';
export const MOCK_PARTY_ID = 'party-mock';

const MOCK_VOICE_MEMBER_IDS = [mockBroadcasterId(0)] as const;
const MOCK_PARTY_MEMBER_IDS = [mockViewerId(0), mockViewerId(1), mockViewerId(2)] as const;

/** Create a fake MediaStream from a canvas with animated content */
function createFakeStream(label: string, color: string): MediaStream {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d')!;

  let frame = 0;
  const draw = () => {
    const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    grad.addColorStop(0, color);
    grad.addColorStop(1, shiftColor(color, 40));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (let i = 0; i < 5; i++) {
      const x = canvas.width / 2 + Math.cos((frame + i * 72) * 0.02) * 300;
      const y = canvas.height / 2 + Math.sin((frame + i * 50) * 0.015) * 150;
      ctx.beginPath();
      ctx.arc(x, y, 40 + i * 10, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${0.08 + i * 0.03})`;
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    for (let x = 0; x < canvas.width; x += 80) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
      ctx.stroke();
    }
    for (let y = 0; y < canvas.height; y += 80) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }

    const winX = 120;
    const winY = 100;
    const winW = canvas.width - 240;
    const winH = canvas.height - 200;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.beginPath();
    ctx.roundRect(winX, winY, winW, winH, 12);
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.beginPath();
    ctx.roundRect(winX, winY, winW, 36, [12, 12, 0, 0]);
    ctx.fill();

    const dots = ['#ff5f56', '#ffbd2e', '#27c93f'];
    dots.forEach((c, i) => {
      ctx.beginPath();
      ctx.arc(winX + 20 + i * 20, winY + 18, 5, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    });

    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.font = 'bold 28px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`Tela de ${label}`, canvas.width / 2, canvas.height / 2 - 10);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.font = '18px system-ui, sans-serif';
    ctx.fillText(`Mock Stream · 1280×720`, canvas.width / 2, canvas.height / 2 + 30);

    const now = new Date();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.font = '16px monospace';
    ctx.textAlign = 'right';
    ctx.fillText(now.toLocaleTimeString(), canvas.width - 40, canvas.height - 30);

    frame++;
    requestAnimationFrame(draw);
  };

  draw();

  return canvas.captureStream(30);
}

function shiftColor(hex: string, amount: number): string {
  const num = parseInt(hex.replace('#', ''), 16);
  const r = Math.min(255, Math.max(0, ((num >> 16) & 0xff) + amount));
  const g = Math.min(255, Math.max(0, ((num >> 8) & 0xff) + amount));
  const b = Math.min(255, Math.max(0, (num & 0xff) + amount));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

export interface MockData {
  peers: PeerInfo[];
  streams: StreamInfo[];
  myPeerId: string;
  roomCode: string;
  nickname: string;
  voiceChannels: VoiceChannelInfo[];
  party: PartySnapshot;
}

export function isMockMode(): boolean {
  return new URLSearchParams(window.location.search).has('mock');
}

/** ?mock&share — simula que VOCÊ está transmitindo, para validar o preview local. */
export function isMockSharing(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.has('mock') && params.has('share');
}

/** ?mock&discord — a sala do mock vira a de um canal de voz do Discord. */
export function isMockDiscord(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.has('mock') && params.has('discord');
}

export function isMockCancelNotice(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.has('mock') && params.has('cancel');
}

export function createMockLocalStream(): MediaStream {
  return createFakeStream('Você (Dev)', '#0f766e');
}

export function generateMockData(): MockData {
  const myPeerId = 'mock-self';
  const nickname = 'Você (Dev)';
  const roomCode = 'MOCK42';

  const voiceMemberIds = new Set<string>(MOCK_VOICE_MEMBER_IDS);
  const partyMemberIds = new Set<string>(MOCK_PARTY_MEMBER_IDS);
  const channelFor = (peerId: string): string | undefined => {
    if (peerId === mockBroadcasterId(1)) return MOCK_LUCAS_CHANNEL_ID;
    if (voiceMemberIds.has(peerId)) return MOCK_VOICE_CHANNEL_ID;
    if (partyMemberIds.has(peerId)) return MOCK_PARTY_CHANNEL_ID;
    return undefined;
  };

  const peers: PeerInfo[] = [
    { id: myPeerId, nickname, isSharing: false },
    ...MOCK_BROADCASTERS.map((u, i) => ({
      id: mockBroadcasterId(i),
      nickname: u.nickname,
      isSharing: false,
      voiceChannelId: channelFor(mockBroadcasterId(i)),
    })),
    ...MOCK_VIEWERS.map((u, i) => ({
      id: mockViewerId(i),
      nickname: u.nickname,
      isSharing: false,
      watchingSharerId: mockBroadcasterId(u.watchingBroadcasterIndex),
      voiceChannelId: channelFor(mockViewerId(i)),
    })),
  ];

  const streams: StreamInfo[] = [];
  const partyTitle = 'Interestelar';
  const openedBy = [
    { id: mockViewerId(0), name: 'Thiago' },
    { id: mockViewerId(1), name: 'Carol' },
    { id: mockViewerId(2), name: 'Rafa' },
    { id: mockBroadcasterId(0), name: 'Matheus' },
    { id: mockBroadcasterId(1), name: 'Lucas' },
    { id: mockBroadcasterId(2), name: 'Bia' },
    { id: mockViewerId(3), name: 'Dina' },
  ];
  // Filmes abertos da Blender Foundation no Wikimedia Commons (CORS liberado e Range):
  // as sessões de link e de fonte tocam de verdade, inclusive para testar o player e a legenda.
  const commons = (path: string, name: string) => `https://upload.wikimedia.org/wikipedia/commons/transcoded/${path}/${name}/${name}.720p.vp9.webm`;
  const commonsThumb = (path: string, name: string) => `https://upload.wikimedia.org/wikipedia/commons/thumb/${path}/${name}/1280px-${name}.jpg`;
  const mockEvents: Array<{ title: string; source: PartySource; poster?: string; background?: string; participants: string[] }> = [
    {
      title: partyTitle,
      source: { kind: 'youtube', title: partyTitle, videoId: 'zSWdZVtXT7E' },
      poster: 'https://i.ytimg.com/vi/zSWdZVtXT7E/hq720.jpg',
      participants: [...MOCK_PARTY_MEMBER_IDS],
    },
    {
      title: 'Duna',
      source: { kind: 'youtube', title: 'Duna', videoId: 'n9xhJrPXop4' },
      poster: 'https://i.ytimg.com/vi/n9xhJrPXop4/hq720.jpg',
      participants: [mockViewerId(1), mockViewerId(2)],
    },
    {
      title: 'Blade Runner 2049',
      source: { kind: 'youtube', title: 'Blade Runner 2049', videoId: 'gCcx85zbxz4' },
      poster: 'https://i.ytimg.com/vi/gCcx85zbxz4/hq720.jpg',
      participants: [mockBroadcasterId(0)],
    },
    {
      title: 'Big Buck Bunny',
      source: { kind: 'url', title: 'Big Buck Bunny', url: commons('c/c0', 'Big_Buck_Bunny_4K.webm') },
      poster: commonsThumb('c/c0', 'Big_Buck_Bunny_4K.webm'),
      participants: [mockBroadcasterId(1)],
    },
    {
      title: 'Tears of Steel',
      source: {
        kind: 'stream',
        title: 'Tears of Steel',
        infoHash: '',
        fileIdx: 0,
        url: commons('c/cb', 'Tears_of_Steel_1080p.webm'),
        subtitles: [],
      },
      poster: commonsThumb('c/cb', 'Tears_of_Steel_1080p.webm'),
      background: commonsThumb('c/cb', 'Tears_of_Steel_1080p.webm'),
      participants: [mockViewerId(2)],
    },
    {
      title: 'Parasita',
      source: {
        kind: 'stream',
        title: 'Parasita',
        infoHash: 'a1b2c3d4e5f6789012345678901234567890abcd',
        fileIdx: 0,
        url: '',
        subtitles: [],
      },
      poster: 'https://i.ytimg.com/vi/5xH0HfJHsaY/hq720.jpg',
      participants: [mockBroadcasterId(2)],
    },
    {
      title: 'Arquivo da sala.mp4',
      source: {
        kind: 'file',
        title: 'Arquivo da sala.mp4',
        size: 1_400_000_000,
        pieceSize: 262_144,
        mimeType: 'video/mp4',
        manifestHash: 'mock-file-manifest',
      },
      poster: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hq720.jpg',
      participants: [mockViewerId(3)],
    },
    {
      title: 'Bohemian Rhapsody',
      source: { kind: 'youtube', title: 'Bohemian Rhapsody', videoId: 'fJ9rUzIMcZQ' },
      poster: 'https://i.ytimg.com/vi/fJ9rUzIMcZQ/hq720.jpg',
      participants: [mockViewerId(0)],
    },
    {
      title: 'Sintel',
      source: {
        kind: 'stream',
        title: 'Sintel',
        infoHash: '',
        fileIdx: 1,
        url: commons('f/f1', 'Sintel_movie_4K.webm'),
        subtitles: [{ lang: 'en', label: 'English', url: 'https://durian.blender.org/wp-content/content/subtitles/sintel_en.srt' }],
      },
      poster: commonsThumb('f/f1', 'Sintel_movie_4K.webm'),
      participants: [mockBroadcasterId(0), mockViewerId(3)],
    },
    {
      title: 'Whiplash',
      source: { kind: 'youtube', title: 'Whiplash', videoId: '7d_jQycdQGo' },
      poster: 'https://i.ytimg.com/vi/7d_jQycdQGo/hq720.jpg',
      participants: [mockViewerId(1)],
    },
  ];
  const now = Date.now();
  const parties = mockEvents.map((event, index): PartyState => {
    const host = openedBy[index % openedBy.length]!;
    return {
      partyId: index === 0 ? MOCK_PARTY_ID : `party-mock-${index + 1}`,
      seq: 1,
      source: event.source,
      poster: event.poster,
      background: event.background,
      voiceChannel: index === 0,
      playing: index % 2 === 0,
      position: 0,
      serverTs: now,
      byId: host.id,
      byName: host.name,
      hostId: host.id,
      createdById: host.id,
      participants: event.participants,
    };
  });
  const voiceChannels: VoiceChannelInfo[] = [
    { id: MOCK_VOICE_CHANNEL_ID, name: 'Geral', kind: 'voice', ownerId: myPeerId },
    { id: MOCK_LUCAS_CHANNEL_ID, name: 'Lucas', kind: 'voice', ownerId: mockBroadcasterId(1) },
    { id: MOCK_PARTY_CHANNEL_ID, name: partyTitle, kind: 'party', partyId: MOCK_PARTY_ID, ownerId: myPeerId },
  ];
  const party: PartySnapshot = {
    parties,
    party: null,
    joined: false,
    media: EMPTY_PARTY_MEDIA,
  };

  return { peers, streams, myPeerId, roomCode, nickname, voiceChannels, party };
}

/** Gera as lives simuladas e marca só os transmissores (sem conectar o player). */
export function primeMockBroadcasters(
  onReady: (streams: StreamInfo[], broadcasterPeerIds: string[]) => void,
): void {
  const broadcasterPeerIds: string[] = [];
  const streams: StreamInfo[] = MOCK_BROADCASTERS.map((u, i) => {
    const peerId = mockBroadcasterId(i);
    broadcasterPeerIds.push(peerId);
    return {
      peerId,
      stream: createFakeStream(u.nickname, u.color),
      nickname: u.nickname,
    };
  });
  onReady(streams, broadcasterPeerIds);
}

/**
 * Mensagens de chat simuladas (4), com `ts` recente e `id` estável.
 */
export function generateMockChatMessages(): ChatMessage[] {
  const now = Date.now();
  const channelId = MOCK_VOICE_CHANNEL_ID;
  return [
    {
      id: 'mock-chat-1',
      from: mockBroadcasterId(0),
      nickname: 'Matheus',
      text: 'Bora ver o jogo? Já tô abrindo aqui.',
      ts: now - 4 * 60 * 1000,
      channelId,
    },
    {
      id: 'mock-chat-2',
      from: mockViewerId(1),
      nickname: 'Carol',
      text: 'Tô no da Lucas, imagem boa.',
      ts: now - 3 * 60 * 1000,
      channelId: MOCK_LUCAS_CHANNEL_ID,
    },
    {
      id: 'mock-chat-3',
      from: mockViewerId(0),
      nickname: 'Thiago',
      text: 'Aqui na do Matheus tá lisinha, na do Bia deu uns travões.',
      ts: now - 95 * 1000,
      channelId,
    },
    {
      id: 'mock-chat-4',
      from: 'mock-self',
      nickname: 'Você (Dev)',
      text: 'Testando o chat da sala — até já!',
      ts: now - 30 * 1000,
      channelId,
    },
  ];
}

export interface MockChatEcho {
  type: 'chat-message';
  from: string;
  nickname: string;
  text: string;
  ts: number;
  clientId?: string;
  imageDataUrl?: string;
  attachment?: ChatMessage['attachment'];
  channelId?: string | null;
}

export function simulateMockChatEcho(
  message: Pick<ChatMessage, 'from' | 'nickname' | 'text' | 'clientId' | 'imageDataUrl' | 'attachment' | 'channelId'>,
  onEcho: (echo: MockChatEcho) => void,
  delayMs: number = 600,
): () => void {
  const timer = setTimeout(() => {
    onEcho({
      type: 'chat-message',
      from: message.from,
      nickname: message.nickname,
      text: message.text,
      ts: Date.now(),
      clientId: message.clientId,
      imageDataUrl: message.imageDataUrl,
      attachment: message.attachment,
      channelId: message.channelId,
    });
  }, delayMs);
  return () => clearTimeout(timer);
}

/** Generate streams with a delay to simulate loading (legado / testes). */
export function generateMockStreamsDelayed(
  onReady: (streams: StreamInfo[], peerIds: string[]) => void,
  delayMs: number = 5000,
): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    primeMockBroadcasters(onReady);
  }, delayMs);
}