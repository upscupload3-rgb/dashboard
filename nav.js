/* =====================================================================
   nav.js — shared top bar for every page of the dashboard.
   Plain links, the current page highlighted, and Cloud Sync (Backup /
   Restore helpers are used by the Profile page): your data is kept in an online database
   (Supabase) so the PC and the phone app always see the same thing.

   How sync works:
   - Every page keeps saving to the browser's localStorage, exactly as before.
   - This file notices each save, stamps that item with the time, and
     uploads it. Other devices download what's new every ~20 seconds and
     whenever the app comes back to the screen.
   - Per-item "newest edit wins": two devices editing DIFFERENT things never
     clobber each other; only an edit to the SAME item on both picks a winner.
   - Works offline: edits wait on the device and upload when it's back online.
   - The first time a device signs in, the cloud copy wins for every item the
     cloud already has (so a fresh phone can't overwrite your real data with
     a page's default starter data). Items only this device has get uploaded.

   To include on a page:  <script src="nav.js"></script>
   ===================================================================== */
(function () {
  /* ---- Cloud settings: fill these in from Supabase -> Project Settings -> API.
         The "anon public" key is designed to be public; your data is still
         protected by your login and the database's row rules. ---- */
  var SUPABASE_URL = 'https://aywlflefudfukbiucwwn.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_c4wOfJc6jXQo59hvy16_hQ_Xt3lXMiN';   // publishable key (safe to be public)

  var PAGES = [
    { file: 'index.html',                label: 'Home' },
    { file: 'calendar.html',             label: 'Calendar' },
    { file: 'Tracker_Habit.html',        label: 'Habit Tracker' },
    { file: 'weight-loss-tracker.html',  label: 'Weight Loss' },
    { file: 'Daily_Exercise.html',       label: 'Exercise' },
    { file: 'tasks.html',                label: 'Work To Do' },
    { file: 'diet-plan.html',            label: 'Diet Plan' },
    { file: 'skincare.html',             label: 'Skincare' },
    { file: 'haircare.html',             label: 'Hair Care' },
    { file: 'exam-tracker.html',         label: 'Exam Ledger' },
    { file: 'courses.html',              label: 'Online Courses' },
    { file: 'medication.html',           label: 'Medication' },
    { file: 'money.html',                label: 'Money' }
  ];

  var KEYTIMES_KEY = '__syncKeyTimes';   // per-item last-modified time
  var SESSION_KEY  = '__cloudSession';   // login tokens (this device only)
  var DIRTY_KEY    = '__cloudDirty';     // items changed here, not yet uploaded
  var LASTREV_KEY  = '__cloudLastRev';   // how far we've downloaded
  var LASTSYNC_KEY = '__cloudLastSync';  // time of last successful sync (display only)
  var LASTBACKUP_KEY = 'dashboard.lastBackup';  // when Backup was last pressed (synced, so every device knows)
  var backupNow = null, restoreFrom = null;     // set once the top bar is built
  // Bookkeeping keys: never synced, never put in backups.
  var META_KEYS = {
    '__syncKeyTimes': 1, '__lastAppliedSyncedAt': 1, '__cloudSession': 1, '__cloudDirty': 1,
    '__cloudLastRev': 1, '__cloudLastSync': 1, '_meta': 1, '_syncedAt': 1
  };
  var RECHECK_MS = 20000;
  var CONFIGURED = !!(SUPABASE_URL && SUPABASE_KEY);
  SUPABASE_URL = SUPABASE_URL.replace(/\/+$/, '');

  function here() {
    var f = (location.pathname.split('/').pop() || '').toLowerCase();
    return f || 'index.html';
  }

  /* ---------------- localStorage access (unpatched originals) ---------------- */
  var origGetItem, origSet, origRemove, STORAGE_OK = false;
  try {
    origGetItem = localStorage.getItem.bind(localStorage);
    origSet = localStorage.setItem.bind(localStorage);
    origRemove = localStorage.removeItem.bind(localStorage);
    STORAGE_OK = true;
  } catch (e) {}

  function readJSON(k, dflt) {
    try { var v = JSON.parse(origGetItem(k)); return v == null ? dflt : v; } catch (e) { return dflt; }
  }
  function writeJSON(k, v) { try { origSet(k, JSON.stringify(v)); } catch (e) {} }

  function collectAll() {
    var o = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!META_KEYS[k]) o[k] = origGetItem(k);
      }
    } catch (e) {}
    return o;
  }

  // Record that item k changed on this device just now, and queue an upload.
  function touch(k) {
    var kt = readJSON(KEYTIMES_KEY, {});
    var now = Date.now();
    kt[k] = Math.max(now, (kt[k] || 0) + 1);
    writeJSON(KEYTIMES_KEY, kt);
    var d = readJSON(DIRTY_KEY, {}); d[k] = 1; writeJSON(DIRTY_KEY, d);
    scheduleSync(1200);
  }

  // Patch localStorage so ANY page's saves are noticed. Saves that don't
  // actually change anything (pages re-saving on load) are ignored.
  if (STORAGE_OK) {
    try {
      localStorage.setItem = function (k, v) {
        var before = origGetItem(k);
        origSet(k, v);
        if (!META_KEYS[k] && before !== String(v)) touch(k);
      };
      localStorage.removeItem = function (k) {
        var before = origGetItem(k);
        origRemove(k);
        if (!META_KEYS[k] && before !== null) touch(k);
      };
    } catch (e) {}
  }

  /* ---------------- Supabase: login ---------------- */
  function getSession() { return readJSON(SESSION_KEY, null); }
  function saveSession(r) {
    var s = {
      access_token: r.access_token,
      refresh_token: r.refresh_token,
      expires_at: r.expires_at || (Math.floor(Date.now() / 1000) + (r.expires_in || 3600)),
      email: (r.user && r.user.email) || (getSession() || {}).email || ''
    };
    writeJSON(SESSION_KEY, s);
    return s;
  }
  function clearSession() { try { origRemove(SESSION_KEY); } catch (e) {} }

  function http(method, path, body, token, extra) {
    var headers = { 'apikey': SUPABASE_KEY, 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    if (extra) Object.keys(extra).forEach(function (h) { headers[h] = extra[h]; });
    return fetch(SUPABASE_URL + path, {
      method: method,
      headers: headers,
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      return res.text().then(function (txt) {
        var data = null; try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = txt; }
        if (!res.ok) {
          var err = new Error((data && (data.error_description || data.msg || data.message)) || ('HTTP ' + res.status));
          err.status = res.status; throw err;
        }
        return data;
      });
    });
  }

  function signIn(email, password) {
    return http('POST', '/auth/v1/token?grant_type=password', { email: email, password: password }).then(saveSession);
  }

  var refreshing = null;
  // Returns a usable access token, refreshing it if it's about to expire.
  // Rejects with err.signedOut=true if the login is no longer valid.
  function accessToken() {
    var s = getSession();
    if (!s) { var e0 = new Error('signed out'); e0.signedOut = true; return Promise.reject(e0); }
    if (s.expires_at - 90 > Date.now() / 1000) return Promise.resolve(s.access_token);
    if (refreshing) return refreshing;
    refreshing = http('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh_token })
      .then(function (r) { return saveSession(r).access_token; })
      .catch(function (err) {
        // Another tab may have refreshed it first; use theirs if so.
        var s2 = getSession();
        if (s2 && s2.refresh_token !== s.refresh_token && s2.expires_at - 90 > Date.now() / 1000) return s2.access_token;
        if (err.status === 400 || err.status === 401) { clearSession(); err.signedOut = true; }
        throw err;
      })
      .then(function (t) { refreshing = null; return t; }, function (e) { refreshing = null; throw e; });
    return refreshing;
  }

  /* ---------------- Supabase: sync ---------------- */
  // Download everything newer than what we've already seen and apply it.
  // Returns true if any data on this device changed.
  function pull(token) {
    var lastRevRaw = origGetItem(LASTREV_KEY);
    var firstSync = lastRevRaw === null;
    var lastRev = Number(lastRevRaw) || 0;
    var changed = false;
    var seenRemote = {};

    function page() {
      return http('GET', '/rest/v1/kv?select=key,value,updated_at,rev&rev=gt.' + lastRev + '&order=rev.asc&limit=1000', null, token)
        .then(function (rows) {
          var kt = readJSON(KEYTIMES_KEY, {});
          var dirty = readJSON(DIRTY_KEY, {});
          rows.forEach(function (r) {
            var k = r.key, t = Number(r.updated_at) || 0;
            seenRemote[k] = 1;
            if (META_KEYS[k]) return;
            if (firstSync || t > (kt[k] || 0)) {
              var cur = origGetItem(k);
              if (r.value === null) { if (cur !== null) { origRemove(k); changed = true; } }
              else if (cur !== r.value) { origSet(k, r.value); changed = true; }
              kt[k] = t;
              delete dirty[k]; // cloud copy is newer: nothing of ours to upload for this item
            }
            if (Number(r.rev) > lastRev) lastRev = Number(r.rev);
          });
          writeJSON(KEYTIMES_KEY, kt);
          writeJSON(DIRTY_KEY, dirty);
          try { origSet(LASTREV_KEY, String(lastRev)); } catch (e) {}
          if (rows.length === 1000) return page();
        });
    }

    return page().then(function () {
      if (firstSync) {
        // Upload everything this device has that the cloud doesn't.
        var kt = readJSON(KEYTIMES_KEY, {}), dirty = readJSON(DIRTY_KEY, {}), now = Date.now();
        Object.keys(collectAll()).forEach(function (k) {
          if (!seenRemote[k]) { dirty[k] = 1; if (!kt[k]) kt[k] = now; }
        });
        writeJSON(KEYTIMES_KEY, kt);
        writeJSON(DIRTY_KEY, dirty);
      }
      return changed;
    });
  }

  // Upload items changed on this device.
  function push(token) {
    var dirty = readJSON(DIRTY_KEY, {});
    var keys = Object.keys(dirty);
    if (!keys.length) return Promise.resolve();
    var kt = readJSON(KEYTIMES_KEY, {});
    var now = Date.now();
    var items = keys.map(function (k) {
      return { key: k, value: origGetItem(k), updated_at: kt[k] || now };
    });
    return http('POST', '/rest/v1/rpc/kv_put', { items: items }, token).then(function () {
      // Clear only what we uploaded; anything edited again meanwhile stays queued.
      var kt2 = readJSON(KEYTIMES_KEY, {}), d2 = readJSON(DIRTY_KEY, {});
      items.forEach(function (it) { if ((kt2[it.key] || now) === it.updated_at) delete d2[it.key]; });
      writeJSON(DIRTY_KEY, d2);
    });
  }

  var syncTimer = null, syncing = false, syncAgain = false, recheckTimer = null;

  function scheduleSync(delay) {
    if (!CONFIGURED || !getSession()) return;
    setSyncStatus('saving');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { syncNow(false); }, delay || 0);
  }

  // Pull, then push. isInitial=true (page just opened): if anything changed,
  // reload once so the page draws the fresh data. Otherwise show a banner.
  function syncNow(isInitial) {
    if (!CONFIGURED) { setSyncStatus('not-configured'); return Promise.resolve(); }
    if (!getSession()) { setSyncStatus('signed-out'); return Promise.resolve(); }
    if (syncing) { syncAgain = true; return Promise.resolve(); }
    syncing = true;
    var changed = false;
    return accessToken()
      .then(function (token) {
        return pull(token).then(function (c) { changed = c; return push(token); });
      })
      .then(function () {
        try { origSet(LASTSYNC_KEY, String(Date.now())); } catch (e) {}
        setSyncStatus('ok');
        if (changed) {
          if (isInitial) {
            var flag = 'cloud-reload-' + origGetItem(LASTREV_KEY);
            if (!sessionStorage.getItem(flag)) { sessionStorage.setItem(flag, '1'); location.reload(); }
          } else {
            showUpdateBanner();
          }
        }
      })
      .catch(function (err) {
        if (err && err.signedOut) { setSyncStatus('signed-out'); return; }
        setSyncStatus(navigator.onLine === false ? 'offline' : 'error');
        clearTimeout(syncTimer);
        syncTimer = setTimeout(function () { syncNow(false); }, 15000);
      })
      .then(function () {
        syncing = false;
        if (syncAgain) { syncAgain = false; scheduleSync(300); }
      });
  }

  function startPeriodicRecheck() {
    clearInterval(recheckTimer);
    recheckTimer = setInterval(function () { if (!document.hidden) syncNow(false); }, RECHECK_MS);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) syncNow(false); });
  window.addEventListener('online', function () { syncNow(false); });

  function showUpdateBanner() {
    if (document.getElementById('syncUpdateBanner')) return;
    var b = document.createElement('div');
    b.id = 'syncUpdateBanner';
    b.innerHTML = 'Updated from another device. <button id="syncBannerRefresh">Refresh</button>' +
      '<button id="syncBannerDismiss" aria-label="Dismiss">&times;</button>';
    var nav = document.getElementById('app-nav');
    document.body.insertBefore(b, nav ? nav.nextSibling : document.body.firstChild);
    document.getElementById('syncBannerRefresh').addEventListener('click', function () { location.reload(); });
    document.getElementById('syncBannerDismiss').addEventListener('click', function () { b.remove(); });
  }

  function setSyncStatus(state) {
    var pill = document.getElementById('syncPill');
    var panel = document.getElementById('syncPanel');
    if (!pill) return;
    var map = {
      'not-configured': { text: 'Cloud sync: not set up', cls: 'off' },
      'signed-out':     { text: 'Sign in to sync', cls: 'warn' },
      'saving':         { text: 'Saving…', cls: 'ok' },
      'ok':             { text: 'Synced ✓', cls: 'ok' },
      'offline':        { text: 'Offline — will sync', cls: 'warn' },
      'error':          { text: 'Sync error — retrying', cls: 'warn' }
    };
    var m = map[state] || map['signed-out'];
    pill.textContent = m.text;
    pill.className = 'dbtn sync-pill ' + m.cls;
    if (panel) {
      var mode = state === 'not-configured' ? 'not-configured' : (getSession() ? 'signed-in' : 'signed-out');
      panel.setAttribute('data-mode', mode);
      var who = document.getElementById('syncWho');
      if (who && getSession()) {
        var last = Number(origGetItem(LASTSYNC_KEY)) || 0;
        who.textContent = 'Signed in as ' + (getSession().email || 'you') + '.' +
          (last ? ' Last synced ' + new Date(last).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) + '.' : '');
      }
    }
  }

  /* ---------------- the top bar ---------------- */
  function build() {
    if (document.getElementById('app-nav')) return;
    var cur = here();

    var css = document.createElement('style');
    css.textContent =
      '#app-nav{position:sticky;top:0;z-index:9999;background:#fff;border-bottom:1px solid #e4e0d7;' +
        'box-shadow:0 1px 0 rgba(0,0,0,.02);font-family:"Inter",system-ui,sans-serif;}' +
      '#app-nav .nav-row{max-width:1280px;margin:0 auto;display:flex;align-items:center;gap:14px;padding:8px 16px;flex-wrap:wrap;}' +
      '#app-nav .brand{display:flex;align-items:center;gap:9px;font-family:"Fraunces",Georgia,serif;font-weight:700;font-size:18px;white-space:nowrap;color:#23222e;text-decoration:none;border-radius:9px;padding:4px 8px;margin:-4px -8px;}' +
      '#app-nav .brand.active{background:#e7f4f0;color:#1f6b5e;}' +
      '#app-nav .brand .dot{width:11px;height:11px;border-radius:50%;background:linear-gradient(135deg,#6fc3b3,#e8a13a);display:inline-block;}' +
      '#app-nav nav{display:flex;flex-wrap:wrap;gap:3px;flex:1 1 520px;min-width:0;}' +
      '#app-nav a.tab{font-weight:600;font-size:13.5px;color:#83828e;padding:8px 12px;border-radius:9px;white-space:nowrap;text-decoration:none;transition:.15s;}' +
      '#app-nav a.tab:hover{background:#f4f2ec;color:#23222e;}' +
      '#app-nav a.tab.active{background:#e7f4f0;color:#1f6b5e;}' +
      '#app-nav .data{display:flex;align-items:center;gap:7px;flex-wrap:wrap;position:relative;}' +
      '#app-nav .dbtn{font:inherit;font-weight:600;font-size:13px;cursor:pointer;border:1px solid #e4e0d7;background:#fff;color:#23222e;border-radius:9px;padding:7px 12px;transition:.15s;}' +
      '#app-nav .dbtn:hover{background:#f6f4ee;}' +
      '#app-nav .dstat{font-size:12px;font-weight:600;border-radius:999px;padding:4px 10px;background:#dcecc9;color:#3f7d57;display:none;}' +
      '#app-nav .sync-pill.off{color:#83828e;}' +
      '#app-nav .sync-pill.ok{background:#e7f4f0;border-color:#cfe9e2;color:#1f6b5e;}' +
      '#app-nav .sync-pill.warn{background:#fbf0db;border-color:#f0e0ba;color:#8a5a12;}' +
      '#syncPanel{display:none;position:absolute;top:calc(100% + 8px);right:0;background:#fff;border:1px solid #e4e0d7;' +
        'border-radius:12px;box-shadow:0 10px 26px rgba(35,34,46,.14);padding:14px;width:270px;max-width:calc(100vw - 24px);z-index:10000;}' +
      '#syncPanel.open{display:block;}' +
      '#syncPanel p{margin:0 0 10px;font-size:12.5px;color:#5a5966;line-height:1.5;}' +
      '#syncPanel input{display:block;width:100%;box-sizing:border-box;margin-bottom:8px;font:inherit;font-size:14px;' +
        'border:1px solid #e4e0d7;border-radius:8px;padding:9px 10px;color:#23222e;}' +
      '#syncPanel button{display:block;width:100%;margin-bottom:7px;font:inherit;font-weight:600;font-size:13px;' +
        'cursor:pointer;border:1px solid #e4e0d7;background:#fff;border-radius:8px;padding:9px 10px;color:#23222e;}' +
      '#syncPanel button.primary{background:#1f6b5e;border-color:#1f6b5e;color:#fff;}' +
      '#syncPanel button:hover{filter:brightness(.97);}' +
      '#syncPanel button.danger{color:#c0444a;}' +
      '#syncPanel .err{color:#c0444a;font-weight:600;min-height:0;}' +
      '#syncPanel .mode{display:none;}' +
      '#syncPanel[data-mode="not-configured"] .m-nc,#syncPanel[data-mode="signed-out"] .m-out,#syncPanel[data-mode="signed-in"] .m-in{display:block;}' +
      '#syncUpdateBanner{max-width:1280px;margin:0 auto;padding:8px 16px;background:#fbf0db;color:#8a5a12;' +
        'font-family:"Inter",system-ui,sans-serif;font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:10px;}' +
      '#syncUpdateBanner button{font:inherit;font-weight:700;cursor:pointer;border:1px solid #f0e0ba;background:#fff;' +
        'border-radius:7px;padding:4px 10px;color:#8a5a12;}' +
      '#syncUpdateBanner #syncBannerDismiss{margin-left:auto;border:none;background:none;font-size:16px;padding:0 4px;}' +
      // Phone: tabs become one swipeable row instead of wrapping onto many lines.
      '@media(max-width:760px){' +
        '#app-nav .nav-row{gap:8px;padding:8px 12px;}' +
        '#app-nav nav{order:3;flex:1 1 100%;flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;margin:0 -12px;padding:0 12px;}' +
        '#app-nav nav::-webkit-scrollbar{display:none;}' +
        '#app-nav .data{margin-left:auto;}' +
      '}';
    document.head.appendChild(css);

    var header = document.createElement('header');
    header.id = 'app-nav';

    var links = PAGES.map(function (p) {
      var active = p.file.toLowerCase() === cur ? ' active' : '';
      return '<a class="tab' + active + '" href="' + p.file + '">' + p.label + '</a>';
    }).join('');

    header.innerHTML =
      '<div class="nav-row">' +
        '<a class="brand' + (cur === 'profile.html' ? ' active' : '') + '" href="profile.html"><span class="dot"></span>My Dashboard</a>' +
        '<nav aria-label="Pages">' + links + '</nav>' +
        '<div class="data">' +
          '<span class="dstat" id="navStat"></span>' +
          '<button class="dbtn sync-pill off" id="syncPill">Cloud sync</button>' +
          '<div id="syncPanel" data-mode="signed-out">' +
            '<div class="mode m-nc"><p>Cloud sync isn\'t set up yet. Follow <b>setup/SETUP-GUIDE.md</b> to connect your free Supabase database. Until then your data stays on this device only.</p></div>' +
            '<form class="mode m-out" id="syncForm" autocomplete="on">' +
              '<p>Sign in to keep this device in sync with your other devices.</p>' +
              '<input type="email" id="syncEmail" placeholder="Email" autocomplete="username" required>' +
              '<input type="password" id="syncPass" placeholder="Password" autocomplete="current-password" required>' +
              '<button type="submit" class="primary" id="syncSignIn">Sign in</button>' +
              '<p class="err" id="syncErr"></p>' +
            '</form>' +
            '<div class="mode m-in">' +
              '<p id="syncWho">Signed in.</p>' +
              '<button id="syncNowBtn">Sync now</button>' +
              '<button class="danger" id="syncOut">Sign out</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    document.body.insertBefore(header, document.body.firstChild);

    function flash(msg) {
      var s = document.getElementById('navStat');
      s.textContent = msg; s.style.display = '';
      clearTimeout(flash._t); flash._t = setTimeout(function () { s.style.display = 'none'; }, 1600);
    }
    // Backup / Restore now live on the Profile page ("Your data"); these do the work.
    backupNow = function () {
      var blob = new Blob([JSON.stringify(collectAll(), null, 2)], { type: 'application/json' });
      var u = URL.createObjectURL(blob), a = document.createElement('a');
      var d = new Date(), z = function (n) { return String(n).padStart(2, '0'); };
      a.href = u; a.download = 'my-dashboard-backup-' + d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + '.json';
      a.click(); URL.revokeObjectURL(u);
      try { localStorage.setItem(LASTBACKUP_KEY, String(Date.now())); } catch (x) {}
      flash('Backed up ✓');
    };
    restoreFrom = function (f) {
      return new Promise(function (resolve, reject) {
        if (!f) return reject(new Error('No file chosen'));
        var r = new FileReader();
        r.onload = function () {
          var data;
          try { data = JSON.parse(r.result); } catch (x) { return reject(new Error('Could not read that file.')); }
          if (!data || typeof data !== 'object' || Array.isArray(data)) return reject(new Error('That file does not look like a dashboard backup.'));
          // A real Backup holds at least one of the dashboard's own items. Other JSON files
          // (e.g. an Exam Ledger export) would otherwise add junk items that sync everywhere.
          var KNOWN = ['profile.', 'tasks.', 'calendar.', 'wlt:', 'money.', 'medications.', 'ht:', 'examLedger.',
                       'skincare.', 'haircare.', 'exercise.', 'exerciseVideos.', 'courses.', 'dietPlan.', 'dashboard.'];
          var isBackup = Object.keys(data).some(function (k) {
            return KNOWN.some(function (p) { return k.indexOf(p) === 0; });
          });
          if (!isBackup) return reject(new Error('That file isn’t a dashboard Backup, so nothing was changed. Choose a file named like my-dashboard-backup-2026-12-14.json.'));
          Object.keys(data).forEach(function (k) {
            if (META_KEYS[k]) return;
            var v = data[k];
            try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch (x) {}
          });
          flash('Restored ✓');
          // Give the upload a moment to start before reloading.
          setTimeout(function () { syncNow(false).then(function () { location.reload(); }); }, 400);
          resolve();
        };
        r.onerror = function () { reject(new Error('Could not read that file.')); };
        r.readAsText(f);
      });
    };

    // ---- Cloud sync panel ----
    var pill = document.getElementById('syncPill');
    var panel = document.getElementById('syncPanel');
    pill.addEventListener('click', function (e) {
      e.stopPropagation();
      panel.classList.toggle('open');
    });
    document.addEventListener('click', function (e) {
      if (panel && !panel.contains(e.target) && e.target !== pill) panel.classList.remove('open');
    });
    document.getElementById('syncForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = document.getElementById('syncSignIn'), errEl = document.getElementById('syncErr');
      errEl.textContent = ''; btn.disabled = true; btn.textContent = 'Signing in…';
      signIn(document.getElementById('syncEmail').value.trim(), document.getElementById('syncPass').value)
        .then(function () {
          document.getElementById('syncPass').value = '';
          panel.classList.remove('open');
          startPeriodicRecheck();
          try { window.dispatchEvent(new Event('dashboard-signed-in')); } catch (e2) {}
          return syncNow(true);
        })
        .catch(function (err) {
          errEl.textContent = (err && err.status === 400) ?
            ('Sign-in refused: ' + ((err && err.message) || 'wrong email or password') + '.') :
            'Could not sign in (' + ((err && err.message) || 'network error') + ').';
        })
        .then(function () { btn.disabled = false; btn.textContent = 'Sign in'; });
    });
    document.getElementById('syncNowBtn').addEventListener('click', function () { syncNow(false); });
    document.getElementById('syncOut').addEventListener('click', function () {
      var pending = Object.keys(readJSON(DIRTY_KEY, {})).length;
      var msg = pending
        ? pending + ' change(s) on this device have not uploaded yet. Sign out anyway? They stay on this device and upload when you sign in again.'
        : 'Sign out of cloud sync on this device? Your data stays on this device.';
      if (confirm(msg)) { clearSession(); clearInterval(recheckTimer); setSyncStatus('signed-out'); }
    });

    if (!CONFIGURED) { setSyncStatus('not-configured'); return; }
    if (!getSession()) { setSyncStatus('signed-out'); return; }
    syncNow(true).then(startPeriodicRecheck);
  }

  // Small handle for other scripts (and testing): DashboardSync.syncNow()
  window.DashboardSync = {
    syncNow: function () { return syncNow(false); },
    isSignedIn: function () { return !!getSession(); },
    lastSync: function () { return Number(origGetItem(LASTSYNC_KEY)) || 0; },
    lastBackup: function () { return Number(localStorage.getItem(LASTBACKUP_KEY)) || 0; },
    backup: function () { if (backupNow) backupNow(); },
    restore: function (file) { return restoreFrom ? restoreFrom(file) : Promise.reject(new Error('Not ready')); },
    // Signed-in call to the database's REST API, e.g. api('GET', '/rest/v1/expenses?select=*').
    api: function (method, path, body, headers) {
      return accessToken().then(function (t) { return http(method, path, body, t, headers); });
    }
  };

  if (document.body) build();
  else document.addEventListener('DOMContentLoaded', build);

  // Offline support + "Install app" on phones (only works on a real web address, not file://).
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', function () {
      // updateViaCache:'none' so a new sw.js is picked up at once, not after GitHub's 10-minute cache.
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
        .then(function (reg) { reg.update(); }).catch(function () {});
    });
  }
})();
