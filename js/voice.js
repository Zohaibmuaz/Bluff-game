/* ============================================================
   UPGRADED ZERO-ECHO VOICE CHAT ENGINE
   - Listen-Only by default when in an online room (hear others even with mic OFF!)
   - Instant Mic ON/OFF using RTCRtpSender.replaceTrack (zero renegotiation glitches)
   - Dedicated VAD AudioContext (never connected to speakers -> zero echo/ghost audio)
   - Per-Player Mute & Volume Slider support
============================================================ */
import { TOPIC_PREFIX, state, showToast } from './state.js';

const ICE_SERVERS = {
  iceCandidatePoolSize: 4,
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    {
      urls: 'turn:openrelay.metered.ca:80',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    },
    {
      urls: 'turn:openrelay.metered.ca:443',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    }
  ]
};

let voiceRoomActive = false;
let micEnabled = false;
let localMicStream = null;
let vadCtx = null;
let localVad = null;
let vadTimer = null;
let meshHealTimer = null;
let audioUnlockBound = false;

// peerId -> { pc, audioEl, sender, pendingCandidates, vad, lastSpokeTs }
const peers = new Map();
const peerMicOn = new Set();        // peers who currently have their mic ON
const peersInVoice = new Set();     // peers connected to voice room (listen or mic)
const speakingPeers = new Map();    // peerId -> timestamp last spoke
const mutedByMe = new Set();        // peerIds muted locally by me
const peerVolumes = new Map();      // peerId -> 0..1

function getVadCtx() {
  if (!vadCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) vadCtx = new Ctx();
  }
  if (vadCtx && vadCtx.state === 'suspended') {
    vadCtx.resume().catch(() => {});
  }
  return vadCtx;
}

function createAnalyser(stream) {
  try {
    const ctx = getVadCtx();
    if (!ctx) return null;
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    // IMPORTANT: Never connect analyser to ctx.destination -> prevents echo/ghost audio!
    src.connect(analyser);
    return { src, analyser, data: new Uint8Array(analyser.fftSize) };
  } catch (e) {
    return null;
  }
}

