'use strict';
// 端到端 API 测试
const BASE = 'http://127.0.0.1:3210';
const j = async (path, body, method) => {
  const r = await fetch(BASE + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let d = {}; try { d = await r.json(); } catch (e) {}
  return { status: r.status, d };
};
(async () => {
  const uniq = Date.now() % 100000;
  const u1 = '玩家甲' + uniq, u2 = '观众乙' + uniq;
  let r = await j('/api/register', { username: u1, password: '123456' });
  console.log('register1:', r.status, JSON.stringify(r.d));
  const t1 = r.d.token;
  r = await j('/api/register', { username: u2, password: '123456' });
  console.log('register2:', r.status);
  const t2 = r.d.token;

  r = await j('/api/state?token=' + t1);
  console.log('state: player=' + r.d.player + ' turn=' + r.d.turn + ' users=' + r.d.users.join(','));
  console.assert(r.d.player === u1, '第一个登录者应获得对弈角色');

  // SSE 连接（观众乙）
  const ac = new AbortController();
  const sseRes = await fetch(BASE + '/api/events?token=' + t2, { signal: ac.signal });
  console.log('SSE status:', sseRes.status, sseRes.headers.get('content-type'));

  r = await j('/api/chat', { token: t2, text: '大家好，我来观战了！' });
  console.log('chat:', r.status);

  // 观众乙尝试走棋 → 应 403
  r = await j('/api/move', { token: t2, from: [6, 0], to: [5, 0] });
  console.log('viewer move (expect 403):', r.status, r.d.error);

  // 玩家甲走炮二平五 (7,1)->(7,4)
  r = await j('/api/move', { token: t1, from: [7, 1], to: [7, 4] });
  console.log('red move:', r.status);
  // 非法走法
  r = await j('/api/move', { token: t1, from: [9, 0], to: [5, 0] });
  console.log('illegal move (expect 400):', r.status, r.d.error);
  // 等待电脑应招
  await new Promise(res => setTimeout(res, 2500));
  r = await j('/api/state?token=' + t1);
  console.log('after AI: turn=' + r.d.turn + ' moveCount=' + r.d.moveCount);
  console.log('row7:', r.d.board[7].join(''));
  console.log('row0:', r.d.board[0].join(''));

  // 转交角色：玩家甲 -> 观众乙
  r = await j('/api/transfer', { token: t1, to: u2 });
  console.log('transfer (expect 400, 观众乙无SSE?):', r.status, r.d.error || 'ok');

  ac.abort();
  await new Promise(res => setTimeout(res, 300));
  r = await j('/api/transfer', { token: t1, to: u2 });
  console.log('transfer after SSE close (expect 400):', r.status, r.d.error);

  // 新对局
  r = await j('/api/newgame', { token: t1 });
  console.log('newgame:', r.status);
  r = await j('/api/state?token=' + t1);
  console.log('reset: turn=' + r.d.turn + ' moveCount=' + r.d.moveCount + ' gameOver=' + r.d.gameOver);

  // 首页
  const h = await fetch(BASE + '/');
  console.log('index:', h.status, (await h.text()).length, 'bytes');
  const e = await fetch(BASE + '/engine.js');
  console.log('engine.js:', e.status);
  console.log('API TEST DONE');
})();
