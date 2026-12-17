// Inject the script that runs in the page context
const script = document.createElement('script');
script.src = chrome.runtime.getURL('inject-script.js');
script.onload = () => script.remove();
(document.head || document.documentElement).appendChild(script);

// Battles being tracked: battleId -> { requested, saved, ended, winner, replay }
const battles = new Map();

// Listen for messages from the injected script
window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data) return;
  const { type, battleId, winner } = event.data;
  if (type === 'BATTLE_STARTED') onBattleStart(battleId);
  else if (type === 'BATTLE_ENDED') onBattleEnd(battleId, winner);
  else if (type === 'RATINGS_UPDATED') onRatingsUpdated(battleId);
});

function onBattleStart(battleId) {
  if (battles.has(battleId)) return;
  battles.set(battleId, { requested: false, saved: false, ended: false, winner: null });
  // Give the battle UI time to load
  setTimeout(() => requestReplay(battleId), 2000);
}

function onBattleEnd(battleId, winner) {
  onBattleStart(battleId); // in case the start was missed
  const battle = battles.get(battleId);
  if (battle.ended) return;
  battle.ended = true;
  battle.winner = winner;
  // If the replay isn't saved yet, saveReplay will pick up the result
  if (battle.saved) saveResult(battleId);
}

// Showdown uploads the replay again by itself when the battle ends, but just before
// it posts the Elo changes. Upload once more so the replay includes them.
function onRatingsUpdated(battleId) {
  const battle = battles.get(battleId);
  if (!battle || !battle.requested) return; // the first upload will include them
  uploadReplay(battleId);
}

// Same command as the "Upload and share replay" button, without the popup
function uploadReplay(battleId) {
  window.postMessage({ type: 'SAVE_REPLAY', battleId }, window.location.origin);
}

// Upload the replay once at the start, so it exists even if the user leaves early
function requestReplay(battleId) {
  const room = document.getElementById('room-' + battleId);
  if (!room) {
    battles.delete(battleId); // the user left the battle
    return;
  }
  if (!room.querySelector('.battle-log-add form.chatbox')) {
    setTimeout(() => requestReplay(battleId), 1000); // chat isn't ready yet
    return;
  }
  battles.get(battleId).requested = true;
  uploadReplay(battleId);
  setTimeout(() => saveReplay(battleId), 1000);
}

async function saveReplay(battleId) {
  const battle = battles.get(battleId);
  const replayId = battleId.replace('battle-', '');
  const replay = {
    url: 'https://replay.pokemonshowdown.com/' + replayId,
    id: replayId,
    timestamp: new Date().toISOString(),
    format: getFormat(battleId),
    players: getPlayers(battleId),
    isEarlySave: true
  };

  const response = await send({ type: 'save', replay });
  if (!response) return;
  battle.saved = true;
  battle.replay = replay;
  if (battle.ended) saveResult(battleId);
  else if (response.changed) showNotification('Replay URL generated!', replay, true);
}

async function saveResult(battleId) {
  const { winner, replay } = battles.get(battleId);
  setTimeout(() => battles.delete(battleId), 60000); // ratings may still be coming

  const patch = { isEarlySave: false, endTimestamp: new Date().toISOString() };
  if (winner) patch.winner = winner;
  else patch.noWinner = true;

  const response = await send({ type: 'patch', url: replay.url, patch });
  if (response && response.changed) showNotification('Battle completed!', replay, false);
}

// Storage is only written by background.js
async function send(message) {
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (response && response.ok) return response;
    console.warn('[Replay Saver] Could not save:', response && response.error);
  } catch (error) {
    // e.g. the extension was updated while this tab was open
    console.warn('[Replay Saver] Could not save:', error.message);
  }
  return null;
}

function getFormat(battleId) {
  const match = battleId.match(/^battle-([^-]+)-/);
  return match ? match[1].charAt(0).toUpperCase() + match[1].slice(1) : 'Unknown Format';
}

function getPlayers(battleId) {
  const room = document.getElementById('room-' + battleId);
  if (!room) return [];

  const left = room.querySelector('.battle .leftbar .trainer');
  const right = room.querySelector('.battle .rightbar .trainer');
  if (left && right) return [left.textContent.trim(), right.textContent.trim()];

  const log = room.querySelector('.battle-log');
  const match = log && log.textContent.match(/(\w+) vs\. (\w+)/);
  return match ? [match[1], match[2]] : [];
}

function showNotification(title, { url, format, players }, isEarlySave) {
  const notification = document.createElement('div');
  Object.assign(notification.style, {
    position: 'fixed',
    bottom: '20px',
    right: '20px',
    backgroundColor: isEarlySave ? 'rgba(0, 128, 0, 0.9)' : 'rgba(0, 0, 0, 0.9)',
    color: 'white',
    padding: '12px 16px',
    borderRadius: '8px',
    zIndex: '10000',
    fontFamily: 'inherit',
    fontSize: '14px',
    maxWidth: '300px',
    transition: 'opacity 0.5s'
  });
  notification.append(title);

  for (const line of [format !== 'Unknown Format' && format, players.join(' vs ')]) {
    if (!line) continue;
    const small = document.createElement('small');
    small.style.opacity = '0.8';
    small.textContent = line;
    notification.append(document.createElement('br'), small);
  }

  const copyButton = document.createElement('button');
  copyButton.textContent = 'Copy Link';
  Object.assign(copyButton.style, {
    marginTop: '8px',
    padding: '4px 8px',
    cursor: 'pointer',
    backgroundColor: isEarlySave ? '#006400' : '#444',
    border: 'none',
    color: 'white',
    borderRadius: '4px',
    fontSize: '12px'
  });
  copyButton.addEventListener('click', () => {
    navigator.clipboard.writeText(url).then(() => {
      copyButton.textContent = 'Copied!';
      setTimeout(() => { copyButton.textContent = 'Copy Link'; }, 1500);
    });
  });
  notification.append(document.createElement('br'), copyButton);

  document.body.appendChild(notification);
  setTimeout(() => {
    notification.style.opacity = '0';
    setTimeout(() => notification.remove(), 500);
  }, 4000);
}
