/* ============================================================
   MQTT MULTIPLAYER & SIGNALING NETWORK
============================================================ */
import { BROKERS, TOPIC_PREFIX, state, saveHostState, showToast } from './state.js';
import { playSound } from './sound.js';

let handlers = {
  onHostIncoming: () => {},
  onClientState: () => {},
  onLeaveRoom: () => {},
  onVoiceSignal: () => {},
  onVoiceReconnect: () => {},
  onReaction: () => {}
};

export function registerNetworkHandlers(h) {
  handlers = { ...handlers, ...h };
}

export function setConnStatus(status) {
  document.querySelectorAll('.conn-dot').forEach(dot => {
    dot.className = 'conn-dot w-2 h-2 rounded-full ' + (
      status === 'connected' ? 'bg-emerald-400' :
      status === 'offline' ? 'bg-amber-400' :
      'bg-amber-400 animate-pulse'
    );
  });
  document.querySelectorAll('.conn-text').forEach(t => {
    t.textContent =
      status === 'connected' ? 'Online' :
      status === 'offline' ? 'Solo / Local' :
      status === 'reconnecting' ? 'Reconnecting' : 'Connecting';
  });
}

export function connectMQTT(roomCode, onReady, retryCount = 0) {
  clearTimeout(state.connectWatchdog);
  if (typeof window.mqtt === 'undefined') {
    setConnStatus('offline');
    if (retryCount < 6) {
      state.connectWatchdog = setTimeout(() => connectMQTT(roomCode, onReady, retryCount + 1), 1200);
    }
    return;
  }

  if (state.mqttClient) {
    try { state.mqttClient.end(true); } catch (e) {}
  }
  setConnStatus('connecting');
  const url = BROKERS[state.brokerIndex % BROKERS.length];

  try {
    state.mqttClient = window.mqtt.connect(url, {
      clientId: `bluff_${state.myId}_${Math.floor(Math.random() * 99999)}`,
      clean: true,
      connectTimeout: 6000,
      reconnectPeriod: 3000
    });
  } catch (err) {
    setConnStatus('offline');
    return;
  }

  let connectedOnce = false;
  state.connectWatchdog = setTimeout(() => {
    if (!connectedOnce) {
      state.brokerIndex++;
      if (retryCount < 3) connectMQTT(roomCode, onReady, retryCount + 1);
      else setConnStatus('offline');
    }
  }, 6500);

  state.mqttClient.on('connect', () => {
    clearTimeout(state.connectWatchdog);
    setConnStatus('connected');
    if (state.isHost) {
      state.mqttClient.subscribe(`${TOPIC_PREFIX}/${roomCode}/to-host`);
    } else {
      state.mqttClient.subscribe(`${TOPIC_PREFIX}/${roomCode}/state/${state.myId}`);
      state.mqttClient.subscribe(`${TOPIC_PREFIX}/${roomCode}/events`);
    }
    state.mqttClient.subscribe(`${TOPIC_PREFIX}/${roomCode}/voice`);
    state.mqttClient.subscribe(`${TOPIC_PREFIX}/${roomCode}/reactions`);

    if (!connectedOnce) {
      connectedOnce = true;
      if (onReady) onReady();
    } else if (state.isHost) {
      broadcastFromHost();
    } else {
      sendToHost({ type: 'JOIN', playerId: state.myId, name: state.myName });
    }
    handlers.onVoiceReconnect();
  });

  state.mqttClient.on('reconnect', () => setConnStatus('reconnecting'));
  state.mqttClient.on('offline', () => setConnStatus('reconnecting'));

  state.mqttClient.on('message', (topic, message) => {
    try {
      const data = JSON.parse(message.toString());
      if (topic.endsWith('/voice')) {
        handlers.onVoiceSignal(data);
        return;
      }
      if (topic.endsWith('/reactions')) {
        handlers.onReaction(data);
        return;
      }
      if (state.isHost && topic.endsWith('/to-host')) {
        handlers.onHostIncoming(data);
      } else if (!state.isHost && topic.includes(`/state/${state.myId}`)) {
        if (data.error) {
          playSound('error');
          showToast(data.error, 'error');
          if (data.rejectJoin) handlers.onLeaveRoom(false);
          return;
        }
        handlers.onClientState(data);
      } else if (!state.isHost && topic.endsWith('/events')) {
        if (data.kickedId === state.myId) {
          showToast('Removed from room by Host.', 'error');
          handlers.onLeaveRoom(true);
        } else if (data.toast && (!data.targetId || data.targetId === state.myId)) {
          showToast(data.toast, data.level || 'info');
        }
      }
    } catch (err) {}
  });
}

