import { useEffect, useState } from 'react';
import { ensureYouTubeTitle, subscribeYouTubeTitles } from './youtube';

/** Busca os títulos que ainda estão como ID e redesenha a sala quando eles chegam. */
export function useYouTubeTitleResolver(videoIds: string[]): void {
  const key = videoIds.join('\n');
  const [, setVersion] = useState(0);
  useEffect(() => subscribeYouTubeTitles(() => setVersion((version) => version + 1)), []);
  useEffect(() => {
    for (const id of key ? key.split('\n') : []) ensureYouTubeTitle(id);
  }, [key]);
}
