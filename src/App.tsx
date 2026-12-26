import { useState, useEffect, useRef, useMemo } from "react";
import AgeGate from "./components/AgeGate";
import AnimeCard from "./components/AnimeCard";
import AnimePlayer from "./components/AnimePlayer";
import CategoryBar, { type HomeFilter } from "./components/CategoryBar";
import Navbar from "./components/Navbar";
import HeroBanner from "./components/HeroBanner";
import VideoCard from "./components/VideoCard";
import VideoPlayer from "./components/VideoPlayer";
import ShareModal from "./components/ShareModal";
import Footer from "./components/Footer";
import GraceWidget from "./components/GraceWidget";
import PartnerEmbed from "./components/PartnerEmbed";
import PartnerPlayer from "./components/PartnerPlayer";
import SponsoredCard from "./components/SponsoredCard";
import AccountPages from "./components/AccountPages";
import type { AccountPage } from "./components/AccountPages";
import { useAccount } from "./hooks/useAccount";
import type { AccountController } from "./hooks/useAccount";
import { useLiveLikes } from "./hooks/useLiveLikes";
import type { LiveLikes } from "./hooks/useLiveLikes";
import type { Video } from "./data/mockVideos";
import type { BrowseView } from "./types/navigation";
import { TrendingUp, Loader2, Upload, Wifi, WifiOff, Grid2X2, Sparkles } from "lucide-react";
import { fetchVideos, searchVideos, fetchVideoDetail, formatViews, startEntry, primeWatchSelection, mapApiVideoToVideo, phpConnectionBlocked, phpFailure, retryPhpSession } from "./services/api";
import type { CatalogResponse } from "./services/api";
import { collectCatalog } from "./services/catalog-pages.mjs";
import { unlockReturnedThisLoad } from "./services/unlock.mjs";
import {
  CATALOG_RETRY_DELAYS_MS,
  SEARCH_RETRY_DELAYS_MS,
  SHARED_LINK_RETRY_DELAYS_MS,
  UNLOCK_RETRY_DELAYS_MS,
  retryWithDelays,
} from "./services/retry.mjs";
import { animeAccountId, animeAccountMeta, animeSearch, fetchAnimeRows, fetchAnimeSearch, type AnimeCard as AnimeCardData, type AnimeList as AnimeListData } from "./services/anime-api.mjs";
import { interleaveSponsored, sponsoredCards } from "./services/partner-cards.mjs";
import type { SponsoredCard as SponsoredCardData } from "./services/partner-cards.mjs";
import { selectExclusive, selectHomeFilter, selectNewReleases, selectTrending } from "./services/catalog-views.mjs";
import { accountPageFromPath, BROWSE_PATHS, browseViewFromPath, isSearchPath, searchPathFor, searchTermFromLocation, watchIdFromPath, watchPathFor } from "./services/page-routes.mjs";

const AGE_VERIFIED_KEY = "intimora_age_verified";
const CATALOG_PAGE_SIZE = 50;
const DISPLAY_PAGE_SIZE = 12;
type CatalogStatus = "loading" | "complete" | "partial";
type FeedView = Exclude<BrowseView, "Home" | "Categories">;

function VideoGrid({ videos, onPlay, onShare, onSave, account, liveLikes, sponsored, onPlaySponsored }: {
  videos: Video[];
  onPlay: (video: Video) => void;
  onShare: (video: Video) => void;
  onSave: (video: Video) => void;
  account: AccountController;
  liveLikes: LiveLikes;
  // Sponsored partner videos are mixed in as "four of ours, then one of theirs".
  sponsored?: SponsoredCardData[];
  onPlaySponsored?: (card: SponsoredCardData) => void;
}) {
  const entries = interleaveSponsored(videos, sponsored ?? []);
  return (
    <div className="video-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4">
      {entries.map((entry) => entry.kind === "sponsored" ? (
        <SponsoredCard key={entry.card.id} card={entry.card} onPlay={(card) => onPlaySponsored?.(card)} />
      ) : (
        <VideoCard key={entry.video.id} video={liveLikes.withCount(entry.video)} onPlay={onPlay} onShare={onShare} onSave={onSave} saved={account.isSaved(entry.video.id)} savePending={account.pending.has(`save:${entry.video.id}`)} observeLikes={liveLikes.observe} />
      ))}
    </div>
  );
}

type HomeEntry =
  | { kind: "video"; video: Video }
  | { kind: "anime"; card: AnimeCardData }
  | { kind: "sponsored"; card: SponsoredCardData };

// All Videos is one feed, not one row per source. The round-robin keeps Desi,
// catalogue anime, live anime and Premium from bunching up, and a sponsored card
// takes every fourth slot after the first four items. A trailing ad is never
// added, so the grid ends on the catalogue.
function mixHomeEntries(groups: HomeEntry[][], sponsored: SponsoredCardData[], every = 4): HomeEntry[] {
  const queues = groups.map((group) => group.slice());
  const merged: HomeEntry[] = [];
  let next = 0;
  let sponsorIndex = 0;
  while (queues.some((queue) => queue.length > 0)) {
    let advanced = false;
    for (let offset = 0; offset < queues.length; offset += 1) {
      const index = (next + offset) % queues.length;
      const queue = queues[index];
      if (!queue.length) continue;
      merged.push(queue.shift() as HomeEntry);
      next = (index + 1) % queues.length;
      advanced = true;
      break;
    }
    if (!advanced) break;
    // Only put an ad in a slot that still has a catalogue card after it, so the
    // grid never ends on a sponsored card.
    if (queues.some((queue) => queue.length > 0) && merged.length % every === 0 && sponsorIndex < sponsored.length) {
      merged.push({ kind: "sponsored", card: sponsored[sponsorIndex] });
      sponsorIndex += 1;
    }
  }
  return merged;
}

function useLocalDayClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      const current = new Date();
      setNow(current.getTime());
      const tomorrow = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1).getTime();
      timer = setTimeout(refresh, Math.max(100, tomorrow - current.getTime() + 100));
    };
    const onVisibility = () => { if (document.visibilityState === "visible") refresh(); };
    refresh();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", onVisibility); };
  }, []);
  return now;
}

