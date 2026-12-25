# ADR-039 — Modo treinamento, Contexto da IA e encerramento pelo portal

## Problema
No portal a IA não tinha ferramenta para encerrar chamado nem para consultar a SEFAZ; respondia que faria (ou que não podia)
sem chamar nada. Não havia onde contar à IA como é o ambiente, nem como testar no lugar de um cliente.

## Decisões
- Portal ganha `propose_resolve` (marca **resolvido**, não fechado; o cliente confirma; uma mensagem reabre) e `sefaz_status`.
  A equipe ganha `propose_note` (nota interna, exige responsável). Testado com o modelo próprio (S5-nano).
- **Três lugares, sem um quarto:** Contexto da IA (fatos do ambiente, sempre no prompt, teto de 4000 caracteres),
  Orientações (como agir, já existiam) e Avaliações (correções, servem de exemplo para testar de novo).
  O campo `internal` do contexto não vai para o portal.
- **Chat de ensino** (um por organização, admin/gestor): a IA devolve JSON restrito por esquema; a proposta de guardar espera
  aprovação. Regras no servidor corrigem o modelo pequeno (pergunta não é guardada; destino pelas palavras).
- **Testar como cliente:** mesmas instruções e ferramentas do portal, lendo como a pessoa escolhida. As propostas ficam só no
  registro da resposta; não existe aprovação, então nada muda.

## O que existe (para quem for evoluir a Central da IA)
- Migração `0050_ai_training_chat.sql`: `ai_conversations.training_contact_id`, `ai_context`, `ai_context_versions`,
  `ai_teach_messages` (todas com RLS).
- Telas: `/ai/context` (`components/ai-center/Context.tsx`), `/ai/training` (`Training.tsx` = testar como cliente; `Teach.tsx` = ensinar).
- Rotas `/v1/ai/center/`: `context` (GET, PUT), `context/versions`, `teach/:id/accept`, `teach/:id/discard`,
  `training/requesters`, `training/teach` (GET, POST), `training/messages` (SSE).
- Código: `ai/center/training-chat.ts`, `ai/center/training.service.ts`, `ai/teach.prompt.ts`, `ai/assistant/sefaz.ts`.

## Fora deste passo
Rascunho e publicação (o que se aprova vale na hora), upload de documentos, comparação de versões e conjunto de avaliação
automatizado.
