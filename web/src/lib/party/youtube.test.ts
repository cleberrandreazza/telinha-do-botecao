import { describe, expect, it } from 'vitest';
import { isYouTubeUrl, parseYouTubeVideoId, youtubePartySource } from './youtube';

const ID = 'dQw4w9WgXcQ';

describe('parseYouTubeVideoId', () => {
  it.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?feature=share&v=${ID}`,
    `https://youtu.be/${ID}?si=abc`,
    `https://m.youtube.com/shorts/${ID}`,
    `https://youtube.com/live/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
  ])('aceita %s', (url) => {
    expect(parseYouTubeVideoId(url)).toBe(ID);
  });

  it.each([
    'https://youtube.com/playlist?list=PL123',
    `https://youtube.com/watch?v=${ID}x`,
    `https://youtube.com.evil.test/watch?v=${ID}`,
    `javascript:alert(1)`,
    `https://youtu.be/`,
    `https://vimeo.com/${ID}`,
  ])('recusa %s', (url) => {
    expect(parseYouTubeVideoId(url)).toBeNull();
  });

  it('identifica um domínio YouTube mesmo quando o link é uma playlist', () => {
    expect(isYouTubeUrl('https://www.youtube.com/playlist?list=PL123')).toBe(true);
    expect(isYouTubeUrl('https://example.com/video')).toBe(false);
  });

  it('cria uma fonte limpa sem guardar o link inteiro', () => {
    expect(youtubePartySource(`https://youtu.be/${ID}?si=secret`, ' Trailer ')).toEqual({
      kind: 'youtube',
      title: 'Trailer',
      videoId: ID,
    });
  });
});
