-- Massa FM (92.9) trocou o stream de MP3 para AAC (ADTS) por volta de 14/12/2026 12h52 (Brasília).
-- Desde então o Radar lia o áudio como MP3, não achava nenhum quadro e todo trecho falhava com
-- "stream travado (sem dados)". Conferido em 16/12 22h27: o servidor responde Content-Type audio/aac e os
-- quadros começam com 0xFFF1 (cabeçalho ADTS). Mesmo endereço; só o formato muda.
update public.station_streams
set format = 'aac'
where station_id = 'massa' and url = 'https://live.virtualcast.com.br/massasaopaulo' and format = 'mp3';
