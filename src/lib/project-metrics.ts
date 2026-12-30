import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { cancelRate, recentPriceUsable, type ProjectMetrics } from "@/lib/metrics-core";

// 建案指標:請求時由原始成交即時算出,不落表(免 migration、資料一更新就跟著變)。
//  - 近一年:成交筆數、中位單價、最近一筆成交日。
//  - 解約率:解約筆數 ÷ (成交+解約)。
// 全量算一次約數百毫秒,行程內快取 10 分鐘;對外回應另有 CDN 快取。

const TTL_MS = 10 * 60 * 1000;

export const projectKey = (city: string, district: string, name: string) => `${city}|${district}|${name}`;

async function compute(): Promise<Map<string, ProjectMetrics>> {
  const [recentRes, projRes] = await Promise.all([
    // 基準日取資料內最新成交日(實登有申報時差),避免「近一年」被今天的日期吃掉一段
    db.execute(sql`
      WITH ref AS (
        SELECT least(max(deal_date), current_date) AS d FROM presale_deals WHERE is_cancelled IS NOT TRUE
      )
      SELECT pd.city, pd.district, pd.project_name AS name,
             count(*) FILTER (WHERE pd.deal_date >= ref.d - interval '12 months' AND pd.unit_price > 0)::int AS recent_n,
             (percentile_cont(0.5) WITHIN GROUP (ORDER BY pd.unit_price)
               FILTER (WHERE pd.deal_date >= ref.d - interval '12 months' AND pd.unit_price > 0))::float AS recent_price,
             to_char(max(pd.deal_date), 'YYYY-MM-DD') AS last_deal
      FROM presale_deals pd CROSS JOIN ref
      WHERE pd.project_name IS NOT NULL AND pd.project_name <> '' AND pd.is_cancelled IS NOT TRUE
      GROUP BY pd.city, pd.district, pd.project_name
    `),
    db.execute(sql`
      SELECT pj.city, pj.district, pj.name,
             pj.unit_price::float AS unit_price,
             coalesce(pj.deal_count, 0)::int AS deal_count, coalesce(pj.cancel_count, 0)::int AS cancel_count
      FROM projects pj WHERE pj.is_demo IS NOT TRUE
    `),
  ]);

  type Recent = { city: string; district: string; name: string; recent_n: number; recent_price: number | null; last_deal: string | null };
  type Proj = { city: string; district: string; name: string; unit_price: number | null; deal_count: number; cancel_count: number };
  const recent = new Map<string, Recent>();
  for (const r of recentRes.rows as Recent[]) recent.set(projectKey(r.city, r.district, r.name), r);
  const projs = projRes.rows as Proj[];

  const out = new Map<string, ProjectMetrics>();
  for (const p of projs) {
    const key = projectKey(p.city, p.district, p.name);
    const r = recent.get(key);
    const recentN = r?.recent_n ?? 0;
    const recentPrice = r && recentPriceUsable(r.recent_price, p.unit_price) ? r.recent_price : null;

    out.set(key, {
      recent_n: recentN,
      recent_price: recentPrice == null ? null : +recentPrice.toFixed(1),
      last_deal: r?.last_deal ?? null,
      cancel_rate: cancelRate(p.deal_count, p.cancel_count),
    });
  }
  return out;
}

let cache: { at: number; value: Promise<Map<string, ProjectMetrics>> } | null = null;

/** 全部建案的指標(key=城市|區|建案名)。失敗不快取,下次請求重算。 */
export function getProjectMetrics(): Promise<Map<string, ProjectMetrics>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const value = compute();
  cache = { at: Date.now(), value };
  value.catch(() => { if (cache?.value === value) cache = null; });
  return value;
}
