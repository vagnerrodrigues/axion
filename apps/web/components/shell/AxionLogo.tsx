/** Marca AXION para a navegação: "A" com o núcleo laranja, sem moldura, e o nome ao lado. */
export function AxionLogo({ size = 28, wordmark = true }: { size?: number; wordmark?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
        <path d="M5 28 L16 4 L27 28" fill="none" stroke="var(--ax-text)" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M10.6 22.2 L16 15.2 L21.4 22.2 Z" fill="var(--ax-accent)" />
      </svg>
      {wordmark && <span className="text-[19px] font-semibold tracking-[0.14em]">AXION</span>}
    </span>
  );
}
