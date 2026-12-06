/* ============================================================
   NON-OVERLAPPING RESPONSIVE CARD HAND & DECLARE SHEET
============================================================ */
import { RANKS, RANK_NAMES, SUITS, state, showToast } from './state.js';
import { playSound } from './sound.js';
import { sendToHost } from './network.js';

let lastCardTapId = null;
let lastCardTapTs = 0;
const DOUBLE_TAP_MS = 320;

export function createCardElement(card, extraClass = '', badgeText = null) {
  const el = document.createElement('div');
  const colorCls = card.color === 'red' ? 'card-red' : 'card-black';
  el.className = `playing-card ${colorCls} ${extraClass}`;
  el.innerHTML = `
    <div class="flex flex-col items-start leading-none">
      <span class="text-[13px] sm:text-[15px] font-black tracking-tighter">${card.rank}</span>
      <span class="text-[10px] sm:text-[11px] -mt-0.5">${card.suit}</span>
    </div>
    <div class="text-xl sm:text-2xl text-center leading-none">${card.suit}</div>
    <div class="flex flex-col items-end leading-none rotate-180">
      <span class="text-xs sm:text-sm font-black tracking-tighter">${card.rank}</span>
      <span class="text-[10px] sm:text-[11px] -mt-0.5">${card.suit}</span>
    </div>
  `;
  if (badgeText !== null) {
    const b = document.createElement('div');
    b.className = 'sel-badge';
    b.textContent = badgeText;
    el.appendChild(b);
  }
  return el;
}

function getSortedHand() {
  const copy = [...state.myHand];
  if (state.sortMode === 'rank') {
    copy.sort((a, b) => {
      const rDiff = RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank);
      if (rDiff !== 0) return rDiff;
      return SUITS.findIndex(s => s.sym === a.suit) - SUITS.findIndex(s => s.sym === b.suit);
    });
  } else {
    copy.sort((a, b) => {
      const sDiff = SUITS.findIndex(s => s.sym === a.suit) - SUITS.findIndex(s => s.sym === b.suit);
      if (sDiff !== 0) return sDiff;
      return RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank);
    });
  }
  return copy;
}

export function shakeHandArea() {
  const tray = document.getElementById('hand-tray-wrapper');
  if (!tray) return;
  tray.classList.remove('shake-anim');
  void tray.offsetWidth;
  tray.classList.add('shake-anim');
}

export function renderHand(onActionBarRefresh) {
  const container = document.getElementById('player-hand-container');
  const sorted = getSortedHand();

  document.getElementById('my-card-count-badge').textContent = `${sorted.length} Card${sorted.length === 1 ? '' : 's'}`;
  document.getElementById('selected-count').textContent = state.selectedCardIds.length;
  document.getElementById('btn-sort-toggle').textContent = state.sortMode === 'rank' ? 'Sort: Rank' : 'Sort: Suit';

  const clearBtn = document.getElementById('btn-clear-sel');
  if (clearBtn) clearBtn.classList.toggle('hidden', state.selectedCardIds.length === 0);

  container.innerHTML = '';
  if (sorted.length === 0) {
    container.innerHTML = '<div class="w-full text-center text-xs text-emerald-300/75 font-semibold py-5">Your hand is empty!</div>';
    return;
  }

  let prevRank = null;
  sorted.forEach(card => {
    const selIndex = state.selectedCardIds.indexOf(card.id);
    const isSel = selIndex !== -1;
    const rankGapCls = (state.sortMode === 'rank' && prevRank !== null && prevRank !== card.rank) ? 'ml-1.5' : '';
    prevRank = card.rank;
    const extraCls = [isSel ? 'selected' : '', rankGapCls].filter(Boolean).join(' ');
    const el = createCardElement(card, extraCls, isSel ? String(selIndex + 1) : null);
    el.addEventListener('click', () => {
      playSound('tap');
      const now = Date.now();
      const isFastDouble = lastCardTapId === card.id && (now - lastCardTapTs) < DOUBLE_TAP_MS;

      if (isFastDouble) {
        lastCardTapId = null;
        lastCardTapTs = 0;
        const sameRankIds = state.myHand.filter(c => c.rank === card.rank).map(c => c.id);
        sameRankIds.forEach(id => {
          if (!state.selectedCardIds.includes(id)) state.selectedCardIds.push(id);
        });
      } else {
        lastCardTapId = card.id;
        lastCardTapTs = now;
        if (isSel) {
          state.selectedCardIds = state.selectedCardIds.filter(id => id !== card.id);
        } else {
          state.selectedCardIds.push(card.id);
        }
      }
      renderHand(onActionBarRefresh);
      if (onActionBarRefresh) onActionBarRefresh();
    });
    container.appendChild(el);
  });
}

