# ADR-023: Raias, aprovações e caixa de tarefas

Status: aceito (2026-12-24). Completa o ADR [022](022-processos-e-formularios.md).

## Contexto
Um processo de verdade passa de mão em mão. Até aqui cada etapa tinha o seu responsável escondido na configuração, a aprovação
era só um botão a mais e ninguém conseguia passar uma tarefa adiante.

## Decisão
1. **A raia é o responsável.** O dono fica em `axion:config.assignee` da raia (`bpmn:Lane`): papel, equipe (`team:<id>`), pessoa ou
   quem pediu (`starter`). A etapa com `assignee: "lane"` herda; uma etapa ainda pode ter dono próprio. Raia dentro de raia: vale a
   de dentro. Etapa que herda de raia sem dono impede a publicação (`lane_owner_required`). Um desenho tem um processo só (`one_pool`).
2. **Equipe responde por tarefa.** `flow_jobs.assignee_team_id`: todos da equipe veem e são avisados, o primeiro que responde
   conclui. Equipe vazia ou pessoa inativa cai para o coordenador, para nenhum caso parar em silêncio.
3. **Aprovação é uma tarefa com opções**, não um elemento novo. No editor ela nasce com aprovar, devolver e reprovar, e "Criar os
   caminhos" desenha a decisão, a volta para correção com o formulário do início e o encerramento. Um desfazer volta tudo.
   Cada opção pode exigir comentário (`commentRequired`), e a etapa pode recusar a resposta de quem pediu (`notStarter`).
4. **Repassar** é de quem tem a tarefa e da gestão: para si, pessoa, equipe ou papel, com recado. Fica na linha do tempo
   (`reassigned`) e na auditoria. Quem repassou continua acompanhando o caso.
5. **Arquivo é tipo de campo** (`file`). Sobe antes de enviar o formulário, em `flow_files`, e só entra no caso quando o formulário é
   aceito. Baixa quem vê o caso. Arquivo que não virou caso em um dia é apagado.

## Consequências
- Desenhos sem raias seguem funcionando como antes.
- Trocar o dono da raia vale para casos novos: o caso em andamento segue a versão em que começou.
- Mover a etapa para outra raia muda quem faz, sem abrir a configuração.
- Não há votação (dois de três aprovam) nem substituto automático por férias; repassar cobre o caso manual.
