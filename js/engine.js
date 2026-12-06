/* ============================================================
   HOST AUTHORITATIVE GAME ENGINE & SMART AI BOTS
============================================================ */
import { RANKS, RANK_NAMES, SUITS, state, uid } from './state.js';
import { broadcastFromHost, sendHostError, publishEvent } from './network.js';

function createEmptyStats() {
  return {
    bluffsAttempted: 0,
    bluffsCaught: 0,
    checksWon: 0,
    checksLost: 0,
    biggestPickup: 0,
    totalPickedUp: 0
  };
}

function buildMatchSummary() {
  if (!state.hostState) return null;
  const players = state.hostState.players;
  let masterBluffer = null;
  let topDetective = null;
  let biggestPile = null;
  let mostCaught = null;

  players.forEach(p => {
    const s = p.stats || createEmptyStats();
    const bluffsSucceeded = Math.max(0, s.bluffsAttempted - s.bluffsCaught);
    if (bluffsSucceeded > 0 && (!masterBluffer || bluffsSucceeded > masterBluffer.val)) {
      masterBluffer = { name: p.name, val: bluffsSucceeded };
    }
    if (s.checksWon > 0 && (!topDetective || s.checksWon > topDetective.val)) {
      topDetective = { name: p.name, val: s.checksWon };
    }
    if (s.biggestPickup > 0 && (!biggestPile || s.biggestPickup > biggestPile.val)) {
      biggestPile = { name: p.name, val: s.biggestPickup };
    }
    if (s.bluffsCaught > 0 && (!mostCaught || s.bluffsCaught > mostCaught.val)) {
      mostCaught = { name: p.name, val: s.bluffsCaught };
    }
  });

  return { masterBluffer, topDetective, biggestPile, mostCaught };
}

function pushHistory(text, type = 'info') {
  if (!state.hostState) return;
  if (!state.hostState.history) state.hostState.history = [];
  state.hostState.history.unshift({ text, type, ts: Date.now() });
  if (state.hostState.history.length > 15) {
    state.hostState.history.length = 15;
  }
}

export function initHostRoom(roomCode, hostName, deckCount, turnDurationSec, theme = 'emerald') {
  state.hostState = {
    phase: 'LOBBY',
    roomCode,
    deckCount: deckCount || 1,
    turnDurationSec: turnDurationSec || 60,
    theme: theme || 'emerald',
    turnEndsAt: 0,
    players: [{
      id: state.myId,
      name: hostName,
      isHost: true,
      isBot: false,
      hand: [],
      finishedRank: null,
      speech: null,
      stats: createEmptyStats()
    }],
    activeTurnIndex: 0,
    pile: [],
    discardedCount: 0,
    declaredRank: null,
    lastPlay: null,
    skippedSinceLastPlay: [],
    revealData: null,
    finishOrder: [],
    loser: null,
    gameOverReason: '',
    ticker: 'Waiting for players...',
    history: []
  };
  broadcastFromHost();
}

function buildAndShuffleDecks(deckCount) {
  const cards = [];
  let cId = 1;
  for (let d = 0; d < deckCount; d++) {
    for (const s of SUITS) {
      for (const r of RANKS) {
        cards.push({ id: `C${cId++}`, rank: r, suit: s.sym, color: s.color });
      }
    }
  }
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function getUnfinishedPlayers() {
  return state.hostState.players.filter(p => p.finishedRank === null);
}

function mustSkipLead(player) {
  if (!state.hostState || state.hostState.declaredRank !== null) return false;
  if (!player || player.hand.length !== 1) return false;
  return state.hostState.players.some(p => p.id !== player.id && p.finishedRank === null && p.hand.length >= 2);
}

function getNextUnfinishedIndex(fromIdx) {
  const n = state.hostState.players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx + step) % n;
    if (state.hostState.players[idx].finishedRank === null) return idx;
  }
  return fromIdx;
}

function setPlayerSpeech(playerId, text) {
  state.hostState.players.forEach(p => {
    if (p.id === playerId) p.speech = { text, ts: Date.now() };
  });
}

