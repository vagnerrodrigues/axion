/**
 * Copia texto. O navegador só libera navigator.clipboard em https ou localhost; em instalação na rede local por http
 * sobra o comando antigo, que copia de um campo temporário.
 */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* sem permissão ou sem https */ }
  const back = document.activeElement as HTMLElement | null;
  const field = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  field.style.cssText = "position:fixed;top:0;opacity:0";
  // Dentro de um diálogo modal só o conteúdo dele recebe foco.
  (back?.closest("dialog, [role=dialog]") ?? document.body).append(field);
  field.select();
  try { return document.execCommand("copy"); } catch { return false; } finally { field.remove(); back?.focus(); }
}
