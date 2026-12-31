// 早年(2017–2019)有建商把戶號寫進建案名稱,一戶登錄成一個建案:「合硯-光合硯A3-04」是 A3 那排的 4 樓。
// 這裡把名稱拆回「建案」和「戶號」:ETL 用它合併成交(etl/merge-households.ts),網站用它把舊網址轉到合併後的那一頁。
// 只列查證過的建案,不用規則去猜:「松町5」「松町7」這種是真的分期推出,不能併。

const PROJECTS: Record<string, string> = {
  "桃園市|楊梅區": "櫻花博",
  "桃園市|中壢區": "合硯-光合硯",
  "新北市|汐止區": "合嘉-耀東城|合康-御東城",
  "基隆市|仁愛區": "仁愛富悅",
};
/** A3-04、C1-05F、01-S3(一樓店面)、-A區 (A1-2F) */
const HOUSEHOLD = String.raw`(?:-([A-Z]區) ?)?\(?([A-Z]\d-\d{1,2}F?|\d{2}-S\d)\)?`;

export type Household = { project: string; unit: string };

/** 名稱裡帶著戶號就拆開,其他建案回 null。戶號寫成跟「棟及號」同一種格式(A3-04F),棟別圖才認得出樓層 */
export function splitHousehold(city: string, district: string, name: string): Household | null {
  const known = PROJECTS[`${city}|${district}`], m = known && name.match(new RegExp(`^(${known})${HOUSEHOLD}$`));
  if (!m) return null;
  const [, project, zone = "", unit] = m;
  return { project, unit: zone + (/-\d+$/.test(unit) ? `${unit}F` : unit) };
}
