import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Brand, SITE_NAME } from "@/components/brand";
import ProjectDrawer, { type PDetail } from "@/components/ProjectDrawer";
import { Figure, fmtP } from "@/components/drawer-kit";
import IslandStage from "@/components/island/IslandStage";
import { parseCity, validText } from "@/lib/api-params";
import { cityDisplay } from "@/lib/cities";
import { headlinePrice } from "@/lib/metrics-core";
import { loadProjectDetail } from "@/lib/project-detail";
import { projectMapPath, projectPath, siteUrl } from "@/lib/project-url";

// 建案獨立頁:伺服器端直出完整內容(可分享、可被搜尋),每小時重新產生一次。
// 主視覺是建案所在的那座 3D 島;內容與島圖旁的詳情是同一個元件、同一份資料,不會出現兩套口徑。
export const revalidate = 3600;
export async function generateStaticParams() { return []; }

type Params = Promise<{ city: string; district: string; name: string[] }>;

const decode = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };

const load = cache(async (cityRaw: string, districtRaw: string, nameRaw: string) => {
  const city = parseCity(decode(cityRaw)).value;
  const district = decode(districtRaw);
  const name = decode(nameRaw);
  if (!city || !validText(district, 30) || !validText(name, 160)) return null;
  const detail = await loadProjectDetail(city, district, name);
  return detail ? { city, district, name, detail } : null;
});

const fromParams = async (params: Params) => {
  const { city, district, name } = await params;
  return load(city, district, name.join("/"));
};

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const found = await fromParams(params);
  if (!found) return { title: "找不到這個建案｜房島 Houseland" };
  const { city, district, name, detail } = found;
  const p = detail.project, m = detail.metrics;
  const place = `${cityDisplay(city)}${district}`;
  const now = headlinePrice(p.unit_price, m);
  const price = now.price == null ? "" : `一坪約 ${now.price.toFixed(1)} 萬`;
  const facts = [
    price,
    p.median_total == null ? null : `一戶約 ${Math.round(+p.median_total).toLocaleString()} 萬`,
    `實價登錄 ${p.deal_count ?? 0} 筆成交`,
    (p.cancel_count ?? 0) > 0 ? `解約 ${p.cancel_count} 筆` : null,
  ].filter(Boolean).join("、");
  const title = `${name}｜${place}預售屋實價登錄${price ? `・${price}` : ""}｜房島 Houseland`;
  const description = `${place}「${name}」:${facts}。逐筆成交、棟別戶別與解約紀錄,資料來源為內政部實價登錄。`;
  const url = `${siteUrl()}${projectPath(city, district, name)}`;
  return {
    title, description,
    alternates: { canonical: url },
    openGraph: { title, description, url, type: "article", locale: "zh_TW", siteName: SITE_NAME },
  };
}

export default async function ProjectPage({ params }: { params: Params }) {
  const found = await fromParams(params);
  if (!found) notFound();
  const { city, district, name, detail } = found;
  // 與 /api/project-detail 的 JSON 形狀一致(日期轉字串),元件不必分兩種輸入
  const initial = JSON.parse(JSON.stringify(detail)) as PDetail;
  const p = detail.project, m = detail.metrics;
  const mapHref = projectMapPath(city, district, name, p.lng, p.lat);
  const { recent, price } = headlinePrice(p.unit_price, m);
  const age = detail.build_year ? new Date().getFullYear() - detail.build_year : null;
  return (
    <div className="h-full overflow-y-auto bg-white">
      <header className="relative overflow-hidden bg-deep text-white">
        <div className="mx-auto flex min-h-16 max-w-[1160px] flex-wrap items-center gap-x-5 px-6 max-mob:gap-x-2 max-mob:px-4">
          <Brand />
          <Link href="/" className="ml-auto flex h-11 items-center rounded-lg px-3 text-[15px] font-bold text-white no-underline hover:bg-white/10">回到島圖</Link>
        </div>
        <div className="mx-auto grid max-w-[1160px] grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-stretch gap-x-6 px-6 max-nav:grid-cols-1 max-mob:px-4">
          <div className="flex flex-col justify-center pb-9 pt-5 max-nav:pb-5">
            <p className="text-[16px]">{cityDisplay(city)}{district}{detail.community?.street ? `，${detail.community.street}` : ""}</p>
            <h1 className="mt-1 font-display text-[clamp(32px,4.4vw,54px)] font-black leading-[1.12] text-balance">{name}</h1>
            <p className="mt-2 text-[16px]">{detail.band === "presale" ? "預售中" : age != null && age <= 1 ? "新成屋" : age != null ? `${age} 年屋` : ""}{detail.community?.households ? `，共 ${detail.community.households} 戶` : ""}</p>
            <div className="mt-6 flex flex-wrap gap-x-8 gap-y-4 max-mob:gap-x-5">
              <Figure label="一坪約" value={price == null ? null : fmtP(price)} unit="萬" note={recent ? `近一年 ${m!.recent_n} 筆` : `歷來 ${p.deal_count ?? 0} 筆`} tone="text-sun" />
              <Figure label="一戶約" value={p.median_total == null ? null : Math.round(+p.median_total).toLocaleString()} unit="萬" note="歷來中位數" />
              <Figure label="坪數約" value={p.median_area == null ? null : `${Math.round(+p.median_area)}`} unit="坪" note="歷來中位數，含車位" />
            </div>
            <Link href={mapHref} className="mt-7 grid min-h-12 w-fit place-items-center rounded-lg bg-white px-5 text-[16px] font-bold text-ink no-underline hover:bg-foam max-mob:w-full">
              {p.lat != null ? "在島上看周圍的街道" : "到島圖找其他建案"}
            </Link>
          </div>
          <div className="relative -mr-[max(24px,calc((100vw-1160px)/2+24px))] min-h-[440px] max-nav:mx-[-24px] max-nav:min-h-[340px] max-mob:mx-[-16px]">
            {p.lat != null && p.lng != null
              ? <IslandStage city={city} district={district} name={name} lng={+p.lng} lat={+p.lat} price={price} />
              : <p className="absolute inset-0 grid place-content-center px-8 text-center text-[16px]">登錄的地址只寫到路段或地號，還沒辦法把它放到島上。</p>}
          </div>
        </div>
      </header>
      <ProjectDrawer variant="page" city={city} district={district} name={name} initial={initial} />
    </div>
  );
}
