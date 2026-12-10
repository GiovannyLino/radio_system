# Radar de Sorteios — Plano de arquitetura v3 (100% na nuvem, custo zero)

Status: **aprovado em 07/12/2026**. Fase 0 concluída (`docs/fase-0-relatorio.md`). No ar desde 07/12: 7 rádios, site com convidados, chat e avisos por push. O que mudou em relação a este plano está na seção 11.

Histórico:
- **v3 (07/12/2026)**: nada roda no seu PC; tudo fica em serviços gratuitos na nuvem.
- **v2**: o processamento pesado rodava no PC. Foi descartada a seu pedido. O que a v2 mediu localmente e que não vale para a v3 foi apagado, incluindo o áudio capturado.

Convenções:
- **Verificado**: conferido em 07/12/2026 numa fonte oficial (links no fim).
- **Estimativa**: conta feita a partir de dados verificados.
- **Não confirmado**: nenhuma fonte responde.

---

## 1. Resumo

- **A captura tem que acontecer em algum lugar.**
  - O Gemini analisa áudio, mas não abre sozinho o stream de uma rádio ao vivo.
  - Algum serviço precisa baixar o stream o tempo todo e entregar pedaços de áudio ao Gemini.
- **A Vercel não serve para captar**: no plano grátis o cron roda só 1 vez por dia e as funções duram no máximo 300 s.
- **Proposta: Supabase Free como "motor".**
  - Agendador no banco (`pg_cron` + `pg_net`).
  - Edge Functions que, a cada 2 minutos, gravam um trecho de cada rádio e mandam ao Gemini.
  - Os limites do plano grátis comportam isso no papel (seção 5). A Fase 0 confirma na prática.
- **O Gemini passa a ouvir o áudio direto.**
  - Sai o Whisper e não é preciso GPU.
  - Uma chamada recebe os trechos das 7 rádios e devolve, em JSON, os sorteios ouvidos, com a hora dentro do trecho e a frase de evidência.
- **Vercel**: hospeda o site/PWA.
- **Gemini**: também responde no chat ("tem sorteio hoje?") usando só o que está no banco.
- **Seu PC**:
  - Eu escrevo o código e rodo testes e deploy a partir desta pasta.
  - **Nenhum serviço fica rodando no PC.** Se preferir, os testes podem rodar no GitHub Actions; esse uso (testar o próprio software) é permitido pelos termos do GitHub.
- **Maior risco: a cota grátis do Gemini.**
  - 7 rádios × 24 h dão ~168 h de áudio por dia, ~19,4 milhões de tokens/dia (estimativa).
  - O Google não publica as cotas grátis; elas aparecem só no AI Studio do seu projeto. **Preciso que você me diga quais são** (seção 10).

---

## 2. Arquitetura

```
                 NUVEM GRATUITA (nada no seu PC)
┌───────────────────────────────────────────────────────────────────────────────┐
│ Supabase Free                                                                 │
│                                                                               │
│  pg_cron (a cada 2 min) ──► Edge Function "capture" (1 por rádio, em paralelo)│
│                              baixa ~115 s do stream oficial (AAC/MP3/HLS)     │
│                              ├─► envia o trecho à Files API do Gemini (grátis,│
│                              │   apagado em 48 h; nós apagamos antes)         │
│                              └─► grava em "chunks": rádio, início e fim reais │
│                                                                               │
│  pg_cron ──► Edge Function "analyze" (1 chamada para os 7 trechos da rodada)  │
│               Gemini (áudio → JSON) → resolvedor de tempo → consolidador      │
│               → tabelas "giveaways" e "mentions" → apaga os arquivos          │
│                                                                               │
│  pg_cron (1/min) ──► Edge Function "notify" → Web Push (VAPID) + Telegram     │
│  Edge Functions "chat" e "telegram-webhook"                                   │
│  Postgres (dados) · Auth (login) · Realtime (feed ao vivo) · RLS              │
└──────────────────────────────────┬────────────────────────────────────────────┘
                                   │ REST + Realtime
                      ┌────────────▼───────────────┐      ┌──────────────────────┐
                      │ Vercel Hobby: PWA estático │      │ Gemini API (grátis)  │
                      │ React + Vite + Tailwind v4 │      │ áudio, chat          │
                      └────────────────────────────┘      └──────────────────────┘
```

