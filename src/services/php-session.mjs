// Which backend the visitor is on, and whether it is the kind that hides data
// behind its own browser check.
//
// The load balancer answers `{ ok: true, data: { server, php } }`. `php: true`
// means the server answers cookie-less requests with an HTML check, so it is
// called directly with its session cookie, and (only) that host may send the
// browser through its own unlock page once. `php: false` (or a missing flag)
// means an ordinary API: no cookies, no redirect — just the direct call.
//
// There is no proxy anywhere in this path: the visitor's browser is the only
// client of the PHP host.
import {
  PHP_ORIGIN_OVERRIDE,
  UNLOCK_FRESH_MS,
  UNLOCK_MAX_TRIES,
  UNLOCK_MIN_GAP_MS,
  UNLOCK_RETRY_MS,
  UNLOCK_SPLASH_MS,
} from "../config/php-backend.mjs";
import { recordDiagnostic } from "./diagnostics.mjs";
import { setPhpMediaOrigin } from "./media-credentials.mjs";
import {
  clearUnlockAttempt,
  confirmUnlockSession,
  hasProvenSession,
  requestUnlockNavigation,
  shouldRequestUnlock,
} from "./unlock.mjs";

const state = { backend: null, php: false };
// Why the last PHP call failed, in the three shapes that matter: the host's own
// check page, a request the browser refused to hand over, or an error status.
let lastFailure = null;
// One navigation per page: parallel requests that all hit the check must not
// each ask for a redirect.
let leaving = false;

export function setActiveTarget(target) {
  const backend = typeof target?.backend === "string" ? target.backend : null;
  const php = target?.php === true || Boolean(PHP_ORIGIN_OVERRIDE);
  state.backend = backend;
  state.php = php && Boolean(backend);
  recordDiagnostic("target", { backend: state.backend ?? "", php: state.php });
  // Media from a PHP host must drop its CORS attribute, or the cookie never goes.
  setPhpMediaOrigin(state.php ? backend : null);
}

export function activeTarget() {
  return { backend: state.backend, php: state.php };
}

export function isPhpBackend(origin) {
  return state.php && Boolean(origin) && origin === state.backend;
}

// True while the host's session is missing or unproven. The result drives the
// message on screen, never a redirect by itself.
export function phpSessionPending({ storage, now, freshMs = UNLOCK_FRESH_MS } = {}) {
  if (!state.php || !state.backend) return false;
  return shouldRequestUnlock({
    storage,
    now,
    freshMs,
    retryMs: UNLOCK_RETRY_MS,
    maxTries: UNLOCK_MAX_TRIES,
    minGapMs: UNLOCK_MIN_GAP_MS,
  });
}

// One navigation per page load. The identity host's check page and the catalogue
// host's check page are two paths into the same trip, and a second
// `location.assign` only cuts the first one short — so whichever path asks first
// owns the navigation and the other one waits for the page that comes back.
export function isUnlockNavigationPending() {
  return leaving;
}

export function claimUnlockNavigation() {
  if (leaving) return false;
  leaving = true;
  return true;
}

// Returns true when the browser was sent to the host's own unlock page. Only a
// PHP backend ever gets here, and the attempt budget is bounded, so the redirect
// can never loop.
export function requestPhpUnlock(navigation = {}, storage) {
  if (!state.php || !state.backend || leaving) return false;
  // A refusal with no CORS header is normally the host's own server problem, and
  // its cookie page cannot fix that. But a host that has never proven a session
  // looks exactly the same when the browser sends no cookie at all — on a PHP
  // host that is worth exactly one attempt, and the cookie budget below makes
  // sure it stays one.
  const corsOnly = navigation.cors === true && navigation.challenge !== true;
  const store = storage !== undefined ? storage : navigation.storage;
  if (corsOnly && hasProvenSession({ storage: store })) {
    recordDiagnostic("unlock-skipped", { reason: "cors-after-proven-session" });
    return false;
  }
  recordDiagnostic("unlock", { reason: lastFailure?.kind ?? "first-attempt" });
  const requested = requestUnlockNavigation({
    phpOrigin: state.backend,
    freshMs: UNLOCK_FRESH_MS,
    retryMs: UNLOCK_RETRY_MS,
    // A request the browser refused to hand over (a missing CORS header) is not
    // something the host's cookie page can fix, so it is remembered as such.
    blocked: navigation.challenge === false,
    maxTries: UNLOCK_MAX_TRIES,
    minGapMs: UNLOCK_MIN_GAP_MS,
    splashMs: UNLOCK_SPLASH_MS,
    ...navigation,
  });
  if (requested) leaving = true;
  return requested;
}

