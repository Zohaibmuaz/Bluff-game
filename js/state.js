/* ============================================================
   SHARED CONSTANTS, STATE & SESSION HELPERS
============================================================ */
export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

export const RANK_NAMES = {
  A: 'Ace', 2: '2s', 3: '3s', 4: '4s', 5: '5s', 6: '6s',
  7: '7s', 8: '8s', 9: '9s', 10: '10s', J: 'Jack', Q: 'Queen', K: 'King'
};

export const SUITS = [
  { sym: '♠', color: 'black', order: 0 },
  { sym: '♥', color: 'red', order: 1 },
  { sym: '♣', color: 'black', order: 2 },
  { sym: '♦', color: 'red', order: 3 }
];

export const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt'
];

export const TOPIC_PREFIX = 'bluff-royal-v7';
export const SESSION_KEY = 'bluff_royal_session_v2';
export const HOST_BACKUP_KEY = 'bluff_royal_host_v2';

export function uid(len = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

export const state = {
  myId: 'P_' + uid(6),
  myName: '',
  isHost: false,
  currentRoom: '',
  hostState: null,
  currentPublicState: null,
  myHand: [],
  selectedCardIds: [],
  sortMode: 'rank',
  pendingDeclaredRank: 'A',
  selectedTheme: 'emerald',
  lastRevealTimestamp: 0,
  lastPickupTimestamp: 0,
  lastPileCountRendered: 0,
  mqttClient: null,
  brokerIndex: 0,
  connectWatchdog: null,
  hostTurnInterval: null,
  clientTimerInterval: null,
  clientTurnEndsAt: 0,
  clientTurnDurationMs: 60000,
  lastBeepSecond: -1,
  botTimer: null,
  revealTimer: null
};

export function saveSession() {
  try {
    if (!state.currentRoom || !state.myName) return;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      roomCode: state.currentRoom,
      playerName: state.myName,
      playerId: state.myId,
      isHost: state.isHost,
      updatedAt: Date.now()
    }));
  } catch (e) {}
}

export function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(HOST_BACKUP_KEY);
  } catch (e) {}
}

export function loadSavedSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed.roomCode || !parsed.playerName || (Date.now() - parsed.updatedAt > 6 * 3600 * 1000)) {
      clearSession();
      return null;
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

export function saveHostState() {
  if (!state.isHost || !state.hostState) return;
  try {
    localStorage.setItem(HOST_BACKUP_KEY, JSON.stringify({
      hostState: state.hostState,
      savedAt: Date.now()
    }));
  } catch (e) {}
}

export function loadSavedHostState() {
  try {
    const raw = localStorage.getItem(HOST_BACKUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed.hostState || (Date.now() - parsed.savedAt > 6 * 3600 * 1000)) return null;
    return parsed.hostState;
  } catch (e) {
    return null;
  }
}

export function formatClock(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatTimerLabel(sec) {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  return `${m} Min`;
}

export function showToast(msg, type = 'info') {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  const colors = {
    info: 'bg-slate-900/95 border-amber-400/45 text-amber-100',
    error: 'bg-red-950/95 border-red-400/60 text-red-100',
    success: 'bg-emerald-950/95 border-emerald-400/60 text-emerald-100'
  };
  el.className = `px-3.5 py-2 rounded-full border shadow-xl text-xs font-bold tracking-wide text-center transition-all duration-300 ${colors[type] || colors.info}`;
  el.textContent = msg;
  stack.appendChild(el);
  while (stack.children.length > 3) stack.removeChild(stack.firstChild);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-6px)';
    setTimeout(() => el.remove(), 250);
  }, 2400);
}

export function copyTextToClipboard(text) {
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text)
      .then(() => showToast(`Copied: ${text}`, 'success'))
      .catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast(`Copied: ${text}`, 'success');
  } catch (e) {
    showToast(`Code: ${text}`, 'info');
  }
  document.body.removeChild(ta);
}
