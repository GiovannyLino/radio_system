-- Vencedores anunciados no ar que não chegaram à aba (o usuário notou na Kiss FM em 10/12/2026; conferido em todas as rádios).
-- Duas falhas, corrigidas no prompt audio-v5 e em winners.js/analysis.js:
--  1) o modelo pôs o anúncio do ganhador em "sorteio_radio" ou "publicidade_com_sorteio", e o código jogava fora os
--     ganhadores fora de "resultado_ou_passado" (ex.: "Kit da Kiss ficou para Helena Campos" virou mais uma chamada do kit);
--  2) a frase de vitória não batia com a lista ("saiu para", "tá levando", "vai levar", "ficou para").
-- Aqui entram os casos claros (nome + prêmio + frase que diz que a pessoa ganhou), das detecções desde a aba Vencedores
-- (audio-v3/v4). Nome, bairro e prêmio são os ditos no ar (copiados da evidência ou do que o modelo devolveu); hora, rádio,
-- programa, frase e confiança vêm da própria detecção. Ficaram de fora: Marcelo de Almeida (Band, prêmio não dito),
-- Maurício (Nativa, 08/12: pela regra da época já teria entrado, então pode ter sido apagado de propósito) e falas ambíguas.
-- Idempotente: não repete uma detecção que já tem vencedor.

insert into public.winners (station_id, detection_id, giveaway_id, nome, local, detalhe, premio, programa,
                            announced_at, last_seen_at, mentions, evidence, confidence)
select d.station_id, d.id, null, v.nome, v.local, null, coalesce(v.premio, d.premio), d.programa,
       d.spoken_at, d.spoken_at, 1, d.evidencia, d.confianca
from (values
  -- anúncio de ganhador classificado como chamada de sorteio ou comercial
  (3049, 'Helena Campos',                null,                null),                         -- Kiss
  (1016, 'Cláudia Stocker',              null,                null),                         -- 89 FM
  (1288, 'Ariane Zitra Souza',           null,                null),                         -- Band FM
  (2444, 'Ginalva Ferreira Alves',       'Butantã',           null),                         -- Band FM
  (2907, 'Fábio Oliveira de Queiroz',    'João Dias',         null),                         -- Massa FM
  (1118, 'Rodrigo Pereira',              null,                'cupom de R$ 400'),            -- Metropolitana
  (1861, 'Rafael Santos',                null,                null),                         -- Metropolitana
  (2241, 'Márcio Fernandes',             null,                null),                         -- Metropolitana
  (2438, 'Edivan dos Santos',            null,                'cupom de R$ 400,00'),         -- Metropolitana
  (2651, 'Fabiana dos Santos Alves',     null,                null),                         -- Metropolitana
  (2015, 'Otávio Martins Leal',          'Cumbica, Guarulhos', null),                        -- Top FM
  -- resultado com nome descartado porque a frase não estava na lista
  (928,  'Anderson Soares da Silva',     null,                null),                         -- 89 FM ("saiu para")
  (1251, 'Breno Miguel da Silva Painso', null,                null),                         -- 89 FM ("tá levando")
  (2225, 'Hélio de Souza Santana',       null,                null),                         -- 89 FM (lista de ganhadores)
  (2226, 'Kelly Renata Borsari Bim',     null,                null),                         -- 89 FM (lista de ganhadores)
  (1101, 'Patrícia dos Santos Leite',    null,                null),                         -- Metropolitana ("vou te dar")
  (2334, 'Ana Paula Almeida',            null,                null),                         -- Nativa ("está levando")
  (2335, 'Caíque José de Souza Alves',   null,                'ida ao Villa Country para curtir Matheus e Kauan') -- Top FM
) as v(det_id, nome, local, premio)
join public.detections d on d.id = v.det_id
where d.spoken_at is not null
  and not exists (select 1 from public.winners w where w.detection_id = d.id);