function getRmsLevel(vadObj) {
  if (!vadObj) return 0;
  vadObj.analyser.getByteTimeDomainData(vadObj.data);
  let sum = 0;
  for (let i = 0; i < vadObj.data.length; i++) {
    const v = (vadObj.data[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / vadObj.data.length);
}

function publishVoice(payload, qos = 1) {
  if (state.mqttClient && state.mqttClient.connected && state.currentRoom) {
    state.mqttClient.publish(`${TOPIC_PREFIX}/${state.currentRoom}/voice`, JSON.stringify(payload), { qos });
  }
}

export function resumeAllPeerAudio() {
  peers.forEach(p => {
    if (p.audioEl && p.audioEl.paused) {
      p.audioEl.play().catch(() => {});
    }
  });
}

function isPeerHealthy(peerId) {
  const p = peers.get(peerId);
  if (!p || !p.pc) return false;
  const st = p.pc.connectionState;
  return st === 'new' || st === 'connecting' || st === 'connected';
}

export function isMicOn() {
  return micEnabled;
}

export function isPeerMutedByMe(peerId) {
  return mutedByMe.has(peerId);
}

export function getPeerVolume(peerId) {
  return peerVolumes.has(peerId) ? peerVolumes.get(peerId) : 1;
}

export function setPeerMuted(peerId, muted) {
  if (muted) mutedByMe.add(peerId);
  else mutedByMe.delete(peerId);
  const p = peers.get(peerId);
  if (p && p.audioEl) {
    p.audioEl.muted = muted;
  }
  refreshVoiceBadges();
}

export function setPeerVolume(peerId, vol) {
  const clamped = Math.max(0, Math.min(1, Number(vol)));
  peerVolumes.set(peerId, clamped);
  const p = peers.get(peerId);
  if (p && p.audioEl) {
    p.audioEl.volume = clamped;
  }
}

export function joinVoiceRoom() {
  if (!state.mqttClient || !state.mqttClient.connected || !state.currentRoom) return;
  voiceRoomActive = true;
  peersInVoice.add(state.myId);
  startVadLoop();
  updateMicButtonsUI();
  publishVoice({ type: 'voice-join', from: state.myId, micOn: micEnabled }, 1);

  if (!audioUnlockBound) {
    audioUnlockBound = true;
    document.addEventListener('pointerdown', resumeAllPeerAudio, { passive: true });
  }

  clearInterval(meshHealTimer);
  meshHealTimer = setInterval(() => {
    if (!voiceRoomActive || !state.mqttClient || !state.mqttClient.connected) return;
    publishVoice({ type: 'voice-ping', from: state.myId, micOn: micEnabled }, 0);
  }, 6000);
}

export function leaveVoiceRoom(notify = true) {
  if (notify && voiceRoomActive) {
    publishVoice({ type: 'voice-leave', from: state.myId }, 1);
  }
  clearInterval(vadTimer);
  vadTimer = null;
  clearInterval(meshHealTimer);
  meshHealTimer = null;

  if (localVad && localVad.src) {
    try { localVad.src.disconnect(); } catch (e) {}
  }
  localVad = null;

  if (localMicStream) {
    localMicStream.getTracks().forEach(t => t.stop());
    localMicStream = null;
  }

  Array.from(peers.keys()).forEach(closePeer);
  voiceRoomActive = false;
  micEnabled = false;
  peersInVoice.clear();
  peerMicOn.clear();
  speakingPeers.clear();
  updateMicButtonsUI();
}

export async function toggleMic() {
  if (!state.mqttClient || !state.mqttClient.connected) {
    showToast('Online room required for Voice Chat.', 'error');
    return;
  }
  if (!voiceRoomActive) {
    joinVoiceRoom();
  }

  if (!micEnabled) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Mic requires HTTPS or localhost.', 'error');
      return;
    }
    try {
      if (!localMicStream) {
        localMicStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1
          }
        });
        localVad = createAnalyser(localMicStream);
      }
      const track = localMicStream.getAudioTracks()[0];
      if (track) track.enabled = true;

      for (const [, p] of peers) {
        if (p.sender && track) {
          await p.sender.replaceTrack(track).catch(() => {});
        }
      }

      micEnabled = true;
      peerMicOn.add(state.myId);
      publishVoice({ type: 'voice-mic', from: state.myId, micOn: true });
      showToast('Mic ON — Everyone can hear you', 'success');
    } catch (err) {
      showToast('Microphone permission denied.', 'error');
      return;
    }
  } else {
    if (localMicStream) {
      localMicStream.getAudioTracks().forEach(t => { t.enabled = false; });
    }
    for (const [, p] of peers) {
      if (p.sender) {
        await p.sender.replaceTrack(null).catch(() => {});
      }
    }
    micEnabled = false;
    peerMicOn.delete(state.myId);
    speakingPeers.delete(state.myId);
    publishVoice({ type: 'voice-mic', from: state.myId, micOn: false });
    showToast('Mic OFF (You can still hear others)', 'info');
  }

  updateMicButtonsUI();
}

function startVadLoop() {
  clearInterval(vadTimer);
  vadTimer = setInterval(() => {
    const now = Date.now();
    let changed = false;

    // Local mic VAD
    if (micEnabled && localVad) {
      const rms = getRmsLevel(localVad);
      if (rms > 0.025) {
        if (!speakingPeers.has(state.myId)) changed = true;
        speakingPeers.set(state.myId, now);
      } else if (speakingPeers.has(state.myId) && now - speakingPeers.get(state.myId) > 350) {
        speakingPeers.delete(state.myId);
        changed = true;
      }
    } else if (speakingPeers.has(state.myId)) {
      speakingPeers.delete(state.myId);
      changed = true;
    }

    // Remote peers VAD
    peers.forEach((p, peerId) => {
      if (p.vad && peerMicOn.has(peerId) && !mutedByMe.has(peerId)) {
        const rms = getRmsLevel(p.vad);
        if (rms > 0.02) {
          if (!speakingPeers.has(peerId)) changed = true;
          speakingPeers.set(peerId, now);
        } else if (speakingPeers.has(peerId) && now - speakingPeers.get(peerId) > 350) {
          speakingPeers.delete(peerId);
          changed = true;
        }
      } else if (speakingPeers.has(peerId)) {
        speakingPeers.delete(peerId);
        changed = true;
      }
    });

    if (changed) refreshVoiceBadges();
  }, 120);
}