export function stopHostTurnTimer() {
  if (state.hostTurnInterval) {
    clearInterval(state.hostTurnInterval);
    state.hostTurnInterval = null;
  }
}

function startHostTurnTimer() {
  stopHostTurnTimer();
  if (!state.hostState || state.hostState.phase !== 'PLAYING') return;
  state.hostState.turnEndsAt = Date.now() + (state.hostState.turnDurationSec * 1000);
  state.hostTurnInterval = setInterval(() => {
    if (!state.hostState || state.hostState.phase !== 'PLAYING') {
      stopHostTurnTimer();
      return;
    }
    if (Date.now() >= state.hostState.turnEndsAt) {
      stopHostTurnTimer();
      handleTurnTimeout();
    }
  }, 500);
}

function handleTurnTimeout() {
  if (!state.hostState || state.hostState.phase !== 'PLAYING') return;
  const activeP = state.hostState.players[state.hostState.activeTurnIndex];
  if (!activeP || activeP.finishedRank !== null) return;

  if (!state.hostState.declaredRank) {
    if (activeP.hand.length === 0) {
      markPlayerFinished(activeP);
      if (!checkGameOverAfterFinish()) {
        state.hostState.activeTurnIndex = getNextUnfinishedIndex(state.hostState.activeTurnIndex);
        startHostTurnTimer();
        broadcastFromHost();
        scheduleBotIfNeeded();
      }
      return;
    }
    if (mustSkipLead(activeP)) {
      publishEvent({ toast: `⏱ ${activeP.name} timed out — auto-skipped (1 card)`, level: 'info' });
      handleSkip(activeP);
      return;
    }
    const count = Math.min(2, activeP.hand.length);
    const cardIds = activeP.hand.slice(0, count).map(c => c.id);
    const rank = activeP.hand[0].rank;
    publishEvent({ toast: `⏱ ${activeP.name} timed out — auto-played ${count} ${RANK_NAMES[rank]}`, level: 'info' });
    handlePlayCards(activeP, cardIds, rank);
  } else if (activeP.hand.length === 0 && state.hostState.lastPlay && state.hostState.lastPlay.playerId !== activeP.id) {
    publishEvent({ toast: `⏱ ${activeP.name} timed out — auto-checked`, level: 'info' });
    handleCheckBluff(activeP);
  } else {
    publishEvent({ toast: `⏱ ${activeP.name} timed out — auto-skipped`, level: 'info' });
    handleSkip(activeP);
  }
}

function startGameOnHost() {
  if (!state.hostState || state.hostState.players.length < 2) {
    sendHostError(state.myId, 'Need at least 2 players to start!');
    return;
  }
  clearTimeout(state.botTimer);
  clearTimeout(state.revealTimer);
  stopHostTurnTimer();

  const deck = buildAndShuffleDecks(state.hostState.deckCount);
  state.hostState.players.forEach(p => {
    p.hand = [];
    p.finishedRank = null;
    p.speech = null;
    p.stats = createEmptyStats();
  });
  state.hostState.matchSummary = null;

  let pIdx = 0;
  for (const card of deck) {
    state.hostState.players[pIdx].hand.push(card);
    pIdx = (pIdx + 1) % state.hostState.players.length;
  }

  state.hostState.activeTurnIndex = Math.floor(Math.random() * state.hostState.players.length);
  state.hostState.phase = 'PLAYING';
  state.hostState.pile = [];
  state.hostState.discardedCount = 0;
  state.hostState.declaredRank = null;
  state.hostState.lastPlay = null;
  state.hostState.skippedSinceLastPlay = [];
  state.hostState.revealData = null;
  state.hostState.finishOrder = [];
  state.hostState.loser = null;
  state.hostState.gameOverReason = '';
  state.hostState.history = [];

  const starter = state.hostState.players[state.hostState.activeTurnIndex];
  state.hostState.ticker = `${starter.name} starts! Lead at least 2 cards.`;
  pushHistory(`Game started! ${starter.name} leads.`, 'info');

  startHostTurnTimer();
  broadcastFromHost();
  scheduleBotIfNeeded();
}

