import { haversineM } from "@/lib/geo";
import type { IslandProject } from "@/lib/island-core";
import { refKey, type TownHouse } from "@/lib/island-blocks";
import { toXY } from "@/lib/island-geo";
import { NEAR_IC_M, NEAR_METRO_M, TOTAL_FILTERS } from "@/lib/map-const";
import type { PresaleFC, TransportStop } from "@/lib/map-types";
import { ROOM_BANDS, type RoomBand, type RoomFilter } from "@/lib/rooms";
import type { ProjectSummary } from "@/components/product-kit";

// 街道上建案的純運算(不碰 React/DOM):篩選、排序、網址狀態、名牌文字。

/** 幫每個點補上最近車站/交流道的名稱與直線距離(篩選與清單共用同一套口徑)。 */
export function enrichNearestTransport(base: PresaleFC | null, rail: TransportStop[], ic: TransportStop[]): PresaleFC | null {
  if (!base) return null;
  return { ...base, features: base.features.map((f) => {
    const [lng, lat] = f.geometry.coordinates;
    let st: { name: string; line: string; m: number } | null = null;
    for (const s of rail) {
      const m = haversineM(lat, lng, s.lat, s.lng);
      if (!st || m < st.m) st = { name: s.name, line: s.line, m };
    }
    let nearIc: { name: string; m: number } | null = null;
    for (const s of ic) {
      const m = haversineM(lat, lng, s.lat, s.lng);
      if (!nearIc || m < nearIc.m) nearIc = { name: s.name, m };
    }
    return { ...f, properties: {
      ...f.properties,
      ...(st ? { st_name: st.name, st_line: st.line, st_m: Math.round(st.m) } : {}),
      ...(nearIc ? { ic_name: nearIc.name, ic_m: Math.round(nearIc.m) } : {}),
    } };
  }) };
}

export type PointFilter = {
  totalBand: string;
  householdMin: number | null;
  householdMax: number | null;
  nearMetro: boolean;
  nearIC: boolean;
  activeOnly?: boolean;   // 只留近一年有成交的案(還在賣的)
};

/** 清單排序:每一種都對應買家的一個問題;沒有該數字的案一律排最後。 */
export const LIST_SORTS = [
  { key: "recent", label: "最近有成交" },
  { key: "total", label: "總價低" },
  { key: "price", label: "一坪價低" },
] as const;
export type ListSort = (typeof LIST_SORTS)[number]["key"];

export function sortSummaries(list: ProjectSummary[], sort: ListSort): ProjectSummary[] {
  const nullsLast = (a: number | null, b: number | null, dir: 1 | -1) =>
    a == null ? (b == null ? 0 : 1) : b == null ? -1 : (a - b) * dir;
  const byName = (a: ProjectSummary, b: ProjectSummary) => a.name.localeCompare(b.name, "zh-Hant");
  const cmp: Record<ListSort, (a: ProjectSummary, b: ProjectSummary) => number> = {
    recent: (a, b) => String(b.lastDeal ?? "").localeCompare(String(a.lastDeal ?? "")) || b.recentN - a.recentN,
    total: (a, b) => nullsLast(a.total, b.total, 1),
    price: (a, b) => nullsLast(a.price, b.price, 1),
  };
  return [...list].sort((a, b) => cmp[sort](a, b) || byName(a, b));
}

/** 套用總價/總戶數/交通條件。 */
export function filterPoints(base: PresaleFC | null, {
  totalBand, householdMin, householdMax, nearMetro, nearIC, activeOnly,
}: PointFilter): PresaleFC | null {
  if (!base) return null;
  const tf = TOTAL_FILTERS.find((t) => t.key === totalBand)!;
  const feats = base.features
    .filter((f) => {
      const t = f.properties.median_total;
      if (tf.min != null && (t == null || t < tf.min)) return false;
      if (tf.max != null && (t == null || t >= tf.max)) return false;
      const households = f.properties.households;
      if (householdMin != null && (households == null || households < householdMin)) return false;
      if (householdMax != null && (households == null || households > householdMax)) return false;
      if (activeOnly && !(f.properties.recent_n && f.properties.recent_n > 0)) return false;
      return true;
    })
    .filter((f) => !nearMetro || (f.properties.st_m != null && f.properties.st_m <= NEAR_METRO_M))
    .filter((f) => !nearIC || (f.properties.ic_m != null && f.properties.ic_m <= NEAR_IC_M));
  return { ...base, features: feats };
}

