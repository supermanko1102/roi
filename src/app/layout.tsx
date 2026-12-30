import type { Metadata } from "next";
import { Noto_Sans_TC } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import { SITE_NAME } from "@/components/brand";
import { siteUrl } from "@/lib/project-url";
import "./globals.css";

// 只有品牌字樣與大標用粗黑體;中文字檔會依實際用字分段下載,所以不預載
const heavy = Noto_Sans_TC({ weight: "900", preload: false, display: "swap", variable: "--font-heavy" });

const title = `${SITE_NAME}｜你的預算，買得起哪裡？`;
const description = "把北北桃預售屋的實價登錄變成一張立體島圖：地形越高一坪越貴，綠色長到你的預算為止；一路放大，看得到街道和每個建案。";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title, description,
  applicationName: SITE_NAME,
  openGraph: { title, description, type: "website", locale: "zh_TW", siteName: SITE_NAME },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-Hant" className={`font-sans ${heavy.variable}`}>
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