function markPlayerFinished(player) {
  if (player.finishedRank !== null) return;
  const rankNum = state.hostState.finishOrder.length + 1;
  player.finishedRank = rankNum;
  state.hostState.finishOrder.push({ id: player.id, name: player.name, rank: rankNum });
  pushHistory(`🎉 ${player.name} finished #${rankNum}!`, 'success');
  publishEvent({ toast: `🎉 ${player.name} finished #${rankNum}!`, level: 'success' });
}

function checkGameOverAfterFinish() {
  const remaining = getUnfinishedPlayers();
  if (remaining.length <= 1) {
    stopHostTurnTimer();
    clearTimeout(state.botTimer);
    state.hostState.phase = 'GAMEOVER';
    state.hostState.turnEndsAt = 0;
    state.hostState.matchSummary = buildMatchSummary();
    if (remaining.length === 1) {
      state.hostState.loser = { id: remaining[0].id, name: remaining[0].name, cardsLeft: remaining[0].hand.length };
      state.hostState.gameOverReason = `${remaining[0].name} is the last player holding cards!`;
    } else {
      state.hostState.gameOverReason = 'All players finished!';
    }
    broadcastFromHost();
    return true;
  }
  return false;
}

function settleSafeEmptyPlayers(excludePlayerId = null) {
  state.hostState.players.forEach(p => {
    if (p.finishedRank === null && p.hand.length === 0 && p.id !== excludePlayerId) {
      markPlayerFinished(p);
    }
  });
}

export function handleHostIncoming(msg) {
  if (!state.hostState) return;

  if (msg.type === 'JOIN') {
    const cleanName = (msg.name || 'Player').trim().slice(0, 16) || 'Player';
    const normName = cleanName.toLowerCase();

    const existing = state.hostState.players.find(
      p => !p.isBot && (p.id === msg.playerId || p.name.trim().toLowerCase() === normName)
    );
    if (existing) {
      existing.id = msg.playerId;
      broadcastFromHost();
      publishEvent({ toast: `${existing.name} reconnected!`, level: 'success' });
      return;
    }

    if (state.hostState.phase !== 'LOBBY') {
      sendHostError(msg.playerId, 'Game already running. Use your exact original name to rejoin.', true);
      return;
    }

    state.hostState.players.push({
      id: msg.playerId,
      name: cleanName,
      isHost: false,
      isBot: false,
      hand: [],
      finishedRank: null,
      speech: null,
      stats: createEmptyStats()
    });
    broadcastFromHost();
    publishEvent({ toast: `${cleanName} joined the table!` });
    return;
  }

  if (msg.type === 'SET_DECKS' && msg.playerId === state.myId && state.hostState.phase === 'LOBBY') {
    if ([1, 2, 3].includes(msg.deckCount)) {
      state.hostState.deckCount = msg.deckCount;
      broadcastFromHost();
    }
    return;
  }

  if (msg.type === 'SET_TIMER' && msg.playerId === state.myId && state.hostState.phase === 'LOBBY') {
    if ([30, 60, 120].includes(msg.turnDurationSec)) {
      state.hostState.turnDurationSec = msg.turnDurationSec;
      broadcastFromHost();
    }
    return;
  }

  if (msg.type === 'SET_THEME' && msg.playerId === state.myId && state.hostState.phase === 'LOBBY') {
    if (['emerald', 'midnight', 'crimson', 'cyber'].includes(msg.theme)) {
      state.hostState.theme = msg.theme;
      broadcastFromHost();
    }
    return;
  }

  if (msg.type === 'ADD_BOT' && msg.playerId === state.myId && state.hostState.phase === 'LOBBY') {
    const botNum = state.hostState.players.filter(p => p.isBot).length + 1;
    state.hostState.players.push({
      id: 'BOT_' + uid(5),
      name: `Bot ${botNum}`,
      isHost: false,
      isBot: true,
      hand: [],
      finishedRank: null,
      speech: null,
      stats: createEmptyStats()
    });
    broadcastFromHost();
    return;
  }

  if (msg.type === 'KICK' && msg.playerId === state.myId && state.hostState.phase === 'LOBBY') {
    state.hostState.players = state.hostState.players.filter(p => p.id !== msg.targetId);
    publishEvent({ kickedId: msg.targetId });
    broadcastFromHost();
    return;
  }

  if (msg.type === 'START_GAME' && msg.playerId === state.myId) {
    startGameOnHost();
    return;
  }

  if (msg.type === 'RETURN_LOBBY' && msg.playerId === state.myId) {
    stopHostTurnTimer();
    clearTimeout(state.botTimer);
    clearTimeout(state.revealTimer);
    state.hostState.phase = 'LOBBY';
    state.hostState.pile = [];
    state.hostState.declaredRank = null;
    state.hostState.lastPlay = null;
    state.hostState.revealData = null;
    state.hostState.turnEndsAt = 0;
    broadcastFromHost();
    return;
  }

  if (state.hostState.phase !== 'PLAYING') return;
  const activePlayer = state.hostState.players[state.hostState.activeTurnIndex];
  if (!activePlayer || activePlayer.id !== msg.playerId) {
    sendHostError(msg.playerId, "It's not your turn!");
    return;
  }

  if (msg.type === 'PLAY_CARDS') {
    handlePlayCards(activePlayer, msg.cardIds || [], msg.declaredRank);
  } else if (msg.type === 'SKIP') {
    handleSkip(activePlayer);
  } else if (msg.type === 'CHECK_BLUFF') {
    handleCheckBluff(activePlayer);
  }
}

