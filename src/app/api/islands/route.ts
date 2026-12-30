import { TAIWAN, isMapKey } from "@/lib/cities";
import { islandsFile, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 島圖的行情:?map=north 是那一帶的行政區、生活圈與島上建案;map=taiwan 是每個縣市一座島。
// 沒帶 map 的是擴到全台之前就開著的頁面,回當時的範圍
export function GET(req: Request) {
  const map = new URL(req.url).searchParams.get("map");
  return siteDataResponse(islandsFile(map === TAIWAN || isMapKey(map) ? map : "north"), req);
}
