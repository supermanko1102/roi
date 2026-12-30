import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { GET as health } from "../src/app/api/health/data/route";
import { GET as islands } from "../src/app/api/islands/route";
import { GET as places } from "../src/app/api/places/route";
import { GET as points } from "../src/app/api/points/route";
import { GET as projectDetail } from "../src/app/api/project-detail/route";
import sitemap from "../src/app/sitemap";
import { detailKey } from "../src/lib/site-data";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-data-"));
const put = (key: string, value: unknown) => {
  fs.mkdirSync(path.dirname(path.join(dir, key)), { recursive: true });
  fs.writeFileSync(path.join(dir, key), JSON.stringify(value));
};
const req = (url: string) => new Request(`http://localhost${url}`);
const detail = (city: string, name: string) => projectDetail(req(`/api/project-detail?${new URLSearchParams({ ...(city ? { city } : {}), district: "中壢區", name })}`));

before(async () => {
  process.env.SITE_DATA_DIR = dir;
  for (const map of ["north", "central"]) for (const rooms of ["all", "3"]) put(`points/${map}/${rooms}.json`, { map, rooms });
  for (const map of ["north", "taiwan"]) put(`islands/${map}.json`, { map });
  put("places.json", [{ kind: "city", key: "臺中市" }]);
  put("project-index.json", [
    { name: "甲/乙", city: "桃園市", district: "中壢區", deal_count: 3 }, { name: "一筆", city: "桃園市", district: "中壢區", deal_count: 1 },
  ]);
  const { file, id } = await detailKey("桃園市", "中壢區", "甲/乙?"), other = "f".repeat(24);
  fs.mkdirSync(path.join(dir, "projects"));
  // 同一個檔裡還有別的建案,而且別案的內容提到這個雜湊,也不能切錯行
  fs.writeFileSync(path.join(dir, file), [`${other} ${JSON.stringify({ project: { name: `別案\n${id} ` } })}`, `${id} ${JSON.stringify({ project: { name: "甲/乙?" } })}`, `${other} {}`].join("\n"));
});
after(() => { delete process.env.SITE_DATA_DIR; fs.rmSync(dir, { recursive: true, force: true }); });

test("points serve the file for the chosen room type and ignore unknown ones", async () => {
  assert.deepEqual(await (await points(req("/api/points?kind=presale&map=central"))).json(), { map: "central", rooms: "all" });
  assert.deepEqual(await (await points(req("/api/points?map=central&rooms=3"))).json(), { map: "central", rooms: "3" });
  assert.deepEqual(await (await points(req("/api/points?rooms=../project-index"))).json(), { map: "north", rooms: "all" });
});

test("islands serve one region at a time, and unknown regions fall back to the north", async () => {
  assert.deepEqual(await (await islands(req("/api/islands?map=taiwan"))).json(), { map: "taiwan" });
  assert.deepEqual(await (await islands(req("/api/islands?map=../places"))).json(), { map: "north" });
  assert.equal((await islands(req("/api/islands?map=central"))).status, 404);
  assert.deepEqual(await (await places(req("/api/places"))).json(), [{ kind: "city", key: "臺中市" }]);
});

test("project detail finds names with slashes and question marks, and old links without a city", async () => {
  assert.equal((await (await detail("桃園市", "甲/乙?")).json()).project.name, "甲/乙?");
  assert.equal((await detail("", "甲/乙?")).status, 200);
  assert.equal((await detail("桃園市", "沒有這個案")).status, 404);
  assert.equal((await detail("不存在市", "測試")).status, 400);
});

test("missing files are a 404, and health turns 503 when the data is old", async () => {
  assert.equal((await islands(req("/api/islands?map=kinmen"))).status, 404);
  assert.equal((await health()).status, 503);
  put("health.json", { completed_at: new Date().toISOString() });
  assert.equal((await health()).status, 200);
  put("health.json", { completed_at: "2026-01-01T00:00:00Z" });
  assert.equal((await health()).status, 503);
});

test("sitemap lists projects with at least three deals", async () => {
  assert.deepEqual((await sitemap()).map((x) => new URL(x.url).pathname), ["/", `/project/${["桃園市", "中壢區", "甲", "乙"].map(encodeURIComponent).join("/")}`]);
});
