/**
 * 產出 data/districts.geojson(行政區,features 帶 {city, name})與 data/counties.geojson(縣市,features 帶 {name})。
 * 資料源:taiwan-atlas(內政部 2020 界線,npm CDN 的 TopoJSON,已適度簡化)。
 * 新竹市、嘉義市的實登檔沒有分區,直接用縣市界當成一塊,名稱就是市名。
 * COUNTYNAME 用「台北市」寫法 → 以 cities.ts 的 alias 正規化成「臺北市」。
 * 一次性 script;界線更新才要重跑:tsx etl/build-districts.ts
 */
import fs from "node:fs";
import path from "node:path";
import { CITIES } from "../src/lib/cities";
// @ts-expect-error mapshaper 沒有型別定義
import mapshaper from "mapshaper";

const SRC = "https://cdn.jsdelivr.net/npm/taiwan-atlas@2021.9.20";
const DATA = path.join(import.meta.dirname, "..", "data");
// key=taiwan-atlas 的 COUNTYNAME 寫法(台),value=本專案正規名(臺)。
const NAMES = new Map(CITIES.flatMap((c) => [c.name, ...c.aliases].map((n) => [n, c.name] as const)));
/** 台灣本島與鄰近島嶼;東沙、南沙、釣魚台太遠,會把整張島圖縮到看不見 */
const near = ([[[lng, lat]]]: number[][][]) => lng > 118.1 && lng < 122.2 && lat > 21.8 && lat < 25.8;

async function load(file: string, target: string): Promise<any[]> {
  const res = await fetch(`${SRC}/${file}`);
  if (!res.ok) throw new Error(`${file} HTTP ${res.status}`);
  const out = await mapshaper.applyCommands(`-i input.json -o format=geojson target=${target} precision=0.00001 out.geojson`, { "input.json": await res.text() });
  return JSON.parse(out["out.geojson"].toString()).features.flatMap((f: any) => {
    const city = NAMES.get(f.properties.COUNTYNAME);
    if (!city) return [];
    const parts = (f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [f.geometry.coordinates]).filter(near);
    return [{ city, town: f.properties.TOWNNAME, geometry: { type: "MultiPolygon", coordinates: parts } }];
  });
}
const write = (name: string, features: { properties: object; geometry: object }[]) => {
  fs.writeFileSync(path.join(DATA, `${name}.geojson`), JSON.stringify({ type: "FeatureCollection", features: features.map((f) => ({ type: "Feature", ...f })) }));
  console.log(`[districts] ${name} ${features.length} 塊`);
};

async function main() {
  const [counties, towns] = await Promise.all([load("counties-10t.json", "counties"), load("towns-10t.json", "towns")]);
  const whole = new Set(CITIES.filter((c) => c.wholeCity).map((c) => c.name));
  write("counties", counties.map((c) => ({ properties: { name: c.city }, geometry: c.geometry })));
  const districts = [
    ...towns.filter((t) => !whole.has(t.city)).map((t) => ({ properties: { city: t.city, name: t.town === "臺東市" ? "台東市" : t.town }, geometry: t.geometry })),   // 實登寫「台東市」
    ...counties.filter((c) => whole.has(c.city)).map((c) => ({ properties: { city: c.city, name: c.city }, geometry: c.geometry })),
  ];
  for (const c of CITIES) if (!districts.some((d) => d.properties.city === c.name)) throw new Error(`${c.name} 找不到任何行政區`);
  write("districts", districts);
}
main().catch((e) => { console.error(e); process.exit(1); });
