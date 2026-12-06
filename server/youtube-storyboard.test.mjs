import assert from 'node:assert/strict';
import test from 'node:test';
import { extractStoryboardSpec, youtubeWatchUrl } from './youtube-storyboard.mjs';

test('youtubeWatchUrl só aceita o ID de 11 caracteres', () => {
  assert.equal(youtubeWatchUrl('dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(youtubeWatchUrl('curto'), null);
  assert.equal(youtubeWatchUrl('dQw4w9WgXcQ<script>'), null);
  assert.equal(youtubeWatchUrl('https://evil.test'), null);
});

test('extractStoryboardSpec pega a fita estática e ignora a live', () => {
  const html = '{"playerLiveStoryboardSpecRenderer":{"spec":"https://i.ytimg.com/sb/live/storyboard3_L$L/$N.jpg|48#27#1#1#1#0#default#x"},"playerStoryboardSpecRenderer":{"recommendedLevel":2,"spec":"https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L$L/$N.jpg?sqp=abc\\u0026x=1|160#90#10#5#5#1000#M$M#rs$SIG"}}';
  assert.equal(
    extractStoryboardSpec(html),
    'https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L$L/$N.jpg?sqp=abc&x=1|160#90#10#5#5#1000#M$M#rs$SIG',
  );
  assert.equal(extractStoryboardSpec('sem spec'), null);
});
