# ADR-041 — Central da IA em áreas (fase 1 da transformação)

Status: aceito (2026-12-26). Sem migração nova.

## Diagnóstico (o que já existe e é reaproveitado)
| Assunto | Hoje |
|---|---|
| Motor | Modelo próprio (`local`, S5-nano via llama.cpp, ADR-015); Anthropic só se `AI_PROVIDER=anthropic`; `mock` em testes |
| Saída para o modelo | Um só ponto: `ai/ai.gateway.ts` |
| Instruções | `ai/assistant/prompt.ts` (versionadas no código), orientações (`ai_guidance`) e Contexto (`ai_context`, ADR-040) |
| Conhecimento | `kb_articles` por seções, `kb_chunks` + BGE-M3 local (ADR-013), fila `kb_index` |
| Execuções e decisões | `ai_runs`, `ai_approvals`, `ai_jobs`, `ai_feedback` |
| Autorização e isolamento | `TenantGuard` por papel + RLS em toda tabela de organização |
| Auditoria | `audit_events` (só inserção) |
| Armazenamento de arquivos | Anexos de chamado em disco (`ATTACHMENTS_DIR`); não há armazenamento de documentos de conhecimento |
| Extração de PDF/DOCX/XLSX | Não existe |

## Decisão
- Onze áreas em `/ai/*`, só para admin e gestor. O que ainda não existe aparece como texto "Em breve", nunca como botão.
- A visão geral usa só dado gravado. Treino e Laboratório (`training_chat`, `teach_chat`) ficam fora dos indicadores.
- Não há "precisão" nem "resolução": sem método de medir, mostramos taxa de sucesso técnico, conversas que viraram
  chamado e avaliações feitas por pessoas.
- Governança inicial sem tabela nova: o histórico sai da auditoria, que passa a guardar o antes e o depois das regras
  e das configurações da IA. Regra alterada ou excluída pode ser restaurada.
- `GET /v1/ai/center/{knowledge,integrations,insights,governance}` e `POST .../governance/restore/:evento`.
  Integrações conferem `/health` dos serviços do próprio servidor; a voz externa (Gemini) só é marcada como
  configurada, para não gastar cota.

## O que depende de infraestrutura ou das próximas fases
- Documentos (PDF, DOCX, XLSX): extração e fila própria em segundo plano, leve (o servidor tem cerca de 1 GB livre).
- Custo estimado de provedor externo: precisa de tabela de preços. Modelo próprio não tem custo por uso.
- Disponibilidade histórica do motor: precisa gravar as conferências periódicas.
- Ciclo rascunho → teste → aprovação → publicação: depende da comparação de versões no Laboratório (fase 4).
