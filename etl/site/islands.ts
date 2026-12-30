import fs from "node:fs";
import path from "node:path";
import { CITY_NAMES } from "@/lib/cities";
import { makeContains } from "@/lib/geo";
import { toXY } from "@/lib/island-geo";
import { areaPrice, type IslandArea, type IslandProject, type IslandsPayload } from "@/lib/island-core";
import { RECENT_MIN_DEALS } from "@/lib/metrics-core";
import { loadUnifiedPoints } from "./points";
import type { SiteFacts } from "./project-detail";
import { getProjectMetrics, projectKey } from "./project-metrics";

// 首頁島圖的數字:每個生活圈/行政區近一年的一坪行情,加上島上的建案。
// 形狀在 public/geo/islands.json,用 key 對起來。島的行情只用近一年預售;
// 房子牌子上的價格用建案的主要價格(完工後可能是轉售價),跟放大後、建案頁同一個數字。

type Shape = { key: string; contains: (lng: number, lat: number) => boolean };
let shapes: Shape[] | null = null;
function zoneShapes(): Shape[] {
  if (shapes) return shapes;
  const geo = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "zones.geojson"), "utf-8"));
  shapes = (geo.features as any[])
    .filter((f) => CITY_NAMES.includes(f.properties.city) && f.properties.name)
    .map((f) => ({
      key: f.properties.zone_key ?? `${f.properties.city}|${f.properties.name}`,
      contains: makeContains(f.geometry),  // 歸屬看真實界線,不看島圖簡化後的海岸
    }));
  return shapes;
}

export async function loadIslands(facts: Map<string, SiteFacts>): Promise<IslandsPayload> {
  const [points, metrics] = await Promise.all([loadUnifiedPoints({ kind: "presale" }), getProjectMetrics()]);
  const projects: IslandProject[] = [], market: { price: number; deals: number }[] = [];
  const where: [number, number][] = [];
  let asOf: string | null = null;
  for (const p of points) {
    if (!p.name) continue;
    const key = projectKey(p.city, p.district, p.name), m = metrics.get(key), shown = facts.get(key)?.headline.price;
    if (!m || m.recent_n < RECENT_MIN_DEALS || m.recent_price == null) continue;
    if (m.last_deal && (!asOf || m.last_deal > asOf)) asOf = m.last_deal;
    const [x, y] = toXY(p.lng, p.lat);
    projects.push({
      name: p.name, city: p.city, district: p.district,
      price: +(shown ?? m.recent_price).toFixed(1), deals: m.recent_n, at: [Math.round(x), Math.round(y)],
    });
    market.push({ price: m.recent_price, deals: m.recent_n });
    where.push([p.lng, p.lat]);
  }

  const build = (key: string, members: number[]): IslandArea => ({
    key, ...areaPrice(members.map((i) => market[i])),
    projects: members.sort((a, b) => projects[a].price - projects[b].price),
  });
  const byDistrict = new Map<string, number[]>();
  projects.forEach((p, i) => {
    const k = `${p.city}|${p.district}`;
    (byDistrict.get(k) ?? byDistrict.set(k, []).get(k)!).push(i);
  });
  // 近一年沒有建案成交的地方不在清單裡;前端會照形狀檔補成一座沒有標價的島
  return {
    as_of: asOf, projects,
    zones: zoneShapes().flatMap((z) => {
      const members = where.flatMap(([lng, lat], i) => (z.contains(lng, lat) ? [i] : []));
      return members.length ? [build(z.key, members)] : [];
    }),
    districts: [...byDistrict].map(([k, members]) => build(k, members)),
  };
}
