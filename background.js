// The only place that writes to storage. Battle tabs and the popup send messages
// here, and writes run one at a time. Otherwise two overlapping read-modify-write
// cycles can undo each other (e.g. a deleted replay coming back).

const DAY_MS = 24 * 60 * 60 * 1000;

let queue = Promise.resolve();

// Run `change(replays)` after all earlier writes. It returns the new array,
// or null to leave storage alone. Resolves to whether anything was written.
function updateReplays(change) {
  const run = queue.then(async () => {
    const { replays = [] } = await chrome.storage.local.get('replays');
    const next = change(replays);
    if (!next) return false;
    await chrome.storage.local.set({ replays: next });
    return true;
  });
  queue = run.catch(() => {});
  return run;
}

function patchReplay(url, patch) {
  return updateReplays((replays) =>
    replays.some((r) => r.url === url)
      ? replays.map((r) => (r.url === url ? { ...r, ...patch } : r))
      : null
  );
}

// Look up the result of a finished battle in its replay log.
async function fetchWinner(url, timestamp) {
  const response = await fetch(url + '.log');
  if (!response.ok && response.status !== 404) return false;

  const lines = response.ok ? (await response.text()).split('\n') : [];
  const winLine = lines.find((line) => line.startsWith('|win|'));
  if (winLine) return patchReplay(url, { winner: winLine.slice(5).trim() });

  // Ties, and old replays that never got a result, won't change: stop asking.
  const isTie = lines.some((line) => line.trim() === '|tie' || line.startsWith('|tie|'));
  if (isTie || Date.now() - new Date(timestamp) > DAY_MS) {
    return patchReplay(url, { noWinner: true });
  }
  return false;
}

const handlers = {
  save: ({ replay }) =>
    updateReplays((replays) =>
      replays.some((r) => r.url === replay.url) ? null : [...replays, replay]
    ),
  patch: ({ url, patch }) => patchReplay(url, patch),
  delete: ({ url }) => updateReplays((replays) => replays.filter((r) => r.url !== url)),
  clear: () => updateReplays(() => []),
  fetchWinner: ({ url, timestamp }) => fetchWinner(url, timestamp)
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message.type];
  if (!handler) return false;
  handler(message).then(
    (changed) => sendResponse({ ok: true, changed }),
    (error) => sendResponse({ ok: false, error: error.message })
  );
  return true; // respond asynchronously
});
