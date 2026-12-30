import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, X } from "lucide-react";
import { Segmented, moreButton, shoreRow } from "@/components/frame";
import { cityDisplay } from "@/lib/cities";
import {
  BUDGET, MIN_AREA_DEALS, PING, budgetToReach, canAfford, pingFor, priceCeiling, type IslandProject, type IslandState,
} from "@/lib/island-core";
import type { Block, ProjectRef } from "@/lib/island-blocks";
import { TIER } from "@/lib/island-terrain";
import { projectPath } from "@/lib/project-url";
import { cn } from "@/lib/utils";

// 首頁平常只有地圖。這裡的東西都是點了才從旁邊(手機從底下)出來,關掉就還給地圖。

export const PANEL_WIDTH = 420, SHEET_RATIO = 0.62;
export const wan = (n: number) => Math.round(n).toLocaleString("en-US");
const SHOWN_AREAS = 8, SHOWN_PROJECTS = 6;

export function Panel({ title, sub, back, onClose, children }: {
  title: string; sub?: ReactNode; back?: boolean; onClose: () => void; children: ReactNode;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <aside data-over-map aria-label={title} style={{ "--panel": `${PANEL_WIDTH}px`, "--sheet": `${SHEET_RATIO * 100}svh` } as React.CSSProperties}
      className="absolute inset-y-0 right-0 z-30 flex w-(--panel) animate-drawer-in flex-col bg-white text-ink max-mob:inset-x-0 max-mob:top-auto max-mob:h-(--sheet) max-mob:w-auto max-mob:animate-drawer-up max-mob:rounded-t-2xl">
      <div className="flex flex-none items-start gap-3 px-5 pb-3 pt-4 max-mob:px-4 max-mob:pt-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-[26px] font-black leading-[1.2] text-balance max-mob:text-[22px]">{title}</h2>
          {sub && <p className="mt-0.5 text-[14px] text-ink-soft">{sub}</p>}
        </div>
        <button type="button" onClick={onClose} aria-label={back ? "回清單" : "關閉"}
          className="grid size-11 flex-none place-items-center rounded-full border-0 bg-foam text-ink hover:bg-line">
          {back ? <ArrowLeft className="size-5" /> : <X className="size-5" />}
        </button>
      </div>
      <div key={title} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6 pt-1 max-mob:px-4">{children}</div>
    </aside>
  );
}

/** 設定預算,以及這個預算買得起的地方 */
export function BudgetPanel({ state, patch, within, all, unit, asOf, onPick, whole }: {
  state: IslandState; patch: (p: Partial<IslandState>) => void; within: Block[]; all: Block[]; unit: string; asOf: string | null; onPick: (b: Block) => void;
  whole: boolean;                // 正在看全台:一座島就是一個縣市,沒得選
}) {
  const { budget, ping, height, level } = state;
  return (
    <>
      <Slider id="budget" label="房屋總價，車位另計" text={`${wan(budget)} 萬`} range={BUDGET} value={budget} onChange={(v) => patch({ budget: v })} />
      <Slider id="ping" label="至少要幾坪" text={`${ping} 坪`} range={PING} value={ping} onChange={(v) => patch({ ping: v })} className="mt-2" />
      <div className="mb-6 mt-3 flex flex-wrap gap-2">
        <Segmented label="牌子上的數字" value={height} onChange={(v) => patch({ height: v })} options={[["price", "一坪單價"], ["area", "買得到幾坪"]]} />
        {!whole && <Segmented label="一座島代表" value={level} onChange={(v) => patch({ level: v })} options={[["zone", "生活圈"], ["district", "行政區"]]} />}
      </div>
      <AreaList within={within} all={all} state={state} unit={unit} onPick={onPick} onBudget={(v) => patch({ budget: Math.min(BUDGET.max, v) })} />
      <p className="mt-4 text-[13px] leading-relaxed text-ink-soft">
        這組條件的一坪上限是 {priceCeiling(budget, ping).toFixed(1)} 萬。地形每高一階，一坪貴 {TIER} 萬；綠色長到你的預算為止，整座島綠到頂就是買得起。
        坪數為權狀坪，價格是近一年預售成交的中位數，大樓和透天一起算{asOf ? `，資料到 ${asOf.replaceAll("-", "/")}` : ""}，成交不到 {MIN_AREA_DEALS} 筆的不標價，畫成平坦的沙洲。來源：內政部實價登錄。
      </p>
    </>
  );
}

