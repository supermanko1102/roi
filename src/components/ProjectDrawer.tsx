"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DataConfidence, Fact, Figure, fmtP, median, PriceTimeline, sectionTitle,
} from "./drawer-kit";
import { headlinePrice, type ProjectMetrics } from "@/lib/metrics-core";
import BuildingGrid from "./BuildingGrid";
import DealList, { type ListDeal } from "./DealList";
import { cn } from "@/lib/utils";
import { parseStack, unitLabel } from "@/lib/deal-unit";
import { projectPath } from "@/lib/project-url";

type PDeal = {
  deal_date: string | null; total_price: number | null; area_ping: number | null;
  unit_price: number | null; rooms: number | null; baths: number | null;
  parking_count: number | null; parking_type: string | null;
  parking_price: number | null; parking_area_ping: number | null;
  floor_no: number | null; total_floors: number | null; unit_id: string | null;
  is_cancelled: boolean | null; cancel_date: string | null;
};

export type PDetail = {
  project: {
    name: string; district: string; unit_price: number | null;
    median_total: number | null; median_area: number | null;
    deal_count: number | null; cancel_count: number | null;
    lat: number | null; lng: number | null;
  };
  matching?: { method: string | null; doors: number; min_confidence: number }[];
  first_hand_excluded?: number;
  community: {
    households: number | null; street: string | null; permit_no: string | null;
    first_reg: string | null; declare_date: string | null;
    use_issue_date: string | null; phases: number;
  } | null;
  metrics?: ProjectMetrics | null;
  band: string;
  build_year: number | null;
  deals: PDeal[];
  resales: Resale[];
  unit_doors?: UnitDoor[];
  materials: {
    sections: { title: string; body: string }[]; pdf_url: string | null;
    facts: {
      kitchen_brands: string[]; bath_brands: string[]; floor_materials: string[];
      kitchen_tier: number | null; bath_tier: number | null; floor_tier: number | null;
    } | null;
  } | null;
};

type Resale = {
  deal_date: string | null; floor_no: number | null; rooms: number | null; baths: number | null;
  total_price: number | null; unit_price: number | null; area_ping: number | null;
  parking_count: number | null; parking_type: string | null;
  parking_price: number | null; parking_area_ping: number | null;
  addr: string | null; is_store: boolean;
};

type UnitDoor = { unit_id: string | null; addr: string | null; n: number };
type DrawerSection = "overview" | "deals" | "materials";

function FactRow({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="flex items-start gap-2 py-1">
      <span className="w-14 shrink-0 text-[13px] font-bold text-ink">{label}</span>
      <span className="min-w-0 text-[13px] leading-relaxed text-ink-soft">{items.join("、")}</span>
    </div>
  );
}

