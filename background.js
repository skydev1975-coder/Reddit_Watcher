// Watcher for Reddit - background: shows how many posts were hidden on each Reddit tab.
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== "rw-count" || !sender.tab) return;
  const n = msg.count || 0;
  const tabId = sender.tab.id;
  chrome.action.setBadgeBackgroundColor({ color: "#d6703a", tabId });
  if (chrome.action.setBadgeTextColor) chrome.action.setBadgeTextColor({ color: "#ffffff", tabId }).catch(() => {});
  chrome.action.setBadgeText({ text: n ? (n > 999 ? "999+" : String(n)) : "", tabId });
});
