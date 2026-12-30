import { and, asc, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { db, building_community, communities, presale_deals, projects, sale_deals } from "./db";
import { headline, medianOf, RESALE_WINDOW_YEARS, type Typical } from "@/lib/metrics-core";
import { getProjectMetrics, projectKey } from "./project-metrics";
import { isFirstHandTransfer } from "@/lib/resale";
import { roomBand, type RoomBand } from "@/lib/rooms";
import { addYears, projectStage, type Completion } from "@/lib/stage";

// 建案詳情:彙總 + 備查資訊(戶數/建照/完工)+ 全部成交明細(含解約件,前端自行拆分計算)。
// 每個建案一個檔,/api/project-detail(抽屜)與 /project/...(獨立頁)讀的是同一份。
// key 用 (city, district, name):projects 的自然鍵,與 room_stats/points 一致。
// 除了詳情,也回傳地圖與清單要用的同一組分類與價格(site)。
// today=今天;dataDate=資料裡最新的預售成交日,「近一年/近兩年」都從這天往回算。
export async function loadProjectDetail(city: string, district: string, name: string, today: string, dataDate: string) {
  const [p] = await db.select().from(projects)
    .where(and(eq(projects.name, name), eq(projects.city, city), eq(projects.district, district)));
  if (!p) return null;
  // 租金與投報率推估不對外提供(2026-12 起只做房價實登)
  const { est_rent, est_roi, est_rent_market, est_roi_market, rent_samples, rent_samples_market, ...project } = p;

  const comms = await db.select().from(communities)
    .where(and(eq(communities.name, name), eq(communities.city, city), eq(communities.district, district)))
    .orderBy(asc(communities.case_no));

  const deals = await db.select({
    deal_date: presale_deals.deal_date, total_price: presale_deals.total_price,
    area_ping: presale_deals.area_ping, unit_price: presale_deals.unit_price,
    parking_count: presale_deals.parking_count, parking_type: presale_deals.parking_type,
    parking_price: presale_deals.parking_price, parking_area_ping: presale_deals.parking_area_ping,
    rooms: presale_deals.rooms, baths: presale_deals.baths,
    floor_no: presale_deals.floor_no, total_floors: presale_deals.total_floors,
    unit_id: presale_deals.unit_id,
    is_cancelled: presale_deals.is_cancelled, cancel_date: presale_deals.cancel_date,
  }).from(presale_deals)
    .where(and(eq(presale_deals.project_name, name), eq(presale_deals.city, city), eq(presale_deals.district, district)))
    .orderBy(asc(presale_deals.deal_date), asc(presale_deals.id)).limit(1500);

  // 完工日:使照發照 > 備查首次登記 > 由成交紀錄反推的完工年(leju|、pd| 開頭的合成列,日期固定寫 1/1)。
  // 備查建案可能同名多筆(分期),取第一個可信的;配錯的完工日不採用,也不拿來找轉售。
  const synthetic = (c: { case_no: string }) => /^(leju|pd)\|/.test(c.case_no);
  const completions = [...comms.filter((c) => !synthetic(c)), ...comms.filter(synthetic)].flatMap((c): (Completion & { comm: typeof c })[] => {
    const date = c.use_issue_date ?? c.first_reg;
    return date ? [{ date, yearOnly: synthetic(c), comm: c }] : [];
  });
  const stage = projectStage(completions, deals.filter((d) => !d.is_cancelled && d.deal_date).map((d) => d.deal_date!), today, dataDate);
  const regDate = stage.completed, completed = regDate != null;
  const comm = completions.find((c) => c.date === regDate && c.yearOnly === stage.year_only)?.comm ?? comms.find((c) => !synthetic(c)) ?? comms[0] ?? null;
  const knownHouseholds = comms
    .map((item) => item.households)
    .filter((value): value is number => value != null);
  const totalHouseholds = knownHouseholds.length
    ? knownHouseholds.reduce((sum, value) => sum + value, 0)
    : null;

  // 交屋後轉售:地號歸戶(building_community)把 a 檔門牌接回本案。
  // 只取交屋(使照/首次登記)之後的成交——預售期交易可能同時揭露在 a/b 檔,以日期切開避免重複。
  // 交屋後一段時間內「該戶第一次過戶」是建商交屋(價格是幾年前的預售價),不算轉售,見 lib/resale.ts。
  // 門牌只留街道段(去掉城市+行政區前綴),給前端顯示與歸位用
  const stripAddr = (key: string | null) => key ? key.replace(city, "").replace(district, "") : null;
  // 店面判定:整棟型態建案的店面戶 building_type 仍是「住宅大樓」,以 1樓+0房 補判
  const isStore = (r: { building_type: string | null; floor_no: number | null; rooms: number | null }) =>
    (r.building_type?.includes("店面") ?? false) || (r.floor_no === 1 && r.rooms === 0);

  let resales: {
    deal_date: string | null; floor_no: number | null; rooms: number | null; baths: number | null;
    total_price: number | null; unit_price: number | null; area_ping: number | null;
    parking_count: number | null; parking_type: string | null;
    parking_price: number | null; parking_area_ping: number | null;
    addr: string | null; is_store: boolean;
  }[] = [];
  const resaleBy = new Map<RoomBand | "all", Typical>();
  let recentResales = 0, lastResale: string | null = null;
  // 預售棟戶代號 ↔ 門牌:交屋辦移轉時同筆交易會在 a 檔以門牌再揭露(日期/樓層/總價相同),
  // 兩檔 self-join 即得對照錨點;前端按門牌多數決把轉售歸回棟別圖欄位。
  let firstHandExcluded = 0;
  let unitDoors: { unit_id: string | null; addr: string | null; n: number }[] = [];
  const caseNos = comms.map((c) => c.case_no);
  if (regDate && caseNos.length) {
    const rows = await db.select({
      deal_date: sale_deals.deal_date, floor_no: sale_deals.floor_no,
      rooms: sale_deals.rooms, baths: sale_deals.baths,
      total_price: sale_deals.total_price, unit_price: sale_deals.unit_price,
      area_ping: sale_deals.area_ping,
      parking_count: sale_deals.parking_count, parking_type: sale_deals.parking_type,
      parking_price: sale_deals.parking_price, parking_area_ping: sale_deals.parking_area_ping,
      addr_key: sale_deals.addr_key, building_type: sale_deals.building_type, method: building_community.match_method,
      // 同一戶(完整門牌)先前是否已有買賣紀錄;子查詢內一律寫死表名,避免 drizzle 欄位撞名
      has_prior: sql<boolean>`EXISTS (
        SELECT 1 FROM sale_deals prev
        WHERE prev.addr_key = "sale_deals"."addr_key" AND prev.address = "sale_deals"."address"
          AND prev.deal_date < "sale_deals"."deal_date")`,
    }).from(sale_deals)
      .innerJoin(building_community, eq(building_community.addr_key, sale_deals.addr_key))
      .where(and(inArray(building_community.case_no, caseNos), gt(sale_deals.deal_date, regDate)))
      .orderBy(desc(sale_deals.deal_date), asc(sale_deals.id)).limit(3000);
    const genuine = rows.filter((r) => !isFirstHandTransfer(r.deal_date, regDate, r.has_prior));
    firstHandExcluded = rows.length - genuine.length;
    // 主要價格只用住宅、而且門牌確定是本案的(鄰棟推定的可能混入隔壁棟)
    const homes = genuine.filter((r) => r.method !== "neighbor" && !isStore(r) && r.unit_price != null && r.unit_price > 0 && r.deal_date);
    const within = homes.filter((r) => r.deal_date! >= addYears(dataDate, -RESALE_WINDOW_YEARS));
    for (const band of ["all", "1", "2", "3", "4p"] as const) {
      const rs = band === "all" ? within : within.filter((r) => roomBand(r.rooms) === band);
      if (rs.length) resaleBy.set(band, { n: rs.length, price: medianOf(rs.map((r) => r.unit_price)), total: medianOf(rs.map((r) => r.total_price)), area: medianOf(rs.map((r) => r.area_ping)) });
    }
    recentResales = homes.filter((r) => r.deal_date! >= addYears(dataDate, -1)).length;
    lastResale = homes[0]?.deal_date ?? null;
    resales = genuine.slice(0, 200).map(({ addr_key, building_type, has_prior, method, ...r }) => ({
      ...r, addr: stripAddr(addr_key), is_store: isStore({ building_type, floor_no: r.floor_no, rooms: r.rooms }),
    }));

    const doorRows = await db.select({
      unit_id: presale_deals.unit_id,
      addr_key: sale_deals.addr_key,
      n: sql<number>`count(*)::int`,
    }).from(sale_deals)
      .innerJoin(building_community, eq(building_community.addr_key, sale_deals.addr_key))
      .innerJoin(presale_deals, and(
        eq(presale_deals.deal_date, sale_deals.deal_date),
        eq(presale_deals.floor_no, sale_deals.floor_no),
        sql`abs("presale_deals"."total_price" - "sale_deals"."total_price") < 1`,
      ))
      .where(and(
        inArray(building_community.case_no, caseNos),
        eq(presale_deals.project_name, name), eq(presale_deals.city, city), eq(presale_deals.district, district),
        sql`"presale_deals"."is_cancelled" IS NOT TRUE`,
        isNotNull(presale_deals.unit_id),
      ))
      .groupBy(presale_deals.unit_id, sale_deals.addr_key).orderBy(presale_deals.unit_id, sale_deals.addr_key);

    // 老案(實登 2.0 前)預售地址本身就帶門牌(「吉安街185號4樓A1-4F」),
    // 地址內含歸戶門牌者直接成為對照錨點,不必等 a 檔重複揭露
    const addrRows = await db.select({
      unit_id: presale_deals.unit_id,
      addr_key: building_community.addr_key,
      n: sql<number>`count(*)::int`,
    }).from(presale_deals)
      .innerJoin(building_community, and(
        inArray(building_community.case_no, caseNos),
        sql`translate("presale_deals"."address", '0123456789', '０１２３４５６７８９')
          LIKE '%' || replace("building_community"."addr_key", ${city + district}, '') || '%'`,
      ))
      .where(and(
        eq(presale_deals.project_name, name), eq(presale_deals.city, city), eq(presale_deals.district, district),
        isNotNull(presale_deals.unit_id),
      ))
      .groupBy(presale_deals.unit_id, building_community.addr_key).orderBy(presale_deals.unit_id, building_community.addr_key);

    const merged = new Map<string, { unit_id: string | null; addr: string | null; n: number }>();
    for (const u of [...doorRows, ...addrRows]) {
      const key = `${u.unit_id}|${u.addr_key}`;
      const e = merged.get(key) ?? { unit_id: u.unit_id, addr: stripAddr(u.addr_key), n: 0 };
      e.n += u.n;
      merged.set(key, e);
    }
    unitDoors = [...merged.values()];
  }

  // 轉售是靠門牌歸戶接回本案的:把歸戶方式與信心一併交給前端,讓使用者知道這層對應有多可靠
  const matching = completed && caseNos.length
    ? await db.select({
        method: building_community.match_method,
        doors: sql<number>`count(*)::int`,
        min_confidence: sql<number>`min(coalesce("building_community"."confidence", 100))::int`,
      }).from(building_community)
        .where(inArray(building_community.case_no, caseNos))
        .groupBy(building_community.match_method).orderBy(building_community.match_method)
    : [];

  const metrics = await getProjectMetrics()
    .then((m) => m.get(projectKey(city, district, name)) ?? null)
    .catch((e) => { console.error("[project-detail] metrics failed", e); return null; });

  const detail = {
    project,
    metrics,
    stage,
    headline: headline({ n: p.deal_count ?? 0, price: p.unit_price, total: p.median_total, area: p.median_area }, metrics, resaleBy.get("all") ?? null),
    community: comm && {
      households: totalHouseholds, street: comm.street, permit_no: comm.permit_no,
      declare_date: comm.declare_date, phases: comms.length,
      // 只給採用的那個完工日;配錯的不顯示
      first_reg: completed && !stage.year_only && !comm.use_issue_date ? comm.first_reg : null,
      use_issue_date: completed ? comm.use_issue_date : null,
    },
    deals,
    resales,
    first_hand_excluded: firstHandExcluded,
    unit_doors: unitDoors,
    matching,
  };
  return { detail, site: {
    stage: stage.stage, headline: detail.headline, resaleBy,
    recent_n: (metrics?.recent_n ?? 0) + recentResales,
    last_deal: [metrics?.last_deal, lastResale].reduce<string | null>((a, b) => (b && (!a || b > a) ? b : a), null),
  } };
}

export type SiteFacts = NonNullable<Awaited<ReturnType<typeof loadProjectDetail>>>["site"];
