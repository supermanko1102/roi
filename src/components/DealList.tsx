import { useMemo, useState } from "react";
import { chipButton, moreButton } from "@/components/frame";
import { fmtP } from "@/components/drawer-kit";
import { getParkingInfo, houseArea, type DealParkingFields } from "@/lib/deal-parking";
import { toHalfWidth, unitLabel } from "@/lib/deal-unit";
import { cn } from "@/lib/utils";

/** 列表的一筆:預售成交,或交屋後的轉售(有門牌、沒有棟戶代號) */
export type ListDeal = DealParkingFields & {
  deal_date: string | null; total_price: number | null; unit_price: number | null; area_ping: number | null;
  rooms: number | null; floor_no: number | null;
  unit_id: string | null; addr: string | null; is_resale: boolean; is_store: boolean;
};

const wan = (v: number | null) => (v == null ? "—" : `${Math.round(v).toLocaleString("en-US")} 萬`);
const FLAT = "坡道平面";
const yearOf = (d: ListDeal) => (d.deal_date ? `${d.deal_date.slice(0, 4)} 年` : "日期未登錄");

/** 車位一句話。九成以上是坡道平面,只有別種才寫出來(坡道平面由列表上方的說明交代) */
export function parkingText(deal: DealParkingFields): string {
  const p = getParkingInfo(deal);
  if (!p.included) return p.known ? "無車位" : "車位未登錄";
  const kind = !p.type || p.type === FLAT ? "" : p.type === "其他" ? "其他種類的" : p.type.replace(/車位$/, "");
  return `含${p.count != null && p.count > 1 ? ` ${p.count} 個` : ""}${kind}車位${p.price > 0 ? ` ${fmtP(p.price)} 萬` : "，價格未拆"}`;
}

/** 幾樓、幾房、幾坪。登錄 0 房的可能是店面或套房,不猜,只是不寫 */
export function specText(d: Pick<ListDeal, "floor_no" | "rooms" | "is_store" | "area_ping" | "parking_area_ping">): string {
  const area = houseArea(d);
  return [d.floor_no != null && `${d.floor_no} 樓`, !!d.rooms && !d.is_store && `${d.rooms} 房`, area != null && `${fmtP(area)} 坪`]
    .filter(Boolean).join("・") || "規格未登錄";
}

/** 列表上方的說明:總價與坪數的口徑,加上這個案的車位種類 */
export function dealNote(deals: DealParkingFields[]): string {
  const parked = deals.map(getParkingInfo).filter((p) => p.included), flat = parked.filter((p) => p.type === FLAT).length;
  if (!parked.length) return "";
  return `總價含車位，坪數和一坪價不含。${flat === parked.length ? "車位都是坡道平面。" : flat > 0 ? "沒寫種類的車位是坡道平面。" : ""}`;
}

/** 可以挑的條件:只列這個案真的有的房型,只有一種就不用挑 */
export function dealFilters(deals: ListDeal[]): { key: string; label: string; deals: ListDeal[] }[] {
  const rooms = (d: ListDeal) => (d.is_store ? 0 : d.rooms ?? 0);
  const kinds = [
    { key: "1", label: "1 房", deals: deals.filter((d) => rooms(d) === 1) },
    { key: "2", label: "2 房", deals: deals.filter((d) => rooms(d) === 2) },
    { key: "3", label: "3 房", deals: deals.filter((d) => rooms(d) === 3) },
    { key: "4", label: "4 房以上", deals: deals.filter((d) => rooms(d) >= 4) },
    { key: "other", label: "其他", deals: deals.filter((d) => rooms(d) === 0) },
    { key: "resale", label: "轉售", deals: deals.filter((d) => d.is_resale) },
  ].filter((k) => k.deals.length > 0 && k.deals.length < deals.length);
  return kinds.length ? [{ key: "all", label: "全部", deals }, ...kinds] : [];
}

