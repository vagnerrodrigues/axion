/** O globo em miniatura (desenho vetorial): ícone da Lívia onde não cabe uma cena 3D, e reserva sem WebGL. */
export function GlobeMark({ className = "", label }: { className?: string; label?: string }) {
  return (
    <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      className={`ax-globe-mark inline-grid place-items-center bg-[radial-gradient(circle,#0b3a8f_0%,#06122e_55%,#030813_100%)] ${className}`}>
      <svg viewBox="0 0 64 64" className="size-[86%]" fill="none">
        <circle cx="32" cy="32" r="17" stroke="#2b8cff" strokeWidth="1.6" />
        <g stroke="#38d6ff" strokeWidth="1" opacity="0.75">
          <ellipse cx="32" cy="32" rx="8" ry="17" />
          <path d="M15 32h34M18 23h28M18 41h28" />
        </g>
        <g className="ax-globe-orbit">
          <ellipse cx="32" cy="32" rx="27" ry="9" transform="rotate(-18 32 32)" stroke="#5fb4ff" strokeWidth="1.4" />
          <circle cx="56" cy="24.5" r="2.4" fill="#eaf6ff" />
        </g>
        <circle cx="32" cy="32" r="3.4" fill="#eaf6ff" />
      </svg>
    </span>
  );
}
