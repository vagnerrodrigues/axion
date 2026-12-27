/**
 * Temas do avatar da assistente. A lista é espelhada na API (apps/api/src/common/avatar-themes.ts).
 * Tema novo: acrescente aqui e lá, desenhe em components/avatar e traduza `avatarThemes.names/hints`.
 */
export const AVATAR_THEMES = ["livia", "globe", "aurora", "pulse"] as const;
export type AvatarTheme = (typeof AVATAR_THEMES)[number];
export const DEFAULT_AVATAR: AvatarTheme = "livia";

export const isAvatarTheme = (v: unknown): v is AvatarTheme => (AVATAR_THEMES as readonly unknown[]).includes(v);
// "humanoid" foi substituído pela Lívia: quem o tinha escolhido passa a vê-la.
const current = (v?: string | null) => (v === "humanoid" ? "livia" : v);
/** A escolha da pessoa vence; sem ela vale a da organização; sem nenhuma, o padrão do produto. */
export const resolveAvatar = (personal?: string | null, organization?: string | null): AvatarTheme =>
{
  const [mine, org] = [current(personal), current(organization)];
  return isAvatarTheme(mine) ? mine : isAvatarTheme(org) ? org : DEFAULT_AVATAR;
};
