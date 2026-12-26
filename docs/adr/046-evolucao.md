# ADR-046 — Evolução da IA (fase 6)

## Decisões
- **Lacuna de conhecimento é calculada, não opinada:** chamado dos últimos 90 dias (até 200) sem artigo publicado e válido com pelo menos metade das palavras do assunto. O método aparece na tela. É busca por palavras: não entende sinônimo.
- **Evolução assistida:** da lacuna, a IA rascunha o artigo a partir do chamado; uma pessoa revisa e publica. A lacuna também vira recomendação em Orientações.
- **Especialistas** (`ai_agents`, 0055): até 10 por organização. Instruções que entram quando a pergunta contém as palavras do assunto; vence o de mais palavras, empate o mais antigo. Valem em equipe, portal e triagem, e no Laboratório. Não dão ferramenta nem permissão nova.
- A IA nunca cria artigo, especialista ou regra sozinha em produção.

## Depende de mais infraestrutura
- Lacunas por significado: comparar os assuntos com a base usando o serviço de embeddings, em lote.
- Agentes autônomos (que executam tarefas sozinhos) exigem fila própria, limites por ação e um modelo maior que o local de hoje.