### 2.1 Componentes

| Etapa | Onde | O que faz | Idempotência |
|---|---|---|---|
| Agendador | Supabase `pg_cron` + `pg_net` | Dispara as funções. O `pg_net` não espera a resposta nem repete o pedido (verificado), então cada execução registra início e fim numa tabela e um job de supervisão detecta rodadas que falharam. | `round_id` = início da rodada |
| `capture` | Edge Function | Responde na hora e continua em segundo plano (`EdgeRuntime.waitUntil`, verificado). Lê o stream por ~115 s **sem decodificar** (bytes AAC/MP3 como chegam; HLS: lê a playlist e baixa os segmentos). Conta os quadros AAC/MP3 para saber a duração exata. A hora real do fim é a chegada do último byte (borda ao vivo); a do início é fim − duração. Isso trata a "rajada" de ~30 s que o servidor manda ao conectar, que de quebra cobre o intervalo entre rodadas. Envia o trecho à Files API do Gemini. | `chunk_id` = rádio + `round_id` |
| `analyze` | Edge Function | Uma chamada ao Gemini com os trechos da rodada. Saída por **JSON Schema**; o modelo não tem ferramentas. Para cada rádio devolve eventos (sorteio da rádio, publicidade com sorteio, resultado/passado), campos extraídos, **expressão de tempo como foi dita**, hora `MM:SS` dentro do trecho (verificado: o Gemini usa `MM:SS` para áudio), evidência literal ≤ 300 caracteres e confiança. **Não pede transcrição completa**: economiza tokens de saída e não guarda a programação. Roteador de cota: modelo principal → outro modelo grátis → espera a cota voltar. | hash(chunk + versão do prompt + modelo) |
| Resolvedor de tempo | código JS puro (`packages/core`), importado pela Edge Function | Converte a expressão em início, fim, precisão e condição no fuso `America/Sao_Paulo`. Mesmas regras da seção 2.2. | função pura |
| Consolidador | `analyze` | Junta menções no mesmo `giveaway` (rádio + prêmio parecido + janela + canal). Os trechos se sobrepõem, então a mesma fala pode aparecer duas vezes; nesse caso deduplica. Avisa "horário mudou" e manda casos ambíguos para revisão. | `mentions (chunk_id, hash da evidência)` UNIQUE, upsert |
| `notify` | Edge Function, 1x/min | Envia avisos na detecção, 10 min antes e na abertura. Respeita horário de silêncio e preferências. | `notifications (usuário, sorteio, tipo, canal)` UNIQUE |
| `telegram-webhook` | Edge Function | Vincula a conta ao bot (`/start <código>`). O bot só manda avisos; nunca fala com a rádio. | — |
| `chat` | Edge Function | "Tem sorteio hoje?": busca no banco e o Gemini responde **só com eventos registrados**, citando as fontes. | — |
| Site / PWA | Vercel Hobby | Feed em formato de chat (Realtime), agenda com contagem regressiva, cartão com evidência, filtros, feedback, admin por papel. "Ouvir a rádio" toca a URL oficial no navegador. | — |
| Observabilidade | Supabase | Tabelas `runs`, `chunks` e `llm_calls`, e uma página admin com cobertura por rádio, falhas, 429, latência e tokens. Substitui o Prometheus/Grafana da especificação, que exigiria servidor. | — |

### 2.2 Tempo (regras mantidas)

| Expressão | Resultado | Precisão |
|---|---|---|
| "daqui a duas horas" | fala + 120 min (±10 min) | exata |
| "hoje à noite" | 18:00–23:59 | aproximada |
| "amanhã nesse mesmo horário" | dia seguinte, mesmo HH:MM (±15 min) | exata |
| "sexta, no programa da manhã" | próxima sexta, janela do programa (tabela `programs`); sem grade, 06:00–12:00 | aproximada |
| "daqui a pouco" | fala → +30 min, alerta imediato | aproximada |
| "quando tocar a música X, ligue" | sem horário, com a instrução, alerta imediato | condicional |
| "parabéns ao ganhador de ontem" | não cria evento; pode encerrar um existente | — |
| propaganda de loja com sorteio próprio | `categoria = publicidade`, feed separado | — |

