/* ============================================================
   APP ENTRYPOINT & EVENT BINDINGS
============================================================ */
import {
  state, uid, saveSession, clearSession, loadSavedSession,
  loadSavedHostState, showToast, copyTextToClipboard
} from './state.js';
import { playSound, toggleSfxMute } from './sound.js';
import {
  registerNetworkHandlers, connectMQTT, sendToHost,
  publishReaction, broadcastFromHost, setConnStatus
} from './network.js';
import { initHostRoom, handleHostIncoming, stopHostTurnTimer } from './engine.js';
import {
  renderHand, closeDeclareSheet, confirmDeclarePlay
} from './ui-hand.js';
import {
  showView, applyClientState, stopClientTimerLoop, renderActionBar,
  initPlayerAudioPopoverHandlers, showFloatingReaction, applyTableTheme,
  shareMatchSummary
} from './ui-table.js';
import {
  joinVoiceRoom, leaveVoiceRoom, toggleMic, handleVoiceSignal
} from './voice.js';

let joinRetryTimer = null;

function stopJoinRetry() {
  if (joinRetryTimer) {
    clearInterval(joinRetryTimer);
    joinRetryTimer = null;
  }
}

function startGuestJoinFlow(roomCode) {
  stopJoinRetry();
  state.currentPublicState = null;
  document.getElementById('lobby-room-code').textContent = roomCode;
  document.getElementById('lobby-player-count').textContent = '...';
  document.getElementById('lobby-players-list').innerHTML =
    '<div class="text-xs text-amber-300/90 font-semibold text-center py-6 animate-pulse">Connecting to Host...</div>';
  showView('view-lobby');

  let attempts = 0;
  connectMQTT(roomCode, () => {
    joinVoiceRoom();
    sendToHost({ type: 'JOIN', playerId: state.myId, name: state.myName });

    stopJoinRetry();
    joinRetryTimer = setInterval(() => {
      if (state.currentPublicState || !state.currentRoom || state.isHost) {
        stopJoinRetry();
        return;
      }
      attempts++;
      if (attempts === 4) {
        // Fallback to alternate broker if host ended up on the other broker
        state.brokerIndex++;
        connectMQTT(roomCode, () => {
          joinVoiceRoom();
          sendToHost({ type: 'JOIN', playerId: state.myId, name: state.myName });
        }, 1);
      } else if (attempts <= 10) {
        sendToHost({ type: 'JOIN', playerId: state.myId, name: state.myName });
      } else {
        stopJoinRetry();
        showToast('Host not responding. Check Room Code or ask Host to refresh.', 'error');
      }
    }, 1500);
  });
}

function leaveRoomToHome(wipeSession = true) {
  stopJoinRetry();
  leaveVoiceRoom(true);
  stopHostTurnTimer();
  stopClientTimerLoop();
  clearTimeout(state.botTimer);
  clearTimeout(state.revealTimer);
  clearTimeout(state.connectWatchdog);
  if (state.mqttClient) {
    try { state.mqttClient.end(true); } catch (e) {}
    state.mqttClient = null;
  }
  if (wipeSession) clearSession();
  state.isHost = false;
  state.hostState = null;
  state.currentRoom = '';
  state.selectedCardIds = [];
  closeDeclareSheet();
  document.getElementById('modal-menu').classList.add('hidden');
  document.getElementById('modal-gameover').classList.add('hidden');
  document.getElementById('modal-player-audio').classList.add('hidden');
  document.getElementById('modal-history').classList.add('hidden');
  showView('view-home');
  refreshRejoinBanner();
}

