import { cityByName, type AnyMap, type MapKey } from "@/lib/cities";
import { inRing } from "@/lib/geo";
import { signedArea, type IslandGeo, type XY } from "@/lib/island-geo";
import type { IslandLevel, IslandProject, IslandsPayload } from "@/lib/island-core";

// 形狀(靜態檔)+行情(API)→ 一座座島:位置、高度、島上的房子/軌道/車站。純運算,怎麼畫在 island-world.ts。

// 地形的高低只講一件事:一坪多少錢。高度跟單價成正比,行政區和生活圈同一把尺。
/** 一坪每貴 1 萬,地形高多少(看整片海時約等於 px) */
export const RISE = 0.36;
/** 沒有行情的島:一片低平的沙洲 */
const LOW = 4;

export type Camera = { x: number; y: number; w: number };

export type Block = {
  key: string; name: string; label: string; city: string; district: string;
  rings: XY[][]; box: [number, number, number, number]; cx: number; cy: number; area: number;
  price: number | null; deals: number; projects: IslandProject[];
  plots: (XY | null)[];         // 每個建案的房子位置(與 projects 同序,稍微散開才不會疊在一起);null=標不出位置
  rails: XY[][]; stations: { name: string; open: boolean; at: XY }[];
  z: number;                    // 目前高度(動畫中會變)
  gap: number;                  // 島上房子之間的距離,決定房子蓋多大
  far?: boolean;                // 不屬於這張圖的縣市,當遠景;點了或走過去就換到那一帶
};
export type SceneInput = {
  selected: string | null;      // 登上的島
  marked?: ProjectRef | null;   // 要特別標出來的建案
};
/** 建案的身分:城市+行政區+名稱(跟網址同一組自然鍵) */
export type ProjectRef = { city: string; district: string; name: string };
export const refKey = (p: ProjectRef) => `${p.city}|${p.district}|${p.name}`;
export type Hit = { area: string } | { project: ProjectRef };

/** 放大到街道後的房子:每個有座標的建案都在,站在真正的位置上 */
export type TownHouse = ProjectRef & {
  at: XY; price: number | null; deals: number;
  fresh: boolean;               // 近一年有成交
  text: string;                 // 名牌上名稱後面那段
  tone: "plain" | "soft" | "alert";
};
/** 街道上的車站與交流道(真正的位置;島圖遠看時的車站會挪到岸上) */
export type Stop = { name: string; at: XY; color: string; open: boolean; road: boolean };
/** 鏡頭停下來時回報給版面的事 */
export type View = {
  lng: number; lat: number; zoom: number;
  bounds: [west: number, south: number, east: number, north: number];
  streets: boolean;             // 已經近到看得到街道
  area: string | null;          // 人在哪座島上
  into: MapKey | null;          // 全台圖上已經放大到這一帶
  out: boolean;                 // 在一帶裡已經縮到底
};

const boxOf = (rings: XY[][]): [number, number, number, number] => {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) for (const [x, y] of r) {
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
  }
  return b;
};
export const onLand = (p: XY, rings: XY[][]) => rings.some((r) => inRing(p[0], p[1], r));

/** 島比真實界線小一圈(四周是海峽):落在水裡的點拉回最近的岸上。回傳位置與拉動距離 */
function ashore(p: XY, rings: XY[][]): { at: XY; moved: number } {
  if (onLand(p, rings)) return { at: p, moved: 0 };
  let best: XY = rings[0][0], gap = Infinity, home = rings[0];
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [ax, ay] = r[j], dx = r[i][0] - ax, dy = r[i][1] - ay, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len)) : 0;
    const q: XY = [ax + dx * t, ay + dy * t], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < gap) { gap = d; best = q; home = r; }
  }
  const c = boxOf([home]);
  const inland: XY = [best[0] + ((c[0] + c[2]) / 2 - best[0]) * 0.12, best[1] + ((c[1] + c[3]) / 2 - best[1]) * 0.12];
  return { at: onLand(inland, rings) ? inland : best, moved: gap };
}

/** 把靠太近的房子推開一點點,仍留在島上 */
function spread(points: XY[], rings: XY[][], gap: number): XY[] {
  const out = points.map(([x, y], i): XY => [x + Math.cos(i * 2.4) * 0.01, y + Math.sin(i * 2.4) * 0.01]);
  for (let round = 0; round < 24; round++) {
    const moved = new Set<number>();
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
      const dx = out[j][0] - out[i][0], dy = out[j][1] - out[i][1], d = Math.hypot(dx, dy) || 0.01;
      if (d >= gap) continue;
      const push = (gap - d) / 2 / d;
      out[i] = [out[i][0] - dx * push, out[i][1] - dy * push]; out[j] = [out[j][0] + dx * push, out[j][1] + dy * push];
      moved.add(i).add(j);
    }
    for (const i of round ? moved : out.keys()) out[i] = ashore(out[i], rings).at;
    if (!moved.size) break;
  }
  return out;
}

