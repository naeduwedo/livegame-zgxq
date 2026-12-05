'use strict';
// 引擎冒烟测试：初始着法数、规则校验、AI 自弈
const XQ = require('./engine.js');

const b = XQ.initialBoard();
const lm = XQ.legalMoves(b, 'red');
console.log('初始局面红方合法着法数:', lm.length);
console.assert(lm.length === 44, '初始着法数应为 44，实际 ' + lm.length);

// 抽查：炮二平五（(7,1)->(7,4)）应合法
console.assert(lm.some(m => m.from[0] === 7 && m.from[1] === 1 && m.to[0] === 7 && m.to[1] === 4), '炮 (7,1)->(7,4) 应合法');
// 抽查：马不能蹩腿乱跳 —— (9,1) 马只能到 (7,0),(7,2)
const horseMoves = lm.filter(m => m.from[0] === 9 && m.from[1] === 1).map(m => m.to.join(',')).sort();
console.log('(9,1) 马的着法:', horseMoves.join(' | '));

// AI 自弈 40 手，验证不崩溃、能终局
const b2 = XQ.initialBoard();
let side = 'red', ply = 0;
const t0 = Date.now();
while (ply < 40) {
  const m = XQ.bestMove(b2, side, 3);
  if (!m) { console.log(side, '在第', ply, '手无棋可走'); break; }
  XQ.apply(b2, m);
  side = XQ.other(side);
  ply++;
  if (XQ.legalMoves(b2, side).length === 0) {
    console.log('对局结束，胜方:', XQ.other(side), '共', ply, '手');
    break;
  }
}
console.log('自弈', ply, '手耗时', Date.now() - t0, 'ms');
console.log(b2.map(r => r.map(x => x || '.').join(' ')).join('\n'));
console.log('TEST DONE');
