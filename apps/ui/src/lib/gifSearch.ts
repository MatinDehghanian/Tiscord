// C01: GIF provider search client (Tenor / Giphy / Klipy) with resilient service-error reporting.

export type GifProvider = "tenor" | "giphy" | "klipy";

export interface GifItem {
  id: string;
  title: string;
  previewUrl: string;
  url: string;
}

export interface GifSearchResult {
  ok: boolean;
  items: GifItem[];
  error?: string;
}

export async function searchGifs(
  provider: GifProvider,
  apiKey: string,
  query: string,
  fetchFn: typeof fetch = fetch,
): Promise<GifSearchResult> {
  const q = query.trim();
  if (!apiKey.trim()) {
    return { ok: false, items: [], error: `Missing API key for ${provider}` };
  }
  if (!q) return { ok: true, items: [] };

  const endpoint =
    provider === "tenor"
      ? `https://tenor.googleapis.com/v2/search?q=${encodeURIComponent(q)}&key=${encodeURIComponent(apiKey)}&limit=16`
      : provider === "giphy"
        ? `https://api.giphy.com/v1/gifs/search?q=${encodeURIComponent(q)}&api_key=${encodeURIComponent(apiKey)}&limit=16`
        : `https://api.klipy.com/api/v1/${encodeURIComponent(apiKey)}/gifs/search?q=${encodeURIComponent(q)}&per_page=16`;

  try {
    const res = await fetchFn(endpoint);
    if (!res.ok) {
      return { ok: false, items: [], error: `${provider} service error (${res.status})` };
    }
    const data = (await res.json()) as Record<string, unknown>;
    const rawList = (data.results ?? data.data ?? []) as Record<string, unknown>[];
    const items: GifItem[] = rawList
      .map((entry, idx) => {
        const media = (entry.media_formats ?? entry.images ?? {}) as Record<string, { url?: string }>;
        const url = media.gif?.url ?? media.original?.url ?? String(entry.url ?? "");
        const previewUrl = media.tinygif?.url ?? media.fixed_width_small?.url ?? url;
        return {
          id: String(entry.id ?? idx),
          title: String(entry.title ?? entry.content_description ?? "GIF"),
          previewUrl,
          url,
        };
      })
      .filter((g) => Boolean(g.url));
    return { ok: true, items };
  } catch (err) {
    return { ok: false, items: [], error: err instanceof Error ? err.message : "GIF service unreachable" };
  }
}
