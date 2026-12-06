/* ============================================================
   RESPONSIVE TABLE UI, PLAYER AUDIO POPOVER & GAME RENDERER
============================================================ */
import { RANK_NAMES, state, formatClock, formatTimerLabel, showToast, copyTextToClipboard } from './state.js';
import { playSound } from './sound.js';
import { sendToHost } from './network.js';
import { createCardElement, renderHand, shakeHandArea, openDeclareSheet, closeDeclareSheet } from './ui-hand.js';
import { refreshVoiceBadges, isPeerMutedByMe, setPeerMuted, getPeerVolume, setPeerVolume } from './voice.js';

let activePopoverPlayer = null;

export function showView(viewId) {
  ['view-home', 'view-lobby', 'view-game'].forEach(id => {
    document.getElementById(id).classList.toggle('hidden', id !== viewId);
  });
}

export function stopClientTimerLoop() {
  if (state.clientTimerInterval) {
    clearInterval(state.clientTimerInterval);
    state.clientTimerInterval = null;
  }
}

export function startClientTimerLoop() {
  stopClientTimerLoop();
  updateTimerVisuals();
  state.clientTimerInterval = setInterval(updateTimerVisuals, 200);
}

export function updateTimerVisuals() {
  const pill = document.getElementById('top-timer-pill');
  if (!pill) return;
  if (!state.currentPublicState || state.currentPublicState.phase !== 'PLAYING' || !state.clientTurnEndsAt) {
    pill.textContent = '⏱ --:--';
    pill.className = 'px-2 py-1 rounded-full bg-slate-900 border border-white/15 text-slate-400 font-black text-[11px] tracking-wider';
    return;
  }

  const remMs = Math.max(0, state.clientTurnEndsAt - Date.now());
  const remSec = Math.ceil(remMs / 1000);
  const pct = Math.max(0, Math.min(100, (remMs / state.clientTurnDurationMs) * 100));

  pill.textContent = `⏱ ${formatClock(remMs)}`;

  const isMyTurn = state.currentPublicState.players[state.currentPublicState.activeTurnIndex]?.id === state.myId;
  if (remSec <= 10 && remSec > 0) {
    pill.className = 'px-2 py-1 rounded-full bg-red-950 border border-red-400 text-red-200 font-black text-[11px] tracking-wider timer-urgent';
    if (isMyTurn && state.lastBeepSecond !== remSec) {
      state.lastBeepSecond = remSec;
      playSound('tick');
    }
  } else {
    pill.className = 'px-2 py-1 rounded-full bg-slate-900 border border-amber-400/35 text-amber-300 font-black text-[11px] tracking-wider';
  }

  const activeBar = document.getElementById('active-seat-timer-bar');
  if (activeBar) {
    activeBar.style.width = `${pct}%`;
    activeBar.style.backgroundColor = remSec <= 10 ? '#ef4444' : '#f59e0b';
  }
}

export function openPlayerAudioPopover(player, inLobby = false) {
  if (!player) return;
  if (player.id === state.myId) {
    showToast('Tap the Mic button in the top bar to mute/unmute yourself.', 'info');
    return;
  }
  activePopoverPlayer = player;
  const modal = document.getElementById('modal-player-audio');
  document.getElementById('pa-player-name').textContent = player.name;
  document.getElementById('pa-player-role').textContent = player.isBot ? 'AI Bot' : (player.isHost ? 'Room Host' : 'Player');

  const controlsBox = document.getElementById('pa-voice-controls');
  const botNotice = document.getElementById('pa-bot-notice');
  const kickBtn = document.getElementById('pa-kick-btn');

  if (player.isBot) {
    controlsBox.classList.add('hidden');
    botNotice.classList.remove('hidden');
  } else {
    controlsBox.classList.remove('hidden');
    botNotice.classList.add('hidden');
    syncPlayerAudioPopoverUI();
  }

  kickBtn.classList.toggle('hidden', !(state.isHost && inLobby && player.id !== state.myId));
  modal.classList.remove('hidden');
}

