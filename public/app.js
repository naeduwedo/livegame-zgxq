'use strict';
/* 直播间前端逻辑：登录、SSE 实时同步、棋盘交互、聊天、角色转交 */
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('xq_token') || '';
let me = '';
let S = null;          // 服务器状态快照
let sel = null;        // 选中的棋子 [r,c]
let targets = [];      // 选中棋子的合法落点 [[r,c],...]
let es = null;
let authMode = 'login';

const PIECE_CHAR = {
  k: '將', a: '士', b: '象', n: '馬', r: '車', c: '砲', p: '卒',
  K: '帥', A: '仕', B: '相', N: '馬', R: '車', C: '炮', P: '兵',
};

/* 用户名 + 战绩标识：clark-3-5（3胜5局） */
function fmtName(u) {
  const st = (S && S.stats || {})[u];
  return st ? u + '-' + st.wins + '-' + st.games : u;
}
function renderMeName() {
  if (me) $('meName').textContent = '👤 ' + fmtName(me);
}

async function api(path, body, method) {
  const r = await fetch(path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = {};
  try { j = await r.json(); } catch (e) { /* noop */ }
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), 2800);
}

/* ================= 登录 / 注册 ================= */
function setAuth(m) {
  authMode = m;
  $('tabLogin').classList.toggle('on', m === 'login');
  $('tabReg').classList.toggle('on', m === 'register');
  $('btnAuth').textContent = m === 'login' ? '登录' : '注册';
  $('authMsg').textContent = '';
}
$('tabLogin').onclick = () => setAuth('login');
$('tabReg').onclick = () => setAuth('register');
$('btnAuth').onclick = async () => {
  try {
    const body = { username: $('au').value.trim(), password: $('ap').value };
    const j = await api(authMode === 'login' ? '/api/login' : '/api/register', body);
    token = j.token; me = j.username;
    localStorage.setItem('xq_token', token);
    enterApp();
  } catch (e) { $('authMsg').textContent = e.message; }
};
$('ap').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnAuth').click(); });

function showAuth(msg) {
  bootLog('showAuth(' + (msg || '') + ')');
  if (es) { es.close(); es = null; }
  localStorage.removeItem('xq_token');
  token = ''; S = null;
  $('app').classList.add('hidden');
  $('auth').classList.remove('hidden');
  if (msg) $('authMsg').textContent = msg;
}

$('btnLogout').onclick = async () => {
  try { await api('/api/logout', { token }); } catch (e) { /* noop */ }
  showAuth();
};

/* ================= SSE 实时通道 ================= */
function connect() {
  if (es) es.close();
  es = new EventSource('/api/events?token=' + encodeURIComponent(token));
  es.addEventListener('hello', (e) => {
    const d = JSON.parse(e.data);
    S = d; me = d.me;
    $('chatList').innerHTML = '';
    d.chat.forEach(addChat);
    if (typeof handleVoiceUsers === 'function') handleVoiceUsers(d.voice || []);
    renderAll();
  });
  es.addEventListener('voice', (e) => {
    const d = JSON.parse(e.data);
    S.voice = d.users;
    if (typeof handleVoiceUsers === 'function') handleVoiceUsers(d.users);
  });
  es.addEventListener('voice-signal', (e) => {
    const d = JSON.parse(e.data);
    if (typeof handleVoiceSignal === 'function') handleVoiceSignal(d.from, d.data);
  });
  es.addEventListener('voice-ice', (e) => {
    const d = JSON.parse(e.data);
    if (typeof handleVoiceIce === 'function') handleVoiceIce(d.from, d.candidate);
  });
  es.addEventListener('board', (e) => { Object.assign(S, JSON.parse(e.data)); renderBoard(); renderStatus(); renderRole(); renderUsers(); });
  es.addEventListener('chat', (e) => {
    const m = JSON.parse(e.data);
    addChat(m);
    if (window.innerWidth <= 900 && document.querySelector('main').dataset.tab !== 'chat') {
      unread++; updateBadge();
    }
  });
  es.addEventListener('users', (e) => {
    const d = JSON.parse(e.data);
    S.users = d.users; if (d.stats) S.stats = d.stats;
    renderUsers(); renderRole();
  });
  es.addEventListener('stats', (e) => {
    S.stats = JSON.parse(e.data).stats;
    renderUsers(); renderRole(); renderMeName();
  });
  es.addEventListener('role', (e) => { S.player = JSON.parse(e.data).player; renderRole(); renderUsers(); });
  es.addEventListener('mode', (e) => {
    const d = JSON.parse(e.data);
    S.player = d.player; S.mode = d.mode; S.blackPlayer = d.blackPlayer;
    sel = null; targets = [];
    renderRole(); renderUsers(); renderStatus(); renderBoard();
  });
  es.onerror = () => {
    bootLog('SSE error rs=' + (es ? es.readyState : '?'));
    if (es && es.readyState === EventSource.CLOSED) showAuth('登录已失效，请重新登录');
  };
}

