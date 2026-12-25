-- O que quem pediu de fora acompanha além da situação: mapa, quem cuida e o que foi respondido. Ver docs/adr/028-acompanhamento-de-quem-pediu.md.
ALTER TABLE flow_access
  ADD COLUMN show_map     boolean NOT NULL DEFAULT false, -- desenho do processo com o caminho do caso
  ADD COLUMN show_people  boolean NOT NULL DEFAULT false, -- nome de quem respondeu e com quem está
  ADD COLUMN show_answers boolean NOT NULL DEFAULT false, -- opção escolhida; campos e comentário só das etapas marcadas no desenho
  -- Mapa, pessoa ou resposta sem o nome da etapa não existe: ligar um deles mostra as etapas.
  ADD CONSTRAINT flow_access_show CHECK (show_steps OR NOT (show_map OR show_people OR show_answers));
