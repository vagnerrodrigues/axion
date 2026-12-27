"use client";

import { GlobeMark } from "@/components/livia/GlobeMark";
import type { AvatarTheme } from "@/lib/avatar/themes";
import { useAvatarTheme } from "./AssistantAvatar";

const back = "bg-[radial-gradient(circle,#14204a_0%,#080d22_60%,#030813_100%)]";

/** O avatar em miniatura (sem WebGL): ícone nas mensagens, nos cartões e reserva de quem não abre a cena. */
export function ThemeMark({ theme, className = "", label }: { theme: AvatarTheme; className?: string; label?: string }) {
  if (theme === "globe") return <GlobeMark className={className} label={label} />;
  const a11y = { role: label ? "img" : undefined, "aria-label": label, "aria-hidden": label ? undefined : true } as const;
  // eslint-disable-next-line @next/next/no-img-element -- arquivo pequeno e fixo, sem otimização a fazer
  if (theme === "humanoid") return <img {...a11y} src="/ai-assistant/avatar.jpg" alt="" width={96} height={96} className={`object-cover ${className}`} />;
  return (
    <span {...a11y} className={`inline-grid place-items-center ${back} ${className}`}>
      <svg viewBox="0 0 64 64" className="size-[86%]" fill="none">
        {theme === "aurora" ? (
          <>
            <defs><radialGradient id="ax-aurora-mark" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stopColor="#d9fff4" /><stop offset="0.35" stopColor="#35e0b0" /><stop offset="0.7" stopColor="#6a4df0" /><stop offset="1" stopColor="#1b1448" /></radialGradient></defs>
            <circle cx="32" cy="32" r="20" fill="url(#ax-aurora-mark)" />
            <path d="M6 40c10-12 18 6 28-4s16-12 24-6" stroke="#5ff2c4" strokeWidth="1.6" opacity="0.8" />
          </>
        ) : (
          <>
            <circle cx="32" cy="32" r="16" stroke="#3fc9ff" strokeWidth="2.4" strokeDasharray="3 2.6" />
            <circle cx="32" cy="32" r="9" stroke="#e55cff" strokeWidth="1.4" />
            <path d="M3 32h9l3-7 3 14 3-7h4M39 32h4l3-11 3 22 3-15 2 4h7" stroke="#8fe4ff" strokeWidth="1.4" />
          </>
        )}
      </svg>
    </span>
  );
}

export function AvatarMark(props: { className?: string; label?: string }) {
  return <ThemeMark theme={useAvatarTheme()} {...props} />;
}
