import fs from "node:fs";
import path from "node:path";
import { CITIES, CITY_NAMES, MAPS, TAIWAN, cityByName, type AnyMap } from "@/lib/cities";
import { makeContains } from "@/lib/geo";
import { toXY } from "@/lib/island-geo";
import { areaPrice, type IslandArea, type IslandProject, type IslandsPayload, type Place } from "@/lib/island-core";
import { RECENT_MIN_DEALS } from "@/lib/metrics-core";
import { loadUnifiedPoints } from "./points";
import type { SiteFacts } from "./project-detail";
import { getProjectMetrics, projectKey } from "./project-metrics";

// 首頁島圖的數字:每個生活圈/行政區近一年的一坪行情,加上島上的建案。
// 每一帶一份,另有一份「每個縣市一座島」。形狀在 public/geo/{map}.json,用 key 對起來。島的行情只用近一年預售;
// 縣市、行政區寫在實登裡,所有建案都算;生活圈要有精確座標才歸得進去。
// 房子牌子上的價格用建案的主要價格(完工後可能是轉售價),跟放大後、建案頁同一個數字。

type Shape = { key: string; name: string; city: string; contains: (lng: number, lat: number) => boolean };
let shapes: Shape[] | null = null;
function zoneShapes(): Shape[] {
  if (shapes) return shapes;
  const geo = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "zones.geojson"), "utf-8"));
  shapes = (geo.features as any[])
    .filter((f) => CITY_NAMES.includes(f.properties.city) && f.properties.name)
    .map((f) => ({
      key: f.properties.zone_key ?? `${f.properties.city}|${f.properties.name}`, name: f.properties.name, city: f.properties.city,
      contains: makeContains(f.geometry),  // 歸屬看真實界線,不看島圖簡化後的海岸
    }));
  return shapes;
}

export async function loadIslands(facts: Map<string, SiteFacts>): Promise<{ maps: Map<AnyMap, IslandsPayload>; places: Place[] }> {
  const [points, metrics] = await Promise.all([loadUnifiedPoints({ kind: "presale" }), getProjectMetrics()]);
  const located = new Map(points.map((p) => [projectKey(p.city, p.district, p.name ?? ""), [p.lng, p.lat] as [number, number]]));
  type Seen = { project: IslandProject; market: { price: number; deals: number }; at: [number, number] | null };
  const seen: Seen[] = [];
  let asOf: string | null = null;
  for (const [key, m] of metrics) {
    const [city, district, ...name] = key.split("|"), shown = facts.get(key)?.headline.price;
    if (m.recent_n < RECENT_MIN_DEALS || m.recent_price == null) continue;
    if (m.last_deal && (!asOf || m.last_deal > asOf)) asOf = m.last_deal;
    const at = located.get(key) ?? null, xy = at && toXY(at[0], at[1]);
    seen.push({
      project: { name: name.join("|"), city, district, price: +(shown ?? m.recent_price).toFixed(1), deals: m.recent_n, at: xy && [Math.round(xy[0]), Math.round(xy[1])] },
      market: { price: m.recent_price, deals: m.recent_n }, at,
    });
  }

  const maps = new Map<AnyMap, IslandsPayload>(), places: Place[] = [];
  const byCity = CITIES.map((c) => ({ key: c.name, ...areaPrice(seen.filter((s) => s.project.city === c.name).map((s) => s.market)), projects: [] }));
  maps.set(TAIWAN, { as_of: asOf, projects: [], zones: [], districts: byCity.filter((a) => a.deals) });
  for (const a of byCity) places.push({ kind: "city", key: a.key, name: cityByName(a.key)!.display, city: a.key, price: a.price });

  for (const { key: map } of MAPS) {
    const cities = new Set(CITIES.filter((c) => c.map === map).map((c) => c.name)), here = seen.filter((s) => cities.has(s.project.city));
    const build = (key: string, members: number[]): IslandArea => ({
      key, ...areaPrice(members.map((i) => here[i].market)),
      projects: members.sort((a, b) => here[a].project.price - here[b].project.price),
    });
    const byDistrict = new Map<string, number[]>();
    here.forEach(({ project: p }, i) => {
      if (!p.district) return;     // 少數實登沒寫行政區:只算進縣市
      const k = `${p.city}|${p.district}`;
      (byDistrict.get(k) ?? byDistrict.set(k, []).get(k)!).push(i);
    });
    // 近一年沒有建案成交的地方不在清單裡;前端會照形狀檔補成一座沒有標價的島
    const zones = zoneShapes().filter((z) => cities.has(z.city)).flatMap((z) => {
      const members = here.flatMap(({ at }, i) => (at && z.contains(at[0], at[1]) ? [i] : []));
      return members.length ? [{ name: z.name, city: z.city, area: build(z.key, members) }] : [];
    });
    const districts = [...byDistrict].map(([k, members]) => build(k, members));
    maps.set(map, { as_of: asOf, projects: here.map((s) => s.project), zones: zones.map((z) => z.area), districts });
    for (const d of districts) { const [city, name] = d.key.split("|"); if (city !== name) places.push({ kind: "district", key: d.key, name, city, price: d.price }); }
    for (const z of zones) places.push({ kind: "zone", key: z.area.key, name: z.name, city: z.city, price: z.area.price });
  }
  return { maps, places };
}
