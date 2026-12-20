/* Service worker: makes the dashboard open offline and installable as a phone app.
   - Pages and files from this site: network first (so edits show up at once),
     falling back to the saved copy when offline.
   - Google Fonts: saved copy first (they never change).
   - Everything else (Supabase sync, YouTube) is left alone: never cached.
   Bump VERSION when the list of files changes. */
var VERSION = 'dash-v18';
var CORE = [
  './', 'index.html', 'calendar.html', 'tasks.html', 'weight-loss-tracker.html', 'diet-plan.html',
  'Daily_Exercise.html', 'Tracker_Habit.html', 'skincare.html', 'haircare.html', 'exam-tracker.html', 'courses.html',
  'medication.html', 'money.html', 'profile.html', 'nav.js', 'theme.css', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) {
    // One missing file must not stop the rest from being saved.
    return Promise.all(CORE.map(function (u) { return c.add(u).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);

  if (url.origin === self.location.origin) {
    e.respondWith(
      // cache:'no-cache' = always ask the server if the file changed (GitHub Pages
      // otherwise lets the browser reuse its copy for 10 minutes after an update).
      fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (res) {
        if (res && res.ok) { var copy = res.clone(); caches.open(VERSION).then(function (c) { c.put(req, copy); }); }
        return res;
      }).catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (hit) {
          return hit || (req.mode === 'navigate' ? caches.match('index.html') : Response.error());
        });
      })
    );
    return;
  }

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.match(req).then(function (hit) {
      return hit || fetch(req).then(function (res) {
        var copy = res.clone(); caches.open(VERSION).then(function (c) { c.put(req, copy); }); return res;
      });
    }));
  }
  // Anything else: the browser handles it normally (no caching).
});
