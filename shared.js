// Watcher for Reddit - shared rules (used by the page script and the popup)
// by skyDev / Anti Ripple
var RW = (function () {
  const VERSION = "3.1.0";
  const SUPPORT_URL = "https://antiripple.github.io";

  const DEFAULTS = {
    settings: {
      enabled: true,        // master on/off
      hideNsfw: false,
      hideAds: true,        // promoted posts
      minScore: 0,          // hide feed posts below this many upvotes (0 = off)
      hideComments: true,   // hide comments from muted users
      showStub: false,      // leave a thin "Hidden post" line instead of removing
      pageButtons: true,    // Mute buttons on posts
      theme: "dark"
    },
    mutes: { subs: [], users: [], words: [] },
    stats: { total: 0 }
  };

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

  function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  function hasWord(hay, word) {
    return new RegExp("(?<![\\p{L}\\p{N}_])" + esc(word) + "(?![\\p{L}\\p{N}_])", "iu").test(hay || "");
  }

  // Why should this post be hidden? Returns a short reason, or "" to keep it.
  // post: {sub, author, title, nsfw, ad, score}
  function hideReason(post, s, mutes, isFeed) {
    if (!s.enabled || !post) return "";
    if (s.hideAds && post.ad) return "promoted";
    if (s.hideNsfw && post.nsfw) return "NSFW";
    if (post.sub && mutes.subs.includes(post.sub.toLowerCase())) return "r/" + post.sub.toLowerCase();
    if (post.author && mutes.users.includes(post.author.toLowerCase())) return "u/" + post.author;
    for (const w of mutes.words) if (hasWord(post.title, w)) return "“" + w + "”";
    if (isFeed && s.minScore > 0 && typeof post.score === "number" && post.score < s.minScore) return "under " + s.minScore + " upvotes";
    return "";
  }

  return { VERSION, SUPPORT_URL, DEFAULTS, cleanSub, cleanUser, cleanWord, hasWord, hideReason };
})();
if (typeof module !== "undefined") module.exports = RW;
