/**
 * 下載內政部實價登錄整批資料(城市清單見 src/lib/cities)
 * 資料源:https://plvr.land.moi.gov.tw(全國一包 zip,依檔名前綴挑城市)
 * 用法:
 *   tsx etl/download-lvr.ts              # 最新一期
 *   tsx etl/download-lvr.ts 114S4 115S1  # 指定季別(民國年S季)
 *   tsx etl/download-lvr.ts 20261211     # 指定某一期的發布日(1/11/21 日);內政部約保留最近三個月
 * 產出:etl/downloads/{season}/{code}_lvr_land_{a|b|c|a_land}.csv
 */
import fs from "node:fs";
import path from "node:path";
import AdmZip from "adm-zip";
import { parse } from "csv-parse/sync";
import { CITIES } from "../src/lib/cities";

const OUT = path.join(import.meta.dirname, "downloads");
// a=中古買賣 b=預售;a_land=買賣交易的坐落地號(社區歸戶用)。c=租賃 2026-12 起不抓
const KINDS = ["a", "b", "a_land"];
const wantedFor = (code: string) => KINDS.map((k) => `${code}_lvr_land_${k}.csv`);

/**
 * 每旬(1/11/21)發布一期,預售成交日剛好涵蓋約 40 天前的那 10 天;九期合起來就是一季的打包檔,
 * 季界在 2/11、5/11、8/11、11/11。旬檔以「季#旬」入庫(如 115S4#1101)累積不互相覆蓋,
 * 待該季打包檔釋出後由 parse 整季取代。
 * 一律看檔案裡的預售成交日,不看今天的日期:內政部常遲發,而且標錯季的旬檔不會被打包檔取代,同一批成交會算兩次。
 * @param dealDate 檔案裡的預售成交日(民國年月日,如 1151110)
 */
export function batchInfo(dealDate: string) {
  if (!/^\d{7}$/.test(dealDate)) throw new Error(`看不出這期的成交日:${dealDate}`);
  const y = +dealDate.slice(0, 3), md = +dealDate.slice(3), day = +dealDate.slice(5);
  const season =
    md >= 1111 ? `${y + 1}S1` :
    md >= 811 ? `${y}S4` :
    md >= 511 ? `${y}S3` :
    md >= 211 ? `${y}S2` : `${y}S1`;
  const decade = day <= 10 ? "01" : day <= 20 ? "11" : "21";
  return { season, label: `${season}#${dealDate.slice(3, 5)}${decade}` };
}

export function prevSeason(season: string) {
  const y = +season.slice(0, 3), s = +season.slice(4);
  return s === 1 ? `${y - 1}S4` : `${y}S${s - 1}`;
}

/** zip 裡各縣市預售成交日的中間值。整期都落在同一旬,用中間值而不用最晚的一天,一筆日期打錯(出現過 2071 年)才不會標錯期 */
export function typicalPresaleDate(zip: AdmZip): string {
  const dates: string[] = [];
  for (const e of zip.getEntries()) if (CITIES.some((c) => e.entryName.toLowerCase() === `${c.code}_lvr_land_b.csv`)) {
    const [head, ...rows] = parse(e.getData().toString("utf-8"), { bom: true, relax_quotes: true, relax_column_count: true }) as string[][];
    const at = head.indexOf("交易年月日");
    for (const r of rows) if (/^\d{7}$/.test(r[at] ?? "")) dates.push(r[at]);
  }
  return dates.sort()[dates.length >> 1] ?? "";
}

/** @param which 季別、某一期的發布日,或 null=最新一期。回傳所屬季別 */
async function download(which: string | null): Promise<string> {
  const url = which && /^\d{8}$/.test(which)
    ? `https://plvr.land.moi.gov.tw/DownloadHistory?type=history&fileName=${which}`
    : which
    ? `https://plvr.land.moi.gov.tw/DownloadSeason?season=${which}&type=zip&fileName=lvr_landcsv.zip`
    : `https://plvr.land.moi.gov.tw/Download?type=zip&fileName=lvr_landcsv.zip`;

  console.log(`[download] ${which ?? "最新一期"} <- ${url}`);
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} (季別可能尚未釋出)`);
  const buf = Buffer.from(await res.arrayBuffer());

  let zip: AdmZip;
  try {
    zip = new AdmZip(buf);
  } catch {
    throw new Error("回應不是有效 zip(季別可能尚未釋出)");
  }
  const isSeason = which != null && /^\d{3}S[1-4]$/.test(which);
  const batch = isSeason ? { season: which, label: which } : batchInfo(typicalPresaleDate(zip)), { label } = batch;
  const dir = path.join(OUT, label);
  fs.mkdirSync(dir, { recursive: true });
  const hits = new Map(CITIES.map((c) => [c.code, 0]));
  const wanted = new Map(CITIES.flatMap((c) => wantedFor(c.code).map((f) => [f, c.code] as const)));
  for (const entry of zip.getEntries()) {
    const name = entry.entryName.toLowerCase();
    const code = wanted.get(name);
    if (code != null) {
      fs.writeFileSync(path.join(dir, name), entry.getData());
      console.log(`  saved ${name} (${(entry.header.size / 1024).toFixed(0)} KB)`);
      hits.set(code, (hits.get(code) ?? 0) + 1);
    }
  }
  // 缺檔不能靜默:某城市整組沒抓到通常是代碼寫錯或該期未含該市
  for (const c of CITIES) {
    if (!hits.get(c.code)) {
      console.warn(`  [warn] ${label} 找不到${c.name}(${c.code}_*)檔案,zip 內容:`,
        zip.getEntries().map((e) => e.entryName).slice(0, 20));
    }
  }
  return batch.season;
}

async function main() {
  const seasons = process.argv.slice(2);
  if (seasons.length > 0) {
    for (const s of seasons) await download(s);
    return;
  }
  const season = await download(null); // 最新一旬,以「季#旬」累積入庫
  const prev = prevSeason(season);
  try {
    await download(prev); // 順帶重抓上一個完整季度,自動回補被旬檔覆蓋不到的區間
  } catch (e) {
    console.warn(`[download] ${prev} 跳過:${e instanceof Error ? e.message : e}`);
  }
}

// batchInfo 供測試 import;僅直接執行時才下載
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) main().catch((e) => { console.error(e); process.exit(1); });