/** 形狀(靜態檔)+行情(API)→ 可以畫的島。每塊地都有島;沒有足夠成交的就低平、不標價 */
export function buildBlocks(geo: IslandGeo, data: IslandsPayload, level: IslandLevel): Block[] {
  const stats = new Map((level === "zone" ? data.zones : data.districts).map((a) => [a.key, a]));
  const blocks = (level === "zone" ? geo.zones : geo.districts).map((s): Block => {
    const a = stats.get(s.key), main = boxOf([s.rings[0]]), box = boxOf(s.rings);
    const area = s.rings.reduce((sum, r) => sum + signedArea(r), 0);
    const projects = (a?.projects ?? []).map((i) => data.projects[i]);
    const sites = projects.flatMap((p) => (p.at ? [p.at] : []));
    const span = Math.max(box[2] - box[0], box[3] - box[1]);
    const gap = Math.min(0.62 * Math.sqrt(area / Math.max(1, sites.length)), span * 0.1);
    const spots = spread(sites.map((at) => ashore(at, s.rings).at), s.rings, gap);
    let next = 0;
    return {
      key: s.key, name: s.name, label: s.name.replace("重劃區", "").replace("新市鎮", ""),
      city: s.city, district: s.district, rings: s.rings, box, area,
      cx: (main[0] + main[2]) / 2, cy: (main[1] + main[3]) / 2,
      price: a?.price ?? null, deals: a?.deals ?? 0, projects, gap,
      plots: projects.map((p) => (p.at ? spots[next++] : null)),
      rails: [], stations: [], z: 0,
    };
  }).sort((a, b) => b.cy - a.cy);

  const at = (p: XY) => blocks.find((b) =>
    p[0] >= b.box[0] && p[0] <= b.box[2] && p[1] >= b.box[1] && p[1] <= b.box[3] && onLand(p, b.rings));
  // 軌道跟著所在的島一起升起:沿線取樣,換島就換一段
  for (const line of geo.rails) {
    let run: XY[] | null = null, own: Block | undefined;
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1], [bx, by] = line[i];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 12));
      for (let k = 0; k <= n; k++) {
        const p: XY = [ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n], b = at(p);
        if (b !== own) { own = b; run = b ? [] : null; if (b && run) b.rails.push(run); }
        run?.push(p);
      }
    }
  }
  // 車站常在交界上,靠近岸邊(400 公尺內)就算島上的
  for (const s of geo.stations) {
    const own = at(s.at);
    if (own) { own.stations.push(s); continue; }
    let best: { b: Block; at: XY; moved: number } | null = null;
    for (const b of blocks) {
      if (s.at[0] < b.box[0] - 40 || s.at[0] > b.box[2] + 40 || s.at[1] < b.box[1] - 40 || s.at[1] > b.box[3] + 40) continue;
      const near = ashore(s.at, b.rings);
      if (near.moved <= 40 && (!best || near.moved < best.moved)) best = { b, ...near };
    }
    best?.b.stations.push({ ...s, at: best.at });
  }
  return blocks;
}

/** 站在一帶裡看得到的其他縣市:從全台那張圖借來,放大回真正的大小。金門在全台圖上不在真正的位置,不借 */
export function farBlocks(taiwan: IslandGeo, data: IslandsPayload, map: AnyMap): Block[] {
  const k = taiwan.scale, big = ([x, y]: XY): XY => [x * k, y * k];
  return buildBlocks(taiwan, data, "district").flatMap((b): Block[] => {
    const home = cityByName(b.city)?.map;
    if (home === map || home === "kinmen" || map === "kinmen") return [];
    const [x0, y0] = big([b.box[0], b.box[1]]), [x1, y1] = big([b.box[2], b.box[3]]);
    return [{ ...b, rings: b.rings.map((r) => r.map(big)), box: [x0, y0, x1, y1], cx: b.cx * k, cy: b.cy * k, area: b.area * k * k, projects: [], plots: [], far: true }];
  });
}

/** 高度只講價格。登上一座島時,其他島放低讓開,但還留在原地 */
export function targetHeight(b: Pick<Block, "key" | "price">, landed: string | null = null): number {
  const own = b.price == null ? LOW : b.price * RISE;
  return landed && b.key !== landed ? Math.max(LOW, own * 0.35) : own;
}
