/** 門牌↔備查案的對應(building_community 的一列) */
export type DoorLink = { addr_key: string; case_no: string; matched_parcels: number | null; match_method: string | null; confidence: number | null };

/**
 * 重建門牌對應時要沿用的舊列。
 * 地號比對只掃得到這台機器上下載過的期別(GitHub 上只有最近幾期),使照門牌要連桃園市的系統(GitHub 常連不上);
 * 這兩種都是官方資料對出來的事實,這次沒掃到不代表不成立。鄰棟推定、樂居、預售門牌每次都能完整重算,不必沿用。
 */
export function linksToKeep(previous: DoorLink[], rebuilt: Set<string>, cases: Set<string>): DoorLink[] {
  return previous.filter((l) => (l.match_method === "parcel" || l.match_method === "permit-door") && !rebuilt.has(l.addr_key) && cases.has(l.case_no));
}

type PermitDate = { case_no: string; permit_no?: string | null; use_issue_date?: string | null };

/**
 * 重建備查案時要沿用的使照發照日:case_no → 日期。
 * 桃園的使照要逐案連市府系統查,建照字號又常和備查案寫得不一樣,光靠 use_permits 表對不回來;
 * 建照字號沒變、這次沒查到的,就用上次查到的日期。
 */
export function permitDatesToKeep(previous: PermitDate[], rebuilt: PermitDate[]): Map<string, string> {
  const before = new Map(previous.map((c) => [c.case_no, c]));
  const keep = new Map<string, string>();
  for (const c of rebuilt) {
    const old = before.get(c.case_no);
    if (!c.use_issue_date && old?.use_issue_date && c.permit_no && old.permit_no === c.permit_no) keep.set(c.case_no, old.use_issue_date);
  }
  return keep;
}
