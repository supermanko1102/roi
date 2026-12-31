import test from "node:test";
import assert from "node:assert/strict";
import { movedTo, moveTo } from "../src/lib/project-url";

test("old addresses move to the new domain with the same page and query", () => {
  const host = "priceisland.com", old = "https://houseland.someone.workers.dev";
  assert.equal(movedTo(`${old}/`, host), "https://priceisland.com/");
  assert.equal(movedTo(`${old}/?proj=%E6%A1%83%E5%9C%92&z=16`, host), "https://priceisland.com/?proj=%E6%A1%83%E5%9C%92&z=16");
  assert.equal(movedTo("https://www.priceisland.com/project/%E6%A1%83/a", host), "https://priceisland.com/project/%E6%A1%83/a");
  assert.equal(movedTo(`${old}/api/islands?map=north`, host), null, "還開著的舊頁面要能繼續讀資料");
  assert.equal(movedTo("https://priceisland.com/", host), null, "新網址不能轉給自己");
  assert.equal(movedTo("http://priceisland.com/?m=north", host, true), "https://priceisland.com/?m=north");
  assert.equal(movedTo("http://localhost:8787/", host, true), null);
});

test("redirects are never cached: the cache ignores the domain and would loop the new address onto itself", () => {
  const res = moveTo("https://priceisland.com/project/a");
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "https://priceisland.com/project/a");
  assert.equal(res.headers.get("cache-control"), "no-store");
});
