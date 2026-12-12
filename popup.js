// Watcher for Reddit - popup
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
let S = null, pageCount = null;

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

async function load() {
  const d = RW.DEFAULTS;
  const s = await chrome.storage.local.get(["settings", "mutes", "stats"]);
  S = {
    settings: Object.assign({}, d.settings, s.settings),
    mutes: Object.assign({ subs: [], users: [], words: [] }, s.mutes),
    stats: Object.assign({ total: 0 }, s.stats)
  };
}
const put = (o) => chrome.storage.local.set(o);
const setSetting = (k, v) => put({ settings: Object.assign({}, S.settings, { [k]: v }) });

let flashing = false, flashTimer;
function renderStatus() {
  if (flashing) return;
  const el = $("#status");
  if (!S.settings.enabled) { el.textContent = "Off · Reddit shows everything"; return; }
  const total = S.stats.total.toLocaleString();
  el.textContent = pageCount != null
    ? `${pageCount} hidden on this page · ${total} total`
    : `${total} posts hidden so far`;
}
function flash(text) {
  const el = $("#status");
  el.textContent = text; el.style.color = "var(--accent-hi)";
  flashing = true; clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashing = false; el.style.color = ""; renderStatus(); }, 2600);
}

function render() {
  const st = S.settings;
  document.body.className = (st.theme === "light" ? "light" : "dark") + (st.enabled ? "" : " off");
  $("#enabled").checked = st.enabled;
  renderStatus();

  for (const g of $$(".group")) {
    const kind = g.dataset.kind, chips = $(".chips", g);
    chips.textContent = "";
    const list = S.mutes[kind];
    if (!list.length) { chips.append(h("span", { class: "none" }, "Nothing muted")); continue; }
    const pre = kind === "subs" ? "r/" : kind === "users" ? "u/" : "";
    for (const v of list) chips.append(h("span", { class: "chip" }, pre + v,
      h("button", { title: "Unmute", onclick: () => unmute(kind, v) }, "✕")));
  }
  const mc = S.mutes.subs.length + S.mutes.users.length + S.mutes.words.length;
  $("#muteCount").textContent = mc || "";

  for (const k of ["hideAds", "hideNsfw", "hideComments", "showStub", "pageButtons"]) $("#" + k).checked = !!st[k];
  if (document.activeElement !== $("#minScore")) $("#minScore").value = String(st.minScore || 0);
  $("#theme").value = st.theme;
  $("#ver").textContent = "v" + RW.VERSION;
}

async function addMute(kind, raw) {
  const v = kind === "subs" ? RW.cleanSub(raw) : kind === "users" ? RW.cleanUser(raw) : RW.cleanWord(raw);
  if (!v) { flash("That doesn't look right, check the spelling"); return false; }
  const mutes = JSON.parse(JSON.stringify(S.mutes));
  if (mutes[kind].includes(v)) { flash("Already muted"); return true; }
  mutes[kind].push(v);
  await put({ mutes });
  flash("Muted " + (kind === "subs" ? "r/" : kind === "users" ? "u/" : "") + v);
  return true;
}
async function unmute(kind, v) {
  const mutes = JSON.parse(JSON.stringify(S.mutes));
  mutes[kind] = mutes[kind].filter(x => x !== v);
  await put({ mutes });
}

function exportBackup() {
  const data = { app: "Watcher for Reddit", version: RW.VERSION, settings: S.settings, mutes: S.mutes };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  h("a", { href: url, download: "Watcher_for_Reddit_backup.json" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function importBackup(file) {
  try {
    const d = JSON.parse(await file.text());
    if (d.app !== "Watcher for Reddit" && d.app !== "Reddit Watcher") throw new Error();
    const m = Object.assign({ subs: [], users: [], words: [] }, d.mutes);
    await put({
      settings: Object.assign({}, RW.DEFAULTS.settings, d.settings),
      mutes: {
        subs: (m.subs || []).map(RW.cleanSub).filter(Boolean),
        users: (m.users || []).map(RW.cleanUser).filter(Boolean),
        words: (m.words || []).map(RW.cleanWord).filter(Boolean)
      }
    });
    flash("Backup loaded");
  } catch { flash("That file isn't a Watcher for Reddit backup"); }
}

async function askPageCount() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const r = await chrome.tabs.sendMessage(tab.id, { type: "rw-page-count" });
    if (r && typeof r.count === "number") { pageCount = r.count; renderStatus(); }
  } catch { /* not a Reddit tab */ }
}

function wire() {
  $$(".tabs button").forEach(b => b.addEventListener("click", () => {
    $$(".tabs button").forEach(x => x.classList.toggle("active", x === b));
    $$(".tab").forEach(t => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
  }));
  $("#enabled").addEventListener("change", e => setSetting("enabled", e.target.checked));
  for (const g of $$(".group")) {
    const input = $("input", g), btn = $("button", g);
    const go = async () => { if (input.value.trim() && await addMute(g.dataset.kind, input.value)) input.value = ""; };
    btn.addEventListener("click", go);
    input.addEventListener("keydown", e => { if (e.key === "Enter") go(); });
  }
  for (const k of ["hideAds", "hideNsfw", "hideComments", "showStub", "pageButtons"])
    $("#" + k).addEventListener("change", e => setSetting(k, e.target.checked));
  $("#minScore").addEventListener("change", e => setSetting("minScore", Math.max(0, parseInt(e.target.value, 10) || 0)));
  $("#theme").addEventListener("change", e => setSetting("theme", e.target.value));
  $("#export").addEventListener("click", exportBackup);
  $("#import").addEventListener("click", () => $("#importFile").click());
  $("#importFile").addEventListener("change", e => { if (e.target.files[0]) importBackup(e.target.files[0]); e.target.value = ""; });
  $("#resetStats").addEventListener("click", () => put({ stats: { total: 0 } }));
  $("#support").addEventListener("click", e => { e.preventDefault(); chrome.tabs.create({ url: RW.SUPPORT_URL }); });
  $$(".donate [data-url]").forEach(b => b.addEventListener("click", () => chrome.tabs.create({ url: b.dataset.url })));
  $("#copyBtc").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("#btcAddress").textContent.trim()); $("#copyBtc").textContent = "Copied \u2713"; }
    catch { $("#copyBtc").textContent = "Select it"; }
    setTimeout(() => { $("#copyBtc").textContent = "Copy"; }, 1500);
  });
  chrome.storage.onChanged.addListener(async (ch, area) => {
    if (area !== "local") return;
    await load(); render();
    if (ch.settings || ch.mutes) setTimeout(askPageCount, 400);
  });
}

(async function init() {
  await load();
  wire();
  render();
  askPageCount();
})();
