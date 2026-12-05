'use strict';
/*
 * 语音聊天模块：WebRTC mesh（点对点音频）
 * 信令（SDP/ICE）通过服务器现有 HTTP + SSE 通道中转，无需第三方服务。
 * 依赖 app.js 的全局：token, me, toast, api, voiceUsersCache 等。
 */
let voiceOn = false;
let localStream = null;
const pcs = new Map();     // peer -> RTCPeerConnection
const audios = new Map();  // peer -> <audio>
let voiceUsersCache = [];

function vPost(path, body) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ token }, body)),
  }).catch(() => {});
}

function sendSignal(to, data) { return vPost('/api/voice/signal', { to, data }); }
function sendIce(to, candidate) { return vPost('/api/voice/ice', { to, candidate }); }

function closePC(peer) {
  const pc = pcs.get(peer);
  if (pc) { try { pc.close(); } catch (e) { /* noop */ } }
  pcs.delete(peer);
  const a = audios.get(peer);
  if (a) { a.srcObject = null; a.remove(); audios.delete(peer); }
}

function createPC(peer) {
  if (pcs.has(peer)) return pcs.get(peer);
  // 局域网/本机环境用 host 候选即可；如需跨公网可配置 STUN
  const pc = new RTCPeerConnection({ iceServers: [] });
  pcs.set(peer, pc);
  if (localStream) localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
  pc.onicecandidate = (e) => { if (e.candidate) sendIce(peer, e.candidate); };
  pc.oniceconnectionstatechange = () => {
    const st = pc.iceConnectionState;
    if (st === 'failed' || st === 'disconnected') {
      // 短暂延迟后自动重建连接
      setTimeout(() => {
        if (voiceOn && pcs.get(peer) === pc) { closePC(peer); offerTo(peer); }
      }, 2500);
    }
    if (st === 'closed') pcs.delete(peer);
  };
  pc.ontrack = (e) => {
    let a = audios.get(peer);
    if (!a) {
      a = document.createElement('audio');
      a.autoplay = true;
      a.playsInline = true;
      audios.set(peer, a);
      document.body.appendChild(a);
    }
    if (e.streams[0]) a.srcObject = e.streams[0];
    a.play().catch(() => { /* 等待用户手势 */ });
  };
  return pc;
}

// 作为主叫方：向 peer 发起 offer
async function offerTo(peer) {
  try {
    const pc = createPC(peer);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendSignal(peer, { sdp: pc.localDescription });
  } catch (e) { console.warn('voice offer to', peer, e); }
}

async function startVoice() {
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e) {
    toast('无法打开麦克风：' + (e.message || e.name));
    return false;
  }
  voiceOn = true;
  for (const u of voiceUsersCache) if (u !== me) offerTo(u);
  renderVoice();
  return true;
}

function stopVoice() {
  voiceOn = false;
  for (const peer of [...pcs.keys()]) closePC(peer);
  if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  renderVoice();
}

/* ===== 信令事件处理（由 app.js 的 SSE 监听调用） ===== */
async function handleVoiceSignal(from, data) {
  if (!voiceOn || !data || !data.sdp) return;
  try {
    const pc = createPC(from);
    if (data.sdp.type === 'offer') {
      await pc.setRemoteDescription(data.sdp);
      const ans = await pc.createAnswer();
      await pc.setLocalDescription(ans);
      sendSignal(from, { sdp: pc.localDescription });
    } else if (data.sdp.type === 'answer') {
      await pc.setRemoteDescription(data.sdp);
    }
  } catch (e) { console.warn('voice signal from', from, e); }
}

async function handleVoiceIce(from, candidate) {
  const pc = pcs.get(from);
  if (pc && candidate) { try { await pc.addIceCandidate(candidate); } catch (e) { /* noop */ } }
}

function handleVoiceUsers(users) {
  voiceUsersCache = users || [];
  // 清理已离线/已离开语音的对端
  for (const peer of [...pcs.keys()]) {
    if (!voiceUsersCache.includes(peer)) closePC(peer);
  }
  // 我已在语音中 → 主动连接新进入语音的成员
  if (voiceOn) for (const u of voiceUsersCache) if (u !== me && !pcs.has(u)) offerTo(u);
  renderVoice();
}

function renderVoice() {
  const btn = document.getElementById('btnVoice');
  if (!btn) return;
  btn.textContent = voiceOn ? '🔇 离开语音' : '🎤 加入语音';
  btn.classList.toggle('on', voiceOn);
  const list = document.getElementById('voiceList');
  const hint = document.getElementById('voiceHint');
  list.innerHTML = '';
  const others = voiceUsersCache.filter(u => u !== me);
  if (voiceOn) {
    const mine = document.createElement('span');
    mine.className = 'vchip you';
    mine.textContent = '🎤 我';
    list.appendChild(mine);
  }
  for (const u of others) {
    const s = document.createElement('span');
    s.className = 'vchip';
    s.textContent = '🎤 ' + u;
    list.appendChild(s);
  }
  if (list.children.length === 0) {
    const s = document.createElement('span');
    s.className = 'vchip none';
    s.textContent = '当前无人语音';
    list.appendChild(s);
  }
  if (hint) {
    hint.textContent = voiceOn
      ? (others.length ? others.length + ' 位网友在语音中' : '等待网友加入语音…')
      : '点击加入，与在线网友实时语音';
  }
  // 同步在线用户列表里的语音标记
  if (typeof renderUsers === 'function') renderUsers();
}

/* ===== 按钮 ===== */
document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('btnVoice');
  if (!btn) return;
  btn.onclick = async () => {
    if (!voiceOn) {
      const ok = await startVoice();
      if (ok) await vPost('/api/voice/join', {});
    } else {
      stopVoice();
      await vPost('/api/voice/leave', {});
    }
  };
});
