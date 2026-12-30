import { NextResponse } from "next/server";
import { MAP_CACHE_HEADERS } from "@/lib/api-params";
import { loadIslands } from "@/lib/islands";

export const dynamic = "force-dynamic";

// 首頁島圖:生活圈與行政區近一年的一坪行情+島上建案
export async function GET() {
  return NextResponse.json(await loadIslands(), { headers: MAP_CACHE_HEADERS });
}