// Called for every direct call that ends badly on this host.
export function notePhpFailure(detail) {
  if (!state.php) return;
  const kind = detail?.shape ? "shape"
    : detail?.cors ? "blocked"
      : detail?.challenge ? "check-page"
        : detail?.blocked ? "blocked"
          : detail?.status ? "status" : "unknown";
  lastFailure = {
    kind,
    status: typeof detail?.status === "number" ? detail.status : undefined,
    path: typeof detail?.path === "string" ? detail.path : undefined,
  };
  recordDiagnostic("php-failure", { kind, status: lastFailure.status, path: lastFailure.path });
}

// The reason to show instead of "we could not load content".
export function phpFailureReason() {
  return lastFailure ? { ...lastFailure } : null;
}

function clearFailure() {
  lastFailure = null;
}

// A PHP answer that actually arrived is proof the cookie works: the window is
// quiet until the host's session would have expired.
export function confirmPhpSession({ storage, now } = {}) {
  if (!state.php) return;
  confirmUnlockSession(storage, now === undefined ? {} : { now });
  leaving = false;
  clearFailure();
}

// The visitor asked to try again ("Retry Connection"): give the unlock its full
// budget back instead of leaving the page dead for six hours.
export function resetPhpSession(storage) {
  clearUnlockAttempt(storage);
  leaving = false;
  clearFailure();
}

// Quiet unlock: the hosting check runs inside a hidden iframe on this page, so
// the visitor's playback and scroll are never interrupted by a reload. The
// iframe visits the PHP host's own `/__unlock` route (which re-issues the
// cookie for cross-site use) and then lands on that host's `/api/health`. The
// parent polls the health route with the cookie until it answers JSON.
export async function preparePhpHost(origin, { timeoutMs = 8000, pollMs = 400 } = {}) {
  if (!state.php || !state.backend || state.backend !== origin) return false;
  if (typeof document === "undefined" || !document.body) return false;
  if (hasProvenSession({ storage: undefined })) return true;
  const probe = async () => {
    try {
      const res = await fetch(`${origin}/api/health`, {
        mode: "cors", credentials: "include", cache: "no-store", referrerPolicy: "no-referrer",
      });
      if (!res.ok) return false;
      const body = await res.json();
      return body && body.ok === true;
    } catch { return false; }
  };
  if (await probe()) { confirmPhpSession(); return true; }
  // The iframe goes through the host's own check page once, then our unlock
  // route re-sets the cookie with SameSite=None and returns to the host itself.
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;border:0;left:-9999px;top:-9999px;";
  // The unlock route only returns to the public site (or, on newer PHP files,
  // the host itself). A tiny same-site image is the lightest return page.
  const host = typeof location === "undefined" ? "intimora.net" : location.hostname;
  const site = host === "intimora.net" || host === "intimora.tg" ? location.origin : "https://intimora.net";
  const back = `${site}/logo.png`;
  frame.src = `${origin}/__unlock?back=${encodeURIComponent(back)}`;
  document.body.appendChild(frame);
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  try {
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      if (await probe()) { confirmPhpSession(); return true; }
    }
    return false;
  } finally {
    try { frame.remove(); } catch { /* already gone */ }
  }
}
