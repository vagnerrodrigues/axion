# ADR-026: Início pelo portal ou por link público

Status: aceito (2026-12-24). O item 5 foi ampliado pelo ADR [028](028-acompanhamento-de-quem-pediu.md). Completa os ADRs [022](022-processos-e-formularios.md) e [023](023-raias-aprovacoes-e-tarefas.md).

## Contexto
Só a equipe iniciava processos. Compra, onboarding ou aprovação de proposta começam no cliente, que hoje manda e-mail e
fica sem saber em que pé está.

## Decisão
1. **Cada processo diz por onde abre** (`flow_access`): portal, link público, os dois ou nenhum. Nasce fechado.
2. **O link é uma chave aleatória que dá para trocar.** Quem abre se identifica com nome e e-mail, sem criar conta. O e-mail é
   declarado, não verificado.
3. **O acompanhamento é outro endereço, um por pedido.** O banco guarda só o hash; vale até 90 dias depois do fim. Quem perdeu
   pede outro à equipe, e o anterior deixa de valer.
4. **Quem pediu continua no processo.** Etapa "de quem iniciou" vira tarefa no portal ou no endereço de acompanhamento. A gestão
   pode responder no lugar da pessoa, e o histórico mostra quem fez.
5. **O que aparece fora é uma lista fechada:** situação, o que a pessoa preencheu, os avisos para quem iniciou, a tarefa que
   espera por ela e o comentário de quem devolveu. Nomes de etapa só com a opção ligada. Responsáveis, outros comentários, dados
   de outras etapas e falhas ficam internos.
6. **Campo de pessoa, empresa ou cadastro não entra em formulário aberto** (`external_field`): a lista exporia dados internos. Vale
   ao abrir o processo e ao publicar uma versão nova.
7. **Contra abuso:** limite por IP, teto diário de pedidos e de arquivos, campo isca e página fora dos buscadores.

## Consequências
- **A plataforma ainda não envia e-mail.** O endereço de acompanhamento aparece na tela depois do envio, e a pessoa precisa
  guardá-lo. Quando houver e-mail, ele passa a ir por lá.
- Não há CAPTCHA. Se um link sofrer abuso, a gestão troca o endereço ou desliga.
- Valor repetido em cadastro só é acusado na gravação, para o formulário aberto não servir de consulta.
- Só processos abrem para fora. Formulário com aprovação abre pelo processo que ele gera; sem aprovação, não abre.