function handlePlayCards(player, cardIds, declaredRank) {
  const isNewRound = state.hostState.declaredRank === null;
  const uniqueIds = [...new Set(cardIds)];

  if (isNewRound) {
    if (mustSkipLead(player)) {
      sendHostError(player.id, 'You only have 1 card — you cannot lead. Skip instead!');
      return;
    }
    if (player.hand.length >= 2 && uniqueIds.length < 2) {
      sendHostError(player.id, 'Select at least 2 cards to start a round!');
      return;
    }
    if (uniqueIds.length < 1) {
      sendHostError(player.id, 'Select at least 1 card to play!');
      return;
    }
    if (!RANKS.includes(declaredRank)) {
      sendHostError(player.id, 'Choose a valid rank to declare!');
      return;
    }
  } else if (uniqueIds.length < 1) {
    sendHostError(player.id, 'Tap cards below to select!');
    return;
  }

  const thrownCards = [];
  for (const cid of uniqueIds) {
    const idx = player.hand.findIndex(c => c.id === cid);
    if (idx === -1) {
      sendHostError(player.id, 'Selected card not in your hand.');
      return;
    }
    thrownCards.push(player.hand[idx]);
  }

  player.hand = player.hand.filter(c => !uniqueIds.includes(c.id));

  if (state.hostState.lastPlay && state.hostState.lastPlay.playerId !== player.id && getUnfinishedPlayers().length > 2) {
    settleSafeEmptyPlayers(player.id);
    if (checkGameOverAfterFinish()) return;
  }

  const rankToUse = isNewRound ? declaredRank : state.hostState.declaredRank;
  if (!player.stats) player.stats = createEmptyStats();
  if (thrownCards.some(c => c.rank !== rankToUse)) {
    player.stats.bluffsAttempted++;
  }
  state.hostState.declaredRank = rankToUse;
  state.hostState.pile.push(...thrownCards);
  state.hostState.lastPlay = {
    playerId: player.id,
    playerName: player.name,
    cards: thrownCards,
    count: thrownCards.length,
    declaredRank: rankToUse
  };
  state.hostState.skippedSinceLastPlay = [];

  const actionWord = isNewRound ? 'claimed' : 'added';
  setPlayerSpeech(player.id, `${isNewRound ? 'Claimed' : '+'} ${thrownCards.length} ${RANK_NAMES[rankToUse]}`);
  state.hostState.ticker = `${player.name} ${actionWord} ${thrownCards.length} ${RANK_NAMES[rankToUse]}`;
  pushHistory(`${player.name} ${actionWord} ${thrownCards.length} ${RANK_NAMES[rankToUse]}`);

  state.hostState.activeTurnIndex = getNextUnfinishedIndex(state.hostState.activeTurnIndex);
  startHostTurnTimer();
  broadcastFromHost();
  scheduleBotIfNeeded();
}

