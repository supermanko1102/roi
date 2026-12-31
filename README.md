# 房島 Price Island

全台灣預售屋成交行情。開場每個縣市是一座 3D 島，放大換成那一帶的行政區與生活圈，地形越高一坪越貴，綠色長到你的預算為止；放大可以看到島上的每個建案。
放大島圖就會看到街道與每個建案，另有建案頁。只做房價實價登錄，不含租約。Next.js 16 + three.js + MapLibre，跑在 Cloudflare Workers；資料每天由 GitHub Actions 更新到 R2。

完整資料流、資料表、地址 Agent、安全邊界、部署與維運交接請先讀
[`docs/PROJECT_ARCHITECTURE.md`](docs/PROJECT_ARCHITECTURE.md)。

## 快速開始(附示範資料,不用先跑 ETL)

```bash
cp .env.example .env
pnpm install
just local-dev       # 起 PostgreSQL → 套 migration → 塞示範種子資料 → 產生網站讀的檔案
pnpm dev             # http://localhost:3000
```

沒裝 [just](https://github.com/casey/just) 的話等價於 `pnpm db:up && pnpm db:migrate && pnpm db:seed && pnpm data:export`。
網站不連資料庫，只讀 `.site-data/`；資料庫有更新就重跑 `pnpm data:export`。
收環境:`just local-down`(資料保留);連 DB 資料一起刪:`just local-nuke`。

## Schema 管理(Drizzle)

`db/schema.ts` 是唯一的 schema 來源,ETL 與匯出程式共用同一份表定義與型別。

```bash
# 改表流程:編輯 db/schema.ts →
pnpm db:generate     # 產生 migration SQL(db/migrations/)
pnpm db:migrate      # 套用到 DATABASE_URL 指到的 DB
```

## 灌真實資料

```bash
pnpm etl:download            # 抓最新一期(或指定:tsx etl/download-lvr.ts 115S1 115S2)
pnpm etl:parse               # CSV → sale_deals / presale_deals
pnpm etl:geocode             # 門牌 → 座標(NLSC,平行查詢,首次全量約 20~30 分,之後增量幾分鐘)
pnpm etl:stats               # 重算 district_stats / projects / buildings,自動清除示範資料
pnpm etl:use-permits         # 匯入雙北使照資料(供社區屋齡判定)
pnpm etl:communities         # 地號交集 → 實體社區、建案與門牌歸戶
pnpm etl:geocode-projects    # 預售成交地址定位,失敗時以同名備查工地地址 fallback
pnpm etl:repair-projects     # 兩層定位都失敗後,先以官方證據做確定性修復
pnpm etl:quality             # 唯讀資料品質檢查(筆數/日期/geocode/孤兒關聯)
```

實價登錄每月 1、11、21 日更新。`etl:all` 會依序執行完整管線、寫入 `etl_runs`，
並在 GitHub Actions 顯示資料品質摘要；整批替換採 transaction，0 筆或驟降超過 30% 會拒絕發布。
只有確認要清空特定資料時才可對單支 ETL 使用 `--allow-empty`。

島圖的島形是預先切好的靜態檔；`data/` 的區界、生活圈或車站檔更新後，要重跑 `pnpm etl:island-geo` 並 commit `public/geo/`。

公開資料健康狀態在 `GET /api/health/data`；最近成功 ETL 超過 15 天時回傳 `503 stale`。
所有 API 都是每日更新時算好的檔案，請求時不查資料庫。

## 驗證與連線

```bash
pnpm typecheck
pnpm test
pnpm build
```

GitHub Actions 的 `CI` workflow 會在 main push／PR 使用 PostgreSQL 16 跑 migration、測試與 build。
push 到 main 且測試通過，會自動部署到 Cloudflare。不要從個人電腦部署，轉接工具會把本機 `.env` 包進成品。

## 資料流

```
plvr.land.moi.gov.tw ──download──> etl/downloads/{season}/{縣市代碼}_lvr_land_{a,b}.csv
        (a=中古買賣 b=預售)                 │ parse
                                            v
              sale_deals / presale_deals(原始層)
                          │ geocode(NLSC 門牌定位,geocode_cache 快取)
                          │ compute-stats / match-communities
                          v
              district_stats / projects / buildings / physical_communities
                          │ deterministic repair + ADK Agent(每日更新的其中一步)
                          │ (MOI evidence → Gemini text proposal → NLSC → district polygon)
                          v
                  validated project coordinates
                                            │
           data/districts.geojson ──┐  │
                          (內政部區界)  v  v
      export-site-data ──> R2 ──> Cloudflare Workers
                    /api/islands ──> 3D 島圖;/api/points ──> 放大後街道上的建案
```

## 產品顯示口徑

- 顯示建案名稱、行政區、狀態（預售中／新成屋／中古屋／預售已結束）、成交單價中位數、成交總價中位數、成交坪數中位數與逐筆成交紀錄
- 完工且近兩年轉售 3 筆以上的建案，主要價格用轉售；其他用預售
- 縣市、行政區的行情算進所有建案；登錄地址只寫到路名的建案標不出位置，只列在清單裡
- 只列成交事實，不替使用者判斷划不划算，也不跟附近的建案比貴比便宜（2026-12 移除）
- 不顯示租約、租金回報或投報率（2026-12 移除，租賃實登核對後認為失真）；排程也不再抓租約，資料庫裡的 `rent_deals` 是停用前的舊資料

已知限制(刻意保守):
- **預售**單價未拆車位坪(預售檔車位面積品質不穩)，閱讀單價時需留意各案申報差異
- 預售檔的車位申報品質不一，畫面只呈現資料中可辨識的車位金額
- 透天厝單價分母只有建物坪(土地價值含在總價裡)→ 棟級單價會遠高於大樓,不同型態間不可直接比較

## Roadmap

- [x] 中古屋棟級點位:實價登錄 2.0 完整門牌 → NLSC geocode → 歸戶 buildings → 前端 cluster 地圖
- [x] 建案詳情精簡為基本資料與逐筆成交，不顯示自動分析或投報試算
- [x] 實體社區歸戶:行政區＋標準化建案名合併分期，地號交集串接門牌與轉售
- [x] 預售建案座標:成交地址失敗時，以同市區同名備查案工地地址作精確門牌／路口 fallback
- [ ] 重劃區層:桃園地政局重劃範圍圖 → PostGIS `ST_Contains` 歸戶,支援「A7重劃區」粒度
- [x] 全台灣 21 縣市(`src/lib/cities.ts`)
