/*!
 * SFL Loader v1.6.0 - thin bootstrap "khung" for the Sunflower Land bot.
 * Runs in both the main tab (sunflower-land.com) and portal iframes (*.sunflower-land.com).
 * Main tab pulls built sfl-automation.js via Cloudflare R2 (License Key) with fallback to
 * the `release` branch of the PRIVATE repo VQToan/sfl-bot via api.github.com (GitHub PAT;
 * raw.githubusercontent.com 404s on private repos), evals it without starting, polls
 * version.json for updates, and relays the cached bundle to child *.sunflower-land.com
 * minigame iframes via postMessage. Safe to re-inject.
 * API: window.sflBoot = {version, check, update, rollback, status,
 * setToken, clearToken, setKey, clearKey, setApiUrl, repo, branch}.
 */
(function () {
  'use strict';
  if (window.__sflLoaderActive) return;
  window.__sflLoaderActive = true;

  try {
    const LOADER_VERSION = '1.6.0', REPO = 'VQToan/sfl-bot', BRANCH = 'release';
    const CLOUD_SESSION_KEY = 'sfl_cloud_session', CLOUD_API_URL_KEY = 'sfl_cloud_api_url';
    const DEFAULT_CLOUD_API_URL = 'https://sfl-bot-api.2nd-vqtoan1807.workers.dev';
    const IFRAME_REQ_SRC = 'sfl-loader-iframe', IFRAME_RES_SRC = 'sfl-loader-parent';
    const ALLOWED_IFRAME_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)+sunflower-land\.com$/i;
    const ALLOWED_PARENT_ORIGIN_RE = /^https:\/\/sunflower-land\.com$/i;
    const POLL_MS = 120000, ERROR_BACKOFF_MS = 30000, MAX_CHANGELOG_ITEMS = 8;
    const IFRAME_RETRY_MS = 700, IFRAME_MAX_RETRIES = 40;
    const TOKEN_KEY = 'sfl_update_token', CACHE_KEY = 'sfl_bundle_cache', BACKUP_KEY = 'sfl_bundle_backup';
    const ETAG_KEY = 'sfl_update_etag', LASTCHECK_KEY = 'sfl_update_lastcheck';
    const MANIFEST_URL = `https://api.github.com/repos/${REPO}/contents/version.json?ref=${BRANCH}`;
    const BUNDLE_URL = `https://api.github.com/repos/${REPO}/contents/sfl-automation.js?ref=${BRANCH}`;
    const SEMVER_RE = /^\d+(\.\d+){0,2}(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
    const FONT = 'ui-sans-serif,system-ui,-apple-system,sans-serif';
    const log = (...a) => { try { console.log('[SFL-LOADER]', ...a); } catch (_) {} };
    const warn = (...a) => { try { console.warn('[SFL-LOADER]', ...a); } catch (_) {} };
    const errlog = (...a) => { try { console.error('[SFL-LOADER]', ...a); } catch (_) {} };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const msgOf = (e) => String((e && (e.message || e)) || 'unknown error');
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    function isMinigameIframe() {
      try {
        const host = String(window.location && window.location.hostname || '').toLowerCase();
        return window.parent && window.parent !== window && ALLOWED_IFRAME_ORIGIN_RE.test(`https://${host}`);
      } catch (_) {
        return false;
      }
    }

    // Minigame iframe path: borrow the already-fetched bundle from parent window over postMessage
    // so subdomains never need a GitHub PAT in their separate localStorage.
    if (isMinigameIframe()) {
      if (window.__sflMinigameHostActive) return;
      let done = false, tries = 0, timer = null;
      const cleanup = () => {
        if (timer) { clearInterval(timer); timer = null; }
        try { window.removeEventListener('message', onBundle); } catch (_) {}
      };
      const onBundle = (ev) => {
        if (done) return;
        if (!ev || ev.source !== window.parent) return;
        const orig = String(ev.origin || '');
        if (!ALLOWED_PARENT_ORIGIN_RE.test(orig) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(orig)) return;
        const data = ev.data;
        if (!data || data.source !== IFRAME_RES_SRC || data.type !== 'bundle' || typeof data.code !== 'string') return;
        if (data.code.length < 500) return;
        done = true;
        cleanup();
        try {
          (0, eval)(data.code);
          log(`iframe loaded bundle on ${window.location.hostname}`);
        } catch (e) {
          errlog('iframe eval failed:', msgOf(e));
        }
      };
      const requestBundle = () => {
        if (done || window.__sflMinigameHostActive) { cleanup(); return; }
        tries += 1;
        try {
          window.parent.postMessage({ source: IFRAME_REQ_SRC, type: 'need-bundle', host: String(window.location.hostname || '') }, '*');
        } catch (_) {}
        if (tries >= IFRAME_MAX_RETRIES) {
          cleanup();
          warn('iframe bundle request timed out');
        }
      };
      window.addEventListener('message', onBundle);
      requestBundle();
      timer = setInterval(requestBundle, IFRAME_RETRY_MS);
      return;
    }

    function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
    function lsSet(k, v) { try { localStorage.setItem(k, String(v)); return true; } catch (_) { warn('storage write failed:', k); return false; } }
    function lsDel(k) { try { localStorage.removeItem(k); } catch (_) {} }
    function safeJSON(t) { try { return JSON.parse(t); } catch (_) { return null; } }

    // SemVer 2.0 compare supporting prerelease tags (e.g. 7.30.0 > 7.30.0-beta.2 > 7.30.0-beta.1).
    function parseVersion(v) {
      const clean = String(v == null ? '' : v).trim().replace(/^v/i, '');
      const dashIdx = clean.indexOf('-');
      const coreStr = dashIdx >= 0 ? clean.slice(0, dashIdx) : clean;
      const preStr = dashIdx >= 0 ? clean.slice(dashIdx + 1) : '';
      const core = coreStr.split('.').map((p) => { const n = parseInt(p, 10); return Number.isFinite(n) ? n : 0; });
      const pre = preStr ? preStr.split('.') : [];
      return { core, pre };
    }
    function compareVersions(a, b) {
      const pa = parseVersion(a), pb = parseVersion(b);
      for (let i = 0, len = Math.max(pa.core.length, pb.core.length); i < len; i++) {
        const x = pa.core[i] || 0, y = pb.core[i] || 0;
        if (x !== y) return x > y ? 1 : -1;
      }
      if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
      if (pa.pre.length === 0) return 1;
      if (pb.pre.length === 0) return -1;
      for (let i = 0, len = Math.max(pa.pre.length, pb.pre.length); i < len; i++) {
        if (i >= pa.pre.length) return -1;
        if (i >= pb.pre.length) return 1;
        const x = pa.pre[i], y = pb.pre[i];
        if (x === y) continue;
        const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
        if (xn && yn) return Number(x) > Number(y) ? 1 : -1;
        if (xn !== yn) return xn ? -1 : 1;
        return x > y ? 1 : -1;
      }
      return 0;
    }
    function isBetaVersion(v) {
      return /-beta(?:\.|$)/i.test(String(v || ''));
    }
    function needsChannelSwitch(man, local) {
      if (!isCloudMode() || !local || !man || man.version === local) return false;
      return (man.channel === 'staging') !== isBetaVersion(local);
    }

    let uiState = 'hidden', remoteVersion = null, remoteChannel = null, dismissedVersion = null;
    let remoteTitle = '', remoteChangelog = [];
    let checking = false, updating = false, failStreak = 0, hideTimer = null;
    let cachedBundle = null;

    function normalizeChangelog(raw) {
      if (Array.isArray(raw)) {
        return raw.map((x) => String(x == null ? '' : x).trim()).filter(Boolean).slice(0, MAX_CHANGELOG_ITEMS);
      }
      if (typeof raw === 'string' && raw.trim()) {
        const lines = raw.replace(/\r\n/g, '\n').split('\n');
        const out = [];
        let inSummary = false, sawSummary = false;
        for (const ln of lines) {
          const t = ln.trim();
          if (/^#{1,3}\s+summary\b/i.test(t)) { inSummary = true; sawSummary = true; continue; }
          if (sawSummary && inSummary && /^#{1,3}\s+/.test(t)) break;
          if (!sawSummary && /^#{1,3}\s+(verification|test|tests|testing|checklist)\b/i.test(t)) break;
          const m = ln.match(/^[-*]\s+(.+)$/);
          if (m && (!sawSummary || inSummary)) {
            const clean = m[1].replace(/`([^`]*)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').trim();
            if (clean) out.push(clean.slice(0, 160));
            if (out.length >= MAX_CHANGELOG_ITEMS) break;
          }
        }
        return out;
      }
      return [];
    }

    // ---------------------------------------------------------------- network
    function getCloudApiUrl() {
      const raw = String((window && window.__SFL_CLOUD_API_URL__) || lsGet(CLOUD_API_URL_KEY) || DEFAULT_CLOUD_API_URL || '').trim().replace(/\/+$/, '');
      return /^https?:\/\//i.test(raw) ? raw : '';
    }
    function readCloudSession() {
      const data = safeJSON(lsGet(CLOUD_SESSION_KEY) || '');
      return data && typeof data === 'object' && data.refreshToken ? data : null;
    }
    function isCloudMode() {
      return !!(getCloudApiUrl() && readCloudSession());
    }
    function hasAnyAuth() {
      return isCloudMode() || !!lsGet(TOKEN_KEY);
    }
    async function refreshCloudSession() {
      const apiUrl = getCloudApiUrl();
      const cur = readCloudSession();
      if (!apiUrl || !cur || !cur.refreshToken) return null;
      try {
        const res = await fetch(`${apiUrl}/api/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: cur.refreshToken }),
          cache: 'no-store',
        });
        if (res.status === 401 || res.status === 403) { lsDel(CLOUD_SESSION_KEY); return null; }
        if (!res.ok) return null;
        const data = safeJSON(await res.text());
        if (!data || !data.accessToken || !data.refreshToken) return null;
        const next = Object.assign({}, data, { apiUrl, savedAt: Date.now() });
        lsSet(CLOUD_SESSION_KEY, JSON.stringify(next));
        return next;
      } catch (_) {
        return null;
      }
    }
    async function cloudFetch(path, extraHeaders, retry = true) {
      const apiUrl = getCloudApiUrl();
      let session = readCloudSession();
      if (!apiUrl || !session) throw new Error('Cloud session missing');
      if (!session.accessToken || (session.accessExpiresAt && session.accessExpiresAt <= Date.now() + 15000)) {
        const refreshed = await refreshCloudSession();
        if (refreshed) session = refreshed;
      }
      const headers = Object.assign({}, extraHeaders || {});
      if (session.accessToken) headers.Authorization = `Bearer ${session.accessToken}`;
      const res = await fetch(`${apiUrl}${path}`, { headers, cache: 'no-store', credentials: 'omit' });
      if (res.status === 401 && retry) {
        const refreshed = await refreshCloudSession();
        if (refreshed && refreshed.accessToken) return cloudFetch(path, extraHeaders, false);
      }
      return res;
    }
    async function ghFetch(url, extraHeaders) {
      const headers = { Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28' };
      const token = lsGet(TOKEN_KEY);
      if (token) headers.Authorization = `Bearer ${token}`;
      if (extraHeaders) Object.assign(headers, extraHeaders);
      const once = () => fetch(url, { headers, cache: 'no-store', credentials: 'omit' });
      try { return await once(); }
      catch (e) { warn('network error, retrying once:', msgOf(e)); await sleep(1200); return once(); }
    }
    async function fetchReleaseNotesFallback(version) {
      if (isCloudMode()) return { title: '', changelog: [] };
      try {
        const res = await ghFetch(`https://api.github.com/repos/${REPO}/releases/tags/v${version}`, { Accept: 'application/vnd.github+json' });
        if (!res.ok) return { title: '', changelog: [] };
        const data = safeJSON(await res.text());
        if (!data) return { title: '', changelog: [] };
        return {
          title: typeof data.name === 'string' ? data.name.trim() : '',
          changelog: normalizeChangelog(data.body || ''),
        };
      } catch (_) {
        return { title: '', changelog: [] };
      }
    }
    async function fetchManifest(etag) {
      const res = isCloudMode()
        ? await cloudFetch('/api/bundle/manifest', etag ? { 'If-None-Match': etag } : null)
        : await ghFetch(MANIFEST_URL, etag ? { 'If-None-Match': etag } : null);
      if (res.status === 304) return { notModified: true };
      if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
      const data = safeJSON(await res.text());
      if (!data || typeof data.version !== 'string') throw new Error('invalid version.json');
      const version = data.version.trim().replace(/^v/i, '');
      if (!SEMVER_RE.test(version)) throw new Error(`invalid manifest version: ${data.version}`);
      const hdrChan = String((res.headers && res.headers.get && res.headers.get('x-sfl-channel')) || '').trim().toLowerCase();
      const rawChan = String(data.channel || hdrChan || '').trim().toLowerCase();
      const channel = (rawChan === 'staging' || rawChan === 'production')
        ? rawChan
        : (isBetaVersion(version) ? 'staging' : 'production');
      return {
        version,
        channel,
        title: typeof data.title === 'string' ? data.title.trim() : '',
        changelog: normalizeChangelog(data.changelog),
        etag: res.headers.get('etag'),
      };
    }
    async function fetchBundle(version) {
      const res = isCloudMode()
        ? await cloudFetch('/api/bundle/latest.js')
        : await ghFetch(BUNDLE_URL);
      if (!res.ok) throw new Error(`bundle HTTP ${res.status}`);
      const code = await res.text();
      validateBundle(code, version);
      return code;
    }
    function validateBundle(code, version) {
      if (!code || code.length < 500) throw new Error('bundle too small');
      const escaped = String(version).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`version\\s*:\\s*['"]v?${escaped}['"]`);
      if (!re.test(code)) throw new Error(`bundle version mismatch (expected ${version})`);
      if (code.indexOf('window.sfl') === -1) throw new Error('bundle does not define window.sfl');
    }
    function stopBot() { try { window.sfl?.stop?.(); } catch (e) { warn('stop failed:', msgOf(e)); } }
    function startBot() { try { window.sfl?.start?.(); } catch (e) { warn('start failed:', msgOf(e)); } }
    function runBundle(code) {
      stopBot();
      (0, eval)(code);
      if (!window.sfl || typeof window.sfl.version !== 'string') throw new Error('bundle did not expose window.sfl');
      cachedBundle = code;
    }

    // Relay cached bundle strictly to *.sunflower-land.com child iframes.
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('message', (ev) => {
        if (!ev || !ev.source || ev.source === window) return;
        const orig = String(ev.origin || '');
        if (!ALLOWED_IFRAME_ORIGIN_RE.test(orig)) return;
        const data = ev.data;
        if (!data || data.source !== IFRAME_REQ_SRC || data.type !== 'need-bundle') return;
        const code = cachedBundle || lsGet(CACHE_KEY);
        if (!code || code.length < 500) return;
        try {
          ev.source.postMessage({ source: IFRAME_RES_SRC, type: 'bundle', code }, orig);
        } catch (e) {
          warn('iframe relay failed:', msgOf(e));
        }
      });
    }

    // --------------------------------------------------------------- UI pill
    const ST = {
      card: 'box-sizing:border-box;min-width:220px;max-width:360px;padding:10px 12px;border-radius:10px;background:#1c1f26;color:#e9ecf1;' +
        'border:1px solid #333a48;box-shadow:0 6px 24px rgba(0,0,0,.45);display:none;flex-direction:column;gap:8px;font:12px/1.45 ' + FONT + ';',
      head: 'font:600 12px ' + FONT + ';color:#f2f5fa;', msg: 'color:#aab2c0;word-break:break-word;',
      changelogBox: 'max-height:150px;overflow-y:auto;padding:7px 9px;border-radius:7px;background:#11141a;border:1px solid #2b3140;' +
        'display:flex;flex-direction:column;gap:4px;font:11.5px/1.45 ' + FONT + ';color:#cfd5e1;',
      changelogTitle: 'font-weight:600;color:#f2f5fa;word-break:break-word;',
      changelogItem: 'word-break:break-word;',
      row: 'display:flex;gap:8px;justify-content:flex-end;align-items:center;',
      btn: 'all:unset;cursor:pointer;padding:5px 10px;border-radius:7px;font:600 12px ' + FONT + ';background:#2a2f3a;color:#cfd5e1;',
      btnP: 'all:unset;cursor:pointer;padding:5px 10px;border-radius:7px;font:600 12px ' + FONT + ';background:#2f7d32;color:#fff;',
      input: 'all:unset;box-sizing:border-box;width:100%;padding:6px 8px;border-radius:6px;background:#11141a;border:1px solid #3a4150;color:#e9ecf1;font:12px ui-monospace,monospace;',
      badge: 'all:unset;box-sizing:border-box;width:34px;height:34px;border-radius:999px;display:flex;align-items:center;justify-content:center;' +
        'background:#1c1f26;color:#cfd5e1;border:1px solid #333a48;box-shadow:0 4px 14px rgba(0,0,0,.4);font:600 15px ' + FONT + ';' +
        'cursor:pointer;opacity:.72;transition:opacity .15s ease,background .15s ease;',
    };
    let uiShadow = null, uiCard = null, uiBadge = null;

    function ensureUI() {
      if (uiCard && uiCard.isConnected) return;
      const host = document.createElement('div');
      host.id = '__sfl_loader_host';
      host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;flex-direction:column;align-items:flex-end;gap:8px;';
      uiShadow = host.attachShadow({ mode: 'open' });
      uiCard = document.createElement('div'); uiCard.style.cssText = ST.card;
      uiBadge = document.createElement('button');
      uiBadge.id = '__sfl_loader_badge';
      uiBadge.type = 'button';
      uiBadge.title = 'Check for bot updates';
      uiBadge.textContent = '↻';
      uiBadge.style.cssText = ST.badge;
      uiBadge.addEventListener('click', () => { forceCheck().catch((e) => warn('badge check failed:', msgOf(e))); });
      uiBadge.addEventListener('mouseenter', () => { uiBadge.style.opacity = '1'; });
      uiBadge.addEventListener('mouseleave', () => { uiBadge.style.opacity = '0.72'; });
      uiShadow.appendChild(uiCard);
      uiShadow.appendChild(uiBadge);
      (document.body || document.documentElement).appendChild(host);
    }

    function render(state, data) {
      data = data || {};
      uiState = state;
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      ensureUI();
      if (state === 'hidden') { uiCard.style.display = 'none'; uiCard.innerHTML = ''; setBadge('↻', 'Check for bot updates'); return; }
      const msg = (t) => `<div style="${ST.msg}">${esc(t)}</div>`;
      const btn = (id, label, primary) => `<button id="${id}" style="${primary ? ST.btnP : ST.btn}">${label}</button>`;
      const autohide = (ms) => { hideTimer = setTimeout(() => { hideTimer = null; render('hidden'); }, ms); };
      const click = (sel, fn) => uiCard.querySelector(sel).addEventListener('click', fn);
      let inner = `<div style="${ST.head}">${esc(data.title || 'SFL loader')}</div>`, bind = null;

      if (state === 'need-token') {
        inner += msg('Enter your SFL License Key (SFL-...) or GitHub PAT (ghp_...) to load the bot.') +
          `<input id="tok" type="password" autocomplete="off" placeholder="SFL-XXXX-XXXX-XXXX or ghp_..." style="${ST.input}">` +
          `<div style="${ST.row}">${btn('save', 'Connect', 1)}</div>`;
        bind = () => {
          const inp = uiCard.querySelector('#tok'), btnEl = uiCard.querySelector('#save');
          const save = () => {
            const raw = String(inp.value == null ? '' : inp.value).trim();
            if (!raw) return;
            if (/^SFL-/i.test(raw)) {
              if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Checking…'; }
              setKey(raw);
            } else {
              setToken(raw);
            }
          };
          click('#save', save); inp.focus();
          inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); save(); } });
        };
      } else if (state === 'update-available') {
        const items = Array.isArray(data.changelog) ? data.changelog : [];
        let logHtml = '';
        if (data.title || items.length) {
          logHtml = `<div style="${ST.changelogBox}">` +
            (data.title ? `<div style="${ST.changelogTitle}">${esc(data.title)}</div>` : '') +
            items.map((line) => `<div style="${ST.changelogItem}">• ${esc(line)}</div>`).join('') +
            `</div>`;
        }
        inner += msg(`🆕 v${data.version} available (running v${data.local || '?'}).`) +
          logHtml +
          `<div style="${ST.row}">${btn('later', 'Later', 0)}${btn('go', 'Update', 1)}</div>`;
        bind = () => { click('#later', () => { dismissedVersion = data.version; render('hidden'); }); click('#go', () => update(data.version)); };
        setBadge('🆕', `v${data.version} available - click to update`, '#fbbf24');
      } else if (state === 'updating') {
        inner += msg(data.label || `⏳ Updating to v${data.version}...`);
      } else if (state === 'updated') { inner += msg(`✅ ${data.label || 'Updated to'} v${data.version}.`); autohide(6000); }
      else if (state === 'error') {
        inner += msg(data.message || 'Update failed.');
        const btns = [];
        if (data.changeAuth) btns.push(btn('reauth', 'Change Key', 0));
        if (typeof data.retry === 'function') btns.push(btn('retry', 'Retry', 1));
        if (btns.length) {
          inner += `<div style="${ST.row}">${btns.join('')}</div>`;
          bind = () => {
            if (data.changeAuth) click('#reauth', () => render('need-token'));
            if (typeof data.retry === 'function') click('#retry', data.retry);
          };
        }
      } else if (state === 'offline-cache') { inner += msg(`⚠️ Offline - running cached v${data.version || '?'}.`); autohide(8000); }
      uiCard.style.display = 'flex';
      uiCard.innerHTML = inner;
      if (bind) { try { bind(); } catch (e) { warn('ui bind failed:', msgOf(e)); } }
    }

    async function migrateLegacyKeyInToken() {
      if (isCloudMode()) return false;
      const legacy = String(lsGet(TOKEN_KEY) || '').trim();
      if (!/^SFL-/i.test(legacy)) return false;
      lsDel(TOKEN_KEY);
      log('migrating SFL license key from legacy token slot');
      await setKey(legacy);
      return true;
    }

    // ---------------------------------------------------------- boot / check
    async function boot(opts) {
      const force = !!(opts && opts.force);
      const wasRunning = !!(window.sfl && window.sfl.version);
      if (wasRunning && !force) { log(`bot already running (v${window.sfl.version}), polling only`); return; }
      if (!force && await migrateLegacyKeyInToken()) return;
      if (!hasAnyAuth()) { render('need-token'); return; }
      try {
        let man = await fetchManifest(force ? null : lsGet(ETAG_KEY));
        if (man.notModified) { lsDel(ETAG_KEY); man = await fetchManifest(null); }
        const code = await fetchBundle(man.version);
        runBundle(code);
        if (force && wasRunning) startBot();
        lsSet(CACHE_KEY, code);
        if (man.etag) lsSet(ETAG_KEY, man.etag);
        lsSet(LASTCHECK_KEY, String(Date.now()));
        remoteVersion = man.version;
        remoteChannel = man.channel;
        log(`loaded v${window.sfl && window.sfl.version} (${man.channel}${force && wasRunning ? ', restarted' : ', not started'})`); render('hidden');
      } catch (e) {
        errlog('boot failed:', msgOf(e));
        const cache = lsGet(CACHE_KEY);
        if (cache) {
          try { runBundle(cache); render('offline-cache', { version: window.sfl && window.sfl.version }); return; }
          catch (e2) { warn('cached bundle unusable:', msgOf(e2)); }
        }
        render('error', { message: `Boot failed: ${msgOf(e)}`, retry: boot, changeAuth: /401|Cloud session missing/i.test(msgOf(e)) });
      }
    }

    function setBadge(glyph, title, tone) {
      if (!uiBadge) return;
      uiBadge.textContent = glyph || '↻';
      uiBadge.title = title || 'Check for bot updates';
      uiBadge.style.color = tone || '#cfd5e1';
      uiBadge.style.borderColor = tone ? tone : '#333a48';
    }

    async function resolveRemoteNotes(man) {
      let title = man.title || '';
      let changelog = Array.isArray(man.changelog) ? man.changelog : [];
      if (!changelog.length) {
        const fb = await fetchReleaseNotesFallback(man.version);
        if (!title && fb.title) title = fb.title;
        if (fb.changelog.length) changelog = fb.changelog;
      }
      remoteTitle = title;
      remoteChangelog = changelog;
      return { title, changelog };
    }

    // Manual check: always bypasses the ETag cache and always reports a result.
    async function forceCheck() {
      if (checking || updating) return status();
      if (!isCloudMode() && /^SFL-/i.test(String(lsGet(TOKEN_KEY) || '').trim())) {
        await migrateLegacyKeyInToken();
        return status();
      }
      if (!hasAnyAuth()) { render('need-token'); return status(); }
      checking = true;
      ensureUI(); setBadge('…', 'Checking…', '#93c5fd');
      try {
        const man = await fetchManifest(null);
        lsSet(LASTCHECK_KEY, String(Date.now())); failStreak = 0;
        if (man.etag) lsSet(ETAG_KEY, man.etag);
        remoteVersion = man.version; remoteChannel = man.channel; dismissedVersion = null;
        const local = (window.sfl && window.sfl.version) || null;
        if (!local) { await boot(); return status(); }
        if (compareVersions(man.version, local) > 0 || needsChannelSwitch(man, local)) {
          const notes = await resolveRemoteNotes(man);
          render('update-available', { version: man.version, local, title: notes.title, changelog: notes.changelog });
        } else {
          remoteTitle = man.title || '';
          remoteChangelog = Array.isArray(man.changelog) ? man.changelog : [];
          render('updated', { label: 'Already up to date at', version: local });
        }
      } catch (e) {
        failStreak += 1;
        render('error', { message: `Check failed: ${msgOf(e)}`, retry: forceCheck, changeAuth: /401|Cloud session missing/i.test(msgOf(e)) });
      } finally {
        checking = false;
        setBadge(uiState === 'update-available' ? '🆕' : '↻',
          uiState === 'update-available' ? `v${remoteVersion} available - click to check again` : 'Check for bot updates',
          uiState === 'update-available' ? '#fbbf24' : null);
      }
      return status();
    }

    async function check() {
      if (checking || updating) return;
      if (!hasAnyAuth()) { if (!(window.sfl && window.sfl.version)) render('need-token'); return; }
      checking = true;
      try {
        const man = await fetchManifest(lsGet(ETAG_KEY));
        lsSet(LASTCHECK_KEY, String(Date.now())); failStreak = 0;
        if (man.notModified) return;
        if (man.etag) lsSet(ETAG_KEY, man.etag);
        if (man.version === remoteVersion && man.channel === remoteChannel) return;
        remoteVersion = man.version;
        remoteChannel = man.channel;
        const local = (window.sfl && window.sfl.version) || null;
        if (!local) { await boot(); return; }
        if (compareVersions(man.version, local) > 0 || needsChannelSwitch(man, local)) {
          const notes = await resolveRemoteNotes(man);
          if (dismissedVersion !== man.version) {
            render('update-available', { version: man.version, local, title: notes.title, changelog: notes.changelog });
          }
        } else if (uiState === 'update-available') render('hidden');
      } catch (e) { failStreak += 1; warn(`check failed (${failStreak}):`, msgOf(e)); }
      finally { checking = false; }
    }

    // --------------------------------------------------------------- update
    async function update(version) {
      if (updating) return;
      const target = version || remoteVersion;
      if (!target) { render('error', { message: 'No target version known yet.', retry: check }); return; }
      updating = true;
      render('updating', { version: target });
      const prev = lsGet(CACHE_KEY);
      try {
        const newCode = await fetchBundle(target);
        if (prev) lsSet(BACKUP_KEY, prev); else lsDel(BACKUP_KEY);
        lsSet(CACHE_KEY, newCode);
        try { runBundle(newCode); startBot(); }
        catch (e) {
          // Bad bundle: reload the previous source so the page keeps a working bot.
          if (prev) {
            lsSet(CACHE_KEY, prev); lsSet(BACKUP_KEY, newCode);
            try { runBundle(prev); startBot(); } catch (e2) { errlog('recovery eval failed:', msgOf(e2)); }
          }
          throw e;
        }
        dismissedVersion = null; remoteVersion = target;
        log(`updated to v${window.sfl && window.sfl.version}`); render('updated', { version: target });
      } catch (e) {
        errlog('update failed:', msgOf(e));
        render('error', { message: `Update failed: ${msgOf(e)}`, retry: () => update(target) });
      } finally { updating = false; }
    }

    async function rollback() {
      if (updating) return;
      const backup = lsGet(BACKUP_KEY), current = lsGet(CACHE_KEY);
      if (!backup) { render('error', { message: 'No backup bundle available.' }); return; }
      updating = true; render('updating', { label: '⏳ Rolling back...' });
      try {
        runBundle(backup); startBot();
        lsSet(CACHE_KEY, backup);
        if (current) lsSet(BACKUP_KEY, current); else lsDel(BACKUP_KEY);
        log(`rolled back to v${window.sfl && window.sfl.version}`);
        render('updated', { label: 'Rolled back to', version: (window.sfl && window.sfl.version) || '?' });
      } catch (e) {
        errlog('rollback failed:', msgOf(e));
        render('error', { message: `Rollback failed: ${msgOf(e)}`, retry: rollback });
      } finally { updating = false; }
    }

    // ------------------------------------------------------------ public API
    function setToken(token) {
      const t = String(token == null ? '' : token).trim();
      if (!t) { lsDel(TOKEN_KEY); return false; }
      if (/^SFL-/i.test(t)) { lsDel(TOKEN_KEY); return setKey(t); }
      lsSet(TOKEN_KEY, t); log('token saved'); render('hidden'); boot();
      return true;
    }
    function setApiUrl(url) {
      const clean = String(url == null ? '' : url).trim().replace(/\/+$/, '');
      if (!clean || !/^https?:\/\//i.test(clean)) { lsDel(CLOUD_API_URL_KEY); return ''; }
      lsSet(CLOUD_API_URL_KEY, clean);
      return clean;
    }
    async function setKey(key, apiUrl) {
      if (apiUrl !== undefined) setApiUrl(apiUrl);
      const url = getCloudApiUrl();
      const k = String(key == null ? '' : key).trim().toUpperCase();
      if (!url) { render('error', { message: 'Cloud API URL missing (call setApiUrl first).' }); return { ok: false, error: 'NO_API_URL' }; }
      if (!k) { render('error', { message: 'License key required.' }); return { ok: false, error: 'EMPTY_KEY' }; }
      try {
        const res = await fetch(`${url}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: k, deviceLabel: 'loader' }),
          cache: 'no-store',
        });
        const data = safeJSON(await res.text());
        if (!res.ok || !data || !data.accessToken || !data.refreshToken) {
          const msg = (data && (data.message || data.error)) || `HTTP ${res.status}`;
          render('error', { message: `Key login failed: ${msg}`, retry: () => render('need-token') });
          return { ok: false, error: msg };
        }
        lsSet(CLOUD_SESSION_KEY, JSON.stringify(Object.assign({}, data, { apiUrl: url, savedAt: Date.now() })));
        lsDel(ETAG_KEY);
        lsDel(CACHE_KEY);
        cachedBundle = null;
        remoteVersion = null;
        remoteChannel = (data.user && data.user.channel) || null;
        dismissedVersion = null;
        log(`cloud key authenticated (channel=${remoteChannel || 'production'})`);
        render('hidden');
        await boot({ force: true });
        return { ok: true, user: data.user };
      } catch (e) {
        render('error', { message: `Key login error: ${msgOf(e)}`, retry: () => render('need-token') });
        return { ok: false, error: msgOf(e) };
      }
    }
    function clearKey() { lsDel(CLOUD_SESSION_KEY); lsDel(ETAG_KEY); if (!lsGet(TOKEN_KEY)) render('need-token'); }
    function clearToken() { lsDel(TOKEN_KEY); lsDel(ETAG_KEY); if (!isCloudMode()) render('need-token'); }
    function status() {
      const sess = readCloudSession();
      return {
        loader: LOADER_VERSION,
        source: isCloudMode() ? 'cloudflare-r2' : (lsGet(TOKEN_KEY) ? 'github' : 'none'),
        channel: remoteChannel || (sess && sess.user && sess.user.channel) || 'production',
        local: (window.sfl && window.sfl.version) || null,
        remote: remoteVersion,
        state: uiState,
        title: remoteTitle,
        changelog: remoteChangelog.slice(),
        lastCheck: Number(lsGet(LASTCHECK_KEY)) || null,
      };
    }
    function scheduleNext() {
      const delay = failStreak > 0 && failStreak < 5 ? ERROR_BACKOFF_MS : POLL_MS;
      setTimeout(() => { check().catch((e) => warn('check crashed:', msgOf(e))).then(scheduleNext); }, delay);
    }

    window.sflBoot = {
      version: LOADER_VERSION,
      iframeRelay: true,
      hasBundleCache: () => {
        const c = cachedBundle || lsGet(CACHE_KEY);
        return typeof c === 'string' && c.length >= 500;
      },
      check,
      forceCheck,
      checkNow: forceCheck,
      update,
      rollback,
      status,
      setToken,
      clearToken,
      setKey,
      clearKey,
      setApiUrl,
      repo: REPO,
      branch: BRANCH,
    };
    log(`v${LOADER_VERSION} injected for ${REPO}@${BRANCH}`);
    boot()
      .catch((e) => warn('boot crashed:', msgOf(e)))
      .then(() => check().catch((e) => warn('first check failed:', msgOf(e))))
      .then(scheduleNext);
  } catch (fatal) {
    try { console.error('[SFL-LOADER] fatal:', fatal); } catch (_) {}
  }
})();
