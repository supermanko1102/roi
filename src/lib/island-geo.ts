// 島圖的平面座標:以 ORIGIN 為原點、10 公尺為單位的整數,x 向東、y 向北。
// 等距近似:離原點越遠東西向差越多,到屏東約 2%,而所有東西都用同一把尺,彼此的相對位置不受影響。
export const ORIGIN = { lng: 121.4, lat: 25.03 };
const KX = 111.32 * Math.cos((ORIGIN.lat * Math.PI) / 180) * 100;
const KY = 110.95 * 100;

export type XY = [number, number];

export const toXY = (lng: number, lat: number): XY => [(lng - ORIGIN.lng) * KX, (lat - ORIGIN.lat) * KY];
export const toLngLat = (x: number, y: number): [number, number] => [ORIGIN.lng + x / KX, ORIGIN.lat + y / KY];

// 「每 px 幾單位」與一般網路地圖縮放層級的換算:網址的 z、街道圖磚、門檻都用同一把尺
const UNIT_AT_0 = (360 * KX) / 512;
export const zoomOf = (unit: number) => Math.log2(UNIT_AT_0 / unit);
export const unitAt = (zoom: number) => UNIT_AT_0 / 2 ** zoom;

/** public/geo/{map}.json(由 etl/build-island-geo.ts 產生):只有形狀,沒有任何會變動的數字 */
export type IslandShape = { key: string; name: string; city: string; district: string; rings: XY[][] };
export type IslandGeo = {
  /** 檔裡的 1 單位相當於幾個 10 公尺。全台那張縮小 8 倍,跟各地區的圖一樣大,同一套地形、海浪、鏡頭直接沿用 */
  scale: number;
  box: [x0: number, y0: number, x1: number, y1: number];   // 陸地範圍
  land: XY[][];                   // 真實海岸線與區界(海床用)
  zones: IslandShape[];
  districts: IslandShape[];
  rails: XY[][];
  stations: { name: string; open: boolean; at: XY }[];
};

/** 有號面積:正=逆時針 */
export const signedArea = (r: XY[]) => {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return a / 2;
};

/** Douglas–Peucker 折線簡化(tol 與座標同單位) */
export function simplify(pts: XY[], tol: number): XY[] {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  let far = 0, at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = len > 1e-6
      ? Math.abs(dy * (p[0] - a[0]) - dx * (p[1] - a[1])) / len
      : Math.hypot(p[0] - a[0], p[1] - a[1]);
    if (d > far) { far = d; at = i; }
  }
  if (far <= tol) return [a, b];
  return [...simplify(pts.slice(0, at + 1), tol).slice(0, -1), ...simplify(pts.slice(at), tol)];
}

/** 封閉環簡化:切成兩半各自簡化,避免首尾同點時整圈塌成一條線;輸出一律逆時針、不重複首點 */
export function simplifyRing(ring: XY[], tol: number): XY[] {
  const half = ring.length >> 1;
  const out = [...simplify(ring.slice(0, half + 1), tol).slice(0, -1), ...simplify(ring.slice(half), tol)].slice(0, -1);
  return signedArea(out) >= 0 ? out : out.reverse();
}

/**
 * 把一群彼此相連、甚至重疊的地塊,變成一座座分開的島:
 * 1. 鋪格子,重疊處歸給比較小的那塊;被蓋掉大半的,跟蓋住它的那塊對分
 * 2. 沿岸退縮,相鄰的島之間留出海峽
 * 3. 把遮罩抹勻再描等值線,海岸線自然圓潤
 * 每塊輸入都保證得到至少一座島(太小的先補到看得見的大小)。
 */
