'use strict';
/*
 * 中国象棋引擎（规则 + AI）
 * 大写字母 = 红方（玩家），小写字母 = 黑方（电脑）
 * 棋盘 10 行 x 9 列；'.' 表示空位
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) { module.exports = factory(); }
  else { root.XQ = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ROWS = 10, COLS = 9;
  const RED = 'red', BLACK = 'black';
  const ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const VAL = { k: 10000, r: 900, c: 450, n: 400, b: 200, a: 200, p: 100 };
  const RN = { k: '帥', a: '仕', b: '相', n: '馬', r: '車', c: '炮', p: '兵' };
  const BN = { k: '將', a: '士', b: '象', n: '馬', r: '車', c: '砲', p: '卒' };

  const other = (s) => (s === RED ? BLACK : RED);
  const isRed = (p) => !!p && p === p.toUpperCase();
  const sideOf = (p) => (p ? (isRed(p) ? RED : BLACK) : null);
  const inBoard = (r, c) => r >= 0 && r < ROWS && c >= 0 && c < COLS;
  const inPalace = (r, c, red) => c >= 3 && c <= 5 && (red ? r >= 7 && r <= 9 : r >= 0 && r <= 2);
  const crossedRiver = (r, red) => (red ? r <= 4 : r >= 5);

  function initialBoard() {
    return ['rnbakabnr', '.........', '.c.....c.', 'p.p.p.p.p', '.........', '.........',
      'P.P.P.P.P', '.C.....C.', '.........', 'RNBAKABNR']
      .map(row => row.split('').map(ch => (ch === '.' ? null : ch)));
  }

  function pieceName(p) {
    const t = p.toLowerCase();
    return (isRed(p) ? RN : BN)[t] || t;
  }

  function genMoves(b, side) {
    const moves = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const p = b[r][c];
      if (!p || sideOf(p) !== side) continue;
      const red = isRed(p), t = p.toLowerCase();
      const add = (rr, cc) => {
        if (!inBoard(rr, cc)) return;
        const q = b[rr][cc];
        if (q && sideOf(q) === side) return;
        moves.push({ from: [r, c], to: [rr, cc] });
      };
      if (t === 'k') {
        for (const [dr, dc] of ORTHO) {
          const rr = r + dr, cc = c + dc;
          if (inPalace(rr, cc, red)) add(rr, cc);
        }
        // 飞将（同列无子时可直接"吃"对方将/帅）
        const dir = red ? -1 : 1;
        let rr = r + dir;
        while (inBoard(rr, c)) {
          const q = b[rr][c];
          if (q) {
            if (q.toLowerCase() === 'k' && sideOf(q) !== side) moves.push({ from: [r, c], to: [rr, c] });
            break;
          }
          rr += dir;
        }
      } else if (t === 'a') {
        for (const [dr, dc] of DIAG) {
          const rr = r + dr, cc = c + dc;
          if (inPalace(rr, cc, red)) add(rr, cc);
        }
      } else if (t === 'b') {
        for (const [dr, dc] of DIAG) {
          const rr = r + 2 * dr, cc = c + 2 * dc;
          if (!inBoard(rr, cc)) continue;
          if (red ? rr < 5 : rr > 4) continue;      // 相/象不过河
          if (b[r + dr][c + dc]) continue;           // 塞相眼
          add(rr, cc);
        }
      } else if (t === 'n') {
        const jumps = [[2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2]];
        for (const [dr, dc] of jumps) {
          const rr = r + dr, cc = c + dc;
          if (!inBoard(rr, cc)) continue;
          const lr = r + (Math.abs(dr) === 2 ? dr / 2 : 0);
          const lc = c + (Math.abs(dc) === 2 ? dc / 2 : 0);
          if (b[lr][lc]) continue;                   // 蹩马腿
          add(rr, cc);
        }
      } else if (t === 'r') {
        for (const [dr, dc] of ORTHO) {
          let rr = r + dr, cc = c + dc;
          while (inBoard(rr, cc)) {
            const q = b[rr][cc];
            if (q) { if (sideOf(q) !== side) moves.push({ from: [r, c], to: [rr, cc] }); break; }
            moves.push({ from: [r, c], to: [rr, cc] });
            rr += dr; cc += dc;
          }
        }
      } else if (t === 'c') {
        for (const [dr, dc] of ORTHO) {
          let rr = r + dr, cc = c + dc;
          while (inBoard(rr, cc) && !b[rr][cc]) { moves.push({ from: [r, c], to: [rr, cc] }); rr += dr; cc += dc; }
          while (inBoard(rr, cc) && !b[rr][cc]) { rr += dr; cc += dc; }   // 找炮架
          if (inBoard(rr, cc)) {
            rr += dr; cc += dc;
            while (inBoard(rr, cc)) {
              const q = b[rr][cc];
              if (q) { if (sideOf(q) !== side) moves.push({ from: [r, c], to: [rr, cc] }); break; }
              rr += dr; cc += dc;
            }
          }
        }
      } else if (t === 'p') {
        const dir = red ? -1 : 1;
        add(r + dir, c);
        if (crossedRiver(r, red)) { add(r, c - 1); add(r, c + 1); }
      }
    }
    return moves;
  }

  function findKing(b, side) {
    const k = side === RED ? 'K' : 'k';
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (b[r][c] === k) return [r, c];
    return null;
  }

  // 判断 (r,c) 是否被 byRed 一方攻击（含飞将）
  function attacked(b, r, c, byRed) {
    const P = byRed ? 'P' : 'p';
    const vr = byRed ? r + 1 : r - 1;
    if (inBoard(vr, c) && b[vr][c] === P) return true;              // 兵向前吃
    for (const dc of [-1, 1]) {
      if (inBoard(r, c + dc) && b[r][c + dc] === P) {
        if (byRed ? r <= 4 : r >= 5) return true;                   // 过河兵横向吃
      }
    }
    const N = byRed ? 'N' : 'n';
    const jumps = [[2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2]];
    for (const [dr, dc] of jumps) {
      const pr = r + dr, pc = c + dc;
      if (!inBoard(pr, pc) || b[pr][pc] !== N) continue;
      const lr = pr + (Math.abs(dr) === 2 ? -dr / 2 : 0);
      const lc = pc + (Math.abs(dc) === 2 ? -dc / 2 : 0);
      if (!b[lr][lc]) return true;                                   // 马腿不被蹩
    }
    const R = byRed ? 'R' : 'r', C = byRed ? 'C' : 'c', K = byRed ? 'K' : 'k';
    for (const [dr, dc] of ORTHO) {
      let rr = r + dr, cc = c + dc, first = null;
      while (inBoard(rr, cc)) {
        const q = b[rr][cc];
        if (q) {
          if (!first) {
            if (q === R) return true;
            if (q === K && dc === 0) return true;                    // 飞将
            first = q;
          } else {
            if (q === C) return true;                                // 炮打
            break;
          }
        }
        rr += dr; cc += dc;
      }
    }
    return false;
  }

  function inCheck(b, side) {
    const kp = findKing(b, side);
    if (!kp) return true;
    // 注意：attacked 的 byRed 参数必须是布尔值（攻击方是否为红方）
    return attacked(b, kp[0], kp[1], side === BLACK);
  }

  function apply(b, m) {
    const piece = b[m.from[0]][m.from[1]];
    const cap = b[m.to[0]][m.to[1]];
    b[m.from[0]][m.from[1]] = null;
    b[m.to[0]][m.to[1]] = piece;
    return cap;
  }
  function undo(b, m, cap) {
    b[m.from[0]][m.from[1]] = b[m.to[0]][m.to[1]];
    b[m.to[0]][m.to[1]] = cap || null;
  }

  function legalMoves(b, side) {
    return genMoves(b, side).filter(m => {
      const cap = apply(b, m);
      const bad = inCheck(b, side);
      undo(b, m, cap);
      return !bad;
    });
  }

  function evaluate(b) {
    let s = 0;
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const p = b[r][c];
      if (!p) continue;
      const red = isRed(p), t = p.toLowerCase();
      let v = VAL[t];
      if (t === 'p') {
        const adv = red ? 9 - r : r;
        v += adv * 5;
        if (crossedRiver(r, red)) v += 30;
      }
      if (t === 'n' || t === 'c') v += (4 - Math.abs(c - 4)) * 3;
      if (t === 'r') v += (r === 1 || r === 8) ? 15 : 0;
      s += red ? v : -v;
    }
    return s;
  }

  function orderMoves(b, moves) {
    return moves
      .map(m => ({ m, v: b[m.to[0]][m.to[1]] ? VAL[b[m.to[0]][m.to[1]].toLowerCase()] : 0 }))
      .sort((a, b2) => b2.v - a.v)
      .map(x => x.m);
  }

  function negamax(b, depth, alpha, beta, side) {
    const moves = orderMoves(b, legalMoves(b, side));
    if (!moves.length) return -999999;                 // 无棋可走 = 负（绝杀/困毙）
    if (depth <= 0) { const e = evaluate(b); return side === BLACK ? -e : e; }
    let best = -Infinity;
    for (const m of moves) {
      const cap = apply(b, m);
      const sc = -negamax(b, depth - 1, -beta, -alpha, other(side));
      undo(b, m, cap);
      if (sc > best) best = sc;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    }
    return best;
  }

  function bestMove(b, side, depth = 3) {
    const moves = orderMoves(b, legalMoves(b, side));
    if (!moves.length) return null;
    const scored = moves.map(m => {
      const cap = apply(b, m);
      const sc = -negamax(b, depth - 1, -Infinity, Infinity, other(side));
      undo(b, m, cap);
      return { m, sc };
    });
    scored.sort((a, b2) => b2.sc - a.sc);
    const best = scored[0].sc;
    const cands = scored.filter(x => x.sc >= best - 8);   // 近似最优中随机，增加变化
    return cands[Math.floor(Math.random() * cands.length)].m;
  }

  function moveName(b, m) {
    const p = b[m.from[0]][m.from[1]];
    return (isRed(p) ? '红' : '黑') + pieceName(p) +
      ' (' + m.from[0] + ',' + m.from[1] + ')->(' + m.to[0] + ',' + m.to[1] + ')';
  }

  return {
    ROWS, COLS, RED, BLACK, VAL,
    other, isRed, sideOf, initialBoard, pieceName,
    genMoves, findKing, attacked, inCheck,
    apply, undo, legalMoves, evaluate, bestMove, moveName,
  };
});
