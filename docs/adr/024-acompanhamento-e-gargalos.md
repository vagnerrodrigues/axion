# ADR-024: Acompanhamento dos casos e gargalos

Status: aceito (2026-12-24). Completa os ADRs [022](022-processos-e-formularios.md) e [023](023-raias-aprovacoes-e-tarefas.md).

## Contexto
Com processos rodando, a pergunta muda de "funciona?" para "onde está parado, com quem e por quê?".

## Decisão
1. **Os números saem do que o motor já grava.** Cada espera é uma linha em `flow_jobs`, com começo, prazo e fim. O painel lê isso
   na hora, sem tabela de resumo para manter em dia.
2. **Gargalo é a etapa que consome a maior parte do tempo do processo**, somando o que já foi respondido no período e o que ainda
   espera agora. Assim uma etapa travada aparece antes de a primeira resposta sair. Só é destacada a partir de 30% do tempo.
   Espera programada (temporizador) entra na conta, mas nunca é o gargalo: ela dura o que o desenho manda.
3. **Tempo corrido**, sem descontar noite e fim de semana. É o tempo que quem pediu sentiu. O prazo da etapa segue a mesma regra.
4. **Média e p90 juntos.** A média esconde o caso que demorou demais; "9 em cada 10 até" mostra.
5. **Atraso é da tarefa**: o caso está atrasado quando alguma tarefa aberta passou do prazo.
6. **Quem vê**: gestão e coordenação, porque o painel mostra com quem está o trabalho. Técnico segue vendo os casos de que participa.

## Consequências
- Mudar o nome de uma etapa mantém o histórico; o id do elemento no desenho é a chave. Etapa apagada segue na tabela, fora do desenho.
- Tarefa repassada conta o tempo desde que a etapa começou, não desde o repasse.
- Com muitos milhares de casos abertos por processo, vale criar um resumo diário. Hoje o recorte é por organização e por processo.
