import { cn } from "@/lib/utils";

export function Segmented<T extends string>({ label, value, options, onChange, className }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("flex rounded-lg bg-[#083c5c] p-1", className)}>
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}
          className="h-9 whitespace-nowrap rounded-md border-0 bg-transparent px-3 text-[14px] font-bold text-white aria-pressed:bg-white aria-pressed:text-ink">
          {text}
        </button>
      ))}
    </div>
  );
}

/** 面板清單的一列 */
export const shoreRow = "flex min-h-12 w-full items-center gap-3 border-0 border-t border-solid border-line bg-transparent py-2.5 text-left text-ink no-underline hover:bg-foam/60";
/** 可以按下去的條件 */
export const chipButton = "h-10 rounded-lg border border-solid border-line bg-white px-2.5 text-[14px] font-bold text-ink hover:bg-foam aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-white";
export const moreButton = "h-12 w-full border-0 border-t border-solid border-line bg-transparent text-[15px] font-bold text-sea";
