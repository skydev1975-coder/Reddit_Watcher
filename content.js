// Reddit Watcher - runs on reddit.com: hides muted posts, adds small Mute / Watch buttons,
// and fetches data for the background when needed (uses your signed-in session).
(function () {
  let settings = RW.DEFAULTS.settings, mutes = RW.DEFAULTS.mutes, watches = [];
  let hiddenCount = 0, timer = null;

  async function loadState() {
    const s = await chrome.storage.local.get(["settings", "mutes", "watches"]);
    settings = Object.assign({}, RW.DEFAULTS.settings, s.settings);
    mutes = Object.assign({ subs: [], users: [], words: [] }, s.mutes);
    watches = s.watches || [];
  }

  // ---------- read a post element (new Reddit + old Reddit)
  function readPost(el) {
    if (el.tagName === "SHREDDIT-POST") {
      const pref = el.getAttribute("subreddit-prefixed-name") || "";
      return {
        sub: (el.getAttribute("subreddit-name") || pref.replace(/^r\//, "")).toLowerCase(),
        author: el.getAttribute("author") || "",
        title: el.getAttribute("post-title") || "",
        nsfw: el.hasAttribute("nsfw")
      };
    }
    return { // old reddit .thing.link
      sub: (el.dataset.subreddit || "").toLowerCase(),
      author: el.dataset.author || "",
      title: (el.querySelector("a.title") || {}).textContent || "",
      nsfw: el.dataset.nsfw === "true" || el.classList.contains("over18")
    };
  }
  const boxOf = (el) => el.tagName === "SHREDDIT-POST" ? (el.closest("article") || el) : el;

  // ---------- page buttons
  function addButtons(el, post) {
    if (el.dataset.rwBar || !post.sub) return;
    el.dataset.rwBar = "1";
    const actions = [["Mute r/" + post.sub, () => mute("subs", post.sub, "r/" + post.sub)]];
    if (post.author && post.author !== "[deleted]") actions.push(["Mute u/" + post.author, () => mute("users", post.author.toLowerCase(), "u/" + post.author)]);
    actions.push(["Watch r/" + post.sub, () => watchSub(post.sub)]);

    if (el.tagName === "SHREDDIT-POST") {
      const bar = document.createElement("div");
      bar.className = "rw-bar";
      for (const [label, fn] of actions) {
        const b = document.createElement("button");
        b.type = "button"; b.className = "rw-chip"; b.textContent = label;
        b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
        bar.appendChild(b);
      }
      el.after(bar);
    } else {
      const list = el.querySelector("ul.flat-list.buttons");
      if (!list) return;
      for (const [label, fn] of actions) {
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
    hiddenCount = 0;
    const posts = document.querySelectorAll("shreddit-post, .thing.link");
    for (const el of posts) {
      const post = readPost(el);
      const box = boxOf(el);
      const muted = settings.hideOnReddit && RW.isMuted(post, mutes, settings.hideNsfw);
      box.classList.toggle("rw-hidden", !!muted);
      const bar = el.nextElementSibling;
      if (bar && bar.classList.contains("rw-bar")) bar.classList.toggle("rw-hidden", !!muted);
      if (muted) hiddenCount++;
      else if (settings.pageButtons) addButtons(el, post);
    }
  }
  function soon() { clearTimeout(timer); timer = setTimeout(scan, 200); }

  // ---------- actions
  async function mute(kind, value, label) {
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
  async function watchSub(name) {
    const s = await chrome.storage.local.get("watches");
    const list = s.watches || [];
    if (list.some(w => w.type === "sub" && w.name === name)) { toast(`Already watching r/${name}`); return; }
    const w = { id: RW.uid(), type: "sub", name, sort: "new", include: [], exclude: [], minScore: 0, whole: true, enabled: true, baselined: false };
    list.push(w);
    await chrome.storage.local.set({ watches: list });
    toast(`Watching r/${name}`, async () => {
      const s2 = await chrome.storage.local.get("watches");
      await chrome.storage.local.set({ watches: (s2.watches || []).filter(x => x.id !== w.id) });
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

  // ---------- messages from background / popup
  const pageFetch = (typeof content !== "undefined" && content.fetch) ? content.fetch.bind(content) : fetch.bind(window);
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg) return;
    if (msg.type === "rw-hidden-count") { reply({ count: hiddenCount }); return; }
    if (msg.type === "rw-fetch") {
      const u = new URL(msg.url);
      u.host = location.host; // same site as this tab, so the login cookie is used
      pageFetch(u.toString(), { credentials: "include", headers: { Accept: "application/json" } })
        .then(async r => {
          if (r.status === 429) return reply({ ok: false, code: "busy" });
          if (r.status === 404) return reply({ ok: false, code: "notfound" });
          if (!r.ok || !(r.headers.get("content-type") || "").includes("json")) return reply({ ok: false, code: "signin" });
          reply({ ok: true, json: await r.json() });
        })
        .catch(() => reply({ ok: false, code: "offline" }));
      return true;
    }
  });

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || !(ch.settings || ch.mutes || ch.watches)) return;
    const hadButtons = settings.pageButtons;
    loadState().then(() => { if (hadButtons && !settings.pageButtons) removeButtons(); scan(); });
  });

  loadState().then(() => {
    scan();
    new MutationObserver(soon).observe(document.body, { childList: true, subtree: true });
  });
})();
