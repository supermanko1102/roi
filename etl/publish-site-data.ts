/**
 * 把 export-site-data 算好的檔案傳到 R2,網站立刻換成新資料(不必重新部署)。
 * 只傳內容有變的檔;manifest.json 記錄每個檔的雜湊,最後才寫,中途失敗下次會補傳。
 * 用法:tsx etl/publish-site-data.ts [資料夾] [--local]   (--local=本機模擬的 R2,給 pnpm preview 用)
 * 需要 CLOUDFLARE_API_TOKEN、CLOUDFLARE_ACCOUNT_ID,或先 wrangler login。
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SITE_FILES } from "../src/lib/site-data";
import { diffManifest, type Manifest } from "./site/manifest";

const args = process.argv.slice(2), target = args.includes("--local") ? "--local" : "--remote";
const DIR = path.resolve(args.find((a) => !a.startsWith("--")) ?? ".site-data"), BUCKET = "houseland-data", MANIFEST = "manifest.json";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "publish-"));

const wrangler = (...cmd: string[]) => execFileSync("pnpm", ["exec", "wrangler", "r2", ...cmd, target], {
  encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, env: { ...process.env, WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false" },
});

function currentManifest(): Manifest {
  const file = path.join(tmp, "old.json");
  try { wrangler("object", "get", `${BUCKET}/${MANIFEST}`, "--file", file); }
  catch (e) {
    const text = `${(e as { stderr?: string }).stderr}${(e as { stdout?: string }).stdout}`;
    if (/specified key does not exist|not found|10007/i.test(text)) return { projects: 0, files: {} };  // 第一次上傳
    throw new Error(`讀不到目前的 manifest:${text.slice(0, 500)}`);
  }
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

function main() {
  const next: Manifest = { projects: JSON.parse(fs.readFileSync(path.join(DIR, SITE_FILES.projectIndex), "utf-8")).length, files: {} };
  for (const f of fs.readdirSync(DIR, { recursive: true, withFileTypes: true })) if (f.isFile() && /\.(json|txt)$/.test(f.name)) {
    const file = path.join(f.parentPath, f.name);
    next.files[path.relative(DIR, file).split(path.sep).join("/")] = createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 20);
  }
  const { upload, remove } = diffManifest(currentManifest(), next);
  if (upload.length) {
    const list = path.join(tmp, "list.json");
    fs.writeFileSync(list, JSON.stringify(upload.map((key) => ({ key, file: path.join(DIR, key) }))));
    wrangler("bulk", "put", BUCKET, "--filename", list, "--content-type", "application/json", "--concurrency", "20");
  }
  for (const key of remove) wrangler("object", "delete", `${BUCKET}/${key}`);
  if (upload.length || remove.length) {
    const file = path.join(tmp, "new.json");
    fs.writeFileSync(file, JSON.stringify(next));
    wrangler("object", "put", `${BUCKET}/${MANIFEST}`, "--file", file, "--content-type", "application/json");
  }
  console.log(`[publish] 上傳 ${upload.length}、刪除 ${remove.length}、沒變 ${Object.keys(next.files).length - upload.length}(${target.slice(2)})`);
}

try { main(); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
