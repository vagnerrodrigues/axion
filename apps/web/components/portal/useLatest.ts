"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Distância do fim (px) em que a pessoa ainda conta como "na última mensagem". */
const NEAR = 80;
const toEnd = () => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });

/**
 * Mantém a página na última mensagem: ao abrir, a cada mensagem nova e quando algo cresce (imagem que carrega, caixa de texto).
 * Só para se a pessoa subir para reler; aí `away` liga o botão de voltar. `latest` é o id da última mensagem ("" sem conversa).
 */
export function useLatest(content: RefObject<HTMLElement | null>, latest: string) {
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  const [seen, setSeen] = useState(latest);

  const jump = useCallback(() => { follow.current = true; toEnd(); }, []);

  useLayoutEffect(() => { if (latest && follow.current) toEnd(); }, [latest]);

  useEffect(() => {
    const el = content.current;
    if (!el || !latest) return;
    let last = scrollY;
    const onScroll = () => {
      const left = document.documentElement.scrollHeight - innerHeight - scrollY;
      // Só subir solta: a página crescer embaixo também afasta do fim, mas não é a pessoa que saiu.
      if (left < NEAR) follow.current = true;
      else if (scrollY < last) follow.current = false;
      last = scrollY;
      setAway(!follow.current);
      if (follow.current) setSeen(latest);
    };
    const sizes = new ResizeObserver(() => { if (follow.current) toEnd(); });
    sizes.observe(el);
    onScroll();
    addEventListener("scroll", onScroll, { passive: true });
    return () => { sizes.disconnect(); removeEventListener("scroll", onScroll); };
  }, [content, latest]);

  return { away, unseen: away && seen !== latest, jump };
}
