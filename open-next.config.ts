import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// 首頁等固定內容在 build 時就產生好,直接送出;建案頁每次由 R2 的現成資料組出來
export default defineCloudflareConfig({ incrementalCache: staticAssetsIncrementalCache });
