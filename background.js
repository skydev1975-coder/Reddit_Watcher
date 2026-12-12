// Reddit Watcher - background: checks Reddit on a timer, sends alerts, keeps the badge up to date.
if (typeof RW === "undefined" && typeof importScripts === "function") importScripts("shared.js");

const ALARM = "rw-check";
const MAX_FOUND = 300, MAX_SEEN = 6000;
let running = false;

// ---------- storage
async function load() {
  const d = RW.DEFAULTS;
  const s = await chrome.storage.local.get(Object.keys(d));
  return {
    settings: Object.assign({}, d.settings, s.settings),
    watches: s.watches || [],
    mutes: Object.assign({ subs: [], users: [], words: [] }, s.mutes),
    found: s.found || [],
    seen: s.seen || [],
    status: Object.assign({}, d.status, s.status)
  };
}
const save = (obj) => chrome.storage.local.set(obj);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---------- fetching (uses the user's signed-in Reddit session)
class FetchError extends Error { constructor(code) { super(code); this.code = code; } }

async function fetchDirect(url) {
  const r = await fetch(url, { credentials: "include", headers: { Accept: "application/json" } });
  if (r.status === 429) throw new FetchError("busy");
  if (r.status === 401 || r.status === 403) throw new FetchError("signin");
  if (r.status === 404) throw new FetchError("notfound");
  if (!r.ok) throw new FetchError("error");
  const type = r.headers.get("content-type") || "";
  if (!type.includes("json")) throw new FetchError("signin"); // got a login page instead of data
  return r.json();
}

// Fallback: ask an open reddit.com tab to fetch (same site, always has the login cookies)
async function fetchViaTab(url) {
  const tabs = await chrome.tabs.query({ url: ["https://www.reddit.com/*", "https://old.reddit.com/*"] });
  for (const t of tabs) {
    try {
      const res = await chrome.tabs.sendMessage(t.id, { type: "rw-fetch", url });
      if (res && res.ok) return res.json;
      if (res && res.code) throw new FetchError(res.code);
    } catch (e) { if (e instanceof FetchError && e.code !== "signin") throw e; }
  }
  throw new FetchError("signin");
}

async function getJson(url) {
  try { return await fetchDirect(url); }
  catch (e) {
    if (e instanceof FetchError && (e.code === "busy" || e.code === "notfound")) throw e;
    try { return await fetchViaTab(url); }
    catch (e2) { throw (e2 instanceof FetchError) ? e2 : new FetchError(e instanceof FetchError ? e.code : "offline"); }
  }
}

// ---------- the check
async function runCheck() {
  if (running) return;
  running = true;
  try {
    let st = await load();
    const active = st.watches.filter(w => w.enabled !== false);
    if (!active.length) {
      await save({ status: Object.assign(st.status, { error: "", checking: false, lastCheck: Date.now() }) });
      return;
    }
    await save({ status: Object.assign(st.status, { checking: true }) });

    const seen = new Set(st.seen);
    const fresh = [], quiet = [];
    let error = "";

    for (let i = 0; i < active.length; i++) {
      const w = active[i];
      if (i) await sleep(2000); // gentle on Reddit
      let posts;
      try { posts = RW.parseListing(await getJson(RW.watchUrl(w))); }
      catch (e) {
        const code = (e && e.code) || "offline";
        if (code === "notfound") { w.error = "not found"; continue; }
        error = code;
        if (code === "busy" || code === "signin" || code === "offline") break;
        continue;
      }
      w.error = "";
      const firstTime = !w.baselined;
      let shownQuiet = 0;
      posts.sort((a, b) => b.ts - a.ts);
      const key = (p) => w.id + ":" + p.id; // each watch keeps its own "already seen" list
      for (const p of posts) {
        if (seen.has(key(p))) continue;
        if (RW.isMuted(p, st.mutes, st.settings.hideNsfw)) { seen.add(key(p)); continue; }
        const hit = RW.watchHit(p, w);
        if (!hit) {
          // too few upvotes yet? look again next time (it may climb)
          const scoreOnly = (w.minScore || 0) > 0 && p.score < w.minScore && RW.watchHit(Object.assign({}, p, { score: 1e9 }), w);
          if (!scoreOnly || Date.now() - p.ts > 2 * 86400000) seen.add(key(p));
          continue;
        }
        seen.add(key(p));
        if (fresh.some(x => x.id === p.id) || quiet.some(x => x.id === p.id)) continue; // matched by another watch already
        const item = Object.assign({}, p, { hit, watch: w.id, text: undefined });
        if (firstTime) { if (shownQuiet++ < 5) quiet.push(Object.assign(item, { unread: false })); }
        else fresh.push(Object.assign(item, { unread: true }));
      }
      w.baselined = true;
      w.lastOk = Date.now();
    }

    // re-read in case the user changed things while we were checking
    const now = await load();
    const byId = new Map(active.map(w => [w.id, w]));
    const watches = now.watches.map(w => byId.has(w.id) ? Object.assign({}, w, {
      baselined: byId.get(w.id).baselined, error: byId.get(w.id).error, lastOk: byId.get(w.id).lastOk }) : w);

    fresh.sort((a, b) => b.ts - a.ts);
    const known = new Set(now.found.map(p => p.id));
    for (let i = fresh.length - 1; i >= 0; i--) if (known.has(fresh[i].id)) fresh.splice(i, 1); // already in the list
    const have = new Set();
    const found = [...fresh, ...quiet, ...now.found]
      .filter(p => !RW.isMuted(p, now.mutes, now.settings.hideNsfw))
      .filter(p => !have.has(p.id) && have.add(p.id))
      .slice(0, MAX_FOUND);

    const interval = Math.max(1, now.settings.interval);
    await save({
      watches, found,
      seen: [...seen].slice(-MAX_SEEN),
      status: { lastCheck: Date.now(), nextCheck: Date.now() + interval * 60000, error, checking: false }
    });
    if (fresh.length && now.settings.alerts) notify(fresh);
  } catch (e) {
    console.error("Reddit Watcher check failed", e);
    const st = await load();
    await save({ status: Object.assign(st.status, { checking: false, error: "error" }) });
  } finally {
    running = false;
    await updateBadge();
  }
}

// ---------- alerts + badge
function notify(posts) {
  const icon = chrome.runtime.getURL("icons/icon128.png");
  if (posts.length <= 3) {
    for (const p of posts) {
      chrome.notifications.create("post:" + p.id, {
        type: "basic", iconUrl: icon, title: `r/${p.sub}  ·  ${p.hit}`, message: p.title.slice(0, 250), priority: 1
      });
    }
  } else {
    chrome.notifications.create("summary:" + Date.now(), {
      type: "basic", iconUrl: icon, title: `${posts.length} new Reddit posts`,
      message: "Newest: " + posts[0].title.slice(0, 200), priority: 1
    });
  }
}

async function updateBadge() {
  const { found = [], settings = {} } = await chrome.storage.local.get(["found", "settings"]);
  const n = found.filter(p => p.unread).length;
  await chrome.action.setBadgeBackgroundColor({ color: "#d6703a" });
  if (chrome.action.setBadgeTextColor) chrome.action.setBadgeTextColor({ color: "#ffffff" }).catch(() => {});
  await chrome.action.setBadgeText({ text: settings.paused ? "||" : (n ? (n > 99 ? "99+" : String(n)) : "") });
}

chrome.notifications.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id);
  if (id.startsWith("post:")) {
    const pid = id.slice(5);
    const { found = [] } = await chrome.storage.local.get("found");
    const p = found.find(x => x.id === pid);
    if (p) {
      p.unread = false;
      await save({ found });
      chrome.tabs.create({ url: p.url });
      updateBadge();
    }
  } else {
    chrome.tabs.create({ url: chrome.runtime.getURL("popup.html?page=1") });
  }
});

