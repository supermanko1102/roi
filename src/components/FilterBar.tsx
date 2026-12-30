import type { ReactNode } from "react";
import { chipButton } from "@/components/frame";
import { NEAR_IC_M, TOTAL_FILTERS } from "@/lib/map-const";
import { clearFilters, countFilters, type StreetFilters } from "@/lib/map-view";
import type { RoomFilter } from "@/lib/rooms";
import { cn } from "@/lib/utils";

const ROOMS: [RoomFilter, string][] = [["all", "房型不限"], ["1", "1 房"], ["2", "2 房"], ["3", "3 房"], ["4p", "4 房以上"]];
const field = "h-10 rounded-lg border border-solid border-line bg-white px-2 text-[14px] font-bold text-ink";

const households = (raw: string) => {
  const v = Math.round(Number(raw));
  return raw && Number.isFinite(v) ? Math.min(9_999, Math.max(1, v)) : null;
};

/** 建案清單的篩選,按「篩選」才展開 */
export default function FilterBar({ filters: f, onChange, className }: {
  filters: StreetFilters; onChange: (f: StreetFilters) => void; className?: string;
}) {
  const set = (p: Partial<StreetFilters>) => onChange({ ...f, ...p }), active = countFilters(f);
  return (
    <div role="group" aria-label="篩選建案" className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <select aria-label="成交總價" value={f.totalBand} onChange={(e) => set({ totalBand: e.target.value })} className={`${field} w-[128px]`}>
        {TOTAL_FILTERS.map((t) => <option key={t.key} value={t.key}>{t.key === "all" ? "總價不限" : t.label}</option>)}
      </select>
      <select aria-label="房型" value={f.rooms} onChange={(e) => set({ rooms: e.target.value as RoomFilter })} className={`${field} w-[100px]`}>
        {ROOMS.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
      <div role="group" aria-label="總戶數" className="flex items-center gap-1 text-[14px] font-bold">
        <span aria-hidden="true">戶數</span>
        <input type="number" min="1" max="9999" inputMode="numeric" placeholder="最少" aria-label="最少總戶數" value={f.householdMin ?? ""}
          onChange={(e) => { const min = households(e.target.value); set({ householdMin: min, householdMax: min != null && f.householdMax != null && min > f.householdMax ? min : f.householdMax }); }}
          className={`${field} w-[58px]`} />
        <span aria-hidden="true">到</span>
        <input type="number" min="1" max="9999" inputMode="numeric" placeholder="最多" aria-label="最多總戶數" value={f.householdMax ?? ""}
          onChange={(e) => { const max = households(e.target.value); set({ householdMax: max, householdMin: max != null && f.householdMin != null && max < f.householdMin ? max : f.householdMin }); }}
          className={`${field} w-[58px]`} />
      </div>
      <Switch on={f.nearMetro} onClick={() => set({ nearMetro: !f.nearMetro })}>走路 10 分有捷運</Switch>
      <Switch on={f.nearIC} onClick={() => set({ nearIC: !f.nearIC })}>{NEAR_IC_M / 1000} 公里內有交流道</Switch>
      <Switch on={f.activeOnly} onClick={() => set({ activeOnly: !f.activeOnly })}>近一年有成交</Switch>
      <Switch on={f.showCancel} onClick={() => set({ showCancel: !f.showCancel })}>標出解約案</Switch>
      {active > 0 && <button type="button" onClick={() => onChange(clearFilters(f))} className="h-10 border-0 bg-transparent px-1 text-[14px] font-bold text-ink underline underline-offset-4">清除 {active} 個</button>}
    </div>
  );
}

function Switch({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={chipButton}>{children}</button>
  );
}
