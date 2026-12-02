export interface ChatGifHit {
  id: string;
  title: string;
  url: string;
  previewUrl: string;
  width: number;
  height: number;
}

const GIPHY_ENDPOINT = 'https://api.giphy.com/v1/gifs/search';

export function giphyConfigured(): boolean {
  return Boolean(import.meta.env.VITE_GIPHY_API_KEY?.trim());
}

export async function searchChatGifs(query: string, limit = 12): Promise<ChatGifHit[]> {
  const key = import.meta.env.VITE_GIPHY_API_KEY?.trim();
  if (!key) return [];
  const q = query.trim();
  if (!q) return [];
  const url = new URL(GIPHY_ENDPOINT);
  url.searchParams.set('api_key', key);
  url.searchParams.set('q', q);
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('rating', 'g');
  url.searchParams.set('lang', 'pt');
  const res = await fetch(url);
  if (!res.ok) throw new Error('Busca de GIF indisponível');
  const json = await res.json() as {
    data?: Array<{
      id: string;
      title?: string;
      images?: {
        downsized?: { url?: string; width?: string; height?: string };
        fixed_height?: { url?: string; width?: string; height?: string };
        fixed_width?: { url?: string; width?: string; height?: string };
        original?: { url?: string; width?: string; height?: string };
        fixed_width_small?: { url?: string; width?: string; height?: string };
        downsized_still?: { url?: string };
      };
    }>;
  };
  const items = json.data ?? [];
  return items
    .map((item) => {
      const images = item.images;
      const gifUrl =
        images?.fixed_height?.url
        || images?.downsized?.url
        || images?.fixed_width?.url
        || images?.original?.url;
      if (!gifUrl) return null;
      const meta =
        images?.fixed_height
        || images?.downsized
        || images?.fixed_width
        || images?.original;
      const preview =
        images?.fixed_width_small?.url
        || images?.downsized_still?.url
        || gifUrl;
      return {
        id: item.id,
        title: item.title?.trim() || 'GIF',
        url: gifUrl,
        previewUrl: preview,
        width: Number(meta?.width) || 0,
        height: Number(meta?.height) || 0,
      } satisfies ChatGifHit;
    })
    .filter((item): item is ChatGifHit => item !== null);
}