function syncPlayerAudioPopoverUI() {
  if (!activePopoverPlayer) return;
  const pid = activePopoverPlayer.id;
  const muted = isPeerMutedByMe(pid);
  const vol = Math.round(getPeerVolume(pid) * 100);

  const muteBtn = document.getElementById('pa-mute-btn');
  muteBtn.textContent = muted ? '🔊 Unmute for Me' : '🔕 Mute for Me';
  muteBtn.className = muted
    ? 'w-full py-2.5 rounded-xl bg-emerald-500/20 border border-emerald-400/45 text-emerald-200 text-xs font-bold active:scale-95'
    : 'w-full py-2.5 rounded-xl bg-red-500/20 border border-red-400/45 text-red-200 text-xs font-bold active:scale-95';

  const slider = document.getElementById('pa-volume-slider');
  const label = document.getElementById('pa-volume-label');
  slider.value = String(vol);
  label.textContent = `${vol}%`;
}

export function initPlayerAudioPopoverHandlers() {
  document.getElementById('pa-close-btn').addEventListener('click', () => {
    document.getElementById('modal-player-audio').classList.add('hidden');
  });
  document.getElementById('modal-player-audio').addEventListener('click', (e) => {
    if (e.target.id === 'modal-player-audio') {
      document.getElementById('modal-player-audio').classList.add('hidden');
    }
  });
  document.getElementById('pa-mute-btn').addEventListener('click', () => {
    if (!activePopoverPlayer) return;
    playSound('tap');
    const nextMuted = !isPeerMutedByMe(activePopoverPlayer.id);
    setPeerMuted(activePopoverPlayer.id, nextMuted);
    syncPlayerAudioPopoverUI();
    showToast(nextMuted ? `Muted ${activePopoverPlayer.name}` : `Unmuted ${activePopoverPlayer.name}`, 'info');
  });
  document.getElementById('pa-volume-slider').addEventListener('input', (e) => {
    if (!activePopoverPlayer) return;
    const val = Number(e.target.value);
    document.getElementById('pa-volume-label').textContent = `${val}%`;
    setPeerVolume(activePopoverPlayer.id, val / 100);
  });
  document.getElementById('pa-kick-btn').addEventListener('click', () => {
    if (!activePopoverPlayer) return;
    playSound('tap');
    sendToHost({ type: 'KICK', playerId: state.myId, targetId: activePopoverPlayer.id });
    document.getElementById('modal-player-audio').classList.add('hidden');
  });
}

export function applyTableTheme(theme) {
  document.body.classList.remove('theme-emerald', 'theme-midnight', 'theme-crimson', 'theme-cyber');
  if (theme && theme !== 'emerald') {
    document.body.classList.add(`theme-${theme}`);
  }
}

export function animateFlyingCards(fromEl, toEl, count = 1) {
  if (!fromEl || !toEl) return;
  const fr = fromEl.getBoundingClientRect();
  const tr = toEl.getBoundingClientRect();
  if (!fr.width || !tr.width) return;

  const startX = fr.left + fr.width / 2 - 22;
  const startY = fr.top + fr.height / 2 - 31;
  const dx = (tr.left + tr.width / 2 - 22) - startX;
  const dy = (tr.top + tr.height / 2 - 31) - startY;

  const total = Math.max(1, Math.min(4, count));
  for (let i = 0; i < total; i++) {
    const card = document.createElement('div');
    card.className = 'flying-card';
    card.style.left = `${startX}px`;
    card.style.top = `${startY}px`;
    card.style.opacity = '1';
    card.style.transform = `translate(0px, 0px) rotate(${(i - 1) * 8}deg) scale(0.95)`;
    document.body.appendChild(card);

    setTimeout(() => {
      requestAnimationFrame(() => {
        card.style.transform = `translate(${dx + (i - 1) * 5}px, ${dy + (i - 1) * 3}px) rotate(${(i - 1.5) * 14}deg) scale(0.82)`;
        card.style.opacity = '0.25';
      });
    }, i * 55);

    setTimeout(() => card.remove(), 580 + i * 55);
  }
}

