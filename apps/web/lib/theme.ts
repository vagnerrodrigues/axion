export type Theme = "dark" | "light" | "system";
export const THEMES: Theme[] = ["dark", "light", "system"];
const KEY = "axion.theme";
const LIGHT = "(prefers-color-scheme: light)";

/** Roda no <head>, antes da primeira pintura: evita piscar escuro para quem escolheu claro. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem("${KEY}");if(t==="system")t=matchMedia("${LIGHT}").matches?"light":"dark";if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

const paint = (theme: Theme) => {
  document.documentElement.dataset.theme = theme === "system" ? (matchMedia(LIGHT).matches ? "light" : "dark") : theme;
};

/** A escolha fica na conta (banco); a cópia no navegador só serve para a primeira pintura. */
export function applyTheme(theme: Theme) {
  try { localStorage.setItem(KEY, theme); } catch {}
  paint(theme);
}

/** A troca de idioma recria o <html>: repinta com a última escolha antes de a sessão voltar a carregar. */
export function restoreTheme() {
  try { const t = localStorage.getItem(KEY) as Theme | null; if (t && THEMES.includes(t)) paint(t); } catch {}
}

export function watchSystemTheme() {
  const q = matchMedia(LIGHT), on = () => paint("system");
  q.addEventListener("change", on);
  return () => q.removeEventListener("change", on);
}