export function carveIslands(areas: XY[][][], o: { cell: number; strait: number; minRadius: number }): XY[][][] {
  const { cell, strait, minRadius } = o;
  const all = areas.flat(2);
  const x0 = Math.min(...all.map((p) => p[0])) - cell * 12, y0 = Math.min(...all.map((p) => p[1])) - cell * 12;
  const W = Math.ceil((Math.max(...all.map((p) => p[0])) - x0) / cell) + 12;
  const H = Math.ceil((Math.max(...all.map((p) => p[1])) - y0) / cell) + 12;
  const own: number[][] = areas.map((rings) => {
    const cells = new Set<number>();
    for (const r of rings) {
      const ys = r.map((p) => p[1]);
      for (let j = Math.floor((Math.min(...ys) - y0) / cell); j <= Math.ceil((Math.max(...ys) - y0) / cell); j++) {
        const y = y0 + (j + 0.5) * cell, xs: number[] = [];
        for (let i = 0, k = r.length - 1; i < r.length; k = i++)
          if ((r[i][1] > y) !== (r[k][1] > y)) xs.push(r[i][0] + ((r[k][0] - r[i][0]) * (y - r[i][1])) / (r[k][1] - r[i][1]));
        xs.sort((a, b) => a - b);
        for (let n = 0; n + 1 < xs.length; n += 2)
          for (let i = Math.ceil((xs[n] - x0) / cell - 0.5); i <= Math.floor((xs[n + 1] - x0) / cell - 0.5); i++) cells.add(j * W + i);
      }
    }
    // 太小的地塊以中心補成一塊圓形,否則退縮後會消失
    const main = rings[0], cx = main.reduce((s, p) => s + p[0], 0) / main.length, cy = main.reduce((s, p) => s + p[1], 0) / main.length;
    if (cells.size * cell * cell < Math.PI * minRadius * minRadius) {
      const n = Math.ceil(minRadius / cell), ci = Math.floor((cx - x0) / cell), cj = Math.floor((cy - y0) / cell);
      for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (Math.hypot(i, j) * cell <= minRadius) cells.add((cj + j) * W + ci + i);
    }
    return [...cells];
  });

  const grid = new Int32Array(W * H).fill(-1);
  const order = own.map((_, i) => i).sort((a, b) => own[b].length - own[a].length);
  for (const i of order) for (const c of own[i]) grid[c] = i;
  const enough = (i: number) => Math.max(own[i].length * 0.3, (Math.PI * minRadius * minRadius) / cell / cell);
  for (let round = 0; round < 6; round++) {
    let changed = false;
    for (const i of order) {
      const held = own[i].filter((c) => grid[c] === i);
      if (held.length >= enough(i)) continue;
      const takers = new Map<number, number>();
      for (const c of own[i]) if (grid[c] !== i) takers.set(grid[c], (takers.get(grid[c]) ?? 0) + 1);
      const rival = [...takers].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (rival == null) continue;
      const pool = own[i].filter((c) => grid[c] === rival || grid[c] === i);
      const spanX = Math.max(...pool.map((c) => c % W)) - Math.min(...pool.map((c) => c % W));
      const spanY = Math.max(...pool.map((c) => Math.floor(c / W))) - Math.min(...pool.map((c) => Math.floor(c / W)));
      const along = (c: number) => (spanX >= spanY ? c % W : Math.floor(c / W));
      pool.sort((a, b) => along(a) - along(b));
      pool.forEach((c, k) => { grid[c] = k < pool.length / 2 ? i : rival; });
      changed = true;
    }
    if (!changed) break;
  }

  const reach = Math.ceil(strait / cell), near: number[] = [];
  for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++)
    if ((i || j) && Math.hypot(i, j) * cell <= strait) near.push(j * W + i);
  const cellsOf = areas.map(() => [] as number[]);
  grid.forEach((v, c) => { if (v >= 0) cellsOf[v].push(c); });

  return cellsOf.map((cells, i) => {
    // 只跟「別座島」保持距離;太小的島退縮少一點,至少留下一塊
    let kept = cells.filter((c) => near.every((d) => grid[c + d] === i || grid[c + d] === -1));
    if (kept.length < cells.length * 0.35) {
      const close = near.filter((d) => { const y = Math.round(d / W); return Math.hypot(d - y * W, y) * cell <= strait * 0.5; });
      kept = cells.filter((c) => close.every((d) => grid[c + d] === i || grid[c + d] === -1));
    }
    if (kept.length < 9) kept = cells;
    // 狹長或太小的地塊描不出像樣的海岸,往外長到看得見為止(不侵入別座島的領地)
    const wanted = Math.PI * (minRadius * 0.6) ** 2;
    let shape: number[] = largest(kept, W), out: XY[][] = [];
    for (let grow = 0; grow < 8; grow++) {
      const mask = new Set(shape);
      openLagoons(mask, W, Math.max(1, Math.round((strait * 0.6) / cell)));
      out = contours(mask, W).filter((r) => signedArea(r) > 0).sort((a, b) => signedArea(b) - signedArea(a))
        .map((r) => r.map(([x, y]): XY => [x0 + (x + 0.5) * cell, y0 + (y + 0.5) * cell]));
      if (out.reduce((s, r) => s + signedArea(r), 0) >= wanted) break;
      for (const c of shape) for (const d of [1, -1, W, -W]) if (grid[c + d] === i || grid[c + d] === -1) mask.add(c + d);
      if (mask.size === shape.length) break;
      shape = [...mask];
    }
    return out;
  });
}

