import { stripArea } from "../src/lib/cities";

const ROAD = "(?:[^,，、]{1,12}?(?:路|街|大道)(?:[一二三四五六七八九十]段)?)";

export const toHalf = (s: string) =>
  s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
   .replace(/－/g, "-");

const CN_DIGIT = "一二三四五六七八九";

/**
 * 中文數字(1~99)轉阿拉伯數字,用於比對前的正規化:
 * NLSC 回傳的街名是中文數字(新富十一街),實登地址是阿拉伯數字(新富11街)。
 * 兩側都過同一個轉換,誤轉(統一路→統1路)不影響相等性比較。
 */
export const normalizeCnNums = (s: string) =>
  s.replace(/[一二三四五六七八九十]+/g, (m) => {
    const match = m.match(new RegExp(`^([${CN_DIGIT}])?(十)?([${CN_DIGIT}])?$`));
    if (!match || (!match[1] && !match[2] && !match[3]) || (match[1] && !match[2] && match[3])) return m;
    const tens = match[2] ? (match[1] ? CN_DIGIT.indexOf(match[1]) + 1 : 1) : 0;
    const ones = match[2] ? (match[3] ? CN_DIGIT.indexOf(match[3]) + 1 : 0) : CN_DIGIT.indexOf(match[1]!) + 1;
    return String(tens * 10 + ones);
  });

export type ParsedSiteAddress =
  | { kind: "door"; road: string; q: string }
  | { kind: "cross"; road: string; road2: string; q: string; q2: string }
  | { kind: "road"; road: string; q: string };

export type AddressCandidate = { raw: string; source: "deal" | "community" };

/** 成交地址永遠優先；備查地址去空白、去重後才依序作 fallback。 */
export function siteAddressCandidates(address: string | null, communityStreets: string[]): AddressCandidate[] {
  const candidates: AddressCandidate[] = [];
  if (address?.trim()) candidates.push({ raw: address.trim(), source: "deal" });
  for (const street of communityStreets) {
    const raw = street.trim();
    if (raw && !candidates.some((candidate) => candidate.raw === raw))
      candidates.push({ raw, source: "community" });
  }
  return candidates;
}

/** 「後潭里後潭424號」「苑坑里6鄰苑坑60號」→ 村里 + 其餘;沒寫村里時 village 為空字串 */
export function splitVillage(a: string): { village: string; rest: string } {
  const m = a.match(/^([^0-9０-９號街路段巷弄]{1,4}[村里])(?!大道|路|街|[東西南北]?[一二三四五六七八九十]*[路街])[0-9０-９]{0,3}鄰?/);
  return m && m[0].length < a.length ? { village: m[1], rest: a.slice(m[0].length) } : { village: "", rest: a };
}

const SAME_PLACE_M = 300;
/** 同一鄉鎮可能有兩條同名的路或巷:查到的位置都在附近才採用,隔太遠就當作查不到 */
export function onePlace<T extends { lat: number; lng: number }>(hits: T[]): T | null {
  const [first] = hits;
  return first && hits.every((h) => Math.hypot((h.lat - first.lat) * 110_950, (h.lng - first.lng) * 101_500) <= SAME_PLACE_M) ? first : null;
}

/** 將預售工地描述拆成門牌、確切路口或僅路名；僅路名不得當成精確點位。 */
export function parseSiteAddress(city: string, district: string, raw: string): ParsedSiteAddress | null {
  const area = city === district ? city : `${city}${district}`;   // 新竹市、嘉義市沒有分區
  let a = splitVillage(stripArea(toHalf(raw), district)).rest
    .replace(/桃園區福林段.*$/, "") // 桃園區特有的髒資料尾綴
    .replace(/(之鄰地|附近等|附近|一帶|旁邊|旁|對面|斜對面|交界處|交界|上)$/, "");
  a = a.replace(/(\d+)[~〜-](\d+)號/, (_, x, y) => `${Math.round((+x + +y) / 2)}號`);

  const door = a.match(new RegExp(`^(${ROAD}(?:\\d+巷)?(?:\\d+弄)?)(\\d+)號`));
  if (door) return { kind: "door", road: door[1], q: `${area}${door[1]}${door[2]}號` };

  const delimitedCross = a.match(new RegExp(`^(${ROAD})[與和、及/／，.·](${ROAD})`));
  const adjacentCross = a.match(new RegExp(`^(${ROAD})(${ROAD})(?:交叉)?路?口`));
  const cross = delimitedCross ?? adjacentCross;
  if (cross) return {
    kind: "cross", road: cross[1], road2: cross[2],
    q: `${area}${cross[1]}`, q2: `${area}${cross[2]}`,
  };

  // 鄉下沒有路名、只有聚落名的門牌:「竹子腳60號」
  const hamlet = a.match(/^([^\d,，、。與和及/號段]{2,6})(\d+)號/);
  if (hamlet) return { kind: "door", road: hamlet[1], q: `${area}${hamlet[1]}${hamlet[2]}號` };

  const road = a.match(new RegExp(`^(${ROAD})`));
  if (road) return { kind: "road", road: road[1], q: `${area}${road[1]}` };
  return null;
}
