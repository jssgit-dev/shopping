// Keeps the page on the phone so it opens at the store without a signal.
// Serves the saved copy at once, and fetches a fresh copy in the background for next time.
// Change CACHE when the page's files change. recipes.json, plan.json and list.json are never cached here.
"use strict";

const CACHE = "rp-phone-6";
const FILES = ["./", "index.html", "app.js", "style.css", "manifest.webmanifest", "icon-192.png", "icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  // The recipe book and the synced plan and list always come from the network; the page keeps
  // its own unlocked copies.
  if (["/recipes.json", "/plan.json", "/list.json"].some((f) => url.pathname.endsWith(f))) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const saved = await cache.match(request, { ignoreSearch: true });
      const fresh = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => undefined);
      if (saved) {
        event.waitUntil(fresh);
        return saved;
      }
      return (await fresh) || (await cache.match("./")) || Response.error();
    }),
  );
});
