import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { Brand, SITE_NAME } from "@/components/brand";
import ProjectDrawer, { type PDetail } from "@/components/ProjectDrawer";
import { Figure, fmtP } from "@/components/drawer-kit";
import IslandStage from "@/components/island/IslandStage";
import { parseCity, validText } from "@/lib/api-params";
import { placeName } from "@/lib/cities";
import { splitHousehold } from "@/lib/household-names";
import { projectMapPath, projectPath, siteUrl } from "@/lib/project-url";
import { readDetail } from "@/lib/site-data";
import { stageText } from "@/lib/stage";

// 建案獨立頁:伺服器端直出完整內容(可分享、可被搜尋),資料是每日更新時算好的檔案。
// 主視覺是建案所在的那座 3D 島;內容與島圖旁的詳情是同一個元件、同一份資料,不會出現兩套口徑。
export const dynamic = "force-dynamic";

type Params = Promise<{ city: string; district: string; name: string[] }>;

const decode = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };

const load = cache(async (cityRaw: string, districtRaw: string, nameRaw: string) => {
  const city = parseCity(decode(cityRaw)).value;
  const district = decode(districtRaw);
  const name = decode(nameRaw);
  if (!city || !validText(district, 30) || !validText(name, 160)) return null;
  const detail = await readDetail<PDetail>(city, district, name);
  return detail ? { city, district, name, detail } : null;
});

const fromParams = async (params: Params) => {
  const { city, district, name } = await params;
  return load(city, district, name.join("/"));
};
/** 以前一戶一頁的舊網址,帶去合併後的建案 */
const mergedInto = async (params: Params) => {
  const { city, district, name } = await params, home = parseCity(decode(city)).value, area = decode(district);
  const one = home && splitHousehold(home, area, decode(name.join("/")));
  return one ? projectPath(home, area, one.project) : null;
};

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const found = await fromParams(params);
  if (!found) return { title: `找不到這個建案｜${SITE_NAME}` };
  const { city, district, name, detail } = found;
  const p = detail.project, now = detail.headline;
  const place = placeName(city, district);
  const price = now.price == null ? "" : `一坪約 ${now.price.toFixed(1)} 萬`;
  const facts = [
    price,
    now.total == null ? null : `一戶約 ${Math.round(+now.total).toLocaleString()} 萬`,
    `實價登錄 ${p.deal_count ?? 0} 筆成交`,
    (p.cancel_count ?? 0) > 0 ? `解約 ${p.cancel_count} 筆` : null,
  ].filter(Boolean).join("、");
  const title = `${name}｜${place}${detail.stage.completed ? "" : "預售屋"}實價登錄${price ? `・${price}` : ""}｜${SITE_NAME}`;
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
  if (!found) {
    const moved = await mergedInto(params);
    if (moved) permanentRedirect(moved);
    notFound();
  }
  const { city, district, name, detail } = found;
  const p = detail.project, { basis, n, price, total, area } = detail.headline;
  // 完工了但轉售還不夠多時,大字仍是預售價,要講清楚是哪時候的價格
  const [priceNote, note] = basis === "resale" ? [`近兩年轉售 ${n} 筆`, "轉售中位數"]
    : [basis === "recent" ? `近一年 ${n} 筆` : `${detail.stage.stage === "presale" ? "歷來" : "預售時"} ${n} 筆`, detail.stage.stage === "presale" ? "歷來中位數" : "預售時中位數"];
  const mapHref = projectMapPath(city, district, name, p.lng, p.lat);
  return (
    <div className="h-full overflow-y-auto bg-white">
      <header className="relative overflow-hidden bg-deep text-white">
        <div className="mx-auto flex min-h-16 max-w-[1160px] flex-wrap items-center gap-x-5 px-6 max-mob:gap-x-2 max-mob:px-4">
          <Brand />
          <Link href="/" className="ml-auto flex h-11 items-center rounded-lg px-3 text-[15px] font-bold text-white no-underline hover:bg-white/10">回到島圖</Link>
        </div>
        <div className="mx-auto grid max-w-[1160px] grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-stretch gap-x-6 px-6 max-nav:grid-cols-1 max-mob:px-4">
          <div className="flex flex-col justify-center pb-9 pt-5 max-nav:pb-5">
            <p className="text-[16px]">{placeName(city, district)}{detail.community?.street ? `，${detail.community.street}` : ""}</p>
            <h1 className="mt-1 font-display text-[clamp(32px,4.4vw,54px)] font-black leading-[1.12] text-balance">{name}</h1>
            <p className="mt-2 text-[16px]">{stageText(detail.stage)}{detail.community?.households ? `，共 ${detail.community.households} 戶` : ""}</p>
            <div className="mt-6 flex flex-wrap gap-x-8 gap-y-4 max-mob:gap-x-5">
              <Figure label="一坪約" value={price == null ? null : fmtP(price)} unit="萬" note={priceNote} tone="text-sun" />
              <Figure label="一戶約" value={total == null ? null : Math.round(+total).toLocaleString()} unit="萬" note={note} />
              <Figure label="坪數約" value={area == null ? null : `${Math.round(+area)}`} unit="坪" note={`${note}，含車位`} />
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
      <ProjectDrawer variant="page" city={city} district={district} name={name} initial={detail} />
    </div>
  );
}