/* ================= 渲染 ================= */
function renderAll() { renderBoard(); renderStatus(); renderRole(); renderUsers(); renderMeName(); }

/* ================= 棋盘绘制（canvas 标准象棋盘，棋子落交叉点） ================= */
let CELL = 54, MARGIN = 46;
let BW = MARGIN * 2 + 8 * CELL;
let BH = MARGIN * 2 + 9 * CELL;
const RED_FILES = ['九', '八', '七', '六', '五', '四', '三', '二', '一'];
const px = (c) => MARGIN + c * CELL;
const py = (r) => MARGIN + r * CELL;
let boardInited = false;

/* 根据可视窗口动态计算棋盘尺寸（满屏 + 自适应） */
function layoutBoard() {
  const wide = window.innerWidth > 900;
  let availW, availH;
  if (wide) {
    const main = document.querySelector('main');
    const aside = document.querySelector('aside');
    const mainW = main ? main.clientWidth : window.innerWidth;
    const mainH = main ? main.clientHeight : window.innerHeight - 60;
    const asideW = aside ? aside.offsetWidth : 320;
    availW = mainW - asideW - 46;            // 减去侧栏、间距、内边距
    availH = mainH - 96;                     // 减去状态栏、提示、间距
  } else {
    // 移动端：棋盘页全屏（tab 模式），尽量铺满屏宽
    const main = document.querySelector('main');
    availW = window.innerWidth - 8;
    availH = (main ? main.clientHeight : window.innerHeight - 120) - 92;
  }
  // BW = 9.7*CELL, BH = 10.7*CELL（MARGIN = 0.85*CELL）
  let cell = Math.floor(Math.min(availW / 9.7, availH / 10.7));
  cell = Math.max(28, Math.min(cell, 96));
  CELL = cell;
  MARGIN = Math.round(cell * 0.85);
  BW = MARGIN * 2 + 8 * CELL;
  BH = MARGIN * 2 + 9 * CELL;
  const cv = $('board');
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(BW * dpr);
  cv.height = Math.round(BH * dpr);
  cv.style.width = BW + 'px';
  cv.style.height = BH + 'px';
}

function initBoardCanvas() {
  if (boardInited) return;
  boardInited = true;
  const cv = $('board');
  cv.addEventListener('click', (e) => {
    const rect = cv.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const c = Math.round((x - MARGIN) / CELL);
    const r = Math.round((y - MARGIN) / CELL);
    if (r < 0 || r > 9 || c < 0 || c > 8) return;
    if (Math.abs(x - px(c)) > CELL * 0.48 || Math.abs(y - py(r)) > CELL * 0.48) return;
    onCell(r, c);
  });
  // 窗口缩放时自动重排
  let rsT = null;
  window.addEventListener('resize', () => {
    clearTimeout(rsT);
    rsT = setTimeout(() => {
      if (S && !$('app').classList.contains('hidden')) { layoutBoard(); renderBoard(); }
    }, 120);
  });
}

