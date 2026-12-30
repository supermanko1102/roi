// 網站的資料來源:每日 ETL 算好、放在 R2 的 JSON 檔(etl/export-site-data.ts 產生)。
// 網站本身不連資料庫,也不在請求時計算;檔名與內容的對應只寫在這個檔案。
// 正式環境讀 R2;本機開發與測試讀資料夾(預設 .site-data,先跑 pnpm data:export)。

export const SITE_FILES = {
  projectIndex: "project-index.json",
  places: "places.json",
  stations: "stations.json",
  railLines: "rail-lines.json",
  districts: "districts.json",
  zones: "zones.json",
  health: "health.json",
} as const;

/** 一張島圖的行情與島上建案;taiwan 是每個縣市一座島的那一層 */
export const islandsFile = (map: string) => `islands/${map}.json`;
/** 某一張島圖範圍內有座標的建案;選了房型就換成該房型的價格與筆數 */
export const pointsFile = (map: string, rooms?: string) => `points/${map}/${rooms ?? "all"}.json`;

// 建案詳情打包成 256 個檔,每行「雜湊 JSON」。一案一檔會有近四千個小檔,
// Cloudflare 的管理 API 每 5 分鐘只收 1,200 次,資料大更新那天會傳不完。
/** 建案在哪個檔、哪一行(名稱可能含「/」「?」,用雜湊當鍵) */
export async function detailKey(city: string, district: string, name: string): Promise<{ file: string; id: string }> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${city}|${district}|${name}`));
  const id = [...new Uint8Array(hash)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
  return { file: `projects/${id.slice(0, 2)}.txt`, id };
}

/** 只切出那一行,不解析整個檔 */
async function detailText(city: string, district: string, name: string): Promise<string | null> {
  const { file, id } = await detailKey(city, district, name), found = await open(file);
  if (!found) return null;
  const text = `\n${await new Response(found.body).text()}`, at = text.indexOf(`\n${id} `);
  if (at < 0) return null;
  const from = at + id.length + 2, end = text.indexOf("\n", from);
  return text.slice(from, end < 0 ? undefined : end);
}

export async function readDetail<T>(city: string, district: string, name: string): Promise<T | null> {
  const text = await detailText(city, district, name);
  return text === null ? null : JSON.parse(text) as T;
}

export type Bucket = { get(key: string): Promise<{ body: ReadableStream; httpEtag: string } | null> };
let bucket: Bucket | null = null;
/** src/worker.ts 直接回 API 時,由它交出 R2 */
export function useBucket(b: Bucket) { bucket = b; }

type SiteFile = { body: ReadableStream; etag: string | null };

async function open(key: string): Promise<SiteFile | null> {
  if (process.env.NODE_ENV === "production" && !process.env.SITE_DATA_DIR) {
    if (!bucket) {
      const { getCloudflareContext } = await import("@opennextjs/cloudflare");
      bucket = ((await getCloudflareContext({ async: true })).env as unknown as { SITE_DATA: Bucket }).SITE_DATA;
    }
    const file = await bucket.get(key);
    return file && { body: file.body, etag: file.httpEtag };
  }
  const [{ readFile }, path] = await Promise.all([import("node:fs/promises"), import("node:path")]);
  const file = path.join(process.env.SITE_DATA_DIR ?? ".site-data", key);
  const bytes = await readFile(/* turbopackIgnore: true */ file).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
  return bytes && { body: new Blob([new Uint8Array(bytes)]).stream(), etag: null };
}

/** 讀進來用(頁面、sitemap) */
export async function readSiteData<T>(key: string): Promise<T | null> {
  const file = await open(key);
  return file && (await new Response(file.body).json()) as T;
}

// 資料一天最多更新一次:瀏覽器 10 分鐘內重用,之後先給舊的、背景換新
const CACHE = "public, max-age=600, stale-while-revalidate=86400", JSON_TYPE = "application/json; charset=utf-8";
const notFound = () => Response.json({ error: "not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });

export async function detailResponse(city: string, district: string, name: string): Promise<Response> {
  const text = await detailText(city, district, name);
  return text === null ? notFound() : new Response(text, { headers: { "Cache-Control": CACHE, "Content-Type": JSON_TYPE } });
}

/** 原封不動送給瀏覽器:不解析、不重新序列化,幾乎不花運算時間 */
export async function siteDataResponse(key: string, req?: Request): Promise<Response> {
  const file = await open(key);
  if (!file) return notFound();
  const headers: Record<string, string> = { "Cache-Control": CACHE, ...(file.etag ? { ETag: file.etag } : {}) };
  if (file.etag && req?.headers.get("if-none-match")?.includes(file.etag)) {
    await file.body.cancel();
    return new Response(null, { status: 304, headers });
  }
  return new Response(file.body, { headers: { ...headers, "Content-Type": JSON_TYPE } });
}
