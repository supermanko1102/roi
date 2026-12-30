/**
 * 把網站要的東西全部算好,寫成 JSON 檔(預設 .site-data/)。
 * 網站只讀這些檔、不連資料庫;本機開發直接讀這個資料夾,正式環境由 publish-site-data 傳到 R2。
 * 用法:tsx etl/export-site-data.ts [輸出資料夾]
 */
import fs from "node:fs";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import { AGE_BANDS } from "../src/lib/age";
import { CITY_NAMES } from "../src/lib/cities";
import { ROOM_BANDS } from "../src/lib/rooms";
import { SITE_FILES, detailKey, pointsFile } from "../src/lib/site-data";
import { db, district_band_stats, etl_runs, pool, projects, zone_band_stats } from "./site/db";
import { loadIslands } from "./site/islands";
import { loadUnifiedPoints, toFeatureCollection } from "./site/points";
import { loadProjectDetail } from "./site/project-detail";
import { getProjectMetrics } from "./site/project-metrics";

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
  fs.rmSync(path.join(OUT, "projects"), { recursive: true, force: true });  // 已下架的建案不留舊檔
  const metrics = await getProjectMetrics();
  const list = await db.select({
    name: projects.name, city: projects.city, district: projects.district,
    deal_count: projects.deal_count, unit_price: projects.unit_price, lat: projects.lat, is_demo: projects.is_demo,
  }).from(projects).orderBy(projects.city, projects.district, projects.name);
  if (!list.length) throw new Error("資料庫裡沒有建案,不匯出");

  write(SITE_FILES.projectIndex, list.filter((p) => !p.is_demo && p.district).map(({ lat, is_demo, ...p }) => ({ ...p, geo: lat != null })));
  write(SITE_FILES.islands, await loadIslands());
  write(SITE_FILES.districts, await districts());
  write(SITE_FILES.zones, await zones());
  write(SITE_FILES.stations, geojson("stations"));
  write(SITE_FILES.railLines, geojson("rail-lines"));
  for (const rooms of [undefined, ...ROOM_BANDS]) write(pointsFile(rooms), toFeatureCollection(await loadUnifiedPoints({ rooms, kind: "presale" }), metrics));
  const [run] = await db.select({ id: etl_runs.id, git_sha: etl_runs.git_sha, completed_at: etl_runs.completed_at, metrics: etl_runs.metrics })
    .from(etl_runs).where(eq(etl_runs.status, "success")).orderBy(desc(etl_runs.completed_at)).limit(1);
  if (run) write(SITE_FILES.health, run);

  const queue = [...list], packs = new Map<string, string[]>();
  let missing = 0;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let p = queue.pop(); p; p = queue.pop()) {
      const detail = await loadProjectDetail(p.city, p.district, p.name);
      if (!detail) { missing++; continue; }
      const { file, id } = await detailKey(p.city, p.district, p.name);
      packs.set(file, [...packs.get(file) ?? [], `${id} ${JSON.stringify(detail)}`]);
    }
  }));
  if (missing) throw new Error(`${missing} 個建案查不到詳情`);
  fs.mkdirSync(path.join(OUT, "projects"), { recursive: true });
  for (const [file, lines] of packs) fs.writeFileSync(path.join(OUT, file), lines.sort().join("\n"));
  console.log(`[export] ${list.length} 個建案 → ${path.relative(process.cwd(), OUT) || OUT}(${((Date.now() - started) / 1000).toFixed(1)} 秒)`);
}

main().then(() => pool.end()).catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
