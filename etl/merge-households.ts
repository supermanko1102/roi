/**
 * 把「一戶登錄成一個建案」的成交併回同一個建案(名稱怎麼拆見 src/lib/household-names.ts)。
 * 戶號移到 unit_id,棟別圖才畫得出來;原本就有 unit_id 的不動。
 * 座標沿用原本任何一戶已經定位好的,projects 其餘的列由下一步 compute-stats 清掉。
 * 用法:tsx etl/merge-households.ts          # dry-run,只印報告
 *      tsx etl/merge-households.ts --apply  # 實際合併
 */
import { createDb } from "../db/client";
import { splitHousehold } from "../src/lib/household-names";

type Named = { city: string; district: string; name: string };

async function main() {
  const apply = process.argv.includes("--apply"), { pool } = createDb();
  const { rows } = await pool.query<Named & { n: number }>(`
    SELECT city, district, project_name AS name, count(*)::int AS n FROM presale_deals
    WHERE project_name IS NOT NULL GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
  const found = rows.flatMap((r) => { const h = splitHousehold(r.city, r.district, r.name); return h ? [{ ...r, ...h }] : []; });
  const groups = Map.groupBy(found, (r) => `${r.city}${r.district}「${r.project}」`);
  for (const [label, g] of groups) console.log(`  ${label}:${g.length} 個名稱、${g.reduce((s, r) => s + r.n, 0)} 筆成交`);
  if (!apply || !found.length) {
    console.log(`[merge-households] ${found.length} 個名稱要併成 ${groups.size} 個建案${apply ? "" : "(dry-run,--apply 才會合併)"}`);
    await pool.end();
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const r of found) {
      const key = [r.project, r.city, r.district, r.name];
      await client.query(`
        UPDATE presale_deals SET project_name = $1, unit_id = coalesce(nullif(unit_id, ''), $5)
        WHERE city = $2 AND district = $3 AND project_name = $4`, [...key, r.unit]);
      // 合併後的建案還沒有列,或有列但沒定位:接手這一戶已經定位好的座標
      await client.query(`
        INSERT INTO projects(name, city, district, lat, lng, is_demo)
        SELECT $1, city, district, lat, lng, false FROM projects
        WHERE city = $2 AND district = $3 AND name = $4 AND lat IS NOT NULL
        ON CONFLICT (city, name, district) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng WHERE projects.lat IS NULL`, key);
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  console.log(`[merge-households] 已把 ${found.length} 個名稱併成 ${groups.size} 個建案;請接著跑 etl:stats 重建 projects`);
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
