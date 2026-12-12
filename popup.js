// Reddit Watcher - popup / full page
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
let S = null;                 // current state
let addType = "sub";
const openEditors = new Set();

// Small DOM builder (no innerHTML, so post titles can never inject code)
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

async function load() {
  const d = RW.DEFAULTS;
  const s = await chrome.storage.local.get(Object.keys(d));
  S = {
    settings: Object.assign({}, d.settings, s.settings),
    watches: s.watches || [],
    mutes: Object.assign({ subs: [], users: [], words: [] }, s.mutes),
    found: s.found || [],
    status: Object.assign({}, d.status, s.status)
  };
}
const put = (obj) => chrome.storage.local.set(obj);

// ---------- render
function render() {
  document.body.className = (S.settings.theme === "light" ? "light" : "dark") + (location.search.includes("page=1") ? " page" : "");
  renderStatus(); renderFound(); renderWatches(); renderMutes(); renderSettings();
  const unread = S.found.filter(p => p.unread).length;
  $("#unreadCount").textContent = unread ? unread : "";
  $("#watchCount").textContent = S.watches.length || "";
  const mc = S.mutes.subs.length + S.mutes.users.length + S.mutes.words.length;
  $("#muteCount").textContent = mc || "";
  $("#pause").textContent = S.settings.paused ? "Resume" : "Pause";
}

let flashing = false;
function renderStatus() {
  if (flashing) return;
  const st = S.status, el = $("#status");
  const notice = $("#notice");
  notice.classList.add("hidden");
  const n = S.watches.filter(w => w.enabled !== false).length;
  let text;
  if (!S.watches.length) text = "Add something to watch to start";
  else if (S.settings.paused) text = "Paused";
  else if (st.checking) text = "Checking Reddit…";
  else if (st.error === "signin") {
    text = "Can't read Reddit";
    showNotice("Sign in to reddit.com in this browser, then check again.", "Open Reddit", () => chrome.tabs.create({ url: "https://www.reddit.com/login" }));
  }
  else if (st.error === "busy") text = "Reddit is busy, will retry next check";
  else if (st.error === "offline") text = "No connection, will retry";
  else if (st.error) text = "Something went wrong, will retry";
  else {
    const left = Math.max(0, Math.round((st.nextCheck - Date.now()) / 60000));
    text = `Watching ${n} · ` + (st.lastCheck ? (left ? `next check in ${left} min` : "checking soon") : "first check soon");
  }
  el.textContent = text;
}
function showNotice(text, btn, fn) {
  $("#noticeText").textContent = text;
  const b = $("#noticeBtn"); b.textContent = btn; b.onclick = fn;
  $("#notice").classList.remove("hidden");
}

function renderFound() {
  const box = $("#foundList"); box.textContent = "";
  const q = $("#filter").value.trim().toLowerCase();
  const list = S.found.filter(p => !q || (p.title + " " + p.sub + " " + p.author + " " + p.hit).toLowerCase().includes(q));
  if (!list.length) {
    box.append(h("div", { class: "empty" }, q ? "No posts match that filter." :
      S.watches.length ? "Nothing new yet. New posts will show up here." : "Go to Watch and add a subreddit, user or search."));
    return;
  }
  for (const p of list.slice(0, 150)) {
    box.append(h("div", { class: "post" + (p.unread ? " unread" : ""), title: p.title, onclick: () => openPost(p) },
      h("div", { class: "t" }, p.title),
      h("div", { class: "meta" },
        h("b", {}, "r/" + p.sub),
        p.author ? h("span", {}, "u/" + p.author) : null,
        h("span", {}, RW.shortNum(p.score) + " upvotes"),
        h("span", {}, RW.shortNum(p.comments) + " comments"),
        h("span", {}, RW.timeAgo(p.ts)),
        h("span", { class: "tag hit" }, p.hit),
        p.flair ? h("span", { class: "tag" }, p.flair) : null),
      h("div", { class: "acts" },
        h("button", { class: "mini", onclick: (e) => { e.stopPropagation(); addMute("subs", p.sub); } }, "Mute r/" + p.sub),
        h("button", { class: "mini", title: "Remove", onclick: (e) => { e.stopPropagation(); removeFound(p.id); } }, "✕"))
    ));
  }
}

