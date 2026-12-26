# ADR-048: a Lívia é um globo holográfico

## Decisão (2026-12-26)
A assistente deixa de ter rosto humano. A identidade dela é um globo holográfico 3D em tempo real, em azul e ciano,
sobre uma base circular. Substitui a personagem 3D (`lib/ai-assistant`) e o avatar em relevo (`lib/ai-avatar`).

## Como é feito
- React Three Fiber (já usado na tela de login) sobre three 0.187; brilho com `UnrealBloomPass`. Nenhuma dependência nova.
- `components/livia/LiviaGlobe.tsx`: entrada única. Recebe só o estado e o áudio; não conhece o motor de IA.
- `components/livia/GlobeScene.tsx` e `shaders.ts`: cena. Geometria criada uma vez; o movimento é feito nos shaders.
- `lib/livia/state.ts`: estados, suavização do áudio, nível de qualidade e enquadramento (testado, sem desenho).
- `lib/livia/land.ts`: máscara dos continentes gerada do Natural Earth (domínio público, pacote `world-atlas`).
- `components/livia/GlobeMark.tsx`: miniatura vetorial (ícone na conversa, Central da IA e reserva sem WebGL).

## Estados
| Estado | Quando | O que se vê |
|---|---|---|
| inativo | microfone fechado, sem pedido | rotação lenta, menos brilho |
| ouvindo | gravando ou microfone aberto | ondas discretas, reage ao volume da pessoa |
| processando | transcrevendo ou pensando | órbitas rápidas, partículas para o centro, varredura |
| falando | voz tocando ou resposta sendo escrita | ondas de energia |
| executando | ferramenta em uso ou ação confirmada | arcos de conexão entre pontos |
| alerta | erro | tudo mais fraco, sem cor quente |

## Áudio
Volume e três faixas de frequência vêm de um `AnalyserNode` (voz do servidor e microfone). A voz do próprio aparelho
(`speechSynthesis`) não entrega o fluxo: nesse caso, e quando a resposta é só escrita, há uma respiração suave e
constante, sem fingir sincronia.

## Desempenho
Versão leve (menos partículas, sem brilho em pós-processo, 30 quadros) em aparelho com até 4 núcleos ou 4 GB, tela de
toque pequena ou renderização por software; e quando os quadros caem por alguns segundos. A cena para fora da tela ou
com a aba escondida. Com `prefers-reduced-motion`, fica parada e só redesenha quando o estado muda.