/** 一筆成交。窄的時候兩行:左邊是什麼房子、右邊多少錢;寬的時候攤成一行 */
export function DealRow({ deal: d, date }: { deal: ListDeal; date?: string }) {
  return (
    <li className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-baseline gap-x-1 border-0 border-t border-solid border-line py-2 leading-snug tabular-nums @xl:grid-cols-[42px_152px_minmax(0,1fr)_auto_86px_84px] @xl:gap-x-2.5">
      <span className="text-[13px] text-ink-soft">{date ?? (d.deal_date ? `${+d.deal_date.slice(5, 7)}/${+d.deal_date.slice(8, 10)}` : "—")}</span>
      <b className="text-[16px] @xl:whitespace-nowrap @xl:text-[15px]">{specText(d)}</b>
      <b className="text-right text-[17px] @xl:order-last">{wan(d.total_price)}</b>
      <span className="col-start-2 text-[13px] text-ink-soft @xl:contents">
        <span>
          {d.is_resale && <b className="text-amber">{d.is_store ? "店面轉售" : "轉售"} </b>}
          {d.is_resale ? (d.addr ? toHalfWidth(d.addr) : "門牌未登錄") : unitLabel(d.unit_id)}
        </span>
        {!d.is_resale && <span aria-hidden="true" className="@xl:hidden">・</span>}
        <span className={cn("whitespace-nowrap", d.is_resale && "block")}>{parkingText(d)}</span>
      </span>
      <span className="whitespace-nowrap text-right text-[13px] text-ink-soft">一坪 {d.unit_price == null ? "—" : `${fmtP(d.unit_price)} 萬`}</span>
    </li>
  );
}

/** 成交列表:挑房型 → 依年份往回看。deals 要先排好(新的在前) */
export default function DealList({ deals, pageSize }: { deals: ListDeal[]; pageSize: number }) {
  const [kind, setKind] = useState("all");
  const [limit, setLimit] = useState(pageSize);
  const filters = useMemo(() => dealFilters(deals), [deals]);
  const note = useMemo(() => dealNote(deals), [deals]);
  const picked = filters.find((f) => f.key === kind)?.deals ?? deals;
  const years = useMemo(() => {
    const out = new Map<string, ListDeal[]>();
    for (const d of picked) out.set(yearOf(d), [...(out.get(yearOf(d)) ?? []), d]);
    return [...out];
  }, [picked]);
  const rest = picked.length - limit;
  let left = limit;

  return (
    <div className="@container">
      {filters.length > 0 && (
        <div role="group" aria-label="只看某種房型" className="mt-3 flex flex-wrap gap-1.5 max-mob:-mx-4 max-mob:flex-nowrap max-mob:overflow-x-auto max-mob:px-4">
          {filters.map((f) => (
            <button key={f.key} type="button" aria-pressed={f.key === kind} onClick={() => { setKind(f.key); setLimit(pageSize); }} className={cn(chipButton, "flex-none")}>
              {f.label} <span className="font-normal tabular-nums">{f.deals.length}</span>
            </button>
          ))}
        </div>
      )}
      {note && <p className="mt-2.5 text-[13px] leading-normal text-ink-soft">{note}</p>}
      {years.map(([year, all]) => {
        const shown = all.slice(0, Math.max(0, left));
        left -= shown.length;
        return shown.length > 0 && (
          <section key={year} aria-label={year}>
            <h3 className="sticky top-11 z-10 flex items-baseline justify-between bg-white pb-1.5 pt-3.5 text-[15px] font-bold">
              {year}<span className="text-[13px] font-normal tabular-nums text-ink-soft">{all.length} 筆</span>
            </h3>
            <ul className="m-0 list-none p-0">{shown.map((d, i) => <DealRow key={i} deal={d} />)}</ul>
          </section>
        );
      })}
      {rest > 0 && <button type="button" onClick={() => setLimit((n) => n + pageSize)} className={cn(moreButton, "tabular-nums")}>{rest > pageSize ? `再看 ${pageSize} 筆，還有 ${rest.toLocaleString("en-US")} 筆` : `看剩下的 ${rest} 筆`}</button>}
    </div>
  );
}
