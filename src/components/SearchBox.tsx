import { useId, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import type { SearchSuggestion } from "@/lib/map-types";
import { cn } from "@/lib/utils";

const KIND: Record<SearchSuggestion["kind"], string> = {
  project: "建案", city: "縣市", district: "行政區", zone: "生活圈",
};

/** 搜尋框+下拉建議:選中即導航 */
export default function SearchBox({ query, setQuery, suggestions, onPick, placeholder, label, className, onDismiss }: {
  query: string; setQuery: (v: string) => void;
  suggestions: SearchSuggestion[]; onPick: (s: SearchSuggestion) => void;
  placeholder: string; label: string; className?: string;
  onDismiss?: () => void;         // 收合式搜尋:一出現就能打字,沒打字就離開時收起來
}) {
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const open = focused && suggestions.length > 0;
  const current = Math.min(active, suggestions.length - 1);
  function pick(s: SearchSuggestion) {
    onPick(s);
    setFocused(false);
    input.current?.blur(); // 行動版順便收鍵盤
  }
  return (
    <div className={cn("relative flex h-11 min-w-0 items-center gap-2 rounded-lg bg-white px-3 text-ink focus-within:outline-3 focus-within:outline-sun", className)}>
      <Search className="size-[18px] flex-none text-sea" aria-hidden="true" />
      {/* 字級固定 16px:iOS 聚焦時 <16px 會強制放大整頁導致跑版 */}
      <input ref={input} value={query} role="combobox" aria-label={label} aria-expanded={open} aria-controls={listId}
        aria-autocomplete="list" aria-activedescendant={open ? `${listId}-${current}` : undefined}
        autoComplete="off" placeholder={placeholder}
        onChange={(e) => { setQuery(e.target.value); setActive(0); }}
        autoFocus={onDismiss != null}
        onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); if (!query) onDismiss?.(); }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return; // 注音選字中的 Enter/方向鍵不是在選建議
          if (e.key === "Escape") { input.current?.blur(); return; }
          if (!open) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((current + 1) % suggestions.length); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((current - 1 + suggestions.length) % suggestions.length); }
          else if (e.key === "Enter") { e.preventDefault(); pick(suggestions[current]); }
        }}
        className="w-full min-w-0 border-0 bg-transparent text-base text-ink outline-none! placeholder:text-[#6b7c88]" />
      {query && (
        <button type="button" onClick={() => setQuery("")} aria-label="清除搜尋"
          className="grid size-8 flex-none place-items-center border-0 bg-transparent text-ink-soft"><X className="size-4" /></button>
      )}
      {open && (
        <div id={listId} role="listbox" aria-label="搜尋建議"
          className="absolute right-0 w-[max(100%,min(320px,calc(100vw-24px)))] top-[calc(100%+6px)] z-40 max-h-[min(340px,46vh)] overflow-y-auto rounded-lg border border-line bg-white py-1 shadow-lift">
          {suggestions.map((s, i) => (
            <button key={`${s.kind}|${s.key}`} id={`${listId}-${i}`} type="button" role="option" aria-selected={i === current} tabIndex={-1}
              className={cn("flex min-h-11 w-full items-center gap-2.5 border-0 bg-transparent px-3 py-2 text-left", i === current && "bg-foam")}
              onMouseDown={(e) => e.preventDefault()} // 搶在 blur 前,不然點擊還沒觸發下拉就收掉了
              onClick={() => pick(s)} onMouseEnter={() => setActive(i)}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-bold">{s.label}</span>
                <span className="block truncate text-[13px] text-ink-soft">{KIND[s.kind]}{s.sub && `・${s.sub}`}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