function refreshRejoinBanner() {
  const saved = loadSavedSession();
  const banner = document.getElementById('rejoin-banner');
  if (saved && saved.roomCode && saved.playerName) {
    document.getElementById('rejoin-banner-info').textContent =
      `Room ${saved.roomCode} · ${saved.playerName} (${saved.isHost ? 'Host' : 'Player'})`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

function attemptRejoin(saved) {
  if (!saved) return;
  state.myName = saved.playerName;
  state.myId = saved.playerId || ('P_' + uid(6));
  state.currentRoom = saved.roomCode;
  state.isHost = !!saved.isHost;
  document.getElementById('input-name').value = state.myName;

  if (state.isHost) {
    const savedHost = loadSavedHostState();
    if (savedHost && savedHost.roomCode === state.currentRoom) {
      state.hostState = savedHost;
      const hostP = state.hostState.players.find(p => p.isHost);
      if (hostP) hostP.id = state.myId;
      broadcastFromHost();
      connectMQTT(state.currentRoom, () => {
        joinVoiceRoom();
        broadcastFromHost();
      });
      showToast('Restored your Host room!', 'success');
      return;
    }
    showToast('Host state expired. Please create a new room.', 'error');
    clearSession();
    refreshRejoinBanner();
    return;
  }

  startGuestJoinFlow(state.currentRoom);
}

document.addEventListener('DOMContentLoaded', () => {
  registerNetworkHandlers({
    onHostIncoming: handleHostIncoming,
    onClientState: applyClientState,
    onLeaveRoom: leaveRoomToHome,
    onVoiceSignal: handleVoiceSignal,
    onVoiceReconnect: () => joinVoiceRoom(),
    onReaction: showFloatingReaction
  });

  initPlayerAudioPopoverHandlers();

  const tabCreate = document.getElementById('tab-create');
  const tabJoin = document.getElementById('tab-join');
  const panelCreate = document.getElementById('panel-create');
  const panelJoin = document.getElementById('panel-join');

  tabCreate.addEventListener('click', () => {
    playSound('tap');
    tabCreate.className = 'py-2 rounded-lg text-xs font-extrabold bg-amber-400 text-slate-950 transition';
    tabJoin.className = 'py-2 rounded-lg text-xs font-extrabold text-slate-300 transition';
    panelCreate.classList.remove('hidden');
    panelJoin.classList.add('hidden');
  });

  tabJoin.addEventListener('click', () => {
    playSound('tap');
    tabJoin.className = 'py-2 rounded-lg text-xs font-extrabold bg-amber-400 text-slate-950 transition';
    tabCreate.className = 'py-2 rounded-lg text-xs font-extrabold text-slate-300 transition';
    panelJoin.classList.remove('hidden');
    panelCreate.classList.add('hidden');
  });

  document.getElementById('btn-rejoin-last').addEventListener('click', () => {
    playSound('tap');
    attemptRejoin(loadSavedSession());
  });
  document.getElementById('btn-clear-rejoin').addEventListener('click', () => {
    clearSession();
    refreshRejoinBanner();
  });

  document.querySelectorAll('.theme-pick-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      playSound('tap');
      state.selectedTheme = btn.dataset.theme;
      applyTableTheme(state.selectedTheme);
      document.querySelectorAll('.theme-pick-btn').forEach(b => {
        const active = b.dataset.theme === state.selectedTheme;
        b.className = active
          ? 'theme-pick-btn py-1.5 rounded-xl text-[10px] font-bold border bg-emerald-500/25 border-emerald-400 text-emerald-200 transition'
          : 'theme-pick-btn py-1.5 rounded-xl text-[10px] font-bold border bg-slate-900/80 border-white/10 text-slate-300 transition';
      });
    });
  });

  document.getElementById('btn-create-room').addEventListener('click', () => {
    const nameVal = document.getElementById('input-name').value.trim();
    if (!nameVal) {
      playSound('error');
      showToast('Enter your name first!', 'error');
      return;
    }
    playSound('tap');
    state.myName = nameVal.slice(0, 16);
    state.isHost = true;
    state.currentRoom = uid(5);
    saveSession();

    initHostRoom(state.currentRoom, state.myName, 1, 60, state.selectedTheme);
    showView('view-lobby');
    setConnStatus('connecting');
    connectMQTT(state.currentRoom, () => {
      joinVoiceRoom();
      broadcastFromHost();
    });
  });

  document.getElementById('btn-join-room').addEventListener('click', () => {
    const nameVal = document.getElementById('input-name').value.trim();
    const codeVal = document.getElementById('input-room-code').value.trim().toUpperCase();
    if (!nameVal) {
      playSound('error');
      showToast('Enter your name first!', 'error');
      return;
    }
    if (codeVal.length < 4) {
      playSound('error');
      showToast('Enter valid 5-letter Room Code!', 'error');
      return;
    }
    playSound('tap');
    state.myName = nameVal.slice(0, 16);
    state.isHost = false;
    state.currentRoom = codeVal;
    saveSession();

    startGuestJoinFlow(state.currentRoom);
  });

  document.getElementById('btn-leave-lobby').addEventListener('click', () => leaveRoomToHome(true));
  document.getElementById('lobby-room-code').addEventListener('click', () => copyTextToClipboard(state.currentRoom));
  document.getElementById('btn-copy-code').addEventListener('click', () => copyTextToClipboard(state.currentRoom));
  document.getElementById('game-room-badge').addEventListener('click', () => copyTextToClipboard(state.currentRoom));

  document.getElementById('btn-whatsapp-share').addEventListener('click', () => {
    const link = `${window.location.origin}${window.location.pathname}?room=${state.currentRoom}`;
    const text = encodeURIComponent(`Join my Bluff Royal table! Room Code: *${state.currentRoom}*\n${link}`);
    window.open(`https://wa.me/?text=${text}`, '_blank');
  });

  document.querySelectorAll('.deck-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      playSound('tap');
      sendToHost({ type: 'SET_DECKS', playerId: state.myId, deckCount: Number(btn.dataset.decks) });
    });
  });

  document.querySelectorAll('.timer-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      playSound('tap');
      sendToHost({ type: 'SET_TIMER', playerId: state.myId, turnDurationSec: Number(btn.dataset.timer) });
    });
  });

  document.getElementById('btn-add-bot').addEventListener('click', () => {
    playSound('tap');
    sendToHost({ type: 'ADD_BOT', playerId: state.myId });
  });

  document.getElementById('btn-start-game').addEventListener('click', () => {
    playSound('tap');
    sendToHost({ type: 'START_GAME', playerId: state.myId });
  });

  document.getElementById('btn-sort-toggle').addEventListener('click', () => {
    playSound('tap');
    state.sortMode = state.sortMode === 'rank' ? 'suit' : 'rank';
    renderHand(() => renderActionBar(state.currentPublicState));
  });

  document.getElementById('btn-clear-sel').addEventListener('click', () => {
    playSound('tap');
    state.selectedCardIds = [];
    renderHand(() => renderActionBar(state.currentPublicState));
    renderActionBar(state.currentPublicState);
  });

  document.getElementById('btn-sound-toggle').addEventListener('click', () => {
    const muted = toggleSfxMute();
    document.getElementById('btn-sound-toggle').textContent = muted ? '🔇' : '🔊';
  });

  document.getElementById('btn-lobby-voice').addEventListener('click', () => {
    playSound('tap');
    toggleMic();
  });
  document.getElementById('btn-game-voice').addEventListener('click', () => {
    playSound('tap');
    toggleMic();
  });

  // Quick Reactions & Funny Taunts
  document.querySelectorAll('.reaction-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      playSound('tap');
      publishReaction(btn.dataset.emoji);
    });
  });

  const tauntMenu = document.getElementById('taunt-menu');
  document.getElementById('btn-taunt-toggle').addEventListener('click', (e) => {
    e.stopPropagation();
    playSound('tap');
    tauntMenu.classList.toggle('hidden');
  });
  document.querySelectorAll('.taunt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      playSound('tap');
      publishReaction(null, btn.dataset.taunt);
      tauntMenu.classList.add('hidden');
    });
  });
  document.addEventListener('click', (e) => {
    if (!tauntMenu.classList.contains('hidden') && !e.target.closest('#taunt-menu') && e.target.id !== 'btn-taunt-toggle') {
      tauntMenu.classList.add('hidden');
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Declare Sheet
  document.getElementById('btn-close-declare').addEventListener('click', closeDeclareSheet);
  document.getElementById('sheet-declare-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'sheet-declare-backdrop') closeDeclareSheet();
  });
  document.getElementById('btn-confirm-declare').addEventListener('click', confirmDeclarePlay);

  // History Modal
  document.getElementById('btn-game-history').addEventListener('click', () => {
    playSound('tap');
    document.getElementById('modal-history').classList.remove('hidden');
  });
  document.getElementById('btn-close-history').addEventListener('click', () => {
    document.getElementById('modal-history').classList.add('hidden');
  });

  // Menu, Rules & Game Over Modals
  document.getElementById('btn-game-menu').addEventListener('click', () => {
    playSound('tap');
    document.getElementById('modal-menu').classList.remove('hidden');
  });
  document.getElementById('btn-close-menu').addEventListener('click', () => document.getElementById('modal-menu').classList.add('hidden'));
  document.getElementById('btn-menu-rules').addEventListener('click', () => {
    document.getElementById('modal-menu').classList.add('hidden');
    document.getElementById('modal-rules').classList.remove('hidden');
  });
  document.getElementById('btn-menu-copy').addEventListener('click', () => {
    copyTextToClipboard(state.currentRoom);
    document.getElementById('modal-menu').classList.add('hidden');
  });
  document.getElementById('btn-menu-leave').addEventListener('click', () => leaveRoomToHome(true));

  document.getElementById('btn-home-rules').addEventListener('click', () => document.getElementById('modal-rules').classList.remove('hidden'));
  document.getElementById('btn-close-rules-x').addEventListener('click', () => document.getElementById('modal-rules').classList.add('hidden'));
  document.getElementById('btn-close-rules-ok').addEventListener('click', () => document.getElementById('modal-rules').classList.add('hidden'));

  document.getElementById('btn-share-summary').addEventListener('click', () => {
    playSound('tap');
    shareMatchSummary();
  });
  document.getElementById('btn-play-again').addEventListener('click', () => {
    playSound('tap');
    sendToHost({ type: 'RETURN_LOBBY', playerId: state.myId });
  });
  document.getElementById('btn-back-home').addEventListener('click', () => leaveRoomToHome(true));

  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');
  if (urlRoom) {
    document.getElementById('input-room-code').value = urlRoom.toUpperCase().slice(0, 5);
    tabJoin.click();
  } else {
    const saved = loadSavedSession();
    if (saved && saved.isHost && loadSavedHostState()) {
      attemptRejoin(saved);
    } else {
      refreshRejoinBanner();
    }
  }
});
