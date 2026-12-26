import { publicBackendBase } from "./public-url.mjs";

// The load balancer may name a different server on the next page load, but an
// account's record lives on the server that created it. Remember that server per
// Firebase uid so a signed-in visitor keeps talking to the host that holds their
// account instead of being sent back to the profile form by another server.
// Only the backend origin is stored: never a token, profile or code.
const KEY = "intimora_account_backend_v1";
const MAX_ENTRIES = 8;

function store() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readAll() {
  const storage = store();
  if (!storage) return {};
  try {
    const parsed = JSON.parse(storage.getItem(KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(map) {
  const storage = store();
  if (!storage) return;
  try { storage.setItem(KEY, JSON.stringify(map)); } catch { /* Storage can be full or blocked. */ }
}

export function accountBackendFor(uid) {
  if (typeof uid !== "string" || !uid || uid.length > 128) return null;
  const map = readAll();
  const value = Object.prototype.hasOwnProperty.call(map, uid) ? map[uid] : null;
  return publicBackendBase(value);
}

export function rememberAccountBackend(uid, backend) {
  if (typeof uid !== "string" || !uid || uid.length > 128) return;
  const base = publicBackendBase(backend);
  if (!base) return;
  const map = readAll();
  // Re-insert so the newest entry is kept when the list is trimmed.
  delete map[uid];
  map[uid] = base;
  const keys = Object.keys(map);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete map[key];
  writeAll(map);
}
