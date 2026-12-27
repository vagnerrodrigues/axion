/**
 * Temas do avatar da assistente. A lista é espelhada na API (apps/api/src/common/avatar-themes.ts).
 * Tema novo: acrescente aqui e lá, desenhe em components/avatar e traduza `avatarThemes.names/hints`.
 */
export const AVATAR_THEMES = ["globe", "humanoid", "aurora", "pulse"] as const;
export type AvatarTheme = (typeof AVATAR_THEMES)[number];
export const DEFAULT_AVATAR: AvatarTheme = "globe";

export const isAvatarTheme = (v: unknown): v is AvatarTheme => (AVATAR_THEMES as readonly unknown[]).includes(v);
/** A escolha da pessoa vence; sem ela vale a da organização; sem nenhuma, o padrão do produto. */
export const resolveAvatar = (personal?: string | null, organization?: string | null): AvatarTheme =>
  isAvatarTheme(personal) ? personal : isAvatarTheme(organization) ? organization : DEFAULT_AVATAR;