function Slider({ id, label, text, range, value, onChange, className }: {
  id: string; label: string; text: string; range: { min: number; max: number; step: number };
  value: number; onChange: (v: number) => void; className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex justify-between gap-3 font-bold">
        <label htmlFor={id}>{label}</label><output htmlFor={id} className="tabular-nums">{text}</output>
      </div>
      <input id={id} type="range" min={range.min} max={range.max} step={range.step} value={value} aria-valuetext={text}
        onChange={(e) => onChange(+e.target.value)} className="block h-8 w-full accent-deep" />
    </div>
  );
}

function AreaList({ within, all, state, unit, onPick, onBudget }: {
  within: Block[]; all: Block[]; state: IslandState; unit: string;
  onPick: (b: Block) => void; onBudget: (v: number) => void;
}) {
  const [every, setEvery] = useState(false);
  const priced = all.filter((b): b is Block & { price: number } => b.price != null);
  if (!priced.length) return <p className="text-[15px] leading-relaxed">這一帶近一年的預售成交太少，還算不出可靠的行情。</p>;
  if (!within.length) {
    const nearest = priced.reduce((a, b) => (b.price < a.price ? b : a)), need = budgetToReach(nearest.price, state.ping);
    return (
      <div>
        <h2 className="font-display text-[20px] font-black leading-tight">這個條件還買不到</h2>
        <p className="mt-2 text-[15px] leading-relaxed">最便宜的是{cityDisplay(nearest.city)}{nearest.name}，一坪約 {nearest.price} 萬，買 {state.ping} 坪要 {wan(need)} 萬。</p>
        {need <= BUDGET.max && <RaiseButton need={need} onBudget={onBudget} />}
      </div>
    );
  }
  const ranked = [...within].sort((a, b) => b.deals - a.deals || a.price! - b.price!);
  return (
    <div>
      <h2 className="mb-2 font-display text-[20px] font-black leading-tight">買得起的 {ranked.length} 個{unit}，成交多的在前</h2>
      {(every ? ranked : ranked.slice(0, SHOWN_AREAS)).map((b) => (
        <button key={b.key} type="button" onClick={() => onPick(b)} className={shoreRow}>
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[16px]">{b.name}</b>
            <span className="block truncate text-[13px] text-ink-soft">
              {unit === "縣市" ? "" : `${cityDisplay(b.city)}${b.district !== b.name ? b.district : ""}，`}近一年 {b.deals.toLocaleString()} 筆
            </span>
          </span>
          <span className="flex-none text-right tabular-nums">
            <b className="block text-[16px] text-land">{Math.floor(pingFor(state.budget, b.price!))} 坪</b>
            <span className="block text-[13px] text-ink-soft">一坪 {b.price} 萬</span>
          </span>
        </button>
      ))}
      {!every && ranked.length > SHOWN_AREAS && (
        <button type="button" onClick={() => setEvery(true)} className={moreButton}>
          看全部 {ranked.length} 個{unit}
        </button>
      )}
    </div>
  );
}

function RaiseButton({ need, onBudget }: { need: number; onBudget: (v: number) => void }) {
  return (
    <button type="button" onClick={() => onBudget(need)}
      className="mt-3 min-h-12 w-full rounded-lg border-0 bg-sun px-3 text-[16px] font-bold text-ink">
      把預算拉到 {wan(need)} 萬
    </button>
  );
}

