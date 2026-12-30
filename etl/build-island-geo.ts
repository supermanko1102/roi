// 島圖地形檔:把生活圈/行政區/軌道/車站簡化成首頁 canvas 用的小檔。
// 每個生活圈、每個行政區都切成一座獨立的島(中間留海峽);land 另存真實輪廓當海床。
// 只含形狀,不含價格;data/*.geojson 更新後手動重跑,產出直接 commit。
//   pnpm etl:island-geo
import fs from "node:fs";
import path from "node:path";
import { CITY_NAMES } from "../src/lib/cities";
import { carveIslands, signedArea, simplify, simplifyRing, toXY, type IslandGeo, type IslandShape, type XY } from "../src/lib/island-geo";

const ROOT = path.join(import.meta.dirname, "..");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, "data", f), "utf-8"));
const round = (p: XY): XY => [Math.round(p[0]), Math.round(p[1])];
const project = (cs: number[][]): XY[] => cs.map(([lng, lat]) => toXY(lng, lat));
const polygons = (g: any): number[][][][] => (g.type === "MultiPolygon" ? g.coordinates : [g.coordinates]);

const ZONE_TOL = 2.5;        // 25 公尺
const DISTRICT_TOL = 10;     // 100 公尺
const RAIL_TOL = 5;
const MIN_DISTRICT_AREA = 5_000;  // 0.5 平方公里:濾掉外海小礁
const MIN_RAIL_LENGTH = 25;       // 250 公尺:濾掉側線碎段

/** 只留主要的幾塊:比最大塊小很多的碎片在這個尺度看不見 */
function rings(geometry: any, tol: number, keep: (area: number, biggest: number) => boolean): XY[][] {
  const all = polygons(geometry).map((poly) => simplifyRing(project(poly[0]), tol)).filter((r) => r.length >= 3);
  const biggest = Math.max(0, ...all.map(signedArea));
  return all.filter((r) => keep(signedArea(r), biggest)).map((r) => r.map(round));
}

/** 真實界線 → 一座座分開的島 */
function islands(shapes: IslandShape[], o: { cell: number; strait: number; minRadius: number }, tol: number): IslandShape[] {
  const carved = carveIslands(shapes.map((s) => s.rings), o);
  return shapes.map((s, i) => {
    const out = carved[i].map((r) => simplifyRing([...r, r[0]], tol).map(round)).filter((r) => r.length >= 4 && signedArea(r) > 0);
    if (!out.length) throw new Error(`${s.key} 沒有切出島`);
    return { ...s, rings: out };
  });
}

const zones = islands(read("zones.geojson").features
  .filter((f: any) => CITY_NAMES.includes(f.properties.city) && f.properties.name)
  .map((f: any) => ({
    key: f.properties.zone_key ?? `${f.properties.city}|${f.properties.name}`,
    name: f.properties.name, city: f.properties.city, district: String(f.properties.district ?? "").split("/")[0],
    rings: rings(f.geometry, 1.5, (a, big) => a >= big * 0.15),
  })), { cell: 4, strait: 9, minRadius: 26 }, ZONE_TOL);

const borders: IslandShape[] = read("districts.geojson").features
  .filter((f: any) => CITY_NAMES.includes(f.properties.city))
  .map((f: any) => ({
    key: `${f.properties.city}|${f.properties.name}`,
    name: f.properties.name, city: f.properties.city, district: f.properties.name,
    rings: rings(f.geometry, DISTRICT_TOL, (a) => a >= MIN_DISTRICT_AREA),
  }));
const districts = islands(borders, { cell: 12, strait: 70, minRadius: 60 }, DISTRICT_TOL);

const length = (l: XY[]) => l.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - l[i - 1][0], p[1] - l[i - 1][1]) : 0), 0);
const rails: XY[][] = read("rail-lines.geojson").features
  .flatMap((f: any) => (f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates))
  .map((l: number[][]) => simplify(project(l), RAIL_TOL))
  .filter((l: XY[]) => length(l) >= MIN_RAIL_LENGTH)
  .map((l: XY[]) => l.map(round));

const stations = read("stations.geojson").features
  .filter((f: any) => (f.properties.kind ?? "station") === "station")
  .map((f: any) => ({
    name: f.properties.name, open: f.properties.status === "operating",
    at: round(toXY(f.geometry.coordinates[0], f.geometry.coordinates[1])),
  }));

const out: IslandGeo = { land: borders.flatMap((b) => b.rings), zones, districts, rails, stations };
const file = path.join(ROOT, "public", "geo", "islands.json");
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out));
console.log(`島圖地形:${zones.length} 生活圈、${districts.length} 行政區、${rails.length} 段軌道、${stations.length} 站,${Math.round(fs.statSync(file).size / 1024)} KB`);
