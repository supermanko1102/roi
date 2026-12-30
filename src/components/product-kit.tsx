import { useState } from "react";
import { moreButton, shoreRow } from "@/components/frame";
import { cityDisplay } from "@/lib/cities";
import { walkMinutes } from "@/lib/geo";
import { LIST_SORTS, type ListSort } from "@/lib/map-view";
import type { PresaleFeature } from "@/lib/map-types";
import { STAGE_LABEL, type Stage } from "@/lib/stage";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type ProjectSummary = {
  key: string;
  name: string;
  city: string;
  district: string;
  lng: number;
  lat: number;
  price: number | null;
  total: number | null;
  area: number | null;
  deals: number;
  cancels: number;
  stationM: number | null;
  stage: Stage;
  resaleN: number;                 // 價格用轉售時,近兩年轉售筆數
  recentN: number;                 // 近一年成交筆數
  lastDeal: string | null;
  cancelRate: number | null;
};

export function summaryFromFeature(f: PresaleFeature): ProjectSummary {
  const p = f.properties;
  return {
    key: `${p.city}|${p.district}|${p.name}`,
    name: p.name!,
    city: p.city,
    district: p.district,
    lng: +f.geometry.coordinates[0],
    lat: +f.geometry.coordinates[1],
    price: p.price == null ? null : +p.price,
    total: p.median_total == null ? null : +p.median_total,
    area: p.median_area == null ? null : +p.median_area,
    deals: +(p.deal_count ?? 0),
    cancels: +(p.cancel_count ?? 0),
    stationM: p.st_m == null ? null : +p.st_m,
    stage: p.stage,
    resaleN: +(p.resale_n ?? 0),
    recentN: +(p.recent_n ?? 0),
    lastDeal: p.last_deal ?? null,
    cancelRate: p.cancel_rate == null ? null : +p.cancel_rate,
  };
}

const money = (v: number | null) => v == null ? "—" : `${Math.round(v).toLocaleString()} 萬`;
const price = (v: number | null) => v == null ? "—" : `${v.toFixed(1)} 萬/坪`;
const walk = (m: number | null) => m == null ? null : walkMinutes(m);

function EmptyState({ title, hint, large }: { title: string; hint: string; large?: boolean }) {
  return (
    <div className={cn("flex min-h-[190px] flex-col items-center justify-center gap-[7px] p-7 text-center", large && "min-h-[250px]")}>
      <b className="text-sm">{title}</b>
      <span className="max-w-[300px] text-[13.5px] leading-[1.6] text-ink-soft">{hint}</span>
    </div>
  );
}

const compareCell = "min-h-[400px] border border-line p-[19px] max-mob:min-h-[320px] max-mob:flex-[0_0_84%] max-mob:snap-center";

