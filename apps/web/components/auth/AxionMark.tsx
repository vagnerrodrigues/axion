export function AxionMark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" aria-hidden="true">
      <rect width="34" height="34" rx="9" fill="#17181c" stroke="#2b2c31" />
      <path d="M9 26 L17 8 L25 26" fill="none" stroke="#f5f5f5" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12.2 19.6 L17 20.6 L21.8 19.6" fill="none" stroke="#ff6b2c" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="17" cy="20.6" r="2.9" fill="#ff6b2c" />
    </svg>
  );
}
