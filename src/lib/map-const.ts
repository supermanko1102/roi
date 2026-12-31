/**
 * 放大層級與距離門檻的唯一來源。任何跟層級或距離相關的數字都放這裡,不要在元件裡寫裸數字。
 * 層級(zoom)跟一般網路地圖同一把尺:13 約看得到一個行政區,16 看得到巷子。換算在 island-geo 的 zoomOf。
 */

/** 過了這裡就是「看街道」:島與島之間的水退掉、島沉平,整片接回真正的陸地;清單列出畫面內的建案,條件列多出篩選。
 *  不是島就是街道,沒有中間狀態:兩套疊在一起時,真的河會流進假的海裡,看不懂 */
export const STREET_ZOOM = 13.2;
/** 從街道退回島,要比 STREET_ZOOM 再遠這麼多:在交界上來回時才不會一直漲潮退潮 */
export const STREET_SLACK = 0.15;
/** 看街道時鏡頭慢慢抬到正上方的過程:路名才不會被壓扁 */
export const OVERHEAD: [number, number] = [14, 16.5];
/** 街道上還看得到鄰近各區名字的最近距離;再近就只剩腳下這一區 */
export const AREA_SIGN_ZOOM = 15.6;
/** 最近能放到多近 */
export const MAX_ZOOM = 18;
/** 導航到單一建案的落點 */
export const PROJECT_ZOOM = 16.4;

// 「近捷運」「近交流道」篩選門檻(直線距離,公尺)
export const NEAR_METRO_M = 800;   // 步行約 10 分
export const NEAR_IC_M = 2000;

// 總價帶篩選:預售買家用預算找案,不是用單價
export const TOTAL_FILTERS: { key: string; label: string; min?: number; max?: number }[] = [
  { key: "all", label: "不限" },
  { key: "1000", label: "1,000萬內", max: 1000 },
  { key: "1500", label: "1,000–1,500萬", min: 1000, max: 1500 },
  { key: "2000", label: "1,500–2,000萬", min: 1500, max: 2000 },
  { key: "2000p", label: "2,000萬以上", min: 2000 },
];
