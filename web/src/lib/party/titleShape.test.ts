import assert from 'node:assert/strict';
import { test } from 'node:test';
import { episodeCode, episodeDate, episodeHeading, episodeRating, episodeRuntime, isEpisodeId, isSeriesType, nextEpisode, nextEpisodeByTitle, seasonNumbers, shapeFromMeta, splitWatchTitle } from './titleShape.ts';

test('filme não ganha escolha de temporada', () => {
  const shape = shapeFromMeta({
    id: 'tt1',
    type: 'movie',
    name: 'Filme',
    videos: [{ id: 'tt1', title: 'Filme' }],
  });
  assert.equal(shape.kind, 'movie');
  assert.deepEqual(shape.episodes, []);
  assert.equal(isSeriesType('movie'), false);
});

test('filme guarda a imagem de fundo da ficha', () => {
  const shape = shapeFromMeta({
    id: 'tt1',
    type: 'movie',
    name: 'Filme',
    poster: 'https://img.test/poster.jpg',
    background: 'https://img.test/wide.jpg',
  });
  assert.equal(shape.kind, 'movie');
  assert.equal(shape.background, 'https://img.test/wide.jpg');
  assert.equal(shape.poster, 'https://img.test/poster.jpg');
});

test('série agrupa temporadas e episódios na ordem', () => {
  const shape = shapeFromMeta({
    id: 'tt2',
    type: 'series',
    name: 'The Gilded Age',
    imdbRating: '8.1',
    videos: [
      { id: 'tt2:2:1', title: 'Segunda', season: 2, episode: 1 },
      { id: 'tt2:1:2', title: 'Money', season: 1, episode: 2, released: '2022-01-30', runtime: '63 min', rating: '8.1' },
      { id: 'tt2:1:1', title: 'Never', season: 1, episode: 1, thumbnail: 'https://img.test/e1.jpg' },
      { id: 'tt2:1:2', title: 'repetido', season: 1, episode: 2 },
    ],
  });
  assert.equal(shape.kind, 'series');
  assert.equal(shape.imdbRating, '8.1');
  assert.deepEqual(seasonNumbers(shape.episodes), [1, 2]);
  assert.deepEqual(shape.episodes.map((episode) => episode.id), ['tt2:1:1', 'tt2:1:2', 'tt2:2:1']);
  assert.equal(episodeCode(shape.episodes[0]!), 'T1 E1');
  assert.equal(episodeHeading(shape.episodes[0]!), 'S1 E1 - Never');
  assert.equal(shape.episodes[1]?.runtime, '63 min');
  assert.equal(shape.episodes[1]?.rating, '8.1');
  assert.equal(episodeRuntime(shape.episodes[1]?.runtime), '1h 3m');
  assert.equal(episodeRuntime('58 min'), '58m');
  assert.equal(episodeRuntime('2h'), '2h');
  assert.equal(episodeRating(shape.episodes[1]?.rating), '8.1');
  assert.equal(episodeRating('7'), '7.0');
  assert.equal(episodeDate(shape.episodes[1]?.released), '30 jan 2022');
  assert.equal(isEpisodeId('tt2:1:1'), true);
  assert.equal(isEpisodeId('tt2'), false);
});

test('pôster da temporada não é o still do episódio', () => {
  const fromVideo = shapeFromMeta({
    id: 'tt',
    type: 'series',
    name: 'Série',
    videos: [{ id: 'tt:1:1', title: 'A', season: 1, episode: 1, seasonPoster: 'https://img.test/s1.jpg', thumbnail: 'https://img.test/e.jpg' }],
  });
  assert.equal(fromVideo.episodes[0]?.seasonPoster, 'https://img.test/s1.jpg');
  assert.equal(fromVideo.episodes[0]?.thumbnail, 'https://img.test/e.jpg');
  const fromExtra = shapeFromMeta({
    id: 'tt',
    type: 'series',
    name: 'Série',
    app_extras: { seasonPosters: ['https://img.test/a.jpg', 'https://img.test/b.jpg'], certification: 'TV-MA' },
    videos: [{ id: 'tt:2:1', title: 'B', season: 2, episode: 1 }],
  });
  assert.equal(fromExtra.episodes[0]?.seasonPoster, 'https://img.test/b.jpg');
  assert.equal(fromExtra.ageRating, 'TV-MA');
});

test('episódio sem season no JSON ainda entra pela id', () => {
  const shape = shapeFromMeta({
    id: 'tt3',
    type: 'series',
    name: 'Série',
    videos: [{ id: 'tt3:3:4', title: 'Quarto' }],
  });
  assert.equal(shape.episodes[0]?.season, 3);
  assert.equal(shape.episodes[0]?.episode, 4);
});

test('o próximo episódio segue a ordem da ficha', () => {
  const episodes = [
    { id: 'a', title: 'Um', season: 1, episode: 1 },
    { id: 'b', title: 'Dois', season: 1, episode: 2 },
  ];
  assert.equal(nextEpisode(episodes, 'a')?.id, 'b');
  assert.equal(nextEpisode(episodes, 'b'), null);
  assert.equal(nextEpisodeByTitle(episodes, 'Chernobyl — S1 E1 - 1:23:45')?.id, 'b');
  assert.equal(nextEpisodeByTitle(episodes, 'Sem código'), null);
  assert.deepEqual(splitWatchTitle('Better Call Saul — S1 E8 - RICO'), { kicker: 'S1 E8', title: 'RICO' });
});

test('ficha guarda ano, duração, gêneros e sinopse do meta', () => {
  const shape = shapeFromMeta({
    id: 'tt9', type: 'movie', name: 'X',
    releaseInfo: '2024', runtime: '1h 52min', genres: ['Drama', ' ', 'Ação'],
    description: '  Uma sinopse.  ', cast: ['A'], director: ['B'],
  });
  assert.equal(shape.year, '2024');
  assert.equal(shape.runtime, '1h 52min');
  assert.deepEqual(shape.genres, ['Drama', 'Ação']);
  assert.equal(shape.description, 'Uma sinopse.');
});
