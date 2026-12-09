-- Top FM São Paulo (104.1), pedida pelo usuário em 09/12/2026.
-- Stream: o player oficial (botão "ao vivo" de https://topfmsp.com.br/ -> socialradio.com.br/radio/topfmsp)
-- toca https://ice.fabricahost.com.br/topfm1041sp: AAC (HE-AAC), 48 kbps, 44,1 kHz, icy-name "Top FM 104.1 SP".
-- Mesmo servidor da Alpha FM; aceita o Radar identificado pelo próprio nome (testado em 09/12/2026).
-- Termos: o site da rádio não publica termos de uso; os do player (Social Rádio, versão 2026-10-16) não falam de
-- acesso automatizado, mas dizem que o player não dá licença para retransmitir, gravar, distribuir ou explorar
-- comercialmente sem autorização, ressalvados os usos permitidos por lei.
insert into public.stations (id, name, city, frequency, active, inactive_reason, capture_enabled, terms) values
  ('topfm', 'Top FM', 'São Paulo', '104.1', true, null, true,
   '{"url":"https://www.socialradio.com.br/termos-de-uso","status":"nao_confirmado","notes":"O site da rádio (topfmsp.com.br) não publica termos de uso. Os termos do player oficial (Social Rádio, versão 2026-10-16) não falam de acesso automatizado; dizem que o acesso ao player não concede licença para retransmitir, gravar, distribuir ou explorar comercialmente sem autorização, ressalvados os usos permitidos por lei. Lido em 09/12/2026."}'::jsonb)
on conflict (id) do nothing;

insert into public.station_streams (station_id, url, format, priority, source_page) values
  ('topfm', 'https://ice.fabricahost.com.br/topfm1041sp', 'aac', 0,
   'https://topfmsp.com.br/player-topfmsp/ (player socialradio.com.br/radio/topfmsp, <audio> toca este endereço; verificado em 09/12/2026)')
on conflict (station_id, url) do nothing;

-- Com 9 rádios ativas, o lote passa de 8 para 9 para a rodada continuar num worker só
-- (com 8, a Top FM ficaria sozinha num segundo worker). Só mexe se o lote atual for menor que 9.
update public.settings
set value = jsonb_set(value, '{batch}', '9'::jsonb), updated_at = now()
where key = 'capture' and coalesce((value->>'batch')::integer, 8) < 9;