// The 18+ confirmation is the front door's job: opening the site at "/" asks
// once, and every other address — a shared /watch link, a search result, a
// Google hit, an account page — opens straight into the page it names. The
// answer is kept per tab, so coming back to "/" does not ask again.
function isFrontDoor(pathname: string) {
  return pathname === "/" || pathname === "";
}

function App() {
  const [gateRequired] = useState(() => isFrontDoor(window.location.pathname));
  const [ageVerified, setAgeVerified] = useState(() => {
    try { return sessionStorage.getItem(AGE_VERIFIED_KEY) === "true"; }
    catch { return false; }
  });
  // Everything downstream asks this, not the raw answer, so a deep link is not
  // held back by a confirmation its page never asks for.
  const accessGranted = ageVerified || !gateRequired;
  const account = useAccount(accessGranted);
  const [location, setLocation] = useState(() => ({ pathname: window.location.pathname, search: window.location.search }));
  const { pathname } = location;
  const accountPage = accountPageFromPath(pathname);
  const activeBrowseView = browseViewFromPath(pathname);
  const activeView = activeBrowseView ?? "Home";
  const submittedQuery = searchTermFromLocation(pathname, location.search);
  const [actionError, setActionError] = useState("");
  const [videos, setVideos] = useState<Video[]>([]);
  const [visibleCount, setVisibleCount] = useState(DISPLAY_PAGE_SIZE);
  const [searchQuery, setSearchQuery] = useState(() => submittedQuery ?? "");
  const [searchRevision, setSearchRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [searchResults, setSearchResults] = useState<Video[] | null>(null);
  // Anime titles for the current query, from the anime API's own search route.
  const [searchAnimeResults, setSearchAnimeResults] = useState<AnimeCardData[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [activeVideo, setActiveVideo] = useState<Video | null>(null);
  const liveLikes = useLiveLikes(__INTIMORA_LIVE_LIKES__, activeVideo);
  const [startVideoOnOpen, setStartVideoOnOpen] = useState(false);
  const [shareVideo, setShareVideo] = useState<Video | null>(null);
  const [activeSponsored, setActiveSponsored] = useState<SponsoredCardData | null>(null);
  const [sponsored, setSponsored] = useState<SponsoredCardData[]>([]);
  // The home filter lives in the page, not the URL: home stays one address.
  const [homeFilter, setHomeFilter] = useState<HomeFilter>("all");
  // The anime page asks our own anime API when it opens — Recent first, then
  // Popular. Nothing about that content is baked into this build; a row that
  // fails is simply not drawn.
  const [animeRows, setAnimeRows] = useState<AnimeListData[]>([]);
  const [activeAnime, setActiveAnime] = useState<AnimeCardData | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus>("loading");
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [apiError, setApiError] = useState(false);
  const [sharedVideoUnavailable, setSharedVideoUnavailable] = useState(false);
  const firstPageRequest = useRef<{ revision: number; promise: Promise<CatalogResponse> } | null>(null);
  // The partner feed is read once, after the age gate, from our own origin. A
  // single pasted embed page needs no feed.
  useEffect(() => {
    if (!accessGranted || __INTIMORA_PARTNER_MODE__ !== "feed") return;
    let active = true;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    fetch("/partner-feed.json", { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: controller?.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: unknown) => { if (active) setSponsored(sponsoredCards(payload)); })
      .catch(() => { if (active) setSponsored([]); });
    return () => { active = false; controller?.abort(); };
  }, [accessGranted]);
  const catalogFinishedAt = useRef(0);
  const sharedVideoRequest = useRef<{ id: string; promise: ReturnType<typeof fetchVideoDetail> } | null>(null);
  // The last detail call a host refused on its own, so the visitor can be told the
  // reason when it stops playback from being counted (the card still plays).
  const [detailNotice, setDetailNotice] = useState("");
  const locallyOpenedVideo = useRef<string | null>(null);
  const returnFromWatch = useRef("/");
  const searchRequest = useRef(0);
  const loaderRef = useRef<HTMLDivElement>(null);
  const now = useLocalDayClock();

  const goTo = (path: string, replace = false) => {
    // All navigation remains on this origin, even when returning from a watch URL.
    const destination = path.startsWith("/") && !path.startsWith("//") ? path : "/";
    let target = new URL(destination, window.location.origin);
    if (target.origin !== window.location.origin) target = new URL("/", window.location.origin);
    const href = `${target.pathname}${target.search}`;
    if (`${window.location.pathname}${window.location.search}` !== href) {
      if (replace) window.history.replaceState(null, "", href);
      else window.history.pushState(null, "", href);
    }
    searchRequest.current += 1;
    locallyOpenedVideo.current = null;
    setLocation({ pathname: target.pathname, search: target.search });
    setVisibleCount(DISPLAY_PAGE_SIZE);
    setSearchQuery("");
    setSearchResults(null);
    setSearchLoading(false);
    setSearchError(false);
    setActiveVideo(null);
    setShareVideo(null);
    setActionError("");
    setSharedVideoUnavailable(false);
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  useEffect(() => {
    const onPopState = () => {
      searchRequest.current += 1;
      locallyOpenedVideo.current = null;
      setLocation({ pathname: window.location.pathname, search: window.location.search });
      // A history entry can have the same URL as its neighbor. Its state still
      // needs to be restored after a back/forward navigation.
      setHistoryRevision((revision) => revision + 1);
      setVisibleCount(DISPLAY_PAGE_SIZE);
      setSearchResults(null);
      setSearchLoading(false);
      setSearchError(false);
      setActiveVideo(null);
      setShareVideo(null);
      setActionError("");
      setDetailNotice("");
      setSharedVideoUnavailable(false);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Deep-linked account pages are protected by the age gate and the current
  // Firebase/account state. Replace redirects so Back doesn't loop.
  useEffect(() => {
    if (!accessGranted || !accountPage) return;
    let destination: AccountPage | null = null;
    if (account.status === "guest" && accountPage !== "login") destination = "login";
    else if (account.status === "needs-profile" && accountPage !== "profile" && accountPage !== "referral") destination = "profile";
    else if (account.status === "ready" && !new Set<string>(["dashboard", "premium", "referrals"]).has(accountPage)) destination = "dashboard";
    if (destination) goTo(`/${destination}`, true);
  }, [accessGranted, account.status, accountPage]);

  // A direct /watch/<id> link asks only for that video: no catalogue scan and
  // no PHP identity unlock. Discovery is enough to find a healthy host for the
  // one detail call.
  const directWatchId = watchIdFromPath(pathname);
  useEffect(() => {
    if (directWatchId) { void primeWatchSelection(); return; }
    void startEntry();
  }, []);

  // Anime rows come from our anime API at runtime. Only metadata crosses the
  // wire; a click still opens the source's own embed player in our frame.
  useEffect(() => {
    if (!accessGranted || directWatchId) return;
    let active = true;
    const controller = new AbortController();
    fetchAnimeRows({ signal: controller.signal })
      .then((rows) => { if (active) setAnimeRows(rows); })
      .catch(() => { if (active) setAnimeRows([]); });
    return () => { active = false; controller.abort(); };
  }, [accessGranted, directWatchId]);

  const changeHomeFilter = (next: HomeFilter) => {
    setHomeFilter(next);
    setVisibleCount(DISPLAY_PAGE_SIZE);
  };

  const handleAgeConfirm = () => {
    try { sessionStorage.setItem(AGE_VERIFIED_KEY, "true"); }
    catch { /* The current page can still be used when storage is disabled. */ }
    setAgeVerified(true);
  };

  // The backend only offers date-ordered pages. Scan them in the background so
  // Trending and Exclusive are based on the whole available catalog, while the
  // first page and ordinary browsing remain usable immediately.
  useEffect(() => {
    if (!accessGranted) return;
    // A direct /watch link must not pull or unlock the whole catalogue.
    if (directWatchId) { setInitialLoading(false); return; }
    let cancelled = false;
    setVideos([]);
    setInitialLoading(true);
    setCatalogStatus("loading");
    setApiError(false);
    if (!firstPageRequest.current || firstPageRequest.current.revision !== catalogRevision) {
      firstPageRequest.current = { revision: catalogRevision, promise: fetchVideos(null, CATALOG_PAGE_SIZE) };
    }
    // A failed first page is retried quietly before anything is shown: a backend
    // hiccup, a cookie the browser is still settling after the host's check page,
    // or a dropped connection used to read as "Content Unavailable" on the first
    // paint. The visitor is only told after those attempts are spent.
    const loadFirstPage = () => {
      const cached = firstPageRequest.current;
      return retryWithDelays(async (attempt) => {
        if (attempt === 0 && cached) return await cached.promise;
        return await fetchVideos(null, CATALOG_PAGE_SIZE);
      }, { delays: unlockReturnedThisLoad() ? UNLOCK_RETRY_DELAYS_MS : CATALOG_RETRY_DELAYS_MS });
    };
    (async () => {
      let receivedFirstPage = false;
      try {
        const response = await loadFirstPage();
        if (cancelled) return;
        receivedFirstPage = true;
        const result = await collectCatalog({
          firstPage: response,
          fetchPage: (cursor) => fetchVideos(cursor, CATALOG_PAGE_SIZE),
          isCancelled: () => cancelled,
          onPage: (page, backend) => {
            if (cancelled) return;
            const mapped = page.map((video) => mapApiVideoToVideo(video, backend));
            setVideos((previous) => [...previous, ...mapped]);
            setInitialLoading(false);
          },
          pageSize: CATALOG_PAGE_SIZE,
        });
        if (!cancelled) {
          if (result.complete) catalogFinishedAt.current = Date.now();
          setCatalogStatus(result.complete ? "complete" : "partial");
        }
      } catch {
        if (!cancelled) {
          if (receivedFirstPage) setCatalogStatus("partial");
          else setApiError(true);
        }
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [accessGranted, catalogRevision, directWatchId]);

  // Search results are driven by the URL so a copied link, refresh, and browser
  // history restore the same query. Never query the catalog before the age gate.
  useEffect(() => {
    const request = ++searchRequest.current;
    setSearchQuery(submittedQuery ?? "");
    setSearchResults(null);
    setSearchAnimeResults([]);
    setSearchError(false);
    if (!accessGranted || !submittedQuery) {
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    // The anime API answers in parallel with the catalogue search: its cards are
    // shown as soon as they arrive, without waiting for the Telegram search.
    fetchAnimeSearch(submittedQuery)
      .then((cards) => { if (!cancelled && request === searchRequest.current) setSearchAnimeResults(cards); })
      .catch(() => {});
    retryWithDelays(() => searchVideos(submittedQuery), { delays: SEARCH_RETRY_DELAYS_MS }).then((response) => {
      if (!cancelled && request === searchRequest.current) {
        setSearchResults(response.data.videos.map((video) => mapApiVideoToVideo(video, response.data.backend)));
      }
    }).catch(() => {
      if (!cancelled && request === searchRequest.current) setSearchError(true);
    }).finally(() => {
      if (!cancelled && request === searchRequest.current) setSearchLoading(false);
    });
    return () => { cancelled = true; };
  }, [accessGranted, pathname, location.search, submittedQuery, searchRevision, historyRevision]);

  // Shared links resolve through the recipient's independently selected backend.
  useEffect(() => {
    const id = watchIdFromPath(pathname);
    setSharedVideoUnavailable(false);
    if (!accessGranted || !id || locallyOpenedVideo.current === id) return;
    let cancelled = false;
    if (!sharedVideoRequest.current || sharedVideoRequest.current.id !== id) {
      sharedVideoRequest.current = { id, promise: account.videoDetailToken().then((token) => fetchVideoDetail(id, undefined, token)) };
    }
    const first = sharedVideoRequest.current.promise;
    // A shared link is the one address a visitor may open cold, so a transient
    // failure is retried once before "This video is currently unavailable."
    retryWithDelays(async (attempt) => {
      const result = attempt === 0 ? await first : await fetchVideoDetail(id, undefined, await account.videoDetailToken());
      // A host that refused the call is worth one retry (it may be a rate limit);
      // a 404 is the video genuinely not being there.
      if (!result.video) throw Object.assign(new Error("unavailable"), { refused: result.refused, status: result.status });
      return result;
    }, { delays: SHARED_LINK_RETRY_DELAYS_MS }).then(({ video, backend }) => {
      if (cancelled || !video) return;
      // A shared link may open after the gate without an explicit play click.
      setStartVideoOnOpen(false);
      setActiveVideo(mapApiVideoToVideo(video, backend));
    }).catch(() => { if (!cancelled) setSharedVideoUnavailable(true); });
    return () => { cancelled = true; };
  }, [accessGranted, pathname, historyRevision]);

  const homeVideos = useMemo(() => selectHomeFilter(videos, homeFilter), [videos, homeFilter]);
  // The four rows the All view is built from, in that order: Desi, Anime,
  // Sponsored, Premium. Desi is the catalogue minus anime and premium titles,
  // so no video is drawn twice on the same page.
  const desiVideos = useMemo(() => selectHomeFilter(videos, "desi"), [videos]);
  const animeCatalogue = useMemo(() => selectHomeFilter(videos, "anime"), [videos]);
  const premiumVideos = useMemo(() => selectHomeFilter(videos, "premium"), [videos]);
  // One flat list for search, so a title that sits in two rows is matched once.
  const anime = useMemo(() => {
    const seen = new Set<string>();
    const cards: AnimeCardData[] = [];
    for (const row of animeRows) {
      for (const card of row.cards) {
        if (seen.has(card.id)) continue;
        seen.add(card.id);
        cards.push(card);
      }
    }
    return cards;
  }, [animeRows]);
  // The All tab mixes every source into one grid instead of stacking category
  // rows: catalogue Desi, catalogue anime, live anime and Premium take turns.
  const allEntries = useMemo(() => mixHomeEntries([
    desiVideos.map((video) => ({ kind: "video" as const, video })),
    animeCatalogue.map((video) => ({ kind: "video" as const, video })),
    anime.map((card) => ({ kind: "anime" as const, card })),
    premiumVideos.map((video) => ({ kind: "video" as const, video })),
  ], sponsored), [desiVideos, animeCatalogue, anime, premiumVideos, sponsored]);
  // The record a like/save needs for an external title. It is built from the card
  // itself, so a card drawn from a stored account entry — where the source's own
  // rows may no longer carry the title — behaves exactly like a fresh one. Nothing
  // here is media: the poster, the title and the namespaced id are all the backend
  // keeps, and the card's own click still asks the source for its stream.
  const animeVideoRecord = (card: AnimeCardData, id: string): Video => ({
    id,
    title: card.title,
    thumbnail: card.thumbnail,
    duration: card.duration,
    views: "",
    viewCount: 0,
    createdAt: null,
    isExclusive: false,
    likes: null,
    category: "Anime",
    tags: [],
    videoUrl: "",
    creator: "",
    creatorAvatar: "",
    uploadedAt: "",
    description: "",
  });

  const trending = useMemo(() => selectTrending(videos), [videos]);
  const newReleases = useMemo(() => selectNewReleases(videos, Date.now()), [videos, now]);
  const exclusive = useMemo(() => selectExclusive(videos), [videos]);
  // What the home section header says, and how many cards that filter holds.
  const homeTitle = homeFilter === "sponsored" ? "Sponsored"
    : homeFilter === "anime" ? "Anime"
      : homeFilter === "desi" ? "Desi"
        : homeFilter === "premium" ? "Premium" : "All Videos";
  const homeCount = homeFilter === "sponsored" ? sponsored.length
    : homeFilter === "anime" ? homeVideos.length + anime.length
      : homeFilter === "premium" ? premiumVideos.length
      : homeFilter === "all" ? allEntries.length
        : homeVideos.length;
  const feeds: Record<FeedView, Video[]> = { Trending: trending, New: newReleases, Exclusive: exclusive };
  const feedLabels: Record<FeedView, { title: string; subtitle: string; empty: string }> = {
    Trending: { title: "Trending Now", subtitle: "The most viewed videos, in order.", empty: "No videos are available yet." },
    New: { title: "New Releases", subtitle: "Today's uploads, or yesterday's if there are none today.", empty: "No videos were uploaded today or yesterday." },
    Exclusive: { title: "Exclusive", subtitle: "Videos marked exclusive in their metadata.", empty: "No exclusive videos are available yet." },
  };
  // Search shows both sources: the anime API's own search results, plus titles
  // already loaded in the anime rows that match the same words.
  const animeMatches = useMemo(() => {
    const query = (submittedQuery ?? "").trim().toLowerCase();
    if (!query) return [];
    const merged = animeSearch(anime, query, { limit: 24 });
    const seen = new Set(merged.map((card) => card.id));
    for (const card of searchAnimeResults) {
      if (merged.length >= 24) break;
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      merged.push(card);
    }
    return merged;
  }, [anime, submittedQuery, searchAnimeResults]);
  const currentFeed = activeView === "Home" ? homeVideos : activeView === "Categories" ? videos : feeds[activeView];
  // The All grid also draws live anime and sponsored cards, so its total is not
  // the catalogue's `homeVideos.length`.
  const homeFeedLength = activeView === "Home" && homeFilter === "all" ? allEntries.length : currentFeed.length;
  const hasMoreVisible = visibleCount < homeFeedLength;

  // Keep rendering a small number of cards at a time even while catalog pages
  // are collected in the background for correct ranking/filtering.
  useEffect(() => {
    if (!accessGranted || initialLoading || apiError || submittedQuery !== null || activeView === "Categories" || !hasMoreVisible) return;
    const element = loaderRef.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) setVisibleCount((count) => Math.min(count + DISPLAY_PAGE_SIZE, homeFeedLength));
    }, { rootMargin: "300px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [accessGranted, initialLoading, apiError, submittedQuery, activeView, catalogStatus, hasMoreVisible, visibleCount, homeFeedLength]);

  // The screen says what actually happened: the host's check page coming back,
  // the browser blocking the answer, or the server's own error status.
  const catalogErrorText = () => {
    const failure = phpFailure();
    if (!failure) return "We could not load content right now. Please try again.";
    if (failure.kind === "check-page") return "The server answered with its verification page again. Tap retry.";
    if (failure.kind === "blocked") return "That server stopped answering properly, so another one is being tried. Tap retry to ask again.";
    if (failure.kind === "status") return `The server returned an error (${failure.status ?? "unknown"}). Tap retry.`;
    if (failure.kind === "shape") return "The server answered in a format this app cannot read. Tap retry.";
    if (phpConnectionBlocked()) return "This server could not complete its connection check. Tap retry to ask once more.";
    return "We could not load content right now. Please try again.";
  };

  const retryCatalog = () => {
    // A PHP host that never confirmed its cookie gets its unlock budget back,
    // so "Retry Connection" is a real retry and not a dead end for six hours.
    retryPhpSession();
    firstPageRequest.current = null;
    setCatalogStatus("loading");
    setInitialLoading(true);
    setApiError(false);
    setVisibleCount(DISPLAY_PAGE_SIZE);
    setCatalogRevision((revision) => revision + 1);
  };

  const navigate = (view: BrowseView) => {
    const elapsed = Date.now() - catalogFinishedAt.current;
    if (view !== "Home" && view !== "Categories" && catalogStatus === "complete" && (elapsed < 0 || elapsed >= 60_000)) retryCatalog();
    goTo(BROWSE_PATHS[view]);
  };

  const handleSearchChange = (query: string) => {
    setSearchQuery(query);
    if (!query && isSearchPath(pathname)) goTo("/", true);
  };

  const handleSearch = (query: string) => {
    const target = searchPathFor(query);
    if (target === "/search") {
      handleSearchChange("");
      return;
    }
    if (`${window.location.pathname}${window.location.search}` === target) {
      // Allow the user to retry the same query without adding a history entry.
      searchRequest.current += 1;
      setSearchRevision((revision) => revision + 1);
    } else goTo(target);
  };

  const handlePlayVideo = async (video: Video) => {
    const path = watchPathFor(video.id);
    if (path) {
      if (!watchIdFromPath(window.location.pathname)) {
        returnFromWatch.current = `${window.location.pathname}${window.location.search}`;
      }
      locallyOpenedVideo.current = video.id;
      if (`${window.location.pathname}${window.location.search}` !== path) window.history.pushState(null, "", path);
      searchRequest.current += 1;
      setLocation({ pathname: path, search: "" });
      setShareVideo(null);
      setActionError("");
      setDetailNotice("");
      setSharedVideoUnavailable(false);
    }
    // "Watch now" and card play are explicit user actions. Try to start on
    // that first click; if the browser blocks it, the play button remains.
    setStartVideoOnOpen(true);
    setActiveVideo(video);
    try {
      // The route effect must not make a second detail request: this endpoint
      // also counts a view. Back/forward may reuse this same promise.
      // A signed-in visitor's request carries the token, so a premium title comes
      // back as the shape this account may actually play (the full tokenised stream
      // for an active member, the trailer otherwise). A guest asks without one.
      const detailToken = await account.videoDetailToken();
      const promise = fetchVideoDetail(video.id, video.backendBase, detailToken);
      if (path) sharedVideoRequest.current = { id: video.id, promise };
      const detail = await promise;
      if (!detail.video) {
        // The host refused the detail call (a WAF rule, a rate limit, a backend
        // that is down). The card's own links still play, so the player the
        // visitor just opened is left alone and only the view count is missing.
        if (detail.refused && detail.status !== 404) {
          setDetailNotice(`Detail call refused by the backend (HTTP ${detail.status ?? "?"}) — the video still plays from the card's link, but its view was not counted.`);
        }
        return;
      }
      // The answer the backend just gave is the authority on what may play: a
      // premium title whose window is open returns its full stream here, and one
      // without a window returns only the trailer. The player installs this answer
      // itself (see `onRefreshVideo`), keeping its position.
      if (detail.video.views === undefined) return;
      const viewCount = detail.video.views;
      const update = (item: Video) => item.id === video.id && item.backendBase === video.backendBase
        ? { ...item, viewCount, views: formatViews(viewCount) } : item;
      setVideos((previous) => previous.map(update));
      setSearchResults((previous) => previous?.map(update) ?? null);
      setActiveVideo((previous) => previous ? update(previous) : previous);
    } catch {
      // Playback can continue even if the view count cannot be updated.
    }
  };

  // A stream or trailer token expires while the player is open. The backend can
  // issue a fresh link for this visitor; the player asks for it and swaps to it
  // without a page reload. The answer is mapped exactly like the catalogue's, so
  // a `locked` premium video still only ever offers its trailer.
  const refreshActiveVideo = async (video: Video): Promise<Video | null> => {
    try {
      const detail = await fetchVideoDetail(video.id, video.backendBase, await account.videoDetailToken());
      if (!detail.video) {
        // A refused detail answer does not take the trailer away: the catalogue
        // already carries a public trailer link (it is public on purpose), so that
        // is what is handed back. The full stream is never invented here.
        return detail.refused && video.trailerUrl ? { ...video, videoUrl: "" } : null;
      }
      const fresh = mapApiVideoToVideo(detail.video, detail.backend ?? video.backendBase ?? "");
      if (!fresh.videoUrl && !fresh.trailerUrl) return null;
      // The player installs this answer itself; `activeVideo` is left alone so the
      // element (and the position it is holding) is not remounted.
      return { ...fresh, likes: video.likes, views: video.views, viewCount: video.viewCount };
    } catch {
      return null;
    }
  };

  // A premium video asks a guest to sign in. The player closes and the sign-in
  // page opens, which is the page that carries the Google button; the video's own
  // address is kept as the return path, so back/forward lands on it again.
  const signInForVideo = () => {
    closeVideo();
    goTo("/login");
  };

  const closeVideo = () => {
    if (watchIdFromPath(pathname)) goTo(returnFromWatch.current, true);
    else { setActiveVideo(null); setActionError(""); }
  };
  const closeShare = () => {
    if (watchIdFromPath(pathname) && !activeVideo) goTo(returnFromWatch.current, true);
    else setShareVideo(null);
  };

  const openAccount = () => {
    goTo(account.status === "ready" ? "/dashboard" : account.status === "needs-profile" ? "/profile" : "/login");
  };

  const handleAccountAction = (action: "like" | "save", video: Video, anime?: Record<string, string>) => {
    setActionError("");
    if (account.status === "checking") {
      if (!account.identity) openAccount();
      else setActionError("Checking your account. Please try again in a moment.");
      return;
    }
    if (account.status !== "ready") {
      openAccount();
      return;
    }
    void account.toggle(action, video, anime).then((result) => {
      if (result?.count) liveLikes.record(video, result.count);
    }).catch(() => setActionError(`Could not confirm ${action}. Please refresh and check before trying again.`));
  };
  const handleSave = (video: Video) => handleAccountAction("save", video);
  const handleLike = (video: Video) => handleAccountAction("like", video);
  // The same account actions for an external title: the record carries the
  // namespaced id, and the metadata travels with the write.
  // One place draws every anime card, so a like/save always has the same wiring
  // wherever the card appears.
  const renderAnimeCard = (card: AnimeCardData) => {
    const id = animeAccountId(card);
    const key = id ?? card.id;
    return (
      <AnimeCard
        key={key}
        card={card}
        onPlay={setActiveAnime}
        liked={id ? account.isLiked(id) : false}
        saved={id ? account.isSaved(id) : false}
        likePending={id ? account.pending.has(`like:${id}`) : false}
        savePending={id ? account.pending.has(`save:${id}`) : false}
        onLike={(item) => handleAnimeAction("like", item)}
        onSave={(item) => handleAnimeAction("save", item)}
      />
    );
  };

  const handleAnimeAction = (action: "like" | "save", card: AnimeCardData) => {
    const id = animeAccountId(card);
    if (!id) return;
    handleAccountAction(action, animeVideoRecord(card, id), animeAccountMeta(card));
  };

  if (!accessGranted) return <AgeGate onConfirm={handleAgeConfirm} />;

  const searchInProgress = searchLoading || (submittedQuery !== null && searchResults === null && !searchError);
  const catalogMessage = catalogStatus === "loading" ? (
    <div className="catalog-status" role="status"><Loader2 className="w-4 h-4 animate-spin" /> Checking the full catalog…</div>
  ) : catalogStatus === "partial" ? (
    <div className="catalog-status" role="alert">
      <span>We could not check the full catalog. Please try again.</span>
      <button type="button" onClick={retryCatalog} className="catalog-status__retry">Retry</button>
    </div>
  ) : null;

  const listFooter = (total: number) => (
    <div ref={loaderRef} className="list-footer flex justify-center mt-10 py-6" aria-live="polite">
      {visibleCount < total ? <span className="list-footer__loading text-gray-500 text-sm"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Loading more videos…</span>
        : catalogStatus === "loading" ? <span className="list-footer__loading text-gray-500 text-sm"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Checking for more videos…</span>
          : total > 0 && <p className="list-footer__end text-gray-700 text-sm">— You've reached the end —</p>}
    </div>
  );

  return (
    <div className="min-h-screen" style={{ background: "#080808", color: "#fff" }}>
      <Navbar searchQuery={searchQuery} onSearchChange={handleSearchChange} onSearchSubmit={handleSearch} accountLabel={account.status === "ready" ? "Account dashboard" : "Sign in"} accountInitial={account.profile?.name.charAt(0).toUpperCase()} onAccountClick={openAccount} />
      <main className="site-main max-w-[1600px] mx-auto px-4 pt-24 pb-10">
        {actionError && !activeVideo && <p role="alert" className="account-action-error sticky top-20 z-40">{actionError}</p>}
        {/* A refused detail call is not a playback failure: the card's own link is
            already playing. It is said plainly, once, so the missing view count is
            never mistaken for a broken video. */}
        {detailNotice && !activeVideo && <p role="status" className="catalog-status">{detailNotice}</p>}
        {sharedVideoUnavailable && !accountPage && !initialLoading && !apiError && (
          <p role="status" className="mb-4 text-center text-sm text-gray-400">This video is currently unavailable.</p>
        )}

        {accountPage ? (
          <AccountPages page={accountPage} account={account} videos={videos} catalogLoading={!apiError && (initialLoading || catalogStatus === "loading")} catalogUnavailable={apiError || catalogStatus === "partial"} onRetryCatalog={retryCatalog} renderVideos={(items) => <VideoGrid videos={items} onPlay={handlePlayVideo} onShare={setShareVideo} onSave={handleSave} account={account} liveLikes={liveLikes} />} onPage={(page) => goTo(`/${page}`)} onBack={() => goTo("/")} onPremiumChanged={retryCatalog} renderAnime={(cards) => <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4 mt-4">{cards.map((card) => renderAnimeCard(card))}</div>} />
        ) : submittedQuery !== null ? (
          <section aria-label="Search results" className="search-page">
            <div className="search-page__head mb-6">
              <h2 className="search-page__title mobile-break-words text-white text-2xl font-bold">Search results for <span style={{ color: "#c9a84c" }}>"{submittedQuery}"</span></h2>
              {!searchInProgress && !searchError && <p className="text-gray-500 text-sm mt-1">{searchResults?.length ?? 0} videos found</p>}
            </div>
            {searchInProgress ? <div className="catalog-status" role="status"><Loader2 className="w-4 h-4 animate-spin" /> Searching…</div>
              : searchError ? <p role="alert" className="text-gray-400 text-sm">Search is temporarily unavailable. Please try again.</p>
                : searchResults?.length || animeMatches.length ? (
                  <>
                    {searchResults?.length ? <VideoGrid videos={searchResults} onPlay={handlePlayVideo} onShare={setShareVideo} onSave={handleSave} account={account} liveLikes={liveLikes} /> : null}
                    {animeMatches.length ? (
                      <section aria-label="Anime results" className="mt-8">
                        <h2 className="text-white font-bold text-lg mb-4">Anime results <span className="text-gray-600 text-sm">({animeMatches.length})</span></h2>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4">
                          {animeMatches.map((card) => renderAnimeCard(card))}
                        </div>
                      </section>
                    ) : null}
                  </>
                )
                  : <div className="text-center py-20"><h3 className="text-white text-xl font-bold mb-2">No results found</h3><p className="text-gray-500">Try searching for something else</p></div>}
          </section>
        ) : directWatchId ? (
          sharedVideoUnavailable && !initialLoading ? (
            <div className="flex flex-col items-center justify-center py-32 text-center">
              <h2 className="text-white text-xl font-bold mb-2">This video is currently unavailable.</h2>
              <p className="text-gray-500 text-sm mb-6">The link may be wrong, or the video was removed.</p>
              <button type="button" onClick={() => goTo("/")} className="px-6 py-3 rounded-full font-bold text-sm" style={{ background: "linear-gradient(135deg, #c9a84c, #f0d080)", color: "#000" }}>Browse videos</button>
            </div>
          ) : (
            <div className="ui-loader" role="status">
              <div className="ui-loader__stage" aria-hidden="true">
                <span className="ui-loader__ring ui-loader__ring--outer" />
                <span className="ui-loader__ring ui-loader__ring--inner" />
                <img src="/logo.png" alt="" className="ui-loader__logo" />
              </div>
              <p className="ui-loader__text">Loading video...</p>
            </div>
          )
        ) : isSearchPath(pathname) ? (
          <section aria-label="Search videos" className="py-12">
            <h1 className="text-white text-2xl font-bold">Search videos</h1>
            <p className="mt-2 text-sm text-gray-500">Enter a search in the bar above.</p>
          </section>
        ) : activeView === "Categories" ? (
          <section className="coming-soon" aria-label="Categories">
            <div className="coming-soon__icon"><Grid2X2 className="w-7 h-7" /></div>
            <p className="coming-soon__eyebrow">CATEGORIES</p>
            <h1>Coming Soon</h1>
            <p>We're getting this space ready for you.</p>
            <button type="button" onClick={() => navigate("Home")}>Back to Home</button>
          </section>
        ) : initialLoading ? (
          <div className="ui-loader" role="status">
            <div className="ui-loader__stage" aria-hidden="true">
              <span className="ui-loader__ring ui-loader__ring--outer" />
              <span className="ui-loader__ring ui-loader__ring--inner" />
              <img src="/logo.png" alt="" className="ui-loader__logo" />
            </div>
            <p className="ui-loader__text">Loading content...</p>
            <div className="ui-loader__bar" aria-hidden="true"><span /></div>
            <div className="ui-skeleton-grid" aria-hidden="true">
              {Array.from({ length: 8 }).map((_, index) => (
                <div key={index} className="skeleton-card" style={{ animationDelay: `${index * 90}ms` }}>
                  <div className="skeleton-card__thumb" />
                  <div className="skeleton-card__line skeleton-card__line--wide" />
                  <div className="skeleton-card__line" />
                </div>
              ))}
            </div>
          </div>
        ) : apiError ? (
          <div className="flex flex-col items-center justify-center py-32">
            <div className="w-20 h-20 rounded-full flex items-center justify-center mb-6" style={{ background: "rgba(239,68,68,0.1)", border: "2px solid rgba(239,68,68,0.3)" }}><WifiOff className="w-10 h-10 text-red-500" /></div>
            <h2 className="text-white text-2xl font-bold mb-2">Content Unavailable</h2>
            <p className="text-gray-500 text-sm mb-6 text-center">{catalogErrorText()}</p>
            <button type="button" onClick={retryCatalog} className="px-6 py-3 rounded-full font-bold text-sm transition-all hover:scale-105" style={{ background: "linear-gradient(135deg, #c9a84c, #f0d080)", color: "#000" }}>🔄 Retry Connection</button>
          </div>
        ) : activeView === "Home" && videos.length === 0 && catalogStatus === "complete" ? (
          <div className="flex flex-col items-center justify-center py-28">
            <div className="w-24 h-24 rounded-2xl flex items-center justify-center mb-6" style={{ background: "rgba(201,168,76,0.1)", border: "2px dashed rgba(201,168,76,0.3)" }}><Upload className="w-12 h-12" style={{ color: "#c9a84c" }} /></div>
            <h2 className="text-white text-2xl font-bold mb-2">No Videos Yet</h2>
            <p className="text-gray-500 text-sm mb-1 text-center max-w-md">New videos will appear here when available.</p>
            <div className="flex items-center gap-2 mt-3 mb-6"><Wifi className="w-4 h-4 text-green-500" /><span className="text-green-500 text-xs font-semibold">Content service available</span></div>
          </div>
        ) : activeView === "Home" ? (
          <>
            {/* Home had no h1 at all: the hero title is the video's name, so the
                page never said what the site is. This one is for the crawler and
                for a screen reader, and it stays out of the layout. */}
            <h1 className="sr-only">Intimora — free 18+ video streaming</h1>
            {videos.length > 0 && <div className="mb-10"><HeroBanner videos={videos} onPlay={handlePlayVideo} /></div>}
            {/* Directly under the hero and above the grid: All, Desi, Anime,
                Sponsored and Premium. A filter only narrows what home already
                shows — Trending, New and Exclusive keep their own tabs. */}
            {videos.length > 0 && <CategoryBar value={homeFilter} onChange={changeHomeFilter} />}
            {catalogMessage}
            {videos.length > 0 && (
              <section aria-label={homeTitle}>
                <div className="flex items-center gap-2 mb-5" style={{ color: "#c9a84c" }}>
                  <TrendingUp className="w-5 h-5" />
                  <h2 className="section-heading text-white font-bold text-xl">{homeTitle}</h2>
                  <span className="text-gray-600 text-sm ml-1">({homeCount})</span>
                </div>
                {homeFilter === "sponsored" ? (
                  sponsored.length ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4">
                      {sponsored.map((card) => <SponsoredCard key={card.id} card={card} onPlay={setActiveSponsored} />)}
                    </div>
                  ) : <p className="home-empty">No sponsored videos right now.</p>
                ) : homeFilter === "premium" ? (
                  premiumVideos.length ? (
                    <VideoGrid videos={premiumVideos.slice(0, visibleCount)} onPlay={handlePlayVideo} onShare={setShareVideo} onSave={handleSave} account={account} liveLikes={liveLikes} />
                  ) : <p className="home-empty">No premium videos yet.</p>
                ) : homeFilter === "anime" ? (
                  animeCatalogue.length || anime.length ? (
                    <>
                      {animeCatalogue.length > 0 && (
                        <VideoGrid videos={animeCatalogue.slice(0, visibleCount)} onPlay={handlePlayVideo} onShare={setShareVideo} onSave={handleSave} account={account} liveLikes={liveLikes} />
                      )}
                      {animeRows.length > 0 && (
                        <div className={`space-y-7${animeCatalogue.length ? " mt-6" : ""}`}>
                          {animeRows.map((row) => (
                            <section key={row.id} aria-label={row.title}>
                              <div className="flex items-center gap-2 mb-3">
                                <Sparkles className="w-4 h-4" style={{ color: "#c9a84c" }} />
                                <h3 className="text-white font-bold text-base">{row.title}</h3>
                                <span className="text-gray-600 text-sm">({row.cards.length})</span>
                              </div>
                              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4">
                                {row.cards.map((card) => renderAnimeCard(card))}
                              </div>
                            </section>
                          ))}
                        </div>
                      )}
                    </>
                  ) : <p className="home-empty">No anime videos yet.</p>
                ) : homeFilter === "all" ? (
                  allEntries.length ? (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4">
                        {allEntries.slice(0, visibleCount).map((entry) => {
                          if (entry.kind === "sponsored") {
                            return <SponsoredCard key={entry.card.id} card={entry.card} onPlay={setActiveSponsored} />;
                          }
                          if (entry.kind === "anime") return renderAnimeCard(entry.card);
                          return (
                            <VideoCard
                              key={entry.video.id}
                              video={liveLikes.withCount(entry.video)}
                              onPlay={handlePlayVideo}
                              onShare={setShareVideo}
                              onSave={handleSave}
                              saved={account.isSaved(entry.video.id)}
                              savePending={account.pending.has(`save:${entry.video.id}`)}
                              observeLikes={liveLikes.observe}
                            />
                          );
                        })}
                      </div>
                      {listFooter(allEntries.length)}
                    </>
                  ) : <p className="home-empty">No videos yet.</p>
                ) : homeVideos.length ? (
                  <>
                    <VideoGrid videos={homeVideos.slice(0, visibleCount)} onPlay={handlePlayVideo} onShare={setShareVideo} onSave={handleSave} account={account} liveLikes={liveLikes} sponsored={sponsored} onPlaySponsored={(card) => setActiveSponsored(card)} />
                    {listFooter(homeVideos.length)}
                  </>
                ) : <p className="home-empty">No videos in this filter yet.</p>}
              </section>
            )}
          </>
        ) : (
          <section aria-label={feedLabels[activeView].title}>
            <div className="mb-6"><h1 className="text-white text-2xl font-bold">{feedLabels[activeView].title}</h1><p className="text-gray-500 text-sm mt-1">{feedLabels[activeView].subtitle}</p></div>
            {catalogMessage}
            {catalogStatus === "complete" && (currentFeed.length
              ? <><VideoGrid videos={currentFeed.slice(0, visibleCount)} onPlay={handlePlayVideo} onShare={setShareVideo} onSave={handleSave} account={account} liveLikes={liveLikes} sponsored={sponsored} onPlaySponsored={setActiveSponsored} />{listFooter(currentFeed.length)}</>
              : <p className="text-gray-500 text-sm py-8">{feedLabels[activeView].empty}</p>)}
          </section>
        )}
        {!accountPage && submittedQuery === null && __INTIMORA_PARTNER_MODE__ === "embed" && <PartnerEmbed mode="embed" url={__INTIMORA_PARTNER_EMBED__} />}
      </main>
      <Footer />
      <GraceWidget />
      {activeVideo && <VideoPlayer key={`${activeVideo.backendBase}:${activeVideo.id}:${activeVideo.videoUrl}`} video={liveLikes.withCount(activeVideo)} startOnOpen={startVideoOnOpen} onClose={closeVideo} onShare={(video) => { setShareVideo(video); setActiveVideo(null); }} liked={account.isLiked(activeVideo.id)} saved={account.isSaved(activeVideo.id)} likePending={account.pending.has(`like:${activeVideo.id}`)} savePending={account.pending.has(`save:${activeVideo.id}`)} onLike={handleLike} onSave={handleSave} actionError={actionError} signedIn={account.status === "ready"} accountChecking={account.status === "checking"} onSignIn={signInForVideo} onRefreshVideo={refreshActiveVideo} />}
      {activeSponsored && <PartnerPlayer card={activeSponsored} onClose={() => setActiveSponsored(null)} />}
      {activeAnime && <AnimePlayer card={activeAnime} onClose={() => setActiveAnime(null)} />}
      {shareVideo && <ShareModal video={shareVideo} onClose={closeShare} />}
    </div>
  );
}

export default App;
