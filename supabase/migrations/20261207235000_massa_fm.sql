-- Massa FM São Paulo (92.9), pedida pelo usuário em 07/12/2026.
-- Stream: player oficial de https://massa.com.br/massa-fm-sao-paulo/ (MP3 128 kbps, 48 kHz).
-- Termos (https://massa.com.br/termos-de-uso/): uso pessoal e não comercial; nada sobre acesso automatizado.
-- Entra na mesma rodada das outras: com 8 rádios ativas, settings.capture.batch = 8 mantém um worker só.
insert into public.stations (id, name, city, frequency, active, inactive_reason, capture_enabled, terms) values
  ('massa', 'Massa FM', 'São Paulo', '92.9', true, null, true,
   '{"url":"https://massa.com.br/termos-de-uso/","status":"uso_pessoal","notes":"Licença só para visualização transitória pessoal e não comercial; veda copiar, uso comercial, exibição pública e espelhar os materiais. Sem cláusula sobre acesso automatizado. Lido em 07/12/2026."}'::jsonb)
on conflict (id) do nothing;

insert into public.station_streams (station_id, url, format, priority, source_page) values
  ('massa', 'https://live.virtualcast.com.br/massasaopaulo', 'mp3', 0,
   'https://massa.com.br/massa-fm-sao-paulo/ (player <audio id=radioPlayer>; verificado em 07/12/2026)')
on conflict (station_id, url) do nothing;
