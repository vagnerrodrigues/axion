"use client";

import dynamic from "next/dynamic";
import { useMe } from "@/components/desk/AppShell";
import { resolveAvatar, type AvatarTheme } from "@/lib/avatar/themes";
import type { AvatarProps } from "./types";

// Cada tema é baixado só quando é o escolhido.
const THEMES: Record<AvatarTheme, React.ComponentType<AvatarProps>> = {
  globe: dynamic(() => import("@/components/livia/LiviaGlobe").then((m) => m.LiviaGlobe), { ssr: false }),
  humanoid: dynamic(() => import("./HumanoidAvatar").then((m) => m.HumanoidAvatar), { ssr: false }),
  aurora: dynamic(() => import("./ShaderAvatar").then((m) => m.AuroraAvatar), { ssr: false }),
  pulse: dynamic(() => import("./ShaderAvatar").then((m) => m.PulseAvatar), { ssr: false }),
};

/** O tema que vale para a pessoa logada. */
export function useAvatarTheme(): AvatarTheme {
  const me = useMe();
  return resolveAvatar(me.identity.assistantAvatar, me.tenant?.assistantAvatar);
}

/** A assistente, no tema escolhido. `theme` força um tema (pré-visualização). */
export function AssistantAvatar({ theme, ...props }: AvatarProps & { theme?: AvatarTheme }) {
  const chosen = useAvatarTheme();
  const Avatar = THEMES[theme ?? chosen];
  return <Avatar {...props} />;
}