function watchSummary(w) {
  const bits = [w.type === "sub" ? (w.sort === "hot" ? "Hot posts" : "New posts") : w.type === "user" ? "User posts" : (w.sort === "hot" ? "Top results" : "Newest results")];
  if (w.include.length) bits.push("must say: " + w.include.join(", "));
  if (w.exclude.length) bits.push("skip: " + w.exclude.join(", "));
  if (w.minScore) bits.push(w.minScore + "+ upvotes");
  return bits.join(" · ");
}

function renderWatches() {
  const box = $("#watchList"); box.textContent = "";
  if (!S.watches.length) {
    box.append(h("div", { class: "empty" }, "Add a subreddit, user or search above to start."));
    return;
  }
  for (const w of S.watches) {
    const open = openEditors.has(w.id);
    const card = h("div", { class: "watch" + (w.enabled === false ? " off" : "") },
      h("div", { class: "wh" },
        h("div", { class: "name", title: RW.watchLabel(w) }, RW.watchLabel(w)),
        h("button", { class: "linkbtn", onclick: () => { open ? openEditors.delete(w.id) : openEditors.add(w.id); renderWatches(); } }, open ? "Done" : "Edit"),
        h("label", { class: "switch", title: "On / off" },
          h("input", { type: "checkbox", checked: w.enabled !== false, onchange: (e) => updateWatch(w.id, { enabled: e.target.checked }) }),
          h("span"))),
      h("div", { class: "wsub" }, watchSummary(w), w.error ? h("span", { class: "err" }, " · " + w.error) : null));

    if (open) {
      const seg = h("div", { class: "seg" },
        ...[["new", w.type === "search" ? "Newest" : "New posts"], ["hot", w.type === "search" ? "Top this week" : "Hot posts"]].map(([v, label]) =>
          h("button", { class: (w.sort || "new") === v ? "on" : "", onclick: () => updateWatch(w.id, { sort: v, baselined: false }) }, label)));
      card.append(h("div", { class: "edit" },
        w.type !== "user" ? seg : null,
        h("label", {}, "Must include any of these words",
          h("input", { class: "field", value: w.include.join(", "), placeholder: "e.g. free, giveaway",
            onchange: (e) => updateWatch(w.id, { include: RW.splitList(e.target.value).map(RW.cleanWord).filter(Boolean) }) })),
        h("label", {}, "Never include these words",
          h("input", { class: "field", value: w.exclude.join(", "), placeholder: "e.g. free trial",
            onchange: (e) => updateWatch(w.id, { exclude: RW.splitList(e.target.value).map(RW.cleanWord).filter(Boolean) }) })),
        h("div", { class: "two" },
          h("label", {}, "Min upvotes",
            h("input", { class: "field", type: "number", min: "0", step: "10", value: String(w.minScore || 0),
              onchange: (e) => updateWatch(w.id, { minScore: Math.max(0, parseInt(e.target.value, 10) || 0) }) })),
          h("label", { class: "check", style: "color:var(--text)" },
            h("input", { type: "checkbox", checked: w.whole !== false, onchange: (e) => updateWatch(w.id, { whole: e.target.checked }) }),
            "Whole words only")),
        h("div", {}, h("button", { class: "btn small danger", onclick: () => removeWatch(w.id) }, "Remove"))));
    }
    box.append(card);
  }
}

function renderMutes() {
  for (const g of $$(".group")) {
    const kind = g.dataset.kind, chips = $(".chips", g);
    chips.textContent = "";
    const list = S.mutes[kind];
    if (!list.length) { chips.append(h("span", { class: "none" }, "Nothing muted")); continue; }
    const prefix = kind === "subs" ? "r/" : kind === "users" ? "u/" : "";
    for (const v of list) chips.append(h("span", { class: "chip" }, prefix + v,
      h("button", { title: "Unmute", onclick: () => removeMute(kind, v) }, "✕")));
  }
  $("#hideOnReddit").checked = S.settings.hideOnReddit;
  $("#hideNsfw").checked = S.settings.hideNsfw;
}

