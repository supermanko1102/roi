/**
 * 把網站要的東西全部算好,寫成 JSON 檔(預設 .site-data/)。
 * 網站只讀這些檔、不連資料庫;本機開發直接讀這個資料夾,正式環境由 publish-site-data 傳到 R2。
 * 用法:tsx etl/export-site-data.ts [輸出資料夾]
 */
import fs from "node:fs";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import { AGE_BANDS } from "../src/lib/age";
import { CITIES, CITY_NAMES, MAPS } from "../src/lib/cities";
import { ROOM_BANDS } from "../src/lib/rooms";
import { SITE_FILES, detailKey, islandsFile, pointsFile } from "../src/lib/site-data";
import { db, district_band_stats, etl_runs, pool, projects, zone_band_stats } from "./site/db";
import { loadIslands } from "./site/islands";
import { loadUnifiedPoints, toFeatureCollection } from "./site/points";
import { loadProjectDetail, type SiteFacts } from "./site/project-detail";
import { getProjectMetrics, projectKey } from "./site/project-metrics";

const OUT = path.resolve(process.argv[2] ?? ".site-data"), WORKERS = 8, MIN_SAMPLES = 5;

const geojson = (name: string) => JSON.parse(fs.readFileSync(path.join("data", `${name}.geojson`), "utf-8"));
function write(key: string, value: unknown) {
  const file = path.join(OUT, key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

/** 區界 + 屋齡帶中位單價(萬/坪、扣車位);樣本不足時單價給 null */
async function districts() {
  const geo = geojson("districts"), stats = new Map((await db.select().from(district_band_stats)).map((r) => [`${r.city}|${r.district}|${r.band}`, r]));
  geo.features = geo.features.filter((f: any) => CITY_NAMES.includes(f.properties.city));
  for (const f of geo.features) {
    const { city, name } = f.properties, props: Record<string, unknown> = { city, name };
    for (const band of ["all", ...AGE_BANDS]) {
      const r = stats.get(`${city}|${name}|${band}`);
      props[`price_${band}`] = r && r.samples >= MIN_SAMPLES && r.median_unit_price != null ? +r.median_unit_price.toFixed(1) : null;
      props[`n_${band}`] = r?.samples ?? 0;
    }
    f.properties = props;
  }
  return geo;
}

/** 重劃區/生活圈:官方 GIS 邊界 + ETL 預算的 zone_band_stats */
async function zones() {
  const geo = geojson("zones"), stats = new Map((await db.select().from(zone_band_stats)).map((r) => [`${r.city}|${r.zone}|${r.band}`, r]));
  geo.features = geo.features.filter((f: any) => CITY_NAMES.includes(f.properties.city));
  for (const f of geo.features) for (const band of ["all", ...AGE_BANDS]) {
    const r = stats.get(`${f.properties.city}|${f.properties.name}|${band}`);
    f.properties[`price_${band}`] = r?.median_unit_price ?? null;
    f.properties[`n_${band}`] = r?.samples ?? 0;
  }
  return geo;
}

async function main() {
  const started = Date.now();
  for (const dir of ["projects", "points", "islands"]) fs.rmSync(path.join(OUT, dir), { recursive: true, force: true });  // 已下架的不留舊檔
  const metrics = await getProjectMetrics();
  const list = await db.select({
    name: projects.name, city: projects.city, district: projects.district,
    deal_count: projects.deal_count, unit_price: projects.unit_price, lat: projects.lat, is_demo: projects.is_demo,
  }).from(projects).orderBy(projects.city, projects.district, projects.name);
  if (!list.length) throw new Error("資料庫裡沒有建案,不匯出");

  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);   // 台灣日期
  const dataDate = [...metrics.values()].reduce((a, m) => (m.last_deal && m.last_deal > a && m.last_deal <= today ? m.last_deal : a), "") || today;
  // 先算每個建案,地圖、清單、搜尋再用同一組分類與價格
  const queue = [...list], packs = new Map<string, string[]>(), facts = new Map<string, SiteFacts>();
  let missing = 0;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let p = queue.pop(); p; p = queue.pop()) {
      const found = await loadProjectDetail(p.city, p.district, p.name, today, dataDate);
      if (!found) { missing++; continue; }
      const { detail, site } = found;
      facts.set(projectKey(p.city, p.district, p.name), site);
      const { file, id } = await detailKey(p.city, p.district, p.name);
      packs.set(file, [...packs.get(file) ?? [], `${id} ${JSON.stringify(detail)}`]);
    }
  }));
  if (missing) throw new Error(`${missing} 個建案查不到詳情`);
  fs.mkdirSync(path.join(OUT, "projects"), { recursive: true });
  for (const [file, lines] of packs) fs.writeFileSync(path.join(OUT, file), lines.sort().join("\n"));
  write(SITE_FILES.projectIndex, list.filter((p) => !p.is_demo && p.district).map(({ lat, is_demo, unit_price, ...p }) => ({
    ...p, geo: lat != null, unit_price: facts.get(projectKey(p.city, p.district, p.name))!.headline.price,
  })));
  const { maps, places } = await loadIslands(facts);
  for (const [map, payload] of maps) write(islandsFile(map), payload);
  write(SITE_FILES.places, places);
  write(SITE_FILES.districts, await districts());
  write(SITE_FILES.zones, await zones());
  write(SITE_FILES.stations, geojson("stations"));
  write(SITE_FILES.railLines, geojson("rail-lines"));
  const mapOf = new Map(CITIES.map((c) => [c.name, c.map]));
  for (const rooms of [undefined, ...ROOM_BANDS]) {
    const all = await loadUnifiedPoints({ rooms, kind: "presale" });
    for (const { key } of MAPS) write(pointsFile(key, rooms), toFeatureCollection(all.filter((p) => mapOf.get(p.city) === key), facts, metrics, rooms));
  }
  const [run] = await db.select({ id: etl_runs.id, git_sha: etl_runs.git_sha, completed_at: etl_runs.completed_at, metrics: etl_runs.metrics })
    .from(etl_runs).where(eq(etl_runs.status, "success")).orderBy(desc(etl_runs.completed_at)).limit(1);
  if (run) write(SITE_FILES.health, run);

  console.log(`[export] ${list.length} 個建案 → ${path.relative(process.cwd(), OUT) || OUT}(${((Date.now() - started) / 1000).toFixed(1)} 秒)`);
}

main().then(() => pool.end()).catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
