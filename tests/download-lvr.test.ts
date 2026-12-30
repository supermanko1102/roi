import assert from "node:assert/strict";
import test from "node:test";
import AdmZip from "adm-zip";
import { batchInfo, prevSeason, typicalPresaleDate } from "../etl/download-lvr";

test("a ten-day issue is filed under the season package that will later replace it", () => {
  // 2026-12-21 發布、成交日 11/1~11/10 的那期屬於 115S4;以前照發布日推成 116S1,整季檔公布後同一批成交會算兩次
  assert.deepEqual(batchInfo("1151110"), { season: "115S4", label: "115S4#1101" });
  assert.deepEqual(batchInfo("1151120"), { season: "116S1", label: "116S1#1111" });
  assert.equal(batchInfo("1160131").label, "116S1#0121");
  assert.equal(batchInfo("1150210").season, "115S1");
  assert.equal(batchInfo("1150211").season, "115S2");
  assert.equal(batchInfo("1150511").season, "115S3");
  assert.equal(batchInfo("1150810").season, "115S3");
  assert.equal(batchInfo("1150820").label, "115S4#0811");
  assert.throws(() => batchInfo(""), /看不出/);
  assert.equal(prevSeason("116S1"), "115S4");
});

test("one mistyped deal date does not move the whole issue to another season", () => {
  const zip = new AdmZip();
  zip.addFile("h_lvr_land_b.csv", Buffer.from("鄉鎮市區,交易年月日\nTOWN,DATE\n中壢區,1151101\n中壢區,1151106\n中壢區,1151110\n"));
  zip.addFile("g_lvr_land_b.csv", Buffer.from("鄉鎮市區,交易年月日\nTOWN,DATE\n宜蘭市,1600826\n"));
  assert.equal(batchInfo(typicalPresaleDate(zip)).label, "115S4#1101");
});
