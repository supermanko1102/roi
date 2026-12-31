/** 相鄰兩棟大約隔多遠(公尺):街道上一棟房子占 30 公尺 */
const APART = 56;
/** 黃金角:一圈圈往外排時,任兩棟都不會剛好排成一直線 */
const TURN = Math.PI * (3 - Math.sqrt(5));

/**
 * 很多建案只登錄到同一塊地或同一個路口,座標完全相同。輸出地圖時讓它們從那個點往外緊靠著排開,看得出有幾個;
 * 只差在排法,資料庫裡的座標不變。散開的距離跟數量的平方根成正比:以前排成一圈、半徑跟數量成正比,近百個就散到一公里半外。
 */
export function spreadOut<T extends { lat: number; lng: number }>(points: T[], order: (p: T) => string): Map<T, [lng: number, lat: number]> {
  const out = new Map<T, [number, number]>();
  for (const group of Map.groupBy(points, (p) => `${p.lat.toFixed(6)}|${p.lng.toFixed(6)}`).values()) {
    if (group.length === 1) continue;
    group.map((p) => [order(p), p] as const).sort(([a], [b]) => a.localeCompare(b, "zh-Hant")).forEach(([, p], i) => {
      const far = APART * 0.56 * Math.sqrt(i + 0.5), angle = i * TURN - Math.PI / 2;
      out.set(p, [
        +(p.lng + (Math.cos(angle) * far) / (111_320 * Math.cos((p.lat * Math.PI) / 180))).toFixed(6),
        +(p.lat + (Math.sin(angle) * far) / 111_320).toFixed(6),
      ]);
    });
  }
  return out;
}