function drawMark(ctx, r, c) {
  // 炮位/兵位的直角标记（边线只画内侧），随 CELL 缩放
  const sc = CELL / 54;
  const x = px(c), y = py(r), g = 5 * sc, l = 11 * sc;
  const seg = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
  ctx.lineWidth = Math.max(1, 1.4 * sc);
  if (c > 0) {
    seg(x - g - l, y - g, x - g, y - g); seg(x - g, y - g, x - g, y - g - l);
    seg(x - g - l, y + g, x - g, y + g); seg(x - g, y + g, x - g, y + g + l);
  }
  if (c < 8) {
    seg(x + g + l, y - g, x + g, y - g); seg(x + g, y - g, x + g, y - g - l);
    seg(x + g + l, y + g, x + g, y + g); seg(x + g, y + g, x + g, y + g + l);
  }
}

function renderBoard() {
  if (!S) return;
  const cv = $('board');
  const ctx = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sc = CELL / 54;                        // 缩放系数（基准 54px）
  const lw = (v) => Math.max(1, v * sc);
  const fo = Math.max(8, Math.round(CELL * 0.3));   // 外框偏移量
  const coordY = Math.round(CELL * 0.24);
  const rad = CELL * 0.445;                    // 棋子半径

  // 木质底色
  const grad = ctx.createLinearGradient(0, 0, BW, BH);
  grad.addColorStop(0, '#ecd096');
  grad.addColorStop(1, '#ddb977');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, BW, BH);

  const line = '#7a4a14';
  // 外框双线
  ctx.strokeStyle = line;
  ctx.lineWidth = lw(3);
  ctx.strokeRect(MARGIN - fo, MARGIN - fo, 8 * CELL + fo * 2, 9 * CELL + fo * 2);
  ctx.lineWidth = lw(1.2);

  // 横线（10 条）
  for (let r = 0; r < 10; r++) {
    ctx.beginPath(); ctx.moveTo(px(0), py(r)); ctx.lineTo(px(8), py(r)); ctx.stroke();
  }
  // 竖线（9 条，中间在河界处断开，边线贯通）
  for (let c = 0; c < 9; c++) {
    ctx.beginPath();
    if (c === 0 || c === 8) { ctx.moveTo(px(c), py(0)); ctx.lineTo(px(c), py(9)); }
    else { ctx.moveTo(px(c), py(0)); ctx.lineTo(px(c), py(4)); ctx.moveTo(px(c), py(5)); ctx.lineTo(px(c), py(9)); }
    ctx.stroke();
  }
  // 九宫斜线
  ctx.beginPath();
  ctx.moveTo(px(3), py(0)); ctx.lineTo(px(5), py(2));
  ctx.moveTo(px(5), py(0)); ctx.lineTo(px(3), py(2));
  ctx.moveTo(px(3), py(7)); ctx.lineTo(px(5), py(9));
  ctx.moveTo(px(5), py(7)); ctx.lineTo(px(3), py(9));
  ctx.stroke();

  // 河界文字
  ctx.fillStyle = 'rgba(122,74,20,.6)';
  ctx.font = 'bold ' + Math.round(CELL * 0.56) + 'px "KaiTi","STKaiti","Microsoft YaHei",serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const ry = (py(4) + py(5)) / 2;
  ctx.fillText('楚 河', px(2), ry);
  ctx.fillText('漢 界', px(6), ry);

  // 炮位/兵位标记
  ctx.strokeStyle = line;
  for (const [r, c] of [[2, 1], [2, 7], [7, 1], [7, 7],
    [3, 0], [3, 2], [3, 4], [3, 6], [3, 8], [6, 0], [6, 2], [6, 4], [6, 6], [6, 8]]) {
    drawMark(ctx, r, c);
  }

  // 坐标：上方黑方 1-9，下方红方九~一
  ctx.fillStyle = 'rgba(122,74,20,.75)';
  ctx.font = Math.max(10, Math.round(CELL * 0.26)) + 'px "Microsoft YaHei",sans-serif';
  for (let c = 0; c < 9; c++) {
    ctx.fillText(String(c + 1), px(c), coordY);
    ctx.fillText(RED_FILES[c], px(c), BH - coordY);
  }

  // 高亮：上一步（蓝）、选中（金）、可落点（绿）
  const lm = S.lastMove;
  if (lm) {
    ctx.fillStyle = 'rgba(90,150,255,.35)';
    for (const [r, c] of [lm.from, lm.to]) {
      ctx.beginPath(); ctx.arc(px(c), py(r), rad + lw(2), 0, Math.PI * 2); ctx.fill();
    }
  }
  if (sel) {
    ctx.strokeStyle = '#f5c542'; ctx.lineWidth = lw(3);
    ctx.beginPath(); ctx.arc(px(sel[1]), py(sel[0]), rad + lw(2), 0, Math.PI * 2); ctx.stroke();
  }
  for (const [r, c] of targets) {
    if (S.board[r][c]) {
      ctx.strokeStyle = 'rgba(46,160,67,.95)'; ctx.lineWidth = lw(3);
      ctx.beginPath(); ctx.arc(px(c), py(r), rad + lw(2), 0, Math.PI * 2); ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(46,160,67,.85)';
      ctx.beginPath(); ctx.arc(px(c), py(r), CELL * 0.15, 0, Math.PI * 2); ctx.fill();
    }
  }

  // 棋子（落在交叉点上）
  for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) {
    const p = S.board[r][c];
    if (!p) continue;
    const x = px(c), y = py(r);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 6 * sc; ctx.shadowOffsetY = 2 * sc;
    const pg = ctx.createRadialGradient(x - 8 * sc, y - 9 * sc, 4 * sc, x, y, rad + 2);
    pg.addColorStop(0, '#fffdf2');
    pg.addColorStop(1, '#e4cd99');
    ctx.fillStyle = pg;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.strokeStyle = '#8a5a24'; ctx.lineWidth = lw(2);
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(138,90,36,.5)'; ctx.lineWidth = lw(1);
    ctx.beginPath(); ctx.arc(x, y, rad - CELL * 0.075, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = (p === p.toUpperCase()) ? '#b02318' : '#262a33';
    ctx.font = 'bold ' + Math.round(CELL * 0.5) + 'px "KaiTi","STKaiti","Microsoft YaHei",serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(PIECE_CHAR[p] || p, x, y + 1);
  }
}

