# ADR-010 — AI Core: gateway único, registro de execução e aprovação humana

Status: aceito (2026-12-19). O [ADR-012](012-triagem-automatica.md) abre uma exceção ao item 3: categoria com confiança alta.
O [ADR-015](015-modelo-proprio.md) troca o provedor do item 1: modelo da própria plataforma por padrão, Anthropic só quando pedida por escrito.

## Contexto
A IA entra no MVP (decisão de 2026-12-17) como diferencial "IA governada". Prestador de TI só confia
se souber o que a IA fez, com que modelo, quanto custou e quem aprovou.

## Decisão
1. **Gateway único** (`apps/api/src/ai/ai.gateway.ts`). Só ele fala com o provedor (Anthropic SDK,
   modelo `claude-opus-5-5` por padrão, `AI_MODEL` troca). Chave só por `ANTHROPIC_API_KEY`.
   Saída estruturada validada por Zod. Fallback do servidor em recusas (`fallbacks: "default"`).
   `AI_PROVIDER=mock` roda sem rede (testes e demonstração); sem chave, a IA fica desligada.
2. **Toda execução vira linha em `ai_runs`** (modelo, versão do prompt, tokens, latência, status,
   saída). A aplicação só insere e lê: não há UPDATE/DELETE para `axion_app`.
3. **IA propõe, pessoa decide.** Mudança sugerida vai para `ai_approvals` (pending). Aprovar aplica a
   mudança no chamado na mesma transação, pela mesma regra de update (SLA recalculado, versão,
   auditoria). Nova análise expira a sugestão pendente anterior.
4. **Auditoria**: execução registrada como `actor_type = agent`; decisão como `user`.
5. **Conteúdo do cliente é dado, não instrução** (prompt declara isso); a IA não tem ferramentas que
   alterem dados, então injeção de prompt não muda nada sozinha.
6. Chamada ao modelo fica **fora** da transação do banco. Limite diário por tenant
   (Console da plataforma; `AI_DAILY_RUNS_PER_TENANT` é o padrão do servidor; sem nenhum dos dois, não há limite).

## Consequências
- Primeiro caso: triagem do chamado (prioridade, tipo, categoria, resumo, rascunho de resposta).
  O rascunho nunca é enviado sozinho: vai para a caixa de resposta da pessoa.
- Próximos casos (resposta com base de conhecimento, resumo para o cliente, ações em lote) reusam
  `ai_runs` + `ai_approvals` com outro `kind`/`action`.
- Custo por tenant sai de `ai_runs` (tokens) para o Insights.
