# ADR-047 — Base e chamado consultados pelo servidor antes do modelo

## Problema
O modelo próprio (4B) decidia se chamava `search_knowledge`. No portal ele respondia "não sei" ou fazia perguntas sem
consultar, só buscava quando cobrado, e juntava artigo sem relação (filial numa pergunta sobre XML). Sobre o chamado da
própria pessoa dizia não ter acesso a responsável nem à resposta da equipe.

## Decisões
- **Conversa sem assunto não consulta nada** (saudação, agradecimento, despedida, confirmação): regra no servidor
  (`isSocial`), sem chamar o modelo; vale também para a busca pedida pelo modelo, e o selo "Consultou" não aparece.
  Só herda o assunto anterior quem pergunta, corrige ou fala pouco.
- **Toda pergunta passa pela busca antes do modelo** (`ai/assistant/grounding.ts`), no portal, no chat da equipe, no
  treinamento e no laboratório. A voz usa o mesmo caminho do chat. O artigo vai junto da mensagem, não nas instruções,
  para o servidor do modelo continuar reaproveitando a leitura do começo.
- **Relevância = sentido + palavras** (`kb/relevance.ts`). Só o BGE-M3 não separa (ADR-013); somando as palavras da
  pergunta no título e no texto, nos 39 artigos reais as perguntas certas ficam acima de 1,0 e as sem artigo abaixo de
  0,8. Corte em 0,9; um segundo artigo só quando empata (96% do primeiro). A ferramenta usa o mesmo filtro.
- Sem artigo, o modelo é avisado para dizer isso e oferecer chamado. Resposta com passos numerados sem o título do
  artigo ganha a linha "Fonte".
- **Chamado do próprio solicitante** também é anexado: status, prioridade, responsável (só o nome), atualização e última
  resposta pública. Nota interna nunca. Muda a decisão anterior de não mostrar quem atende.
- **Pedido de prioridade** vira proposta de mensagem pública criada pelo servidor; a pessoa confirma no cartão.

## Limites
- Continuação sem assunto ("você olhou na base?") repete a busca da pergunta anterior; reconhecer isso é por regras.
- Trocou o modelo de vetores: medir de novo (`apps/api/test/kb-grounding.test.ts`, artigos reais em `test/fixtures/kb-sap`).
