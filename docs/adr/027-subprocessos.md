# ADR-027: Processo que inicia outro processo, e o caminho do caso no desenho

Status: aceito (2026-12-24). Completa os ADRs [022](022-processos-e-formularios.md) e [024](024-acompanhamento-e-gargalos.md).

## Contexto
Compra, cadastro e aprovação se repetem dentro de processos maiores. Copiar o desenho em cada um faz as cópias divergirem.

## Decisão
1. **Etapa `callActivity` do BPMN:** abre um caso do outro processo, espera ele terminar e segue. O caso aberto é um caso comum,
   com número, tarefas e acompanhamento próprios, ligado à etapa por `flow_instances.parent_job_id`.
2. **Vale a versão publicada quando a etapa começa.** Quem chama não congela a versão do outro: melhorar a compra melhora todos
   os processos que compram.
3. **O que vai e o que volta é declarado.** Cada campo do início do outro recebe um campo daqui; só voltam os campos marcados.
   O tipo é conferido ao publicar e o valor, ao iniciar. Arquivo é copiado: ver um caso não dá acesso ao outro.
4. **O fim alcançado é o resultado** (`steps.<etapa>.outcome` é o id do fim). Uma decisão depois da etapa separa, por exemplo,
   "Comprado" de "Negado".
5. **Falha não se espalha sozinha.** Subprocesso com erro fica parado para ser retomado, e o caso de cima espera. Subprocesso
   cancelado para o caso de cima com `subprocess_cancelled`; tentar de novo abre outro. Cancelar o caso de cima cancela os abertos.
6. **Pedido de cliente não atravessa.** O subprocesso é interno: quem pediu acompanha só o caso principal, e a etapa "de quem
   iniciou" vai para a coordenação.
7. **Limites:** cinco níveis (`chain_limit`), um processo não chama a si mesmo, e não se arquiva um processo que outro publicado
   chama (`flow_in_use`). Processo mantido por formulário começa pelo formulário, não por aqui.
8. **O desenho mostra o caminho.** O motor registra a seta de cada entrada (`detail.via`), e a API devolve `trail`: setas
   percorridas e setas que levam aonde o caso espera. Sem isso, duas etapas visitadas pareceriam ligadas por um ramo que o caso
   não tomou. Casos anteriores usam a seta que sai da etapa visitada por último.

## Consequências
- Mudar o início do outro processo pode quebrar quem o chama. O caso para com `subprocess_data` e o nome do campo, e o desenho de
  quem chama mostra o problema.
- Uma etapa abre um caso. Abrir um por linha de tabela fica para quando houver necessidade.
