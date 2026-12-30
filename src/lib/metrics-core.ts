// 建案指標的純運算(不碰 DB/React):近一年行情、解約率。樣本不足一律回 null,不硬湊。

/** 近一年至少要有幾筆成交,才拿近一年的中位數當這個案的價格 */
export const RECENT_MIN_DEALS = 3;
/** 解約率:成交+解約至少幾筆才算比率 */
export const CANCEL_MIN_TOTAL = 10;
/** 近一年中位價與本案全期中位價差超過這個比例,視為近期紀錄異常(車位/持分等),不採用 */
export const RECENT_SANITY_RATIO = 0.4;
export type ProjectMetrics = {
  recent_n: number;                 // 近一年有效成交筆數
  recent_price: number | null;      // 近一年中位單價(萬/坪,扣車位)
  last_deal: string | null;         // 最近一筆有效成交日
  cancel_rate: number | null;       // 解約筆數 ÷ (成交+解約) %
};

/** 以成交筆數加權的中位數:成交多的建案對「行情」影響較大,接近逐筆合併的中位。 */
export function weightedMedian(items: { value: number; weight: number }[]): number | null {
  const xs = items.filter((i) => i.weight > 0 && Number.isFinite(i.value)).sort((a, b) => a.value - b.value);
  const total = xs.reduce((sum, i) => sum + i.weight, 0);
  if (!xs.length || total <= 0) return null;
  let acc = 0;
  for (const x of xs) {
    acc += x.weight;
    if (acc >= total / 2) return x.value;
  }
  return xs[xs.length - 1].value;
}

/** 近一年價是否可信:與全期中位差太多就不採用 */
export function recentPriceUsable(recentPrice: number | null, overallPrice: number | null): boolean {
  if (recentPrice == null || recentPrice <= 0) return false;
  if (overallPrice == null || overallPrice <= 0) return true;
  return Math.abs(recentPrice / overallPrice - 1) <= RECENT_SANITY_RATIO;
}

export function cancelRate(deals: number, cancels: number): number | null {
  const total = deals + cancels;
  if (total < CANCEL_MIN_TOTAL) return null;
  return +((cancels / total) * 100).toFixed(1);
}

/** 對外顯示的一坪價:近一年樣本夠就用近一年(跟島圖同一個數字),不夠才退回歷來中位數 */
export function headlinePrice(overall: number | null | undefined, m?: Pick<ProjectMetrics, "recent_n" | "recent_price"> | null): { recent: boolean; price: number | null } {
  const recent = m != null && m.recent_n >= RECENT_MIN_DEALS && m.recent_price != null;
  return { recent, price: recent ? m.recent_price : overall == null ? null : +overall };
}
