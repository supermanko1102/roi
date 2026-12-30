/**
 * 放大層級與距離門檻的唯一來源。任何跟層級或距離相關的數字都放這裡,不要在元件裡寫裸數字。
 * 層級(zoom)跟一般網路地圖同一把尺:13 約看得到一個行政區,16 看得到巷子。換算在 island-geo 的 zoomOf。
 */

/** 島面從草地換成街道的過程:開始浮現 → 完全換好 */
export const STREET_FADE: [number, number] = [13, 14];
/** 過了這裡就算「看街道」:清單列出畫面內的建案,條件列多出篩選 */
export const STREET_ZOOM = 13.6;
/** 島從高台壓平成地面的過程:街道要看得清楚,崖壁就不能擋路 */
export const FLATTEN: [number, number] = [14.2, 15.6];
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
