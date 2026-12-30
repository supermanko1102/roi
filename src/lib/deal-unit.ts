// 「棟及號」的解讀(不碰 React):棟別圖與成交列表共用。

/** 全形轉半形(棟及號、門牌常混用 ０-９、Ａ-Ｚ、－ 等全形字元) */
export function toHalfWidth(s: string): string {
  return s.replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

// 從「棟及號」解析出棟別與垂直戶別（stack）。
// 樓層資訊本身不從這裡取（已有 floor_no 欄位），只需把樓層 token 拿掉，
// 剩餘部分即為戶別，例如 A01-06F號→(棟"", 戶A01)、B棟6-9F號→(棟B, 戶6)、A棟14F-A號→(棟A, 戶A)。
export function parseStack(raw: string | null): { building: string; stack: string } | null {
  if (!raw) return null;
  let s = toHalfWidth(raw).trim().replace(/號$/, "");
  // 去掉最後一個樓層 token：可帶前導 - / ，多樓層以 . 、 相連（如 1.2.3F）
  s = s.replace(/[-/]?\d+(?:[.、]\d+)*F(?=[^F]*$)/i, "");
  const m = s.match(/^(.*?)棟/);
  const building = m ? `${m[1]}棟` : "";
  let stack = m ? s.slice(m[0].length) : s;
  stack = stack.replace(/^[-/.、]+|[-/.、]+$/g, "").trim();
  if (!building && !stack) return null;
  return { building, stack };
}

/** 給人看的戶別:「B棟1戶」 */
export function unitLabel(unitId: string | null): string {
  const parsed = parseStack(unitId);
  if (!parsed) return unitId || "戶別未登錄";
  return `${parsed.building}${parsed.stack ? `${parsed.stack}戶` : ""}`;
}