export function sendToHost(payload) {
  if (state.isHost) {
    handlers.onHostIncoming(payload);
  } else if (state.mqttClient && state.mqttClient.connected) {
    state.mqttClient.publish(`${TOPIC_PREFIX}/${state.currentRoom}/to-host`, JSON.stringify(payload));
  } else {
    showToast('Reconnecting to table...', 'error');
  }
}

export function publishReaction(emoji) {
  const payload = { playerId: state.myId, name: state.myName, emoji, ts: Date.now() };
  handlers.onReaction(payload);
  if (state.mqttClient && state.mqttClient.connected && state.currentRoom) {
    state.mqttClient.publish(`${TOPIC_PREFIX}/${state.currentRoom}/reactions`, JSON.stringify(payload));
  }
}

export function broadcastFromHost() {
  if (!state.isHost || !state.hostState) return;
  saveHostState();

  const publicPlayers = state.hostState.players.map(p => ({
    id: p.id,
    name: p.name,
    isHost: p.isHost,
    isBot: p.isBot,
    cardCount: p.hand.length,
    finishedRank: p.finishedRank,
    speech: p.speech
  }));

  const remainingMs = state.hostState.phase === 'PLAYING' && state.hostState.turnEndsAt > 0
    ? Math.max(0, state.hostState.turnEndsAt - Date.now())
    : 0;

  const basePublic = {
    phase: state.hostState.phase,
    roomCode: state.hostState.roomCode,
    deckCount: state.hostState.deckCount,
    turnDurationSec: state.hostState.turnDurationSec,
    turnRemainingMs: remainingMs,
    players: publicPlayers,
    activeTurnIndex: state.hostState.activeTurnIndex,
    pileCount: state.hostState.pile.length,
    discardedCount: state.hostState.discardedCount,
    declaredRank: state.hostState.declaredRank,
    lastPlay: state.hostState.lastPlay ? {
      playerId: state.hostState.lastPlay.playerId,
      playerName: state.hostState.lastPlay.playerName,
      count: state.hostState.lastPlay.count,
      declaredRank: state.hostState.lastPlay.declaredRank
    } : null,
    revealData: state.hostState.revealData,
    finishOrder: state.hostState.finishOrder,
    loser: state.hostState.loser,
    gameOverReason: state.hostState.gameOverReason,
    ticker: state.hostState.ticker,
    history: state.hostState.history || []
  };

  state.hostState.players.forEach(p => {
    if (p.isBot) return;
    const packet = { ...basePublic, myHand: p.hand };
    if (p.id === state.myId) {
      handlers.onClientState(packet);
    } else if (state.mqttClient && state.mqttClient.connected) {
      state.mqttClient.publish(`${TOPIC_PREFIX}/${state.hostState.roomCode}/state/${p.id}`, JSON.stringify(packet));
    }
  });
}

export function sendHostError(playerId, message, rejectJoin = false) {
  if (playerId === state.myId) {
    playSound('error');
    showToast(message, 'error');
  } else if (state.mqttClient && state.mqttClient.connected && state.hostState) {
    state.mqttClient.publish(
      `${TOPIC_PREFIX}/${state.hostState.roomCode}/state/${playerId}`,
      JSON.stringify({ error: message, rejectJoin })
    );
  }
}

export function publishEvent(evt) {
  if (state.mqttClient && state.mqttClient.connected && state.hostState) {
    state.mqttClient.publish(`${TOPIC_PREFIX}/${state.hostState.roomCode}/events`, JSON.stringify(evt));
  }
  if (evt.toast && (!evt.targetId || evt.targetId === state.myId)) {
    showToast(evt.toast, evt.level || 'info');
  }
}
