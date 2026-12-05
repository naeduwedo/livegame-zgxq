'use strict';
/*
 * 象棋人机大战直播平台 —— 服务端
 * 功能：注册/登录、SSE 实时推送（棋盘/聊天/在线用户/角色）、
 *       对弈角色（第一个进入者自动获得，可转交给任何在线用户）、
 *       玩家执红走棋、电脑（黑方）自动应战、新对局。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XQ = require('./engine.js');

const PORT = Number(process.env.PORT || 3210);
const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
if (!fs.existsSync(DATA)) fs.mkdirSync(DATA, { recursive: true });
const USERS_FILE = path.join(DATA, 'users.json');

let users = {};
try { users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch (e) { users = {}; }
const saveUsers = () => fs.writeFile(USERS_FILE, JSON.stringify(users, null, 2), () => {});
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');

const sessions = new Map();      // token -> username
const sseClients = new Set();    // { res, username }

const state = {
  board: XQ.initialBoard(),
  turn: 'red',
  player: null,        // 红方对弈者（角色持有者）
  mode: 'ai',          // 'ai' = 人机 | 'pvp' = 玩家对战
  blackPlayer: null,   // pvp 模式下的黑方玩家
  gameOver: false,
  result: '',
  moveCount: 0,
  lastMove: null,
};
function broadcastMode() {
  broadcast('mode', { player: state.player, mode: state.mode, blackPlayer: state.blackPlayer });
}
const chat = [];

function pushChat(user, text, sys = false) {
  const m = { user, text, sys, stats: user ? userStats(user) : null, ts: Date.now() };
  chat.push(m);
  if (chat.length > 300) chat.splice(0, chat.length - 300);
  return m;
}
function sysMsg(text) { const m = pushChat(null, text, true); broadcast('chat', m); return m; }
function userChat(username, text) { const m = pushChat(username, text); broadcast('chat', m); }

function broadcast(type, data) {
  const payload = 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const c of sseClients) { try { c.res.write(payload); } catch (e) { /* ignore */ } }
}
function sendTo(username, type, data) {
  const payload = 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const c of sseClients) {
    if (c.username === username) { try { c.res.write(payload); } catch (e) { /* ignore */ } }
  }
}
const onlineUsers = () => [...new Set([...sseClients].map(c => c.username))];

// ---------- 用户战绩（胜局/参与局） ----------
function userStats(username) {
  const u = users[username];
  return { wins: (u && u.wins) || 0, games: (u && u.games) || 0 };
}
function onlineStats() {
  const s = {};
  for (const u of onlineUsers()) s[u] = userStats(u);
  return s;
}
function addGameResult(name, won) {
  if (!name || !users[name]) return;
  if (typeof users[name].wins !== 'number') users[name].wins = 0;
  if (typeof users[name].games !== 'number') users[name].games = 0;
  users[name].games++;
  if (won) users[name].wins++;
  saveUsers();
}

// 语音房间成员（WebRTC 信令中转）
const voiceEnabled = new Set();
const voiceMembers = () => [...voiceEnabled].filter(u => onlineUsers().includes(u));
function broadcastVoice() { broadcast('voice', { users: voiceMembers() }); }

function boardData() {
  return {
    board: state.board, turn: state.turn, moveCount: state.moveCount,
    lastMove: state.lastMove, gameOver: state.gameOver, result: state.result,
  };
}
function snapshot(me) {
  return Object.assign(boardData(), { me, users: onlineUsers(), stats: onlineStats(), voice: voiceMembers(), player: state.player, mode: state.mode, blackPlayer: state.blackPlayer, chat: chat.slice(-60) });
}

function finish(winner, reason) {
  state.gameOver = true;
  const redLabel = '红方（' + (state.player || '玩家') + '）';
  const blackLabel = state.mode === 'pvp' ? '黑方（' + (state.blackPlayer || '玩家') + '）' : '黑方（电脑）';
  state.result = (winner === 'red' ? redLabel : blackLabel) + '获胜 · ' + reason;
  // 战绩结算：双方各记 1 参与局，胜方加 1 胜局（电脑不计分）
  addGameResult(state.player, winner === 'red');
  if (state.mode === 'pvp') addGameResult(state.blackPlayer, winner === 'black');
  sysMsg('🏁 对局结束：' + state.result);
  if (state.player && users[state.player]) {
    const s = userStats(state.player);
    sysMsg('📊 ' + state.player + ' 战绩更新：' + s.wins + ' 胜 / ' + s.games + ' 局');
  }
  if (state.mode === 'pvp' && state.blackPlayer && users[state.blackPlayer]) {
    const s = userStats(state.blackPlayer);
    sysMsg('📊 ' + state.blackPlayer + ' 战绩更新：' + s.wins + ' 胜 / ' + s.games + ' 局');
  }
  broadcast('stats', { stats: onlineStats() });
  broadcast('board', boardData());
}

