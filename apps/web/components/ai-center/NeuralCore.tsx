/** Núcleo neural: representa a infraestrutura da IA (o rosto representa a identidade). Puramente decorativo. */
export function NeuralCore({ active, className = "size-20" }: { active: boolean; className?: string }) {
  const nodes = [[50, 8], [86, 29], [86, 71], [50, 92], [14, 71], [14, 29]] as const;
  return (
    <svg aria-hidden viewBox="0 0 100 100" className={`flex-none ${active ? "text-ax-info" : "text-ax-subtle"} ${className}`} fill="none" stroke="currentColor">
      <circle cx="50" cy="50" r="42" strokeOpacity="0.18" />
      <ellipse cx="50" cy="50" rx="42" ry="17" strokeOpacity="0.22" />
      <ellipse cx="50" cy="50" rx="17" ry="42" strokeOpacity="0.22" />
      {nodes.map(([x, y], i) => <path key={i} d={`M50 50 L${x} ${y}`} strokeOpacity="0.45" />)}
      {nodes.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="3.4" fill="currentColor" stroke="none" className={active ? "motion-safe:animate-pulse" : ""} style={{ animationDelay: `${i * 260}ms` }} />)}
      <circle cx="50" cy="50" r="11" fill="currentColor" fillOpacity="0.2" />
      <circle cx="50" cy="50" r="5" fill="currentColor" stroke="none" />
    </svg>
  );
}
