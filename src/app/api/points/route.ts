import { isMapKey } from "@/lib/cities";
import { ROOM_BANDS, type RoomBand } from "@/lib/rooms";
import { pointsFile, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 某一張島圖範圍內有座標的建案 GeoJSON(?map=north)。
// ?rooms=1|2|3|4p 時價格/總價/筆數改用該房數帶的彙總,無該格局的點不回傳
export function GET(req: Request) {
  const q = new URL(req.url).searchParams, rooms = q.get("rooms"), map = q.get("map");
  return siteDataResponse(pointsFile(isMapKey(map) ? map : "north", ROOM_BANDS.includes(rooms as RoomBand) ? rooms! : undefined), req);
}