// 建材與設備:契約附件六抽出的分節,預設收合,展開後每節可再展開看細目
function MaterialsSection({ sections, pdfUrl, facts }: {
  sections: { title: string; body: string }[]; pdfUrl: string | null;
  facts: {
    kitchen_brands: string[]; bath_brands: string[]; floor_materials: string[];
    kitchen_tier: number | null; bath_tier: number | null; floor_tier: number | null;
  } | null;
}) {
  // 契約摘要只呈現可核對的品牌/材質，不以品牌直接推論設備等級。
  const [open, setOpen] = useState<number | null>(null);
  const hasFacts = facts && (
    facts.kitchen_brands.length > 0 ||
    facts.bath_brands.length > 0 ||
    facts.floor_materials.length > 0
  );
  return (
    <section aria-label="建材與設備">
      <div className="flex items-baseline gap-2.5"><h2 className={sectionTitle}>建材與設備</h2>
        <span className="num text-[13px] font-bold text-sea">{sections.length} 個契約章節</span>
      </div>
      {hasFacts && (
        <div className="mt-2 bg-foam/60 px-3 py-1.5">
          <div className="border-b border-line pb-1 text-[12px] font-bold tracking-[0.08em] text-sea">
            契約設備摘要
          </div>
          <FactRow label="衛浴設備" items={facts.bath_brands} />
          <FactRow label="廚房設備" items={facts.kitchen_brands} />
          <FactRow label="室內地坪" items={facts.floor_materials} />
          <div className="border-t border-line pb-1 pt-1.5 text-[12px] leading-normal text-ink-soft">
            依契約原文自動整理；未載明型號與規格時不作等級判定，實際交付以契約全文為準。
          </div>
        </div>
      )}
      <div className="mt-2 border-0 border-y border-solid border-line">
        {sections.map((s, i) => (
          <div key={i} className="border-t border-line first:border-t-0">
            <button
              className="flex min-h-12 w-full items-center justify-between gap-2 border-0 bg-white px-1 py-2 text-left text-[15px] font-bold text-ink hover:bg-[#f3f7f9]"
              aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
              {s.title}
              <span className={cn("text-ink-soft transition-transform", open === i && "rotate-90")}>›</span>
            </button>
            {open === i && (
              <div className="whitespace-pre-line bg-[#f9fbfc] px-3 py-2.5 text-[13px] leading-relaxed text-ink-soft">
                {s.body}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="mt-2 text-[12px] leading-normal text-ink-soft">
        摘自預售定型化契約備查之「建材設備表」。
        {pdfUrl && (
          <a href={pdfUrl} target="_blank" rel="noopener noreferrer" className="ml-1 font-bold text-sea underline">
            看官方契約全文 PDF
          </a>
        )}
      </div>
    </section>
  );
}

// variant="drawer":島圖旁邊的面板(自己抓資料、分頁收短);variant="page":獨立頁的本體(伺服器已備好 initial、一路攤開)。
// 兩者是同一個元件,內容與口徑不會分岔。
export default function ProjectDrawer({ city, district, name, saved, onToggleSaved, variant = "drawer", initial }: {
  city: string; district: string; name: string;
  saved?: boolean; onToggleSaved?: () => void;
  variant?: "drawer" | "page"; initial?: PDetail;
}) {
  const page = variant === "page";
  const [detail, setDetail] = useState<PDetail | null>(initial ?? null);
  const [err, setErr] = useState(false);
  const [dealView, setDealView] = useState<"grid" | "list">("list");
  const [section, setSection] = useState<DrawerSection>("overview");
  const tabsAnchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initial) return;
    setDetail(null); setErr(false); setDealView("list"); setSection("overview");
    fetch(`/api/project-detail?city=${encodeURIComponent(city)}&district=${encodeURIComponent(district)}&name=${encodeURIComponent(name)}`)
      .then((r) => { if (!r.ok) throw 0; return r.json(); })
      .then(setDetail).catch(() => setErr(true));
  }, [city, district, name, initial]);

  const active = useMemo(() => (detail?.deals ?? []).filter((d) => !d.is_cancelled), [detail]);
  const cancelled = useMemo(() => (detail?.deals ?? []).filter((d) => d.is_cancelled), [detail]);
  // 可放進「樓層×戶別」矩陣的成交（含解約，解約在格內另標示）
  const gridable = useMemo(() => (detail?.deals ?? [])
    .filter((d) => d.floor_no != null && parseStack(d.unit_id) != null).length >= 3, [detail]);
  const view = gridable ? dealView : "list";

  const age = detail?.build_year ? new Date().getFullYear() - detail.build_year : null;
  const presale = detail?.band === "presale";

  // 交屋後轉售的一坪中位價。
  // 店面單價遠高於住宅,拆開計算避免拉高住宅轉售中位。
  const resales = detail?.resales ?? [];
  const homeResales = useMemo(() => resales.filter((r) => r.is_store !== true), [resales]);
  const storeResales = useMemo(() => resales.filter((r) => r.is_store === true), [resales]);
  const resaleMedian = useMemo(
    () => median(homeResales.map((r) => r.unit_price).filter((v): v is number => v != null).map(Number)),
    [homeResales]);
  const storeMedian = useMemo(
    () => median(storeResales.map((r) => r.unit_price).filter((v): v is number => v != null).map(Number)),
    [storeResales]);

  // 列表 view:預售與交屋後轉售合併成同一條時間軸(轉售掛標記,時間延續到最新一筆)
  const listRows = useMemo<ListDeal[]>(() => [
    ...active.map((d) => ({ ...d, is_resale: false, addr: null, is_store: false })),
    ...resales.map((r) => ({ ...r, unit_id: null, is_resale: true })),
  ].sort((a, b) => +new Date(b.deal_date ?? 0) - +new Date(a.deal_date ?? 0)), [active, resales]);
  const scrollToTabs = () => {
    requestAnimationFrame(() => {
      const target = page ? document.getElementById("deals") : tabsAnchorRef.current;
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const selectSection = (value: DrawerSection) => {
    setSection(value);
    scrollToTabs();
  };

  const asides = resaleMedian == null && storeMedian == null ? null : (
    <ul className="m-0 list-none p-0 text-[15px] leading-[1.7]">
      {resaleMedian != null && (
        <li>交屋後轉售一坪約 <b className="tabular-nums">{fmtP(resaleMedian)}</b> 萬（{homeResales.length} 筆）。</li>
      )}
      {storeMedian != null && <li>店面轉售一坪約 <b className="tabular-nums">{fmtP(storeMedian)}</b> 萬（{storeResales.length} 筆，不算進住宅）。</li>}
    </ul>
  );
  const p = detail?.project;
  if (err) return <p role="status" className="py-10 text-center text-[15px] text-ink-soft">載入失敗，請重新整理再試一次。</p>;
  if (!detail || !p) return <p role="status" className="py-10 text-center text-[15px] text-ink-soft">成交紀錄載入中…</p>;
  const head = headlinePrice(p.unit_price, detail.metrics);

  const materials = detail.materials && detail.materials.sections.length > 0 ? detail.materials : null;
  const parts: [DrawerSection, string, number | null][] = [
    ["overview", "價格走勢", null], ["deals", "成交", listRows.length],
    ...(materials ? [["materials", "建材", materials.sections.length] as [DrawerSection, string, number]] : []),
  ];
  const trend = <PriceTimeline wide={page} deals={active} resales={homeResales}
    handover={detail.community?.use_issue_date ?? detail.community?.first_reg ?? null} />;
  const basics = (
              <section aria-label="建案基本資料">
                <h2 className={sectionTitle}>基本資料</h2>
                <div className="mt-2 grid grid-cols-2 gap-x-5">
                  <Fact label="戶數" value={detail.community?.households ? `${detail.community.households} 戶` : null} />
                  <Fact label="建造執照" value={detail.community?.permit_no} />
                  {detail.community?.use_issue_date
                    ? <Fact label="使照發照" value={detail.community.use_issue_date} />
                    : <Fact label="首次登記" value={detail.community?.first_reg} />}
                  <Fact label="申報備查" value={detail.community?.declare_date} />
                  <Fact label="成交筆數" value={`${active.length} 筆`} />
                  <Fact label="解約筆數" value={`${cancelled.length} 筆`} />
                </div>
              </section>
  );
  const confidence = <DataConfidence located={p.lat != null} matching={detail.matching ?? []} firstHandExcluded={detail.first_hand_excluded ?? 0} />;
  const dealBook = (
    <>
      <section aria-label="成交紀錄">
        <div className="flex items-center justify-between gap-3">
          <h2 className={sectionTitle}>成交紀錄</h2>
          {gridable && (
            <span className="inline-flex rounded-lg bg-foam p-1" role="tablist" aria-label="成交紀錄顯示方式">
              {([["list", "列表"], ["grid", "棟別圖"]] as const).map(([key, text]) => (
                <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => setDealView(key)}
                  className="h-9 rounded-md border-0 bg-transparent px-3 text-[14px] font-bold text-ink aria-selected:bg-deep aria-selected:text-white">{text}</button>
              ))}
            </span>
          )}
        </div>
        {view === "grid"
          ? <BuildingGrid deals={detail.deals} resales={resales} unitDoors={detail.unit_doors ?? []} />
          : <DealList deals={listRows} pageSize={page ? 30 : 20} />}
      </section>
      {cancelled.length > 0 && (
        <details className="mt-5 border-0 border-t border-solid border-line">
          <summary className="cursor-pointer py-3 text-[15px] font-bold text-sea">解約紀錄 {cancelled.length} 筆</summary>
          <ul className="m-0 list-none p-0 tabular-nums">
            {cancelled.map((d, i) => (
              <li key={i} className="flex items-baseline justify-between gap-3 border-0 border-t border-solid border-line py-2.5">
                <span className="min-w-0">
                  <b className="block text-[16px]">{unitLabel(d.unit_id)}{d.floor_no != null ? `・${d.floor_no} 樓` : ""}</b>
                  <span className="block text-[13px] text-ink-soft">{d.deal_date ? `${d.deal_date} 成交，` : ""}{d.cancel_date ? `${d.cancel_date} 解約` : "解約日未登錄"}</span>
                </span>
                <b className="flex-none text-[17px]">{d.total_price == null ? "—" : `${Math.round(d.total_price).toLocaleString()} 萬`}</b>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
  const materialBook = materials && <MaterialsSection sections={materials.sections} pdfUrl={materials.pdf_url} facts={materials.facts} />;
  const source = (
    <p className="border-0 border-t border-solid border-line pt-3 text-[13px] leading-normal text-ink-soft">
      單價已扣除車位價與車位坪數；成交總價仍包含車位。資料來源：內政部實價登錄。
    </p>
  );

  // 獨立頁:不藏在分頁裡,一路往下讀;黃色條是頁內導覽
  if (page) return (
    <>
      <nav aria-label="頁內導覽" className="sticky top-0 z-20 bg-sun">
        <div className="mx-auto flex max-w-[1160px] gap-1 overflow-x-auto px-5 max-mob:px-2">
          {parts.map(([key, text, n]) => (
            <a key={key} href={`#${key}`} className="flex h-12 flex-none items-center gap-1.5 px-3 text-[15px] font-bold text-ink no-underline hover:bg-white/35">
              {text}{n != null && <span className="text-[13px] tabular-nums">{n}</span>}
            </a>
          ))}
        </div>
      </nav>
      <main className="mx-auto grid max-w-[1160px] grid-cols-[minmax(0,1fr)_350px] gap-x-14 px-6 pb-16 pt-8 max-nav:grid-cols-1 max-mob:px-4">
        <div className="min-w-0 space-y-11">
          <div id="overview" className="scroll-mt-16 space-y-4">{trend}{asides}</div>
          <div id="deals" className="scroll-mt-16">{dealBook}</div>
          {materialBook && <div id="materials" className="scroll-mt-16">{materialBook}</div>}
        </div>
        <div className="min-w-0 space-y-9 max-nav:mt-11">
          {basics}
          {confidence}
          {source}
        </div>
      </main>
    </>
  );

  // 島圖旁邊的面板:同一份內容,用分頁收短
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        {onToggleSaved && <button type="button" aria-pressed={saved} onClick={onToggleSaved}
          className="h-11 rounded-lg border-0 bg-foam px-3 text-[15px] font-bold text-ink aria-pressed:bg-sun">{saved ? "已加入比較" : "加入比較"}</button>}
        <a href={projectPath(city, district, name)} className="flex h-11 items-center rounded-lg bg-deep px-3 text-[15px] font-bold text-white no-underline">看完整頁面</a>
      </div>
      <p className="text-[14px] text-ink-soft">
        {presale ? "預售中" : age != null && age <= 1 ? "新成屋" : `${age} 年屋`}{detail.community?.street ? `，${detail.community.street}` : ""}
      </p>
      <div className="my-3 flex flex-wrap justify-between gap-x-4 gap-y-3 [&_b]:text-[28px]">
        <Figure label="一坪約" value={head.price == null ? null : fmtP(head.price)} unit="萬" />
        <Figure label="一戶約" value={p.median_total == null ? null : Math.round(+p.median_total).toLocaleString()} unit="萬" />
        <Figure label="坪數約" value={p.median_area == null ? null : `${Math.round(+p.median_area)}`} unit="坪" />
      </div>
      <p className="mb-2 text-[13px] text-ink-soft">{head.recent ? `一坪價是近一年 ${detail.metrics!.recent_n} 筆的中位數，總價和坪數（含車位）是全部 ${active.length} 筆的` : `全部 ${active.length} 筆預售成交的中位數，總價和坪數含車位`}{listRows[0]?.deal_date ? `，最近一筆 ${listRows[0].deal_date}` : ""}。</p>
      {asides}
      <div ref={tabsAnchorRef} className="h-0" aria-hidden="true" />
      <div role="tablist" aria-label="建案資料分區" className="sticky -top-1 z-20 -mx-5 my-3 flex bg-sun px-3 max-mob:-mx-4">
        {parts.map(([key, text, n]) => (
          <button key={key} type="button" role="tab" id={`project-tab-${key}`} aria-selected={section === key} aria-controls={`project-panel-${key}`}
            onClick={() => selectSection(key)}
            className="flex h-12 flex-1 items-center justify-center gap-1 border-0 border-b-4 border-solid border-transparent bg-transparent px-1 text-[15px] font-bold text-ink aria-selected:border-ink">
            {key === "overview" ? "總覽" : text}{n != null && <span className="text-[13px] tabular-nums">{n}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`project-panel-${section}`} aria-labelledby={`project-tab-${section}`} className="space-y-7">
        {section === "overview" && <>{trend}{basics}{confidence}</>}
        {section === "deals" && dealBook}
        {section === "materials" && materialBook}
        {source}
      </div>
    </div>
  );
}