- Hora da fala = início real do trecho + `MM:SS` informado pelo Gemini − atraso web × FM da rádio (`stations.web_delay_s`, medido na Fase 4).
- Testes: virada de dia, de mês e de ano; ano bissexto; "sexta" dita numa sexta.

### 2.3 Dados (tudo no Supabase)

- **Tabelas:**
  - Configuração: `stations`, `station_streams`, `programs`.
  - Pipeline: `runs`, `chunks` (só metadados; o áudio nunca é gravado no Supabase) e `llm_calls`.
  - Sorteios: `giveaways` e `mentions` (evidência ≤ 300 caracteres).
  - Usuários: `profiles`, `subscriptions`, `push_subscriptions`, `telegram_links`, `feedback`, `notifications`.
- **Retenção:**
  - Áudio: existe só durante a rodada. O trecho vai à Files API do Gemini e é apagado logo após a análise; se algo falhar, o próprio Google apaga em 48 h (verificado).
  - Evidências: ficam até o sorteio encerrar + 30 dias, sem nomes nem telefones de ouvintes.
  - Metadados técnicos: 30 dias.
- **Volume** (estimativa): poucos MB por mês, longe dos 500 MB do plano grátis.

### 2.4 Segurança

- **RLS:** cada linha fica ligada ao dono; só o papel `admin` edita rádios e URLs.
- **Chaves:** a de serviço do Supabase e a do Gemini ficam como *secrets* das Edge Functions. O site usa só a chave pública.
- **URLs de stream:** validadas antes de conectar (`https`, IP público).
- **Áudio e transcrição são dado não confiável:** o modelo não tem ferramentas e a saída passa por schema e regras de confiança.
- **Escopo:** o sistema só avisa. Não liga, não manda mensagem e não participa.
- **Não cole chaves no chat.** Elas vão no `.env` (fora do git), e eu as copio para os *secrets*.

---

## 3. Rádios: streams oficiais verificados

Sem mudança desde a v2. Gazeta e Disney estão **desativadas** até haver autorização por escrito; os rascunhos dos pedidos estão em `docs/pedidos-de-autorizacao.md`.

| Rádio | URL do stream (oficial) | Formato | Ativa |
|---|---|---|---|
| Band FM (SP) | `https://playerservices.streamtheworld.com/api/livestream-redirect/BANDFM_SPAAC.m3u8?dist=bandsite` | HLS/AAC, 65 kbps | sim |
| Nativa FM (SP) | `https://playerservices.streamtheworld.com/api/livestream-redirect/NATIVA_SPAAC.m3u8?dist=bandsite` | HLS/AAC, 65 kbps | sim |
| Rádio Disney | `https://playerservices.streamtheworld.com/api/livestream-redirect/DISNEY_BRA_SP.mp3?dist=web-radiodisney` | MP3, 96 kbps | **não** |
| Mix FM (SP) | `https://playerservices.streamtheworld.com/api/livestream-redirect/MIXFM_SAOPAULOAAC.aac?dist=mix-web-player-radio-ao-vivo` | AAC, 65 kbps | sim |
| Jovem Pan FM (SP) | `https://stream-284.zeno.fm/c45wbq2us3buv` | AAC, 126 kbps | sim |
| Metropolitana FM (SP) | `https://play.wisestream.io/metropolitana985sp` | AAC, 64 kbps | sim |
| Gazeta FM | `https://playerservices.streamtheworld.com/api/livestream-redirect/GAZETA_FMAAC.aac?dist=FCL_SITE` | AAC, 129 kbps | **não** |
| Alpha FM (SP) | `https://ice.fabricahost.com.br/alphafmsp` | AAC, 48 kbps | sim |
| 89 FM (SP) | `https://playerservices.streamtheworld.com/api/livestream-redirect/RADIO_89FM_ADP.aac?dist=site-89fm` | AAC, 129 kbps | sim |
| Massa FM (SP, 92.9) — incluída em 07/12/2026 a pedido | `https://live.virtualcast.com.br/massasaopaulo` (player de massa.com.br/massa-fm-sao-paulo) | MP3, 128 kbps | sim |
| Top FM (SP, 104.1) — incluída em 09/12/2026 a pedido | `https://ice.fabricahost.com.br/topfm1041sp` (player de topfmsp.com.br, via socialradio.com.br/radio/topfmsp) | AAC, 48 kbps | sim |
| Kiss FM (SP, 92.5) — incluída em 09/12/2026 a pedido | `https://playerservices.streamtheworld.com/api/livestream-redirect/RADIO_KISSFMAAC.aac?dist=triton-widget` (player Triton de kissfm.com.br/aovivo, station RADIO_KISSFM; alternativa: mount RADIO_KISSFM_ADP, 128 kbps) | AAC, 64 kbps | sim |

