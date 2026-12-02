import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstHttpUrl, splitChatTextParts, stripTrailingUrlPunctuation } from './chatRich.ts';

test('stripTrailingUrlPunctuation remove pontuação do fim', () => {
  assert.equal(stripTrailingUrlPunctuation('https://exemplo.com).'), 'https://exemplo.com');
});

test('splitChatTextParts separa texto e links', () => {
  const parts = splitChatTextParts('veja https://exemplo.com/ok agora');
  assert.equal(parts.length, 3);
  assert.equal(parts[0]?.kind, 'text');
  assert.equal(parts[1]?.kind, 'url');
  const linkPart = parts[1];
  assert.equal(linkPart?.kind === 'url' ? linkPart.href : '', 'https://exemplo.com/ok');
});

test('firstHttpUrl devolve o primeiro link http(s)', () => {
  assert.equal(firstHttpUrl('sem link'), null);
  assert.equal(firstHttpUrl('a https://a.com b https://b.com'), 'https://a.com');
});