/** 登上一座島。children=放大到街道後的完整清單;還沒放大時先列島上近一年賣得動的案 */
export function AreaPanel({ block: b, state, onBudget, onOpen, onPoint, onStreets, children }: {
  block: Block; state: IslandState; onBudget: (v: number) => void; onOpen: (p: ProjectRef) => void;
  onPoint: (p: IslandProject | null) => void; onStreets: () => void; children?: ReactNode;
}) {
  const [every, setEvery] = useState(false);
  useEffect(() => setEvery(false), [b.key]);
  const { budget, ping } = state;
  const stations = [...new Set(b.stations.map((s) => (s.open ? s.name : `${s.name}（施工中）`)))];
  return (
    <div>
      {b.price == null ? (
        <p className="mt-1.5 text-[16px] leading-relaxed">
          近一年{b.deals ? `只有 ${b.deals} 筆成交` : "沒有夠多的預售成交"}，還算不出可靠的一坪行情，所以這座島不標價。
        </p>
      ) : <AreaVerdict price={b.price} budget={budget} ping={ping} onBudget={onBudget} />}
      <p className="mt-2 text-[15px] leading-relaxed">
        {stations.length ? `島上有${stations.slice(0, 4).join("、")}${stations.length > 4 ? `等 ${stations.length} 站` : ""}。` : "島上沒有車站。"}
      </p>
      {children || <>
      <button type="button" onClick={onStreets}
        className="mt-3 min-h-12 w-full rounded-lg border-0 bg-deep px-3 text-[16px] font-bold text-white">放大看街道</button>
      {b.projects.length > 0 && <h2 className="mb-1.5 mt-5 text-[16px] font-bold">島上 {b.projects.length} 個建案，由便宜到貴</h2>}
      {(every ? b.projects : b.projects.slice(0, SHOWN_PROJECTS)).map((p) => (
        <Link key={`${p.district}|${p.name}`} href={projectPath(p.city, p.district, p.name)} className={shoreRow}
          onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onOpen(p); }}
          onMouseEnter={() => onPoint(p)} onMouseLeave={() => onPoint(null)} onFocus={() => onPoint(p)} onBlur={() => onPoint(null)}>
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[16px]">{p.name}</b>
            <span className="block text-[13px] text-ink-soft">近一年 {p.deals} 筆</span>
          </span>
          <span className="flex-none text-right tabular-nums">
            <b className={cn("block text-[16px]", canAfford(p.price, budget, ping) ? "text-land" : "text-ink")}>{p.price} 萬</b>
            <span className="block text-[13px] text-ink-soft">可買 {Math.floor(pingFor(budget, p.price))} 坪</span>
          </span>
        </Link>
      ))}
      {!every && b.projects.length > SHOWN_PROJECTS && (
        <button type="button" onClick={() => setEvery(true)} className={moreButton}>看全部 {b.projects.length} 個建案</button>
      )}
      {b.projects.length > 0 && <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">只列近一年成交 3 筆以上的建案；放大到街道後，其他的也會出現。登錄地址只寫到路名的，地圖上標不出房子。</p>}
      </>}
    </div>
  );
}

function AreaVerdict({ price, budget, ping, onBudget }: { price: number; budget: number; ping: number; onBudget: (v: number) => void }) {
  const ok = canAfford(price, budget, ping), need = budgetToReach(price, ping);
  const tone = cn("text-[40px] font-black", ok ? "text-land" : "text-ink");
  return (
    <>
      <div aria-live="polite" className="mt-2 grid grid-cols-2 gap-3">
        <div>
          <p className="text-[14px]">一坪約</p>
          <p className="tabular-nums leading-none"><b className={tone}>{price}</b> <span className="text-[14px] font-bold">萬</span></p>
        </div>
        <div>
          <p className="text-[14px]">{wan(budget)} 萬約買</p>
          <p className="tabular-nums leading-none"><b className={tone}>{Math.floor(pingFor(budget, price))}</b> <span className="text-[14px] font-bold">坪</span></p>
        </div>
        {!ok && <p className="col-span-2 text-[15px] leading-relaxed">買 {ping} 坪要 {wan(need)} 萬。</p>}
      </div>
      {!ok && need <= BUDGET.max && <RaiseButton need={need} onBudget={onBudget} />}
    </>
  );
}