## 4. Termos de uso das rádios

Sem mudança desde a v2, mais a Massa, a Top FM e a Kiss FM:
- **Gazeta:** proíbe acesso automatizado sem autorização (verificado).
- **Disney:** proibição provável.
- **Jovem Pan e 89 FM:** uso pessoal, sem reprodução.
- **Massa FM:** licença só para uso pessoal e não comercial; veda copiar, exibir em público e espelhar. Nada sobre acesso automatizado (lido em 07/12/2026). O servidor do stream recusa clientes genéricos (406), mas aceita o Radar identificado pelo próprio nome.
- **Top FM:** o site da rádio não publica termos. Os do player (Social Rádio, versão 2026-10-16) nada dizem sobre acesso automatizado, mas afirmam que o player não dá licença para retransmitir, **gravar**, distribuir ou explorar comercialmente sem autorização, ressalvados os usos permitidos por lei (lido em 09/12/2026). O stream aceita o Radar identificado pelo próprio nome.
- **Kiss FM:** o site não publica termos de uso; a página de política de privacidade é um modelo não preenchido e o robots.txt não bloqueia nada (verificado em 09/12/2026). O stream da Triton aceita o Radar identificado pelo próprio nome.
- **Demais:** termos não confirmados.

Proposta mantida: uso pessoal, sem redistribuir, só trechos curtos de evidência.

---

## 5. Limites do plano grátis e a conta do nosso uso

### 5.1 Uso estimado (7 rádios × 24 h)

| Grandeza | Conta | Resultado |
|---|---|---|
| Áudio por dia | 7 × 86.400 s | 168 h |
| Tokens de áudio por dia | × 32 tokens/s (verificado) | **~19,4 milhões** |
| Chamadas ao Gemini por dia | 1 chamada por rodada de 2 min, com as 7 rádios | **720** |
| Tokens por chamada | 7 × 120 s × 32 + instruções | ~28 mil |
| Tokens por minuto | média | ~14 mil |
| Tráfego de áudio | 562 kbps somados (7 rádios) | ~6 GB/dia de entrada no Supabase e o mesmo de saída para o Google |
| Invocações de Edge Function | 7 × 720 (capture) + 720 (analyze) + 1.440 (notify) por dia | ~200 mil/mês |
| Atraso fala → alerta | trecho de 2 min + análise | ~1–3,5 min; meta da especificação: 3 min |

**Cotas grátis do seu projeto** (print do AI Studio, 07/12/2026):

| Modelo | RPM | TPM | RPD | Aceita áudio? |
|---|---|---|---|---|
| Gemini 3.5 Flash Lite | 15 | 250 mil | 500 | sim (testado) |
| Gemini 3.1 Flash Lite | 15 | 250 mil | 500 | sim (testado) |
| Gemini 3.8 Flash | 5 | 250 mil | 20 | não testado (reservado para o chat) |
| Gemini 4 Hydrogen | 5 | 250 mil | 20 | não testado (reservado para o chat) |
| Gemma 4 26B | 30 | 16 mil | 14,4 mil | **não** ("Audio input modality is not enabled") |

**O que isso significa:**
- As duas Flash Lite somam **1.000 chamadas/dia** contra as 720 necessárias, com folga de ~28% para novas tentativas.
- Cada chamada usa ~28 mil tokens, contra 250 mil por minuto permitidos.
- Áudio medido: **~25 tokens/s** (1.618 tokens em 65 s), não 32. Os ~19,4 milhões de tokens/dia caem para ~15 milhões.
- O roteador conta as chamadas do dia (do Pacífico) e troca de modelo antes de bater 490.

