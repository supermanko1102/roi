import type { Feature, FeatureCollection, Point } from "geojson";
import type { Stage } from "@/lib/stage";

/**
 * 前端地圖資料的型別契約。
 * 欄位真相:建案點=lib/points.ts 的 toFeatureCollection、
 * 島形=/geo/{map}.json、車站=/api/stations。後端改欄位名時這裡跟著改,tsc 會揪出所有引用點。
 */

/** 建案點位屬性(選配欄位後端輸出時會省略) */
export type PresaleProps = {
  stage: Stage;                   // 預售中/新成屋/中古屋/預售已結束
  city: string;
  district: string;
  price: number | null;           // 主要價格,扣車位(萬/坪);選法見 metrics-core 的 headline
  deal_count: number;
  median_total: number | null;    // 中位總價(萬)
  median_area?: number;           // 中位坪數(建案才有)
  households?: number;            // 預售備查層棟戶數
  name?: string;
  resale_n?: number;              // 主要價格用轉售時,近兩年轉售筆數
  cancel_count?: number;
  // 建案指標(lib/project-metrics;算不出來就省略)
  recent_n?: number;              // 近一年成交筆數(預售+轉售)
  last_deal?: string;             // 最近成交日
  cancel_rate?: number;           // 解約率 %
  // 以下由前端 enrich 補上(最近車站/交流道)
  st_name?: string; st_line?: string; st_m?: number;
  ic_name?: string; ic_m?: number;
};
export type PresaleFeature = Feature<Point, PresaleProps>;
export type PresaleFC = FeatureCollection<Point, PresaleProps>;

/** 車站/交流道(kind 區分)與軌道線 */
export type StationProps = { name: string; line: string; status: string; kind?: "station" | "interchange" };
export type StationFC = FeatureCollection<Point, StationProps>;

/** 車站/交流道攤平後的距離索引項 */
export type TransportStop = { name: string; line: string; status: string; kind: string; lng: number; lat: number };

/** 搜尋下拉建議:選中後直接飛到目標(建案打開詳情、行政區/生活圈登島) */
export type SearchSuggestion = {
  kind: "project" | "city" | "district" | "zone";
  key: string;
  label: string;
  sub?: string;
};

/** 全量建案搜尋索引(/api/project-index):含尚無座標的案,geo=false 時只開詳情不飛過去 */
export type ProjectIndexEntry = {
  name: string; city: string; district: string;
  deal_count: number | null; unit_price: number | null; geo: boolean;
};

