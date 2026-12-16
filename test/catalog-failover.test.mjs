import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backendA = "https://empty-backend.example";
const backendB = "https://healthy-backend.example";

test("an empty first catalogue page moves to another healthy server", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let discoveries = 0;
  globalThis.fetch = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes("/api/get-server")) {
      discoveries += 1;
      return Response.json({ ok: true, data: { server: discoveries === 1 ? backendA : backendB, php: false } });
    }
    if (target.startsWith(backendA)) {
      return Response.json({ ok: true, data: { videos: [], nextCursor: null } });
    }
    if (target.startsWith(backendB)) {
      return Response.json({
        ok: true,
        data: { videos: [{ id: "healthy-1", title: "Healthy video", views: 1 }], nextCursor: null },
      });
    }
    throw new Error(`unexpected request ${target}`);
  };

  const vite = await createServer({
    configFile: path.join(root, "vite.config.ts"),
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false },
  });
  try {
    const api = await vite.ssrLoadModule("/src/services/api.ts");
    const response = await api.fetchVideos(null, 50);
    assert.equal(response.data.backend, backendB, "the healthy server supplied the page");
    assert.deepEqual(response.data.videos.map((video) => video.id), ["healthy-1"]);
    assert.equal(discoveries, 2, "the empty server was cooled down and discovery asked again");
    assert.ok(calls.some((url) => url.startsWith(backendA)), "the empty server was tried once");
    assert.ok(!calls.some((url) => url.startsWith(backendA) && url.includes("cursor")), "it was not reused");
  } finally {
    globalThis.fetch = originalFetch;
    await vite.close();
  }
});
