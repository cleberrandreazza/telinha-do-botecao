import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  extractStoryboardSpec,
  parseStoryboardSpec,
  storyboardFrameAt,
  storyboardLevelIndex,
  storyboardSheetUrl,
} from './youtubeStoryboard.ts';

const SPEC = [
  'https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L$L/$N.jpg?sqp=abc',
  '48#27#100#10#10#0#default#27#100#10#10',
  '80#45#200#10#10#1000#M$M#rs$AOn4CLCsig',
  '160#90#200#5#5#2000#M$M#rs$AOn4CLCsig2',
  '320#180#200#5#5#2000#M$M#rs$AOn4CLCsig3',
].join('|');

function present<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('valor ausente');
  return value;
}

test('parseStoryboardSpec lê níveis e ignora host fora do i.ytimg.com', () => {
  const parsed = present(parseStoryboardSpec(SPEC));
  assert.equal(parsed.levels.length, 4);
  assert.equal(parsed.levels[2]?.width, 160);
  assert.equal(parsed.levels[2]?.intervalMs, 2000);
  assert.equal(parsed.levels[0]?.intervalMs, 0);
  assert.equal(parsed.levels[2]?.sigh, 'rs$AOn4CLCsig2');
  assert.equal(parseStoryboardSpec('https://evil.test/sb/x/$N.jpg|160#90#10#5#5#1000#M$M#rs$ABC'), null);
  assert.equal(parseStoryboardSpec('https://i.ytimg.com/sb/x/$N.jpg|nope'), null);
});

test('o nível escolhido fica perto de 160 px', () => {
  const parsed = present(parseStoryboardSpec(SPEC));
  assert.equal(storyboardLevelIndex(parsed), 2);
});

test('storyboardFrameAt recorta a folha e troca $L $N $M', () => {
  const parsed = present(parseStoryboardSpec(SPEC));
  const crop = present(storyboardFrameAt(parsed, 5.5, 400));
  assert.equal(crop.sheetUrl, 'https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L2/M0.jpg?sqp=abc&sigh=rs$AOn4CLCsig2');
  assert.equal(crop.width, 160);
  assert.equal(crop.height, 90);
  assert.equal(crop.backgroundPosition, '-320px 0px');
  assert.equal(crop.backgroundSize, '800px 450px');

  const nextSheet = storyboardFrameAt(parsed, 50, 400);
  assert.equal(nextSheet?.sheetUrl, 'https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L2/M1.jpg?sqp=abc&sigh=rs$AOn4CLCsig2');
  assert.equal(nextSheet?.backgroundPosition, '0px 0px');
});

test('intervalo zero usa a duração do vídeo', () => {
  const parsed = present(parseStoryboardSpec('https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L$L/$N.jpg?sqp=abc&sigh=already|48#27#100#10#10#0#default#27'));
  assert.equal(storyboardSheetUrl(parsed, 0, 0), 'https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L0/default.jpg?sqp=abc&sigh=already');
  const crop = storyboardFrameAt(parsed, 10.5, 100);
  assert.equal(crop?.backgroundPosition, '0px -27px');
  assert.equal(crop?.sheetUrl, 'https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L0/default.jpg?sqp=abc&sigh=already');
});

test('extractStoryboardSpec ignora o renderer de live e desfaz \\u0026', () => {
  const html = `<script>var ytInitialPlayerResponse = {"storyboards":{"playerLiveStoryboardSpecRenderer":{"spec":"https://i.ytimg.com/sb/live/storyboard3_L$L/$N.jpg|48#27#1#1#1#0#default#x"},"playerStoryboardSpecRenderer":{"spec":"https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L$L/$N.jpg?sqp=abc\\u0026x=1|160#90#10#5#5#1000#M$M#rs$SIG"}}};</script>`;
  const spec = extractStoryboardSpec(html);
  assert.equal(spec, 'https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L$L/$N.jpg?sqp=abc&x=1|160#90#10#5#5#1000#M$M#rs$SIG');
  assert.equal(extractStoryboardSpec('<html>sem player</html>'), null);
  assert.equal(extractStoryboardSpec(''), null);
});
