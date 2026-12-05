'use strict';
// 积分系统端到端测试：PvP 完整对局至将死，验证战绩结算与持久化
const XQ = require('./engine.js');
const B = 'http://127.0.0.1:3210';
const j = async (p, b) => {
  const r = await fetch(B + p, { method: b ? 'POST' : 'GET', headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};

(async () => {
  const u = (Date.now() % 90000) + 1000;
  // 探针账号持有角色 -> 转交给 S1
  const probe = await j('/api/login', { username: '状态探针947', password: 'test123' });
  const S1 = await j('/api/register', { username: '积分红' + u, password: 'test123' });
  const S2 = await j('/api/register', { username: '积分黑' + u, password: 'test123' });
  console.log('S1:', S1.d.username, '| S2:', S2.d.username);
  // SSE 连接（用于捕获 stats 广播）
  let s1StatsEvents = 0;
  const ac1 = new AbortController();
  (async () => {
    try {
      const res = await fetch(B + '/api/events?token=' + S1.d.token, { signal: ac1.signal });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value);
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const msg = buf.slice(0, i); buf = buf.slice(i + 2);
          if (msg.includes('event: stats')) s1StatsEvents++;
        }
      }
    } catch (e) { /* aborted */ }
  })();
  // S2 也连 SSE（在线人数 >= 2 才能请战）
  const ac2 = new AbortController();
  fetch(B + '/api/events?token=' + S2.d.token, { signal: ac2.signal }).catch(() => {});
  await new Promise(r => setTimeout(r, 800));
  // 角色转交 S1
  let res = await j('/api/transfer', { token: probe.d.token, to: S1.d.username });
  console.log('转交角色给S1:', res.s, res.d.error || 'ok');
  // S2 请战
  res = await j('/api/pvp/challenge', { token: S2.d.token });
  console.log('S2请战:', res.s, res.d.error || 'ok');
  let st = await j('/api/state?token=' + S1.d.token);
  console.log('模式:', st.d.mode, '红:', st.d.player, '黑:', st.d.blackPlayer);

  // 完整对局：红=引擎(深度3)，黑=随机
  let board = st.d.board;
  let turn = st.d.turn;
  let ply = 0, over = false;
  const t0 = Date.now();
  while (ply < 150 && !over) {
    if (turn === 'red') {
      const m = XQ.bestMove(board, 'red', 3);
      if (!m) break;
      res = await j('/api/move', { token: S1.d.token, from: m.from, to: m.to });
      if (res.s !== 200) { console.log('红走棋失败', res.s, res.d.error); break; }
      XQ.apply(board, m);
    } else {
      const moves = XQ.legalMoves(board, 'black');
      if (!moves.length) break;
      const m = moves[Math.floor(Math.random() * moves.length)];
      res = await j('/api/move', { token: S2.d.token, from: m.from, to: m.to });
      if (res.s !== 200) { console.log('黑走棋失败', res.s, res.d.error); break; }
      XQ.apply(board, m);
    }
    ply++;
    const st2 = await j('/api/state?token=' + S1.d.token);
    board = st2.d.board; turn = st2.d.turn;
    if (st2.d.gameOver) { over = true; console.log('对局结束:', st2.d.result, '共', ply, '手', (Date.now() - t0) + 'ms'); }
  }
  if (!over) console.log('150手未终局（意外）');

  // 验证战绩
  st = await j('/api/state?token=' + S1.d.token);
  console.log('S1 战绩:', JSON.stringify(st.d.stats[S1.d.username]));
  console.log('S2 战绩:', JSON.stringify(st.d.stats[S2.d.username]));
  await new Promise(r => setTimeout(r, 800));
  console.log('S1 收到 stats 广播次数:', s1StatsEvents, '(应>=1)');
  ac1.abort();
  console.log('STATS TEST DONE');
})();
