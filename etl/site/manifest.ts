/** R2 上現有的檔案:檔名 → 內容雜湊,以及建案總數 */
export type Manifest = { projects: number; files: Record<string, string> };

/** 比對新舊,只留要動的。建案數突然少三成以上多半是 ETL 出事,寧可不更新 */
export function diffManifest(old: Manifest, next: Manifest): { upload: string[]; remove: string[] } {
  if (!next.projects) throw new Error("沒有任何建案,不上傳");
  if (next.projects < old.projects * 0.7) throw new Error(`建案由 ${old.projects} 降到 ${next.projects},少了三成以上,不上傳`);
  return {
    upload: Object.keys(next.files).filter((k) => old.files[k] !== next.files[k]),
    remove: Object.keys(old.files).filter((k) => !(k in next.files)),
  };
}
