export function LogoMark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      {/* platform mark: gold */}
      <defs>
        <linearGradient id="m15gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f1c75b" />
          <stop offset="1" stopColor="#c8962a" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="15" fill="url(#m15gold)" />
      <path d="M20 8a9 9 0 1 0 4 12A7 7 0 0 1 20 8z" fill="#fff" />
      <path d="M16 11v6l4 2" stroke="#a8322a" strokeWidth="2.4" fill="none" strokeLinecap="round" />
    </svg>
  );
}
