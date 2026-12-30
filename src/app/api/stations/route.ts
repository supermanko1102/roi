import { SITE_FILES, siteDataResponse } from "@/lib/site-data";

export const dynamic = "force-dynamic";

// 軌道車站與交流道(data/stations.geojson)
export const GET = (req: Request) => siteDataResponse(SITE_FILES.stations, req);
