/**
 * 城市設定:全管線唯一的城市來源。ETL 逐城市迴圈、API 依此過濾地理資產。
 * name 一律用實登/NLSC 原生寫法(臺北市),UI 顯示用 display(台北);
 * 地址剝前綴請用 cityPrefixRe(涵蓋 aliases 的臺/台變體)。
 * 上線開關:把城市加進 CITIES 即啟用(資料要先回填,見 plan Phase 4 runbook)。
 */
export type City = {
  code: string;               // 實登批次檔檔名前綴(h=桃園 a=臺北 f=新北)
  name: string;               // 資料原生城市名(存 DB 用)
  display: string;            // UI 顯示名
  aliases: string[];          // 地址中可能出現的變體(臺/台、改制前)
  region: "北部" | "中部" | "南部" | "東部" | "離島";
  metroOperators?: string[];  // TDX Rail/Metro operator 代碼
  tdxBusCity?: string;        // TDX 公車 API 的城市路徑;沒填就不抓公車站牌
  wholeCity?: boolean;        // 實登檔沒有分區,「鄉鎮市區」直接寫市名(新竹市、嘉義市)
};

/** 由北到南。連江縣沒有預售成交,不列。 */
export const CITIES: City[] = [
  { code: "h", name: "桃園市", display: "桃園", aliases: [], region: "北部", metroOperators: ["TYMC"], tdxBusCity: "Taoyuan" },
  { code: "a", name: "臺北市", display: "台北", aliases: ["台北市"], region: "北部", metroOperators: ["TRTC"], tdxBusCity: "Taipei" },
  // 環狀線/淡海輕軌/安坑輕軌是三個 operator
  { code: "f", name: "新北市", display: "新北", aliases: ["台北縣"], region: "北部", metroOperators: ["NTMC", "NTDLRT", "NTALRT"], tdxBusCity: "NewTaipei" },
  { code: "c", name: "基隆市", display: "基隆", aliases: [], region: "北部" },
  { code: "o", name: "新竹市", display: "新竹市", aliases: [], region: "北部", wholeCity: true },
  { code: "j", name: "新竹縣", display: "新竹縣", aliases: [], region: "北部" },
  { code: "g", name: "宜蘭縣", display: "宜蘭", aliases: [], region: "東部" },
  { code: "k", name: "苗栗縣", display: "苗栗", aliases: [], region: "中部" },
  { code: "b", name: "臺中市", display: "台中", aliases: ["台中市"], region: "中部", metroOperators: ["TMRT"] },
  { code: "n", name: "彰化縣", display: "彰化", aliases: [], region: "中部" },
  { code: "m", name: "南投縣", display: "南投", aliases: [], region: "中部" },
  { code: "p", name: "雲林縣", display: "雲林", aliases: [], region: "中部" },
  { code: "i", name: "嘉義市", display: "嘉義市", aliases: [], region: "南部", wholeCity: true },
  { code: "q", name: "嘉義縣", display: "嘉義縣", aliases: [], region: "南部" },
  { code: "d", name: "臺南市", display: "台南", aliases: ["台南市"], region: "南部" },
  { code: "e", name: "高雄市", display: "高雄", aliases: [], region: "南部", metroOperators: ["KRTC", "KLRT"] },
  { code: "t", name: "屏東縣", display: "屏東", aliases: [], region: "南部" },
  { code: "u", name: "花蓮縣", display: "花蓮", aliases: [], region: "東部" },
  { code: "v", name: "臺東縣", display: "台東", aliases: ["台東縣"], region: "東部" },
  { code: "x", name: "澎湖縣", display: "澎湖", aliases: [], region: "離島" },
  { code: "w", name: "金門縣", display: "金門", aliases: [], region: "離島" },
];

export const CITY_NAMES = CITIES.map((c) => c.name);

const byName = new Map<string, City>();
for (const c of CITIES) { byName.set(c.name, c); for (const a of c.aliases) byName.set(a, c); }

/** 以任何寫法(含別名)找城市;查無回 null。 */
export function cityByName(name: string): City | null {
  return byName.get(name) ?? null;
}

/** UI 顯示名(臺北市 → 台北);未知城市原樣返回。 */
export function cityDisplay(name: string): string {
  return byName.get(name)?.display ?? name;
}

/** 剝掉開頭的「縣市+鄉鎮市區」,重複出現的一併剝掉(實登有「新竹市新竹市埔頂路」「桃園市觀音區桃園市觀音區…」) */
export function stripArea(address: string, district: string): string {
  let a = address.trim();
  for (let prev = ""; prev !== a; ) {
    prev = a;
    a = a.replace(cityPrefixRe, "");
    if (district && a.startsWith(district)) a = a.slice(district.length);
  }
  return a;
}

/** 比對地址開頭的城市名(含臺/台別名),用於剝前綴或抽出城市。 */
export const cityPrefixRe = new RegExp(
  `^(${CITIES.flatMap((c) => [c.name, ...c.aliases]).join("|")})`,
);

/** 台灣本島的範圍(車站/軌道抓取用;離島沒有軌道)。 */
export const ALL_BBOX = { s: 21.85, w: 119.95, n: 25.35, e: 122.05 };
