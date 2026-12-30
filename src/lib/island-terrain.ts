import { inRing } from "@/lib/geo";
import { signedArea, simplifyRing, trace, type XY } from "@/lib/island-geo";

// 梯田地形:價格就是海拔。每高一階=一坪貴 20 萬,所有島用同一把尺,數階數就能比。
// 從海岸往內量距離,每隔一段切一條等高線;越貴的島階數越多。純運算,怎麼畫在 island-world.ts。

/** 每一階代表的一坪單價(萬) */
export const TIER = 20;
export const tiersFor = (price: number | null) => Math.max(1, Math.ceil((price ?? 0) / TIER));

/** 一階的平台:外框,以及中間讓給上一階的洞 */
export type Terrace = { tier: number; outer: XY[]; holes: XY[][] };
export type Terrain = { tiers: number; step: number; terraces: Terrace[]; tierAt: (p: XY) => number };

/** 等高線之間最寬佔半徑的 16%;階數多的島擠緊一點,山頂留下大片平地 */
const WIDEST = 0.16, SLOPE = 0.62;

export function terrace(shore: XY[], price: number | null): Terrain {
  const tiers = tiersFor(price);
  const xs = shore.map((p) => p[0]), ys = shore.map((p) => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), wide = Math.max(...xs) - x0, high = Math.max(...ys) - y0;
  if (tiers === 1) return { tiers, step: Infinity, terraces: [{ tier: 1, outer: shore, holes: [] }], tierAt: () => 1 };

  // 每一格離海岸多遠(島外是負的,岸邊內插才準)。小島用粗一點的格子就夠圓
  const span = Math.max(wide, high), cell = span / (span > 400 ? 44 : 28), W = Math.ceil(wide / cell) + 3, H = Math.ceil(high / cell) + 3;
  const deep = new Float32Array(W * H), n = shore.length;
  const ax = new Float64Array(n), ay = new Float64Array(n), dx = new Float64Array(n), dy = new Float64Array(n), inv = new Float64Array(n);
  shore.forEach(([x, y], k) => {
    const q = shore[(k + 1) % n];
    ax[k] = x; ay[k] = y; dx[k] = q[0] - x; dy[k] = q[1] - y; inv[k] = 1 / (dx[k] * dx[k] + dy[k] * dy[k] || 1);
  });
  let radius = 0;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x = x0 + (i - 1) * cell, y = y0 + (j - 1) * cell;
    let near = Infinity, inside = false;
    for (let k = 0; k < n; k++) {
      const px = x - ax[k], py = y - ay[k];
      if ((py < 0) !== (py < dy[k]) && px < (dx[k] * py) / dy[k]) inside = !inside;
      let t = (px * dx[k] + py * dy[k]) * inv[k];
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = px - dx[k] * t, ey = py - dy[k] * t, d = ex * ex + ey * ey;
      if (d < near) near = d;
    }
    deep[j * W + i] = inside ? Math.sqrt(near) : -Math.sqrt(near);
    if (inside) radius = Math.max(radius, deep[j * W + i]);
  }
  const step = radius * Math.min(WIDEST, SLOPE / tiers);
  const at = (c: number) => deep[c] ?? 0;
  /** 只有四角跨過這條等高線的格子需要描 */
  const crossing = (level: number) => {
    const out: number[] = [];
    for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
      const c = j * W + i, up = +(deep[c] > level) + +(deep[c + 1] > level) + +(deep[c + W] > level) + +(deep[c + W + 1] > level);
      if (up > 0 && up < 4) out.push(c);
    }
    return out;
  };
  const lines: XY[][][] = [[shore]];
  for (let k = 1; k < tiers; k++) {
    lines.push(trace(at, crossing(step * k), W, step * k)
      .map((r) => simplifyRing(r.map(([x, y]): XY => [x0 + (x - 1) * cell, y0 + (y - 1) * cell]), cell * 0.12))
      .filter((r) => r.length >= 4 && signedArea(r) > cell * cell * 0.5));
  }
  const terraces = lines.flatMap((rings, k) => rings.map((outer): Terrace => ({
    tier: k + 1, outer, holes: (lines[k + 1] ?? []).filter((h) => inRing(h[0][0], h[0][1], outer)),
  })));
  // 房子、樹、軌道站在哪一階:跟等高線用同一份格子內插
  const tierAt = ([x, y]: XY) => {
    const gx = (x - x0) / cell + 1, gy = (y - y0) / cell + 1, i = Math.floor(gx), j = Math.floor(gy);
    if (i < 0 || j < 0 || i >= W - 1 || j >= H - 1) return 1;
    const u = gx - i, v = gy - j, c = j * W + i;
    const d = (deep[c] * (1 - u) + deep[c + 1] * u) * (1 - v) + (deep[c + W] * (1 - u) + deep[c + W + 1] * u) * v;
    return Math.max(1, Math.min(tiers, 1 + Math.floor(d / step)));
  };
  return { tiers, step, terraces, tierAt };
}