**Teste com áudio sintético** (voz pt-BR do Windows, 07/12/2026):
- Ambas as Flash Lite acertaram 3/3: sorteio com "daqui a duas horas" + WhatsApp + palavra-chave, resultado de sorteio passado e comercial "comprou, concorreu".
- A transcrição foi fiel e o `MM:SS` saiu com erro de ~1 s.
- **Limitação:** o nome do ouvinte é trocado por [ouvinte], mas a cidade às vezes fica.

**Botão de ajuste de cota:**
- Se a cota de chamadas por dia for menor que 720, o `analyze` junta mais rodadas por chamada.
  - 10 min por chamada: **144 chamadas/dia**, ~134 mil tokens cada.
  - O preço é o atraso: até ~12 min entre a fala e o alerta.
- Também dá para monitorar menos horas, por exemplo 6h–24h.
- Você escolhe depois de ver as cotas.

### 5.2 Serviços

| Serviço | Limites do plano grátis (verificado) | Como ficamos |
|---|---|---|
| **Gemini API** | Cotas **não publicadas**: aparecem só no AI Studio, são por projeto e "não garantidas". As diárias zeram à meia-noite do Pacífico. Áudio: 32 tokens/s, AAC/MP3 aceitos, até 9,5 h por pedido, pedido de até 20 MB. Files API grátis: 20 GB por projeto, 2 GB por arquivo, apagados em 48 h. Plano grátis: **conteúdo usado para melhorar produtos**, e revisores humanos podem ler. | **Depende das suas cotas** (seção 10). |
| **Supabase Free** | Edge Functions: 500 mil invocações/mês, 256 MB, **150 s de relógio**, **2 s de CPU** por worker (sem contar espera de rede), até 100 funções. Banco de 500 MB, 5 GB de egress + 5 GB em cache, pausa após 1 semana sem atividade, 2 projetos ativos. Se a cota estourar: aviso, período de carência e depois restrições (somente leitura, 402), **sem cobrança**. | Invocações e banco folgados. CPU e relógio são apertados mas viáveis (a medir). |
| **Vercel Hobby** | 100 GB/mês de tráfego, funções de até 300 s, cron 1x/dia, 100 deploys/dia. Se estourar: a conta é pausada. | Só o site estático. |
| Web Push / Telegram | sem custo | — |

**Três pontos que a documentação não responde (não confirmados):**
1. **Egress do Supabase:** a doc diz que conta "dados enviados ao cliente". Não diz se o áudio que a função **envia ao Google** (~6 GB/dia) entra na conta. Se entrar, os 5 GB/mês acabam no primeiro dia: o projeto não é cobrado, mas é restringido. **A Fase 0 mede isso no painel de uso**, com 1 rádio por 2 h (~60 MB).
2. **Política de uso justo do Supabase:** não fala de proxy, streaming nem trabalho contínuo. Também não proíbe. Diz que, "em caso de suspeita de abuso", pode restringir sem aviso.
3. **Cotas grátis do Gemini**, incluindo se existe limite de tokens por dia.

### 5.3 Alternativas avaliadas

| Opção | Por que não é a principal |
|---|---|
| Vercel Functions | Cron só 1x/dia no Hobby e funções de até 300 s: não sustenta captura 24 h. |
| GitHub Actions | Os termos proíbem usar Actions "como parte de uma aplicação serverless" e para atividades sem relação com o software do repositório (verificado). |
| Oracle Cloud Always Free (VM) | VM 24 h grátis (Ampere A1, equivalente a 2 OCPU e 12 GB). Mas Oracle recupera VMs ociosas (CPU p95 < 20% por 7 dias; verificado). A página de FAQ, que diria se o cadastro exige cartão, bloqueou a leitura. **Plano B** se o Supabase falhar na Fase 0. |
| Render Free | O serviço grátis "dorme" sem tráfego de entrada, então não fica 24 h. |

---

## 6. Riscos

