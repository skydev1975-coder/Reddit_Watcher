// Reddit Watcher - shared helpers (used by background, popup and content script)
// by skyDev / Anti Ripple
var RW = (function () {
  const VERSION = "2.0.1";
  const SUPPORT_URL = "https://antiripple.github.io";
  const BASE = "https://www.reddit.com";

  const DEFAULTS = {
    settings: {
      interval: 5,          // minutes between checks
      alerts: true,         // desktop pop-ups
      theme: "dark",        // dark | light
      hideOnReddit: true,   // hide muted posts while browsing reddit.com
      hideNsfw: false,      // hide NSFW everywhere
      pageButtons: true,    // small Mute / Watch buttons on reddit.com posts
      paused: false
    },
    watches: [],            // {id,type:'sub'|'user'|'search',name,sort:'new'|'hot',include:[],exclude:[],minScore:0,whole:true,enabled:true,baselined:false}
    mutes: { subs: [], users: [], words: [] },
    found: [],              // {id,title,url,sub,author,ts,score,comments,flair,nsfw,hit,watch,unread}
    seen: [],               // post ids already handled
    status: { lastCheck: 0, nextCheck: 0, error: "", checking: false }
  };

  // ---------- text cleanup
  function cleanSub(t) {
    t = String(t || "").trim();
    const m = t.match(/(?:^|\/)r\/([A-Za-z0-9_]+)/);
    if (m) t = m[1];
    t = t.replace(/^\/+|\/+$/g, "").toLowerCase();
    return /^[a-z0-9_]{2,21}$/.test(t) ? t : null;
  }
  function cleanUser(t) {
    t = String(t || "").trim();
    const m = t.match(/(?:^|\/)u(?:ser)?\/([A-Za-z0-9_-]+)/);
    if (m) t = m[1];
    t = t.replace(/^@|^\/+|\/+$/g, "");
    return /^[A-Za-z0-9_-]{3,20}$/.test(t) ? t.toLowerCase() : null;
  }
  function cleanWord(t) {
    t = String(t || "").trim().toLowerCase().replace(/\s+/g, " ");
    return t.length >= 2 && t.length <= 60 ? t : null;
  }
  function splitList(text) {
    return String(text || "").split(/[,\n]/).map(s => s.trim()).filter(Boolean);
  }

  // ---------- matching
  function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  function hasWord(hay, word, whole) {
    if (!word) return false;
    if (!whole) return hay.toLowerCase().includes(word.toLowerCase());
    return new RegExp("(?<![\\p{L}\\p{N}_])" + esc(word) + "(?![\\p{L}\\p{N}_])", "iu").test(hay);
  }
  function firstHit(hay, words, whole) {
    for (const w of words || []) if (hasWord(hay, w, whole)) return w;
    return null;
  }

  // Is a post muted? (global mute lists)
  function isMuted(post, mutes, hideNsfw) {
    if (!post) return false;
    if (hideNsfw && post.nsfw) return "nsfw";
    if (mutes.subs.includes((post.sub || "").toLowerCase())) return "sub";
    if (post.author && mutes.users.includes(post.author.toLowerCase())) return "user";
    if (firstHit(post.title || "", mutes.words, true)) return "word";
    return false;
  }

  // Does a post pass one watch's own filters? Returns label for the "matched" column or null.
  function watchHit(post, w) {
    const hay = (post.title || "") + " " + (post.text || "");
    if ((w.minScore || 0) > 0 && (post.score || 0) < w.minScore) return null;
    if (w.exclude && w.exclude.length && firstHit(hay, w.exclude, w.whole !== false)) return null;
    if (w.include && w.include.length) return firstHit(hay, w.include, w.whole !== false);
    if (w.type === "search") return w.name;
    if (w.type === "user") return "u/" + w.name;
    return w.sort === "hot" ? "hot" : "new post";
  }

  // ---------- Reddit
  function watchUrl(w) {
    const q = "raw_json=1";
    if (w.type === "sub") return `${BASE}/r/${w.name}/${w.sort === "hot" ? "hot" : "new"}.json?limit=${w.sort === "hot" ? 25 : 50}&${q}`;
    if (w.type === "user") return `${BASE}/user/${w.name}/submitted.json?sort=new&limit=25&${q}`;
    return `${BASE}/search.json?q=${encodeURIComponent(w.name)}&sort=${w.sort === "hot" ? "hot" : "new"}&t=week&type=link&limit=25&${q}`;
  }
  function parseListing(json) {
    const kids = (json && json.data && json.data.children) || [];
    return kids.filter(k => k && k.kind === "t3" && k.data).map(k => {
      const d = k.data;
      return {
        id: d.name || ("t3_" + d.id),
        title: d.title || "",
        text: (d.selftext || "").slice(0, 2000),
        url: BASE + (d.permalink || ""),
        sub: String(d.subreddit || "").toLowerCase(),
        author: d.author || "",
        ts: (d.created_utc || Date.now() / 1000) * 1000,
        score: d.score || 0,
        comments: d.num_comments || 0,
        flair: d.link_flair_text || "",
        nsfw: !!d.over_18
      };
    });
  }

  function timeAgo(ts) {
    const m = Math.floor((Date.now() - ts) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return m + " min ago";
    if (m < 1440) return Math.floor(m / 60) + " h ago";
    return Math.floor(m / 1440) + " d ago";
  }
  function shortNum(n) { return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n); }
  function watchLabel(w) { return w.type === "sub" ? "r/" + w.name : w.type === "user" ? "u/" + w.name : "“" + w.name + "”"; }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  return { VERSION, SUPPORT_URL, BASE, DEFAULTS, cleanSub, cleanUser, cleanWord, splitList,
           hasWord, firstHit, isMuted, watchHit, watchUrl, parseListing, timeAgo, shortNum, watchLabel, uid };
})();
if (typeof module !== "undefined") module.exports = RW;
