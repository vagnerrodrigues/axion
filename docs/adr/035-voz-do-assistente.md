# ADR-035 — Voz do assistente no próprio servidor

**Estado:** proposto (2026-12-25).

## Contexto
O assistente ganhou rosto (`AxionAIAvatar`, depois trocado pelo globo holográfico: ver ADR-048) e precisa ouvir o pedido e responder com voz feminina e fluida.
A regra da casa continua: nada de IA externa. O reconhecimento de fala do navegador (Web Speech) envia o
áudio a terceiros e foi descartado.

## Decisão
- **Ouvir:** faster-whisper (imagem `speaches`), modelo `small`. **Falar:** Kokoro (`kokoro-fastapi`,
  Apache 2.0), voz `pf_dora` (pt-BR), `ef_dora` (es), `af_heart` (en). Os dois em CPU, API no formato OpenAI.
- A API (`/v1/ai/voice`, `/v1/portal/voice`) é o único caminho até eles; respeita o módulo de IA do tenant,
  limita 40 chamadas por minuto por pessoa e **não grava áudio**.
- A fala transcrita vira uma mensagem comum do assistente. **Voz nunca confirma ação:** o cartão de proposta
  continua exigindo clique.
- Sem voz no servidor, a resposta usa uma voz feminina **local** do aparelho, se houver; vozes remotas do
  navegador não são usadas.
- O navegador só libera o microfone em HTTPS. HTTPS na rede local é opção (`Caddyfile.https`, CA do Caddy).

## Consequências
Teste com as imagens reais (4 núcleos, sem GPU): escuta ~4–6 s e fala ~2 s para uma frase de 6 s; memória
~0,6 GB (escuta, int8) + ~1,2 GB (voz); imagens de ~3 GB e ~4,9 GB em disco, mais ~0,5 GB de modelo.
No hardware final não foi medido. Trocar de motor é trocar a URL, desde que
fale o formato OpenAI.

## Adendo (2026-12-25) — voz do Gemini como opção
A pedido do dono do produto (voz local soou robotizada), `AI_TTS_PROVIDER=gemini` troca só a **fala** para a
API do Gemini. É exceção à regra de não usar IA externa: desligado por padrão, escuta continua local, voz
local de reserva. Antes de vender para terceiros: plano pago, aviso ao cliente (LGPD) e opção por tenant.
