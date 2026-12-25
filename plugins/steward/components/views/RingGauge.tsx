import { cn } from "../../bb-ui/lib/utils.ts";

export interface RingGaugeProps {
  readonly percent: number;
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly label?: string;
  readonly ariaLabel?: string;
  readonly className?: string;
}

/**
 * Theme-token SVG ring gauge. Uses `currentColor` exclusively so light/dark
 * themes and third-party BB skins drive the palette with zero hardcoded hex.
 */
export function RingGauge({
  percent,
  size = 56,
  strokeWidth = 5,
  label,
  ariaLabel,
  className,
}: RingGaugeProps) {
  const clamped = Math.max(
    0,
    Math.min(100, Number.isFinite(percent) ? percent : 0),
  );
  const radius = Math.max(4, (size - strokeWidth) / 2);
  const center = size / 2;
  const circumference = 2 * Math.PI * radius;
  const dash = (clamped / 100) * circumference;
  const toneClass =
    clamped >= 95
      ? "text-destructive"
      : clamped >= 80
        ? "text-amber-500"
        : "text-primary";

  return (
    <div
      role="img"
      aria-label={ariaLabel ?? `${Math.round(clamped)}%`}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center",
        toneClass,
        className,
      )}
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          stroke="currentColor"
          className="text-muted-foreground/20"
        />
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          stroke="currentColor"
          strokeLinecap={dash > 0 ? "round" : "butt"}
          strokeDasharray={`${dash} ${circumference}`}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[11px] font-semibold leading-none tabular-nums text-foreground">
          {Math.round(clamped)}%
        </span>
        {label ? (
          <span className="mt-0.5 max-w-full truncate px-1 text-[9px] leading-none text-muted-foreground">
            {label}
          </span>
        ) : null}
      </div>
    </div>
  );
}
