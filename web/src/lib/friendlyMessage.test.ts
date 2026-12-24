import assert from 'node:assert/strict';
import { test } from 'node:test';
import { friendlyCopy } from './friendlyMessage.ts';

test('formato incompatível vira título e explicação simples', () => {
  const copy = friendlyCopy('Este formato não toca aqui. Prefira MP4 (H.264/AAC), WebM ou HLS.');
  assert.equal(copy.title, 'Não foi possível reproduzir este vídeo');
  assert.equal(copy.body, 'Este arquivo ou link não é compatível. Tente outro link ou arquivo MP4.');
  assert.equal(copy.body.includes('H.264'), false);
  assert.equal(copy.body.includes('HLS'), false);
});

test('aviso de arquivo arriscado não cita codec', () => {
  const copy = friendlyCopy('Vídeo HEVC/x265 ou 10-bit pode não tocar. Prefira H.264 (MP4) ou WebM.');
  assert.equal(copy.title, 'Não foi possível reproduzir este vídeo');
  assert.equal(copy.body.includes('HEVC'), false);
});

test('rota P2P não aparece para quem assiste', () => {
  const copy = friendlyCopy('O navegador bloqueou a rota P2P direta (candidatos locais) ou o TURN não alocou.');
  assert.equal(copy.title, 'A imagem não chegou');
  assert.equal(copy.body.includes('TURN'), false);
  assert.equal(copy.tone, 'warning');
});

test('addon sem fonte não pede arquivo MP4', () => {
  const copy = friendlyCopy('Nenhuma fonte em MP4, WebM, HLS ou infoHash nesse addon.');
  assert.equal(copy.title, 'Nenhuma fonte disponível');
  assert.equal(copy.body.includes('MP4'), false);
});

test('fonte torrent inválida não pede o app desktop para quem já está no app', () => {
  const copy = friendlyCopy('A fonte não trouxe URL HTTP(S) nem um infoHash BitTorrent válido.');
  assert.equal(copy.title, 'Esta fonte não pode ser usada');
  assert.equal(copy.body.includes('infoHash'), false);
  assert.equal(copy.body.includes('app desktop'), false);
});

test('falha do motor de torrent no app não manda abrir o app desktop', () => {
  const copy = friendlyCopy('tempo esgotado ao inicializar o motor BitTorrent (DHT/rede).');
  assert.equal(copy.title, 'Sem resposta da rede');
  assert.equal(copy.body.includes('app desktop'), false);
  assert.equal(copy.body.includes('DHT'), false);
});

test('erro ao adicionar torrent no app não manda abrir o app desktop', () => {
  const copy = friendlyCopy('adicionar torrent: erro interno do motor');
  assert.equal(copy.title, 'Não foi possível abrir esta fonte');
  assert.equal(copy.body.includes('app desktop'), false);
});

test('sessão só-torrent no navegador continua pedindo o app desktop', () => {
  const copy = friendlyCopy('Esta sessão usa torrent e só abre no app desktop.');
  assert.equal(copy.title, 'Esta fonte precisa do aplicativo');
  assert.equal(copy.body.includes('app desktop'), true);
});

test('frase curta e humana permanece', () => {
  const copy = friendlyCopy('Digite seu apelido para entrar.');
  assert.equal(copy.rewritten, false);
  assert.equal(copy.body, 'Digite seu apelido para entrar.');
});

test('stack trace não chega na tela', () => {
  const copy = friendlyCopy('TypeError: play failed\n    at StreamViewer (video.ts:10:4)');
  assert.equal(copy.body.includes('TypeError'), false);
  assert.equal(copy.body.includes('StreamViewer'), false);
});

test('fonte sem resposta explica sem jargao e sem culpar a internet', () => {
  const copy = friendlyCopy('tempo esgotado aguardando metadados do torrent.');
  assert.equal(copy.title, 'Este vídeo não respondeu');
  assert.equal(/torrent|peer|DHT|conexão/i.test(copy.body), false);
});

test('disco cheio diz o que fazer', () => {
  const copy = friendlyCopy('iniciar o download do torrent: There is not enough space on the disk. (os error 112)');
  assert.equal(copy.title, 'Falta espaço no computador');
});

test('arquivo maior que o disco diz os dois tamanhos', () => {
  const copy = friendlyCopy('sem espaço no disco: o arquivo tem 132,0 GB e há 18,0 GB livres');
  assert.equal(copy.title, 'Este arquivo não cabe no seu computador');
  assert.ok(copy.body.startsWith('Ele tem 132,0 GB e o disco tem 18,0 GB livres.'));
});
