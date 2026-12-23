import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupPresentedSubtitles, presentSubtitles, subtitleFailureNotice, subtitleLanguageName } from './subtitleLabels.ts';
import { listedSubtitles, preferredSubtitleIndex, subtitleOptionText } from './subtitleLabels.ts';

test('códigos do Stremio viram o nome da língua', () => {
  assert.equal(subtitleLanguageName('pob'), 'Português (Brasil)');
  assert.equal(subtitleLanguageName('pt-BR'), 'Português (Brasil)');
  assert.equal(subtitleLanguageName('pt'), 'Português (Portugal)');
  assert.equal(subtitleLanguageName('fre'), 'Francês');
  assert.equal(subtitleLanguageName('heb'), 'Hebraico');
});

test('os primeiros pt não escondem as outras línguas', () => {
  const many = Array.from({ length: 10 }, (_, index) => ({
    url: `https://subs.test/pt-${index}.srt`,
    lang: 'pt',
  }));
  const list = presentSubtitles([
    ...many,
    { url: 'https://subs.test/fr.srt', lang: 'fre' },
    { url: 'https://subs.test/br.srt', lang: 'pob' },
    { url: 'https://subs.test/he.srt', lang: 'heb' },
  ]);
  assert.equal(list.filter((item) => item.lang === 'pt').length, 6);
  assert.equal(list.find((item) => item.lang === 'pob')?.label, 'Português (Brasil)');
  assert.equal(list.find((item) => item.lang === 'fre')?.label, 'Francês');
  assert.equal(list.find((item) => item.lang === 'heb')?.label, 'Hebraico');
  assert.equal(list.filter((item) => item.lang === 'pt')[0]?.label, 'Português (Portugal)');
  assert.equal(list.filter((item) => item.lang === 'pt')[1]?.label, 'Português (Portugal) · 2');
  assert.equal(list[0]?.lang, 'pob');
});

test('agrupa por idioma e guarda o índice da lista plana', () => {
  const shown = presentSubtitles([
    { url: 'https://subs.test/a.vtt', lang: 'pt' },
    { url: 'https://subs.test/b.vtt', lang: 'pob' },
    { url: 'https://subs.test/c.vtt', lang: 'pt-PT' },
    { url: 'https://subs.test/d.vtt', lang: 'fre' },
  ]);
  const groups = groupPresentedSubtitles(shown);
  assert.deepEqual(groups.map((group) => group.key), ['pob', 'pt', 'fr']);
  assert.deepEqual(groups.map((group) => group.name), ['Português (Brasil)', 'Português (Portugal)', 'Francês']);
  assert.deepEqual(groups.map((group) => group.tracks.length), [1, 2, 1]);
  assert.equal(groups[1]?.tracks[0]?.index, shown.findIndex((track) => track.url.endsWith('/a.vtt')));
  assert.equal(groups[1]?.tracks[1]?.index, shown.findIndex((track) => track.url.endsWith('/c.vtt')));
});

test('aviso de legenda que falhou diz qual e sugere outra da lista', () => {
  assert.equal(subtitleFailureNotice({ label: 'Português (Brasil) · 2', lang: 'pob' }), 'Não consegui carregar a legenda Português (Brasil) · 2. Escolha outra da lista.');
  assert.equal(subtitleFailureNotice({ label: '', lang: 'pob' }), 'Não consegui carregar a legenda Português (Brasil). Escolha outra da lista.');
  assert.equal(subtitleFailureNotice(undefined), 'Não consegui carregar essa legenda. Escolha outra da lista.');
});

test('escolha automatica pega so pt-BR e nunca cai para ingles', () => {
  assert.equal(preferredSubtitleIndex([{ lang: 'en', label: 'English' }, { lang: 'pob', label: 'Português (Brasil)' }]), 1);
  assert.equal(preferredSubtitleIndex([{ lang: 'eng', label: 'FORCED' }, { lang: 'spa' }]), -1);
  assert.equal(preferredSubtitleIndex([{ lang: 'pt', label: 'Português' }, { lang: 'en' }]), -1);
  assert.equal(preferredSubtitleIndex([{ lang: 'pt', label: 'Brazilian' }]), 0);
  assert.equal(preferredSubtitleIndex([{ lang: 'pt-BR' }]), 0);
  assert.equal(preferredSubtitleIndex([]), -1);
});

test('baixadas: so pt-BR e ingles; as do arquivo passam todas', () => {
  const list = listedSubtitles([
    { url: 'a', lang: 'pob' }, { url: 'b', lang: 'eng' }, { url: 'c', lang: 'por' }, { url: 'd', lang: 'spa' },
    { url: 'e', lang: 'pt', label: 'Brazilian' }, { url: 'f', lang: 'fre', embedded: 'Faixa 2 · SRT' }, { url: 'g', lang: 'pt-BR' },
  ]);
  assert.deepEqual(list.map((item) => item.url), ['a', 'b', 'e', 'f', 'g']);
  assert.equal(list[2]?.lang, 'pob');
});

test('nome ja numerado nao ganha numero de novo', () => {
  const once = presentSubtitles([
    { lang: 'pob', label: 'Português (Brasil)', url: 'a' },
    { lang: 'pob', label: 'Português (Brasil)', url: 'b' },
    { lang: 'pob', label: 'Português (Brasil)', url: 'c' },
  ]);
  const twice = presentSubtitles(once);
  assert.deepEqual(twice.map((item) => item.label), ['Português (Brasil)', 'Português (Brasil) · 2', 'Português (Brasil) · 3']);
});

test('opcao de legenda mostra a origem em vez de repetir o idioma', () => {
  assert.deepEqual(subtitleOptionText({ embedded: 'Faixa 3 · SRT' }), { title: 'No arquivo do vídeo', detail: 'Faixa 3 · SRT' });
  assert.deepEqual(subtitleOptionText({ embedded: '' }), { title: 'No arquivo do vídeo', detail: '' });
  assert.deepEqual(subtitleOptionText({ origin: 'OpenSubtitles v3' }), { title: 'Baixada · OpenSubtitles v3', detail: '' });
  // Sem nome do addon (legenda que veio junto da fonte): só "Baixada".
  assert.deepEqual(subtitleOptionText({ origin: '  ' }), { title: 'Baixada', detail: '' });
  assert.deepEqual(subtitleOptionText({}), { title: 'Baixada', detail: '' });
  assert.deepEqual(subtitleOptionText({ translated: 'Do inglês do arquivo' }), { title: 'Tradução automática', detail: 'Do inglês do arquivo' });
});
