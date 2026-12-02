export const ANIME_API_BASE: string;

export interface AnimeCard {
  id: string;
  title: string;
  thumbnail: string;
  duration: string;
  embedUrl: string;
  // HentaiCity has no search route, so search results come from HentaiTV and
  // keep their provider for the watch call.
  provider?: "city" | "tv";
}

export interface AnimeList {
  id: string;
  title: string;
  cards: AnimeCard[];
}

export function animeIdFromSlug(slug: string): string | null;
export function animeEmbedUrl(id: string): string | null;
export function parseAnimeResults(payload: unknown, options?: { limit?: number; provider?: "city" | "tv" }): AnimeCard[];
export function fetchAnimeSearch(query: string, options?: {
  base?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  limit?: number;
}): Promise<AnimeCard[]>;
export function fetchAnimeRows(options?: {
  base?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  limit?: number;
}): Promise<AnimeList[]>;
export function animeStreamFrom(payload: unknown): string | null;
export function animeIframeFrom(payload: unknown): string | null;
export function isIframeLink(url: string | null | undefined): boolean;
export function isHlsLink(url: string | null | undefined): boolean;
export function hlsPlayable(url: string, options?: Record<string, unknown>): Promise<boolean>;
export function fetchAnimeStream(id: string, options?: {
  base?: string;
  provider?: "city" | "tv";
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<string | null>;
export function fetchAnimeIframe(id: string, options?: {
  base?: string;
  provider?: "city" | "tv";
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<string | null>;
export const ANIME_ID_PREFIX: string;
export function animeAccountId(card: AnimeCard | null | undefined): string | null;
export function animeAccountMeta(card: AnimeCard | null | undefined): Record<string, string>;
export function animeCardFromSaved(entry: { id: string; title: string; thumbnail: string } | null | undefined): AnimeCard | null;
export function animeSearch(cards: AnimeCard[], query: string, options?: { limit?: number }): AnimeCard[];