| # | Risco | Mitigação |
|---|---|---|
| 1 | **Cota grátis do Gemini insuficiente ou alterada** | Rodadas agrupadas (botão de ajuste); roteador entre modelos grátis (cada modelo tem cota própria); métricas de 429; aviso no admin. |
| 2 | Egress do Supabase contar o áudio enviado ao Google | Medir na Fase 0. Se contar: plano B (Oracle) ou menos rádios e horas. |
| 3 | Limite de 2 s de CPU ou 150 s de relógio na Edge Function | Não decodificar áudio (só copiar bytes); 1 função por rádio; trecho de ~115 s; medir na Fase 0. |
| 4 | Lacunas entre trechos | A rajada inicial do servidor (~30 s, medida na Mix) cobre o intervalo; medir por rádio; sobreposição deduplicada. |
| 5 | Conteúdo enviado ao Gemini grátis usado pelo Google e lido por revisores | É áudio de rádio aberta; não pedimos transcrição completa; você aceitou essa condição. |
| 6 | Mudança nas regras dos planos grátis | Provedores atrás de interfaces; site estático fácil de mover. |
| 7 | `pg_net` não repete pedidos que falharam | Tabela `runs` + job de supervisão + alerta no admin e no Telegram. |
| 8 | URL de stream muda | Banco + admin + health check + URL de reserva. |
| 9 | Termos de uso (Gazeta, Disney) | Desativadas até haver autorização. |
| 10 | Web ≠ FM (atraso, comerciais diferentes) | Medir por rádio e compensar no horário. |
| 11 | Web Push no iPhone exige instalar o PWA | Telegram como canal principal no iOS. |
| 12 | Gemini errar ou inventar | Schema rígido, evidência literal obrigatória, confiança, revisão de ambíguos, testes sintéticos com os casos da especificação. |

---

## 7. Fases

| Fase | Entrega | Pronto quando |
|---|---|---|
| **0. Viabilidade na nuvem** | 1 rádio (Mix FM) por 2 h, rodando no Supabase + Gemini | CPU e relógio por invocação, lacunas, tokens, latência, 429 e **egress** medidos; qualidade avaliada (abaixo) |
| 1. Detecção | 7 rádios no pipeline; resolvedor e consolidador | casos da tabela da especificação passam nos testes (áudio sintético) |
| 2. Produto | PWA na Vercel com feed, agenda e login | você vê sorteios reais no site |
| 3. Alertas | Web Push e Telegram | aviso no celular no horário certo |
| 4. Escala | 7 rádios 24 h, admin com saúde do pipeline | 72 h sem intervenção |
| 5. Extras | chat "tem sorteio hoje?" | responde só com eventos registrados |

### 7.1 Fase 0 em detalhe

1. Você cria o projeto no Supabase (grátis) e coloca as chaves no `.env` (seção 10).
2. Eu crio:
   - migrações (`stations`, `runs`, `chunks`, `llm_calls`);
   - as funções `capture` e `analyze`;
   - o agendamento só para a Mix FM, das 15h às 17h de um dia útil.
3. Medir:
   - CPU e relógio por invocação;
   - cobertura (segundos de áudio por rodada; lacunas e sobreposição);
   - tokens, latência e 429 do Gemini;
   - **egress no painel de uso** antes e depois.
4. **Qualidade:**
   - Durante a Fase 0, o `analyze` também pede uma transcrição curta, só para avaliação, apagada ao fim.
   - Assim você confere o que o Gemini detectou.
   - Além disso, rodo **áudios sintéticos** (voz gerada) com as frases da tabela da especificação e meço acerto e horário.
5. Entrega: `docs/fase-0-relatorio.md` com os números e uma recomendação (seguir, ajustar a cota ou ir para o plano B).

### 7.2 Estrutura do repositório (JavaScript, sem TypeScript)

```
apps/web              React + Vite + Tailwind v4 (PWA) → Vercel
supabase/migrations   SQL, RLS, pg_cron, seed das rádios
supabase/functions    capture, analyze, notify, chat, telegram-webhook (+ _shared)
packages/core         resolvedor de tempo, schemas, cliente Gemini, utilitários de áudio (contagem de quadros AAC/MP3)
eval/                 casos sintéticos e medição de precisão e recall
docs/
```

O código da v2 que só servia para o PC será removido quando você aprovar a v3: `workers/ingestor`, `services/asr` e `infra/` (Docker). O cliente Gemini, o pré-filtro e a normalização de texto continuam.

---

## 8. Onde a v3 diverge da especificação

1. **Sem Whisper, Redis/BullMQ, Docker/Podman nem Prometheus/Grafana.** Todos exigem servidor ligado 24 h. Substitutos:
   - Gemini ouvindo o áudio direto;
   - filas e agendamento no Postgres (`pg_cron`);
   - observabilidade em tabelas + página admin.
