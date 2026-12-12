// Watcher for Reddit - runs on reddit.com. Hides muted posts and comments, adds small Mute buttons.
// Everything happens on the page you're viewing. Nothing is sent anywhere.
(function () {
  let S = RW.DEFAULTS.settings, M = RW.DEFAULTS.mutes;
  let pageCount = 0, lastSent = -1, newHidden = 0, timer = null, saveTimer = null, observer = null;
  // After the extension updates or reloads, this old copy loses its connection: stop quietly.
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };
  function shutdown() { if (observer) observer.disconnect(); clearTimeout(timer); clearTimeout(saveTimer); }
  const counted = new WeakSet();
  const style = document.createElement("style");
  style.id = "rw-rules";

  const isPostPage = () => /\/comments\//.test(location.pathname);

  async function loadState() {
    const s = await chrome.storage.local.get(["settings", "mutes"]);
    S = Object.assign({}, RW.DEFAULTS.settings, s.settings);
    M = Object.assign({ subs: [], users: [], words: [] }, s.mutes);
  }

  // ---------- fast CSS rules (hide before the page even shows them)
  function buildRules() {
    if (!S.enabled || S.showStub) { style.textContent = ""; return; }
    const feed = "html:not(.rw-postpage) ";
    const free = ":not([data-rw-show])";
    const r = [];
    for (const s of M.subs) {
      r.push(`${feed}shreddit-post[subreddit-name="${s}" i]${free}`);
      r.push(`${feed}.thing.link[data-subreddit="${s}" i]${free}`);
    }
    for (const u of M.users) {
      r.push(`${feed}shreddit-post[author="${u}" i]${free}`);
      r.push(`${feed}.thing.link[data-author="${u}" i]${free}`);
      if (S.hideComments) {
        r.push(`shreddit-comment[author="${u}" i]${free}`);
        r.push(`.thing.comment[data-author="${u}" i]${free}`);
      }
    }
    if (S.hideAds) r.push(`shreddit-ad-post${free}`, `.thing.promoted${free}`, `.promotedlink${free}`);
    if (S.hideNsfw) r.push(`${feed}shreddit-post[nsfw]${free}`, `${feed}.thing.over18${free}`);
    style.textContent = r.length ? r.join(",\n") + " { display: none !important; }" : "";
  }

  // ---------- read posts (new Reddit + old Reddit)
  function readPost(el) {
    if (el.tagName === "SHREDDIT-POST" || el.tagName === "SHREDDIT-AD-POST") {
      const pref = el.getAttribute("subreddit-prefixed-name") || "";
      const sc = parseInt(el.getAttribute("score"), 10);
      return {
        sub: (el.getAttribute("subreddit-name") || pref.replace(/^r\//, "")).toLowerCase(),
        author: el.getAttribute("author") || "",
        title: el.getAttribute("post-title") || "",
        nsfw: el.hasAttribute("nsfw"),
        ad: el.tagName === "SHREDDIT-AD-POST",
        score: isNaN(sc) ? undefined : sc
      };
    }
    const sc = parseInt(el.dataset.score, 10);
    return {
      sub: (el.dataset.subreddit || "").toLowerCase(),
      author: el.dataset.author || "",
      title: (el.querySelector("a.title") || {}).textContent || "",
      nsfw: el.dataset.nsfw === "true" || el.classList.contains("over18"),
      ad: el.classList.contains("promoted") || el.dataset.promoted === "true",
      score: isNaN(sc) ? undefined : sc
    };
  }
  const isNew = (el) => el.tagName.startsWith("SHREDDIT");
  const boxOf = (el) => isNew(el) && el.tagName !== "SHREDDIT-COMMENT" ? (el.closest("article") || el) : el;

  // ---------- stub line ("Hidden post · Show")
  function setStub(el, box, reason, kind) {
    let stub = box.previousElementSibling;
    if (!(stub && stub.classList.contains("rw-stub"))) stub = null;
    if (!reason || !S.showStub) { if (stub) stub.remove(); return; }
    if (!stub) {
      stub = document.createElement("div");
      stub.className = "rw-stub";
      box.before(stub);
    }
    stub.textContent = `Hidden ${kind} · ${reason} `;
    const b = document.createElement("button");
    b.type = "button"; b.textContent = "Show";
    b.addEventListener("click", (e) => { e.stopPropagation(); el.dataset.rwShow = "1"; scan(); });
    stub.appendChild(b);
  }

  // ---------- Mute buttons on posts
  function addButtons(el, post) {
    if (el.dataset.rwBar || !post.sub || post.ad) return;
    el.dataset.rwBar = "1";
    const acts = [["Mute r/" + post.sub, () => mute("subs", post.sub, "r/" + post.sub)]];
    if (post.author && post.author !== "[deleted]") acts.push(["Mute u/" + post.author, () => mute("users", post.author.toLowerCase(), "u/" + post.author)]);
    if (isNew(el)) {
      const bar = document.createElement("div");
      bar.className = "rw-bar";
      for (const [label, fn] of acts) {
        const b = document.createElement("button");
        b.type = "button"; b.className = "rw-chip"; b.textContent = label;
        b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
        bar.appendChild(b);
      }
      el.after(bar);
    } else {
      const list = el.querySelector("ul.flat-list.buttons");
      if (!list) return;
      for (const [label, fn] of acts) {
        const li = document.createElement("li");
        const a = document.createElement("a");
        a.href = "#"; a.className = "rw-oldlink"; a.textContent = label.toLowerCase();
        a.addEventListener("click", (e) => { e.preventDefault(); fn(); });
        li.appendChild(a); list.appendChild(li);
      }
    }
  }
  function removeButtons() {
    document.querySelectorAll(".rw-bar").forEach(b => b.remove());
    document.querySelectorAll(".rw-oldlink").forEach(a => a.parentElement.remove());
    document.querySelectorAll("[data-rw-bar]").forEach(e => delete e.dataset.rwBar);
  }

  // ---------- main pass
  function scan() {
    if (!alive()) { shutdown(); return; }
    if (!document.documentElement) return;
    document.documentElement.classList.toggle("rw-postpage", isPostPage());
    pageCount = 0;
    const onPost = isPostPage();

    for (const el of document.querySelectorAll("shreddit-post, shreddit-ad-post, .thing.link")) {
      const post = readPost(el);
      const box = boxOf(el);
      const shown = el.dataset.rwShow === "1";
      const reason = (onPost && !post.ad) || shown ? "" : RW.hideReason(post, S, M, true);
      hide(el, box, reason, "post");
      if (!reason && S.enabled && S.pageButtons) addButtons(el, post);
    }

    for (const el of document.querySelectorAll("shreddit-comment[author], .thing.comment[data-author]")) {
      const author = (el.getAttribute("author") || el.dataset.author || "").toLowerCase();
      const shown = el.dataset.rwShow === "1";
      const reason = S.enabled && S.hideComments && !shown && M.users.includes(author) ? "u/" + author : "";
      hide(el, el, reason, "comment");
    }

    if (pageCount !== lastSent) {
      lastSent = pageCount;
      try { chrome.runtime.sendMessage({ type: "rw-count", count: pageCount }).catch(() => {}); } catch { shutdown(); }
    }
    if (newHidden) { clearTimeout(saveTimer); saveTimer = setTimeout(saveStats, 2000); }
  }

  function hide(el, box, reason, kind) {
    const off = !!reason && !S.showStub;
    box.classList.toggle("rw-hidden", !!reason);
    const bar = el.nextElementSibling;
    if (bar && bar.classList.contains("rw-bar")) bar.classList.toggle("rw-hidden", !!reason);
    const hr = box.nextElementSibling;
    if (hr && hr.tagName === "HR" && box !== el) hr.classList.toggle("rw-hidden", off);
    setStub(el, box, reason, kind);
    if (reason) {
      pageCount++;
      if (!counted.has(el)) { counted.add(el); newHidden++; }
    }
  }

  async function saveStats() {
    const n = newHidden; newHidden = 0;
    if (!n || !alive()) return;
    const s = await chrome.storage.local.get("stats");
    const stats = Object.assign({ total: 0 }, s.stats);
    stats.total += n;
    chrome.storage.local.set({ stats });
  }
  function soon() { clearTimeout(timer); timer = setTimeout(scan, 150); }

  // ---------- muting from the page
  async function mute(kind, value, label) {
    if (!alive()) { toast("Watcher for Reddit was updated. Refresh this page."); return; }
    const s = await chrome.storage.local.get("mutes");
    const m = Object.assign({ subs: [], users: [], words: [] }, s.mutes);
    if (!m[kind].includes(value)) m[kind].push(value);
    await chrome.storage.local.set({ mutes: m });
    toast(`Muted ${label}`, async () => {
      const s2 = await chrome.storage.local.get("mutes");
      const m2 = Object.assign({ subs: [], users: [], words: [] }, s2.mutes);
      m2[kind] = m2[kind].filter(v => v !== value);
      await chrome.storage.local.set({ mutes: m2 });
    });
  }

  let toastEl = null, toastTimer = null;
  function toast(text, undo) {
    if (!toastEl) { toastEl = document.createElement("div"); toastEl.className = "rw-toast"; document.body.appendChild(toastEl); }
    toastEl.textContent = text;
    if (undo) {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = "Undo";
      b.addEventListener("click", () => { undo(); toastEl.classList.remove("rw-show"); });
      toastEl.appendChild(b);
    }
    toastEl.classList.add("rw-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("rw-show"), 5000);
  }

  // ---------- wiring
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg && msg.type === "rw-page-count") reply({ count: pageCount });
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || !(ch.settings || ch.mutes)) return;
    const had = S.pageButtons && S.enabled;
    loadState().then(() => {
      if (had && !(S.pageButtons && S.enabled)) removeButtons();
      buildRules(); scan();
    });
  });

  loadState().then(() => {
    buildRules();
    (document.head || document.documentElement).appendChild(style);
    const start = () => {
      scan();
      observer = new MutationObserver(soon);
      observer.observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) start(); else document.addEventListener("DOMContentLoaded", start, { once: true });
  });
})();
