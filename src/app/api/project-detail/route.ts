import { parseCity, validText } from "@/lib/api-params";
import { detailResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

const bad = (error: string) => Response.json({ error }, { status: 400 });

// 建案詳情:彙總 + 備查資訊(戶數/建照/完工)+ 全部成交明細(含解約件,前端自行拆分計算)
// city 缺省視為桃園市:多城市之前發出的分享網址沒有 city 段,要繼續能開
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams, city = parseCity(q.get("city") || "桃園市").value;
  const district = q.get("district"), name = q.get("name");
  if (!city) return bad("bad city");
  if (!district || !name) return bad("district & name required");
  if (!validText(district, 30) || !validText(name, 160)) return bad("bad district or name");
  return detailResponse(city, district, name);
}
