# ADR-013 — Busca semântica (RAG) na base de conhecimento com modelo local

Status: aceito (2026-12-21)

## Contexto
A IA só achava artigo quando a pergunta repetia as palavras dele. A Anthropic não oferece embeddings, então
era preciso escolher quem transforma texto em vetor. Opções levadas ao Vagner: modelo local, Voyage AI
(US$ 0,06 por 1M de tokens) e OpenAI (US$ 0,02 a 0,13). **Ele escolheu o modelo local.**

## Decisão
1. **BGE-M3 (licença MIT, 1024 dimensões, multilíngue) servido pelo llama.cpp**, no serviço `embeddings` do compose.
   Artigos e perguntas não saem do servidor para indexar ou buscar. Com o modelo próprio (ADR-015), a resposta também
   é gerada sem sair para terceiros. O Ollama foi descartado pelo tamanho da imagem (8,6 GB).
2. **Fila por gatilho.** `kb_index` tem um registro por artigo publicado, criado por gatilho em `kb_articles`: tela,
   rascunho da IA e seed entram igual. Editar ou arquivar apaga os trechos antigos na mesma transação.
3. **Busca híbrida.** Sentido e palavras rodam juntos e são unidos pela posição (RRF). Código de erro e nome de
   programa dependem das palavras; paráfrase depende do sentido.
4. **Quem pode ler é conferido no artigo, na hora da busca**, nas duas metades. Mudar a visibilidade vale na hora,
   sem reindexar. No portal: publicado, público e da empresa da pessoa.
5. **Comparação exata dentro da organização**, sem o índice HNSW: ele é global e o filtro de organização viria
   depois da escolha dos vizinhos, perdendo respostas. Rever quando uma organização passar de ~50 mil trechos.
6. **Corte de semelhança baixo (0,40), de propósito.** Medido com o modelo real, 8 artigos e 20 perguntas: em 9 das 11
   que tinham resposta o artigo certo veio em primeiro, com nota de 0,37 a 0,64; as 9 fora do assunto chegaram a
   0,49. As faixas se cruzam, então nenhum corte separa as duas. Preferimos trazer artigo a mais: a IA é
   instruída a conferir se trata do mesmo problema antes de usar.
7. **Falha não derruba nada.** Modelo fora do ar: a busca segue por palavras e a indexação tenta de novo sozinha.

8. **Artigo em campos** (pedido do Vagner, 2026-12-22): sintoma, causa, solução, passo a passo e informações
   adicionais. A API monta o texto (`body`) com o nome de cada campo, e é esse texto que a busca indexa e a IA lê.
   Artigo antigo, em texto corrido, ficou inteiro em informações adicionais.

## Consequências
- Trocar de modelo com 1024 dimensões = mudar `EMBEDDINGS_MODEL`; a API reindexa sozinha ao subir. Outra dimensão
  exige migração. `EMBEDDINGS_MIN_SCORE` depende do modelo e precisa ser recalibrado.
- A indexação não chama a IA paga, então não conta no limite diário nem entra em `ai_runs`.
- Medido em 4 núcleos: 30 a 90 ms por pergunta, cerca de 0,4 s por trecho de artigo, 0,8 GB de memória.
- Próximo ganho de precisão, se a base crescer: um modelo de reordenação (reranker) sobre os 10 primeiros.
- Fora daqui: chamados resolvidos como fonte. Hoje eles viram conhecimento quando uma pessoa publica o artigo
  (ADR-011, item 10).
