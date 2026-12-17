import createMiddleware from "next-intl/middleware";
import { routing } from "./i18n/routing";

// Proxy (antigo middleware): detecta o idioma (cookie > Accept-Language > pt-BR)
// e garante o prefixo /pt-BR, /en ou /es em toda rota.
export default createMiddleware(routing);

export const config = {
  matcher: "/((?!api|_next|_vercel|.*\\..*).*)",
};
