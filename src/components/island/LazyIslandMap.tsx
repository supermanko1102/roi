"use client";
import dynamic from "next/dynamic";
import type { Ref } from "react";
import type { IslandMapHandle, IslandMapProps } from "./IslandMap";

// three.js 約 180 KB(壓縮後),等頁面文字與清單出來再載。next/dynamic 不轉發 ref,所以改用一般 prop 傳。
const Loaded = dynamic(async () => {
  const IslandMap = (await import("./IslandMap")).default;
  return function WithHandle({ handle, ...props }: IslandMapProps & { handle?: Ref<IslandMapHandle> }) {
    return <IslandMap ref={handle} {...props} />;
  };
}, { ssr: false, loading: () => <p role="status" className="absolute inset-0 grid place-content-center text-[16px] text-white">島嶼正在浮出海面…</p> });
export default Loaded;