function renderStatus() {
  if (!S) return;
  const parts = ['第 ' + S.moveCount + ' 手', S.mode === 'pvp' ? '玩家对战' : '人机对战'];
  if (S.gameOver) parts.push('对局结束：' + S.result);
  else if (S.turn === 'red') parts.push(me === S.player ? '🔴 轮到你走棋（红方）' : '🔴 红方行棋中…');
  else if (S.mode === 'pvp') parts.push('⚫ 黑方（' + (S.blackPlayer || '?') + '）行棋中…');
  else parts.push('⚫ 电脑（黑方）思考中…');
  $('statusBar').textContent = parts.join(' · ');
  const side = mySide();
  $('turnHint').textContent = S.gameOver
    ? '点击「新对局」再战一盘'
    : (side && S.turn === side
        ? (side === 'red' ? '你是红方：点红棋子，再点绿点落子' : '你是黑方：点黑棋子，再点绿点落子')
        : side ? '轮到你对手走棋，请稍候…'
        : '你正在观战');
}

function renderRole() {
  if (!S) return;
  const pvp = S.mode === 'pvp';
  const mineRed = me === S.player;
  const mineBlack = pvp && me === S.blackPlayer;
  const info = $('roleInfo');
  info.innerHTML = '';
  const tag = document.createElement('span');
  if (pvp) {
    tag.className = 'badge ' + (mineRed || mineBlack ? 'you' : 'watch');
    if (mineRed) tag.textContent = '⚔ 玩家对战 · 你是红方 vs 黑方 ' + fmtName(S.blackPlayer || '?');
    else if (mineBlack) tag.textContent = '⚔ 玩家对战 · 你是黑方 vs 红方 ' + fmtName(S.player || '?');
    else tag.textContent = '⚔ 玩家对战 · 红 ' + fmtName(S.player || '?') + ' vs 黑 ' + fmtName(S.blackPlayer || '?') + ' · 你观战中';
    info.appendChild(tag);
  } else if (S.player) {
    tag.className = 'badge ' + (mineRed ? 'you' : 'watch');
    tag.textContent = mineRed ? '你是对弈者 · 执红 vs 电脑' : ('对弈者：' + fmtName(S.player) + '（执红 vs 电脑） · 你观战中');
    info.appendChild(tag);
  } else {
    info.textContent = '暂无对弈者';
  }
  // 顶栏 PvP 按钮
  const users = S.users || [];
  $('btnPvp').style.display =
    (!pvp && S.player && me !== S.player && users.length >= 2 && !S.gameOver) ? '' : 'none';
  $('btnToAi').style.display =
    (pvp && (mineRed || mineBlack)) ? '' : 'none';
  // 转交下拉框
  const selEl = $('transferTo');
  selEl.innerHTML = '';
  const others = (S.users || []).filter(u => u !== me);
  for (const u of others) {
    const o = document.createElement('option');
    o.value = u; o.textContent = u;
    selEl.appendChild(o);
  }
  const show = mineRed && others.length > 0;
  selEl.style.display = show ? '' : 'none';
  $('btnTransfer').style.display = show ? '' : 'none';
}

