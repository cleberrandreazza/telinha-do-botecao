import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTrendingMoviesName, isTrendingSeriesName, trendingHero, withoutHeroItems } from './trendingHero.ts';

const movies = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((id) => ({ id }));
const series = ['s1', 's2', 's3', 's4', 's5'].map((id) => ({ id }));

test('o hero alterna os 4 primeiros filmes e as 4 primeiras séries', () => {
  const hero = trendingHero(movies, series);
  assert.deepEqual(hero.map((entry) => entry.item.id), ['m1', 's1', 'm2', 's2', 'm3', 's3', 'm4', 's4']);
  assert.deepEqual(hero.map((entry) => entry.lane), ['movie', 'series', 'movie', 'series', 'movie', 'series', 'movie', 'series']);
});

test('a fileira perde só os títulos que foram para o hero', () => {
  const hero = trendingHero(movies, series);
  const hidden = new Set(hero.filter((entry) => entry.lane === 'movie').map((entry) => entry.item.id));
  assert.deepEqual(withoutHeroItems(movies, hidden).map((item) => item.id), ['m5', 'm6']);
  assert.deepEqual(withoutHeroItems(series, new Set(['s1', 's2', 's3', 's4'])).map((item) => item.id), ['s5']);
});

test('uma lista mais curta continua a ordem e não inventa títulos', () => {
  const hero = trendingHero(movies.slice(0, 2), series);
  assert.deepEqual(hero.map((entry) => entry.item.id), ['m1', 's1', 'm2', 's2', 's3', 's4']);
});

test('reconhece os catálogos Trending Movies e Trending Series', () => {
  assert.equal(isTrendingMoviesName(' Trending Movies '), true);
  assert.equal(isTrendingMoviesName('Trending Series'), false);
  assert.equal(isTrendingSeriesName('trending series'), true);
  assert.equal(isTrendingSeriesName('Trending Movies'), false);
});