function handleSkip(player) {
  if (!state.hostState.declaredRank || !state.hostState.lastPlay) {
    if (mustSkipLead(player)) {
      setPlayerSpeech(player.id, 'Skip');
      state.hostState.activeTurnIndex = getNextUnfinishedIndex(state.hostState.activeTurnIndex);
      const nextLeader = state.hostState.players[state.hostState.activeTurnIndex];
      state.hostState.ticker = `${player.name} has 1 card and skipped the lead. ${nextLeader.name} leads.`;
      pushHistory(`${player.name} skipped lead (1 card)`);
      startHostTurnTimer();
      broadcastFromHost();
      scheduleBotIfNeeded();
      return;
    }
    sendHostError(player.id, 'You must lead the new round!');
    return;
  }

  if (player.hand.length === 0 && state.hostState.lastPlay.playerId !== player.id) {
    sendHostError(player.id, 'You have no cards left — you must Check Bluff!');
    return;
  }

  const unfinished = getUnfinishedPlayers();
  const lastThrower = state.hostState.players.find(p => p.id === state.hostState.lastPlay.playerId);

  if (unfinished.length === 2 && lastThrower && lastThrower.id !== player.id && lastThrower.hand.length === 0) {
    stopHostTurnTimer();
    clearTimeout(state.botTimer);
    markPlayerFinished(lastThrower);
    state.hostState.phase = 'GAMEOVER';
    state.hostState.turnEndsAt = 0;
    state.hostState.matchSummary = buildMatchSummary();
    state.hostState.loser = { id: player.id, name: player.name, cardsLeft: player.hand.length };
    state.hostState.gameOverReason = `${player.name} skipped while ${lastThrower.name} had 0 cards!`;
    setPlayerSpeech(player.id, 'Forfeited!');
    broadcastFromHost();
    return;
  }

  setPlayerSpeech(player.id, 'Skip');
  if (!state.hostState.skippedSinceLastPlay.includes(player.id)) {
    state.hostState.skippedSinceLastPlay.push(player.id);
  }

  const otherUnfinished = unfinished.filter(p => p.id !== state.hostState.lastPlay.playerId);
  const everyoneSkipped = otherUnfinished.every(p => state.hostState.skippedSinceLastPlay.includes(p.id));

  if (everyoneSkipped) {
    const discardedNow = state.hostState.pile.length;
    state.hostState.discardedCount += discardedNow;
    state.hostState.pile = [];
    state.hostState.declaredRank = null;
    state.hostState.skippedSinceLastPlay = [];

    const lpIdx = state.hostState.players.findIndex(p => p.id === state.hostState.lastPlay.playerId);
    state.hostState.lastPlay = null;

    settleSafeEmptyPlayers(null);
    if (checkGameOverAfterFinish()) return;

    if (lpIdx !== -1 && state.hostState.players[lpIdx].finishedRank === null) {
      state.hostState.activeTurnIndex = lpIdx;
    } else {
      state.hostState.activeTurnIndex = getNextUnfinishedIndex(lpIdx === -1 ? state.hostState.activeTurnIndex : lpIdx);
    }

    const nextLeader = state.hostState.players[state.hostState.activeTurnIndex];
    state.hostState.ticker = `Everyone skipped! ${discardedNow} cards discarded. ${nextLeader.name} leads.`;
    pushHistory(`All skipped — ${discardedNow} cards discarded`);
    publishEvent({ toast: `All skipped! ${discardedNow} cards discarded.` });
  } else {
    state.hostState.ticker = `${player.name} skipped.`;
    pushHistory(`${player.name} skipped`);
    state.hostState.activeTurnIndex = getNextUnfinishedIndex(state.hostState.activeTurnIndex);
  }

  startHostTurnTimer();
  broadcastFromHost();
  scheduleBotIfNeeded();
}

