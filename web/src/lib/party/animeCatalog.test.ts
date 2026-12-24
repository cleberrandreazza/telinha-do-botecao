import assert from 'node:assert/strict';
import { test } from 'node:test';
import { animeLoader, isAnimation, isAnimeCatalog, japaneseOption } from './animeCatalog.ts';
import type { PartyCatalogQuery, PluginItem } from './plugins.ts';

const item = (id: string, anime: boolean): PluginItem => ({ id, title: id, genres: anime ? ['Drama', 'Animação'] : ['Drama'] });

/** Addon com páginas de 3 e o registro dos pedidos. */
function addon(list: PluginItem[]) {
  const asked: PartyCatalogQuery[] = [];
  return {
    asked,
    load: async (input: PartyCatalogQuery = {}) => {
      asked.push(input);
      return list.slice(input.skip ?? 0, (input.skip ?? 0) + 3);
    },
  };
}

test('animacao em portugues ou ingles; opcao de japones; catalogo que ja e de anime', () => {
  assert.equal(isAnimation({ genres: ['Animation'] }), true);
  assert.equal(isAnimation({ genres: ['Comédia', 'Animação'] }), true);
  assert.equal(isAnimation({ genres: ['Drama'] }), false);
  assert.equal(isAnimation({}), false);
  assert.equal(japaneseOption(['English', 'Japanese']), 'Japanese');
  assert.equal(japaneseOption(['Action']), null);
  assert.equal(isAnimeCatalog({ key: 'addon/anime/kitsu-trending', name: 'Trending' }), true);
  assert.equal(isAnimeCatalog({ key: 'addon/series/x', name: 'Top Anime' }), true);
  assert.equal(isAnimeCatalog({ key: 'addon/movie/animated', name: 'Animated Movies' }), false);
});

test('pagina sem pular nem repetir, mesmo com titulos deixados de fora', async () => {
  const source = addon([item('a', true), item('x', false), item('b', true), item('y', false), item('c', true), item('d', true), item('e', true)]);
  const load = animeLoader(source.load, 'Japanese');
  const seen: string[] = [];
  for (;;) {
    const page = await load({ skip: seen.length });
    if (page.length === 0) break;
    seen.push(...page.map((entry) => entry.id));
  }
  assert.deepEqual(seen, ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(source.asked.map((query) => query.skip), [undefined, 3, 6, 7]);
  assert.ok(source.asked.every((query) => query.genre === 'Japanese'));
  // Recarregar volta ao começo.
  assert.deepEqual((await load()).map((entry) => entry.id), ['a', 'b']);
});

test('pagina inteira sem anime nao termina a lista; lista sem nenhum tem fim', async () => {
  const live = Array.from({ length: 3 }, (_, index) => item(`v${index}`, false));
  assert.deepEqual((await animeLoader(addon([...live, item('a', true)]).load, 'Japanese')()).map((entry) => entry.id), ['a']);
  const many = addon(Array.from({ length: 60 }, (_, index) => item(`v${index}`, false)));
  assert.deepEqual(await animeLoader(many.load, 'Japanese')(), []);
  assert.equal(many.asked.length, 4);
});