export function openDeclareSheet(onRefresh) {
  const selectedCards = state.myHand.filter(c => state.selectedCardIds.includes(c.id));
  if (selectedCards.length === 0) return;
  state.pendingDeclaredRank = selectedCards[0].rank;
  renderDeclareSheetContent(onRefresh);
  document.getElementById('sheet-declare-backdrop').classList.remove('hidden');
}

export function closeDeclareSheet() {
  document.getElementById('sheet-declare-backdrop').classList.add('hidden');
}

export function renderDeclareSheetContent(onRefresh) {
  const selectedCards = state.selectedCardIds
    .map(id => state.myHand.find(c => c.id === id))
    .filter(Boolean);

  const minNeeded = state.myHand.length >= 2 ? 2 : 1;
  if (selectedCards.length < minNeeded) {
    closeDeclareSheet();
    showToast(`Need at least ${minNeeded} cards selected.`, 'info');
    return;
  }

  const miniBox = document.getElementById('declare-mini-cards');
  miniBox.innerHTML = '';
  selectedCards.forEach(c => {
    const chip = document.createElement('div');
    chip.className = `mini-card ${c.color === 'red' ? 'card-red' : 'card-black'}`;
    chip.innerHTML = `<span>${c.rank}${c.suit}</span>`;
    const rem = document.createElement('button');
    rem.type = 'button';
    rem.className = 'mini-card-remove';
    rem.textContent = '×';
    rem.addEventListener('click', () => {
      playSound('tap');
      state.selectedCardIds = state.selectedCardIds.filter(id => id !== c.id);
      renderHand(onRefresh);
      if (onRefresh) onRefresh();
      renderDeclareSheetContent(onRefresh);
    });
    chip.appendChild(rem);
    miniBox.appendChild(chip);
  });

  const grid = document.getElementById('declare-rank-grid');
  grid.innerHTML = '';
  RANKS.forEach(r => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isSel = r === state.pendingDeclaredRank;
    btn.className = `py-2 rounded-xl text-xs font-black border transition active:scale-95 ${
      isSel
        ? 'bg-amber-400 text-slate-950 border-amber-300 shadow-lg'
        : 'bg-slate-800/90 text-slate-200 border-white/10'
    }`;
    btn.textContent = r;
    btn.addEventListener('click', () => {
      playSound('tap');
      state.pendingDeclaredRank = r;
      renderDeclareSheetContent(onRefresh);
    });
    grid.appendChild(btn);
  });

  document.getElementById('declare-summary-text').textContent =
    `Claiming ${selectedCards.length} × ${RANK_NAMES[state.pendingDeclaredRank]}`;
}

export function confirmDeclarePlay() {
  const minNeeded = state.myHand.length >= 2 ? 2 : 1;
  if (state.selectedCardIds.length < minNeeded) {
    playSound('error');
    showToast(`Select at least ${minNeeded} cards!`, 'error');
    return;
  }
  playSound('throw');
  sendToHost({
    type: 'PLAY_CARDS',
    playerId: state.myId,
    cardIds: [...state.selectedCardIds],
    declaredRank: state.pendingDeclaredRank
  });
  state.selectedCardIds = [];
  closeDeclareSheet();
}
