-- Kiss FM São Paulo (92.5), pedida pelo usuário em 09/12/2026.
-- Stream: o player oficial de https://kissfm.com.br/aovivo/ ("KissFM São Paulo") é o widget da Triton com
-- station="RADIO_KISSFM". A API da Triton (playerservices.streamtheworld.com/api/livestream?station=RADIO_KISSFM,
-- chamada pelo próprio player) lista três mounts: RADIO_KISSFM (MP3 96 kbps), RADIO_KISSFMAAC (HE-AAC 64 kbps)
-- e RADIO_KISSFM_ADP (adaptativo, até 128 kbps; é o que o site toca via HLS).
-- Usamos o RADIO_KISSFMAAC contínuo (64 kbps, metade dos dados do ADP; voz igual para o Gemini), com o ADP
-- como alternativa. Os dois aceitam o Radar identificado pelo próprio nome (testado em 09/12/2026: HTTP 200,
-- audio/aacp, quadros ADTS). dist=triton-widget é o mesmo do player do site.
-- Termos: o site não publica termos de uso; a página de privacidade (kissfm.com.br/privacy-policy/) é um
-- modelo não preenchido; o robots.txt não bloqueia nada.
insert into public.stations (id, name, city, frequency, active, inactive_reason, capture_enabled, terms) values
  ('kiss', 'Kiss FM', 'São Paulo', '92.5', true, null, true,
   '{"url":"https://kissfm.com.br/privacy-policy/","status":"nao_confirmado","notes":"O site (kissfm.com.br) não publica termos de uso. A página de política de privacidade é um modelo não preenchido (texto de exemplo). O robots.txt não bloqueia nada. Sem regra conhecida sobre acesso automatizado ou gravação. Verificado em 09/12/2026."}'::jsonb)
on conflict (id) do nothing;

insert into public.station_streams (station_id, url, format, priority, source_page) values
  ('kiss', 'https://playerservices.streamtheworld.com/api/livestream-redirect/RADIO_KISSFMAAC.aac?dist=triton-widget', 'aac', 0,
   'https://kissfm.com.br/aovivo/ (player Triton station=RADIO_KISSFM; mount listado pela API livestream da Triton; verificado em 09/12/2026)'),
  ('kiss', 'https://playerservices.streamtheworld.com/api/livestream-redirect/RADIO_KISSFM_ADP.aac?dist=triton-widget', 'aac', 2,
   'https://kissfm.com.br/aovivo/ (mount que o player do site toca, via HLS; verificado em 09/12/2026)')
on conflict (station_id, url) do nothing;

-- Com 10 rádios ativas, o lote passa de 9 para 10 para a rodada continuar num worker só
-- (com 9, a Kiss ficaria sozinha num segundo worker). Só mexe se o lote atual for menor que 10.
update public.settings
set value = jsonb_set(value, '{batch}', '10'::jsonb), updated_at = now()
where key = 'capture' and coalesce((value->>'batch')::integer, 8) < 10;
