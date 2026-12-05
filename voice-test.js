'use strict';
// 语音信令中转测试：A、B 两用户 SSE 连接，A 发信令给 B，验证 B 收到
const BASE = 'http://127.0.0.1:3210';
const j = async (p, b) => {
  const r = await fetch(BASE + p, { method: b ? 'POST' : 'GET', headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};

async function openSSE(token, label, events) {
  const ac = new AbortController();
  const res = await fetch(BASE + '/api/events?token=' + token, { signal: ac.signal });
  (async () => {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value);
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const msg = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const em = msg.match(/event: (\S+)/);
        const dm = msg.match(/data: (.*)/s);
        if (em && dm) events.push({ type: em[1], data: JSON.parse(dm[1]) });
      }
    }
  })().catch(() => {});
  return ac;
}

(async () => {
  const u = Date.now() % 100000;
  const A = '语音甲' + u, B = '语音乙' + u;
  const ra = await j('/api/register', { username: A, password: 'test123' });
  const rb = await j('/api/register', { username: B, password: 'test123' });
  console.log('register:', ra.status, rb.status);

  const evA = [], evB = [];
  const acA = await openSSE(ra.d.token, 'A', evA);
  const acB = await openSSE(rb.d.token, 'B', evB);
  await new Promise(r => setTimeout(r, 400));
  console.log('A hello:', evA.some(e => e.type === 'hello'), '| voice in hello:', JSON.stringify((evA.find(e => e.type === 'hello') || {}).d?.voice));

  // 双方加入语音
  console.log('A join:', (await j('/api/voice/join', { token: ra.d.token })).status);
  console.log('B join:', (await j('/api/voice/leave', { token: rb.d.token })).status, '(B 先 leave 测试)');
  console.log('B join:', (await j('/api/voice/join', { token: rb.d.token })).status);
  await new Promise(r => setTimeout(r, 400));
  const voiceEvts = evA.filter(e => e.type === 'voice').map(e => e.data.users);
  console.log('A 收到的 voice 广播:', JSON.stringify(voiceEvts));

  // A 发 SDP offer 信令给 B
  const offer = { sdp: { type: 'offer', sdp: 'v=0 TEST OFFER' } };
  console.log('A->B signal:', (await j('/api/voice/signal', { token: ra.d.token, to: B, data: offer })).status);
  // A 发 ICE
  console.log('A->B ice:', (await j('/api/voice/ice', { token: ra.d.token, to: B, candidate: { candidate: 'candidate:1 TEST', sdpMid: '0' } })).status);
  // 发给不在线用户
  console.log('signal to offline (expect 404):', (await j('/api/voice/signal', { token: ra.d.token, to: '不存在的人xyz', data: offer })).status);
  await new Promise(r => setTimeout(r, 500));

  const sig = evB.filter(e => e.type === 'voice-signal');
  const ice = evB.filter(e => e.type === 'voice-ice');
  console.log('B 收到 voice-signal:', sig.length, JSON.stringify(sig[0] ? { from: sig[0].data.from, sdpType: sig[0].data.data.sdp.type } : null));
  console.log('B 收到 voice-ice:', ice.length, JSON.stringify(ice[0] ? { from: ice[0].data.from } : null));

  // B 回复 answer 给 A
  await j('/api/voice/signal', { token: rb.d.token, to: A, data: { sdp: { type: 'answer', sdp: 'v=0 TEST ANSWER' } } });
  await new Promise(r => setTimeout(r, 500));
  const sigA = evA.filter(e => e.type === 'voice-signal');
  console.log('A 收到 answer:', sigA.length, sigA[0] ? 'from ' + sigA[0].data.from : '');

  // B 离开语音 → 广播
  await j('/api/voice/leave', { token: rb.d.token });
  await new Promise(r => setTimeout(r, 400));
  console.log('A 最终 voice 广播:', JSON.stringify(evA.filter(e => e.type === 'voice').map(e => e.data.users)));

  acA.abort(); acB.abort();
  console.log('VOICE TEST DONE');
})();