/** 看街道時的全部條件:篩選、清單排序 */
export type StreetFilters = PointFilter & { activeOnly: boolean; rooms: RoomFilter; showCancel: boolean; sort: ListSort };
export const NO_FILTERS: StreetFilters = {
  totalBand: "all", householdMin: null, householdMax: null, nearMetro: false, nearIC: false, activeOnly: false,
  rooms: "all", showCancel: false, sort: "recent",
};
/** 清除條件只清篩選,不動使用者選的排序 */
export const clearFilters = (f: StreetFilters): StreetFilters => ({ ...NO_FILTERS, sort: f.sort });
export const countFilters = (f: StreetFilters) => +(f.totalBand !== "all") + +(f.householdMin != null || f.householdMax != null)
  + +(f.rooms !== "all") + +f.nearMetro + +f.nearIC + +f.activeOnly + +f.showCancel;

/** 參數名沿用 2026-12 改版前的地圖,分享出去的舊網址才會繼續有效 */
export function readStreetFilters(q: URLSearchParams): StreetFilters {
  const count = (key: string) => {
    const raw = q.get(key), v = raw == null || raw.trim() === "" ? NaN : Number(raw);
    return Number.isInteger(v) && v > 0 ? Math.min(v, 9_999) : null;
  };
  let householdMin = count("households_min"), householdMax = count("households_max");
  if (householdMin != null && householdMax != null && householdMin > householdMax) [householdMin, householdMax] = [householdMax, householdMin];
  const rooms = q.get("rooms"), budget = q.get("budget"), sort = q.get("sort");
  return {
    totalBand: TOTAL_FILTERS.some((t) => t.key === budget) ? budget! : "all", householdMin, householdMax,
    rooms: ROOM_BANDS.includes(rooms as RoomBand) ? (rooms as RoomBand) : "all",
    nearMetro: q.get("metro") === "1", nearIC: q.get("ic") === "1", activeOnly: q.get("active") === "1", showCancel: q.get("cancel") === "1",
    sort: LIST_SORTS.find((x) => x.key === sort)?.key ?? "recent",
  };
}
export function writeStreetFilters(f: StreetFilters, q: URLSearchParams) {
  if (f.totalBand !== "all") q.set("budget", f.totalBand);
  if (f.rooms !== "all") q.set("rooms", f.rooms);
  if (f.householdMin != null) q.set("households_min", String(f.householdMin));
  if (f.householdMax != null) q.set("households_max", String(f.householdMax));
  for (const [key, on] of [["metro", f.nearMetro], ["ic", f.nearIC], ["active", f.activeOnly], ["cancel", f.showCancel]] as const) if (on) q.set(key, "1");
  if (f.sort !== "recent") q.set("sort", f.sort);
}

/** 近一年樣本夠的案改用近一年的一坪價:同一棟房子遠看近看、牌子和清單都是同一個數字 */
export function withRecentPrices(base: PresaleFC | null, projects: IslandProject[]): PresaleFC | null {
  if (!base) return null;
  const recent = new Map(projects.map((p) => [refKey(p), p.price]));
  return { ...base, features: base.features.map((f) => {
    const price = recent.get(refKey({ city: f.properties.city, district: f.properties.district, name: f.properties.name ?? "" }));
    return price == null ? f : { ...f, properties: { ...f.properties, price } };
  }) };
}

/** 街道上的房子與名牌。牌子寫一坪價;選了房型就改成該房型的總價 */
export function townHouses(shown: PresaleFC, { rooms, showCancel }: Pick<StreetFilters, "rooms" | "showCancel">): TownHouse[] {
  return shown.features.flatMap((f): TownHouse[] => {
    const p = f.properties;
    if (!p.name) return [];
    const fresh = (p.recent_n ?? 0) > 0, cancels = p.cancel_count ?? 0;
    const [text, tone]: [string, TownHouse["tone"]] = showCancel && cancels > 0 ? [`解約 ${cancels} 筆`, "alert"]
      : [rooms !== "all" ? (p.median_total == null ? "—" : `${p.median_total.toLocaleString("en-US")} 萬`) : p.price == null ? "—" : `${p.price}`, fresh ? "plain" : "soft"];
    return [{
      city: p.city, district: p.district, name: p.name, at: toXY(f.geometry.coordinates[0], f.geometry.coordinates[1]),
      price: p.price, deals: p.deal_count, fresh, text, tone,
    }];
  });
}
