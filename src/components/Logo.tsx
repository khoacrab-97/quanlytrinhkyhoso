// Logo ứng dụng: hồ sơ (tờ trình có góc gấp) + dấu tick đã ký duyệt. Cùng hình với src/app/icon.svg (icon tab web).
export function Logo({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#f59e0b" />
      <rect x="22" y="8" width="26" height="36" rx="4" fill="#fde7b8" />
      <path d="M18 13h16l8 8v27a4 4 0 0 1-4 4H18a4 4 0 0 1-4-4V17a4 4 0 0 1 4-4z" fill="#fff" />
      <path d="M34 13v6a2 2 0 0 0 2 2h6z" fill="#adc9e9" />
      <path d="M20 27h11M20 33h16M20 39h9" stroke="#1e3a5f" strokeWidth="3" strokeLinecap="round" />
      <circle cx="44" cy="44" r="12" fill="#1e3a5f" stroke="#f59e0b" strokeWidth="3" />
      <path d="M38.5 44.5l4 4 7.5-8" fill="none" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
