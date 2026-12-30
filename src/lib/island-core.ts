import { weightedMedian } from "@/lib/metrics-core";
import type { XY } from "@/lib/island-geo";

// 島圖的純運算(不碰 DB/React/canvas):聚合、買不買得起、網址狀態。

/** 一塊地至少要有幾筆近一年成交才給價格;不足的島仍在,只是低平、不標價 */
export const MIN_AREA_DEALS = 10;
export const BUDGET = { min: 600, max: 6000, step: 50, initial: 1500 };
export const PING = { min: 12, max: 50, step: 1, initial: 30 };

export type IslandLevel = "zone" | "district";
/** price=一坪越貴越高;area=同樣的錢買得越大越高,買不到的只露出礁石 */
export type IslandHeight = "price" | "area";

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

/** 預算與坪數換算出的一坪上限(萬) */
export const priceCeiling = (budget: number, ping: number) => budget / ping;
export const canAfford = (price: number | null, budget: number, ping: number) => price != null && budget / price >= ping;
export const pingFor = (budget: number, price: number) => budget / price;
/** 要買到指定坪數,預算得拉到多少(進位到滑桿刻度) */
export const budgetToReach = (price: number, ping: number) => Math.ceil((price * ping) / BUDGET.step) * BUDGET.step;

export type IslandState = { budget: number; ping: number; level: IslandLevel; height: IslandHeight; area: string | null };
/** 開場先看行政區:島大、好認;生活圈切得細,要看再切 */
export const INITIAL_STATE: IslandState = {
  budget: BUDGET.initial, ping: PING.initial, level: "district", height: "price", area: null,
};

const bounded = (raw: string | null, r: { min: number; max: number; step: number; initial: number }) => {
  const v = raw == null || raw.trim() === "" ? NaN : Number(raw);
  if (!Number.isFinite(v)) return r.initial;
  return Math.min(r.max, Math.max(r.min, Math.round(v / r.step) * r.step));
};

/** 首頁網址參數:b=預算 p=坪數 lv=層級 h=高度 at=選中的地。刻意避開街道篩選(map-view 的 writeStreetFilters)沿用的舊參數名 */
export function readIslandState(q: URLSearchParams): IslandState {
  return {
    budget: bounded(q.get("b"), BUDGET), ping: bounded(q.get("p"), PING),
    // 以前預設是生活圈、網址不寫 lv:只帶了地名的舊網址照樣開到生活圈
    level: q.get("lv") === "zone" || (q.get("at") && q.get("lv") !== "district") ? "zone" : "district",
    height: q.get("h") === "area" ? "area" : "price",
    area: q.get("at") || null,
  };
}
export function writeIslandState(s: IslandState): string {
  const q = new URLSearchParams();
  if (s.budget !== BUDGET.initial) q.set("b", String(s.budget));
  if (s.ping !== PING.initial) q.set("p", String(s.ping));
  if (s.level !== "district" || s.area) q.set("lv", s.level);
  if (s.height !== "price") q.set("h", s.height);
  if (s.area) q.set("at", s.area);
  return q.toString();
}
