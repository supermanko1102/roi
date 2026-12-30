import { ROOM_BANDS, type RoomBand } from "@/lib/rooms";
import { pointsFile, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 有座標的建案 GeoJSON(屋齡帶為屬性)。
// ?rooms=1|2|3|4p 時價格/總價/筆數改用該房數帶的彙總,無該格局的點不回傳
export function GET(req: Request) {
  const rooms = new URL(req.url).searchParams.get("rooms");
  return siteDataResponse(pointsFile(ROOM_BANDS.includes(rooms as RoomBand) ? rooms! : undefined), req);
}
