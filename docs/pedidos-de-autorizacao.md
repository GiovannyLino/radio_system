# Pedidos de autorização: Gazeta FM e Rádio Disney

## Decisão

As duas rádios estão cadastradas mas **inativas** (`active: false` em `config/stations.seed.json`), porque os termos de uso delas proíbem o tipo de acesso que o Radar faz:

| Rádio | O que os termos dizem | Fonte |
|---|---|---|
| Gazeta FM (Fundação Cásper Líbero) | Item 4 veda "Usar qualquer sistema/aplicação automatizada para realizar consultas, acessos ou qualquer outra operação massificada" sem autorização. | https://privacidade.fcl.com.br/ |
| Rádio Disney | Seção 2 (maio/2024) proíbe acessar, monitorar ou copiar elementos dos Serviços Disney por meios automatizados, inclusive extração de dados, sem autorização prévia por escrito; uso pessoal e não comercial. | https://disneytermsofuse.com/brazilian-portuguese/ |

Monitorar 24 h por robô é exatamente o que esses termos vedam. Uso pessoal não muda isso. A saída segura é **pedir autorização por escrito** e ativar a rádio só depois. Com a autorização, basta mudar `active` para `true` (ou ligar a rádio no admin, a partir da Fase 2), sem mexer em código.

As outras 7 rádios não têm cláusula contra acesso automatizado nos termos que consegui ler; Band/Nativa, Metropolitana e Alpha não puderam ser lidos (ver `docs/PLANO.md`, seção 4).

## Como enviar

Eu não envio mensagens em seu nome. Use o canal de contato oficial de cada emissora:
- Gazeta FM: página de contato do site gazetafm.com.br ou o canal de privacidade indicado em privacidade.fcl.com.br.
- Rádio Disney: canal de contato do site radiodisney.com.br.

Não incluí e-mails porque não confirmei os endereços.

## Modelo de mensagem (ajuste o nome e envie)

> **Assunto:** Pedido de autorização para monitoramento automatizado de uso pessoal da transmissão online
>
> Olá, equipe da [Gazeta FM / Rádio Disney].
>
> Meu nome é [SEU NOME] e sou ouvinte da rádio. Estou desenvolvendo, para uso **pessoal e não comercial**, um aplicativo que escuta a transmissão online oficial da rádio e me avisa quando são anunciados sorteios e promoções, para que eu possa participar a tempo pelos canais oficiais divulgados no ar.
>
> Como funciona:
> - Usa só o stream oficial do site da rádio, como um ouvinte comum.
> - O áudio é transcrito automaticamente e **apagado logo em seguida**. Nada é gravado, reproduzido ou redistribuído.
> - Guarda apenas trechos curtos de texto (alguns segundos de fala) sobre a promoção, com prazo de expiração, como lembrete.
> - O aplicativo **não participa** de sorteios, não liga e não envia mensagens para a rádio. Só me avisa; quem participa sou eu, seguindo o regulamento de cada promoção.
>
> Os termos de uso de vocês pedem autorização prévia para acesso automatizado, por isso escrevo antes de ativar a [Gazeta FM / Rádio Disney] no aplicativo. Posso contar com essa autorização? Se houver condições (por exemplo, limites de horário ou de uso), sigo todas.
>
> Obrigado,
> [SEU NOME]
> [CONTATO]
