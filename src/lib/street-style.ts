import { LINE_COLOR } from "@/lib/map-colors";

// 鋪在島面上的街道長什麼樣:OpenFreeMap Positron 換成房島配色。純資料,怎麼畫在 street-ground.ts。

/** OpenFreeMap Positron:CARTO Positron 的開源重製版,免 API key 且允許生產使用
 *  (CARTO 免費圖磚自 2026-11 起要求 API key,磁磚會印上 API KEY REQUIRED 浮水印) */
export const BASE_STYLE = "https://tiles.openfreemap.org/styles/positron";

// 底色就是島面的草地:放大時只是路和房子浮出來,不會換成另一張地圖
export const LAND = "#c3d99a";
const BUILT = "#cfdcae", GREEN = "#9fca78", WATER = "#1b7ba6", ROAD = "#ffffff", ROAD_EDGE = "#a3b880";
const FILL: Record<string, string> = {
  park: GREEN, landcover_wood: GREEN, water: WATER, landuse_residential: BUILT, building: "#ebe3c9", "aeroway-area": "#e6ead2", road_area_pier: LAND,
};
const LINE: Record<string, string> = {
  waterway: "#3b93ba", road_pier: LAND, highway_path: "#e9efd6", highway_minor: ROAD, highway_major_inner: ROAD, highway_major_casing: ROAD_EDGE,
  highway_major_subtle: "#e4ebcf", highway_motorway_inner: "#ffdf7e", highway_motorway_bridge_inner: "#ffdf7e", tunnel_motorway_inner: "#ffeab0",
  highway_motorway_casing: "#cfa640", highway_motorway_bridge_casing: "#cfa640", tunnel_motorway_casing: "#dcc07a", highway_motorway_subtle: "#e8cf8c",
};
const LINE_NAMES = ["match", ["get", "line"], ...Object.entries(LINE_COLOR).flat(), "#888"];

/** 換顏色與中文標籤、加上捷運與台鐵路線;不動圖磚來源 */
export function streetStyle(style: any): any {
  const layers = style.layers.filter((l: any) => !l.id.startsWith("boundary_") && !l.id.includes("shield")).map((l: any) => {
    if (l.type === "background") return { ...l, paint: { ...l.paint, "background-color": LAND } };
    if (l.type === "fill" && FILL[l.id]) return { ...l, paint: { "fill-color": FILL[l.id], "fill-opacity": 1 } };
    if (l.type === "line" && LINE[l.id]) return { ...l, paint: { ...l.paint, "line-color": LINE[l.id] } };
    if (l.type !== "symbol") return l;
    // 地名交給島的立牌,底圖只補路名;小地名走到街口才出來
    const place = l.id.startsWith("label_");
    return {
      ...l, ...(place ? { minzoom: 15 } : {}),
      layout: { ...l.layout, ...(l.layout?.["text-field"] ? { "text-field": ["coalesce", ["get", "name:zh-Hant"], ["get", "name:zh"], ["get", "name"]] } : {}) },
      paint: { ...l.paint, ...(l.paint?.["text-color"] ? { "text-color": "#5a5138", "text-halo-color": "rgba(255,252,240,.9)", "text-halo-width": 1.4 } : {}) },
    };
  });
  const rail = (id: string, status: string, paint: object) => ({
    id, type: "line", source: "rails", filter: ["==", ["get", "status"], status], layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": LINE_NAMES, "line-width": ["interpolate", ["linear"], ["zoom"], 13, 1.8, 16, 3.6], "line-opacity": 0.55, ...paint },
  });
  // 只畫有站點的線:營運實線、施工中虛線;規劃中的路線還沒定案,刻意不畫。壓在路名底下
  const names = layers.findIndex((l: any) => l.type === "symbol");
  layers.splice(names < 0 ? layers.length : names, 0, rail("rail-open", "operating", {}), rail("rail-building", "construction", { "line-dasharray": [2.4, 1.8] }));
  return { ...style, sources: { ...style.sources, rails: { type: "geojson", data: "/api/rail-lines" } }, layers };
}