export function showFloatingReaction(data) {
  if (!data || !data.playerId || (!data.emoji && !data.text)) return;
  const chip = document.querySelector(`[data-voice-chip="${data.playerId}"]`);
  if (!chip) return;
  const el = document.createElement('div');
  if (data.text) {
    el.className = 'reaction-float absolute -top-6 left-1/2 px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black whitespace-nowrap pointer-events-none z-30 shadow-lg';
    el.textContent = data.text;
  } else {
    el.className = 'reaction-float absolute -top-5 left-1/2 text-lg pointer-events-none z-30 drop-shadow';
    el.textContent = data.emoji;
  }
  chip.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

export function applyClientState(pubState) {
  state.currentPublicState = pubState;
  state.myHand = pubState.myHand || [];
  if (pubState.theme) applyTableTheme(pubState.theme);

  const myCardIdSet = new Set(state.myHand.map(c => c.id));
  state.selectedCardIds = state.selectedCardIds.filter(id => myCardIdSet.has(id));

  if (pubState.phase === 'LOBBY') {
    stopClientTimerLoop();
    closeDeclareSheet();
    document.getElementById('modal-gameover').classList.add('hidden');
    showView('view-lobby');
    renderLobby(pubState);
  } else if (pubState.phase === 'PLAYING' || pubState.phase === 'REVEALING') {
    document.getElementById('modal-gameover').classList.add('hidden');
    showView('view-game');

    if (pubState.phase === 'PLAYING' && pubState.turnRemainingMs > 0) {
      state.clientTurnDurationMs = (pubState.turnDurationSec || 60) * 1000;
      state.clientTurnEndsAt = Date.now() + pubState.turnRemainingMs;
      state.lastBeepSecond = -1;
      startClientTimerLoop();
    } else {
      state.clientTurnEndsAt = 0;
      updateTimerVisuals();
    }

    renderGame(pubState);
  } else if (pubState.phase === 'GAMEOVER') {
    stopClientTimerLoop();
    closeDeclareSheet();
    showView('view-game');
    renderGame(pubState);
    renderGameOver(pubState);
  }
}

function renderLobby(pubState) {
  document.getElementById('lobby-room-code').textContent = pubState.roomCode;
  document.getElementById('lobby-player-count').textContent = pubState.players.length;
  document.getElementById('guest-deck-label').textContent = `${pubState.deckCount} Deck${pubState.deckCount > 1 ? 's' : ''}`;
  document.getElementById('guest-timer-label').textContent = formatTimerLabel(pubState.turnDurationSec || 60);

  document.getElementById('host-settings-panel').classList.toggle('hidden', !state.isHost);
  document.getElementById('guest-settings-info').classList.toggle('hidden', state.isHost);
  document.getElementById('btn-add-bot').classList.toggle('hidden', !state.isHost);
  document.getElementById('btn-start-game').classList.toggle('hidden', !state.isHost);

  document.querySelectorAll('.deck-btn').forEach(btn => {
    const active = Number(btn.dataset.decks) === pubState.deckCount;
    btn.className = `deck-btn px-3 py-1 rounded-lg text-xs font-bold border transition ${
      active ? 'bg-amber-400 text-slate-950 border-amber-300' : 'bg-slate-900 text-slate-400 border-white/10'
    }`;
  });

  document.querySelectorAll('.timer-btn').forEach(btn => {
    const active = Number(btn.dataset.timer) === (pubState.turnDurationSec || 60);
    btn.className = `timer-btn px-2.5 py-1 rounded-lg text-xs font-bold border transition ${
      active ? 'bg-amber-400 text-slate-950 border-amber-300' : 'bg-slate-900 text-slate-400 border-white/10'
    }`;
  });

  const list = document.getElementById('lobby-players-list');
  list.innerHTML = '';
  pubState.players.forEach(p => {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-slate-900/85 border border-white/10 cursor-pointer active:scale-[0.99] transition';
    row.addEventListener('click', () => openPlayerAudioPopover(p, true));

    const left = document.createElement('div');
    left.className = 'flex items-center gap-2 min-w-0';
    left.innerHTML = `
      <span class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${p.isBot ? 'bg-indigo-500/25 text-indigo-300' : 'bg-emerald-500/25 text-emerald-300'}">
        ${p.isBot ? '🤖' : p.name.charAt(0).toUpperCase()}
      </span>
      <span class="text-xs font-bold text-white truncate">${p.name}${p.id === state.myId ? ' <span class="text-amber-300">(You)</span>' : ''}</span>
      ${p.isHost ? '<span class="px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-300 text-[9px] font-black uppercase">Host</span>' : ''}
      <span data-voice-id="${p.id}" class="hidden text-[10px]">🔇</span>
    `;
    row.appendChild(left);

    if (p.id !== state.myId) {
      const hint = document.createElement('span');
      hint.className = 'text-[10px] text-slate-400 font-semibold';
      hint.textContent = p.isBot ? (state.isHost ? 'Tap' : 'Bot') : 'Audio ▾';
      row.appendChild(hint);
    }
    list.appendChild(row);
  });
  refreshVoiceBadges();
}

export function renderGame(pubState) {
  document.getElementById('game-room-badge').textContent = pubState.roomCode;
  document.getElementById('game-deck-badge').textContent = `${pubState.deckCount}D`;
  document.getElementById('game-discard-badge').textContent = `🗑 ${pubState.discardedCount || 0}`;

  // Responsive Seat Grid (NO horizontal scroll — handles 2-10+ players cleanly)
  const playersBar = document.getElementById('game-players-bar');
  playersBar.innerHTML = '';
  pubState.players.forEach((p, idx) => {
    const isActive = idx === pubState.activeTurnIndex && pubState.phase === 'PLAYING';
    const chip = document.createElement('div');
    chip.setAttribute('data-voice-chip', p.id);
    chip.title = p.id === state.myId ? 'You' : `Tap to mute/adjust ${p.name}`;
    chip.className = `seat-chip flex flex-col px-2 py-1.5 rounded-xl border ${
      p.finishedRank !== null
        ? 'bg-emerald-950/60 border-emerald-500/30 opacity-65'
        : isActive
          ? 'bg-slate-900/95 border-amber-400 active-seat-glow'
          : 'bg-slate-900/80 border-white/10'
    }`;
    chip.addEventListener('click', () => openPlayerAudioPopover(p, false));

    if (p.speech && (Date.now() - p.speech.ts < 3500)) {
      const bubble = document.createElement('div');
      bubble.className = 'absolute -top-3.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[8px] font-black whitespace-nowrap shadow z-20';
      bubble.textContent = p.speech.text;
      chip.appendChild(bubble);
    }

    chip.innerHTML += `
      <div class="flex items-center justify-between gap-1">
        <span class="text-[10px] sm:text-[11px] font-bold truncate ${p.id === state.myId ? 'text-amber-300' : 'text-white'}">
          ${p.isBot ? '🤖' : ''}${p.name}
        </span>
        <div class="flex items-center gap-0.5 shrink-0">
          <span data-voice-id="${p.id}" class="hidden text-[10px]">🔇</span>
          <span class="text-[9px] sm:text-[10px] font-black px-1.5 rounded-full ${p.finishedRank !== null ? 'bg-emerald-500/25 text-emerald-300' : 'bg-white/10 text-amber-200'}">
            ${p.finishedRank !== null ? `#${p.finishedRank}` : `${p.cardCount}`}
          </span>
        </div>
      </div>
      <div class="w-full h-1 rounded-full bg-white/10 mt-1 overflow-hidden">
        ${isActive ? '<div id="active-seat-timer-bar" class="h-full bg-amber-400 rounded-full transition-all duration-200" style="width:100%"></div>' : ''}
      </div>
    `;
    playersBar.appendChild(chip);
  });

  // Center Arena vs Reveal
  const playView = document.getElementById('center-play-view');
  const revealView = document.getElementById('center-reveal-view');

  if (pubState.phase === 'REVEALING' && pubState.revealData) {
    playView.classList.add('hidden');
    revealView.classList.remove('hidden');
    if (pubState.revealData.ts !== state.lastRevealTimestamp) {
      state.lastRevealTimestamp = pubState.revealData.ts;
      playSound('alarm');
      renderInlineReveal(pubState.revealData);
    }
  } else {
    revealView.classList.add('hidden');
    playView.classList.remove('hidden');

    const claimLabel = document.getElementById('claim-rank-label');
    const lastPlayEl = document.getElementById('claim-last-play');
    const pileBadge = document.getElementById('pile-count-badge');
    const pileStack = document.getElementById('pile-stack-visual');

    if (pubState.declaredRank) {
      claimLabel.textContent = `CLAIMING: ${RANK_NAMES[pubState.declaredRank].toUpperCase()} (${pubState.declaredRank})`;
    } else {
      claimLabel.textContent = 'NEW ROUND — LEAD 2+ CARDS';
    }

    if (pubState.lastPlay) {
      lastPlayEl.textContent = `${pubState.lastPlay.playerName} played ${pubState.lastPlay.count} ${RANK_NAMES[pubState.lastPlay.declaredRank]}`;
    } else {
      lastPlayEl.textContent = pubState.ticker || 'Select 2+ cards to lead';
    }

    pileBadge.textContent = pubState.pileCount;
    if (pubState.pileCount !== state.lastPileCountRendered) {
      if (pubState.pileCount > state.lastPileCountRendered && pubState.lastPlay) {
        playSound('throw');
        const fromEl = pubState.lastPlay.playerId === state.myId
          ? document.getElementById('hand-tray-wrapper')
          : document.querySelector(`[data-voice-chip="${pubState.lastPlay.playerId}"]`);
        const toEl = document.getElementById('pile-stack-visual');
        animateFlyingCards(fromEl, toEl, pubState.lastPlay.count);
      }
      state.lastPileCountRendered = pubState.pileCount;
    }

    if (pubState.lastPickup && pubState.lastPickup.ts !== state.lastPickupTimestamp) {
      state.lastPickupTimestamp = pubState.lastPickup.ts;
      const fromEl = document.getElementById('pile-stack-visual');
      const toEl = pubState.lastPickup.playerId === state.myId
        ? document.getElementById('hand-tray-wrapper')
        : document.querySelector(`[data-voice-chip="${pubState.lastPickup.playerId}"]`);
      animateFlyingCards(fromEl, toEl, pubState.lastPickup.count);
    }

    pileStack.innerHTML = '';
    const visualLayers = Math.min(4, pubState.pileCount);
    for (let i = 0; i < visualLayers; i++) {
      const back = document.createElement('div');
      back.className = 'card-back absolute inset-0';
      back.style.transform = `translate(${i * 2 - 2}px, ${-i * 2}px) rotate(${(i - 1.5) * 4}deg)`;
      pileStack.appendChild(back);
    }
    if (visualLayers === 0) {
      pileStack.innerHTML = '<div class="w-full h-full rounded-lg border-2 border-dashed border-white/15 flex items-center justify-center text-white/20 text-lg font-black">♠</div>';
    }
  }

  renderHistoryList(pubState.history || []);
  renderHand(() => renderActionBar(state.currentPublicState));
  renderActionBar(pubState);
  refreshVoiceBadges();
}

function renderHistoryList(history) {
  const list = document.getElementById('history-list');
  if (!list) return;
  if (!history.length) {
    list.innerHTML = '<div class="text-xs text-slate-400 text-center py-4">No moves yet.</div>';
    return;
  }
  list.innerHTML = '';
  history.forEach(item => {
    const row = document.createElement('div');
    const cls = item.type === 'success'
      ? 'border-emerald-400/30 bg-emerald-950/40 text-emerald-200'
      : item.type === 'error'
        ? 'border-red-400/30 bg-red-950/40 text-red-200'
        : 'border-white/10 bg-slate-900/70 text-slate-200';
    row.className = `px-3 py-2 rounded-xl border text-xs font-medium ${cls}`;
    row.textContent = item.text;
    list.appendChild(row);
  });
}

function renderInlineReveal(data) {
  const banner = document.getElementById('reveal-banner-pill');
  const subtitle = document.getElementById('reveal-subtitle');
  const cardsRow = document.getElementById('reveal-cards-row');
  const verdict = document.getElementById('reveal-verdict');

  if (data.wasLie) {
    banner.textContent = '🚨 BLUFF CAUGHT!';
    banner.className = 'px-3.5 py-1 rounded-full text-xs font-black uppercase tracking-wider mb-1.5 bg-red-500/25 border border-red-400 text-red-200';
  } else {
    banner.textContent = '✅ TRUTHFUL PLAY!';
    banner.className = 'px-3.5 py-1 rounded-full text-xs font-black uppercase tracking-wider mb-1.5 bg-emerald-500/25 border border-emerald-400 text-emerald-200';
  }

  subtitle.textContent = `${data.checkerName} checked ${data.accusedName}'s ${RANK_NAMES[data.declaredRank]}`;
  verdict.textContent = data.resultText;

  cardsRow.innerHTML = '';
  if (data.isPrivate || !data.cards || data.cards.length === 0) {
    const count = data.cardCount || 0;
    for (let i = 0; i < Math.min(count, 6); i++) {
      const back = document.createElement('div');
      back.className = 'card-back';
      back.style.transform = 'scale(0.75)';
      cardsRow.appendChild(back);
    }
    const privNote = document.createElement('div');
    privNote.className = 'w-full text-[10px] font-bold text-slate-400 mt-1';
    privNote.textContent = `🔒 Private Check — Only ${data.checkerName} sees the cards`;
    cardsRow.appendChild(privNote);
  } else {
    data.cards.forEach(c => {
      const isMatch = c.rank === data.declaredRank;
      const cardEl = createCardElement(c, '');
      cardEl.style.transform = 'scale(0.84)';
      cardEl.style.border = isMatch ? '2px solid #10b981' : '2px solid #ef4444';
      cardsRow.appendChild(cardEl);
    });
  }
}

export function renderActionBar(pubState) {
  if (!pubState) return;
  const bar = document.getElementById('action-bar');
  bar.innerHTML = '';

  const me = pubState.players.find(p => p.id === state.myId);
  const activeP = pubState.players[pubState.activeTurnIndex];
  const isMyTurn = pubState.phase === 'PLAYING' && activeP && activeP.id === state.myId;

  const turnBanner = document.getElementById('your-turn-banner');
  if (turnBanner) turnBanner.classList.toggle('hidden', !isMyTurn);

  if (!isMyTurn) {
    bar.className = 'grid grid-cols-1 min-h-[46px]';
    const pill = document.createElement('div');
    pill.className = 'w-full h-[46px] rounded-xl bg-slate-900/90 border border-white/10 flex items-center justify-center text-xs font-bold text-slate-300';
    if (pubState.phase === 'REVEALING') {
      pill.textContent = '👀 Revealing bluff result...';
    } else if (me && me.finishedRank !== null) {
      pill.textContent = `🏆 You finished #${me.finishedRank}! Watching table...`;
    } else {
      pill.textContent = activeP ? `⏳ Waiting for ${activeP.name}'s turn...` : '⏳ Waiting...';
    }
    bar.appendChild(pill);
    return;
  }

  const isNewRound = pubState.declaredRank === null;
  const selCount = state.selectedCardIds.length;
  const unfinished = pubState.players.filter(p => p.finishedRank === null);
  const lastThrower = pubState.lastPlay ? pubState.players.find(p => p.id === pubState.lastPlay.playerId) : null;
  const isSkipForfeit = unfinished.length === 2 && lastThrower && lastThrower.id !== state.myId && lastThrower.cardCount === 0;

  const othersHaveTwoPlus = pubState.players.some(p => p.id !== state.myId && p.finishedRank === null && p.cardCount >= 2);
  const mustSkipLeadClient = isNewRound && state.myHand.length === 1 && othersHaveTwoPlus;

  if (isNewRound && mustSkipLeadClient) {
    bar.className = 'grid grid-cols-1 min-h-[46px]';
    const onlySkipBtn = document.createElement('button');
    onlySkipBtn.type = 'button';
    onlySkipBtn.className = 'w-full h-[46px] rounded-xl btn-neutral font-black text-xs uppercase tracking-wide flex items-center justify-center';
    onlySkipBtn.textContent = "⏭ Skip (1 card — can't lead)";
    onlySkipBtn.addEventListener('click', () => {
      playSound('tap');
      sendToHost({ type: 'SKIP', playerId: state.myId });
    });
    bar.appendChild(onlySkipBtn);
  } else if (isNewRound) {
    bar.className = 'grid grid-cols-1 min-h-[46px]';
    const leadBtn = document.createElement('button');
    leadBtn.type = 'button';
    leadBtn.className = 'w-full h-[46px] rounded-xl btn-gold font-black text-xs uppercase tracking-wider flex items-center justify-center';
    leadBtn.textContent = `🃏 Play & Declare (${selCount})`;
    leadBtn.addEventListener('click', () => {
      const minNeeded = state.myHand.length >= 2 ? 2 : 1;
      if (state.selectedCardIds.length < minNeeded) {
        playSound('error');
        shakeHandArea();
        showToast(minNeeded === 2 ? 'Select at least 2 cards to start a round!' : 'Tap a card below to select!', 'error');
        return;
      }
      playSound('tap');
      openDeclareSheet(() => renderActionBar(state.currentPublicState));
    });
    bar.appendChild(leadBtn);
  } else if (state.myHand.length === 0) {
    bar.className = 'grid grid-cols-1 min-h-[46px]';
    const onlyCheckBtn = document.createElement('button');
    onlyCheckBtn.type = 'button';
    onlyCheckBtn.className = 'w-full h-[46px] rounded-xl btn-danger font-black text-xs uppercase tracking-wide flex items-center justify-center';
    onlyCheckBtn.textContent = '🚨 Check Bluff (no cards left)';
    onlyCheckBtn.addEventListener('click', () => {
      playSound('tap');
      sendToHost({ type: 'CHECK_BLUFF', playerId: state.myId });
    });
    bar.appendChild(onlyCheckBtn);
  } else {
    bar.className = 'grid grid-cols-3 gap-2 min-h-[46px]';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'h-[46px] rounded-xl btn-emerald font-black text-xs uppercase tracking-wide flex items-center justify-center';
    addBtn.textContent = `➕ Add (${selCount})`;
    addBtn.addEventListener('click', () => {
      if (state.selectedCardIds.length < 1) {
        playSound('error');
        shakeHandArea();
        showToast('Tap cards below to select!', 'error');
        return;
      }
      playSound('throw');
      sendToHost({
        type: 'PLAY_CARDS',
        playerId: state.myId,
        cardIds: [...state.selectedCardIds],
        declaredRank: pubState.declaredRank
      });
      state.selectedCardIds = [];
    });
    bar.appendChild(addBtn);

    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.className = 'h-[46px] rounded-xl btn-danger font-black text-xs uppercase tracking-wide flex items-center justify-center';
    checkBtn.textContent = '🚨 Check';
    checkBtn.addEventListener('click', () => {
      playSound('tap');
      sendToHost({ type: 'CHECK_BLUFF', playerId: state.myId });
    });
    bar.appendChild(checkBtn);

    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = `h-[46px] rounded-xl font-black text-xs uppercase tracking-wide flex items-center justify-center ${
      isSkipForfeit ? 'bg-red-950 border border-red-400/70 text-red-200' : 'btn-neutral'
    }`;
    skipBtn.textContent = isSkipForfeit ? '⏭ Forfeit' : '⏭ Skip';
    skipBtn.addEventListener('click', () => {
      playSound('tap');
      sendToHost({ type: 'SKIP', playerId: state.myId });
    });
    bar.appendChild(skipBtn);
  }
}

function renderGameOver(pubState) {
  playSound('win');
  document.getElementById('gameover-reason').textContent = pubState.gameOverReason || 'Match complete!';
  const box = document.getElementById('gameover-standings');
  box.innerHTML = '';

  const medals = ['🥇', '🥈', '🥉'];
  (pubState.finishOrder || []).forEach((f, i) => {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-emerald-950/75 border border-emerald-400/30';
    row.innerHTML = `<span class="text-xs font-bold text-white">${medals[i] || `#${f.rank}`} ${f.name}</span><span class="text-[10px] font-black text-emerald-300 uppercase">Finished #${f.rank}</span>`;
    box.appendChild(row);
  });

  if (pubState.loser) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-red-950/75 border border-red-400/35';
    row.innerHTML = `<span class="text-xs font-bold text-white">💀 ${pubState.loser.name}</span><span class="text-[10px] font-black text-red-300 uppercase">Loser (${pubState.loser.cardsLeft} left)</span>`;
    box.appendChild(row);
  }

  const hlWrap = document.getElementById('gameover-highlights-wrap');
  const hlBox = document.getElementById('gameover-highlights');
  hlBox.innerHTML = '';
  const ms = pubState.matchSummary;
  const cards = [];
  if (ms) {
    if (ms.masterBluffer) cards.push({ icon: '🎭', label: 'Master Bluffer', text: `${ms.masterBluffer.name} (${ms.masterBluffer.val})` });
    if (ms.topDetective) cards.push({ icon: '🕵️', label: 'Top Detective', text: `${ms.topDetective.name} (${ms.topDetective.val})` });
    if (ms.biggestPile) cards.push({ icon: '📦', label: 'Biggest Pile', text: `${ms.biggestPile.name} (${ms.biggestPile.val} cards)` });
    if (ms.mostCaught) cards.push({ icon: '🎯', label: 'Most Caught', text: `${ms.mostCaught.name} (${ms.mostCaught.val}×)` });
  }
  if (cards.length > 0) {
    hlWrap.classList.remove('hidden');
    cards.forEach(c => {
      const el = document.createElement('div');
      el.className = 'px-2.5 py-2 rounded-xl bg-slate-900/90 border border-white/10';
      el.innerHTML = `
        <div class="text-[9px] font-bold uppercase tracking-wider text-slate-400">${c.icon} ${c.label}</div>
        <div class="text-[11px] font-black text-amber-300 truncate mt-0.5">${c.text}</div>
      `;
      hlBox.appendChild(el);
    });
  } else {
    hlWrap.classList.add('hidden');
  }

  document.getElementById('btn-play-again').classList.toggle('hidden', !state.isHost);
  document.getElementById('modal-gameover').classList.remove('hidden');
}

export function shareMatchSummary() {
  const s = state.currentPublicState;
  if (!s) return;
  const lines = [`🏆 *Bluff Royal — Match Result* (Room ${s.roomCode})`];
  (s.finishOrder || []).forEach((f, i) => {
    const medal = ['🥇', '🥈', '🥉'][i] || `#${f.rank}`;
    lines.push(`${medal} ${f.name}`);
  });
  if (s.loser) lines.push(`💀 Loser: ${s.loser.name} (${s.loser.cardsLeft} cards left)`);
  const ms = s.matchSummary;
  if (ms) {
    if (ms.masterBluffer) lines.push(`🎭 Master Bluffer: ${ms.masterBluffer.name} (${ms.masterBluffer.val})`);
    if (ms.topDetective) lines.push(`🕵️ Top Detective: ${ms.topDetective.name} (${ms.topDetective.val})`);
    if (ms.biggestPile) lines.push(`📦 Biggest Pile: ${ms.biggestPile.name} (${ms.biggestPile.val} cards)`);
  }
  copyTextToClipboard(lines.join('\n'));
}
