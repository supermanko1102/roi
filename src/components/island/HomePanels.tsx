import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, X } from "lucide-react";
import { Segmented, moreButton, shoreRow } from "@/components/frame";
import { cityDisplay } from "@/lib/cities";
import { MIN_AREA_DEALS, type IslandLevel, type IslandProject } from "@/lib/island-core";
import type { Block, ProjectRef } from "@/lib/island-blocks";
import { TIER } from "@/lib/island-terrain";
import { projectPath } from "@/lib/project-url";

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

/** 這張圖上的每一座島,跟地圖同一份內容 */
export function PlacesPanel({ level, onLevel, blocks, unit, whole, asOf, onPick }: {
  level: IslandLevel; onLevel: (v: IslandLevel) => void; blocks: Block[]; unit: string; asOf: string | null; onPick: (b: Block) => void;
  whole: boolean;                // 正在看全台:一座島就是一個縣市,沒得選
}) {
  const [every, setEvery] = useState(false);
  const ranked = [...blocks].sort((a, b) => b.deals - a.deals);
  return (
    <>
      {!whole && <div className="mb-4 flex"><Segmented label="一座島代表" value={level} onChange={onLevel} options={[["district", "行政區"], ["zone", "生活圈"]]} /></div>}
      <h2 className="mb-2 font-display text-[20px] font-black leading-tight">{ranked.length} 個{unit}，成交多的在前</h2>
      {(every ? ranked : ranked.slice(0, SHOWN_AREAS)).map((b) => (
        <button key={b.key} type="button" onClick={() => onPick(b)} className={shoreRow}>
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[16px]">{b.name}</b>
            <span className="block truncate text-[13px] text-ink-soft">
              {whole ? "" : `${cityDisplay(b.city)}${b.district !== b.name ? b.district : ""}，`}近一年 {b.deals.toLocaleString()} 筆
            </span>
          </span>
          <span className="flex-none text-right text-[13px] text-ink-soft tabular-nums">{b.price == null ? "成交太少" : <>一坪 <b className="text-[16px] text-ink">{b.price}</b> 萬</>}</span>
        </button>
      ))}
      {!every && ranked.length > SHOWN_AREAS && (
        <button type="button" onClick={() => setEvery(true)} className={moreButton}>看全部 {ranked.length} 個{unit}</button>
      )}
      <p className="mt-4 text-[13px] leading-relaxed text-ink-soft">
        地形每高一階，一坪貴 {TIER} 萬：最便宜的是草地，往上是沙地和岩石，最貴的是雪山。
        坪數為權狀坪，價格是近一年預售成交的中位數，大樓和透天一起算{asOf ? `，資料到 ${asOf.replaceAll("-", "/")}` : ""}，成交不到 {MIN_AREA_DEALS} 筆的不標價，畫成平坦的沙洲。來源：內政部實價登錄。
      </p>
    </>
  );
}

/** 登上一座島。children=放大到街道後的完整清單;還沒放大時先列島上近一年賣得動的案 */
export function AreaPanel({ block: b, onOpen, onPoint, onStreets, children }: {
  block: Block; onOpen: (p: ProjectRef) => void;
  onPoint: (p: IslandProject | null) => void; onStreets: () => void; children?: ReactNode;
}) {
  const [every, setEvery] = useState(false);
  useEffect(() => setEvery(false), [b.key]);
  const stations = [...new Set(b.stations.map((s) => (s.open ? s.name : `${s.name}（施工中）`)))];
  return (
    <div>
      {b.price == null ? (
        <p className="mt-1.5 text-[16px] leading-relaxed">
          近一年{b.deals ? `只有 ${b.deals} 筆成交` : "沒有夠多的預售成交"}，還算不出可靠的一坪行情，所以這座島不標價。
        </p>
      ) : (
        <div className="mt-2 grid grid-cols-2 gap-3">
          <AreaFigure label="一坪約" value={`${b.price}`} unit="萬" />
          <AreaFigure label="近一年成交" value={wan(b.deals)} unit="筆" />
        </div>
      )}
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
            <span className="text-[13px] text-ink-soft">一坪 <b className="text-[16px] text-ink">{p.price}</b> 萬</span>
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

function AreaFigure({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div>
      <p className="text-[14px]">{label}</p>
      <p className="tabular-nums leading-none"><b className="text-[40px] font-black">{value}</b> <span className="text-[14px] font-bold">{unit}</span></p>
    </div>
  );
}