export function updateMicButtonsUI() {
  const lobbyBtn = document.getElementById('btn-lobby-voice');
  const gameBtn = document.getElementById('btn-game-voice');

  if (lobbyBtn) {
    if (micEnabled) {
      lobbyBtn.className = 'px-2.5 py-1.5 rounded-full bg-emerald-500/20 border border-emerald-400/55 text-[11px] font-bold text-emerald-300 active:scale-95 transition flex items-center gap-1';
      lobbyBtn.innerHTML = '<span>🎙️</span><span>Mic ON</span>';
    } else {
      lobbyBtn.className = 'px-2.5 py-1.5 rounded-full glass-pill text-[11px] font-bold text-slate-200 active:scale-95 transition flex items-center gap-1';
      lobbyBtn.innerHTML = '<span>🔇</span><span>Mic OFF</span>';
    }
  }

  if (gameBtn) {
    if (micEnabled) {
      gameBtn.className = 'h-7 px-2.5 rounded-full bg-emerald-500/25 border border-emerald-400/60 text-[11px] font-bold text-emerald-200 flex items-center gap-1 active:scale-90 transition ring-2 ring-emerald-400/30';
      gameBtn.innerHTML = '<span>🎙️</span><span class="hidden sm:inline">ON</span>';
      gameBtn.title = 'Mic ON (Tap to Mute)';
    } else {
      gameBtn.className = 'h-7 px-2.5 rounded-full bg-white/5 border border-white/10 text-[11px] font-bold text-slate-300 flex items-center gap-1 active:scale-90 transition';
      gameBtn.innerHTML = '<span>🔇</span><span class="hidden sm:inline">OFF</span>';
      gameBtn.title = 'Mic OFF (Listening — Tap to Speak)';
    }
  }

  refreshVoiceBadges();
}

export function refreshVoiceBadges() {
  const now = Date.now();
  document.querySelectorAll('[data-voice-id]').forEach(el => {
    const pid = el.getAttribute('data-voice-id');
    if (pid.startsWith('BOT_')) {
      el.classList.add('hidden');
      return;
    }
    const isMe = pid === state.myId;
    const locallyMuted = !isMe && mutedByMe.has(pid);
    const hasMicOn = isMe ? micEnabled : peerMicOn.has(pid);
    const isSpeaking = !locallyMuted && hasMicOn && speakingPeers.has(pid) && (now - speakingPeers.get(pid) < 450);

    el.classList.remove('hidden');
    if (locallyMuted) {
      el.textContent = '🔕';
      el.title = 'Muted by you';
      el.className = 'text-[10px] text-red-400';
    } else if (isSpeaking) {
      el.textContent = '🎙️';
      el.title = 'Speaking';
      el.className = 'text-[10px] text-emerald-400 animate-pulse';
    } else if (hasMicOn) {
      el.textContent = '🎙️';
      el.title = 'Mic ON';
      el.className = 'text-[10px] text-emerald-300/75';
    } else {
      el.textContent = '🔇';
      el.title = 'Mic OFF (Listening)';
      el.className = 'text-[10px] text-slate-400/70';
    }
  });

  document.querySelectorAll('[data-voice-chip]').forEach(chip => {
    const pid = chip.getAttribute('data-voice-chip');
    const isMe = pid === state.myId;
    const locallyMuted = !isMe && mutedByMe.has(pid);
    const hasMicOn = isMe ? micEnabled : peerMicOn.has(pid);
    const isSpeaking = !locallyMuted && hasMicOn && speakingPeers.has(pid) && (now - speakingPeers.get(pid) < 450);
    chip.classList.toggle('speaking-glow', isSpeaking);
  });
}

function closePeer(peerId) {
  const p = peers.get(peerId);
  if (!p) return;
  try { p.pc.close(); } catch (e) {}
  if (p.vad && p.vad.src) {
    try { p.vad.src.disconnect(); } catch (e) {}
  }
  if (p.audioEl) {
    p.audioEl.srcObject = null;
    p.audioEl.remove();
  }
  peers.delete(peerId);
  speakingPeers.delete(peerId);
}

