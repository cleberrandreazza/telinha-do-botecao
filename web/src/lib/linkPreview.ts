import { getSignalingHttpOrigin } from './utils';

export interface LinkPreviewData {
  url: string;
  title: string;
  description: string;
  image: string;
  siteName: string;
}

const previewInflight = new Map<string, Promise<LinkPreviewData | null>>();
const previewCache = new Map<string, LinkPreviewData | null>();

export function fetchLinkPreview(url: string): Promise<LinkPreviewData | null> {
  const key = url.trim();
  if (!key) return Promise.resolve(null);
  if (previewCache.has(key)) return Promise.resolve(previewCache.get(key) ?? null);
  const pending = previewInflight.get(key);
  if (pending) return pending;

  const work = (async () => {
    try {
      const endpoint = new URL('/api/link-preview', getSignalingHttpOrigin());
      endpoint.searchParams.set('url', key);
      const response = await fetch(endpoint, { method: 'GET' });
      if (!response.ok) return null;
      const data = await response.json() as LinkPreviewData;
      if (!data || typeof data.url !== 'string') return null;
      previewCache.set(key, data);
      return data;
    } catch {
      previewCache.set(key, null);
      return null;
    } finally {
      previewInflight.delete(key);
    }
  })();
  previewInflight.set(key, work);
  return work;
}