function renderSettings() {
  $("#interval").value = String(S.settings.interval);
  $("#theme").value = S.settings.theme;
  $("#alerts").checked = S.settings.alerts;
  $("#pageButtons").checked = S.settings.pageButtons;
  $("#ver").textContent = "v" + RW.VERSION;
}

// ---------- actions
async function openPost(p) {
  const found = S.found.map(x => x.id === p.id ? Object.assign({}, x, { unread: false }) : x);
  await put({ found });
  chrome.tabs.create({ url: p.url });
}
async function removeFound(id) { await put({ found: S.found.filter(p => p.id !== id) }); }

async function addWatch() {
  const input = $("#addName");
  const raw = input.value.trim();
  if (!raw) return;
  const name = addType === "sub" ? RW.cleanSub(raw) : addType === "user" ? RW.cleanUser(raw) : RW.cleanWord(raw);
  if (!name) { flash(addType === "sub" ? "That isn't a valid subreddit name" : addType === "user" ? "That isn't a valid username" : "Type 2 or more letters"); return; }
  if (S.watches.some(w => w.type === addType && w.name === name)) { flash("Already watching that"); return; }
  const w = { id: RW.uid(), type: addType, name, sort: "new", include: [], exclude: [], minScore: 0, whole: true, enabled: true, baselined: false };
  input.value = "";
  await put({ watches: [...S.watches, w] });
  flash("Added " + RW.watchLabel(w) + " · alerts start with the next new post");
}
async function updateWatch(id, patch) {
  const watches = S.watches.map(w => w.id === id ? Object.assign({}, w, patch) : w);
  await put({ watches });
}
async function removeWatch(id) {
  openEditors.delete(id);
  await put({ watches: S.watches.filter(w => w.id !== id) });
}

async function addMute(kind, raw) {
  const v = kind === "subs" ? RW.cleanSub(raw) : kind === "users" ? RW.cleanUser(raw) : RW.cleanWord(raw);
  if (!v) { flash("That doesn't look right, check the spelling"); return false; }
  const mutes = JSON.parse(JSON.stringify(S.mutes));
  if (!mutes[kind].includes(v)) mutes[kind].push(v);
  // drop already-found posts that are now muted
  const found = S.found.filter(p => !RW.isMuted(p, mutes, S.settings.hideNsfw));
  await put({ mutes, found });
  flash("Muted " + (kind === "subs" ? "r/" : kind === "users" ? "u/" : "") + v);
  return true;
}
async function removeMute(kind, v) {
  const mutes = JSON.parse(JSON.stringify(S.mutes));
  mutes[kind] = mutes[kind].filter(x => x !== v);
  await put({ mutes });
}
async function setSetting(k, v) { await put({ settings: Object.assign({}, S.settings, { [k]: v }) }); }

let flashTimer;
function flash(text) {
  const el = $("#status");
  el.textContent = text; el.style.color = "var(--accent-hi)";
  flashing = true;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashing = false; el.style.color = ""; renderStatus(); }, 2600);
}

