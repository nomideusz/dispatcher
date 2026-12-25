import { useSearchParams } from "react-router";
import { cn } from "~/lib/utils";

/** 0 is all-time, back to the first published template. */
const periods = [7, 30, 90] as const;
export const RANGE_DAYS = [...periods, 0] as const;
export const MONEY_RANGE_DAYS = [...periods, 180, 0] as const;
export type RangeDays = (typeof MONEY_RANGE_DAYS)[number];

/** The page's range, kept in the URL (?days=7, ?days=all) so a link or
 * reload keeps it; 30 days is the default and stays out of the URL. */
export function useRangeDays(options: readonly RangeDays[] = RANGE_DAYS): [RangeDays, (days: RangeDays) => void] {
  const [params, setParams] = useSearchParams();
  const n = params.get("days");
  const days = options.find((d) => rangeParam(d) === n) ?? 30;
  const setDays = (d: RangeDays) =>
    setParams(
      (p) => {
        if (d === 30) p.delete("days");
        else p.set("days", rangeParam(d));
        return p;
      },
      { replace: true, preventScrollReset: true },
    );
  return [days, setDays];
}

const rangeParam = (d: RangeDays) => (d === 0 ? "all" : String(d));

/** Segmented control for a small fixed set of ranges. */
export function RangeToggle({
  value,
  onChange,
  options = RANGE_DAYS,
}: {
  value: number;
  onChange: (days: RangeDays) => void;
  options?: readonly RangeDays[];
}) {
  return (
    <div
      role="group"
      aria-label="Time range"
      className="inline-flex border bg-muted p-0.5"
    >
      {options.map((days) => (
        <button
          key={days}
          type="button"
          aria-pressed={days === value}
          onClick={() => onChange(days)}
          className={cn(
            "h-7 min-w-11 px-2 text-xs font-medium tabular-nums pointer-coarse:h-9 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
            days === value
              ? "bg-background text-foreground ring-1 ring-foreground/25"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {days === 0 ? "All" : `${days}d`}
        </button>
      ))}
    </div>
  );
}