function createPeerConnection(peerId, isInitiator) {
  closePeer(peerId);
  const pc = new RTCPeerConnection(ICE_SERVERS);
  const peerObj = { pc, audioEl: null, sender: null, pendingCandidates: [], vad: null };
  peers.set(peerId, peerObj);

  const track = (micEnabled && localMicStream) ? localMicStream.getAudioTracks()[0] : null;
  if (isInitiator) {
    const transceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    peerObj.sender = transceiver.sender;
    if (track) transceiver.sender.replaceTrack(track).catch(() => {});
  }

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      publishVoice({ type: 'voice-ice', from: state.myId, targetId: peerId, candidate: e.candidate }, 0);
    }
  };

  pc.ontrack = (e) => {
    const stream = e.streams[0] || new MediaStream([e.track]);
    let audioEl = document.getElementById(`voice-audio-${peerId}`);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.id = `voice-audio-${peerId}`;
      audioEl.autoplay = true;
      audioEl.playsInline = true;
      document.getElementById('voice-audio-container').appendChild(audioEl);
    }
    audioEl.muted = mutedByMe.has(peerId);
    audioEl.volume = getPeerVolume(peerId);
    audioEl.srcObject = stream;
    audioEl.play().catch(() => {});
    peerObj.audioEl = audioEl;

    if (!peerObj.vad) {
      peerObj.vad = createAnalyser(stream);
    }
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      closePeer(peerId);
    }
  };

  if (isInitiator) {
    pc.createOffer()
      .then(offer => pc.setLocalDescription(offer))
      .then(() => {
        publishVoice({ type: 'voice-offer', from: state.myId, targetId: peerId, sdp: pc.localDescription });
      })
      .catch(() => {});
  }

  return peerObj;
}

export async function handleVoiceSignal(data) {
  if (!data || !data.from || data.from === state.myId) return;
  const from = data.from;

  if (data.type === 'voice-join' || data.type === 'voice-ping') {
    peersInVoice.add(from);
    if (data.micOn) peerMicOn.add(from);
    else peerMicOn.delete(from);
    refreshVoiceBadges();

    if (!voiceRoomActive) return;
    if (!isPeerHealthy(from)) {
      if (state.myId < from) {
        createPeerConnection(from, true);
      } else {
        publishVoice({ type: 'voice-here', from: state.myId, targetId: from, micOn: micEnabled }, 1);
      }
    }
  } else if (data.type === 'voice-here' && data.targetId === state.myId) {
    peersInVoice.add(from);
    if (data.micOn) peerMicOn.add(from);
    else peerMicOn.delete(from);
    refreshVoiceBadges();

    if (voiceRoomActive && state.myId < from && !isPeerHealthy(from)) {
      createPeerConnection(from, true);
    }
  } else if (data.type === 'voice-offer' && data.targetId === state.myId) {
    if (!voiceRoomActive) return;
    peersInVoice.add(from);
    const peerObj = createPeerConnection(from, false);
    try {
      await peerObj.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      const audioTransceiver = peerObj.pc.getTransceivers().find(t => t.receiver?.track?.kind === 'audio' || t.sender);
      if (audioTransceiver) {
        audioTransceiver.direction = 'sendrecv';
        peerObj.sender = audioTransceiver.sender;
        const track = (micEnabled && localMicStream) ? localMicStream.getAudioTracks()[0] : null;
        if (track) await peerObj.sender.replaceTrack(track).catch(() => {});
      }
      for (const cand of peerObj.pendingCandidates) {
        await peerObj.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
      peerObj.pendingCandidates = [];
      const answer = await peerObj.pc.createAnswer();
      await peerObj.pc.setLocalDescription(answer);
      publishVoice({ type: 'voice-answer', from: state.myId, targetId: from, sdp: peerObj.pc.localDescription });
    } catch (err) {}
  } else if (data.type === 'voice-answer' && data.targetId === state.myId) {
    const peerObj = peers.get(from);
    if (!peerObj) return;
    try {
      await peerObj.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      for (const cand of peerObj.pendingCandidates) {
        await peerObj.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
      peerObj.pendingCandidates = [];
    } catch (err) {}
  } else if (data.type === 'voice-ice' && data.targetId === state.myId) {
    const peerObj = peers.get(from);
    if (!peerObj || !data.candidate) return;
    if (peerObj.pc.remoteDescription) {
      peerObj.pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {});
    } else {
      peerObj.pendingCandidates.push(data.candidate);
    }
  } else if (data.type === 'voice-mic') {
    if (data.micOn) peerMicOn.add(from);
    else {
      peerMicOn.delete(from);
      speakingPeers.delete(from);
    }
    refreshVoiceBadges();
  } else if (data.type === 'voice-leave') {
    peersInVoice.delete(from);
    peerMicOn.delete(from);
    closePeer(from);
    refreshVoiceBadges();
  }
}
