-- Vencedores sempre com nome e prêmio, e só quando houve vitória (pedido do usuário em 08/12/2026, depois de ver
-- na aba registros sem nome e falsos: "prenderam o Baker", "o meu pneu fura", depoimento de comercial).
-- A regra nova está em supabase/functions/_shared/winners.js (planWinners): nome + prêmio + (resultado que encerrou
-- um sorteio anunciado antes OU frase do locutor dizendo que a pessoa ganhou). Aqui saem os registros antigos que
-- não passam nela, e o banco passa a exigir nome e prêmio.

delete from public.winners w
where w.nome is null or w.premio is null
   or (w.giveaway_id is null
       and translate(lower(coalesce(w.evidence, '')), 'áàâãéêíóôõúüç', 'aaaaeeiooouuc')
           !~ '\m(ganh\w*|vencedor\w*|venceu|levou|premiad\w*|contemplad\w*|sortead\w*|faturou|parabens)\M');

alter table public.winners drop constraint if exists winners_check;
alter table public.winners add constraint winners_nome_premio check (nome is not null and premio is not null);