function afterMove(sideJustMoved) {
  const next = XQ.other(sideJustMoved);
  if (XQ.legalMoves(state.board, next).length === 0) {
    finish(sideJustMoved, (next === 'red' ? '红方' : '黑方') + '无棋可走（绝杀/困毙）');
    return false;
  }
  return true;
}

function aiTurn() {
  if (state.gameOver || state.turn !== 'black') return;
  setTimeout(() => {
    if (state.gameOver || state.turn !== 'black' || state.mode !== 'ai') return;
    try {
      const mv = XQ.bestMove(state.board, 'black', 3);
      if (!mv) { finish('red', '黑方无棋可走'); return; }
      const name = XQ.moveName(state.board, mv);
      XQ.apply(state.board, mv);
      state.lastMove = mv; state.moveCount++; state.turn = 'red';
      sysMsg('⚫ 电脑应招：' + name);
      broadcast('board', boardData());
      afterMove('black');
    } catch (e) { console.error('AI error:', e); }
  }, 450);
}

function claimRoleIfNeeded(username) {
  if (!state.player && !state.gameOver) {
    state.player = username;
    sysMsg('🎉 ' + username + ' 进入直播间，获得【对弈角色】（执红，与电脑对战）');
    broadcast('role', { player: state.player });
  }
}

// 角色持有者断线处理：6 秒宽限期（应对刷新重连），超时后自动转交或释放角色
const roleTimers = new Map();
function cancelRoleRelease(username) {
  const t = roleTimers.get(username);
  if (t) { clearTimeout(t); roleTimers.delete(username); }
}
const blackTimers = new Map();
function cancelBlackRelease(username) {
  const t = blackTimers.get(username);
  if (t) { clearTimeout(t); blackTimers.delete(username); }
}
function scheduleBlackRelease(username) {
  cancelBlackRelease(username);
  blackTimers.set(username, setTimeout(() => {
    blackTimers.delete(username);
    if (state.mode !== 'pvp' || state.blackPlayer !== username) return;
    if ([...sseClients].some(c => c.username === username)) return;   // 已重连
    state.mode = 'ai';
    state.blackPlayer = null;
    sysMsg('🤖 黑方 ' + username + ' 已离开，恢复人机模式');
    broadcastMode();
    if (!state.gameOver && state.turn === 'black') aiTurn();
  }, 6000));
}

