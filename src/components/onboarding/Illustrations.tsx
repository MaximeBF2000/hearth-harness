/** Line-art illustrations in the accent color, used by empty states. */

export function EmptyBox() {
  return (
    <svg width="96" height="82" viewBox="0 0 96 82" fill="none" className="text-accent" aria-hidden>
      <ellipse cx="48" cy="72" rx="34" ry="6" fill="currentColor" opacity="0.08" />
      <g stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M37 6l4 8M48 3v9M59 6l-4 8" />
        <path d="M24 34l24-10 24 10-24 10-24-10Z" />
        <path d="M24 34v24l24 10 24-10V34" />
        <path d="M48 44v24" />
        <path d="M24 34l-6 8 24 10 6-8M72 34l6 8-24 10-6-8" />
      </g>
    </svg>
  );
}

export function OpenFolder() {
  return (
    <svg width="220" height="170" viewBox="0 0 220 170" fill="none" className="text-accent glow" aria-hidden>
      <ellipse cx="104" cy="150" rx="78" ry="12" fill="currentColor" opacity="0.08" />
      <g stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M164 14l-6 20M188 30l-18 14M196 60l-20 4" />
        <path d="M40 132V44a10 10 0 0 1 10-10h34l12 14h58a10 10 0 0 1 10 10v10" />
        <path d="M40 132l18-56a10 10 0 0 1 9.6-7H170a8 8 0 0 1 7.6 10.4L162 125a10 10 0 0 1-9.6 7H40Z" fill="currentColor" fillOpacity="0.08" />
      </g>
    </svg>
  );
}
