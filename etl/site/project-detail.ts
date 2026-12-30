import { and, asc, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { db, building_community, communities, presale_deals, projects, sale_deals, contract_materials, contract_material_facts } from "./db";
import { ageBand } from "@/lib/age";
import { getProjectMetrics, projectKey } from "./project-metrics";
import { isFirstHandTransfer } from "@/lib/resale";

// 建案詳情:彙總 + 備查資訊(戶數/建照/完工)+ 全部成交明細(含解約件,前端自行拆分計算)。
// 每個建案一個檔,/api/project-detail(抽屜)與 /project/...(獨立頁)讀的是同一份。
// key 用 (city, district, name):projects 的自然鍵,與 room_stats/points 一致。
export async function loadProjectDetail(city: string, district: string, name: string) {
  const [p] = await db.select().from(projects)
    .where(and(eq(projects.name, name), eq(projects.city, city), eq(projects.district, district)));
  if (!p) return null;
  // 租金與投報率推估不對外提供(2026-12 起只做房價實登)
  const { est_rent, est_roi, est_rent_market, est_roi_market, rent_samples, rent_samples_market, ...project } = p;

  // 備查建案可能同名多筆(分期),優先取有完工日(使照 > 首次登記)的那筆
  const comms = await db.select().from(communities)
    .where(and(eq(communities.name, name), eq(communities.city, city), eq(communities.district, district)))
    .orderBy(asc(communities.case_no));
  const comm = comms.find((c) => (c.use_issue_date ?? c.first_reg) != null) ?? comms[0] ?? null;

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

  // 契約建材設備表(只在成功抽到時才回傳)
  const [mat] = await db.select({
    sections: contract_materials.sections, pdf_url: contract_materials.pdf_url,
  }).from(contract_materials)
    .where(and(
      eq(contract_materials.project_name, name),
      eq(contract_materials.city, city),
      eq(contract_materials.district, district),
      eq(contract_materials.status, "ok"),
    ));
  // 建材分類摘要(etl/classify-materials.ts 產出;無資料時不回傳)
  const [factRow] = await db.select({
    kitchen_brands: contract_material_facts.kitchen_brands,
    bath_brands: contract_material_facts.bath_brands,
    floor_materials: contract_material_facts.floor_materials,
    kitchen_tier: contract_material_facts.kitchen_tier,
    bath_tier: contract_material_facts.bath_tier,
    floor_tier: contract_material_facts.floor_tier,
  }).from(contract_material_facts)
    .where(and(
      eq(contract_material_facts.project_name, name),
      eq(contract_material_facts.city, city),
      eq(contract_material_facts.district, district),
    ));
  const facts = factRow
    ? {
        kitchen_brands: JSON.parse(factRow.kitchen_brands ?? "[]") as string[],
        bath_brands: JSON.parse(factRow.bath_brands ?? "[]") as string[],
        floor_materials: JSON.parse(factRow.floor_materials ?? "[]") as string[],
        kitchen_tier: factRow.kitchen_tier, bath_tier: factRow.bath_tier, floor_tier: factRow.floor_tier,
      }
    : null;
  const materials = mat
    ? { sections: JSON.parse(mat.sections ?? "[]") as { title: string; body: string }[], pdf_url: mat.pdf_url, facts }
    : null;

  const regDate = comm?.use_issue_date ?? comm?.first_reg;
  const regYear = regDate ? new Date(regDate).getFullYear() : null;
  const nowYear = new Date().getFullYear();
  const completed = regYear != null && regYear <= nowYear;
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
  // 預售棟戶代號 ↔ 門牌:交屋辦移轉時同筆交易會在 a 檔以門牌再揭露(日期/樓層/總價相同),
  // 兩檔 self-join 即得對照錨點;前端按門牌多數決把轉售歸回棟別圖欄位。
  let firstHandExcluded = 0;
  let unitDoors: { unit_id: string | null; addr: string | null; n: number }[] = [];
  const caseNos = comms.map((c) => c.case_no);
  if (completed && regDate && caseNos.length) {
    const rows = await db.select({
      deal_date: sale_deals.deal_date, floor_no: sale_deals.floor_no,
      rooms: sale_deals.rooms, baths: sale_deals.baths,
      total_price: sale_deals.total_price, unit_price: sale_deals.unit_price,
      area_ping: sale_deals.area_ping,
      parking_count: sale_deals.parking_count, parking_type: sale_deals.parking_type,
      parking_price: sale_deals.parking_price, parking_area_ping: sale_deals.parking_area_ping,
      addr_key: sale_deals.addr_key, building_type: sale_deals.building_type,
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
    resales = genuine.slice(0, 200).map(({ addr_key, building_type, has_prior, ...r }) => ({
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
  const matching = caseNos.length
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

  return {
    project,
    metrics,
    community: comm && {
      households: totalHouseholds, street: comm.street, permit_no: comm.permit_no,
      first_reg: comm.first_reg, declare_date: comm.declare_date,
      use_issue_date: comm.use_issue_date, phases: comms.length,
    },
    band: completed ? ageBand(regYear, nowYear) : "presale",
    build_year: completed ? regYear : null,
    deals,
    resales,
    first_hand_excluded: firstHandExcluded,
    unit_doors: unitDoors,
    materials,
    matching,
  };
}

export type ProjectDetail = NonNullable<Awaited<ReturnType<typeof loadProjectDetail>>>;
