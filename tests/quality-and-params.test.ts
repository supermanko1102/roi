import test from "node:test";
import assert from "node:assert/strict";
import type { EtlRunMetrics } from "../db/schema";
import { parseCity } from "../src/lib/api-params";
import { evaluateQuality } from "../etl/quality-check";
import { assertReplacementSafe } from "../etl/replacement-safety";
import { canStopEarly } from "../etl/run-all";

const metrics = (count: number): EtlRunMetrics => ({
  tables: Object.fromEntries([
    "sale_deals", "presale_deals", "projects", "buildings",
    "communities", "district_band_stats", "zone_band_stats",
  ].map((name) => [name, count])),
  latest_deals: { sale: "2026-07-01", presale: "2026-07-01" },
  geocode: { total: 100, precise: 60, project_precise: 20 },
  integrity: { orphan_case_links: 0, orphan_building_cases: 0, orphan_entity_links: 0 },
  warnings: [],
});

test("city names accept both spellings and reject unknown cities", () => {
  assert.equal(parseCity("台北市").value, "臺北市");
  assert.equal(parseCity("不存在市").error, "bad city");
});

test("quality gate rejects empty or sharply regressed data", () => {
  assert.deepEqual(evaluateQuality(metrics(100), null).errors, []);
  const current = metrics(60);
  current.latest_deals.sale = "2026-06-01";
  const result = evaluateQuality(current, metrics(100));
  assert.ok(result.errors.some((error) => error.includes("跌幅超過 30%")));
  assert.ok(result.errors.some((error) => error.includes("倒退")));
});

test("quality gate ignores lease figures left over from earlier runs", () => {
  const previous = metrics(100);
  previous.tables.rent_deals = 80000;
  previous.latest_deals.rent = "2026-12-01";
  assert.deepEqual(evaluateQuality(metrics(100), previous), { errors: [], warnings: [] });
});

test("replacement guard runs before destructive publishes", () => {
  assert.doesNotThrow(() => assertReplacementSafe("test", 100, 80));
  assert.throws(() => assertReplacementSafe("test", 100, 60), /跌幅超過 30%/);
  assert.throws(() => assertReplacementSafe("test", 0, 0), /新資料為 0 筆/);
  assert.doesNotThrow(() => assertReplacementSafe("test", 100, 0, true));
});

test("nightly run only stops early when nothing is new and the last full run finished", () => {
  const same = "[115S4#1111] 內容與同季既有批次完全重複(MOI 滾動檔尚未更新),跳過整包";
  assert.equal(canStopEarly(same, "success"), true);
  assert.equal(canStopEarly(same, "failed"), false, "上次中途失敗:成交已入庫,定位與歸戶要補算");
  assert.equal(canStopEarly(same, "running"), false, "上次逾時被中斷");
  assert.equal(canStopEarly(same, undefined), false);
  assert.equal(canStopEarly(`${same}\n[115S3] 桃園 預售 12 筆`, "success"), false);
});
