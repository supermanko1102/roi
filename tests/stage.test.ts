import assert from "node:assert/strict";
import test from "node:test";
import { headline } from "../src/lib/metrics-core";
import { projectStage, stageText } from "../src/lib/stage";

const today = "2026-12-30", data = "2026-11-10";
const done = (date: string, yearOnly = false) => ({ date, yearOnly });
const stage = (completions: ReturnType<typeof done>[], deals: string[], on = today, upTo = data) => projectStage(completions, deals, on, upTo).stage;

test("a project moves from presale to new to used by itself as time passes", () => {
  const deals = ["2025-03-01", "2025-09-01", "2026-05-01"], built = [done("2026-10-15")];
  assert.equal(stage([], deals), "presale");
  assert.equal(stage(built, deals), "new");
  assert.equal(stage(built, deals, "2028-10-14"), "new");      // 差一天滿兩年
  assert.equal(stage(built, deals, "2028-10-15"), "used");
  assert.equal(stage([done("2025-12-20")], deals, "2027-01-20"), "new");  // 跨年 13 個月不會變成 2 年屋
  assert.equal(stage([done("2027-06-30")], deals), "presale");  // 完工日還沒到
});

test("no completion date: sold within two years is presale, otherwise it says presale has ended", () => {
  assert.equal(stage([], ["2018-07-01", "2024-11-10"]), "presale");
  assert.equal(stage([], ["2018-07-01", "2024-11-09"]), "ended");
  assert.equal(stageText(projectStage([], ["2015-01-01", "2018-07-01"], today, data)), "預售已結束，最後成交 2018 年");
  assert.equal(stageText(projectStage([], [], today, data)), "預售已結束");
});

test("a completion date that contradicts the presale deals is ignored", () => {
  const deals = ["2026-05-01", "2026-05-20", "2026-06-10"];
  assert.deepEqual(projectStage([done("1987-01-22")], deals, today, data), { stage: "presale", completed: null, year_only: false, age: null, last_presale: "2026-06-10" });
  assert.equal(projectStage([done("1987-01-22"), done("2026-09-01")], deals, today, data).completed, "2026-09-01");  // 改用下一個可信的
  assert.equal(stage([done("2024-01-01")], ["2023-01-01", "2023-06-01", "2025-06-01"]), "used");  // 少數餘屋晚賣不算配錯
});

test("a completion year inferred from deals is counted from mid-year and shown as approximate", () => {
  const s = projectStage([done("2016-01-01", true)], ["2014-03-01"], today, data);
  assert.equal(stageText(s), "中古屋，約 10 年");
  assert.equal(stageText(projectStage([done("2019-08-30")], ["2018-01-01"], today, data)), "中古屋，7 年");
  assert.equal(stage([done("2026-01-01", true)], ["2024-03-01"], "2026-03-01"), "new");
});

test("headline price: enough resales first, then the past year of presales, then all presales", () => {
  const presale = { n: 180, price: 33.8, total: 1848, area: 57 }, resale = { n: 6, price: 53, total: 2900, area: 56 };
  assert.deepEqual(headline(presale, { recent_n: 9, recent_price: 40 }, resale), { basis: "resale", ...resale });
  assert.deepEqual(headline(presale, { recent_n: 9, recent_price: 40 }, { ...resale, n: 2 }), { ...presale, basis: "recent", n: 9, price: 40 });
  assert.deepEqual(headline(presale, { recent_n: 2, recent_price: 40 }, null), { basis: "all", ...presale });
});