async function exportBackup() {
  const data = { app: "Reddit Watcher", version: RW.VERSION, settings: S.settings, watches: S.watches.map(w => Object.assign({}, w, { baselined: false, error: "" })), mutes: S.mutes };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  h("a", { href: url, download: "Reddit_Watcher_backup.json" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function importBackup(file) {
  try {
    const d = JSON.parse(await file.text());
    if (d.app !== "Reddit Watcher") throw new Error();
    await put({
      settings: Object.assign({}, RW.DEFAULTS.settings, d.settings),
      watches: (d.watches || []).map(w => Object.assign({ include: [], exclude: [], minScore: 0, whole: true, sort: "new" }, w, { baselined: false })),
      mutes: Object.assign({ subs: [], users: [], words: [] }, d.mutes)
    });
    flash("Backup loaded");
  } catch { flash("That file isn't a Reddit Watcher backup"); }
}

async function checkPermission() {
  if (!chrome.permissions || !chrome.permissions.contains) return;
  const ok = await chrome.permissions.contains({ origins: ["https://www.reddit.com/*"] });
  if (!ok) showNotice("Reddit Watcher needs permission to read Reddit.", "Allow", async () => {
    const got = await chrome.permissions.request({ origins: ["https://www.reddit.com/*", "https://old.reddit.com/*"] });
    if (got) { $("#notice").classList.add("hidden"); chrome.runtime.sendMessage({ type: "check-now" }); }
  });
}

async function showPageHidden() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https:\/\/(www|old)\.reddit\.com\//.test(tab.url || "")) return;
    const r = await chrome.tabs.sendMessage(tab.id, { type: "rw-hidden-count" });
    if (r && r.count) { $("#pageHidden").textContent = `${r.count} post${r.count === 1 ? "" : "s"} hidden on this page`; $("#pageHidden").classList.remove("hidden"); }
  } catch { /* not a reddit tab */ }
}

// ---------- wire up
function wire() {
  $$(".tabs button").forEach(b => b.addEventListener("click", () => {
    $$(".tabs button").forEach(x => x.classList.toggle("active", x === b));
    $$(".tab").forEach(t => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
  }));
  $("#check").addEventListener("click", () => {
    if (!S.watches.length) { flash("Add something to watch first"); return; }
    $("#status").textContent = "Checking Reddit…";
    chrome.runtime.sendMessage({ type: "check-now" });
  });
  $("#pause").addEventListener("click", () => setSetting("paused", !S.settings.paused));
  $("#filter").addEventListener("input", renderFound);
  $("#readAll").addEventListener("click", () => put({ found: S.found.map(p => Object.assign({}, p, { unread: false })) }));
  $("#clearFound").addEventListener("click", () => { if (S.found.length && confirm("Clear all found posts?")) put({ found: [] }); });

  $$("#addType button").forEach(b => b.addEventListener("click", () => {
    addType = b.dataset.type;
    $$("#addType button").forEach(x => x.classList.toggle("on", x === b));
    $("#addName").placeholder = { sub: "e.g. pcgaming", user: "e.g. spez", search: "e.g. free game" }[addType];
    $("#addName").focus();
  }));
  $("#addWatch").addEventListener("click", addWatch);
  $("#addName").addEventListener("keydown", e => { if (e.key === "Enter") addWatch(); });

  for (const g of $$(".group")) {
    const input = $("input", g), btn = $("button", g);
    const go = async () => { if (input.value.trim() && await addMute(g.dataset.kind, input.value)) input.value = ""; };
    btn.addEventListener("click", go);
    input.addEventListener("keydown", e => { if (e.key === "Enter") go(); });
  }
  $("#hideOnReddit").addEventListener("change", e => setSetting("hideOnReddit", e.target.checked));
  $("#hideNsfw").addEventListener("change", e => setSetting("hideNsfw", e.target.checked));
  $("#interval").addEventListener("change", e => setSetting("interval", parseInt(e.target.value, 10)));
  $("#theme").addEventListener("change", e => setSetting("theme", e.target.value));
  $("#alerts").addEventListener("change", e => setSetting("alerts", e.target.checked));
  $("#pageButtons").addEventListener("change", e => setSetting("pageButtons", e.target.checked));
  $("#export").addEventListener("click", exportBackup);
  $("#import").addEventListener("click", () => $("#importFile").click());
  $("#importFile").addEventListener("change", e => { if (e.target.files[0]) importBackup(e.target.files[0]); e.target.value = ""; });
  $("#support").addEventListener("click", e => { e.preventDefault(); chrome.tabs.create({ url: RW.SUPPORT_URL }); });
  $$(".donate [data-url]").forEach(b => b.addEventListener("click", () => chrome.tabs.create({ url: b.dataset.url })));
  $("#copyBtc").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("#btcAddress").textContent.trim()); $("#copyBtc").textContent = "Copied ✓"; }
    catch { $("#copyBtc").textContent = "Select it"; }
    setTimeout(() => { $("#copyBtc").textContent = "Copy"; }, 1500);
  });

  chrome.storage.onChanged.addListener(async (ch, area) => { if (area === "local") { await load(); render(); } });
  setInterval(renderStatus, 30000);
}

(async function init() {
  await load();
  wire();
  render();
  checkPermission();
  showPageHidden();
  if (S.found.some(p => p.unread)) chrome.runtime.sendMessage({ type: "badge" });
  if (!S.watches.length) $$(".tabs button")[1].click();
})();