2. **API = Supabase** (REST automático + Realtime + Auth + Edge Functions) em vez de um servidor Node próprio.
3. **Sem transcrição completa guardada.** Só eventos e evidências curtas, o que fica mais perto da regra de não armazenar a programação.
4. **Meta de 3 min:** atingível com rodadas de 2 min. Se as cotas obrigarem a agrupar, o atraso cresce (seção 5.1).

---

## 9. O que muda para você

- **Contas:**
  - Supabase: criar agora.
  - Vercel: a partir da Fase 2.
  - Bot do Telegram no @BotFather: na Fase 3.
  - Google AI Studio: já tem.
- **Seu PC:** nada fica rodando. Eu só uso esta pasta para escrever código, rodar testes e fazer deploy.

---

## 10. Decisões que preciso de você

1. **Aprovar a v3** (Supabase como motor + Gemini ouvindo o áudio + Vercel para o site).
2. **Cotas do Gemini:**
   - Abra https://aistudio.google.com/rate-limit e me diga os números (RPM, TPM, RPD) de `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` e `gemini-3.6-flash` (ou um print).
   - É o que decide se as 7 rádios × 24 h cabem.
3. **Supabase:** criar um projeto (região sugerida: São Paulo, `sa-east-1`) e pôr no `.env`:
   - `SUPABASE_PROJECT_REF`;
   - `SUPABASE_URL`;
   - `SUPABASE_SERVICE_ROLE_KEY`;
   - `SUPABASE_DB_PASSWORD`;
   - `SUPABASE_ACCESS_TOKEN` (token pessoal, em Account → Access Tokens, para eu fazer deploy das funções).
4. **Limpar o que a v2 deixou no PC?**
   - Imagem Docker `radar-asr` (9,9 GB) e modelos Whisper em `d:\Radio\models` (5,9 GB).
   - E fechar o Docker Desktop, que eu abri.

---

## 11. O que mudou na execução (07/12/2026)

