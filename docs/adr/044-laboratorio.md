# ADR-044 — Laboratório de testes e ciclo rascunho → teste → publicação (Central da IA, fase 4)

Status: aceito (2026-12-26). Migração 0053.

## Decisão
- Um teste (`ai_test_runs`) guarda pergunta, onde (equipe, portal, triagem), rascunhos e versões escolhidas, documentos
  ainda não publicados, resposta, ferramentas consultadas, modelo, tempo e a avaliação de uma pessoa.
- **Isolado:** as propostas da IA não são aplicadas; a execução conta na cota e no consumo, mas fica fora dos
  indicadores de atendimento.
- **Publicar** só com o teste marcado como correto, uma vez, e só o que foi testado (rascunhos e documentos).
- Comparação é o mesmo pedido rodado duas vezes: publicado e com as mudanças.
- O portal é simulado como um solicitante real com acesso: a IA lê só o que ele leria.

## Limites
- O texto do documento em teste entra cortado em 4 mil caracteres (modelo em CPU). Publicado, a busca usa o texto todo.
- A execução é síncrona (até 280 s). Fila de testes em lote fica para quando houver conjunto de avaliação.
