# ADR-036: A IA classifica na árvore ou pede ao N1 para conferir

Status: aceito (2026-12-25, pedido do Vagner). Complementa o [ADR-012](012-triagem-automatica.md) e o [ADR-033](033-classificacao-do-chamado.md).

## Contexto
A triagem gravava a categoria com 85% ou mais de confiança. Abaixo disso o chamado ficava sem categoria e ninguém era avisado.

## Decisão
1. **Um lugar só classifica:** a triagem automática, inclusive dos chamados abertos pelo assistente do portal. Ela passa a ler também
   a conversa com o assistente, que já fica no chamado como nota interna.
2. **Só o que está cadastrado:** a IA recebe cada categoria ativa pelo caminho inteiro e a resposta só vale se for igual a uma delas.
3. **Nota interna para o N1** (autor `agent`, auditada com `via: ai_classification`) quando, na abertura:
   - nada serve, ou a confiança fica abaixo de 85% (a sugestão vai na nota e no painel de IA);
   - a IA grava um nível que ainda tem níveis abaixo;
   - a análise não acontece: limite diário, recusa do modelo ou três falhas seguidas.
4. **Sem nota** quando não há categorias, quando uma pessoa já classificou, com a IA desligada, ou no modo `suggest` com confiança alta.
5. A escolha de uma pessoa (formulário do portal ou da equipe) não é revista pela IA.

## Consequências
- Chamado vago passa a ter uma nota a mais na conversa da equipe. O cliente não a vê.
- A confiança é declarada pelo modelo; vale medir quantas notas e categorias automáticas a equipe corrige.
