// Runs in the page context. Reports battle starts and ends to content.js, and
// sends /savereplay when content.js asks for it.
(function() {
  function report(type, battleId, details) {
    window.postMessage({ type, battleId, ...details }, window.location.origin);
  }

  // Showdown logs every server message as "<< >ROOMID\n|...", so battle events
  // can be read from there, along with the battle they belong to.
  function checkMessage(message) {
    const room = message.match(/^(?:<< )?>(battle-[a-z0-9-]+)\n/);
    if (!room) return;
    const battleId = room[1];

    if (message.includes('\n|init|battle')) {
      report('BATTLE_STARTED', battleId);
    }
    const win = message.match(/^\|win\|(.*)$/m);
    if (win) {
      report('BATTLE_ENDED', battleId, { winner: win[1].trim() });
    } else if (/^\|tie(\||$)/m.test(message)) {
      report('BATTLE_ENDED', battleId, { winner: null });
    }
    if (/^\|raw\|.*'s rating: .*&rarr;/m.test(message)) {
      report('RATINGS_UPDATED', battleId);
    }
  }

  const originalLog = console.log;
  console.log = function(...args) {
    originalLog.apply(console, args);
    if (typeof args[0] === 'string') checkMessage(args[0]);
  };

  // Also watch for battle rooms directly, in case the init message was missed
  function checkRoom(element) {
    if (element.id && element.id.startsWith('room-battle-')) {
      report('BATTLE_STARTED', element.id.slice('room-'.length));
    }
  }

  document.querySelectorAll('[id^="room-battle-"]').forEach(checkRoom);
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach(checkRoom);
    }
  }).observe(document.body, { childList: true, subtree: true });

  function sendCommand(battleId, command) {
    const room = window.app && window.app.rooms && window.app.rooms[battleId];
    if (room && typeof room.send === 'function') {
      room.send(command);
      return;
    }

    // Fall back to the chat box, then restore what the user was typing
    const form = document.querySelector(`#room-${CSS.escape(battleId)} .battle-log-add form.chatbox`);
    const input = form && form.querySelector('textarea.textbox:not([aria-hidden="true"])');
    if (!input) return;
    const draft = input.value;
    input.value = command;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    if (input.value === command) {
      input.dispatchEvent(new KeyboardEvent('keydown', {
        bubbles: true, key: 'Enter', keyCode: 13, which: 13
      }));
    }
    input.value = draft;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === 'SAVE_REPLAY') {
      sendCommand(event.data.battleId, '/savereplay silent');
    }
  });
})();
