// Run Log offline support. Keeps the last copy of the page, its files and your data, so the app still opens
// (read-only, plus edits queued on the page) when the Pi can't be reached. Served at /sw.js so it covers the whole site.
const CACHE = "runlog-v1";
const TIMEOUT_MS = 6000;           // a Pi that's switched off can hang rather than fail: give up and use the saved copy

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

// The page sends the URLs it has already loaded (before this worker was running), and "clear" on sign-out.
self.addEventListener("message", (e) => {
  if (e.data === "clear") e.waitUntil(caches.delete(CACHE));
  else if (Array.isArray(e.data?.cache)) e.waitUntil(Promise.all(e.data.cache.map(async (u) => {
    try { await save(new Request(u), await fetch(u)); } catch { /* offline: try again next time */ }
  })));
});

const keyFor = (req) => {
  const u = new URL(req.url);
  return req.mode === "navigate" || u.pathname === "/" ? new Request("/") : new Request(u.pathname + u.search);
};

async function save(req, res) {
  // never keep sign-in redirects, errors or another site's responses
  if (!res.ok || res.redirected || res.type !== "basic") return;
  const c = await caches.open(CACHE), key = keyFor(req), path = new URL(key.url).pathname;
  if (path.startsWith("/static/")) {        // a new ?v= replaces the old copy of the same file
    for (const k of await c.keys()) if (new URL(k.url).pathname === path && k.url !== key.url) await c.delete(k);
  }
  const headers = new Headers(res.headers);
  headers.set("x-saved-at", new Date().toISOString());
  await c.put(key, new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers }));
}

async function fromCache(req) {
  const hit = await caches.match(keyFor(req));
  if (!hit) return null;
  const headers = new Headers(hit.headers);
  headers.delete("x-refreshing");            // that was about the moment it was saved
  headers.set("x-offline", "1");             // tells the page it's looking at a saved copy
  return new Response(await hit.blob(), { status: hit.status, headers });
}

// How long to wait for the Pi before using the saved copy, and when to ask a second time if it hasn't answered. The page
// draws its saved data straight away, so data can wait longer than the page itself. A run's detail may have to be
// downloaded from Garmin the first time it's opened, so that's only asked for again if it fails.
const waitFor = (req) => /^\/api\/runs\/[^/]+\/detail$/.test(new URL(req.url).pathname) ? { again: Infinity, most: 40000 }
  : req.mode === "navigate" ? { again: 2500, most: TIMEOUT_MS } : { again: 4000, most: 15000 };

// Ask the Pi, and once more if that fails or is slow: a phone reopening the app often sends its first request down a
// connection that died while it was asleep. The first good answer wins; it only fails once both have, or time's up.
function ask(req) {
  const { again, most } = waitFor(req);
  return new Promise((resolve, reject) => {
    let tries = 0, failed = 0;
    const timers = [setTimeout(() => finish(reject, new Error("timeout")), most)];
    const finish = (how, what) => { timers.forEach(clearTimeout); tries = 2; how(what); };
    const go = () => {
      if (tries >= 2) return;
      tries++;
      fetch(req).then((res) => {
        if ([502, 503, 504].includes(res.status)) throw new Error("server down");   // e.g. the container restarting
        finish(resolve, res);
      }).catch((err) => { if (++failed >= 2) finish(reject, err); else timers.push(setTimeout(go, 500)); });
    };
    go();
    if (again < most) timers.push(setTimeout(go, again));
  });
}

async function networkFirst(req) {
  try {
    const res = await ask(req);
    save(req, res.clone());
    return res;
  } catch {
    const hit = await fromCache(req);
    if (hit) return hit;
    if (req.mode === "navigate") return new Response(`<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1">
      <body style="font:16px system-ui;padding:40px 24px;background:#111213;color:#efefef"><h1 style="font-size:20px">Run Log is offline</h1>
      <p>It hasn't been opened on this device with a connection yet, so there's nothing saved to show. Try again when you're online.</p>`,
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
    return new Response(JSON.stringify({ error: "You're offline and this hasn't been saved on this device yet.", offline: true }),
      { status: 503, headers: { "Content-Type": "application/json", "x-offline": "1" } });
  }
}

async function cacheFirst(req) {
  const hit = await caches.match(keyFor(req));
  if (hit) return hit;
  const res = await fetch(req);
  save(req, res.clone());
  return res;
}

self.addEventListener("fetch", (e) => {
  const req = e.request, u = new URL(req.url);
  if (req.method !== "GET" || u.origin !== location.origin) return;           // edits and map tiles go straight out
  if (["/login", "/logout", "/sw.js", "/healthz", "/backup/download"].includes(u.pathname)) return;
  if (u.pathname.startsWith("/static/")) e.respondWith(cacheFirst(req));
  else if (/^\/media\/[0-9a-f]+-t\.jpg$/.test(u.pathname)) e.respondWith(cacheFirst(req));   // photo thumbnails never change: keep them for offline
  else if (req.mode === "navigate" || u.pathname === "/" || u.pathname.startsWith("/api/") || u.pathname === "/manifest.webmanifest") e.respondWith(networkFirst(req));
});

// Notifications (push.py): show what the Pi sent, and open the page it points to when tapped
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data?.json() || {}; } catch { d = { body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "Run Log", {
    body: d.body || "", data: { url: d.url || "/" }, icon: "/static/icons/icon-192.png",
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "/", self.location.origin).href;
  e.waitUntil((async () => {
    for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
      if (new URL(c.url).origin === self.location.origin) { await c.focus(); return c.navigate(url); }
    }
    return self.clients.openWindow(url);
  })());
});
