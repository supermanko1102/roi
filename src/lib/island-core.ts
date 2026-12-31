import { weightedMedian } from "@/lib/metrics-core";
import type { XY } from "@/lib/island-geo";

// 島圖的純運算(不碰 DB/React/canvas):聚合、網址狀態。

/** 一塊地至少要有幾筆近一年成交才給價格;不足的島仍在,只是低平、不標價 */
export const MIN_AREA_DEALS = 10;

export type IslandLevel = "zone" | "district";

export type IslandProject = {
  name: string; city: string; district: string;
  price: number;                  // 近一年一坪成交中位價(萬)
  deals: number;                  // 近一年成交筆數
  at: XY | null;                  // null=登錄地址只寫到路名,標不出位置:算進行政區行情、列在清單,地圖上不畫房子
};
export type IslandArea = { key: string; price: number | null; deals: number; projects: number[] };
/** 搜尋得到的地名(全台一份) */
export type Place = { kind: "city" | "district" | "zone"; key: string; name: string; city: string; price: number | null };
export type IslandsPayload = { as_of: string | null; projects: IslandProject[]; zones: IslandArea[]; districts: IslandArea[] };

/** 以成交筆數加權的中位價;樣本不足時 price 為 null(島還在,只是不標價) */
export function areaPrice(projects: Pick<IslandProject, "price" | "deals">[]): { price: number | null; deals: number } {
  const deals = projects.reduce((s, p) => s + p.deals, 0);
  const price = deals < MIN_AREA_DEALS ? null : weightedMedian(projects.map((p) => ({ value: p.price, weight: p.deals })));
  return { price: price == null || price <= 0 ? null : +price.toFixed(1), deals };
}

export type IslandState = { level: IslandLevel; area: string | null };
/** 開場先看行政區:島大、好認;生活圈切得細,要看再切 */
export const INITIAL_STATE: IslandState = { level: "district", area: null };

/** 首頁網址參數:lv=層級 at=選中的地。刻意避開街道篩選(map-view 的 writeStreetFilters)沿用的舊參數名;
 *  2026-12 以前的 b(預算)、p(坪數)、h(高度)已經沒有作用,帶著也不影響 */
export function readIslandState(q: URLSearchParams): IslandState {
  return {
    // 以前預設是生活圈、網址不寫 lv:只帶了地名的舊網址照樣開到生活圈
    level: q.get("lv") === "zone" || (q.get("at") && q.get("lv") !== "district") ? "zone" : "district",
    area: q.get("at") || null,
  };
}
export function writeIslandState(s: IslandState): string {
  const q = new URLSearchParams();
  if (s.level !== "district" || s.area) q.set("lv", s.level);
  if (s.area) q.set("at", s.area);
  return q.toString();
}
