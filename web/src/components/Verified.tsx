export function Verified({ kind, size = 16 }: { kind: "blue" | "business" | "gov" | null | undefined; size?: number }) {
  if (!kind) return null;
  const fill = kind === "business" ? "#e2b719" : kind === "gov" ? "#829aab" : "#1d9bf0";
  return (
    <svg viewBox="0 0 22 22" width={size} height={size} aria-label="Verified" className="inline-block shrink-0">
      <path fill={fill} d="M20.4 11c0-1.4-.8-2.7-2-3.3.4-1.3.1-2.8-.9-3.8s-2.4-1.3-3.8-.9C13.1 1.8 11.9 1 10.5 1S7.9 1.8 7.3 3c-1.3-.4-2.8-.1-3.8.9s-1.3 2.4-.9 3.8C1.4 8.3.6 9.6.6 11s.8 2.7 2 3.3c-.4 1.3-.1 2.8.9 3.8s2.4 1.3 3.8.9c.6 1.2 1.9 2 3.3 2s2.7-.8 3.3-2c1.3.4 2.8.1 3.8-.9s1.3-2.4.9-3.8c1.2-.6 2-1.9 2-3.3z" />
      <path fill="#fff" d="M9.3 15.2 5.8 11.7l1.4-1.4 2.1 2.1 5.1-5.1 1.4 1.4z" />
    </svg>
  );
}
