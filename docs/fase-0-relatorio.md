# Fase 0 — Relatório de viabilidade na nuvem

Data: 07/12/2026. Horários de Brasília. Números tirados do banco de produção (`capture_chunks`, `llm_calls`, `giveaways`).

## Resumo

- **Funciona no plano grátis.** CPU, tempo de relógio, cota do Gemini e invocações estão dentro dos limites com folga, já com as 7 rádios ativas.
- **Um ponto ainda aberto: o egress do Supabase.** O áudio enviado ao Gemini soma ~6,7 GB/dia. Ninguém confirma se isso entra na cota de 5 GB/mês. Só o painel de uso responde (ação para você, abaixo).
- **A detecção acha sorteios reais, mas acha demais.** São ~28 "sorteios" por hora nas 7 rádios, e as repetições do mesmo sorteio quase não são juntadas. É o próximo ajuste (Fase 1).

**Recomendação:** seguir no Supabase, desde que o painel mostre que o envio ao Google não conta como egress. Se contar, ir para o plano B (seção 5.3 do plano).

## O que rodou

| Período | Rádios | Rodadas |
|---|---|---|
| 17:00–17:46 | só Mix FM (teste da Fase 0) | 22 |
| 17:48–19:34 | as 7 ativas, num só worker por rodada, com uma chamada ao Gemini por rodada | 54 por rádio |

Rádios ativas: Mix, Band, Nativa, Jovem Pan, Metropolitana, Alpha e 89 FM. Gazeta e Disney seguem desligadas até haver autorização por escrito.

## Captura (Edge Function `capture`)

| Rádio | Áudio por rodada | Rajada inicial | Relógio médio / máx. | MB por rodada | Falhas |
|---|---|---|---|---|---|
| Mix (sozinha) | 137,8 s | 30 s | 113 / 114 s | 1,10 | 0 de 22 |
| 89 FM | 143,2 s | 31 s | 119 / **141 s** | 2,31 | 1 de 54 |
| Alpha | 124,3 s (mín. 80 s) | 11 s | 118 / 119 s | 0,75 | 0 |
| Band | 142,8 s | 30 s | 118 / 120 s | 1,16 | 0 |
| Jovem Pan | 123,2 s | 11 s | 118 / 119 s | 1,97 | 0 |
| Metropolitana | 122,5 s | 8 s | 118 / 119 s | 0,98 | 0 |
| Mix | 142,8 s | 30 s | 118 / 119 s | 1,14 | 0 |
| Nativa | 142,8 s | 30 s | 118 / 119 s | 1,16 | 0 |

- **CPU:** 16 ms por rodada para as 7 rádios juntas (o limite é 2 s). O áudio só é copiado, nunca decodificado.
- **Relógio:** limite de 150 s. A 89 FM chegou a 141 s uma vez (upload lento de 2,3 MB). Fica de olho.
- **Cobertura:** sem lacunas. Toda rodada de 2 min trouxe ≥ 118 s de áudio ao vivo, mais a rajada inicial.
- **Sobreposição:** as rádios com rajada de 30 s repetem ~20 s da rodada anterior. Isso dá ~12% de envio a mais ao Gemini; dá para cortar.
- **Alpha:** só a primeira rodada (17:48) veio curta (80 s, servidor caiu). Depois da reconexão automática, todas vieram completas.
- **Band e Nativa:** usam o stream AAC contínuo (`BANDFM_SPAAC.aac`, `NATIVA_SPAAC.aac`) no lugar do HLS. O HLS fica de reserva.

## Gemini

| Fase | Chamadas | Tokens de entrada | Latência média / máx. | Erros |
|---|---|---|---|---|
| Só Mix | 21 | ~4,1 mil (3,4 mil de áudio) | 6,5 / 33 s | 0 |
| 7 rádios por chamada | 54 | ~24 mil (23 mil de áudio) | 13,7 / 88 s | 0 (10 novas tentativas, todas resolvidas) |
| Chat | 4 | ~3,7 mil | 2,2 / 5,6 s | 0 |

- Áudio: **~25 tokens por segundo**, como medido antes do teste.
- No ritmo atual: 720 chamadas de análise por dia, contra 1.000 grátis (2 modelos Flash Lite × 500). O chat usa a sobra, sem tocar na reserva da análise.
- Nenhum erro de cota (429).

## Tráfego (egress)

- Áudio enviado ao Gemini: **~516 MB em 1 h 46 min** (7 rádios), ou ~6,7 GB/dia.
- A Jovem Pan e a 89 FM têm bitrate maior e respondem por ~40% do volume.
- **Não confirmado:** se esse envio conta no egress do Supabase (5 GB/mês no plano grátis).
  - **Ação para você:** Supabase → Project → Usage → Egress. Se o gráfico de 07/12 subir na casa dos GB, o envio conta.

## Qualidade da detecção

Desde 17:48 (1 h 46 min, 7 rádios):

| Tipo | Detectados | Por hora | Sem prêmio citado | Com horário | Juntados (citado 2× ou mais) |
|---|---|---|---|---|---|
| Sorteio da rádio | 50 | 28 | 6 | 11 | 4 |
| Comercial com sorteio | 26 | 15 | 5 | 4 | 3 |

- **Acertos vistos:** ingressos do J Quest e do Rodox, PS5 + GTA, óculos Óticas Diniz, todos com rádio, horário e como participar.
- **Excesso:** promoções e descontos entram como sorteio ("desconto de R$ 50", "desenhar a Mônica").
- **Repetições não juntadas:** o panetone da Metropolitana virou 4 registros ("Canetone", "Panetone gourmet", "panetone", "panetone Cacau Show").
- **Efeitos já tratados:**
  - Os avisos agora saem em resumo, no máximo um a cada 10 min (lembretes de horário saem na hora).
  - O chat recebe os sorteios organizados por fase e por rádio.
- **Transcrições de avaliação:** as 21 foram apagadas ao fim do teste, como previsto no plano. A gravação delas já estava desligada.

## Próximos passos sugeridos (cada um depois do seu ok)

1. **Fase 1 — qualidade:**
   - ajustar o prompt da análise para separar promoção/desconto de sorteio;
   - juntar repetições do mesmo sorteio na mesma rádio e no mesmo dia (nome do prêmio parecido).
2. **Cortar a sobreposição da rajada** (~12% menos envio ao Gemini e ao egress).
3. **Teste de 72 h** sem intervenção (Fase 4 do plano), acompanhando a aba Sistema.
