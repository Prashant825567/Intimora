// Media elements must never be forced into CORS mode here. The direct BestFile
// Backblaze links do not send Access-Control-Allow-Origin, and a `crossorigin`
// attribute turns that into a hard media error even though a plain <video>
// request would play the bytes normally. It also strips the PHP host's session
// cookie from a no-cors request, so the PHP host needs a plain request too.
//
// The selected PHP origin is still remembered for the rest of the app; only the
// media attribute decision is uniform: no CORS attribute for any media source.
const state = { phpOrigin: null };

export function setPhpMediaOrigin(origin) {
  let value = null;
  if (typeof origin === "string" && origin) {
    try {
      value = new URL(origin).origin;
    } catch {
      value = null;
    }
  }
  state.phpOrigin = value;
}

export function activePhpOrigin() {
  return state.phpOrigin;
}

// Kept as a function because every media element reads it in one place. A plain
// media load carries cookies for its own origin and is not blocked by a CDN that
// offers no CORS headers.
export function mediaCrossOrigin(_url) {
  return undefined;
}
