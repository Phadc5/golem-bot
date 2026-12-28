<div align="center">

<a href="https://discord.com/channels/986756876312141834"><img src="banners/banner-golem-servidor-v2.svg" alt="Quer um Golem para o seu servidor? Eu faço o seu bot do seu jeito, com a sua personalidade e a cara do seu servidor. Fala comigo no Discord: Pedrão_PH" width="920"></a>

### 👉 [Clique no banner ou aqui para entrar no servidor do Discord do Golem](https://discord.com/channels/986756876312141834)

</div>

---

<div align="center">

# 🔴🟣 GOLEM BOT 🟣🔴

### 🤖 O bot do Servidor de Live — música, conversa, comunidade e administração num bot só

**Feito para as lives do Golem_Sinistro, com a cara do Golem: vermelho, roxo e preto.**

![Versão atual](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FPhadc5%2Fgolem-bot%2Fmain%2Fversao.json&query=%24.versao&prefix=v&label=vers%C3%A3o%20atual&color=dc2626&style=for-the-badge)
![Plataforma](https://img.shields.io/badge/plataforma-Discord%20%2B%20Windows-7c3aed?style=for-the-badge)
![Atualização](https://img.shields.io/badge/atualiza%C3%A7%C3%A3o-autom%C3%A1tica-16a34a?style=for-the-badge)

<sub>🔄 O selo de versão acima lê direto do `versao.json` deste repositório: quando sai versão nova, ele mostra a nova sozinho, sem precisar editar esta página.</sub>

> 🤖 **Quem atualizou esta página foi o próprio Golem: quando uma versão nova sai, ele mesmo traz a novidade para cá.**

### ✍️ criado por **Pedrão_PH**

<img src="banners/boas-vindas.png" alt="Banner de boas-vindas do Golem" width="920">

<sub>🎨 Banner real do servidor, um dos que o Golem usa nos canais.</sub>

</div>

---

## 📌 Índice

- [🆕 Novidades da versão atual](#-novidades-da-versão-atual)
- [🎯 Para que o Golem foi feito](#-para-que-o-golem-foi-feito)
- [✨ O que ele faz](#-o-que-ele-faz)
- [⌨️ Comandos](#️-comandos)
- [🚫 O que ele não faz](#-o-que-ele-não-faz)
- [⬇️ Como instalar](#️-como-instalar)
- [🔄 Como funciona a atualização automática](#-como-funciona-a-atualização-automática)
- [🛡️ Aviso do Windows na primeira instalação](#️-aviso-do-windows-na-primeira-instalação-smartscreen)
- [❓ Perguntas frequentes](#-perguntas-frequentes)
- [✍️ Crédito](#️-crédito)

---

<!-- AUTO:NOVIDADES:INICIO -->
## 🆕 Novidades da versão atual — v117

> 🤖 Quem atualizou esta página foi o próprio Golem: quando uma versão nova sai, ele mesmo traz a novidade para cá. Um robô lê o `versao.json` deste repositório de hora em hora (e na hora em que sai versão nova) e reescreve esta seção. A versão de hoje é a do selo no topo.

### ✨ O que chegou na v117 (v89–v117)

- 🎙️ **Pedido por voz refeito e obediente**: captura e processamento separados, fila única de transcrição — comando curto passa na frente de conversa longa, fala velha é descartada e nenhuma fala do dono fica picotada disputando com as outras. Em dúvida, ele **confirma antes de tocar** ("toco essa?") em vez de tocar música aleatória, e "sim, toca" falado confirma sem precisar repetir "Golem".
- 👂 **Entende a fala de verdade**: reconhece a palavra de chamada mesmo com palavras coladas ou som trocado pelo reconhecedor, junta o comando falado com pausas ("Golem" num pedaço, o pedido no outro), ouve fala baixinha sem apagar e aceita nome parecido de banda/estilo (eletrofunk ouvido como electrofunk conta). "É..." solto na conversa não vira pedido de tocar.
- 🔊 **Voz fraca levantada do jeito certo**: mede só os trechos de fala, filtra o ruído de fundo e a música entre as palavras e levanta a voz de quem chega fraco ao bot até o nível que o reconhecedor entende — fala longa não vira mais "e aí" perdido.
- ⚡ **Transcrição muito mais rápida**: reconhecedor residente (não recarrega a cada fala), comando curto transcrito na nuvem gratuita com economia do limite (só fala curta vai para a nuvem) e sem dobrar o tempo quando um caminho demora. Pedir a mesma música de novo não espera a busca outra vez (cache), nome claro toca sem esperar a IA, a próxima já fica pré-carregada e o automático busca vários temas ao mesmo tempo.
- 🗣️ **Cobertura total por voz**: toda função do bot por voz, do jeito que a pessoa falar, incluindo a fila por número ("toca a três", "tira a dois") e assistente do dia a dia — "que horas são", "que dia é hoje", "conta uma piada", "mostra o painel", "qual o volume", "quem pediu essa".
- 🎯 **Só obedece chamando "Golem"**: a palavra de chamada tem que vir no começo — "próxima" solto na conversa não pula a música e falar do Golem no meio de uma frase não ativa nada.
- 🔉 **O volume nunca abaixa sozinho**: abaixar a música para ouvir quem fala nasce **desligado** e só acontece se ligar "Abaixar música quando falar" no Menu > Extras; desligou, o volume volta na hora, e ruído ou clique não abaixa nada. O modo live só reage ao dono falando, sem oscilar a cada pausa.
- 🖥️ **Painel sempre certo**: trocou a música, entra painel novo na frente e os antigos são apagados — um só, mostrando a música certa.
- 🩹 **Ele se conserta sozinho (autocorreção)**: vigia interno observa os próprios erros e aplica só correções conhecidas e seguras de uma lista fechada — a IA gratuita só diagnostica e escolhe da lista, nunca reescreve o próprio código, nunca mexe em chave e nunca publica nada; se precisar de mudança de código, prepara o diagnóstico e avisa no #golem-controle. Ligável/desligável no Menu > Extras.
- 👂 **Ouve o dono ainda melhor**: aceita mais jeitos de ouvir o nome "Golem" (inclusive "Gola, hein"), levanta a voz fraca sem saturar nem levantar o ruído junto, e marcador de sem-fala, eco do próprio vocabulário e alucinação repetida não viram mais pedido — cai para o reconhecedor local em vez de aceitar lixo ou ficar mudo.
- 🎯 **Menos confirmação à toa**: "Golem" sozinho ou letra de uma palavra na janela de chamada não viram pedido de tocar; na janela, tocar só com verbo ou pedido de verdade.
- ⏮️ **"Golem, volta" volta de verdade**: volta para a música anterior (pular na mão também guarda a que estava tocando no histórico); "volta 10 segundos" e "volta a tocar" continuam fazendo o que sempre fizeram.
- 🔊 **"Aumenta a música" aumenta**: qualquer jeito de falar o volume vale, sem exigir a palavra "volume" junto, com passo claro (25 até 100%, 50 acima, teto de 400%).
- ⚡ **Muito mais rápido para tocar**: busca de resultados em ~1s, resolução direta sem abrir processo quando a rede deixa, dois caminhos em corrida (o primeiro que entrega vence), pré-carga das duas próximas, retomada/volta de 10s sem esperar a leitura do arquivo inteiro e IPv6 morto não custa mais segundos por chamada. Comando simples nunca espera a IA, executar um pedido não segura o próximo e limpar painel antigo não segura o painel novo.
- 🧠 **Cota gratuita economizada**: fragmento curtíssimo e fraco e conversa longa não queimam a cota da nuvem; se um modelo limitar, tenta o outro antes de desistir, e fala que demora demais para transcrever não segura a fila — o próximo comando anda.
- ⚙️ Tudo ligável/desligável no Menu > Extras (só chefes), sem remover nada que já existia.
<!-- AUTO:NOVIDADES:FIM -->

---

## 🎯 Para que o Golem foi feito

O Golem é o bot oficial do **Servidor de Live do Golem_Sinistro** no Discord. Ele nasceu para cuidar da casa enquanto a live acontece: tocar a música que a comunidade pede, receber quem chega, manter as regras, postar as promoções de jogos e conversar com o pessoal — sem o dono precisar parar a live para administrar o servidor.

Ele roda no computador do Pedrão_PH ou no do dono, um de cada vez, com o outro de reserva. Se o computador principal sair do ar, o reserva assume sozinho.

| 👥 Quem usa | 🎯 Para que serve |
|---|---|
| 🎮 **A comunidade** | Pedir música, conversar, subir de nível, participar de enquete e sorteio |
| 🔴 **O dono da live** | Servidor organizado e vivo sem tirar a atenção da live |
| 👑 **Os chefes** | Administrar o servidor falando com o bot, em português, sem painel complicado |

---

## ✨ O que ele faz

### 🎵 Música — o coração do bot

- ▶️ Toca por **nome, link ou playlist** do YouTube: é só pedir do seu jeito (`tocar`, `bota`, `coloca`...), com ou sem `!`, com ou sem chamar o Golem pelo nome — ele entende até erro de digitação.
- 📋 **Fila por servidor**, clicável, com botões de pausar, continuar, próxima, parar, fila, automático e menu.
- 💾 A fila **fica salva**: se o bot reiniciar, ele retoma a música de onde parou, na mesma posição.
- 🔁 **Automático ligado por padrão**: a fila acabou, ele continua tocando música parecida — e não sai do canal de voz sozinho.
- 🔒 Só quem pediu uma música pode pular, pausar ou tirar a sua da fila. Os chefes mexem em qualquer uma.

### 💬 Conversa

- 🗣️ Marque **@Golem** ou chame pelo nome: ele conversa em português, com humor e sarcasmo na medida, e continua a conversa no canal por alguns minutos.
- 🔎 Responde perguntas e pesquisas da comunidade; se não souber, ele diz que não sabe — não inventa.
- 👑 Com os chefes (Pedrão_PH e Golem_Sinistro) a obediência é completa, inclusive administração. Para os demais, música e conversa — ordem de administração ele recusa.

### 🛡️ Administração falando português

Os chefes administram o servidor conversando com o bot, sem decorar comando técnico:

- 📁 Criar e apagar canais e cargos, mudar tópico e modo lento, trocar apelido
- 🔇 Silenciar, expulsar e banir, mover pessoas entre canais de voz
- 📣 Mandar avisos nos canais e limpar um canal inteiro de uma vez
- 📜 Fiscalizar as **12 regras do servidor**: advertência, silêncio de 10 minutos, silêncio de 1 hora e expulsão a partir da quarta infração. Spam, convite de outro servidor e dado pessoal ele apaga e pune sozinho.

### 🌱 Comunidade

- 👋 **Boas-vindas** com banner e cargo de Novato para quem chega.
- ⭐ **XP e níveis**: conversar rende XP, com bônus para quem impulsiona o servidor, e ranking de nível.
- 📊 **Enquete** com até 5 opções e **sorteio** com reação, para os chefes animarem a comunidade.
- 🎂 Aniversário salvo, sugestões com votação, procura de duo para jogar e status de quem está online jogando o quê.
- 😂 **Memes** em horários programados e pelo comando `meme`.

### 🎮 Promoções de jogos

- 🛒 Todo dia ele procura **promoções de jogos** (Steam, Epic e CheapShark) e posta **um jogo gigante por vez**, em card grande com botões para navegar e abrir a loja.
- ⏱️ O card passa sozinho e a limpeza deixa sempre exatamente uma promoção no canal, sem bagunça.

### 📨 Convites rastreados

- 🔗 Convites separados por rede — **Twitch, TikTok, YouTube e Discord** — para saber de onde cada pessoa veio.
- 🏆 Ranking de quem mais trouxe gente, **+100 XP por convite** e cargos de recrutador por marco: 📨 5, 🚀 10 e 👑 25 convites.
- 🛡️ Anti-farma: bot, autoconvite e reentrada não contam; se a pessoa sair, o total baixa e o cargo se recalcula.

### 🔴 Alertas de live

- 📺 Aviso quando a live começa na Twitch e no TikTok, com prioridade alta para ninguém perder.
- 🔔 Notificações com prioridade (importante, normal e silenciosa) e mensagens temporárias que se apagam sozinhas.

### 🔄 Revezamento entre dois computadores

- 💻 Roda no PC do Pedrão_PH ou no do dono: **um comanda, o outro fica de reserva**, trocando sinal a cada 20 segundos num canal privado de controle.
- 🛟 Se o principal sumir por mais de um minuto, o reserva assume sozinho. Quando o principal volta, o comando volta sem briga.
- ⬆️ **Atualização obrigatória**: computador desatualizado não vira principal — ele se atualiza primeiro, sozinho, e reinicia já na versão nova.

### 🎨 Visual do servidor

- 🔴 Tema vermelho do Golem, banners nos canais e guias organizadas, com a foto do dono.
- 👑 Destaque para os chefes na lista de membros.
- 🖼️ O avatar que muda é só o do bot — o ícone e o banner do servidor ele não toca.

<img src="banners/anuncios.png" alt="Banner de anúncios do Golem" width="920">

<img src="banners/regras.png" alt="Banner de regras do Golem" width="920">

<img src="banners/impulsos.png" alt="Banner de impulsos do Golem" width="920">

<sub>🎨 Banners reais usados pelo Golem nos canais do servidor.</sub>

---

## ⌨️ Comandos

Dá para usar dos dois jeitos: **comando escrito** (com ou sem `!`, com sinônimos) e **comando slash** (`/`), igual bot grande. Os dois fazem a mesma coisa.

| 🎵 Música | 🌱 Comunidade | 👑 Chefes |
|---|---|---|
| `/tocar` nome, link ou playlist | `/ranking` nível do servidor | `/reiniciar` |
| `/fila` ver a fila | `/regras` as 12 regras | `/atualizar` conferir versão nova |
| `/pular` `/pausar` `/continuar` `/parar` | `/promocoes` jogos de hoje | `/organizar` atualizar o visual |
| `automatico` liga/desliga o automático | `/convites` ranking e fontes | `/limpar` zerar o canal |
| `entrar` / `sair` do canal de voz | `/duo` `/aniversario` `/sugerir` | `limpa tudo`, `expulsar bots` |
| | `/status` `/impulsos` `/meme` `/ajuda` | `trocar foto` (avatar do bot) |

---

## 🚫 O que ele não faz

Transparência, sem letra miúda:

- 💻 **Ele não roda na nuvem.** O Golem mora num computador ligado: PC desligado ou suspenso, bot fora do ar. Por isso existe o revezamento entre dois PCs — um cobre o outro.
- 🗂️ **Ele não reorganiza o servidor sozinho.** Nada de criar, mover, renomear ou apagar canal, categoria ou cargo por conta própria, nem ao ligar. O visual só se atualiza quando um chefe pede (`organizar`).
- 🖼️ **Ele não troca o ícone nem o banner do servidor.** Só o avatar dele mesmo.
- 🔑 **As chaves nunca vão para o GitHub.** Token do Discord e chaves de conversa ficam em arquivos locais, no computador de quem roda o bot. Este repositório não contém nenhuma chave.
- 👑 **Ele não obedece ordem de qualquer um.** Administração e moderação, só dos chefes. Para a comunidade, música, conversa e os comandos públicos.
- 📩 **Ele não lê mensagem privada** de ninguém. O que ele vê é o servidor onde está.

---

## ⬇️ Como instalar

1. ⬇️ Baixe o **`GolemPlay.zip`** na [página de versões](https://github.com/Phadc5/golem-bot/releases) — é o instalador pronto, com o Golem Play junto.
2. 📦 Extraia e execute o instalador. Se faltar alguma peça (Node.js, FFmpeg, yt-dlp), ele instala sozinho.
3. 🔑 Na primeira abertura, o Golem Play pede as chaves **uma única vez**, em campos mascarados: o token do Discord é obrigatório; as chaves de conversa são opcionais e podem ser puladas.
4. ▶️ Aperte o **Play** grande. O status fica verde e o bot entra no servidor. Se cair, ele religa sozinho.

> ⚠️ Baixe sempre o arquivo da **página de versões**. O ZIP automático do repositório traz o pacote em outro formato, sem o executável pronto.

---

## 🔄 Como funciona a atualização automática

- ⏰ O Golem confere se saiu versão nova **ao ligar e a cada 30 minutos**, lendo o `versao.json` deste repositório.
- ⬆️ Achou versão nova, ele **baixa, confere, faz backup, substitui e reinicia sozinho** — sem popup pedindo permissão e sem ninguém digitar comando.
- 🔁 Com dois computadores, a atualização é obrigatória: quem estiver atrasado se atualiza antes de assumir o comando, para os dois nunca rodarem versões diferentes ao mesmo tempo.
- 🤖 E esta página acompanha: **quem atualizou esta página foi o próprio Golem — quando uma versão nova sai, ele mesmo traz a novidade para cá**, no selo de versão e na seção de novidades lá em cima.

---

## 🛡️ Aviso do Windows na primeira instalação (SmartScreen)

Na primeira vez que executar o instalador, o Windows pode mostrar a tela azul **"O Windows protegeu o computador"**. Isso acontece porque o aplicativo ainda não tem assinatura digital paga nem reputação acumulada no Windows — **não é vírus detectado**, é o Windows dizendo que ainda não conhece o programa.

Para continuar, é só clicar em **"Mais informações" → "Executar assim mesmo"**. É uma vez só, na primeira instalação; as atualizações seguintes acontecem dentro do próprio Golem e não passam por essa tela.

Tentamos fazer a assinatura gratuita para tirar essa janela, mas ela só é liberada para projeto com reputação pública conhecida, e o nosso ainda é novo. Então, infelizmente, vocês vão ter que confiar em mim, Pedrão_PH. Se quiserem conferir, podem mandar uma inteligência artificial analisar o pacote e ver se tem vírus. E lembrem: **é só eu, Pedrão_PH, que produzo e atualizo** estes aplicativos — tenham paciência comigo.

---

## ❓ Perguntas frequentes

**O bot funciona com o computador desligado?**
Não. O Golem roda num computador ligado, sem suspensão. Com dois PCs no revezamento, um cobre o outro.

**Preciso digitar comando para atualizar?**
Não. Ele confere sozinho, baixa, faz backup e reinicia já atualizado.

**As chaves ficam onde?**
Só no computador de quem roda o bot, em arquivos locais. Nunca no GitHub, nunca no instalador de outra pessoa.

**Ele mexe nos canais do servidor sozinho?**
Não. Sem reorganização automática: canal e cargo só mudam quando um chefe pede.

**Quem pode mandar no bot?**
Os chefes, Pedrão_PH e Golem_Sinistro, têm obediência completa. A comunidade usa música, conversa e os comandos públicos.

**E se os dois computadores ligarem ao mesmo tempo?**
Um comanda e o outro fica de reserva, trocando sinal a cada 20 segundos. Nunca os dois respondendo juntos.

---

## ✍️ Crédito

<div align="center">

### 🔴🟣 GOLEM BOT — criado por **Pedrão_PH** 🟣🔴

**É só eu, Pedrão_PH, que produzo e atualizo.**

</div>
