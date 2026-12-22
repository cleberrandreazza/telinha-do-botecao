import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addedByOthers, canRemovePerson, moveId, peopleOutside, sessionPeople, subtitleMarginFor, watchHeading } from './partySessionView.ts';
import type { PartyQueueItem } from './partyTypes.ts';

const PEERS = [
  { id: 'zeca', nickname: 'Zeca' },
  { id: 'eu', nickname: 'Bia' },
  { id: 'adm', nickname: 'Rafa' },
  { id: 'dona', nickname: 'Marina' },
  { id: 'fora', nickname: 'Caio' },
];
const PARTY = { createdById: 'dona', hostId: 'dona', participants: ['zeca', 'eu', 'adm', 'dona'], admins: [{ peerId: 'adm' }], readyPendingIds: ['zeca'] };

test('lista comeca por quem conduz, depois administradores e voce', () => {
  const people = sessionPeople(PARTY, PEERS, 'eu');
  assert.deepEqual(people.map((person) => [person.nickname, person.role]), [['Marina', 'host'], ['Rafa', 'admin'], ['Bia', null], ['Zeca', null]]);
  assert.equal(people[3]!.loading, true);
  assert.equal(people[2]!.me, true);
});

test('anfitriao que saiu passa a conducao sem virar anfitriao', () => {
  const people = sessionPeople({ ...PARTY, participants: ['zeca', 'eu'], hostId: 'zeca' }, PEERS, 'eu');
  assert.deepEqual(people.map((person) => person.role), ['lead', null]);
  // Quem assume pode ja ser administrador: continua administrador e aparece conduzindo.
  const promoted = sessionPeople({ ...PARTY, participants: ['eu', 'adm'], hostId: 'adm' }, PEERS, 'eu');
  assert.deepEqual(promoted.map((person) => [person.id, person.role, person.leads]), [['adm', 'admin', true], ['eu', null, false]]);
});

test('quem esta fora da sessao ou da sala continua na lista do anfitriao', () => {
  const outside = peopleOutside({ ...PARTY, admins: [{ peerId: 'adm' }, { peerId: 'sumiu' }] }, PEERS, 'dona');
  assert.deepEqual(outside.map((person) => [person.nickname, person.role]), [['Caio', null], ['Fora da sala', 'admin']]);
});

test('so o anfitriao tira um administrador e ninguem tira o anfitriao', () => {
  const [host, admin, me, guest] = sessionPeople(PARTY, PEERS, 'eu');
  assert.equal(canRemovePerson(admin!, 'host'), true);
  assert.equal(canRemovePerson(admin!, 'admin'), false);
  assert.equal(canRemovePerson(host!, 'admin'), false);
  assert.equal(canRemovePerson(guest!, 'admin'), true);
  assert.equal(canRemovePerson(guest!, null), false);
  assert.equal(canRemovePerson(me!, 'host'), false);
});

test('episodio aparece antes da serie e filme fica inteiro', () => {
  assert.deepEqual(watchHeading('Better Call Saul — S1 E8 - RICO'), { main: 'Better Call Saul', episode: 'S1 E8 · RICO' });
  assert.deepEqual(watchHeading('S1 E8 - RICO'), { main: 'S1 E8 · RICO', episode: '' });
  assert.deepEqual(watchHeading('A Viagem — versão longa'), { main: 'A Viagem — versão longa', episode: '' });
});

test('aviso de fila so para o que outra pessoa adicionou', () => {
  const item = (id: string, addedById: string, addedAt: number) => ({ id, addedById, addedByName: addedById, addedAt, source: { kind: 'youtube', title: id, videoId: 'x' } }) as PartyQueueItem;
  const before = [item('a', 'zeca', 1)];
  assert.equal(addedByOthers(before, [...before, item('b', 'eu', 2)], 'eu'), null);
  assert.equal(addedByOthers(before, [], 'eu'), null);
  assert.equal(addedByOthers(before, [item('c', 'zeca', 5), item('d', 'adm', 4), ...before], 'eu')?.id, 'c');
});

test('mover respeita as pontas da lista', () => {
  assert.deepEqual(moveId(['a', 'b', 'c'], 'a', 1), ['b', 'a', 'c']);
  assert.deepEqual(moveId(['a', 'b', 'c'], 'a', 9), ['b', 'c', 'a']);
  assert.deepEqual(moveId(['a', 'b'], 'x', 0), ['a', 'b']);
});

test('margem da legenda acompanha o painel e volta ao padrao', () => {
  assert.equal(subtitleMarginFor(0, 1080), 25);
  assert.equal(subtitleMarginFor(360, 1080), 265);
  assert.equal(subtitleMarginFor(360, 600), 300);
});
