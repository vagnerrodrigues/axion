# ADR-033: Classificação do chamado (tipo, categoria, serviço e item)

Status: aceito (2026-12-25)

## Contexto
O Vagner pediu Tipo, Categoria e Serviço na abertura manual do chamado, cadastráveis nas configurações da organização, com a estrutura
Categoria › Subcategoria › Item que ele já usa no SupportHub. O banco já tinha categorias com pai, mas sem tela que mostrasse a hierarquia,
e a abertura não perguntava nada disso. O tipo era uma lista fixa do sistema, e todo chamado do formulário do portal nascia como incidente.

## Decisão
1. **Tipo é cadastro** (`ticket_types`): nome livre e um `base_type`, que é como o sistema o trata. IA, fluxos e relatórios continuam lendo
   `tickets.type`; `tickets.type_id` guarda o nome da organização. A API mantém os dois coerentes. Toda organização nasce com
   Problema (tratado como incidente) e Requisição, e os chamados antigos ganham esses nomes na migração. Desde a 0043 nasce também com
   Dúvida, Mudança e Causa raiz, só da equipe, para que o que a IA ou o assistente classificam assim não fique sem tipo. Se a organização
   desativar um deles, o chamado novo fica sem `type_id` e as telas mostram o nome do sistema.
2. **Categoria, serviço e item são uma árvore só**, em `service_categories`, com no máximo cinco níveis (eram três até 2026-12-25). O chamado aponta para o nível mais
   específico; o caminho completo é montado na leitura. Assim triagem, base de conhecimento e fluxos seguem com um único campo.
3. **As listas são obrigatórias na tela, com a saída "Não sei informar"**, para forçar uma resposta sem forçar um chute. Sem categoria, a triagem
   automática classifica. A API não exige: canal externo, IA e fluxo podem abrir sem classificar.
4. **Time padrão passa a valer:** o chamado aberto com categoria e sem time entra na fila do time do nível mais específico que tiver um. O campo já existia
   no cadastro e não fazia nada. A prioridade padrão é só sugerida no formulário da equipe; no portal vale a urgência do cliente.
5. **Desativar em vez de excluir.** Desativar uma categoria tira de uso o que está abaixo; os chamados antigos não mudam.
6. No fluxo, filtrar o gatilho por uma categoria inclui os serviços dela. Em condições há a "categoria principal" além da categoria exata.

7. **Um campo só na tela** (2026-12-25, mockup aprovado pelo Vagner): categoria e níveis abaixo são escolhidos num menu em cascata com busca,
   na abertura (portal e equipe) e na edição do chamado. O Tipo continua separado. "Não sei informar" existe em todo nível e guarda o que já foi
   escolhido. No celular o menu vira uma folha na base da tela.

## Consequências
- Classificar não muda o SLA, que segue vindo de contrato e prioridade.
- Dois tipos com o mesmo comportamento são possíveis; o que a IA ou um fluxo abre fica com o primeiro da lista.
- Na abertura por conversa o assistente não pergunta a categoria: quem classifica é a triagem.
