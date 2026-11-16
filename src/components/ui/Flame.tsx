/** Hearth's flame mark, drawn as an outline so it works at any size. */
export function Flame({ size = 24, className, strokeWidth = 2 }: { size?: number; className?: string; strokeWidth?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M12 2.5c.6 3.4 4.2 5.6 5.6 8.6 1.6 3.5-.3 8.9-5.6 9.4-5 .4-8-3.2-7.4-7.3.3-2 1.5-3.4 2.4-4.2.1 1.6.8 2.8 1.9 3.3C8.6 8.6 10.6 5.1 12 2.5Z" />
      <path d="M12.2 20.5c-1.9-.1-3.1-1.6-2.8-3.3.3-1.4 1.6-2.3 2.4-3.6.8 1.3 2.6 2.5 2.7 4.1.1 1.6-.9 2.8-2.3 2.8Z" />
    </svg>
  );
}
