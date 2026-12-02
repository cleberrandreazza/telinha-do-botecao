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
        downsized_medium?: { url?: string; width?: string; height?: string };
        fixed_width_small?: { url?: string };
      };
    }>;
  };
  const items = json.data ?? [];
  return items
    .map((item) => {
      const main = item.images?.downsized_medium;
      const preview = item.images?.fixed_width_small;
      const gifUrl = main?.url;
      if (!gifUrl) return null;
      return {
        id: item.id,
        title: item.title?.trim() || 'GIF',
        url: gifUrl,
        previewUrl: preview?.url || gifUrl,
        width: Number(main?.width) || 0,
        height: Number(main?.height) || 0,
      } satisfies ChatGifHit;
    })
    .filter((item): item is ChatGifHit => item !== null);
}