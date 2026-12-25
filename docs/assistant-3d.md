# Personagem 3D do AXION AI

## Diagnóstico (2026-12-25)
Next.js 16.5 (App Router), React 19.3, three 0.187 (sem drei). Conversa em `components/assistant/AssistantPanel.tsx`
(modo chamada e painel lateral); voz em `components/assistant/useVoice.ts`. O avatar anterior era a imagem 2D em
relevo (`lib/ai-avatar`), que continua como plano B sem WebGL.

## Como é feita
- **Modelo:** cabeça do [USC ICT FaceKit](https://github.com/USC-ICT/ICT-FaceKit) (MIT), ajustada ao rosto da imagem
  de referência por `apps/web/scripts/build-assistant-model.py`, com morph targets ARKit. A pele usa a própria
  referência projetada de frente; olhos e aros são desenhados em tempo real; os ombros são a referência, sem rig.
- `lib/ai-assistant/behavior.ts`: estados idle, listening, thinking, speaking, alert (sem desenho, testável).
- `lib/ai-assistant/engine.ts`: cena. `components/ai-assistant/AxionAssistant.tsx`: recebe só estado, volume e formato da boca.

## Cenário do AI CALL
Halo, luz azul, ombros e reflexo laranja são desenhados atrás da personagem, na mesma cena (`engine.ts`, `SKY_FRAG`),
por isso acompanham o enquadramento. A tela de chamada usa a classe `ax-call` (sempre escura).

## Animação
- Olhar: foco sorteado por estado, microssacadas e um tremor próprio de cada olho; piscadas irregulares, com atraso
  entre os olhos, pausas e piscadas lentas.
- Cabeça e ombros: postura que fica parada, muda devagar e volta ao centro; tudo por mola amortecida.
- Boca: `lib/ai-assistant/visemes.ts` estima 12 formatos a partir do texto falado, distribuídos pela duração do áudio;
  a força vem do volume e sem volume a boca fecha.

## Limites honestos
- A boca **não é sincronia fonética**: os serviços de voz usados (Gemini, Kokoro) não informam o instante de cada
  fonema. É uma aproximação por texto e volume, e pode adiantar ou atrasar dentro da frase.
- Ombros são a imagem de referência deformada, sem ossos. O pescoço gira junto com a cabeça, sem torção própria.
- Sem língua animada; os dentes são quase apagados.
- A identidade é muito próxima de frente; giros grandes de cabeça revelariam a projeção, por isso são pequenos.
- Desempenho medido só sem placa de vídeo; falta conferir nos equipamentos de atendimento.
- **Licença da imagem de referência não confirmada.** Confirmar antes de uso comercial.

## Para trocar por um modelo de artista (GLB)
- Cabeça, pescoço e ombros num GLB, de frente para +Z, menos de 60 mil triângulos, até 8 MB.
- Morph targets com nomes ARKit: eyeBlink, eyeLookUp/Down/In/Out, eyeWide, eyeSquint (L/R), jawOpen, mouthFunnel,
  mouthPucker, mouthSmile, mouthStretch, mouthPress, mouthRoll, mouthShrugUpper, cheekRaiser, mouthLowerDown, mouthUpperUp, browInnerUp, browDown, browOuterUp. Para sincronia fonética, também os
  15 visemas Oculus (viseme_aa, viseme_PP...) e um serviço de voz que os informe.
- Olhos em malhas separadas, boca com interior, textura 2K (cor e emissivo).