function handleCheckBluff(checker) {
  if (!state.hostState.lastPlay || !state.hostState.declaredRank) {
    sendHostError(checker.id, 'Nothing to check yet!');
    return;
  }
  if (state.hostState.lastPlay.playerId === checker.id) {
    sendHostError(checker.id, 'You cannot check your own cards!');
    return;
  }

  stopHostTurnTimer();
  clearTimeout(state.botTimer);

  const accused = state.hostState.players.find(p => p.id === state.hostState.lastPlay.playerId);
  const checkedCards = [...state.hostState.lastPlay.cards];
  const rank = state.hostState.declaredRank;
  const wasLie = checkedCards.some(c => c.rank !== rank);
  const pileSize = state.hostState.pile.length;

  setPlayerSpeech(checker.id, '🚨 CHECK!');

  const resultText = wasLie
    ? `Caught! ${accused.name} picks up all ${pileSize} cards. ${checker.name} leads next.`
    : `Truthful! ${checker.name} picks up all ${pileSize} cards. ${accused.name} leads next.`;

  pushHistory(
    wasLie
      ? `🚨 ${checker.name} caught ${accused.name} bluffing! (${pileSize} cards)`
      : `✅ ${accused.name} was truthful! ${checker.name} took ${pileSize} cards`,
    wasLie ? 'success' : 'error'
  );

  state.hostState.phase = 'REVEALING';
  state.hostState.turnEndsAt = 0;
  state.hostState.revealData = {
    ts: Date.now(),
    checkerId: checker.id,
    checkerName: checker.name,
    accusedId: accused.id,
    accusedName: accused.name,
    declaredRank: rank,
    cards: checkedCards,
    wasLie,
    resultText
  };
  state.hostState.ticker = `${checker.name} checked ${accused.name}!`;
  broadcastFromHost();

  const revealDurationMs = Math.max(2600, Math.min(4600, 1700 + checkedCards.length * 420));
  clearTimeout(state.revealTimer);
  state.revealTimer = setTimeout(() => {
    if (!state.hostState || state.hostState.phase !== 'REVEALING') return;

    if (!checker.stats) checker.stats = createEmptyStats();
    if (!accused.stats) accused.stats = createEmptyStats();

    if (wasLie) {
      checker.stats.checksWon++;
      accused.stats.bluffsCaught++;
      accused.stats.totalPickedUp += pileSize;
      accused.stats.biggestPickup = Math.max(accused.stats.biggestPickup, pileSize);
      accused.hand.push(...state.hostState.pile);
    } else {
      checker.stats.checksLost++;
      checker.stats.totalPickedUp += pileSize;
      checker.stats.biggestPickup = Math.max(checker.stats.biggestPickup, pileSize);
      checker.hand.push(...state.hostState.pile);
    }

    state.hostState.lastPickup = {
      playerId: wasLie ? accused.id : checker.id,
      count: pileSize,
      ts: Date.now()
    };
    state.hostState.pile = [];
    state.hostState.declaredRank = null;
    state.hostState.lastPlay = null;
    state.hostState.skippedSinceLastPlay = [];
    state.hostState.revealData = null;

    settleSafeEmptyPlayers(null);
    if (checkGameOverAfterFinish()) return;

    const leaderId = wasLie ? checker.id : accused.id;
    let nextIdx = state.hostState.players.findIndex(p => p.id === leaderId);
    if (nextIdx === -1 || state.hostState.players[nextIdx].finishedRank !== null) {
      nextIdx = getNextUnfinishedIndex(nextIdx === -1 ? state.hostState.activeTurnIndex : nextIdx);
    }

    state.hostState.phase = 'PLAYING';
    state.hostState.activeTurnIndex = nextIdx;
    state.hostState.ticker = `${state.hostState.players[nextIdx].name} leads the new round (min 2 cards).`;

    startHostTurnTimer();
    broadcastFromHost();
    scheduleBotIfNeeded();
  }, revealDurationMs);
}