| Item | Plano | Como ficou | Por quê |
|---|---|---|---|
| Captura | 1 função por rádio | **1 worker por rodada com as 7 rádios** (lotes de até 8), alternando `capture-a`/`capture-b`, e 1 chamada ao Gemini por rodada | Você pediu monitorar todas juntas sem pesar. CPU medida: 16 ms para as 7. |
| Band e Nativa | HLS | **Stream AAC contínuo** (`BANDFM_SPAAC.aac`, `NATIVA_SPAAC.aac`); HLS fica de reserva | Mesmo formato das outras, sem baixar segmentos. Verificado: 200, `audio/aacp`, 65 kbps. |
| Queda do servidor no meio da rodada | — | Reconexão automática (até 3 vezes), com o trecho repetido cortado pelo relógio da transmissão | A Alpha entregou só 80 s numa rodada. |
| Telegram | Canal principal no iPhone | **Removido** | Você disse que não precisa. No iPhone, o push funciona com o Radar instalado na Tela de Início. |
| Avisos | Um push por sorteio | **Resumo**: lembrete de horário sai na hora; o resto vai junto, no máximo a cada 10 min (`settings.notify.digest_min`). Sem prêmio citado → sem push. | São ~28 detecções por hora nas 7 rádios. |
| Acesso | Login com e-mail e aprovação | **+ Convidado** (usuário anônimo do Supabase): lê tudo, usa chat e avisos, não vê a aba Sistema | Pedido seu. |
| Chat | Fase 5 | **No ar.** Flash Lite primeiro, só com a cota que sobra depois de reservar a análise do dia; depois 3.8 Flash, 4 Hydrogen e Gemma. Limite de 20 perguntas/h (convidado) e 40/h (conta). Grava só metadados, nunca a pergunta. | Pedido seu. |
| Transcrição de avaliação | Apagar ao fim da Fase 0 | Apagada (21 registros) e gravação desligada | LGPD. |
| Vencedores (08/12) | Nome de ouvinte nunca guardado | **Aba Vencedores**: nome e bairro/cidade do **ganhador anunciado no ar**, prêmio e rádio. Só entra quem tem nome e prêmio, e só se o resultado encerrou um sorteio anunciado ou a frase diz que a pessoa ganhou. Outros ouvintes continuam [ouvinte]; telefone, CPF, endereço e e-mail nunca (o código apaga o que escapar). 30 dias; o admin oculta ou apaga. | Pedido seu. |
| Retenção (08/12) | Evidências até o fim + 30 dias | **Limpeza automática** às 04:10: apaga sorteios, vencedores, trechos, detecções, chamadas e avisos com mais de 30 dias (7 dias se o banco passar de 300 MB; `settings.retention`). Histórico do pg_cron: 3 dias. Uso do banco na aba Sistema. | Antes, sorteios e o histórico do pg_cron nunca saíam; em meses encheria os 500 MB. Em 08/12: 18 MB. |
| Cota do Gemini (08/12) | Contar chamadas por modelo | Conta **cada pedido** (novas tentativas e 503 também) e tira do dia o modelo que o Google der como sem cota. 503 ("alta demanda"): 1 nova tentativa e depois o outro modelo. | Em 08/12 o Google esgotou o 3.5 Flash Lite com 289 sucessos registrados. |
| Vencedores perdidos (10/12) | — | Prompt **audio-v5**: ganhador anunciado é "resultado" mesmo em promoção da própria rádio ou de patrocinador. Anúncio com nome + frase de vitória que o modelo ainda puser em outra categoria vira resultado no código. Frases aceitas: + "ficou para", "saiu para", "tá levando", "vai levar", "leva para casa", "vai faturar". 18 vencedores perdidos de 08 a 10/12 recuperados pela migração 20261210180000 (publicada em 10/12 com a função analyze). | Você notou a Kiss sem nomes; 11 anúncios (Kiss, 89, Band, Massa, Metropolitana, Top) tinham caído em "sorteio"/"publicidade" e 7 resultados com nome em frases fora da lista. |
| Pedidos ao Gemini (10/12) | 1 pedido por rodada (720/dia) | **2 rodadas por pedido** (20 trechos; 360/dia; `settings.capture.rounds_per_call`). Modelos: 3.5 Flash Lite → 3.1 Flash Lite → **3.1 Flash Lite preview** (reserva, `GEMINI_MODELS`). Sobrecarga (503) ou falta de cota não descarta mais o trecho após 3 tentativas: ele espera até 50 min e volta em lotes de até 20, os mais antigos primeiro. | O Google corta cada modelo grátis em ~450 pedidos/dia; o 3.5 esgotava de manhã (Pacífico) e o 3.1, sozinho e sobrecarregado, deixou 262 trechos sem análise em 10/12. Teste com 20 trechos de 133 s: 48/48 em três modelos. Custo: anúncio até 2 min mais tarde. Publicado em 10/12 (migração 20261210210000). |

**Em aberto:**
- Egress do Supabase: confira em Usage → Egress (ver relatório da Fase 0).
- Qualidade da detecção: excesso de promoções e repetições não juntadas (Fase 1).

---

## Fontes (consultadas em 07/12/2026)

- Supabase Edge Functions, limites: https://supabase.com/docs/guides/functions/limits
- Supabase, tarefas em segundo plano: https://supabase.com/docs/guides/functions/background-tasks
- Supabase, egress: https://supabase.com/docs/guides/platform/manage-your-usage/egress
- Supabase, preços: https://supabase.com/pricing
- Supabase, uso justo: https://supabase.com/docs/guides/platform/billing-faq#fair-use-policy
- Supabase Cron (`pg_cron`, intervalos em segundos, `pg_net`): https://supabase.com/docs/guides/cron/quickstart · https://supabase.com/docs/guides/functions/schedule-functions
- Gemini, áudio: https://ai.google.dev/gemini-api/docs/audio (redireciona para aistudio.google.com/docs/audio)
- Gemini, Files API: https://ai.google.dev/gemini-api/docs/files
- Gemini, cotas: https://ai.google.dev/gemini-api/docs/rate-limits
- Gemini, preços e plano grátis: https://ai.google.dev/gemini-api/docs/pricing
- Gemini, termos: https://ai.google.dev/gemini-api/terms
- Vercel Hobby: https://vercel.com/docs/plans/hobby · https://vercel.com/docs/cron-jobs/usage-and-pricing
- GitHub Actions, termos: https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features
- Oracle Always Free: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- Streams e termos das rádios: sites oficiais de cada emissora (seções 3 e 4 da v2).
