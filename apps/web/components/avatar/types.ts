import type { Mouth } from "@/lib/assistant/voice";
import type { AudioFrame, GlobeState } from "@/lib/livia/state";

/**
 * O contrato de todo tema: recebe o estado real da conversa e o áudio, nada mais. A tela de chamada passa
 * sempre o mesmo, e cada tema usa o que precisa.
 */
export interface AvatarProps {
  state?: GlobeState;
  /** Áudio real do momento (microfone ou voz), lido a cada quadro. `null` = sem fluxo de áudio. */
  audio?: () => AudioFrame | null;
  /** Boca da fala em andamento; só os temas com rosto usam. */
  mouth?: () => Mouth | null;
  label?: string;
  /** Faixas do palco cobertas por controles, em pixels: o desenho se enquadra no que sobra. */
  top?: number;
  bottom?: number;
}