function renderUsers() {
  if (!S) return;
  const ul = $('userList');
  ul.innerHTML = '';
  const mine = me === S.player;
  for (const u of (S.users || [])) {
    const li = document.createElement('li');
    const dot = document.createElement('span'); dot.className = 'dot';
    const name = document.createElement('span'); name.textContent = u;
    li.appendChild(dot); li.appendChild(name);
    const st = (S.stats || {})[u];
    if (st) {
      const badge = document.createElement('span');
      badge.className = 'u-stats';
      badge.textContent = '-' + st.wins + '-' + st.games;
      badge.title = st.wins + ' 胜 / ' + st.games + ' 局';
      li.appendChild(badge);
    }
    if ((S.voice || []).includes(u)) {
      const v = document.createElement('span'); v.className = 'voice-tag';
      v.textContent = '🎤';
      li.appendChild(v);
    }
    if (u === S.player) {
      const tag = document.createElement('span'); tag.className = 'role-tag';
      tag.textContent = '⚔ 对弈者';
      li.appendChild(tag);
    }
    if (mine && u !== me) {
      const btn = document.createElement('button');
      btn.textContent = '转交';
      btn.onclick = () => doTransfer(u);
      li.appendChild(btn);
      if (S.mode === 'ai') {
        const ab = document.createElement('button');
        ab.textContent = '设对手';
        ab.title = '指定 ' + u + ' 为黑方，开启玩家对战';
        ab.onclick = () => doAssign(u);
        li.appendChild(ab);
      }
    }
    ul.appendChild(li);
  }
  $('userCount').textContent = '(' + (S.users || []).length + ' 人在线)';
}

function addChat(m) {
  const list = $('chatList');
  const div = document.createElement('div');
  div.className = 'msg' + (m.sys ? ' sys' : '');
  if (m.sys) {
    div.textContent = m.text;
  } else {
    const who = document.createElement('span'); who.className = 'who';
    who.textContent = fmtName(m.user || '匿名') + '：';
    div.appendChild(who);
    div.appendChild(document.createTextNode(m.text));
  }
  const t = document.createElement('span'); t.className = 't';
  const d = new Date(m.ts || Date.now());
  t.textContent = ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  div.appendChild(t);
  list.appendChild(div);
  list.scrollTop = list.scrollHeight;
}

