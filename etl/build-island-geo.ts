// 島圖地形檔:把縣市/行政區/生活圈/軌道/車站簡化成首頁 canvas 用的小檔。
// 每一帶一份(MAPS),另有 taiwan.json:每個縣市一座島,座標縮小 8 倍。
// 每個生活圈、每個行政區都切成一座獨立的島(中間留海峽);land 另存真實輪廓當海床。
// 只含形狀,不含價格;data/*.geojson 更新後手動重跑,產出直接 commit。
//   pnpm etl:island-geo
import fs from "node:fs";
import path from "node:path";
import { CITIES, MAPS, TAIWAN, cityByName } from "../src/lib/cities";
import { makeContains } from "../src/lib/geo";
import { carveIslands, signedArea, simplify, simplifyRing, toXY, type IslandGeo, type IslandShape, type XY } from "../src/lib/island-geo";

const ROOT = path.join(import.meta.dirname, "..");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, "data", f), "utf-8"));
const round = (p: XY): XY => [Math.round(p[0]), Math.round(p[1])];
const boxOf = (land: XY[][]): IslandGeo["box"] => { const xs = land.flat().map((p) => p[0]), ys = land.flat().map((p) => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
const project = (cs: number[][], scale = 1): XY[] => cs.map(([lng, lat]) => { const [x, y] = toXY(lng, lat); return [x / scale, y / scale]; });
const polygons = (g: any): number[][][][] => (g.type === "MultiPolygon" ? g.coordinates : [g.coordinates]);

const ZONE_TOL = 2.5;        // 25 公尺
const DISTRICT_TOL = 10;     // 100 公尺
const RAIL_TOL = 5;
const MIN_DISTRICT_AREA = 5_000;  // 0.5 平方公里:濾掉外海小礁
const MIN_RAIL_LENGTH = 25;       // 250 公尺:濾掉側線碎段

/** 只留主要的幾塊:比最大塊小很多的碎片在這個尺度看不見 */
function rings(geometry: any, tol: number, keep: (area: number, biggest: number) => boolean, scale = 1): XY[][] {
  const all = polygons(geometry).map((poly) => simplifyRing(project(poly[0], scale), tol)).filter((r) => r.length >= 3);
  const biggest = Math.max(0, ...all.map(signedArea));
  return all.filter((r) => keep(signedArea(r), biggest)).map((r) => r.map(round));
}

/** 真實界線 → 一座座分開的島 */
function islands(shapes: IslandShape[], o: { cell: number; strait: number; minRadius: number }, tol: number): IslandShape[] {
  if (!shapes.length) return [];
  const carved = carveIslands(shapes.map((s) => s.rings), o);
  return shapes.map((s, i) => {
    const out = carved[i].map((r) => simplifyRing([...r, r[0]], tol).map(round)).filter((r) => r.length >= 4 && signedArea(r) > 0);
    if (!out.length) throw new Error(`${s.key} 沒有切出島`);
    return { ...s, rings: out };
  });
}

const zoneFile = read("zones.geojson"), districtFile = read("districts.geojson"), railFile = read("rail-lines.geojson"), stationFile = read("stations.geojson");
const length = (l: XY[]) => l.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - l[i - 1][0], p[1] - l[i - 1][1]) : 0), 0);
const DIR = path.join(ROOT, "public", "geo");
/** 一條線在陸地上的那幾段 */
function ashoreRuns(line: number[][], here: (p: number[]) => boolean): number[][][] {
  const runs: number[][][] = [];
  let run: number[][] | null = null;
  for (const p of line) {
    if (!here(p)) { run = null; continue; }
    if (!run) runs.push(run = []);
    run.push(p);
  }
  return runs.filter((r) => r.length > 1);
}

function save(map: string, geo: IslandGeo) {
  const file = path.join(DIR, `${map}.json`);
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(geo));
  console.log(`${map}:${geo.zones.length} 生活圈、${geo.districts.length} 島、${geo.rails.length} 段軌道、${geo.stations.length} 站,${Math.round(fs.statSync(file).size / 1024)} KB`);
}

for (const { key: map } of MAPS) {
  const names = CITIES.filter((c) => c.map === map).map((c) => c.name);
  const zones = islands(zoneFile.features
    .filter((f: any) => names.includes(f.properties.city) && f.properties.name)
    .map((f: any) => ({
      key: f.properties.zone_key ?? `${f.properties.city}|${f.properties.name}`,
      name: f.properties.name, city: f.properties.city, district: String(f.properties.district ?? "").split("/")[0],
      rings: rings(f.geometry, 1.5, (a, big) => a >= big * 0.15),
    })), { cell: 4, strait: 9, minRadius: 26 }, ZONE_TOL);
  const borders: IslandShape[] = districtFile.features
    .filter((f: any) => names.includes(f.properties.city))
    .map((f: any) => ({
      key: `${f.properties.city}|${f.properties.name}`,
      name: f.properties.name, city: f.properties.city, district: f.properties.name,
      rings: rings(f.geometry, DISTRICT_TOL, (a) => a >= MIN_DISTRICT_AREA),
    }));
  const land = borders.flatMap((b) => b.rings), box = boxOf(land);
  // 隔壁縣市的軌道、車站不畫,不然會浮在海上
  const inside = districtFile.features.filter((f: any) => names.includes(f.properties.city)).map((f: any) => makeContains(f.geometry));
  const here = ([lng, lat]: number[]) => inside.some((contains: (lng: number, lat: number) => boolean) => contains(lng, lat));
  save(map, {
    scale: 1, box, land, zones, districts: islands(borders, { cell: 12, strait: 70, minRadius: 60 }, DISTRICT_TOL),
    rails: railFile.features
      .flatMap((f: any) => (f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates))
      .flatMap((l: number[][]) => ashoreRuns(l, here))
      .map((l: number[][]) => simplify(project(l), RAIL_TOL))
      .filter((l: XY[]) => length(l) >= MIN_RAIL_LENGTH)
      .map((l: XY[]) => l.map(round)),
    stations: stationFile.features
      .filter((f: any) => (f.properties.kind ?? "station") === "station" && here(f.geometry.coordinates))
      .map((f: any) => ({
        name: f.properties.name, open: f.properties.status === "operating",
        at: round(toXY(f.geometry.coordinates[0], f.geometry.coordinates[1])),
      })),
  });
}

// 全台:金門離本島兩百公里,照實畫會把整張圖縮小,所以搬到澎湖北邊
const SCALE = 8, MOVED: Record<string, [lng: number, lat: number]> = { 金門縣: [1.12, 0.05] };
const counties: IslandShape[] = read("counties.geojson").features.map((f: any) => {
  const name: string = f.properties.name, [dx, dy] = MOVED[name] ?? [0, 0];
  const moved = { type: "MultiPolygon", coordinates: polygons(f.geometry).map((poly) => poly.map((r) => r.map(([x, y]) => [x + dx, y + dy]))) };
  return { key: name, name: cityByName(name)!.display, city: name, district: "", rings: rings(moved, 5, (a, big) => a >= big * 0.04, SCALE) };
});
const land = counties.flatMap((c) => c.rings);
save(TAIWAN, { scale: SCALE, box: boxOf(land), land, zones: [], districts: islands(counties, { cell: 10, strait: 42, minRadius: 62 }, 7), rails: [], stations: [] });
fs.rmSync(path.join(DIR, "islands.json"), { force: true });