function scheduleBotIfNeeded() {
  clearTimeout(state.botTimer);
  if (!state.hostState || state.hostState.phase !== 'PLAYING') return;
  const activeP = state.hostState.players[state.hostState.activeTurnIndex];
  if (!activeP || !activeP.isBot || activeP.finishedRank !== null) return;

  state.botTimer = setTimeout(() => {
    if (!state.hostState || state.hostState.phase !== 'PLAYING') return;
    const bot = state.hostState.players[state.hostState.activeTurnIndex];
    if (!bot || !bot.isBot) return;

    const isNewRound = state.hostState.declaredRank === null;

    if (isNewRound) {
      if (bot.hand.length === 0) {
        markPlayerFinished(bot);
        if (!checkGameOverAfterFinish()) {
          state.hostState.activeTurnIndex = getNextUnfinishedIndex(state.hostState.activeTurnIndex);
          startHostTurnTimer();
          broadcastFromHost();
          scheduleBotIfNeeded();
        }
        return;
      }

      const counts = {};
      bot.hand.forEach(c => { counts[c.rank] = (counts[c.rank] || 0) + 1; });
      const sortedRanks = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
      const bestRank = sortedRanks[0];

      if (bot.hand.length === 1) {
        if (mustSkipLead(bot)) handleSkip(bot);
        else handlePlayCards(bot, [bot.hand[0].id], bot.hand[0].rank);
        return;
      }

      if (counts[bestRank] >= 2) {
        const matching = bot.hand.filter(c => c.rank === bestRank).slice(0, 3);
        if (Math.random() < 0.25 && bot.hand.length > matching.length) {
          const bluffCard = bot.hand.find(c => c.rank !== bestRank);
          handlePlayCards(bot, [...matching.map(c => c.id), bluffCard.id], bestRank);
        } else {
          handlePlayCards(bot, matching.map(c => c.id), bestRank);
        }
      } else {
        const chosen = bot.hand.slice(0, 2);
        handlePlayCards(bot, chosen.map(c => c.id), chosen[0].rank);
      }
      return;
    }

    const targetRank = state.hostState.declaredRank;
    const matching = bot.hand.filter(c => c.rank === targetRank);
    const lastPlay = state.hostState.lastPlay;
    const unfinished = getUnfinishedPlayers();
    const accused = state.hostState.players.find(p => p.id === lastPlay.playerId);

    if (bot.hand.length === 0) {
      handleCheckBluff(bot);
      return;
    }

    let bluffProb = 0.2;
    if (lastPlay.count >= 4) bluffProb += 0.35;
    if (lastPlay.count > state.hostState.deckCount * 4) bluffProb = 0.92;
    if (accused && accused.hand.length === 0) bluffProb = 0.72;
    if (state.hostState.pile.length >= 8) bluffProb += 0.14;

    if (Math.random() < bluffProb) {
      handleCheckBluff(bot);
      return;
    }

    if (matching.length > 0) {
      const toThrow = matching.slice(0, Math.min(matching.length, 3));
      handlePlayCards(bot, toThrow.map(c => c.id), targetRank);
      return;
    }

    if (unfinished.length === 2 && accused && accused.hand.length === 0) {
      handleCheckBluff(bot);
      return;
    }

    if (Math.random() < 0.35) {
      const fakeCount = Math.min(bot.hand.length, Math.random() < 0.7 ? 1 : 2);
      handlePlayCards(bot, bot.hand.slice(0, fakeCount).map(c => c.id), targetRank);
    } else {
      handleSkip(bot);
    }
  }, 1150 + Math.random() * 650);
}