/* ================= 移动端 Tab 切换 ================= */
let unread = 0;
function updateBadge() {
  const b = $('chatBadge');
  b.textContent = unread > 99 ? '99+' : String(unread);
  b.classList.toggle('hidden', unread === 0);
}
function switchTab(tab) {
  document.querySelector('main').dataset.tab = tab;
  $('tabBoard').classList.toggle('on', tab === 'board');
  $('tabChat').classList.toggle('on', tab === 'chat');
  unread = 0; updateBadge();        // 任一页签激活即清未读
  if (tab === 'board') {
    layoutBoard(); renderBoard();   // 回到棋盘页时按当前尺寸重排
  } else {
    const list = $('chatList');
    list.scrollTop = list.scrollHeight;
  }
}
$('tabBoard').onclick = () => switchTab('board');
$('tabChat').onclick = () => switchTab('chat');

/* ================= 交互 ================= */
function mySide() {
  if (!S) return null;
  if (me === S.player) return 'red';
  if (S.mode === 'pvp' && me === S.blackPlayer) return 'black';
  return null;
}
function onCell(r, c) {
  if (!S) return;
  const side = mySide();
  const myTurn = side !== null && S.turn === side && !S.gameOver;
  if (sel) {
    if (myTurn && targets.some(t => t[0] === r && t[1] === c)) {
      const from = sel;
      sel = null; targets = [];
      doMove(from, [r, c]);
      return;
    }
    sel = null; targets = [];
  }
  const p = S.board[r][c];
  if (myTurn && p) {
    const pSide = (p === p.toUpperCase()) ? 'red' : 'black';
    if (pSide === side) {
      sel = [r, c];
      targets = XQ.legalMoves(S.board, side)
        .filter(m => m.from[0] === r && m.from[1] === c)
        .map(m => m.to);
    }
  }
  renderBoard();
}

async function doMove(from, to) {
  try { await api('/api/move', { token, from, to }); }
  catch (e) { toast(e.message); }
}

async function doTransfer(to) {
  if (!confirm('确定把【对弈角色】转交给 ' + to + ' 吗？棋局将继续。')) return;
  try { await api('/api/transfer', { token, to }); }
  catch (e) { toast(e.message); }
}
$('btnTransfer').onclick = () => { const to = $('transferTo').value; if (to) doTransfer(to); };

$('btnNew').onclick = async () => {
  try { await api('/api/newgame', { token }); } catch (e) { toast(e.message); }
};

async function doAssign(to) {
  if (!confirm('指定 ' + to + ' 为黑方对手，开启玩家对战？')) return;
  try { await api('/api/pvp/assign', { token, to }); } catch (e) { toast(e.message); }
}
$('btnPvp').onclick = async () => {
  try { await api('/api/pvp/challenge', { token }); } catch (e) { toast(e.message); }
};
$('btnToAi').onclick = async () => {
  try { await api('/api/pvp/tocai', { token }); } catch (e) { toast(e.message); }
};

async function sendChat() {
  const t = $('chatText').value.trim();
  if (!t) return;
  $('chatText').value = '';
  try { await api('/api/chat', { token, text: t }); }
  catch (e) { toast(e.message); }
}
$('btnChat').onclick = sendChat;
$('chatText').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });

/* ================= 启动 ================= */
function bootLog(msg) {
  try { sessionStorage.setItem('__bootlog', (sessionStorage.getItem('__bootlog') || '') + msg + ' | '); } catch (err) { /* noop */ }
}
function enterApp() {
  $('auth').classList.add('hidden');
  $('app').classList.remove('hidden');
  renderMeName();
  initBoardCanvas();
  layoutBoard();
  connect();
}

(async () => {
  bootLog('boot start token=' + (token ? token.slice(0, 6) : 'none'));
  if (token) {
    try {
      const j = await api('/api/state?token=' + encodeURIComponent(token));
      bootLog('state ok me=' + j.me);
      me = j.me; S = j;
      enterApp();
      return;
    } catch (e) {
      bootLog('state FAIL ' + e.message);
      localStorage.removeItem('xq_token');
      token = '';
    }
  }
  bootLog('show auth');
  $('auth').classList.remove('hidden');
})();
