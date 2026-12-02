import assert from 'node:assert/strict';
import { test } from 'node:test';
import { offerWithDecodableH264, videoAnswerRecvonly } from './h264Offer.ts';

const offer = [
  'v=0',
  'm=video 9 UDP/TLS/RTP/SAVPF 114 115 116 117',
  'a=rtpmap:114 H264/90000',
  'a=rtcp-fb:114 nack',
  'a=fmtp:114 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f',
  'a=rtpmap:115 rtx/90000',
  'a=fmtp:115 apt=114',
  'a=rtpmap:116 H264/90000',
  'a=fmtp:116 packetization-mode=1;profile-level-id=640c1f',
  'a=rtpmap:117 rtx/90000',
  'a=fmtp:117 apt=116',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=rtpmap:111 opus/48000/2',
  '',
].join('\n');

test('tira o perfil que o navegador não decodifica e o RTX dele', () => {
  const sdp = offerWithDecodableH264(offer, [
    { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f' },
  ]);
  assert.equal(/m=video 9 UDP\/TLS\/RTP\/SAVPF 114 115$/m.test(sdp), true);
  assert.equal(sdp.includes('640c1f'), false);
  assert.equal(sdp.includes('a=rtpmap:117'), false);
  assert.equal(/a=rtpmap:111 opus/.test(sdp), true);
});

test('mantém a offer quando o navegador decodifica os dois', () => {
  const sdp = offerWithDecodableH264(offer, [
    { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=64001f' },
    { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=640c1f' },
  ]);
  assert.equal(sdp, offer);
});

test('a resposta manda o vídeo como recvonly e não mexe no áudio', () => {
  const answer = [
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=sendrecv',
    'm=video 9 UDP/TLS/RTP/SAVPF 114',
    'a=sendrecv',
    '',
  ].join('\r\n');
  const sdp = videoAnswerRecvonly(answer);
  assert.equal(sdp.includes('m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv'), true);
  assert.equal(sdp.includes('m=video 9 UDP/TLS/RTP/SAVPF 114\r\na=recvonly'), true);
});

test('não apaga o vídeo se nenhum perfil declarado serve', () => {
  const sdp = offerWithDecodableH264(offer, [
    { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=42e01f' },
  ]);
  assert.equal(sdp, offer);
});
