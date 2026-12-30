import assert from "node:assert/strict";
import test from "node:test";
import { linksToKeep, permitDatesToKeep, type DoorLink } from "../etl/keep-links";

const link = (addr_key: string, case_no: string, match_method: string): DoorLink => ({ addr_key, case_no, match_method, matched_parcels: 1, confidence: 98 });

test("rebuilding door links keeps official matches this machine could not re-check", () => {
  const previous = [link("甲路1號", "A", "parcel"), link("乙路2號", "A", "permit-door"), link("丙路3號", "A", "neighbor"), link("丁路4號", "leju|x", "leju-door"),
    link("戊路5號", "已撤銷", "parcel"), link("己路6號", "A", "parcel")];
  // 己路6號這次重新比對過,以新的為準
  assert.deepEqual(linksToKeep(previous, new Set(["己路6號"]), new Set(["A"])).map((l) => l.addr_key), ["甲路1號", "乙路2號"]);
});

test("rebuilding cases keeps permit dates found earlier, unless the permit changed or a new date was found", () => {
  const old = (case_no: string, permit_no: string | null, use_issue_date: string | null) => ({ case_no, permit_no, use_issue_date });
  const previous = [old("A", "P1", "2025-12-23"), old("B", "P2", "2024-01-01"), old("C", "P3", "2023-05-05"), old("D", null, "2022-02-02"), old("E", "P5", null)];
  const rebuilt = [old("A", "P1", null), old("B", "P2", "2024-01-09"), old("C", "P3-變更", null), old("D", null, null), old("E", "P5", null), old("F", "P6", null)];
  assert.deepEqual([...permitDatesToKeep(previous, rebuilt)], [["A", "2025-12-23"]]);
});
