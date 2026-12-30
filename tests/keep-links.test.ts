import assert from "node:assert/strict";
import test from "node:test";
import { linksToKeep, type DoorLink } from "../etl/keep-links";

const link = (addr_key: string, case_no: string, match_method: string): DoorLink => ({ addr_key, case_no, match_method, matched_parcels: 1, confidence: 98 });

test("rebuilding door links keeps official matches this machine could not re-check", () => {
  const previous = [link("甲路1號", "A", "parcel"), link("乙路2號", "A", "permit-door"), link("丙路3號", "A", "neighbor"), link("丁路4號", "leju|x", "leju-door"),
    link("戊路5號", "已撤銷", "parcel"), link("己路6號", "A", "parcel")];
  // 己路6號這次重新比對過,以新的為準
  assert.deepEqual(linksToKeep(previous, new Set(["己路6號"]), new Set(["A"])).map((l) => l.addr_key), ["甲路1號", "乙路2號"]);
});