function scheduleRoleRelease(username) {
  cancelRoleRelease(username);
  const t = setTimeout(() => {
    roleTimers.delete(username);
    if (state.player !== username || state.gameOver) return;
    if ([...sseClients].some(c => c.username === username)) return;   // 已重连
    const others = onlineUsers();
    if (others.length > 0) {
      const to = others[0];
      state.player = to;
      sysMsg('🔄 对弈者 ' + username + ' 已离开，角色自动转交给 ' + to);
      broadcast('role', { player: state.player });
    } else {
      state.player = null;
      sysMsg('📢 对弈者 ' + username + ' 已离开，对弈角色已释放，下一位进入直播间的用户将获得角色');
      broadcast('role', { player: null });
    }
  }, 6000);
  roleTimers.set(username, t);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
function json(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(b);
}
function sendFile(res, file, ct) {
  res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(file));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    // ---------- 静态文件 ----------
    if (req.method === 'GET' && (p === '/' || p === '/index.html' || p === '/style.css' || p === '/app.js' || p === '/voice.js')) {
      const f = p === '/' ? 'index.html' : p.slice(1);
      const ct = f.endsWith('.html') ? 'text/html; charset=utf-8'
        : f.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8';
      return sendFile(res, path.join(PUB, f), ct);
    }
    if (req.method === 'GET' && p === '/engine.js') {
      return sendFile(res, path.join(ROOT, 'engine.js'), 'application/javascript; charset=utf-8');
    }

    // ---------- 注册 / 登录 ----------
    if (p === '/api/register' && req.method === 'POST') {
      const body = await readBody(req);
      const username = String(body.username || '').trim();
      const password = body.password;
      if (!username || typeof password !== 'string' ||
          !/^[\w\u4e00-\u9fa5]{2,16}$/.test(username) || password.length < 3) {
        return json(res, 400, { error: '用户名需2-16位（中英文/数字），密码至少3位' });
      }
      // 用户名唯一性校验（不区分大小写）
      const dup = Object.keys(users).some(k => k.toLowerCase() === username.toLowerCase());
      if (dup) return json(res, 409, { error: '用户名已存在（不区分大小写）' });
      const salt = crypto.randomBytes(8).toString('hex');
      users[username] = { salt, hash: hashPw(password, salt), wins: 0, games: 0 };
      saveUsers();
      const token = crypto.randomBytes(16).toString('hex');
      sessions.set(token, username);
      claimRoleIfNeeded(username);
      return json(res, 200, { token, username });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const { username, password } = await readBody(req);
      const u = users[username];
      if (!u || u.hash !== hashPw(String(password || ''), u.salt)) {
        return json(res, 401, { error: '用户名或密码错误' });
      }
      const token = crypto.randomBytes(16).toString('hex');
      sessions.set(token, username);
      claimRoleIfNeeded(username);
      return json(res, 200, { token, username });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      const { token } = await readBody(req);
      sessions.delete(token);
      return json(res, 200, { ok: true });
    }

    // ---------- SSE 实时通道 ----------
    if (p === '/api/events' && req.method === 'GET') {
      const token = url.searchParams.get('token');
      const username = sessions.get(token);
      if (!username) return json(res, 401, { error: '未登录或登录已失效' });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no',
      });
      res.write(':ok\n\n');
      const client = { res, username };
      sseClients.add(client);
      cancelRoleRelease(username);
      cancelBlackRelease(username);
      claimRoleIfNeeded(username);
      res.write('event: hello\ndata: ' + JSON.stringify(snapshot(username)) + '\n\n');
      broadcast('users', { users: onlineUsers(), stats: onlineStats() });
      req.on('close', () => {
        sseClients.delete(client);
        if (voiceEnabled.delete(username)) broadcastVoice();
        if (username === state.player && !state.gameOver) scheduleRoleRelease(username);
        if (username === state.blackPlayer && state.mode === 'pvp') scheduleBlackRelease(username);
        broadcast('users', { users: onlineUsers(), stats: onlineStats() });
        broadcast('role', { player: state.player });
      });
      return;
    }

    // ---------- 状态快照 ----------
    if (p === '/api/state' && req.method === 'GET') {
      const username = sessions.get(url.searchParams.get('token'));
      if (!username) return json(res, 401, { error: '未登录' });
      return json(res, 200, snapshot(username));
    }

    const authed = async () => {
      const body = await readBody(req);
      const username = sessions.get(body.token);
      if (!username) { json(res, 401, { error: '未登录' }); return null; }
      return { body, username };
    };

    // ---------- 玩家对战（PvP） ----------
    if (p === '/api/pvp/assign' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      if (state.player !== a.username) return json(res, 403, { error: '只有红方对弈者可以指定对手' });
      const to = String(a.body.to || '');
      if (!onlineUsers().includes(to) || to === a.username) return json(res, 400, { error: '目标用户不在线' });
      state.blackPlayer = to;
      state.mode = 'pvp';
      sysMsg('⚔ 玩家对战开启：红方 ' + a.username + ' vs 黑方 ' + to);
      broadcastMode();
      return json(res, 200, { ok: true });
    }
    if (p === '/api/pvp/challenge' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      if (!state.player) return json(res, 400, { error: '当前没有红方对弈者' });
      if (state.player === a.username) return json(res, 400, { error: '你已是红方对弈者' });
      if (onlineUsers().length < 2) return json(res, 400, { error: '在线用户不足 2 人' });
      if (state.gameOver) return json(res, 400, { error: '对局已结束，请点「新对局」' });
      state.blackPlayer = a.username;
      state.mode = 'pvp';
      sysMsg('⚔ ' + a.username + ' 请战成功！玩家对战：红方 ' + state.player + ' vs 黑方 ' + a.username);
      broadcastMode();
      return json(res, 200, { ok: true });
    }
    if (p === '/api/pvp/tocai' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      if (a.username !== state.player && a.username !== state.blackPlayer) {
        return json(res, 403, { error: '只有对弈双方可以切换模式' });
      }
      if (state.mode === 'ai') return json(res, 400, { error: '当前已是人机模式' });
      state.mode = 'ai';
      state.blackPlayer = null;
      sysMsg('🤖 切换回人机模式：红方 ' + (state.player || '(无)') + ' vs 电脑');
      broadcastMode();
      if (!state.gameOver && state.turn === 'black') aiTurn();
      return json(res, 200, { ok: true });
    }

    // ---------- 语音（WebRTC 信令中转） ----------
    if (p === '/api/voice/join' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      voiceEnabled.add(a.username);
      broadcastVoice();
      return json(res, 200, { ok: true });
    }
    if (p === '/api/voice/leave' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      voiceEnabled.delete(a.username);
      broadcastVoice();
      return json(res, 200, { ok: true });
    }
    if (p === '/api/voice/signal' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      const to = String(a.body.to || '');
      if (to === a.username || !onlineUsers().includes(to)) return json(res, 404, { error: '目标用户不在线' });
      sendTo(to, 'voice-signal', { from: a.username, data: a.body.data });
      return json(res, 200, { ok: true });
    }
    if (p === '/api/voice/ice' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      const to = String(a.body.to || '');
      if (to === a.username || !onlineUsers().includes(to)) return json(res, 404, { error: '目标用户不在线' });
      sendTo(to, 'voice-ice', { from: a.username, candidate: a.body.candidate });
      return json(res, 200, { ok: true });
    }

    // ---------- 聊天 ----------
    if (p === '/api/chat' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      const text = String(a.body.text || '').trim().slice(0, 200);
      if (!text) return json(res, 400, { error: '消息为空' });
      userChat(a.username, text);
      return json(res, 200, { ok: true });
    }

    // ---------- 转交对弈角色 ----------
    if (p === '/api/transfer' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      if (state.player !== a.username) return json(res, 403, { error: '只有对弈角色持有者可以转交' });
      const to = String(a.body.to || '');
      if (!onlineUsers().includes(to) || to === a.username) return json(res, 400, { error: '目标用户不在线' });
      state.player = to;
      sysMsg('🔄 ' + a.username + ' 将【对弈角色】转交给了 ' + to + '（棋局继续）');
      broadcast('role', { player: state.player });
      return json(res, 200, { ok: true });
    }

    // ---------- 玩家走棋（仅角色持有者，执红） ----------
    if (p === '/api/move' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      const { from, to } = a.body;
      if (!Array.isArray(from) || !Array.isArray(to)) return json(res, 400, { error: '参数错误' });
      if (state.gameOver) return json(res, 400, { error: '对局已结束，请点「新对局」' });
      const side = state.turn;
      if (side === 'red') {
        if (state.player !== a.username) return json(res, 403, { error: '只有红方对弈者可以走棋' });
      } else {
        if (state.mode !== 'pvp' || state.blackPlayer !== a.username) {
          return json(res, 403, { error: state.mode === 'ai' ? '黑方由电脑执子' : '你不是黑方玩家' });
        }
      }
      const mv = XQ.legalMoves(state.board, side).find(m =>
        m.from[0] === from[0] && m.from[1] === from[1] && m.to[0] === to[0] && m.to[1] === to[1]);
      if (!mv) return json(res, 400, { error: '不符合规则的走法' });
      const name = XQ.moveName(state.board, mv);
      XQ.apply(state.board, mv);
      state.lastMove = mv; state.moveCount++;
      state.turn = side === 'red' ? 'black' : 'red';
      sysMsg((side === 'red' ? '🔴 ' : '⚫ ') + a.username + '：' + name);
      broadcast('board', boardData());
      if (afterMove(side) && side === 'red' && state.mode === 'ai') aiTurn();
      return json(res, 200, { ok: true });
    }

    // ---------- 新对局 ----------
    if (p === '/api/newgame' && req.method === 'POST') {
      const a = await authed(); if (!a) return;
      state.board = XQ.initialBoard();
      state.turn = 'red';
      state.gameOver = false;
      state.result = '';
      state.moveCount = 0;
      state.lastMove = null;
      if (state.mode === 'pvp' && (!state.blackPlayer || !onlineUsers().includes(state.blackPlayer))) {
        state.mode = 'ai';
        state.blackPlayer = null;
        sysMsg('🤖 黑方不在线，新对局使用人机模式');
      }
      sysMsg('🆕 ' + a.username + ' 开启了新对局，红方先行' + (state.mode === 'pvp' ? '（玩家对战）' : '（人机对战）'));
      broadcast('board', boardData());
      broadcastMode();
      return json(res, 200, { ok: true });
    }

    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

server.listen(PORT, () => {
  console.log('象棋人机大战直播间已启动: http://localhost:' + PORT);
});
