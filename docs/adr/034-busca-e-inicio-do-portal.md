# ADR-034: Busca de chamados e início do portal

**Contexto.** Quem pediu não tinha busca. A tela separava "Solicitações" de "Chamados", e um pedido já concluído
aparecia acima do que estava aberto. Na equipe, a busca global só existia no Dashboard, exigia a palavra inteira com
acento, e um número só achava o número do chamado (nunca "rejeição 539").

**Decisão: uma regra de busca só** (`apps/api/src/common/search.ts`), para portal, equipe e assistente do portal:
- sem acento, sem maiúscula, pedaço de palavra; todas as palavras precisam aparecer;
- `#3` é só o número; `3` é o número ou o texto; acima de 9 dígitos é sempre texto;
- portal: assunto, descrição e mensagens públicas dos chamados da própria pessoa. Nota interna nunca entra;
- equipe: assunto, descrição, empresa e pessoa.

O texto sem acento fica gravado em `tickets.search_text` (coluna gerada, migração 0042). Sem índice novo: com RLS, o
Postgres só usa índice em operador `leakproof`, e `LIKE` e `@@` não são. A busca lê os chamados da organização:
com 50 mil, a resposta sai em cerca de 0,1 s (dobrando na hora levava de 2 a 5 s).

**Decisão: o início do portal responde "é a minha vez?"**
- busca no alto (`Ctrl K` ou `/`), com o termo no endereço; sem resultado, oferece abrir o chamado com aquele assunto;
- três situações: Esperando você, Em andamento, Encerrados, numa lista só e nessa ordem. Os contadores são filtros
  pequenos na linha da busca: a primeira versão, com cartões e títulos por grupo, empurrava os chamados para baixo;
- chamados e solicitações na mesma lista, cada um com o próprio rótulo, porque a numeração é separada;
- a linha mostra a última mensagem e "Nova resposta" quando ainda não foi lida (`ticket_reads`);
- situação com as palavras de quem pediu ("Esperando você" no lugar de "Aguardando cliente").
