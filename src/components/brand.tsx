import Link from "next/link";
import { cn } from "@/lib/utils";

const EN = "Price Island";
export const SITE_NAME = `房島 ${EN}`;

/** 品牌字樣:一律連回島圖首頁 */
export function Brand({ className }: { className?: string }) {
  return (
    <Link href="/" aria-label={`${SITE_NAME} 首頁`} className={cn("flex flex-none items-center gap-2.5 text-white no-underline max-mob:gap-1.5", className)}>
      {/* 向量小圖,不需要走圖片最佳化 */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/houseland.svg" width={36} height={36} alt="" className="size-9 flex-none max-mob:size-8" />
      <span className="flex items-baseline gap-1.5 leading-none">
        <b className="font-display text-[21px] font-black max-mob:text-[19px]">房島</b>
        <span className="text-[13px] font-bold text-white/80 max-mob:text-[12px]">{EN}</span>
      </span>
    </Link>
  );
}
