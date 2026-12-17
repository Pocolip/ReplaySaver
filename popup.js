const replayList = document.getElementById('replayList');
const emptyState = document.getElementById('emptyState');
const statusElement = document.getElementById('statusMessage');

const MAX_WINNER_LOOKUPS = 4;

let replays = []; // in storage order (oldest first)
const rows = new Map(); // url -> { element, meta, signature }
const pendingDeletes = new Set(); // removed from the list, not yet from storage

// ---- Status line -----------------------------------------------------------

let statusTimer;

function showStatus(message, isError = false) {
  clearTimeout(statusTimer);
  statusElement.textContent = message;
  statusElement.className = isError ? 'error' : 'success';
  statusTimer = setTimeout(() => {
    statusElement.textContent = '';
    statusElement.className = '';
  }, 3000);
}

// ---- Storage ---------------------------------------------------------------

// All writes go through background.js
async function send(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response || !response.ok) {
    throw new Error(response ? response.error : 'No response from background');
  }
  return response;
}

async function loadReplays() {
  const data = await chrome.storage.local.get('replays');
  setReplays(data.replays || []);
}

// Takes the list as read from storage, which may not have the latest deletes yet
function setReplays(stored) {
  const byUrl = new Map(stored.map((replay) => [replay.url, replay]));
  for (const url of pendingDeletes) {
    if (!byUrl.delete(url)) pendingDeletes.delete(url);
  }
  replays = [...byUrl.values()];
  render();
}

// ---- Rendering -------------------------------------------------------------

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

// Showdown treats names as equal if their letters and digits match
function toID(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function renderPlayers(replay) {
  const container = el('div', 'replay-players');
  const players = replay.players || [];
  if (players.length === 0) {
    container.textContent = 'Unknown Players';
    return container;
  }

  const isWinner = (player) =>
    player === replay.winner || (toID(player) !== '' && toID(player) === toID(replay.winner));
  const hasResult = Boolean(replay.winner) && players.some(isWinner);

  players.forEach((player, i) => {
    if (i > 0) container.append(' vs ');
    if (!hasResult) {
      container.append(player);
      return;
    }
    const won = isWinner(player);
    const name = el('span', won ? 'winner' : 'loser', player + ' ');
    name.append(el('small', 'result-indicator', won ? 'W' : 'L'));
    container.append(name);
  });
  container.title = players.join(' vs ');
  return container;
}

function renderMeta(meta, replay) {
  const date = new Date(replay.timestamp);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  meta.replaceChildren(
    el('div', 'replay-format', replay.format || 'Pokemon Showdown Battle'),
    renderPlayers(replay),
    el('div', 'replay-time', `${date.toLocaleDateString()} ${time}`)
  );
}

function createRow(replay) {
  const element = el('div', 'replay-item');
  element.dataset.url = replay.url;
  const meta = el('div', 'replay-meta');
  const actions = el('div', 'replay-actions');
  actions.append(
    el('button', 'open-replay', 'Open'),
    el('button', 'copy-replay', 'Copy Link'),
    el('button', 'delete-replay', 'Delete')
  );
  element.append(meta, actions);
  return { element, meta, signature: null };
}

// Bring the list in line with `replays`, touching only the rows that changed, so
// buttons are never replaced under the cursor.
function render() {
  const urls = new Set(replays.map((replay) => replay.url));
  for (const [url, row] of rows) {
    if (!urls.has(url)) {
      row.element.remove();
      rows.delete(url);
    }
  }

  const newestFirst = [...replays].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  let next = replayList.firstChild;
  for (const replay of newestFirst) {
    let row = rows.get(replay.url);
    if (!row) {
      row = createRow(replay);
      rows.set(replay.url, row);
    }

    const signature = JSON.stringify([
      replay.format, replay.players, replay.winner, replay.timestamp
    ]);
    if (row.signature !== signature) {
      renderMeta(row.meta, replay);
      row.signature = signature;
    }

    if (row.element === next) {
      next = next.nextSibling;
    } else {
      replayList.insertBefore(row.element, next);
    }
  }

  emptyState.hidden = replays.length > 0;
}

// ---- Winner lookup ---------------------------------------------------------

// Fill in missing results a few at a time, once per popup. Rows update through
// the storage listener below.
function lookUpMissingWinners() {
  const missing = replays
    .filter((r) => !r.winner && !r.noWinner && r.players && r.players.length > 0)
    .reverse(); // newest first

  const worker = async () => {
    while (missing.length > 0) {
      const { url, timestamp } = missing.shift();
      if (!rows.has(url)) continue; // deleted in the meantime
      try {
        await send({ type: 'fetchWinner', url, timestamp });
      } catch (error) {
        console.warn(`Could not look up the winner of ${url}:`, error.message);
      }
    }
  };
  for (let i = 0; i < MAX_WINNER_LOOKUPS; i++) worker();
}

// ---- Actions ---------------------------------------------------------------

const copyTimers = new WeakMap();

async function copyReplay(url, button) {
  try {
    await navigator.clipboard.writeText(url);
  } catch (error) {
    showStatus('Failed to copy link', true);
    return;
  }
  clearTimeout(copyTimers.get(button));
  button.textContent = 'Copied!';
  copyTimers.set(button, setTimeout(() => { button.textContent = 'Copy Link'; }, 1500));
  showStatus('Link copied!');
}

async function deleteReplay(url) {
  // Take the row out right away; storage catches up in the background
  pendingDeletes.add(url);
  replays = replays.filter((replay) => replay.url !== url);
  render();
  showStatus('Replay deleted');
  try {
    await send({ type: 'delete', url });
  } catch (error) {
    pendingDeletes.delete(url);
    await loadReplays();
    showStatus('Failed to delete replay', true);
  }
}

replayList.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const { url } = button.closest('.replay-item').dataset;

  if (button.classList.contains('open-replay')) chrome.tabs.create({ url });
  else if (button.classList.contains('copy-replay')) copyReplay(url, button);
  else if (button.classList.contains('delete-replay')) deleteReplay(url);
});

document.getElementById('refresh').addEventListener('click', async () => {
  await loadReplays();
  showStatus('List refreshed!');
});

document.getElementById('copyAll').addEventListener('click', async () => {
  if (replays.length === 0) {
    showStatus('No replays to copy!', true);
    return;
  }
  const { length } = replays;
  try {
    await navigator.clipboard.writeText(replays.map((replay) => replay.url).join('\n'));
    showStatus(`Copied ${length} links!`);
  } catch (error) {
    showStatus('Failed to copy links', true);
  }
});

document.getElementById('export').addEventListener('click', () => {
  if (replays.length === 0) {
    showStatus('No replays to export!', true);
    return;
  }
  const exportDate = new Date().toISOString();
  const json = JSON.stringify({ exportDate, replayCount: replays.length, replays }, null, 2);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `pokemon-showdown-replays-${exportDate.split('T')[0]}.json`;
  link.click();
  URL.revokeObjectURL(url);
  showStatus(`Exported ${replays.length} replays!`);
});

document.getElementById('clearAll').addEventListener('click', async () => {
  if (!confirm('Are you sure you want to delete all saved replays?')) return;
  try {
    await send({ type: 'clear' });
    await loadReplays();
    showStatus('All replays cleared!');
  } catch (error) {
    showStatus('Failed to clear replays', true);
  }
});

// ---- Start -----------------------------------------------------------------

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.replays) setReplays(changes.replays.newValue || []);
});

loadReplays().then(lookUpMissingWinners);
