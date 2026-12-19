/**
 * UFOT 品牌标记：开环 + 逃逸点。
 * 环顶留 110° 缺口，一点游离在缺口右上方——"未被束缚的思想"。
 * 环用 currentColor（跟随上下文），点固定用品牌余烬色（#e85d2a，与 favicon 一致）。
 */
export function BrandMark({
  size = 32,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M 13.35 19.54 A 13 13 0 1 1 34.65 19.54"
        fill="none"
        stroke="currentColor"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <circle cx="32.5" cy="10.5" r="3.5" fill="var(--brand-ember, #e85d2a)" />
    </svg>
  );
}