export function ComparePanel({ open, saved, onClose, onRemove, onOpen }: {
  open: boolean; saved: ProjectSummary[]; onClose: () => void;
  onRemove: (p: ProjectSummary) => void; onOpen: (p: ProjectSummary) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent showCloseButton={false}
        overlayClassName="z-70 bg-[#062033]/55 supports-backdrop-filter:backdrop-blur-sm"
        className="z-70 block max-h-[min(760px,calc(100vh-48px))] w-[min(1020px,calc(100vw-48px))] max-w-none gap-0 overflow-y-auto rounded-xl bg-surface p-6 shadow-[0_28px_90px_rgba(0,0,0,.26)] ring-0 sm:max-w-none max-mob:bottom-0 max-mob:left-0 max-mob:top-auto max-mob:w-full max-mob:max-w-full max-mob:translate-x-0 max-mob:translate-y-0 max-mob:max-h-[88vh] max-mob:rounded-b-none max-mob:px-3.5 max-mob:pb-[calc(20px+env(safe-area-inset-bottom))] max-mob:pt-[19px] max-mob:data-open:slide-in-from-bottom-4">
        <div className="mb-[22px] flex items-start justify-between">
          <div>
            <DialogTitle className="mt-[3px] font-display text-[28px] font-black leading-[1.1]">建案比較</DialogTitle>
          </div>
          <DialogClose aria-label="關閉比較"
            render={<Button variant="secondary" size="icon" className="size-9 rounded-full bg-muted text-[21px]" />}>
            ×
          </DialogClose>
        </div>
        {saved.length === 0 ? (
          <EmptyState large title="還沒有比較名單" hint="打開一個建案，按「加入比較」，最多三個。" />
        ) : (
          <div className="grid grid-cols-3 gap-3 max-mob:flex max-mob:snap-x max-mob:snap-mandatory max-mob:overflow-x-auto max-mob:pb-[5px]">
            {saved.map((p) => (
              <article className={cn("relative bg-white", compareCell)} key={p.key}>
                <Button variant="secondary" size="icon-sm" className="absolute right-[13px] top-[13px] size-7 rounded-full bg-[#eef3f6]"
                  onClick={() => onRemove(p)} aria-label={`移除${p.name}`}>×</Button>
                <span className="text-[13px] font-extrabold text-sea">{p.district}</span>
                <h3 className="mb-[7px] mr-7 mt-[5px] min-h-[42px] text-[17px] font-bold leading-[1.35]">{p.name}</h3>
                <Button variant="link" className="mb-[13px] h-auto p-0 text-[13px] font-bold text-sea no-underline hover:underline"
                  onClick={() => onOpen(p)}>查看成交紀錄 →</Button>
                <CompareRow label="狀態" value={STAGE_LABEL[p.stage]} />
                <CompareRow label="成交總價" value={money(p.total)} />
                <CompareRow label="單價" value={price(p.price)} hint={p.resaleN ? `近兩年轉售 ${p.resaleN} 筆` : p.stage === "presale" ? undefined : "預售時的價格"} />
                <CompareRow label="坪數" value={p.area == null ? "—" : `${Math.round(p.area)} 坪`} />
                <CompareRow label="成交樣本" value={`${p.deals} 筆`} hint={p.recentN ? `近一年 ${p.recentN} 筆` : "近一年無成交"} />
                <CompareRow label="最近車站" value={walk(p.stationM) == null ? "—" : `${walk(p.stationM)} 分`} />
                <CompareRow label="解約紀錄" value={p.cancels ? `${p.cancels} 筆` : "未見紀錄"}
                  hint={p.cancelRate ? `佔 ${p.cancelRate.toFixed(1)}%` : undefined} />
              </article>
            ))}
            {Array.from({ length: 3 - saved.length }).map((_, i) => (
              <div className={cn("grid place-items-center border-dashed bg-[#f5f8fa] text-xs text-[#647581]", compareCell)} key={i}>還可加入一個建案</div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CompareRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex justify-between gap-3 border-t border-[#e6edf1] py-2.5 text-[13.5px]">
      <span className="text-ink-soft">{label}</span>
      <span className="text-right">
        <b className="num">{value}</b>
        {hint && <small className="block text-[12px] text-ink-soft">{hint}</small>}
      </span>
    </div>
  );
}

/** 排序(清單共用) */
export function SortSelect({ sort, setSort }: { sort: ListSort; setSort: (s: ListSort) => void }) {
  return (
    <label className="flex items-center gap-2 text-[14px]">排序
      <select value={sort} onChange={(e) => setSort(e.target.value as ListSort)}
        className="h-10 rounded-lg border border-line bg-white px-2 text-[15px] font-bold text-ink">
        {LIST_SORTS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
  );
}

/** 建案清單的一列:名稱、一坪價、近一年成交;有解約才多一行 */
export function ProjectRow({ project: p, onOpen, onPoint }: {
  project: ProjectSummary; onOpen: (p: ProjectSummary) => void; onPoint?: (p: ProjectSummary | null) => void;
}) {
  return (
    <button type="button" onClick={() => onOpen(p)} className={cn(shoreRow, "items-start")}
      onMouseEnter={() => onPoint?.(p)} onMouseLeave={() => onPoint?.(null)} onFocus={() => onPoint?.(p)} onBlur={() => onPoint?.(null)}>
      <span className="min-w-0 flex-1">
        <b className="block truncate text-[16px]">{p.name}</b>
        <span className="block text-[13px] text-ink-soft">
          {cityDisplay(p.city)}{p.district}・{STAGE_LABEL[p.stage]}・{p.recentN > 0 ? `近一年 ${p.recentN} 筆` : p.lastDeal ? `最後成交 ${p.lastDeal.slice(0, 7)}` : `${p.deals} 筆`}
        </span>
        {p.cancels > 0 && <span className="mt-0.5 block text-[13px] text-[#a23e2d]">解約 {p.cancels} 筆</span>}
      </span>
      <span className="flex-none text-right tabular-nums">
        <b className="block text-[16px]">{p.price == null ? "—" : `${p.price.toFixed(1)} 萬`}</b>
        <span className="block text-[13px] text-ink-soft">{p.total == null ? "" : `一戶約 ${Math.round(p.total).toLocaleString()} 萬`}</span>
      </span>
    </button>
  );
}

const LIST_PAGE = 30;

/** 岸邊的建案清單:篩選後 →(可選)限縮到目前地圖範圍 → 排序 */
export function ProjectList({ projects, total, sort, setSort, scopeToView, setScopeToView, onOpen, onPoint, loading }: {
  projects: ProjectSummary[]; total: number;
  sort: ListSort; setSort: (s: ListSort) => void;
  scopeToView: boolean; setScopeToView: (v: boolean) => void;
  onOpen: (p: ProjectSummary) => void; onPoint?: (p: ProjectSummary | null) => void; loading: boolean;
}) {
  const [limit, setLimit] = useState(LIST_PAGE);
  const shown = projects.slice(0, limit), rest = projects.length - shown.length;
  if (loading) return <p role="status" className="py-10 text-center text-[15px] text-ink-soft">建案資料載入中…</p>;
  return (
    <section aria-label="建案清單">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <label className="flex min-h-10 cursor-pointer items-center gap-2 text-[14px]">
          <input type="checkbox" checked={scopeToView} onChange={(e) => { setScopeToView(e.target.checked); setLimit(LIST_PAGE); }} className="size-[18px] accent-deep" />
          只列畫面範圍內
        </label>
        <SortSelect sort={sort} setSort={(s) => { setSort(s); setLimit(LIST_PAGE); }} />
      </div>
      {projects.length === 0 && (
        <EmptyState title="這個範圍沒有符合的建案" hint={total > 0 ? "把地圖移開或縮小，或放寬下面的條件。" : "放寬下面的條件再試試。"} />
      )}
      {shown.map((p) => <ProjectRow key={p.key} project={p} onOpen={onOpen} onPoint={onPoint} />)}
      {rest > 0 && <button type="button" onClick={() => setLimit((n) => n + LIST_PAGE)} className={moreButton}>再看 {Math.min(LIST_PAGE, rest)} 個，還有 {rest.toLocaleString()} 個</button>}
    </section>
  );
}
