# ADR-028: O que quem pediu acompanha

Status: aceito (2026-12-24). Amplia o item 5 do ADR [026](026-inicio-por-portal-e-link.md).

## Contexto
Quem pedia pelo portal ou pelo link via só a situação e o nome das etapas. Para acompanhar de verdade, precisa ver o mapa, onde o
pedido está, quem respondeu e o quê. O link não tem login: quem recebe o endereço lê tudo o que estiver nele.

## Decisão
1. **Quatro opções por processo, todas desligadas ao nascer:** etapas, mapa, quem cuida e respostas. Valem para o portal e para o
   link, e na hora: desligar esconde também nos pedidos em andamento.
2. **Mapa:** o desenho com o caminho feito e onde o pedido está. O XML é refeito por uma lista do que pode sair (formas, nomes de
   etapas, raias e setas). Configuração, condições, documentação e anotações ficam. O que for novo no editor nasce escondido.
3. **Quem cuida:** o nome. Sem pessoa definida, a equipe ou a função. Nunca o e-mail.
4. **Respostas:** a opção escolhida em cada etapa. **Campos e comentário, só das etapas marcadas no desenho** ("O cliente pode ler o que
   for respondido"). A marca fica na versão publicada, e quem responde vê o aviso: comentário escrito como interno não vira público
   porque alguém ligou uma opção depois.
5. **O valor mostrado é o daquela resposta.** Se outra etapa, não marcada, mudar o mesmo campo, a mudança não aparece.
6. **Nunca saem:** e-mail da equipe, instruções, regras das decisões, anotações, repasses, falhas, dados e comentário de etapa não
   marcada, e campos de pessoa, empresa e cadastro mesmo em etapa marcada.

## Consequências
- O mapa mostra o processo inteiro, inclusive o nome das etapas que o pedido não vai percorrer. Etapa com nome interno pede outro nome
  ou o mapa desligado.
- Etapa que falhou aparece no mapa como a etapa atual, sem dizer que falhou.
- Marcar uma etapa vale para os pedidos feitos depois de publicar. Os anteriores seguem na versão deles.
- Arquivo de etapa marcada pode ser baixado por quem tem o endereço.
