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
- `lib/ai-assistant/engine.ts`: cena. `components/ai-assistant/AxionAssistant.tsx`: recebe só estado e volume.

## Limites honestos
- A boca segue o **volume** da voz. Não é sincronia fonética: Gemini e Kokoro, como usados hoje, não entregam visemas.
- A identidade é muito próxima de frente; giros grandes de cabeça revelariam a projeção, por isso são pequenos.
- **Licença da imagem de referência não confirmada.** Confirmar antes de uso comercial.

## Para trocar por um modelo de artista (GLB)
- Cabeça, pescoço e ombros num GLB, de frente para +Z, menos de 60 mil triângulos, até 8 MB.
- Morph targets com nomes ARKit: eyeBlink, eyeLookUp/Down/In/Out, eyeWide, eyeSquint (L/R), jawOpen, mouthFunnel,
  mouthSmile, mouthLowerDown, mouthUpperUp, browInnerUp, browDown, browOuterUp. Para sincronia fonética, também os
  15 visemas Oculus (viseme_aa, viseme_PP...) e um serviço de voz que os informe.
- Olhos em malhas separadas, boca com interior, textura 2K (cor e emissivo).