/** 最大的一塊連通區域,加上面積夠大(四分之一以上)的其他塊 */
function largest(cells: number[], W: number): number[] {
  const left = new Set(cells), groups: number[][] = [];
  for (const start of cells) {
    if (!left.delete(start)) continue;
    const group = [start];
    for (let i = 0; i < group.length; i++)
      for (const d of [1, -1, W, -W]) if (left.delete(group[i] + d)) group.push(group[i] + d);
    groups.push(group);
  }
  groups.sort((a, b) => b.length - a.length);
  return groups.filter((g) => g.length >= groups[0].length * 0.25).flat();
}

/** 小島被大島整圈包住時,從最近的方向替它開一條水道出海 */
function openLagoons(mask: Set<number>, W: number, half: number) {
  for (const hole of contours(mask, W).filter((r) => signedArea(r) < -2)) {
    const cx = Math.round(hole.reduce((s, p) => s + p[0], 0) / hole.length), cy = Math.round(hole.reduce((s, p) => s + p[1], 0) / hole.length);
    const ways = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => {
      let last = 0;
      for (let n = 1, open = 0; open < 25; n++) { if (mask.has((cy + dy * n) * W + cx + dx * n)) { last = n; open = 0; } else open++; }
      return { dx, dy, last };
    }).sort((a, b) => a.last - b.last);
    const { dx, dy, last } = ways[0];
    for (let n = 0; n <= last + 1; n++) for (let k = -half; k <= half; k++)
      mask.delete((cy + dy * n + dx * k) * W + cx + dx * n + dy * k);
  }
}

/** 沿 0.5 等值線描邊(marching squares):外框逆時針(面積為正),內湖順時針 */
function contours(mask: Set<number>, W: number): XY[][] {
  const blur: [number, number][] = [[0, 4], [1, 2], [-1, 2], [W, 2], [-W, 2], [W + 1, 1], [W - 1, 1], [1 - W, 1], [-1 - W, 1]];
  const cache = new Map<number, number>();
  const at = (c: number) => {
    let v = cache.get(c);
    if (v == null) cache.set(c, (v = blur.reduce((s, [d, w]) => s + (mask.has(c + d) ? w : 0), 0) / 16));
    return v;
  };
  const squares = new Set<number>();
  for (const c of mask) for (const d of [0, -1, -W, -W - 1, 1, W, W + 1, W - 1, 1 - W]) squares.add(c + d);
  return trace(at, squares, W, 0.5);
}

/** marching squares 的本體:在格點數值 at 上描出 level 等值線,高的一側在左手邊(座標以格為單位) */
export function trace(at: (c: number) => number, squares: Iterable<number>, W: number, level: number): XY[][] {
  const next = new Map<string, XY[]>(), starts = new Map<string, XY>();
  const id = (p: XY) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
  for (const c of squares) {
    const x = c % W, y = Math.floor(c / W), v = [at(c), at(c + 1), at(c + W + 1), at(c + W)];
    const corner: XY[] = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
    const cross: { p: XY; entering: boolean }[] = [];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      if ((v[i] > level) === (v[j] > level)) continue;
      const t = (level - v[i]) / (v[j] - v[i]);
      cross.push({ p: [corner[i][0] + (corner[j][0] - corner[i][0]) * t, corner[i][1] + (corner[j][1] - corner[i][1]) * t], entering: v[j] > level });
    }
    // 陸地在左手邊:離開陸地的交點 → 進入陸地的交點
    for (let i = 0; i < cross.length; i++) {
      if (cross[i].entering) continue;
      const to = cross[(i + 1) % cross.length];
      (next.get(id(cross[i].p)) ?? next.set(id(cross[i].p), []).get(id(cross[i].p))!).push(to.p);
      starts.set(id(cross[i].p), cross[i].p);
    }
  }
  const rings: XY[][] = [];
  for (const [key, p] of starts) {
    if (!next.get(key)?.length) continue;
    const ring: XY[] = [p];
    let cur = next.get(key)!.pop();
    while (cur && id(cur) !== key) { ring.push(cur); cur = next.get(id(cur))?.pop(); }
    if (ring.length >= 4) rings.push(ring);
  }
  return rings;
}
