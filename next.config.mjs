/** @type {import("next").NextConfig} */
const nextConfig = {
  devIndicators: false,          // 開發時左下角的 N 會蓋住首頁的預算牌子;編譯錯誤照樣會跳出來
  // 街道已經併進島圖(放大就是街道):舊的 /map 網址帶著原本的參數回到首頁,/?proj=…、/?lng=… 首頁直接認得
  async redirects() {
    return [{ source: "/map", destination: "/", permanent: false }];
  },
};
export default nextConfig;