// ---------- schedule
async function schedule() {
  const { settings } = await load();
  await chrome.alarms.clear(ALARM);
  if (!settings.paused) chrome.alarms.create(ALARM, { periodInMinutes: Math.max(1, settings.interval), delayInMinutes: Math.max(1, settings.interval) });
  updateBadge();
}

chrome.alarms.onAlarm.addListener(a => { if (a.name === ALARM) runCheck(); });
chrome.runtime.onInstalled.addListener(() => { schedule(); });
chrome.runtime.onStartup.addListener(() => { schedule(); runCheck(); });

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== "local") return;
  if (ch.settings) {
    const a = ch.settings.oldValue || {}, b = ch.settings.newValue || {};
    if (a.interval !== b.interval || a.paused !== b.paused) schedule();
    if (a.paused && !b.paused) runCheck();
  }
  if (ch.found) updateBadge();
  if (ch.watches) {
    // Check right away only for a watch that is new, turned back on, or reset (New/Hot changed).
    // (Not on every save: Firefox reports a save even when nothing changed, which made it check nonstop.)
    const before = new Map((ch.watches.oldValue || []).map(w => [w.id, w]));
    const added = (ch.watches.newValue || []).some(w => {
      if (w.baselined || w.enabled === false) return false;
      const o = before.get(w.id);
      return !o || o.baselined || o.enabled === false;
    });
    if (added) setTimeout(runCheck, 800);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg && msg.type === "check-now") { runCheck().then(() => reply({ ok: true })); return true; }
  if (msg && msg.type === "badge") { updateBadge(); }
});
