const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');

// Registro de erros em arquivo: antes nao havia log nenhum, entao erro que
// acontecia com o bot ligado sumia. Agora todo console.error vai pra
// erros.log (com data/hora), sem gravar chave/token/senha.
const errosLogPath = path.join(__dirname, 'erros.log');
try {
  if (fs.existsSync(errosLogPath) && fs.statSync(errosLogPath).size > 2 * 1024 * 1024) {
    fs.renameSync(errosLogPath, path.join(__dirname, 'erros-velho.log'));
  }
} catch (_) {}
function registrarErro(args) {
  try {
    const texto = args.map((a) => (a && a.stack) ? a.stack : String(a)).join(' ')
      .replace(/(token|api[_-]?key|senha|password|secret)\s*[:=]\s*\S+/gi, '$1=[escondido]')
      .slice(0, 4000);
    fs.appendFileSync(errosLogPath, '[' + new Date().toISOString() + '] ' + texto + '\n');
    if (typeof contarErroRepetido === 'function') contarErroRepetido(texto);
    if (typeof autocorrecaoObservar === 'function') autocorrecaoObservar(texto); // v107
  } catch (_) {}
}
const consoleErrorOriginal = console.error.bind(console);
console.error = (...args) => { registrarErro(args); consoleErrorOriginal(...args); };
process.on('unhandledRejection', (err) => {
  console.error('[ERRO NAO TRATADO]', err && err.message ? err.message : err);
});
process.on('uncaughtException', (err) => {
  console.error('[ERRO FATAL]', err && err.stack ? err.stack : err);
});
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, ThumbnailBuilder, MessageFlags, PermissionFlagsBits, AttachmentBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, ActivityType, OverflowMenuBuilder, OverflowMenuGroupBuilder, MenuActionItemBuilder, MenuActionItemStyle, CollapsibleBuilder, CollapsibleItemBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  StreamType,
  EndBehaviorType,
} = require('@discordjs/voice');

// --- Token (lido do bot-config.txt, nunca impresso) ---
const configPath = path.join(__dirname, 'bot-config.txt');
if (!fs.existsSync(configPath)) {
  console.error('[ERRO] Arquivo bot-config.txt nao encontrado na pasta do projeto.');
  process.exit(1);
}
const configLines = fs.readFileSync(configPath, 'utf8').split(/\r?\n/);
function configValue(name) {
  const line = configLines.find((l) => l.trim().startsWith(name + '='));
  return line ? line.trim().slice(name.length + 1).trim() : '';
}
const TOKEN = configValue('DISCORD_TOKEN');
let GEMINI_API_KEY = configValue('GEMINI_API_KEY');
if (!GEMINI_API_KEY) {
  const geminiPath = path.join(__dirname, 'gemini-key.txt');
  if (fs.existsSync(geminiPath)) {
    const line = fs.readFileSync(geminiPath, 'utf8').split(/\r?\n/)
      .find((l) => l.trim().startsWith('GEMINI_API_KEY='));
    if (line) GEMINI_API_KEY = line.trim().slice('GEMINI_API_KEY='.length).trim();
  }
}
let GROQ_API_KEY = configValue('GROQ_API_KEY');
if (!GROQ_API_KEY) {
  const groqPath = path.join(__dirname, 'groq-key.txt');
  if (fs.existsSync(groqPath)) {
    const line = fs.readFileSync(groqPath, 'utf8').split(/\r?\n/)
      .find((l) => l.trim().startsWith('GROQ_API_KEY='));
    if (line) GROQ_API_KEY = line.trim().slice('GROQ_API_KEY='.length).trim();
  }
}
if (!TOKEN) {
  console.error('[ERRO] Linha DISCORD_TOKEN= nao encontrada em bot-config.txt.');
  process.exit(1);
}

// Instancia unica: mata a anterior se houver (evita varios bots/prompts)
try {
  const lockPath = require('path').join(__dirname, 'golem.pid');
  if (fs.existsSync(lockPath)) {
    const pidAntigo = parseInt(fs.readFileSync(lockPath, 'utf8'), 10);
    if (pidAntigo && pidAntigo !== process.pid) { try { process.kill(pidAntigo); } catch (e) {} }
  }
  fs.writeFileSync(lockPath, String(process.pid));
} catch (e) {}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildPresences, // v74: status da galera (precisa ligar no Developer Portal; sem isso, login cai pro fallback sem presencas)
  ],
});
let presencasAtivas = true; // vira false se o portal nao tiver Presence Intent

// MODO: completo (padrao, PC) | nuvem (servidor 24h, sem musica/cortes) | pc (so musica/cortes)
const MODO = (process.env.MODO || 'completo').toLowerCase();
const SO_NUVEM = MODO === 'nuvem';
const SO_PC = MODO === 'pc';

// ===== v67: versao, atualizacao com aviso e revezamento entre PCs =====
const VERSAO_ATUAL = 117;
// TROCAR se o repositorio mudar: manifesto publico {versao, url, notas, sha256?}
// v83: sha256 opcional no manifesto; se vier, o codigo baixado e conferido.
const URL_ATUALIZACAO = process.env.GOLEM_URL_ATUALIZACAO || 'https://raw.githubusercontent.com/Phadc5/golem-bot/main/versao.json';
const NOME_PC = require('os').hostname();
let instanciaAtiva = false; // so vira true apos a trava de revezamento liberar
let canalControle = null;
let msgHeartbeat = null;
let atualizacaoAvisada = 0; // ultima versao ja avisada no Discord (1x por versao)
let checandoAtualizacao = false;
let atualizacaoPendente = 0; // v71: versao mais nova conhecida (manifesto/heartbeat/estado)
let tentativasAtualizacao = {}; // v83: tentativas por versao (anti-loop com cooldown, nunca trava pra sempre)
let ultimaTentativaAtualizacao = {}; // v83: quando foi a ultima tentativa por versao
let falhasAtualizacao = 0; // v71: falhas seguidas p/ backoff
let timerRetryAtualizacao = null;
let gateDesatualizado = false; // v71: reserva forcada por versao maior em outro PC
// v68: sincronizacao de estado entre PCs (XP/fila/meme/promo/cortes)
let msgEstado = null;
let ultimoSyncEstado = 0;
let syncEstadoTimer = null;
let syncEstadoIntervalo = null;
let publicandoEstado = false;
let ultimoMemeAtual = ''; // espelho em memoria do ultimo-meme.txt (pra mescla)
let ultimoHashEstado = ''; // v69: nao republica estado igual
let jaAnunciouPrincipal = false;
let assumiuPrincipalEm = 0; // v80: pedido de comando so vale se mais novo que isto
let pediuComandoAoLigar = false; // v81: ligou, pediu o comando e ainda e reserva
let ultimoPedidoComandoEm = 0; // v81: re-pede a cada 90s ate assumir
let erroAtualizacaoLogado = false; // v69: falha de manifesto loga 1x e recua
let ultimaChecagemAtualizacao = 0;

// Uma sessao por servidor: { connection, player, queue, current, textChannel, ytdlp, ffmpeg, advancing }
const sessions = new Map();
// --- Visual: cartoes coloridos (embeds) em vez de texto seco ---
// Tema vermelho Golem_Sinistro #DC2626 em todos os embeds/containers
const COR_GOLEM = 0xdc2626; // vermelho Golem_Sinistro (tema de tudo)
const COR = { golem: COR_GOLEM, musica: COR_GOLEM, fila: COR_GOLEM, ok: COR_GOLEM, aviso: COR_GOLEM, erro: COR_GOLEM, regras: COR_GOLEM, promo: COR_GOLEM, anuncios: COR_GOLEM, boasVindas: COR_GOLEM, impulsos: COR_GOLEM, nitro: COR_GOLEM, duo: COR_GOLEM, aniversario: COR_GOLEM, sugestao: COR_GOLEM, status: COR_GOLEM, live: COR_GOLEM, nivel: COR_GOLEM, comunidade: COR_GOLEM, suporte: COR_GOLEM };
function thumbYouTube(url) {
  const m = String(url || '').match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{6,})/);
  return m ? 'https://i.ytimg.com/vi/' + m[1] + '/hqdefault.jpg' : null;
}
function embedMusica(track, titulo, session) {
  // v83 final (senhor): foto GRANDE (imagem do embed, nao thumbnail
  // pequeno) e nome da musica em destaque (titulo grande/negrito).
  const linhas = ['## **' + String(track.title || '').slice(0, 240) + '**'];
  if (session) {
    const pos = posicaoAtualSegundos(session);
    linhas.push('⏱️ ' + formatarTempo(pos) + ' ' + barraProgresso(pos, track.duration) +
      ' ' + (track.duration ? formatarTempo(track.duration) : '--:--') + ' • ' + textoVolume(session));
    const seguinte = session.queue && session.queue[0];
    linhas.push('Pedido por **' + (track.pedidoPorNome || (track.automatica ? 'Automático' : 'Golem')) + '**' +
      (seguinte ? ' • A seguir: **' + String(seguinte.title || '').slice(0, 80) + '**' : ''));
    linhas.push('Clique no ➕ para guardar esta música na sua lista');
    if (typeof extraLigado !== 'function' || extraLigado('termometroPainel')) {
      const pessoas = session.voiceChannelId && session.guildRef &&
        session.guildRef.channels.cache.get(session.voiceChannelId);
      const qtdPessoas = pessoas && pessoas.members
        ? [...pessoas.members.values()].filter((m) => !m.user.bot).length : 0;
      const energia = energiaCanal({ pessoasVoz: qtdPessoas,
        tocadasRecentes: (session.historico || []).length,
        tamanhoFila: (session.queue || []).length,
        pedidosRecentes: (session.queue || []).length });
      linhas.push(termometroPainel(energia.pontos, qtdPessoas));
    }
    const extras = [];
    if (session.repeticao && session.repeticao !== 'off') extras.push('🔁 Repetir: ' + (session.repeticao === 'musica' ? 'esta música' : 'a fila'));
    if (session.modoLive) extras.push('🔴 Modo live ligado');
    if (session.pedidoVoz) extras.push('🎙️ Pedido por voz ligado — fala "Golem, toca..."');
    if (session.modoShow) extras.push('🎙️ MODO SHOW — fila por votação da galera');
    if (extras.length) linhas.push(extras.join(' • '));
  }
  const e = new EmbedBuilder().setColor(COR.musica)
    .setTitle(titulo || (session && session.modoShow ? '🎙️ MODO SHOW — Tocando agora' : '🎵 Tocando agora'))
    .setDescription(linhas.join('\n'))
    .setFooter({ text: 'Golem • Servidor de Live • criado por Pedrão_PH' });
  const t = track.thumbnail || thumbYouTube(track.url);
  if (t) e.setImage(t); // foto grande
  if (track.url && /^https?:\/\//.test(track.url)) e.setURL(track.url);
  return e;
}
function embedSimples(cor, titulo, descricao) {
  const e = new EmbedBuilder().setColor(COR_GOLEM).setTitle(titulo).setFooter({ text: 'Golem • Servidor de Live' });
  if (descricao) e.setDescription(descricao);
  return e;
}

const MAX_PLAYLIST = 500;

// Link colado sem comando (pedido do senhor): no #pedir-musica, jogar so o
// link ja toca. Playlist entra inteira; musica sozinha entra uma. Fora do
// canal de musica nao cata nada (nao vira spam nos outros canais).
function classificarLinkMusica(urlBruta) {
  let u = String(urlBruta || '').trim().replace(/^[<(\[]+/, '').replace(/[>)\].,;!?]+$/, '');
  const uriSpotify = u.match(/^spotify:(playlist|album|track):([A-Za-z0-9]+)$/i);
  if (uriSpotify) {
    return { url: 'https://open.spotify.com/' + uriSpotify[1].toLowerCase() + '/' + uriSpotify[2],
      tipo: uriSpotify[1].toLowerCase() === 'track' ? 'musica' : 'playlist', fonte: 'spotify' };
  }
  let parsed;
  try { parsed = new URL(u); } catch (e) { return null; }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const caminho = parsed.pathname || '/';
  if (host === 'open.spotify.com') {
    const m = caminho.match(/^\/(?:intl-[a-z-]+\/)?(playlist|album|track)\/([A-Za-z0-9]+)/i);
    if (!m) return null;
    return { url: u, tipo: m[1].toLowerCase() === 'track' ? 'musica' : 'playlist', fonte: 'spotify' };
  }
  if (host === 'youtu.be') {
    if (parsed.searchParams.get('list')) return { url: u, tipo: 'playlist', fonte: 'youtube' };
    if (/^\/[A-Za-z0-9_-]{6,}/.test(caminho)) return { url: u, tipo: 'musica', fonte: 'youtube' };
    return null;
  }
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' ||
      host === 'youtube-nocookie.com') {
    if (/^\/playlist\/?$/i.test(caminho) || parsed.searchParams.get('list')) {
      return { url: u, tipo: 'playlist', fonte: 'youtube' };
    }
    if (/^\/watch\/?$/i.test(caminho) && parsed.searchParams.get('v')) {
      return { url: u, tipo: 'musica', fonte: 'youtube' };
    }
    if (/^\/(shorts|live|embed)\/[A-Za-z0-9_-]{6,}/i.test(caminho)) {
      return { url: u, tipo: 'musica', fonte: 'youtube' };
    }
  }
  return null;
}
function extrairLinkMusica(texto) {
  const t = String(texto || '');
  const uri = t.match(/spotify:(?:playlist|album|track):[A-Za-z0-9]+/i);
  if (uri) return classificarLinkMusica(uri[0]);
  for (const m of t.matchAll(/https?:\/\/[^\s<>()\[\]]+/gi)) {
    const achado = classificarLinkMusica(m[0]);
    if (achado) return achado;
  }
  return null;
}
function ehCanalPedirMusicaNome(nome) {
  return /(^|-)pedir-musica($|-)/.test(nomeLimpoCanal(nome || ''));
}

// Trava anti-spam de aviso (pedido do senhor): reinicio pelo vigia de arquivo
// nao anuncia "online/assumiu" nem "atualizando" de novo. Registro em arquivo
// sobrevive ao reinicio (a trava antiga era so em memoria e zerava a cada
// processo novo, por isso o aviso aparecia um monte de vezes).
const avisosOnlinePath = path.join(__dirname, 'avisos-online.json');
function lerRegistroAvisos() {
  try { return JSON.parse(fs.readFileSync(avisosOnlinePath, 'utf8')) || {}; } catch (e) { return {}; }
}
function gravarRegistroAvisos(reg) {
  try { fs.writeFileSync(avisosOnlinePath, JSON.stringify(reg || {})); } catch (e) {}
}
function decidirAvisoOnline(registro, agora, motivo, versao) {
  const reg = registro || {};
  const ultimo = Number(reg.onlineEm) || 0;
  if (!ultimo) return true;
  const idade = agora - ultimo;
  if (Number(reg.onlineVersao) !== Number(versao) && idade > 5 * 60 * 1000) return true;
  // Queda/volta de verdade (outro PC sumiu): avisa, mas no maximo 1x/10min.
  if (/sumiu|principal sumiu/i.test(String(motivo || ''))) return idade > 10 * 60 * 1000;
  // Reinicio comum/atualizacao pelo vigia: so 1x a cada 30min.
  return idade > 30 * 60 * 1000;
}
function decidirAvisoAtualizacao(registro, versaoNova) {
  return Number((registro || {}).atualizacaoVersao) !== Number(versaoNova);
}

// v90 velocidade: cache de busca/resolucao (pedir a mesma musica de novo
// nao espera o yt-dlp de novo) + registro de tempos reais em tempos.log.
const cacheBusca = new Map(); // chave -> { ts, tracks }
const CACHE_BUSCA_MS = 30 * 60 * 1000;
function temposLog(linha) {
  try {
    const arq = path.join(__dirname, 'tempos.log');
    try {
      if (fs.existsSync(arq) && fs.statSync(arq).size > 512 * 1024) {
        fs.renameSync(arq, path.join(__dirname, 'tempos-velho.log'));
      }
    } catch (_) {}
    fs.appendFileSync(arq, '[' + new Date().toISOString() + '] ' +
      String(linha).replace(/\s+/g, ' ').slice(0, 300) + '\n');
  } catch (_) {}
}
// v112 velocidade: yt-dlp novo resolve o desafio JS (n-sig) com runtime
// externo; sem ele a extracao levava 8-13s no PC do senhor (tempos.log:
// busca 8,5-10,6s, preload 8-13s). O bot ja roda em Node: empresta o
// runtime dele pro yt-dlp. Versao velha nao conhece a opcao: detecta 1x.
let argsYtDlpRapidoCache = null;
function argsYtDlpRapido() {
  if (argsYtDlpRapidoCache) return argsYtDlpRapidoCache;
  let extras = [];
  try {
    const v = spawnSync('yt-dlp', ['--version'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const versao = String((v && v.stdout) || '').trim();
    temposLog('yt-dlp versao ' + (versao || 'desconhecida'));
    const m = versao.match(/^(\d{4})\.(\d{2})/);
    if (m && (Number(m[1]) > 2025 || (Number(m[1]) === 2025 && Number(m[2]) >= 9))) {
      extras = ['--js-runtimes', 'node:' + process.execPath, '--force-ipv4']; // v117: IPv6 morto custa segundos por chamada
    }
  } catch (_) {}
  argsYtDlpRapidoCache = extras;
  return extras;
}
function runYtDlpJson(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const proc = spawn('yt-dlp', [...argsYtDlpRapido(), ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error('yt-dlp demorou demais para responder.'));
    }, timeoutMs || 60000);
    proc.stdout.on('data', (d) => { out += d.toString(); });
    proc.stderr.on('data', (d) => { err += d.toString(); });
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        return reject(new Error(err.trim().split('\n').pop() || ('yt-dlp saiu com codigo ' + code)));
      }
      try {
        resolve(JSON.parse(out));
      } catch (e) {
        reject(new Error('Nao consegui ler a resposta do yt-dlp.'));
      }
    });
  });
}


// Usa o Gemini (camada gratuita) para entender pedidos vagos:
// "aquela musica do inicio do Homem de Ferro" -> ["AC/DC - Back in Black"]
const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
async function interpretWithGemini(query) {
  if (!GEMINI_API_KEY) return null;
  const prompt =
    'Voce ajuda um bot de musica do Discord. O usuario pediu: "' + query + '".\n' +
    'Identifique a(s) musica(s) que ele quer ouvir. Pode ser descricao vaga, cena de filme, ' +
    'trecho de letra, clima ou genero.\n' +
    'Responda SOMENTE com um JSON no formato ["Artista - Titulo"], sem texto extra.\n' +
    'Se for uma musica especifica, retorne 1 item. Se for um clima/genero, retorne ate 5 musicas conhecidas que combinem.\n' +
    'Se ja for nome de artista/musica claro, retorne ele mesmo no formato "Artista - Titulo".';
  for (const model of GEMINI_MODELS) {
    try {
      const resp = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
          signal: AbortSignal.timeout(10000),
        }
      );
      if (!resp.ok) {
        console.error('[GEMINI] ' + model + ' respondeu ' + resp.status);
        continue;
      }
      const data = await resp.json();
      const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('') || '';
      const match = text.match(/\[[\s\S]*\]/);
      if (!match) continue;
      const list = JSON.parse(match[0]).filter((x) => typeof x === 'string' && x.trim());
      if (list.length) return list.slice(0, 5);
    } catch (err) {
      console.error('[GEMINI] Falha com ' + model + ':', err.message);
    }
  }
  return null;
}

// Transforma o pedido (link, playlist ou nome) numa lista de faixas { title, url }
// Playlist INTEIRA: link watch?v=...&list=..., music.youtube, youtu.be?list=
// e playlist do Spotify entram todas (ate MAX_PLAYLIST), sem repetir.
// [v112-busca-rapida-inicio]
// v112: le a pagina de resultados do YouTube e extrai os primeiros
// videos (id/titulo/duracao) sem extracao completa do yt-dlp.
function parseResultadosBuscaYouTube(html, limite) {
  const texto = String(html || '');
  const saida = [];
  const vistos = new Set();
  const partes = texto.split('"videoRenderer":{');
  for (let i = 1; i < partes.length && saida.length < (limite || 5); i++) {
    const trecho = partes[i].slice(0, 4000);
    const id = (trecho.match(/"videoId":"([\w-]{11})"/) || [])[1];
    if (!id || vistos.has(id)) continue;
    const tituloBruto = (trecho.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/) || [])[1];
    if (!tituloBruto) continue;
    let titulo = tituloBruto;
    try { titulo = JSON.parse('"' + tituloBruto + '"'); } catch (_) {}
    const durTxt = (trecho.match(/"lengthText":\{[\s\S]{0,300}?"simpleText":"([\d:]+)"/) || [])[1] || '';
    let duration = null;
    if (durTxt) {
      duration = durTxt.split(':').reduce((acc, x) => acc * 60 + (Number(x) || 0), 0) || null;
    }
    vistos.add(id);
    saida.push({ title: titulo, url: 'https://www.youtube.com/watch?v=' + id,
      duration, thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg' });
  }
  return saida;
}
async function buscarRapidaYouTube(search) {
  const t0 = Date.now();
  try {
    const resp = await fetch('https://www.youtube.com/results?search_query=' +
      encodeURIComponent(search) + '&hl=pt-BR&gl=BR', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        'Accept-Language': 'pt-BR,pt;q=0.9',
      },
      signal: AbortSignal.timeout(3500),
    });
    if (!resp.ok) return null;
    const html = await resp.text();
    const achados = parseResultadosBuscaYouTube(html, 5);
    if (!achados.length) return null;
    // Prefere faixa normal (<=20min) entre as primeiras; compilacao
    // longa so se for a unica opcao (pedido de modao/1 hora continua).
    const escolhida = achados.find((t) => !t.duration || t.duration <= 1200) || achados[0];
    temposLog('busca-rapida "' + String(search).slice(0, 60) + '" ' + (Date.now() - t0) + 'ms');
    return escolhida;
  } catch (_) {
    return null; // bloqueou/demorou: quem chama cai pro yt-dlp
  }
}
// [v112-busca-rapida-fim]
async function resolveTracksSemCache(query, opcoes) {
  const texto = String(query || '').trim();
  const linkNaFrase = texto.match(/https?:\/\/\S+/i);
  let q = linkNaFrase ? linkNaFrase[0].replace(/[)>.,]+$/, '') : texto;
  const uriSpotify = q.match(/^spotify:(playlist|album|track):([A-Za-z0-9]+)$/i);
  if (uriSpotify) q = 'https://open.spotify.com/' + uriSpotify[1].toLowerCase() + '/' + uriSpotify[2];
  const isUrl = /^https?:\/\//i.test(q);

  // Spotify (playlist/album/musica): o yt-dlp le os titulos; cada faixa toca
  // buscando no YouTube na hora (ytsearch1), sem precisar baixar nada antes.
  if (isUrl && /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album|track)\//i.test(q)) {
    const data = await runYtDlpJson([
      '--flat-playlist', '--dump-single-json', '--no-warnings',
      '--playlist-end', String(MAX_PLAYLIST), q,
    ], 120000);
    const entries = (data.entries && data.entries.length ? data.entries : [data]).filter(Boolean);
    const tracks = [];
    const vistos = new Set();
    for (const e of entries) {
      const artista = e.artist || e.uploader || e.channel || (e.artists && e.artists[0]) || '';
      const titulo = (artista ? artista + ' - ' : '') + (e.title || e.track || 'Sem titulo');
      const chave = titulo.toLowerCase();
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      tracks.push({ title: titulo, url: 'ytsearch1:' + titulo + ' official audio', duration: Number(e.duration) || null, thumbnail: e.thumbnail || null });
    }
    if (!tracks.length) throw new Error('A playlist do Spotify veio vazia ou nao consegui ler ela.');
    return tracks;
  }

  const listMatch = q.match(/[?&]list=([A-Za-z0-9_-]+)/) ||
    (/^(PL|UU|OL|RD|LL)[A-Za-z0-9_-]{10,}$/.test(q) ? [q, q] : null);
  if (listMatch) {
    const listId = listMatch[1];
    const canonica = 'https://www.youtube.com/playlist?list=' + listId;
    const lerPlaylist = async (url) => {
      const data = await runYtDlpJson([
        '--flat-playlist', '--dump-single-json', '--no-warnings',
        '--playlist-end', String(MAX_PLAYLIST), url,
      ], 180000);
      const tracks = [];
      const vistos = new Set();
      for (const e of (data.entries || [])) {
        if (!e || !e.id || vistos.has(e.id)) continue;
        if (/^(\[private video\]|\[deleted video\]|private video|deleted video)$/i.test(e.title || '')) continue;
        vistos.add(e.id);
        tracks.push({ title: e.title || 'Sem titulo', url: 'https://www.youtube.com/watch?v=' + e.id, duration: Number(e.duration) || null, thumbnail: e.thumbnail || thumbYouTube('https://www.youtube.com/watch?v=' + e.id) });
      }
      return tracks;
    };
    let tracks = await lerPlaylist(canonica).catch(() => []);
    // Mix (RD...) e alguns links so abrem pelo endereco original: tenta ele
    if (tracks.length <= 1 && q !== canonica) {
      const peloOriginal = await lerPlaylist(q).catch(() => []);
      if (peloOriginal.length > tracks.length) tracks = peloOriginal;
    }
    if (!tracks.length) throw new Error('A playlist veio vazia ou nao consegui ler ela. Confere se ela e publica.');
    if (tracks.length === 1) {
      tracks.aviso = '⚠️ Essa playlist so deixou ler **1 musica** (mix/privada?). ' +
        'Pra entrar inteira, manda o link da playlist publica (youtube.com/playlist?list=...).';
    } else if (tracks.length >= MAX_PLAYLIST) {
      tracks.aviso = '⚠️ Playlist gigante: entraram as primeiras **' + MAX_PLAYLIST + '** musicas.';
    }
    return tracks;
  }

  if (isUrl) {
    const data = await runYtDlpJson([
      '--no-playlist',
      '--dump-single-json',
      '--no-warnings',
      q,
    ]);
    const entry = data.entries && data.entries.length ? data.entries[0] : data;
    if (!entry || (!entry.webpage_url && !entry.id)) {
      throw new Error('Nao achei nada para esse link.');
    }
    return [{
      title: entry.title || q,
      url: entry.webpage_url || 'https://www.youtube.com/watch?v=' + entry.id,
      duration: Number(entry.duration) || null,
      thumbnail: entry.thumbnail || thumbYouTube(entry.webpage_url || q),
    }];
  }

  // Pedido em texto: a IA interpreta, depois busca cada musica no YouTube.
  // v89: pedido por voz vem com semIA — a IA "interpretando" um nome ja
  // claro era uma das causas de tocar musica aleatoria que ninguem pediu.
  const buscarUm = async (search) => {
    // v112: pagina de resultados primeiro (~1s); yt-dlp so de reserva.
    // A busca pelo yt-dlp levava 8,5-10,6s (tempos.log 05:40-05:53Z) e
    // era o maior tempo percebido ao pedir musica nova.
    const rapida = await buscarRapidaYouTube(search).catch(() => null);
    if (rapida) return rapida;
    try {
      const data = await runYtDlpJson([
        '--no-playlist', '--dump-single-json', '--no-warnings',
        '--socket-timeout', '10', '--retries', '2',
        'ytsearch1:' + search,
      ], 30000);
      const entry = data.entries && data.entries.length ? data.entries[0] : data;
      if (entry && (entry.webpage_url || entry.id)) {
        return {
          title: entry.title || search,
          url: entry.webpage_url || 'https://www.youtube.com/watch?v=' + entry.id,
          duration: Number(entry.duration) || null,
          thumbnail: entry.thumbnail || thumbYouTube(entry.webpage_url || ''),
        };
      }
    } catch (err) {
      console.error('[BUSCA] Falhou para "' + search + '":', err.message);
    }
    return null;
  };
  // v90: busca direta e IA correm JUNTAS. Nome claro (resultado combina
  // com o pedido) toca sem esperar a IA; pedido vago usa a IA.
  const promessaIA = (opcoes && opcoes.semIA) ? Promise.resolve(null)
    : interpretWithGemini(q).catch(() => null);
  const direta = await buscarUm(q);
  if (direta && (typeof similaridadePedido !== 'function' ||
      similaridadePedido(q, direta.title) >= 0.5)) {
    return [direta];
  }
  const interpreted = await promessaIA;
  const searches = interpreted && interpreted.length ? interpreted : [q];
  if (interpreted) console.log('[GEMINI] Entendeu "' + q + '" como: ' + searches.join(' | '));
  if (!interpreted && direta) return [direta];
  const achadas = await Promise.all(searches.map(buscarUm)); // paralelo
  const tracks = achadas.filter(Boolean);
  if (!tracks.length && direta) tracks.push(direta);
  if (!tracks.length) throw new Error('Nao achei nada para esse pedido.');
  return tracks;
}
async function resolveTracks(query, opcoes) {
  const chave = normalizarFala(query) + '|' + ((opcoes && opcoes.semIA) ? 'semIA' : 'ia');
  const hit = cacheBusca.get(chave);
  if (hit && Date.now() - hit.ts < CACHE_BUSCA_MS) {
    temposLog('busca CACHE "' + String(query).slice(0, 60) + '" 0ms');
    return hit.tracks.map((t) => ({ ...t }));
  }
  const t0 = Date.now();
  const tracks = await resolveTracksSemCache(query, opcoes);
  temposLog('busca "' + String(query).slice(0, 60) + '" ' + (Date.now() - t0) + 'ms');
  if (cacheBusca.size > 300) cacheBusca.delete(cacheBusca.keys().next().value);
  cacheBusca.set(chave, { ts: Date.now(), tracks: tracks.map((t) => ({ ...t })) });
  return tracks;
}

// ===== v83: lista permanente de musicas guardadas, POR USUARIO =====
// Correcao do senhor: cada pessoa tem a SUA lista; musica que um guarda
// NAO aparece na lista do outro. O painel compartilhado fica igual, com
// a linha da lista no meio, antes do Menu do Golem: botoes
// "➕ Guardar link" (modal pra colar o link) e "📌 Minha lista".
// Clicar abre resposta EFEMERA (so quem clicou ve) com a lista dele,
// fotinha/nome certinhos (yt-dlp), Tocar e Remover — tudo so na lista
// de quem clicou. Persiste em lista-permanente.json por userId
// (sobrevive a reinicio) e sincroniza entre PCs pelo estado
// compartilhado (#golem-controle), mesclando por usuario com lapide
// (tombstone) pra item removido nao ressuscitar do outro PC.
// So o principal processa (trava de reserva barra no topo de
// tratarInteracao); reserva nao guarda/toca/remove nada.
// [v83-lista-core-inicio]
const listaPermanentePath = path.join(__dirname, 'lista-permanente.json');
const LISTA_PERMANENTE_MAX = 100; // por usuario
function idItemLista(url) {
  return crypto.createHash('sha1').update(String(url || '').trim().toLowerCase()).digest('hex').slice(0, 16);
}
function normalizarListaUsuario(dados) {
  const d = (dados && typeof dados === 'object') ? dados : {};
  const removidos = {};
  if (d.removidos && typeof d.removidos === 'object') {
    for (const [id, ts] of Object.entries(d.removidos)) {
      const n = Number(ts) || 0;
      if (id && n) removidos[String(id)] = n;
    }
  }
  const porId = new Map();
  for (const bruto of (Array.isArray(d.itens) ? d.itens : [])) {
    if (!bruto || !bruto.url) continue;
    const item = {
      id: String(bruto.id || idItemLista(bruto.url)),
      url: String(bruto.url),
      tocarUrl: bruto.tocarUrl ? String(bruto.tocarUrl) : String(bruto.url),
      titulo: String(bruto.titulo || bruto.title || bruto.url).slice(0, 200),
      thumbnail: bruto.thumbnail ? String(bruto.thumbnail) : null,
      tipo: bruto.tipo === 'playlist' ? 'playlist' : 'musica',
      fonte: bruto.fonte ? String(bruto.fonte) : '',
      guardadoPor: bruto.guardadoPor ? String(bruto.guardadoPor) : '',
      guardadoPorNome: bruto.guardadoPorNome ? String(bruto.guardadoPorNome) : '',
      criadoEm: Number(bruto.criadoEm) || 0,
      atualizadoEm: Number(bruto.atualizadoEm) || Number(bruto.criadoEm) || 0,
      vezesGuardada: Math.max(0, Number(bruto.vezesGuardada) || 0),
      vezesTocada: Math.max(0, Number(bruto.vezesTocada) || 0),
    };
    if (removidos[item.id] && removidos[item.id] >= item.atualizadoEm) continue;
    const atual = porId.get(item.id);
    if (!atual || item.atualizadoEm >= atual.atualizadoEm) porId.set(item.id, item);
  }
  return { itens: [...porId.values()].slice(0, LISTA_PERMANENTE_MAX),
           removidos, atualizadoEm: Number(d.atualizadoEm) || 0 };
}
function normalizarDadosLista(dados) {
  const d = (dados && typeof dados === 'object') ? dados : {};
  const usuarios = {};
  if (d.usuarios && typeof d.usuarios === 'object') {
    for (const [userId, lista] of Object.entries(d.usuarios)) {
      if (userId) usuarios[String(userId)] = normalizarListaUsuario(lista);
    }
  } else if (Array.isArray(d.itens)) {
    // Formato global antigo (rascunho): cada item vai pra lista de quem
    // guardou; sem dono conhecido, nao entra em lista nenhuma.
    for (const item of d.itens) {
      if (!item || !item.guardadoPor) continue;
      const uid = String(item.guardadoPor);
      if (!usuarios[uid]) usuarios[uid] = { itens: [], removidos: {}, atualizadoEm: 0 };
      usuarios[uid].itens.push(item);
    }
    for (const uid of Object.keys(usuarios)) usuarios[uid] = normalizarListaUsuario(usuarios[uid]);
  }
  return { usuarios, atualizadoEm: Number(d.atualizadoEm) || 0 };
}
function listaDoUsuario(dados, userId) {
  const d = normalizarDadosLista(dados);
  return d.usuarios[String(userId)] || { itens: [], removidos: {}, atualizadoEm: 0 };
}
function adicionarItemLista(dados, userId, itemBruto, agora) {
  const ts = Number(agora) || Date.now();
  const uid = String(userId || '');
  const d = normalizarDadosLista(dados);
  const url = String((itemBruto && itemBruto.url) || '').trim();
  if (!uid) return { ok: false, motivo: 'sem-usuario', dados: d };
  if (!url) return { ok: false, motivo: 'sem-link', dados: d };
  const lista = d.usuarios[uid] || { itens: [], removidos: {}, atualizadoEm: 0 };
  const id = idItemLista(url);
  const existente = lista.itens.find((i) => i.id === id);
  if (!existente && lista.itens.length >= LISTA_PERMANENTE_MAX) {
    return { ok: false, motivo: 'cheia', dados: d };
  }
  const item = {
    id, url,
    tocarUrl: String(itemBruto.tocarUrl || url),
    titulo: String(itemBruto.titulo || url).slice(0, 200),
    thumbnail: itemBruto.thumbnail ? String(itemBruto.thumbnail) : null,
    tipo: itemBruto.tipo === 'playlist' ? 'playlist' : 'musica',
    fonte: itemBruto.fonte ? String(itemBruto.fonte) : '',
    guardadoPor: uid,
    guardadoPorNome: String(itemBruto.guardadoPorNome || (existente && existente.guardadoPorNome) || ''),
    criadoEm: existente ? existente.criadoEm : ts,
    atualizadoEm: ts,
    vezesGuardada: (existente ? (Number(existente.vezesGuardada) || 0) : 0) + 1,
    vezesTocada: existente ? (Number(existente.vezesTocada) || 0) : 0,
  };
  delete lista.removidos[id]; // guardar de novo ressuscita de proposito
  lista.itens = [item, ...lista.itens.filter((i) => i.id !== id)];
  lista.atualizadoEm = ts;
  d.usuarios[uid] = lista;
  d.atualizadoEm = ts;
  return { ok: true, dados: d, item, jaExistia: !!existente };
}
function removerItemLista(dados, userId, id, agora) {
  const ts = Number(agora) || Date.now();
  const uid = String(userId || '');
  const d = normalizarDadosLista(dados);
  const lista = d.usuarios[uid];
  const item = lista ? (lista.itens.find((i) => i.id === String(id)) || null) : null;
  if (!item) return { ok: false, motivo: 'nao-achei', dados: d }; // lista de outro nao existe aqui
  lista.itens = lista.itens.filter((i) => i.id !== item.id);
  lista.removidos[item.id] = ts; // lapide: outro PC nao traz de volta
  lista.atualizadoEm = ts;
  d.atualizadoEm = ts;
  return { ok: true, dados: d, item };
}
function mesclarListaPermanente(local, remoto) {
  const a = normalizarDadosLista(local);
  const b = normalizarDadosLista(remoto);
  const usuarios = {};
  for (const uid of new Set([...Object.keys(a.usuarios), ...Object.keys(b.usuarios)])) {
    const la = a.usuarios[uid] || { itens: [], removidos: {}, atualizadoEm: 0 };
    const lb = b.usuarios[uid] || { itens: [], removidos: {}, atualizadoEm: 0 };
    const removidos = { ...la.removidos };
    for (const [id, ts] of Object.entries(lb.removidos)) {
      removidos[id] = Math.max(removidos[id] || 0, ts);
    }
    usuarios[uid] = normalizarListaUsuario({
      itens: [...la.itens, ...lb.itens], removidos,
      atualizadoEm: Math.max(la.atualizadoEm, lb.atualizadoEm),
    });
  }
  return { usuarios, atualizadoEm: Math.max(a.atualizadoEm, b.atualizadoEm) };
}
function carregarListaPermanente(caminho) {
  try { return normalizarDadosLista(JSON.parse(fs.readFileSync(caminho || listaPermanentePath, 'utf8'))); }
  catch (e) { return normalizarDadosLista(null); }
}
function salvarListaPermanenteArquivo(dados, caminho) {
  const alvo = caminho || listaPermanentePath;
  const temporario = alvo + '.tmp';
  fs.writeFileSync(temporario, JSON.stringify(normalizarDadosLista(dados), null, 2));
  fs.renameSync(temporario, alvo); // troca atomica: nao corrompe se cair no meio
}
// Preferida = a mais tocada/guardada da lista DA PESSOA (tocada pesa
// dobrado). Empate (ninguem tocou/guardou de novo): a guardada por ultimo.
function pontuacaoPreferida(item) {
  return (Number(item && item.vezesTocada) || 0) * 2 +
    (Number(item && item.vezesGuardada) || 0);
}
function ordenarPreferidas(itens) {
  return [...(itens || [])].sort((a, b) =>
    pontuacaoPreferida(b) - pontuacaoPreferida(a) ||
    (Number(b.atualizadoEm) || 0) - (Number(a.atualizadoEm) || 0) ||
    (Number(b.criadoEm) || 0) - (Number(a.criadoEm) || 0));
}
function musicaPreferida(itens) {
  const ordenadas = ordenarPreferidas(itens);
  return ordenadas.length ? ordenadas[0] : null;
}
function registrarTocadaLista(dados, userId, id, agora) {
  const ts = Number(agora) || Date.now();
  const d = normalizarDadosLista(dados);
  const lista = d.usuarios[String(userId || '')];
  const item = lista ? lista.itens.find((i) => i.id === String(id)) : null;
  if (!item) return { ok: false, dados: d };
  item.vezesTocada = (Number(item.vezesTocada) || 0) + 1;
  item.atualizadoEm = ts;
  lista.atualizadoEm = ts;
  d.atualizadoEm = ts;
  return { ok: true, dados: d, item };
}
// [v83-lista-core-fim]
let listaPermanenteDados = carregarListaPermanente();
const bloqueadasPath = path.join(__dirname, 'bloqueadas.json');
let bloqueadasDados = (() => {
  try { return normalizarBloqueadas(JSON.parse(fs.readFileSync(bloqueadasPath, 'utf8'))); }
  catch (_) { return normalizarBloqueadas(null); }
})();
function persistirBloqueadas() {
  bloqueadasDados = normalizarBloqueadas(bloqueadasDados);
  try { fs.writeFileSync(bloqueadasPath, JSON.stringify(bloqueadasDados, null, 2)); }
  catch (e) { console.error('[BLOQUEADAS] Nao consegui salvar:', e.message); }
  if (instanciaAtiva) agendarSyncEstado();
}
const historicoPedidosPath = path.join(__dirname, 'historico-pedidos.json');
let historicoPedidosDados = (() => {
  try { return normalizarHistoricoPedidos(JSON.parse(fs.readFileSync(historicoPedidosPath, 'utf8'))); }
  catch (_) { return normalizarHistoricoPedidos(null); }
})();
function persistirHistoricoPedidos() {
  historicoPedidosDados = normalizarHistoricoPedidos(historicoPedidosDados);
  try { fs.writeFileSync(historicoPedidosPath, JSON.stringify(historicoPedidosDados, null, 1)); }
  catch (e) { console.error('[HISTORICO] Nao consegui salvar:', e.message); }
  if (instanciaAtiva) agendarSyncEstado();
}
function registrarHistoricoFaixas(userId, nome, tracks) {
  if (!userId || !Array.isArray(tracks) || !tracks.length) return;
  let dados = historicoPedidosDados, mudou = false;
  for (const t of tracks.slice(0, 50)) {
    const r = registrarHistoricoPedido(dados, userId, nome,
      { url: t.url, title: t.title || t.titulo }, Date.now());
    if (r.ok) { dados = r.dados; mudou = true; }
  }
  if (mudou) { historicoPedidosDados = dados; persistirHistoricoPedidos(); }
}
// Semeia do que ja existe (lista permanente guardada) na primeira vez:
// o registro completo comeca agora e cresce a cada pedido, pra sempre.
if (!Object.keys(historicoPedidosDados.usuarios).length) {
  let dados = historicoPedidosDados, semeou = false;
  for (const [uid, lista] of Object.entries(listaPermanenteDados.usuarios || {})) {
    for (const item of lista.itens || []) {
      const vezes = Math.max(1, (Number(item.vezesGuardada) || 0) + (Number(item.vezesTocada) || 0));
      for (let i = 0; i < Math.min(vezes, 20); i++) {
        const r = registrarHistoricoPedido(dados, uid, item.guardadoPorNome || '',
          { url: item.tocarUrl || item.url, title: item.titulo },
          item.criadoEm || Date.now());
        if (r.ok) { dados = r.dados; semeou = true; }
      }
    }
  }
  if (semeou) { historicoPedidosDados = dados; persistirHistoricoPedidos(); }
}
const sessoesPath = path.join(__dirname, 'sessoes-noites.json');
let sessoesDados = (() => {
  try { return normalizarSessoes(JSON.parse(fs.readFileSync(sessoesPath, 'utf8'))); }
  catch (_) { return normalizarSessoes(null); }
})();
function persistirSessoes() {
  try { fs.writeFileSync(sessoesPath, JSON.stringify(sessoesDados)); } catch (_) {}
}
const recadosPath = path.join(__dirname, 'recados-musicais.json');
let recadosDados = (() => {
  try { return normalizarRecados(JSON.parse(fs.readFileSync(recadosPath, 'utf8'))); }
  catch (_) { return normalizarRecados(null); }
})();
function persistirRecados() {
  try { fs.writeFileSync(recadosPath, JSON.stringify(recadosDados)); } catch (_) {}
}
function persistirListaPermanente() {
  listaPermanenteDados = normalizarDadosLista(listaPermanenteDados);
  try { salvarListaPermanenteArquivo(listaPermanenteDados); }
  catch (e) { console.error('[LISTA] Nao consegui salvar lista-permanente.json:', e.message); }
  if (instanciaAtiva) agendarSyncEstado(); // sincroniza pro outro PC
}
function itensListaPermanente(userId) { // SO a lista de quem pediu
  return [...listaDoUsuario(listaPermanenteDados, userId).itens]
    .sort((x, y) => (y.criadoEm || 0) - (x.criadoEm || 0));
}
function itemGuardadoDoUsuario(userId, id) {
  return listaDoUsuario(listaPermanenteDados, userId).itens.find((i) => i.id === String(id)) || null;
}
// Titulo + fotinha certinhos via yt-dlp (mesmo resolvedor do bot).
async function resolverLinkGuardado(linkBruto) {
  const achado = extrairLinkMusica(linkBruto);
  if (!achado) throw new Error('Isso nao parece link de musica/playlist do YouTube ou Spotify, senhor.');
  const args = achado.tipo === 'playlist'
    ? ['--flat-playlist', '--dump-single-json', '--no-warnings', '--playlist-end', '1', achado.url]
    : ['--no-playlist', '--dump-single-json', '--no-warnings', achado.url];
  const data = await runYtDlpJson(args, 60000);
  const entry = (data.entries && data.entries.length) ? data.entries[0] : data;
  const artista = entry.artist || entry.uploader || entry.channel || (entry.artists && entry.artists[0]) || '';
  let titulo = achado.tipo === 'playlist'
    ? (data.title || entry.title || achado.url)
    : ((artista && achado.fonte === 'spotify' ? artista + ' - ' : '') + (entry.title || entry.track || achado.url));
  const thumbs = data.thumbnails || entry.thumbnails || [];
  const thumbnail = data.thumbnail || entry.thumbnail ||
    (thumbs.length ? thumbs[thumbs.length - 1].url : null) || thumbYouTube(achado.url);
  let tocarUrl = achado.url;
  if (achado.fonte === 'spotify' && achado.tipo === 'musica') {
    tocarUrl = 'ytsearch1:' + titulo + ' official audio'; // igual resolveTracks
  } else if (achado.tipo === 'musica' && entry.webpage_url) {
    tocarUrl = entry.webpage_url;
  }
  return { url: achado.url, tocarUrl, titulo: String(titulo).slice(0, 200),
           thumbnail: thumbnail || null, tipo: achado.tipo, fonte: achado.fonte };
}
// Barra pequena da lista no painel compartilhado (antes do Menu), igual
// as outras barras/botoes: um botao so. Clicar EXPANDE (resposta efemera,
// so quem clicou ve) com fotinha, nomes, Tocar, ➕ Guardar link e
// remover — nenhum item aparece no painel compartilhado.
function linhaListaPermanente() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mus_minha_lista').setLabel('Minha lista permanente').setEmoji('📌').setStyle(ButtonStyle.Secondary),
  );
}
function linhaGuardarLista() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mus_tocar_lista').setLabel('Tocar minha lista').setEmoji('▶️').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('mus_guardar').setLabel('Guardar link').setEmoji('➕').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('mus_minha_lista').setLabel('Minha lista').setEmoji('📌').setStyle(ButtonStyle.Secondary),
  );
}
function embedMinhaLista(userId) {
  const itens = itensListaPermanente(userId);
  const e = new EmbedBuilder().setColor(COR.musica)
    .setTitle('📌 Minha lista permanente (' + itens.length + ')')
    .setFooter({ text: 'So voce ve esta lista • fica guardada entre reinicios' });
  if (!itens.length) {
    e.setDescription('Sua lista ta vazia ainda. Clica em ➕ **Guardar link**, cola o link da musica ou playlist e ela fica guardada so pra voce.');
  } else {
    const linhas = itens.slice(0, 10).map((i) => '📌 **' + i.titulo.replace(/[|*_`~]/g, '').slice(0, 80) + '**' +
      (i.tipo === 'playlist' ? ' (playlist)' : ''));
    if (itens.length > 10) linhas.push('…e mais ' + (itens.length - 10) + ' no menu abaixo.');
    e.setDescription(linhas.join('\n'));
    const comFoto = itens.find((i) => i.thumbnail);
    if (comFoto) e.setThumbnail(comFoto.thumbnail);
  }
  return e;
}
function selectMinhaLista(userId) {
  const itens = itensListaPermanente(userId);
  const opcoes = itens.length
    ? itens.slice(0, 25).map((i) => ({
        label: i.titulo.replace(/[|*_`~]/g, '').slice(0, 100) || 'Sem titulo',
        value: i.id, emoji: '📌',
        description: (i.tipo === 'playlist' ? 'Playlist guardada' : 'Musica guardada').slice(0, 100),
      }))
    : [{ label: 'Sua lista ta vazia — clica em Guardar link', value: '__vazia', emoji: '➕',
         description: 'Cola um link e ele fica guardado so pra voce' }];
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId('mus_lista_permanente')
      .setPlaceholder('📌 Minha lista — escolhe uma pra tocar')
      .addOptions(opcoes));
}
function payloadMinhaLista(userId) {
  // Expansao da barra (efemera, so quem clicou ve): fotinha + nomes no
  // embed, select com a lista toda, Tocar/Remover direto nas 3 mais
  // recentes e ➕ Guardar link embaixo. Maximo 5 linhas do Discord.
  const itens = itensListaPermanente(userId);
  const components = [];
  if (itens.length) {
    components.push(selectMinhaLista(userId));
    itens.slice(0, 2).forEach((i) => components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mus_guardada_tocar:' + i.id)
        .setLabel(i.titulo.replace(/[|*_`~]/g, '').slice(0, 45) || 'Sem titulo')
        .setEmoji('▶️').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('mus_guardada_remover:' + i.id)
        .setLabel('Remover').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
    )));
  }
  components.push(linhaGuardarLista());
  return { embeds: [embedMinhaLista(userId)], components };
}
function payloadPreferidas(userId) {
  // Menu > Músicas preferidas: so quem clicou ve as proprias, da mais
  // tocada/guardada pra menos, com tocar direto nas 2 primeiras.
  const itens = ordenarPreferidas(itensListaPermanente(userId));
  const e = new EmbedBuilder().setColor(COR.musica)
    .setTitle('⭐ Minhas músicas preferidas (' + itens.length + ')')
    .setFooter({ text: 'So voce ve • preferida = a mais tocada/guardada da sua lista' });
  if (!itens.length) {
    e.setDescription('Sua lista ta vazia ainda. Guarda uma musica com o ➕ do painel ou falando \"Golem, guarda essa\", que ela vira sua preferida.');
  } else {
    e.setDescription(itens.slice(0, 10).map((i, n) =>
      (n === 0 ? '⭐ ' : '') + '**' + i.titulo.replace(/[|*_`~]/g, '').slice(0, 70) + '**' +
      ' — tocada ' + (Number(i.vezesTocada) || 0) + 'x, guardada ' +
      (Number(i.vezesGuardada) || 0) + 'x').join('\n'));
    const comFoto = itens.find((i) => i.thumbnail);
    if (comFoto) e.setThumbnail(comFoto.thumbnail);
  }
  const components = [];
  if (itens.length) {
    components.push(selectMinhaLista(userId));
    itens.slice(0, 2).forEach((i) => components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mus_guardada_tocar:' + i.id)
        .setLabel(i.titulo.replace(/[|*_`~]/g, '').slice(0, 45) || 'Sem titulo')
        .setEmoji('▶️').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('mus_guardada_remover:' + i.id)
        .setLabel('Remover').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
    )));
  }
  components.push(linhaGuardarLista());
  return { embeds: [e], components };
}
function embedItemGuardado(item) {
  const e = new EmbedBuilder().setColor(COR.musica)
    .setTitle('📌 ' + item.titulo.slice(0, 240))
    .setDescription((item.tipo === 'playlist' ? 'Playlist guardada na sua lista' : 'Musica guardada na sua lista') +
      '\n' + item.url)
    .setFooter({ text: 'Golem • Minha lista permanente (so voce ve)' });
  if (item.thumbnail) { e.setThumbnail(item.thumbnail); e.setImage(item.thumbnail); }
  return e;
}
function botoesItemGuardado(item) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mus_guardada_tocar:' + item.id).setLabel('Tocar').setEmoji('▶️').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('mus_guardada_remover:' + item.id).setLabel('Remover').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('mus_minha_lista').setLabel('Minha lista').setEmoji('📌').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('mus_guardar').setLabel('Guardar link').setEmoji('➕').setStyle(ButtonStyle.Primary),
  );
}
function modalGuardarLink() {
  return new ModalBuilder().setCustomId('mus_guardar_modal').setTitle('Guardar link na minha lista')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('link').setLabel('Link da musica ou playlist')
        .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(500)
        .setPlaceholder('Cola o link do YouTube ou Spotify aqui')));
}
// Tocar item guardado na hora, respeitando fila/sessao e a regra do dono
// da musica atual (igual mus_num_): se a atual e de outra pessoa, entra
// na frente da fila em vez de pular; senao toca ja e a atual volta depois.
async function tocarItemGuardado(interaction, item) {
  const reg = registrarTocadaLista(listaPermanenteDados, interaction.user.id, item.id, Date.now());
  if (reg.ok) { listaPermanenteDados = reg.dados; persistirListaPermanente(); }
  let session = sessions.get(interaction.guild.id);
  if (!session) {
    const voz = interaction.member && interaction.member.voice && interaction.member.voice.channel;
    if (!voz) return { ok: false, texto: 'Entra num canal de voz primeiro, senhor, que eu toco **' + item.titulo + '** na hora.' };
    session = await createSession(interaction.guild, voz, interaction.channel);
  }
  let tracks;
  if (item.tipo === 'playlist') {
    tracks = await resolveTracks(item.url);
  } else {
    tracks = [{ title: item.titulo, url: item.tocarUrl || item.url, thumbnail: item.thumbnail }];
  }
  tracks.forEach((t) => { t.pedidoPor = interaction.user.id; t.pedidoPorNome = interaction.user.username; });
  const chefe = ehChefe({ guild: interaction.guild, author: interaction.user, member: interaction.member });
  const podePular = !session.current || !session.current.pedidoPor ||
    session.current.pedidoPor === interaction.user.id || chefe;
  if (session.current && !podePular) {
    session.queue = [...tracks, ...session.queue];
    saveQueueState(interaction.guild.id);
    return { ok: true, texto: '⭐ **' + item.titulo + '** foi pra frente da fila e toca assim que a atual acabar (a atual e de **' + (session.current.pedidoPorNome || 'outra pessoa') + '**).' };
  }
  if (session.current) {
    session.queue = [...tracks, session.current, ...session.queue];
    saveQueueState(interaction.guild.id);
    session.trocaManual = true;
    session.player.stop();
    return { ok: true, texto: '▶️ Tocando agora: **' + item.titulo + '**. A anterior volta como proxima.' };
  }
  session.queue = [...tracks, ...session.queue];
  saveQueueState(interaction.guild.id);
  playNext(interaction.guild.id);
  return { ok: true, texto: '▶️ Tocando: **' + item.titulo + '**' };
}



async function tocarListaInteira(interaction) {
  const itens = itensListaPermanente(interaction.user.id); // so a dele
  if (!itens.length) return { ok: false, texto: 'Sua lista permanente ta vazia, senhor. Guarda um link primeiro.' };
  let session = sessions.get(interaction.guild.id);
  if (!session) {
    const voz = interaction.member && interaction.member.voice && interaction.member.voice.channel;
    if (!voz) return { ok: false, texto: 'Entra num canal de voz primeiro, senhor, que eu toco sua lista inteira.' };
    session = await createSession(interaction.guild, voz, interaction.channel);
  }
  const tracks = [];
  for (const item of itens) {
    if (item.tipo === 'playlist') {
      try { tracks.push(...await resolveTracks(item.url)); } catch (_) {}
    } else {
      tracks.push({ title: item.titulo, url: item.tocarUrl || item.url, thumbnail: item.thumbnail });
    }
    if (tracks.length >= MAX_PLAYLIST) break;
  }
  if (!tracks.length) return { ok: false, texto: 'Nao consegui ler nenhuma musica da sua lista agora.' };
  tracks.forEach((t) => { t.pedidoPor = interaction.user.id; t.pedidoPorNome = interaction.user.username; });
  registrarPedido(interaction.user.id, interaction.user.username, tracks);
  const chefe = ehChefe({ guild: interaction.guild, author: interaction.user, member: interaction.member });
  const podePular = !session.current || !session.current.pedidoPor ||
    session.current.pedidoPor === interaction.user.id || chefe;
  if (session.current && !podePular) {
    session.queue = [...tracks, ...session.queue];
    saveQueueState(interaction.guild.id);
    return { ok: true, texto: '▶️ Sua lista (' + tracks.length + ' musica(s)) entrou na frente da fila e toca assim que a atual acabar.' };
  }
  if (session.current) {
    session.queue = [...tracks, session.current, ...session.queue];
    saveQueueState(interaction.guild.id);
    session.trocaManual = true;
    session.player.stop();
    return { ok: true, texto: '▶️ Tocando sua lista inteira (' + tracks.length + ' musica(s)). A anterior volta depois.' };
  }
  session.queue = [...tracks, ...session.queue];
  saveQueueState(interaction.guild.id);
  playNext(interaction.guild.id);
  return { ok: true, texto: '▶️ Tocando sua lista inteira (' + tracks.length + ' musica(s)).' };
}

// ===== v83 final: compacto/pratico (senhor) =====
// Repetir, embaralhar, anterior, +-10s, letra, votar pra pular, parecida,
// historico, salvar fila, modo live, ranking de pedidos e pedido por voz.
// [v83-final-core-inicio]
function formatarTempo(seg) {
  const n = Math.max(0, Math.floor(Number(seg) || 0));
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}
function barraProgresso(atual, total) {
  const casas = 12;
  if (!total || !isFinite(total) || total <= 0) return '▬'.repeat(casas);
  const pos = Math.max(0, Math.min(casas, Math.round((Number(atual) || 0) / total * casas)));
  return '▬'.repeat(pos) + '●' + '▭'.repeat(casas - pos);
}
function posicaoAtualSegundos(session) {
  if (!session || !session.current) return 0;
  return Math.max(0, Math.floor((session.currentOffset || 0) +
    (session.currentStart && !session.pausado ? (Date.now() - session.currentStart) / 1000 : 0)));
}
function proximoRepetir(modo) {
  return modo === 'off' || !modo ? 'musica' : (modo === 'musica' ? 'fila' : 'off');
}
function embaralharArray(arr, rand) {
  const a = [...(arr || [])];
  const r = typeof rand === 'function' ? rand : Math.random;
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function votosNecessarios(humanos) {
  const n = Math.max(1, Math.floor(Number(humanos) || 1));
  return Math.floor(n / 2) + 1; // passando da metade
}
function adicionarHistorico(lista, track, agora) {
  if (!track || !track.title) return [...(lista || [])];
  const item = { title: String(track.title).slice(0, 200), url: String(track.url || ''),
    duration: Number(track.duration) || null, thumbnail: track.thumbnail || null,
    pedidoPor: track.pedidoPor || null, pedidoPorNome: track.pedidoPorNome || null,
    tocadaEm: Number(agora) || Date.now() };
  const resto = (lista || []).filter((i) => i && i.url !== item.url);
  return [item, ...resto].slice(0, 30);
}
function registrarPedidoRanking(dados, userId, nome, agora) {
  const ts = Number(agora) || Date.now();
  const corte = ts - 7 * 24 * 60 * 60 * 1000;
  const d = (dados && typeof dados === 'object') ? dados : {};
  const pedidos = (Array.isArray(d.pedidos) ? d.pedidos : []).filter((x) => x && Number(x.ts) >= corte);
  if (userId) pedidos.push({ userId: String(userId), nome: String(nome || ''), ts });
  return { pedidos: pedidos.slice(-2000), atualizadoEm: ts };
}
function rankingPedidos(dados, agora) {
  const ts = Number(agora) || Date.now();
  const corte = ts - 7 * 24 * 60 * 60 * 1000;
  const por = new Map();
  for (const x of ((dados && dados.pedidos) || [])) {
    if (!x || Number(x.ts) < corte) continue;
    const atual = por.get(String(x.userId)) || { userId: String(x.userId), nome: x.nome || '', total: 0 };
    atual.total++; if (x.nome) atual.nome = x.nome;
    por.set(String(x.userId), atual);
  }
  return [...por.values()].sort((a, b) => b.total - a.total).slice(0, 10);
}
function limparTituloBusca(titulo) {
  return String(titulo || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(official|audio|video|lyrics?|clipe|hd|4k)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 120);
}
function consultaParecida(titulo) {
  const limpo = limparTituloBusca(titulo);
  return limpo ? limpo + ' musica parecida official audio' : '';
}
function itensSalvarFila(session) {
  const faixas = [];
  if (session && session.current) faixas.push(session.current);
  for (const t of ((session && session.queue) || [])) faixas.push(t);
  const vistos = new Set(); const itens = [];
  for (const t of faixas) {
    if (!t || !t.title) continue;
    const url = /^https?:\/\//.test(t.url || '') ? t.url : 'busca:' + limparTituloBusca(t.title);
    if (vistos.has(url)) continue;
    vistos.add(url);
    itens.push({ url, tocarUrl: t.url || url, titulo: String(t.title).slice(0, 200),
      thumbnail: t.thumbnail || null, tipo: 'musica', fonte: '' });
  }
  return itens;
}
function normalizarFala(texto) {
  return String(texto || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
// Pedido por voz FLEXIVEL (v87, ordem do senhor): reconhece o comando
// falado de todo jeito — sinonimo, frase no meio, "por favor", "ai",
// "pra mim" — nao so a frase exata. SO age com a palavra "golem" (ou o
// que o reconhecedor ouviu parecido); resto da conversa ignora. Quando
// nenhuma regra casa, quem chama tenta a IA gratuita (Groq/Gemini) como
// reserva pra interpretar a intencao (interpretarComandoVozIA).
const VERBOS_TOCAR_VOZ = '(?:toca|tocar|toque|play|bota|botar|coloca|colocar|poe|por|solta|soltar|manda|mete|quero ouvir|quero escutar|quero|ouvir|escutar)';
function limparPedidoVoz(pedido) {
  return String(pedido || '')
    .replace(/\b(por favor|pra mim|para mim|ai|aqui|agora|logo|de novo|novamente)\b/g, ' ')
    .replace(/\s+/g, ' ').trim()
    .replace(/\ba ?cdc\b/g, 'AC/DC').replace(/\bac ?dc\b/g, 'AC/DC').replace(/\bcdc\b/g, 'AC/DC');
}
// v90 (regra do senhor): SO executa com a palavra de chamada "Golem"
// (ou ouvido parecido) ATIVANDO o comando. Sem "Golem", ignora tudo —
// "proxima" solto na conversa NAO pula. E mencao no meio de frase longa
// (conversa, letra da musica, alguem falando DO Golem) tambem nao ativa:
// a chamada tem que vir no comeco (no maximo 3 palavrinhas antes, tipo
// "ei golem...") e o comando logo depois dela.
// v99 (log ao vivo): o reconhecedor cola palavras e troca sons —
// "GOLING, TORCAPANDO!", "GOLEM, Botapanda!", "golem, tocar, pao, da"
// nao viravam comando. Corrige o ouvido torto ANTES de interpretar,
// sem inventar pedido: so descola verbo conhecido e conserta o que
// ja foi ouvido de verdade no canal.
function corrigirTranscricaoVoz(texto) {
  let t = normalizarFala(texto);
  t = t.replace(/\b(torca|toca|bota|coloca|poe|manda)(pando|panda)\b/g, 'toca panda')
    .replace(/\bpao da\b/g, 'panda').replace(/\bpan da\b/g, 'panda')
    .replace(/\bpando\b/g, 'panda').replace(/\balpanda\b/g, 'a panda');
  // verbo colado no pedido: "botapanda" -> "bota panda" (sem quebrar
  // "tocando/botando/colocando", que sao conversa)
  t = t.replace(/\b(toca|bota|coloca|manda)([a-z]{4,})\b/g, (todo, verbo, resto) =>
    /^(ndo|ndo ai|r|ra|ram)$/.test(resto) ? todo : verbo + ' ' + resto);
  return t.replace(/\s+/g, ' ').trim();
}
const CHAMADA_VOZ_RE = /\b(golem|golan|golin|gollen|go lem|golens|gomal|golemn|golim|gorling|gorlin|goling|golling|gulem|gola|golen|golenn|gollum)\b\s*(.*)$/; // v108: 'Gola, hein, toca...' do dono nao casava
function temPalavraChamada(texto) {
  const t = corrigirTranscricaoVoz(texto);
  const m = t.match(CHAMADA_VOZ_RE);
  if (!m) return null;
  const antes = t.slice(0, m.index).trim();
  // v99: antes da chamada so enchimento de quem esta chamando ("ei
  // golem", "bora golem"). "tenta falar golem, toca..." (instruindo
  // outra pessoa, ouvido ao vivo) NAO e comando pra ele.
  const enchimento = new Set(['ei','o','a','ai','ae','opa','salve','mano','cara','velho','senhor','entao','olha','escuta','bora','vai','anda','fala','por','favor']);
  if (antes && antes.split(' ').some((w) => !enchimento.has(w))) return null;
  const resto = (m[2] || '').trim();
  if (!resto) return null;
  if (resto.split(' ').length > 20) return null; // narracao longa nao e comando
  return { resto };
}
// v99: a fala do dono vem picotada pelas pausas ("Golem" num pedaco,
// "tocar, Loki" no outro — ouvido ao vivo e ignorado). Quem chamou
// "Golem" ha poucos segundos continua falando COM ele: o pedaco
// seguinte curto da MESMA pessoa e o comando. Sem chamada nenhuma,
// continua ignorando tudo ("proxima" solto nao pula).
function ehSoChamadaVoz(texto) {
  const t = corrigirTranscricaoVoz(texto);
  const m = t.match(CHAMADA_VOZ_RE);
  if (!m) return false;
  const antes = t.slice(0, m.index).trim();
  if (antes && antes.split(' ').length > 3) return false;
  return !(m[2] || '').trim();
}
function parseComandoVoz(texto) {
  const chamada = temPalavraChamada(texto);
  if (!chamada) return null;
  const m = [null, 'golem', chamada.resto];
  // Tira enchimento do comeco/meio que nao muda o comando.
  let resto = (' ' + m[2].trim() + ' ')
    .replace(/\b(por favor|faz um favor|me faz um favor|ei|o|a|ai|hein|hem|mano|cara|velho|senhor|entao|tipo assim|olha so|escuta|presta atencao)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!resto) return null;
  const tem = (re) => re.test(resto);
  // 1) Reconhecer musica cantada / que musica e essa (antes de tocar,
  //    porque "voce reconhece essa musica? toca pra mim" e isso aqui).
  if (tem(/\b(que|qual) musica (e|eh) (essa|esta)\b/) ||
      tem(/\b(reconhece|reconhecer|descobre|descobrir|adivinha|adivinhar|identifica|identificar) (essa|esta|a) musica\b/) ||
      tem(/\bque musica (eu )?(to|estou) cantando\b/) ||
      tem(/\bcantar (um )?trecho\b/) ||
      tem(/\bqual (e|eh) (o )?nome (dessa|desta|da) musica\b/))
    return { acao: 'queMusica' };

  // 1b) Extras aprovados (antes do tocar generico pra nao cair nele)
  if (tem(/\b(karaoke|carauque|caraoque|letra acompanhando|canta junto|modo karaoke)\b/))
    return { acao: 'karaoke' };
  if (tem(/\b(duelo de djs|votacao da proxima|galera vota na proxima|vota na proxima)\b/) || (tem(/\bduelo\b/) && !tem(/duelo de gosto/)))
    return { acao: 'duelo' };
  const batalha = resto.match(/\bbatalha (?:de bandas? )?(.+?) (?:contra|versus|vs|x) (.+)$/) ||
    resto.match(/\b(.+?) (?:contra|versus|vs) (.+?) batalha\b/);
  if (tem(/\bbatalha\b/) && batalha)
    return { acao: 'batalhaBandas', pedido: batalha[1].trim(), alvo: batalha[2].trim() };
  if (tem(/\bbatalha de bandas?\b/)) return { acao: 'batalhaBandas' };
  if (tem(/\b(adivinha (a )?musica|jogo de adivinhar|adivinha ai|quebra cabeca musical)\b/))
    return { acao: 'adivinha' };
  if (tem(/\b(musica do dia|do dia de hoje|escolhida do dia)\b/))
    return { acao: 'musicaDoDia' };
  if (tem(/\b(aniversariante|do aniversariante|parabens pra|musica de aniversario)\b/))
    return { acao: 'aniversariante' };
  const dedicar = resto.match(/\b(?:dedica|dedicar|oferece|oferecer) (.+?) (?:pra|para|pro) (.+)$/);
  if (dedicar) return { acao: 'dedicar', pedido: limparPedidoVoz(dedicar[1]), alvo: dedicar[2].trim() };
  if (tem(/\b(quem (esta|ta) ouvindo|quem (esta|ta) no (voz|canal)|quem ta ai|lista de quem)\b/))
    return { acao: 'quemOuvindo' };
  if (tem(/^(silencio|cala a boca|quieto|abaixa tudo|silencia tudo)$/) ||
      tem(/\b(faz silencio|modo silencio)\b/))
    return { acao: 'silencio' };
  if (tem(/\b(resumo da noite|resumo de hoje|o que tocou hoje|como foi a noite)\b/))
    return { acao: 'resumoNoite' };
  if (tem(/\b(placar da live|quem mais interage|quem mais interagiu|placar de interacao)\b/))
    return { acao: 'placarLive' };
  if (tem(/\b(clipa|clipar|clipe|guarda esse momento|salva esse momento|marca esse momento)\b/))
    return { acao: 'clipar' };
  const enquete = resto.match(/\benquete (.+)$/);
  if (enquete) return { acao: 'enqueteVoz', texto: enquete[1].trim() };
  if (tem(/\b(sorteia|sorteio|sortear)\b/) && tem(/\b(voz|canal|galera|ai|aqui)\b/))
    return { acao: 'sorteioVoz' };
  const avisa = resto.match(/\b(?:avisa (?:a )?galera|avisa todo mundo|recado (?:pra|para) (?:a )?galera|manda um recado)[: ]*(?:que )?(.*)$/);
  if (avisa) return { acao: 'avisaGalera', texto: (avisa[1] || '').trim() };
  if (tem(/\b(raid|invasao)\b/) && tem(/\b(chegando|chegou|vem ai|avisa|alerta)\b/))
    return { acao: 'raid' };
  const contagem = resto.match(/\bcontagem(?: regressiva)?(?: pra live| para a live| da live)?(?: de (\d{1,2}) minutos?)?(?: com (.+))?$/);
  if (tem(/\bcontagem\b/) && contagem)
    return { acao: 'contagemLive', minutos: contagem[1] ? Number(contagem[1]) : 5,
      pedido: contagem[2] ? limparPedidoVoz(contagem[2]) : '' };
  const alarme = resto.match(/\b(?:alarme|acorda|me acorda|despertador)\b(.*)$/);
  if (alarme) {
    const pedidoAlarme = (alarme[1] || '').replace(/\b(?:pras?|para as|as|a|de|daqui a?|minutos?|horas?|e meia|da noite|da manha|da tarde|\d{1,3}(?::\d{2})?)\b/g, ' ')
      .replace(/\b(?:toca|tocar|coloca|com)\b/g, ' ').replace(/\s+/g, ' ').trim();
    return { acao: 'alarme', texto: resto, pedido: limparPedidoVoz(pedidoAlarme) };
  }
  const genero = resto.match(/\b(?:toca|coloca|bota|poe|solta) so (rock|roque|metal|pop|sertanejo|pagode|funk|rap|eletronica|mpb|gospel|forro|reggae|jazz|blues|anime|games|lofi|relax)\b/) ||
    resto.match(/\bmodo (rock|roque|metal|pop|sertanejo|pagode|funk|rap|eletronica|mpb|gospel|forro|reggae|jazz|blues|anime|games|lofi|relax)\b/) ||
    resto.match(/\bso (rock|roque|metal|pop|sertanejo|pagode|funk|rap|eletronica|mpb|gospel|forro|reggae|jazz|blues|anime|games|lofi|relax)(?: por um tempo| agora| ai)?$/);
  if (genero) return { acao: 'genero', genero: genero[1] === 'roque' ? 'rock' : genero[1] };
  if (tem(/\b(no refrao|parte boa|pula pro refrao|vai pro refrao|toca o refrao)\b/))
    return { acao: 'refrao' };
  const versao = resto.match(/\b(?:toca|coloca|bota|quero) (?:essa )?(ao vivo|acustica|acustico|live|unplugged|remix|versao acustica|versao ao vivo)\b/) ||
    resto.match(/\bversao (ao vivo|acustica|acustico|live|unplugged|remix)\b/);
  if (versao) return { acao: 'versao', texto: /acust|unplugged/.test(versao[1]) ? 'acustica'
    : (versao[1] === 'remix' ? 'remix' : 'ao vivo') };
  const decada = resto.match(/\b(?:anos|decada de) (80|90|2000|2010|70|60)\b/);
  if (tem(/\b(descoberta segura|descobre com seguranca|uma nova a cada cinco|nova sem assustar|descoberta leve)\b/))
    return { acao: 'descobertaSegura' };
  if (tem(/\b(descoberta|algo novo|nunca ouvi|nao conheco|musica nova pra mim)\b/))
    return { acao: 'descoberta', texto: 'nova' };
  if (tem(/\b(so lancamentos|lancamentos|musicas novas|so novidades)\b/))
    return { acao: 'descoberta', texto: 'lancamentos' };
  if (decada) return { acao: 'descoberta', texto: 'decada', alvo: decada[1] };
  if (tem(/\b(so classicos|classicos)\b/))
    return { acao: 'descoberta', texto: 'classicos' };
  if (tem(/\b(salva essa (sessao|secao)|salvar (sessao|secao)|guarda essa (sessao|secao)|salva tudo que tocou)\b/))
    return { acao: 'salvaSessao' };
  if (tem(/\b(fila inteligente|revezamento|revezar a fila)\b/)) {
    if (tem(/\b(desliga|desligar|para|parar|tira)\b/)) return { acao: 'filaInteligente', ligado: false };
    return { acao: 'filaInteligente', ligado: true };
  }
  if (tem(/\b(crossfade|transicao de dj|transicao entre musicas)\b/)) {
    if (tem(/\b(desliga|desligar|para|parar|tira)\b/)) return { acao: 'crossfade', ligado: false };
    return { acao: 'crossfade', ligado: true };
  }
  if (tem(/\b(musica do jogo|trilha do jogo|do jogo que ele ta jogando|tema do jogo)\b/))
    return { acao: 'musicaDoJogo' };
  if (tem(/\b(modo show|modo locutor|apresenta as musicas)\b/)) {
    if (tem(/\b(desliga|desligar|para|parar|tira|sai do)\b/)) return { acao: 'modoShow', ligado: false };
    return { acao: 'modoShow', ligado: true };
  }
  // Levas do perfil/gosto (v88): muitas variacoes.
  if (/^(qual (e|eh) )?(o )?meu (estilo|perfil musical|gosto)|meu perfil musical|perfil musical( meu)?|o que eu (mais )?(gosto|ouco|peco)|analisa meu gosto|meu gosto musical|qual banda eu mais (peco|ouco)/.test(resto)) {
    return { acao: 'perfilMusical' };
  }
  let mIgual = resto.match(/^(toca|coloca|bota|poe|quero ouvir) igual (a|ao|que nem|como) (?:o |a )?(.+)$/)
    || resto.match(/^igual (a|ao) (?:o |a )?(.+)$/);
  if (mIgual) return { acao: 'tocaIgualEle', pessoa: (mIgual[3] || mIgual[2] || '').trim() };
  let mCompat = resto.match(/^(compatibilidade|compativel|combina meu gosto|meu gosto combina|quanto (eu )?combino)( de gosto)?( com)? (?:o |a )?(.+)$/);
  if (mCompat) return { acao: 'compatibilidade', pessoa: (mCompat[5] || '').trim() };
  if (/^(liga |ativa |comeca )?(minha )?radio pessoal|radio (so )?pra mim|radio do meu gosto/.test(resto)) {
    return { acao: 'radioPessoal', ligado: !/desliga|para|off/.test(resto) };
  }
  if (/^(desliga|para) (minha )?radio pessoal/.test(resto)) return { acao: 'radioPessoal', ligado: false };
  if (/^(me )?(indica|recomenda|sugere) (uma )?banda nova|banda nova (pra|para) mim|quero conhecer (uma )?banda|me apresenta (uma )?banda/.test(resto)) {
    return { acao: 'bandaNova' };
  }
  if (/^(toca|coloca|recria|repete) igual (a )?aquela noite|igual (a )?aquela noite|aquela noite (boa|de novo)|recria (a )?noite|memoria de sessao|toca a sessao/.test(resto)) {
    return { acao: 'memoriaSessao' };
  }
  if (/^(minhas )?favoritas automaticas|o que eu nunca pulo|musicas que eu nunca pulo|favoritas de verdade/.test(resto)) {
    return { acao: 'favoritasAutomaticas' };
  }
  let mDueloGosto = resto.match(/^duelo de gosto( com)? (?:o |a )?(.+)$/)
    || resto.match(/^(mistura|junta) (meu gosto|o gosto) com (?:o |a )?(.+)$/);
  if (mDueloGosto) return { acao: 'dueloGosto', pessoa: (mDueloGosto[2] || mDueloGosto[3] || '').trim() };
  if (/^(toca|coloca|escolhe) (para|pra) (a )?galera( que esta aqui| do voz)?|para todo mundo (aqui|no voz)|gosto de todo mundo|agrada (a )?galera/.test(resto)) {
    return { acao: 'galeraVoz' };
  }
  if (/^(meu )?aniversario musical|primeira musica que (eu )?pedi|quando eu entrei (no servidor)?|minha primeira musica aqui/.test(resto)) {
    return { acao: 'aniversarioMusical' };
  }
  if (/^(o )?que eu ouvia (ano passado|antes)|evolucao do meu gosto|como meu gosto mudou|meu gosto (ano passado|antes|antigamente)/.test(resto)) {
    return { acao: 'evolucaoGosto' };
  }
  if (tem(/\b(capricha|caprichar|melhor fila|fila perfeita|manda o melhor|o melhor que voce tem|surpreende a galera)\b/))
    return { acao: 'capricha' };
  if (tem(/\b(descoberta segura|descobre com seguranca|uma nova a cada cinco|nova sem assustar|descoberta leve)\b/))
    return { acao: 'descobertaSegura' };
  if (tem(/\b(carta da semana|minha carta|minhas mais ouvidas da semana|resumo da minha semana|o que eu mais ouvi essa semana)\b/))
    return { acao: 'cartaSemana' };
  if (tem(/\b(a que todo mundo guardou|que todo mundo guardou|mais guardada da semana|a queridinha da semana|que a galera mais guardou)\b/))
    return { acao: 'todoMundoGuardou' };
  if (tem(/\b(sessao ao vivo|modo sessao ao vivo|anuncia a proxima|tipo show|apresenta igual show)\b/)) {
    if (tem(/\b(desliga|desligar|para|parar|tira|sai do)\b/)) return { acao: 'sessaoAoVivo', ligado: false };
    return { acao: 'sessaoAoVivo', ligado: true };
  }
  if (tem(/\b(volta no tempo|voltar no tempo|musicas da minha epoca|da epoca que eu mais pedia|igual antigamente|nostalgia)\b/))
    return { acao: 'voltaTempo' };
  if (tem(/\b(me conhece|voce me conhece|me descreve|descreve meu estilo|frase do meu estilo|quem sou eu musicalmente)\b/))
    return { acao: 'meConhece' };
  if (tem(/\b(meu titulo musical|titulo musical|meu titulo|titulo pelo gosto|qual meu titulo)\b/))
    return { acao: 'tituloMusical' };
  if (tem(/\b(toca a minha cara|minha cara|musica que e a minha cara|que mais combina comigo|a mais minha cara)\b/) || /^toca minha$/.test(resto))
    return { acao: 'minhaCara' };
  const semanaGenero = resto.match(/\bsemana d[oe] (rock|roque|metal|pop|sertanejo|pagode|funk|rap|eletronica|mpb|gospel|forro|reggae|jazz|blues|anime|games|lofi|relax)\b/);
  if (semanaGenero) return { acao: 'semanaGenero', genero: semanaGenero[1] === 'roque' ? 'rock' : semanaGenero[1] };
  if (tem(/\b(semana do genero|genero da semana)\b/)) return { acao: 'semanaGenero' };
  if (tem(/\b(surpreende (o )?dono|surpresa pro dono|surpresa para o dono|abre a live|abertura da live|fila de abertura)\b/))
    return { acao: 'surpreendeDono' };
  const recado = resto.match(/\brecado musical(?: pra| para| pro)? (.+?) (?:quando|ao) (?:ele |ela )?entrar(?: no voz)?(?: toca| toca a)? (.+)$/)
    || resto.match(/\bquando (.+?) entrar(?: no voz)? toca (.+)$/);
  if (recado) return { acao: 'recadoMusical', pessoa: recado[1].trim(),
    pedido: limparPedidoVoz(recado[2]) };
  if (tem(/\brecado musical\b/)) return { acao: 'recadoMusical' };
  if (tem(/\b(cerebro musical|musica pro horario|musica para o horario|o que combina com essa hora|clima dessa hora)\b/))
    return { acao: 'cerebroHorario' };
  if (tem(/\b(anti repeticao|sem repetir banda|alterna banda|variedade de verdade|nao repete banda)\b/)) {
    if (tem(/\b(desliga|desligar|para|parar|tira)\b/)) return { acao: 'antiRepeticao', ligado: false };
    return { acao: 'antiRepeticao', ligado: true };
  }
  if (tem(/\b(le (a )?sala|ler (a )?sala|clima do canal|como ta o canal|como esta o canal|le o canal|o que vai tocar)\b/))
    return { acao: 'leSala' };
  const modoSala = resto.match(/\bmodo (festa|conversa|live)\b/);
  if (modoSala) return { acao: 'modoSala', modo: modoSala[1],
    ligado: !/\b(desliga|desligar|para|parar|sai do|tira)\b/.test(resto) };
  const arquivoVivo = resto.match(/\b(o )?que tocou (ontem( a)? noite|ontem|hoje|essa noite|noite passada)\b/)
    || resto.match(/\barquivo vivo(?: de)? (ontem|hoje)?\b/);
  if (arquivoVivo) return { acao: 'arquivoVivo',
    quando: /ontem|passada/.test(arquivoVivo[0] || '') ? 'ontem' : 'hoje' };
  if (tem(/\b(exporta|exportar|baixa|baixar|manda em arquivo|salva em arquivo) (minha )?lista\b/) ||
      tem(/\blista em arquivo\b/))
    return { acao: 'exportarLista' };
  const importar = resto.match(/\b(?:importa|importar|adiciona|adicionar|salva|guardar?)\b.*\bplaylist\b.*?(https?:\/\/\S+)?$/)
    || resto.match(/\bimporta (?:essa |a )?lista (https?:\/\/\S+)$/);
  if (importar && /playlist|importa/.test(resto) && /lista|playlist/.test(resto)) {
    return { acao: 'importarLista', pedido: (importar[1] || '').trim() };
  }
  if (tem(/\b(limpa minha lista|limpar minha lista|arruma minha lista|tira duplicadas|lista duplicada)\b/))
    return { acao: 'limparLista' };
  if (tem(/\b(capitulos da fila|capitulos|fila em capitulos|mostra os capitulos)\b/))
    return { acao: 'capitulosFila' };
  if (tem(/\b(so uma de cada|uma de cada banda|sem repetir banda na fila|uma por banda)\b/))
    return { acao: 'umaDeCada' };
  const lembrete = resto.match(/\bme lembra(?: de ouvir| de tocar)? (.+?) (amanha|daqui a (\d+) (minutos?|horas?))$/)
    || resto.match(/\blembrete musical (.+)$/);
  if (lembrete) return { acao: 'lembreteMusical',
    pedido: limparPedidoVoz(lembrete[1]),
    texto: resto };
  if (tem(/\b(estatistica do servidor|estatisticas do servidor|numeros do servidor|estatistica musical)\b/))
    return { acao: 'estatisticaServidor' };
  if (tem(/\bradio\b/)) {
    if (tem(/\b(desliga|desligar|para|parar|tira)\b/)) return { acao: 'radio', ligado: false };
    if (tem(/\b(liga|ligar|comeca|inicia|toca)\b/)) return { acao: 'radio', ligado: true };
    return { acao: 'radio' };
  }
  // 1c) v88 aprovados: DJ de verdade, filme, maratona, galera ama
  if (tem(/\b(dj de verdade|modo dj|seja meu dj|vira dj|le meu gosto|ler meu gosto|entende meu gosto)\b/)) {
    if (tem(/\b(desliga|desligar|para|parar|tira|sai do)\b/)) return { acao: 'djVerdade', ligado: false };
    if (tem(/\b(liga|ligar|comeca|inicia|fica|continua)\b/)) return { acao: 'djVerdade', ligado: true };
    return { acao: 'djVerdade' };
  }
  if (tem(/\b(toca|coloca|bota|poe|solta|manda|quero|escolhe|decide|capricha|surpreende)\b/) &&
      tem(/\b(uma que eu vou gostar|algo que eu vou gostar|que eu vou gostar|do meu estilo|meu estilo|combina comigo|que combina comigo|escolhe pra mim|escolhe para mim|decide pra mim|manda uma boa|uma boa ai|uma boa pra mim|algo pra mim|uma pra mim|do meu jeito|meu gosto|que eu goste|vou gostar)\b/))
    return { acao: 'djVerdade' };
  if (tem(/\b(o que combina comigo|que combina comigo|qual combina comigo|o que eu vou gostar|que eu vou gostar|capricha|manda bem|escolhe ai pra mim)\b/))
    return { acao: 'djVerdade' };
  const filme = resto.match(/\b(?:toca|coloca|bota|poe|solta|manda|quero ouvir|quero)\s+(?:a\s+)?(?:musica|trilha|tema|abertura)?\s*(?:do|da|de)\s+(?:filme|serie|desenho|novela)\s+(.+)$/) ||
    resto.match(/\b(?:trilha|tema|musica|abertura)\s+(?:do|da|de)\s+(?:filme|serie|desenho|novela)\s+(.+)$/) ||
    resto.match(/\b(?:toca|coloca|bota|poe|solta|manda)\s+(?:a\s+)?do\s+(?:filme|serie)\s+(.+)$/);
  if (filme && limparPedidoVoz(filme[1]).length >= 2)
    return { acao: 'musicaFilme', pedido: limparPedidoVoz(filme[1]) };
  const maratona = resto.match(/\bmaratona\s+(?:de\s+|do\s+|da\s+)?(.+)$/) ||
    resto.match(/\bdiscografia\s+(?:completa\s+)?(?:de\s+|do\s+|da\s+)?(.+)$/) ||
    resto.match(/\btodos os albuns\s+(?:de\s+|do\s+|da\s+)?(.+)$/);
  if (maratona && limparPedidoVoz(maratona[1]).length >= 2)
    return { acao: 'maratona', pedido: limparPedidoVoz(maratona[1]) };
  if (tem(/\b(so as que (a )?galera ama|as que (a )?galera ama|que (a )?galera ama|galera ama|mais guardadas|mais amadas|favoritas do servidor|preferidas do servidor|que todo mundo guarda|as queridinhas|queridinhas do servidor)\b/))
    return { acao: 'galeraAma' };
  // 2) Preferencia / preferidas
  if (tem(/\b(da|dar|deixa|deixar|coloca|colocar|poe|por|bota|botar|passa|passar|joga|jogar) (a )?preferencia\b/) &&
      tem(/\b(lista|playlist|preferidas?|favoritas?)\b/))
    return { acao: 'preferenciaLista' };
  if (tem(/\bpreferencia (pra|para|nessa|nesta|na) (lista|playlist)\b/) ||
      tem(/\b(lista|playlist) (na frente|primeiro|antes de tudo|com preferencia)\b/) ||
      tem(/\b(passa|passar|joga|jogar|coloca|colocar|poe|bota) (na frente|primeiro)\b/) && tem(/\b(lista|playlist|preferidas|favoritas)\b/))
    return { acao: 'preferenciaLista' };
  if (tem(new RegExp('\\b' + VERBOS_TOCAR_VOZ + '\\b')) &&
      tem(/\b(minha|a) (musica )?(preferida|favorita)\b/) &&
      !tem(/\b(lista|playlist|preferidas|favoritas)\b/))
    return { acao: 'tocarPreferida' };
  if (tem(/\b(mostra|mostrar|manda|mandar|ver|ve|quero ver|quais sao|o que tem)\b/) &&
      tem(/\b(preferidas|favoritas)\b/))
    return { acao: 'verPreferidas' };
  if (tem(new RegExp('\\b' + VERBOS_TOCAR_VOZ + '\\b')) &&
      tem(/\b(minhas? )?(preferidas|favoritas)\b/))
    return { acao: 'tocarPreferidas' };
  // 3) Lista permanente de quem falou
  if (tem(/\b(tira|tirar|remove|remover|apaga|apagar|exclui|excluir)\b/) &&
      tem(/\b(minha lista|minha playlist)\b/) && tem(/\b(essa|isso|esta)\b/))
    return { acao: 'tirarDaLista' };
  if ((tem(/\b(guarda|guardar|guardo|salva|salvar|salvo|favorita|favoritar|adiciona|adicionar|adiciono|coloca|colocar|poe|por|bota|botar|quero|manda|joga|jogar)\b/) &&
      tem(/\b(essa|isso|esta|essa musica|na minha lista|na lista|minha lista|minha playlist|nas preferidas|nas favoritas|pra minha lista|para minha lista)\b/) &&
      !tem(/\b(fila|parecida)\b/)) ||
      tem(/\b(essa|isso) (vai|e) (pra|para) (a )?minha (lista|playlist)\b/))
    return { acao: 'guardarEssa' };
  if (tem(new RegExp('\\b' + VERBOS_TOCAR_VOZ + '\\b')) &&
      tem(/\b(minha|a minha) (lista|playlist)\b/))
    return { acao: 'tocarMinhaLista' };
  if (tem(/\b(o que tem|que tem|mostra|mostrar|manda|mandar|ver|ve|quais)\b/) &&
      tem(/\b(minha|a minha) (lista|playlist)\b/) &&
      !tem(new RegExp('\\b' + VERBOS_TOCAR_VOZ + '\\b')))
    return { acao: 'verMinhaLista' };
  if (tem(/\bsalva(r)? (a )?fila\b/) || tem(/\bguarda(r)? (a )?fila\b/))
    return { acao: 'salvarFila' };
  // 4) O que esta tocando / letra / historico / ranking / fila
  if (tem(/\b(o que|que musica|qual musica|qual) (esta|ta|e que esta|que ta) tocando\b/) ||
      tem(/\bque musica (esta|ta) (tocando|rolando)\b/) ||
      tem(/\bo que (esta|ta) (rolando|tocando)\b/) || tem(/\bque (esta|ta) (rolando|tocando)\b/) ||
      tem(/\bnome (dessa|desta) musica\b/))
    return { acao: 'oQueTocando' };
  if (tem(/\b(letra|lyrics)\b/) && tem(/\b(mostra|manda|ver|quero|qual|dessa|desta|da musica|musica)\b/))
    return { acao: 'letra' };
  if (tem(/\b(historico|ultimas tocadas|que tocou|tocou antes|tocadas)\b/))
    return { acao: 'historico' };
  if (tem(/\b(ranking|quem (mais )?pediu|quem ta ganhando|placar)\b/) && !tem(/\b(ranking do servidor|quem pediu (essa|isso|esta))\b/))
    return { acao: 'ranking' };
  if (tem(/\b(fila|queue)\b/) && tem(/\b(mostra|manda|ver|ve|quais|o que tem|como ta|como esta)\b/))
    return { acao: 'fila' };
  // 5) Parecida / embaralhar / repetir / automatico
  if (tem(/\b(parecida|parecido)\b/) || tem(/\b(no mesmo estilo|nesse estilo|algo assim)\b/))
    return { acao: 'parecida' };
  if (tem(/\b(embaralha|embaralhar|mistura|misturar|shuffle|aleatorio)\b/))
    return { acao: 'embaralhar' };
  if (tem(/\b(repete|repetir|replay|de novo essa|toca de novo|loop)\b/)) {
    if (tem(/\b(fila|tudo|todas)\b/)) return { acao: 'repetir', modo: 'fila' };
    if (tem(/\b(desliga|desligar|para|parar|tira|tirar|cancela|cancelar)\b/)) return { acao: 'repetir', modo: 'off' };
    return { acao: 'repetir', modo: 'musica' };
  }
  if (tem(/\b(automatico|autoplay|sozinho)\b/)) {
    if (tem(/\b(desliga|desligar|para|parar|tira|tirar|sem)\b/)) return { acao: 'automatico', ligado: false };
    return { acao: 'automatico', ligado: true };
  }
  // 7b) Ideias aprovadas: ajuda, essa nao, de novo, surpresa, clima,
  //     agendar pra depois da atual.
  if (tem(/\b(ajuda|socorro|o que voce entende|que voce entende|quais comandos|que comandos|me ensina|como (eu )?falo|o que (eu )?posso (falar|pedir))\b/))
    return { acao: 'ajudaVoz' };
  if (tem(/\b(essa nao|isso nao|nao gostei|odeio essa|detesto essa|nunca mais( essa| toca)?|ban(e|ir)? essa|tira essa musica|nao quero essa|essa e ruim|que musica ruim)\b/))
    return { acao: 'essaNao' };
  if (tem(/\b(de novo|outra vez|repete a minha|toca a minha de novo|a minha de novo|ultima que (eu )?pedi|que eu pedi antes)\b/) &&
      !tem(/\b(fila|tudo|todas)\b/))
    return { acao: 'deNovo' };
  if (tem(/\b(surpresa|me surpreende|surpreende|escolhe (voce|ai)|decide (voce|ai)|tanto faz|qualquer uma|qualquer musica|do meu gosto|algo que eu goste)\b/))
    return { acao: 'surpresa' };
  const clima = resto.match(/\b(?:toca|tocar|coloca|colocar|bota|botar|poe|por|solta|soltar|manda|quero|quero ouvir)?\s*(?:algo|uma musica|musica|som)?\s*(?:pra|para) (animar|relaxar|focar|treinar|dormir|estudar|festa|chorar|dirigir|jogar|churrasco)\b/) ||
    resto.match(/\b(clima|vibe) (?:de )?(animar|relaxar|focar|treinar|dormir|estudar|festa|chorar|romantico|dirigir|jogar|churrasco)\b/) ||
    resto.match(/\b(musica|som) (romantica|romantico|animada|relaxante|calma|triste)\b/);
  if (clima) {
    const mapa = { romantica: 'romantico', animada: 'animar', relaxante: 'relaxar',
      calma: 'relaxar', triste: 'chorar' };
    return { acao: 'clima', clima: mapa[clima[1]] || clima[1] };
  }
  const depois = resto.match(/\b(?:toca|tocar|coloca|colocar|bota|botar|poe|por|solta|soltar|agenda|agendar|deixa|deixar)\s+(.+?)\s+(?:daqui a? ?pouco|depois dessa|depois desta|em seguida|logo depois|pra depois|para depois)\b/) ||
    resto.match(/\b(?:daqui a? ?pouco|depois dessa|depois desta|em seguida)\s+(?:toca|tocar|coloca|colocar|bota|botar|poe|por|solta|soltar)\s+(.+)$/);
  if (depois && limparPedidoVoz(depois[1]).length >= 2)
    return { acao: 'tocar', pedido: limparPedidoVoz(depois[1]), depois: true };
  if (tem(/\b(daqui a? ?pouco|depois dessa|depois desta|em seguida|agenda|agendar)\b/) &&
      tem(new RegExp('\\b' + VERBOS_TOCAR_VOZ + '\\b')))
    return { acao: 'tocarPreferida', depois: true };
  // 6) Volume de todo jeito
  const volNum = resto.match(/\bvolume (?:pra |para |em |no |de )?(\d{1,3})\b/) ||
    resto.match(/\b(?:coloca|poe|bota|deixa|ajusta) (?:o )?volume (?:pra |para |em |no |de )?(\d{1,3})\b/);
  if (volNum) return { acao: 'volume', valor: Number(volNum[1]) };
  if (tem(/\b(desmuta|desmutar|volta o som|solta o som|tira o mudo)\b/)) return { acao: 'mutar', mutado: false };
  if (tem(/\b(muta|mutar|silencia|sem som|tira o som)\b/)) return { acao: 'mutar', mutado: true };
  if (tem(/\b(volume|som)\b/) && tem(/\b(maximo|no talo|no maximo|tudo)\b/)) return { acao: 'volume', valor: 400 };
  // v113 (senhor ao vivo: "aumenta a musica" nao aumentava): qualquer
  // jeito de falar vale, sem exigir a palavra volume junto.
  if (tem(/\b(aumenta|aumentar|sobe|subir|mais alto|mais volume|volume mais|fala mais alto|volume pra cima|volume para cima|som mais alto)\b/) ||
      resto === 'aumenta' || resto === 'sobe' || resto === 'mais alto')
    return { acao: 'volumePasso', direcao: 1 };
  if (tem(/\b(diminui|diminuir|abaixa|abaixar|mais baixo|menos volume|volume menos|fala mais baixo|volume pra baixo|volume para baixo|som mais baixo)\b/) ||
      resto === 'abaixa' || resto === 'diminui' || resto === 'mais baixo')
    return { acao: 'volumePasso', direcao: -1 };
  // 7) Avancar/voltar segundos, anterior, proxima, pausa, continua, parar
  const seg = resto.match(/\b(avanca|avancar|adianta|adiantar|pula|pular) (\d{1,3}) (segundos|segundo|seg|s)\b/);
  if (seg) return { acao: 'avancar', segundos: Number(seg[2]) };
  const segV = resto.match(/\b(volta|voltar|retrocede|retroceder) (\d{1,3}) (segundos|segundo|seg|s)\b/);
  if (segV) return { acao: 'avancar', segundos: -Number(segV[2]) };
  // v109 (senhor ao vivo): "Golem, volta" e voltar pra musica anterior,
  // nao despausar. "volta 10 segundos" ja caiu no seek acima e
  // "volta a tocar" continua sendo continua, logo abaixo.
  if ((tem(/\b(anterior|musica anterior|volta a musica|volta pra anterior|toca a anterior|de volta)\b/) ||
      resto === 'volta' || resto === 'voltar' || resto === 'volta ai' || resto === 'volta essa') &&
      !tem(/\bvolume\b/))
    return { acao: 'anterior' };
  if (tem(/\b(proxima|proximo|pula|pular|skip|passa|passar|troca|trocar|outra musica|outra)\b/) &&
      !tem(/\bnumero\b/) &&
      !tem(new RegExp('\\b' + VERBOS_TOCAR_VOZ + ' (?!outra\\b)')))
    return { acao: 'proxima' };
  if (tem(/\b(vota|votar|votacao) (pra|para) pular\b/)) return { acao: 'votarPular' };
  if (tem(/\b(pausa|pausar|pause|segura|segurar|espera|esperar|congela)\b/))
    return { acao: 'pausa' };
  if (tem(/\b(continua|continuar|despausa|despausar|resume|volta (a )?tocar|toca de novo onde parou)\b/))
    return { acao: 'continua' };
  if (tem(/\b(para|parar|pare|stop|desliga|desligar|encerra|encerrar|sai|sair|fecha|fechar)\b/) &&
      !tem(/\b(depois (dessa|desta|da atual)|so (mais )?essa e (para|acaba))\b/) &&
      tem(/\b(musica|tudo|ai|isso|som|de tocar|o som)?\b/))
    return { acao: 'parar' };
  // 8) Preferencia pra uma musica nomeada: "da preferencia pra numb"
  const pref = resto.match(/\b(?:da|dar|passa|passar|joga|jogar) (?:a )?preferencia (?:pra|para|pro) (.+)$/);
  if (pref && limparPedidoVoz(pref[1]).length >= 2)
    return { acao: 'preferenciaMusica', pedido: limparPedidoVoz(pref[1]) };
  // 8b) Cobertura total (ordem do senhor): toda funcao do bot por voz,
  //     do jeito que a pessoa falar, mais assistente do dia a dia.
  const NUM_VOZ = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4,
    cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10 };
  const numeroVoz = (txt) => {
    const m = String(txt || '').match(/\b(\d{1,2}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez)\b/);
    return m ? (NUM_VOZ[m[1]] || Number(m[1])) : null;
  };
  if (tem(/\b(promocao|promocoes|oferta|ofertas|jogo gratis|jogos gratis|desconto|descontos)\b/))
    return { acao: 'promocoesVoz' };
  if (tem(/\b(regras|regra do servidor|regras do servidor)\b/))
    return { acao: 'regrasVoz' };
  if (tem(/\b(ranking do servidor|ranking de xp|quem tem mais xp|top do servidor)\b/))
    return { acao: 'rankingServidor' };
  if (tem(/\b(meu nivel|meu xp|quantos pontos eu tenho|meus pontos)\b/))
    return { acao: 'meuNivel' };
  if (tem(/\b(quem (esta|ta) online|quem ta ai no servidor|quantos (estao|tao) online)\b/))
    return { acao: 'quemOnline' };
  if (tem(/\b(meus convites|quantos convites|convites)\b/))
    return { acao: 'convitesVoz' };
  if (tem(/\b(limpa|limpar|apaga|apagar|zera|zerar|esvazia|esvaziar)\b/) && tem(/\b(fila)\b/))
    return { acao: 'limparFila' };
  if (tem(/\bmodo live\b/))
    return { acao: 'modoLiveVoz', ligado: !/\b(desliga|desligar|para|parar|tira|tirar|off)\b/.test(resto) };
  if (tem(/\b(para|parar|desliga|desligar) depois (dessa|desta|da atual)\b/) ||
      tem(/\b(so|somente) (mais )?essa e (para|acaba)\b/) ||
      tem(/\bdepois dessa (para|acaba|chega)\b/))
    return { acao: 'pararDepois' };
  const tirarNum = resto.match(/\b(?:tira|tirar|remove|remover|apaga|apagar|exclui) (?:a )?(?:musica )?(?:numero )?(\d{1,2}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez)\b/);
  if (tirarNum) return { acao: 'tirarNumero', numero: numeroVoz(tirarNum[1]) };
  const tocarNum = resto.match(/\b(?:toca|tocar|coloca|pula|pular|vai|ir) (?:pra|para|pro)? ?(?:a )?(?:musica )?(?:numero )?(\d{1,2}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez)(?: da fila)?\b/);
  if (tocarNum && tem(/\b(numero|fila)\b/))
    return { acao: 'tocarNumero', numero: numeroVoz(tocarNum[1]) };
  if (tem(/\b(que horas sao|que horas e|quantas horas|me diz a hora|hora certa)\b/))
    return { acao: 'horaAgora' };
  if (tem(/\b(que dia e hoje|que dia e|qual (e )?o dia|data de hoje|que data)\b/))
    return { acao: 'dataHoje' };
  if (tem(/\b(conta|contar|manda|fala) (uma )?piada\b/) || tem(/\bpiada\b/))
    return { acao: 'piadaVoz' };
  if (tem(/\b(quem te criou|quem e seu criador|quem fez voce|quem e voce|o que voce e|seu nome)\b/))
    return { acao: 'quemCriou' };
  if (tem(/\b(mostra|mostrar|manda|atualiza|traz|traz de volta) (o )?painel\b/) ||
      tem(/\bcade (o )?painel\b/))
    return { acao: 'painelVoz' };
  if (tem(/\b(quantas|quantos) (musicas )?(tem|faltam|restam)( na fila)?\b/) ||
      tem(/\btamanho da fila\b/))
    return { acao: 'fila' };
  if (tem(/\bquem pediu (essa|isso|esta)\b/))
    return { acao: 'quemPediuEssa' };
  if (tem(/\b(qual|como ta|como esta|quanto ta) (o )?volume\b/) ||
      tem(/\bvolume (atual|agora)\b/))
    return { acao: 'volumeAtual' };
  if (/^(obrigado|obrigada|valeu|brigado|brigada|muito bom|boa|boa demais|perfeito|top|show)$/.test(resto))
    return { acao: 'obrigadoVoz' };
  if (/^(oi|ola|eai|eae|salve|opa|fala|bom dia|boa tarde|boa noite)$/.test(resto))
    return { acao: 'saudacaoVoz' };
  if (tem(/\b(cria|criar|monta|montar|quero) (um )?duo\b/) || tem(/\bduo\b/))
    return { acao: 'duoVoz' };
  // 9) Tocar qualquer coisa: verbo em qualquer lugar da frase
  const toca = resto.match(new RegExp('\\b' + VERBOS_TOCAR_VOZ + '\\b\\s+(.+)$'));
  if (toca) {
    const pedido = limparPedidoVoz(toca[1].replace(/^a cdc\b/, 'AC/DC').replace(/^(a|o|uma|um|essa|esse) musica (do|da|de) /, '$2 ')
      .replace(/^(a|o|uma|um) /, ''));
    if (pedido.length >= 2 && !/^(musica|som|ai)$/.test(pedido))
      return { acao: 'tocar', pedido };
  }
  // 10) So o nome da musica/banda depois do golem: "golem numb linkin park"
  //     (frase curta sem verbo de conversa) vira pedido de tocar.
  if (resto.split(' ').length <= 6 &&
      !tem(/\b(obrigado|valeu|boa|bom dia|boa noite|oi|ola|tchau|kkk|haha|live|jogo|servidor)\b/))
    return { acao: 'tocar', pedido: limparPedidoVoz(resto) };
  return null;
}
// Valida o JSON que a IA reserva devolve: so acao conhecida, com pedido
// curto. Qualquer outra coisa vira null (ignora, nunca executa no escuro).
const ACOES_VOZ_IA = ['tocar','proxima','pausa','continua','parar','anterior',
  'guardarEssa','tocarMinhaLista','verMinhaLista','preferenciaLista',
  'tocarPreferida','tocarPreferidas','verPreferidas','parecida','volume',
  'volumePasso','mutar','oQueTocando','queMusica','letra','historico',
  'ranking','fila','embaralhar','repetir','automatico','salvarFila',
  'karaoke','duelo','genero','alarme','resumoNoite','aniversariante',
  'dedicar','quemOuvindo','silencio','contagemLive','raid','adivinha',
  'batalhaBandas','musicaDoDia','enqueteVoz','sorteioVoz','avisaGalera',
  'placarLive','clipar','radio','refrao','versao','descoberta',
  'salvaSessao','filaInteligente','crossfade','musicaDoJogo','modoShow',
  'preferenciaMusica','avancar','votarPular','clima','surpresa','deNovo','essaNao','ajudaVoz',
  'djVerdade','musicaFilme','maratona','galeraAma','perfilMusical',
  'tocaIgualEle','compatibilidade','radioPessoal','bandaNova','memoriaSessao',
  'favoritasAutomaticas','dueloGosto','galeraVoz','aniversarioMusical','evolucaoGosto',
  'capricha','descobertaSegura','cartaSemana','todoMundoGuardou','sessaoAoVivo','voltaTempo',
  'meConhece','tituloMusical','minhaCara','semanaGenero','surpreendeDono','recadoMusical',
  'cerebroHorario','antiRepeticao','leSala','modoSala','arquivoVivo','exportarLista',
  'importarLista','limparLista','capitulosFila','umaDeCada','lembreteMusical','estatisticaServidor',
  'promocoesVoz','regrasVoz','rankingServidor','meuNivel','quemOnline','convitesVoz',
  'limparFila','modoLiveVoz','pararDepois','tirarNumero','tocarNumero','horaAgora',
  'dataHoje','piadaVoz','quemCriou','painelVoz','quemPediuEssa','volumeAtual',
  'obrigadoVoz','saudacaoVoz','duoVoz','tirarDaLista'];
function validarComandoVozIA(bruto) {
  let obj = bruto;
  if (typeof bruto === 'string') {
    const m = bruto.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { obj = JSON.parse(m[0]); } catch (_) { return null; }
  }
  if (!obj || typeof obj !== 'object' || !ACOES_VOZ_IA.includes(obj.acao)) return null;
  const cmd = { acao: obj.acao };
  if (['tocar','preferenciaMusica','dedicar','batalhaBandas','contagemLive','alarme','musicaFilme','maratona'].includes(obj.acao)) {
    cmd.pedido = limparPedidoVoz(normalizarFala(obj.pedido || '')).slice(0, 120);
    if (cmd.pedido.length < 2 && !['contagemLive','alarme','batalhaBandas'].includes(obj.acao)) return null;
  }
  if (obj.acao === 'genero') {
    cmd.genero = normalizarFala(obj.genero || obj.pedido || '').split(' ')[0];
    if (!GENEROS_VOZ[cmd.genero]) return null;
  }
  if (['enqueteVoz','avisaGalera','alarme'].includes(obj.acao))
    cmd.texto = String(obj.texto || obj.pedido || '').slice(0, 200);
  if (obj.alvo) cmd.alvo = normalizarFala(obj.alvo).slice(0, 60);
  if (obj.acao === 'contagemLive') {
    const min = Number(obj.minutos);
    cmd.minutos = isFinite(min) && min > 0 ? Math.min(60, Math.round(min)) : 5;
  }
  if (['radio','filaInteligente','crossfade','modoShow','djVerdade','radioPessoal','sessaoAoVivo','antiRepeticao','modoLiveVoz'].includes(obj.acao) && typeof obj.ligado === 'boolean') cmd.ligado = obj.ligado;
  if (['tirarNumero','tocarNumero'].includes(obj.acao)) {
    const n = Number(obj.numero);
    if (!isFinite(n) || n < 1) return null;
    cmd.numero = Math.min(500, Math.round(n));
  }
  if (obj.acao === 'modoSala') {
    cmd.modo = ['festa','conversa','live'].includes(obj.modo) ? obj.modo : 'festa';
    cmd.ligado = obj.ligado !== false;
  }
  if (obj.acao === 'arquivoVivo') cmd.quando = obj.quando === 'ontem' ? 'ontem' : 'hoje';
  if (obj.acao === 'semanaGenero') {
    cmd.genero = normalizarFala(obj.genero || obj.pedido || '').split(' ')[0];
    if (cmd.genero && !GENEROS_VOZ[cmd.genero]) cmd.genero = '';
  }
  if (obj.acao === 'recadoMusical') {
    cmd.pessoa = normalizarFala(obj.pessoa || obj.alvo || '').slice(0, 60);
    cmd.pedido = limparPedidoVoz(normalizarFala(obj.pedido || '')).slice(0, 120);
    if (!cmd.pessoa || cmd.pedido.length < 2) return null;
  }
  if (['tocaIgualEle','compatibilidade','dueloGosto'].includes(obj.acao)) {
    cmd.pessoa = normalizarFala(obj.pessoa || obj.alvo || obj.pedido || '').slice(0, 60);
    if (!cmd.pessoa) return null;
  }
  if (obj.acao === 'versao') cmd.texto = /acust/.test(normalizarFala(obj.texto || '')) ? 'acustica' : 'ao vivo';
  if (obj.acao === 'descoberta') {
    cmd.texto = ['nova','lancamentos','decada','classicos'].includes(obj.texto) ? obj.texto : 'nova';
    if (obj.alvo) cmd.alvo = String(obj.alvo).slice(0, 10);
  }
  if (obj.acao === 'volume') {
    const v = Number(obj.valor);
    if (!isFinite(v)) return null;
    cmd.valor = Math.max(0, Math.min(400, Math.round(v)));
  }
  if (obj.acao === 'volumePasso') cmd.direcao = Number(obj.direcao) < 0 ? -1 : 1;
  if (obj.acao === 'mutar') cmd.mutado = obj.mutado !== false;
  if (obj.acao === 'repetir') cmd.modo = ['off','musica','fila'].includes(obj.modo) ? obj.modo : 'musica';
  if (obj.acao === 'automatico') cmd.ligado = obj.ligado !== false;
  if (obj.acao === 'clima') {
    cmd.clima = normalizarFala(obj.clima || '').split(' ')[0];
    if (!CLIMAS_VOZ[cmd.clima]) return null;
  }
  if (obj.depois === true) cmd.depois = true;
  if (obj.acao === 'avancar') {
    const seg = Number(obj.segundos);
    if (!isFinite(seg) || !seg) return null;
    cmd.segundos = Math.max(-120, Math.min(120, Math.round(seg)));
  }
  return cmd;
}
function volumeModoLive(volume, donoFalando, ligado) {
  const v = Math.max(0, Math.min(400, Math.round(Number(volume) || 0)));
  if (!ligado || !donoFalando) return v;
  return Math.max(5, Math.round(v * 0.3)); // abaixa pra ouvir o dono
}
// v90 (bug do senhor: "o som esta baixando sozinho com o modo de voz
// desligado"): o abaixar-pra-ouvir SO pode agir com pedido por voz
// LIGADO e fala de verdade confirmada; desligou, volta na hora e nunca
// fica baixo. Idem modo live e crossfade: desligado = fator 1, sempre.
function fatorAbaixamentoVoz(session, abaixarLigado) {
  // v92: so abaixa se o senhor LIGOU 'Abaixar musica quando falar' no
  // Menu > Extras. Padrao desligado = fator 1 sempre, fale quem falar.
  return (abaixarLigado && session && session.pedidoVoz && session.abaixandoVoz) ? 0.15 : 1;
}
function fatorFade(session, crossfadeLigado) {
  if (!crossfadeLigado) return 1;
  const f = session && typeof session.fadeFator === 'number' ? session.fadeFator : 1;
  return Math.max(0.1, Math.min(1, f));
}
// Fala de verdade x ruido: so abaixa depois de energia de voz sustentada
// (clique/tecla/respiro curto nao abaixa nada).
function ehFalaDeVerdade(energiaMs) { return Number(energiaMs) >= 300; }
function montarWav(pcm, sampleRate, canais) {
  const dados = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || []);
  const cab = Buffer.alloc(44);
  const taxa = Number(sampleRate) || 48000, ch = Number(canais) || 2;
  cab.write('RIFF', 0); cab.writeUInt32LE(36 + dados.length, 4); cab.write('WAVE', 8);
  cab.write('fmt ', 12); cab.writeUInt32LE(16, 16); cab.writeUInt16LE(1, 20);
  cab.writeUInt16LE(ch, 22); cab.writeUInt32LE(taxa, 24);
  cab.writeUInt32LE(taxa * ch * 2, 28); cab.writeUInt16LE(ch * 2, 32); cab.writeUInt16LE(16, 34);
  cab.write('data', 36); cab.writeUInt32LE(dados.length, 40);
  return Buffer.concat([cab, dados]);
}
// --- v87 ideias aprovadas: clima, surpresa, bloqueadas por usuario ---
const CLIMAS_VOZ = {
  animar: 'musicas animadas para festa hits alegres',
  relaxar: 'musicas relaxantes calmas acusticas',
  focar: 'musicas para focar estudar lofi instrumental',
  treinar: 'musicas para treinar academia energia rock eletronica',
  dormir: 'musicas calmas para dormir piano suave',
  estudar: 'musicas para estudar focar lofi instrumental',
  festa: 'musicas de festa hits para dancar',
  chorar: 'musicas tristes emocionantes acusticas',
  romantico: 'musicas romanticas apaixonadas',
  dirigir: 'musicas para dirigir estrada rock classico',
  jogar: 'musicas para jogar game eletronica energia',
  churrasco: 'musicas para churrasco sertanejo pagode animado',
};
function consultaClima(clima) {
  const chave = normalizarFala(clima || '');
  return CLIMAS_VOZ[chave] || ('musicas para ' + chave);
}
// Bloqueadas: "essa nao" — nunca mais toca essa PARA A PESSOA.
function normalizarBloqueadas(dados) {
  const d = (dados && typeof dados === 'object') ? dados : {};
  const usuarios = {};
  if (d.usuarios && typeof d.usuarios === 'object') {
    for (const [uid, lista] of Object.entries(d.usuarios)) {
      const itens = (Array.isArray(lista && lista.itens) ? lista.itens : [])
        .filter((i) => i && i.url)
        .map((i) => ({ url: String(i.url), titulo: String(i.titulo || i.url).slice(0, 200),
          bloqueadaEm: Number(i.bloqueadaEm) || 0 }));
      if (uid) usuarios[String(uid)] = { itens: itens.slice(-200),
        atualizadoEm: Number(lista && lista.atualizadoEm) || 0 };
    }
  }
  return { usuarios, atualizadoEm: Number(d.atualizadoEm) || 0 };
}
function bloquearMusica(dados, userId, item, agora) {
  const ts = Number(agora) || Date.now();
  const d = normalizarBloqueadas(dados);
  const uid = String(userId || '');
  if (!uid || !item || !item.url) return { ok: false, dados: d };
  const lista = d.usuarios[uid] || { itens: [], atualizadoEm: 0 };
  if (!lista.itens.some((i) => i.url === String(item.url))) {
    lista.itens.push({ url: String(item.url),
      titulo: String(item.titulo || item.title || item.url).slice(0, 200), bloqueadaEm: ts });
  }
  lista.atualizadoEm = ts;
  d.usuarios[uid] = lista;
  d.atualizadoEm = ts;
  return { ok: true, dados: d };
}
function musicaBloqueada(dados, userId, url) {
  const lista = normalizarBloqueadas(dados).usuarios[String(userId || '')];
  return !!(lista && url && lista.itens.some((i) => i.url === String(url)));
}
function mesclarBloqueadas(local, remoto) {
  const a = normalizarBloqueadas(local), b = normalizarBloqueadas(remoto);
  const usuarios = {};
  for (const uid of new Set([...Object.keys(a.usuarios), ...Object.keys(b.usuarios)])) {
    const porUrl = new Map();
    for (const i of [...((a.usuarios[uid] || {}).itens || []),
                     ...((b.usuarios[uid] || {}).itens || [])]) porUrl.set(i.url, i);
    usuarios[uid] = { itens: [...porUrl.values()].slice(-200),
      atualizadoEm: Math.max((a.usuarios[uid] || {}).atualizadoEm || 0,
        (b.usuarios[uid] || {}).atualizadoEm || 0) };
  }
  return { usuarios, atualizadoEm: Math.max(a.atualizadoEm, b.atualizadoEm) };
}
// Surpresa: do gosto da pessoa (lista permanente, preferidas primeiro),
// sem repetir as ultimas tocadas nem bloqueada.
function escolherSurpresa(itens, urlsRecentes, bloqueadasUrls, rand) {
  const recentes = new Set(urlsRecentes || []);
  const bloqueadas = new Set(bloqueadasUrls || []);
  const candidatos = ordenarPreferidas(itens || [])
    .filter((i) => !recentes.has(i.tocarUrl || i.url) && !recentes.has(i.url) &&
      !bloqueadas.has(i.url) && !bloqueadas.has(i.tocarUrl));
  if (!candidatos.length) return null;
  const r = typeof rand === 'function' ? rand : Math.random;
  // Pesa pras preferidas: sorteia entre as 5 primeiras.
  const topo = candidatos.slice(0, 5);
  return topo[Math.floor(r() * topo.length)] || topo[0];
}

// --- v87 extras aprovados pelo senhor (tudo configuravel ligar/desligar) ---
const EXTRAS_PADRAO = {
  autocorrecao: true, // v107: ele se conserta sozinho (ordem do senhor); desliga no Menu > Extras
  abaixarVoz: false, // v92: abaixar-pra-ouvir nasce DESLIGADO (ordem do senhor: nada abaixa o volume sozinho sem ele pedir; liga no Menu > Extras)
  karaoke: true, duelo: true, genero: true, alarme: true, resumoNoite: true,
  boasVindasMusica: true, aniversarioMusica: true, enqueteVoz: true,
  sorteioVoz: true, avisaGalera: true, avisoLive: true, placarLive: true,
  clipar: true, aniversariante: true, dedicar: true, quemOuvindo: true,
  silencio: true, contagemLive: true, raid: true, adivinha: true,
  batalhaBandas: true, musicaDoDia: true, radio: false,
  crossfade: false, refrao: true, // v90: transicao de DJ nasce DESLIGADA (baixava o som sozinha no comeco/fim de cada musica; liga no Menu > Extras quem quiser) versao: true, descoberta: true,
  filaInteligente: false, salvaSessao: true, musicaDoJogo: true, modoShow: true,
  djVerdade: true, pedidoFoto: true, musicaFilme: true, maratona: true, galeraAma: true,
  perfilMusical: true,
  tocaIgualEle: true,
  compatibilidade: true,
  radioPessoal: true,
  bandaNova: true,
  memoriaSessao: true,
  favoritasAutomaticas: true,
  dueloGosto: true,
  galeraVoz: true,
  aniversarioMusical: true,
  evolucaoGosto: true,
  capricha: true, descobertaSegura: true, cartaSemana: true,
  meConhece: true, tituloMusical: true, minhaCara: true,
  semanaGenero: true, surpreendeDono: true, recadoMusical: true,
  cerebroHorario: true, antiRepeticao: true, leSala: true,
  modoSala: true, arquivoVivo: true, exportarLista: true,
  importarLista: true, limparLista: true, capitulosFila: true,
  umaDeCada: true, termometroPainel: true, climaSituacao: true,
  lembreteMusical: true, estatisticaServidor: true,
  todoMundoGuardou: true, sessaoAoVivo: true, voltaTempo: true,
};
const EXTRAS_NOMES = {
  autocorrecao: '🩺 Autocorreção (ele se conserta sozinho)',
  abaixarVoz: '🔉 Abaixar música quando falar',
  karaoke: '🎤 Karaokê', duelo: '⚔️ Duelo de DJs', genero: '🎸 Modo gênero',
  alarme: '⏰ Alarme musical', resumoNoite: '🌙 Resumo da noite',
  boasVindasMusica: '👋 Boas-vindas com preferida',
  aniversarioMusica: '🎂 Parabéns com música', enqueteVoz: '📊 Enquete por voz',
  sorteioVoz: '🎁 Sorteio no voz', avisaGalera: '📣 Avisa a galera',
  avisoLive: '🔴 Aviso de live', placarLive: '🏆 Placar da live',
  clipar: '✂️ Clipar momento', aniversariante: '🎂 Do aniversariante',
  dedicar: '💌 Dedicar música', quemOuvindo: '👂 Quem está ouvindo',
  silencio: '🤫 Silêncio/volta', contagemLive: '⏳ Contagem da live',
  raid: '🚨 Aviso de raid', adivinha: '❓ Adivinha a música',
  batalhaBandas: '🎸 Batalha de bandas', musicaDoDia: '📅 Música do dia',
  radio: '📻 Rádio do servidor', crossfade: '🎚️ Transição de DJ',
  refrao: '🎯 Toca no refrão', versao: '🎸 Versão ao vivo/acústica',
  descoberta: '🔭 Descoberta', filaInteligente: '🧠 Fila inteligente',
  salvaSessao: '💾 Salva essa sessão', musicaDoJogo: '🎮 Música do jogo',
  modoShow: '🎙️ Modo show', djVerdade: '🎧 DJ de verdade',
  pedidoFoto: '📸 Pedido por foto', musicaFilme: '🎬 Música do filme',
  maratona: '🏃 Maratona', galeraAma: '❤️ Só as que a galera ama',
  perfilMusical: '🎼 Perfil musical no privado',
  tocaIgualEle: '👥 Toca igual a ele',
  compatibilidade: '💘 Compatibilidade de gosto',
  radioPessoal: '📻 Rádio pessoal que aprende',
  bandaNova: '🆕 Indica banda nova',
  memoriaSessao: '🌙 Memória de sessão',
  favoritasAutomaticas: '⭐ Favoritas automáticas',
  dueloGosto: '⚔️ Duelo de gosto',
  galeraVoz: '🎧 Toca para a galera do voz',
  aniversarioMusical: '🎂 Aniversário musical',
  evolucaoGosto: '📈 Evolução do gosto',
  capricha: '✨ Capricha (melhor fila)', descobertaSegura: '🧭 Descoberta segura',
  cartaSemana: '💌 Carta da semana', todoMundoGuardou: '📌 A que todo mundo guardou',
  sessaoAoVivo: '🎤 Sessão ao vivo', voltaTempo: '⏳ Volta no tempo',
  meConhece: '🪞 Me conhece', tituloMusical: '🏅 Título musical',
  minhaCara: '🎯 Toca a minha cara', semanaGenero: '📅 Semana do gênero',
  surpreendeDono: '👑 Surpreende o dono', recadoMusical: '💌 Recado musical',
  cerebroHorario: '🧠 Cérebro musical por horário',
  antiRepeticao: '🔀 Anti-repetição inteligente', leSala: '👀 Lê a sala',
  modoSala: '🎉 Modos festa/conversa/live', arquivoVivo: '🗂️ Arquivo vivo',
  exportarLista: '📤 Exportar lista em arquivo',
  importarLista: '📥 Importar lista por link', limparLista: '🧹 Limpa minha lista',
  capitulosFila: '📖 Fila com capítulos', umaDeCada: '🎸 Só uma de cada banda',
  termometroPainel: '🌡️ Termômetro fogo/gelo no painel',
  climaSituacao: '🌈 Clima por situação', lembreteMusical: '⏰ Lembrete musical',
  estatisticaServidor: '📊 Estatística do servidor',
};
function normalizarExtras(dados) {
  const d = (dados && typeof dados === 'object') ? dados : {};
  const cfg = (d.config && typeof d.config === 'object') ? d.config : {};
  const config = {};
  for (const k of Object.keys(EXTRAS_PADRAO)) {
    config[k] = typeof cfg[k] === 'boolean' ? cfg[k] : EXTRAS_PADRAO[k];
  }
  const radioGrade = Array.isArray(d.radioGrade) ? d.radioGrade
    .filter((g) => g && Number.isFinite(Number(g.hora)) && g.genero)
    .map((g) => ({ hora: Math.max(0, Math.min(23, Math.floor(Number(g.hora)))),
      genero: normalizarFala(g.genero).split(' ')[0] || 'rock' }))
    .sort((a, b) => a.hora - b.hora) : [];
  return {
    config,
    alarmes: Array.isArray(d.alarmes) ? d.alarmes.filter((a) => a && Number(a.ts) > 0).slice(-50) : [],
    placarLive: (d.placarLive && typeof d.placarLive === 'object') ? d.placarLive : {},
    adivinhaPlacar: (d.adivinhaPlacar && typeof d.adivinhaPlacar === 'object') ? d.adivinhaPlacar : {},
    musicaDoDia: (d.musicaDoDia && typeof d.musicaDoDia === 'object') ? d.musicaDoDia : null,
    clips: Array.isArray(d.clips) ? d.clips.slice(-500) : [],
    radioGrade: radioGrade.length ? radioGrade : [
      { hora: 6, genero: 'rock' }, { hora: 12, genero: 'pop' },
      { hora: 18, genero: 'sertanejo' }, { hora: 22, genero: 'relax' }],
  };
}
// [v107-autocorrecao-core-inicio]
// v107 (ordem do senhor): IA/vigia DENTRO do Golem pra ele mesmo ir
// corrigindo os proprios erros quando comecarem a dar, direto, sem
// depender de chamarem o Jarvis. Regras de seguranca (nunca quebrar):
// - So correcoes CONHECIDAS e seguras, desta lista fechada. A IA
//   gratuita (Groq/Gemini que o bot ja tem) so DIAGNOSTICA e escolhe
//   uma correcao DA LISTA; resposta fora da lista e rejeitada.
// - NUNCA reescreve o proprio codigo sozinho, nunca mexe em chave,
//   nunca publica nada. Se precisar de mudanca de codigo, prepara o
//   diagnostico, registra e avisa no #golem-controle.
// - Cooldown e teto de tentativas: se corrigiu e o erro continua, ele
//   para de tentar e escala com diagnostico (nada de loop infinito).
const AUTOCORRECOES = {
  'reiniciar-escuta': 'refiz a escuta do canal de voz',
  'trocar-provedor-transcricao': 'troquei o provedor de transcricao (Groq/Gemini/local)',
  'encerrar-servidor-orfao': 'encerrei o servidor de transcricao orfao e subi o certo',
  'recriar-painel': 'recriei o painel Tocando agora',
  'limpar-fila-transcricao': 'destravei a fila de transcricao de voz',
  'restaurar-volume': 'restaurei o volume que estava preso',
  'destravar-fila-musica': 'destravei a fila de musica',
  'limpar-cache-busca': 'limpei so o cache vencido/falho de busca/stream (o valido fica quente)',
  'nenhuma': 'nenhuma correcao segura conhecida',
};
function sanitizarLogAutocorrecao(texto) {
  return String(texto || '')
    .replace(/Bearer\s+\S+/gi, 'Bearer [escondido]')
    .replace(/(token|api[_-]?key|senha|password|secret|authorization)\s*[:=]\s*\S+/gi, '$1=[escondido]')
    .replace(/[A-Za-z0-9_-]{40,}/g, '[escondido]')
    .slice(0, 600);
}
// Classifica um erro pelo texto do log -> correcao segura conhecida.
// null = desconhecido (vai pra IA diagnosticar; sem correcao, so avisa).
function classificarErroAutocorrecao(texto) {
  const t = String(texto || '').toLowerCase();
  if (/orfao|whisper residente nao respondeu|whisper residente nao subiu/.test(t)) {
    return { tipo: 'servidor-orfao', correcao: 'encerrar-servidor-orfao',
      rotulo: 'servidor de transcricao orfao/travado' };
  }
  if (/groq transcricao no limite|gemini transcricao no limite|whisper nao transcreveu|sem transcricao|transcricao suspeita/.test(t)) {
    return { tipo: 'transcricao', correcao: 'trocar-provedor-transcricao',
      rotulo: 'transcricao de voz falhando' };
  }
  if (/\[painel\]|painel.*(falhou|sumiu|outra musica)/.test(t)) {
    return { tipo: 'painel', correcao: 'recriar-painel',
      rotulo: 'painel Tocando agora com problema' };
  }
  if (/\[voz\]|conexao de voz|escuta|receiver|subscribe|nao consegui escutar|erro captura|erro fila/.test(t)) {
    return { tipo: 'escuta', correcao: 'reiniciar-escuta',
      rotulo: 'escuta do canal de voz falhando' };
  }
  if (/\[volume\]|volume preso|abaixou pedido-voz|abaixou modo-live/.test(t)) {
    return { tipo: 'volume', correcao: 'restaurar-volume',
      rotulo: 'volume preso/abaixando sozinho' };
  }
  if (/\[erro player\]|\[auto\] erro|fila.*trav|advancing/.test(t)) {
    return { tipo: 'fila-musica', correcao: 'destravar-fila-musica',
      rotulo: 'fila/player de musica travado' };
  }
  if (/\[ffmpeg\]|\[ytdlp\]|yt-dlp|ffmpeg/.test(t)) {
    return { tipo: 'ferramenta', correcao: 'limpar-cache-busca',
      rotulo: 'ferramenta de musica (ffmpeg/yt-dlp) falhando' };
  }
  return null;
}
// Decisao com cooldown + teto: agir, esperar ou escalar (parar e avisar).
function decidirAutocorrecao(estado, agora) {
  const e = estado || {};
  if (!e.ligado) return 'desligado';
  const tentativas = (e.tentativas || []).filter((ts) => agora - ts < 30 * 60 * 1000);
  if (tentativas.length >= 3) return 'escalar';
  if (e.ultimaCorrecaoEm && agora - e.ultimaCorrecaoEm < 3 * 60 * 1000) return 'esperar';
  return 'agir';
}
// Valida o diagnostico da IA: so aceita correcao da lista fechada.
function validarDiagnosticoAutocorrecao(textoIa) {
  try {
    const m = String(textoIa || '').match(/\{[\s\S]*\}/);
    if (!m) return null;
    const j = JSON.parse(m[0]);
    const correcao = String(j.correcao || 'nenhuma');
    if (!Object.prototype.hasOwnProperty.call(AUTOCORRECOES, correcao)) return null;
    return {
      causa: sanitizarLogAutocorrecao(String(j.causa || '')).slice(0, 300),
      correcao,
      precisaCodigo: !!j.precisa_codigo,
    };
  } catch (_) { return null; }
}
function montarAvisoAutocorrecao(info) {
  const i = info || {};
  if (i.escalou) {
    return '🩺 **Autocorreção do Golem** (v' + i.versao + ', PC ' + i.pc + ')\n' +
      'O problema **' + i.rotulo + '** continuou mesmo depois de eu tentar corrigir sozinho.\n' +
      (i.causa ? 'Diagnóstico da IA gratuita: ' + i.causa + '\n' : '') +
      'Isso parece precisar de ajuste no código — deixei tudo registrado em `autocorrecao.log` ' +
      'para o Jarvis corrigir. Não mexi em código nem em chave nenhuma.';
  }
  return '🩺 **Autocorreção do Golem** (v' + i.versao + ', PC ' + i.pc + ')\n' +
    'Notei **' + i.rotulo + '** se repetindo e já corrigi sozinho: ' +
    (AUTOCORRECOES[i.correcao] || i.correcao) + '.\n' +
    (i.causa ? 'Diagnóstico da IA gratuita: ' + i.causa + '\n' : '') +
    'Registrado em `autocorrecao.log`. Se voltar, tento de novo; se insistir, aviso aqui.';
}
// [v107-autocorrecao-core-fim]
const GENEROS_VOZ = {
  rock: 'rock classicos hits', metal: 'heavy metal hits', pop: 'pop hits atuais',
  sertanejo: 'sertanejo hits', pagode: 'pagode hits', funk: 'funk hits',
  rap: 'rap hip hop hits', eletronica: 'musica eletronica hits',
  relax: 'musicas relaxantes calmas acusticas', mpb: 'mpb classicos',
  gospel: 'gospel louvores', forro: 'forro hits', reggae: 'reggae hits',
  jazz: 'jazz classicos', blues: 'blues classicos', anime: 'aberturas de anime',
  games: 'musicas de jogos games trilha', lofi: 'lofi beats estudar',
};
function consultaGenero(genero) {
  const chave = normalizarFala(genero || '').split(' ')[0];
  return GENEROS_VOZ[chave] || ('musicas de ' + chave + ' hits');
}
function generoDaRadio(grade, hora) {
  const g = (Array.isArray(grade) && grade.length ? grade : normalizarExtras(null).radioGrade)
    .slice().sort((a, b) => a.hora - b.hora);
  let atual = g[g.length - 1];
  for (const item of g) if (Number(hora) >= item.hora) atual = item;
  return atual ? atual.genero : 'rock';
}
// "alarme pras 7" / "7 e meia" / "19:30" / "daqui a 20 minutos"
function parseAlarmeVoz(texto, agora) {
  const t = normalizarFala(texto);
  const base = new Date(Number(agora) || Date.now());
  const daqui = t.match(/daqui a? ?(\d{1,3}) (minutos|minuto|min|horas|hora|h)\b/);
  if (daqui) {
    const n = Number(daqui[1]);
    const ms = /hora|^h$/.test(daqui[2]) ? n * 3600000 : n * 60000;
    return base.getTime() + ms;
  }
  const hm = t.match(/\b(?:pras?|para as|as|a|de)? ?(\d{1,2})(?:[:h ](\d{2}))?\b/);
  if (!hm) return null;
  let hora = Number(hm[1]);
  let minuto = hm[2] ? Number(hm[2]) : (/e meia/.test(t) ? 30 : 0);
  if (/da noite|a noite/.test(t) && hora < 12) hora += 12;
  if (/da tarde/.test(t) && hora < 12) hora += 12;
  if (hora > 23 || minuto > 59) return null;
  const alvo = new Date(base);
  alvo.setHours(hora, minuto, 0, 0);
  if (alvo.getTime() <= base.getTime()) alvo.setDate(alvo.getDate() + 1);
  return alvo.getTime();
}
function resumoNoiteDados(historico, pedidos, agora) {
  const ts = Number(agora) || Date.now();
  const corte = ts - 18 * 60 * 60 * 1000;
  const tocadas = (historico || []).filter((h) => h && h.title &&
    (!h.tocadaEm || Number(h.tocadaEm) >= corte));
  const porMusica = new Map(), porPessoa = new Map();
  for (const h of tocadas) {
    porMusica.set(h.title, (porMusica.get(h.title) || 0) + 1);
    if (h.pedidoPor) {
      const atual = porPessoa.get(String(h.pedidoPor)) ||
        { userId: String(h.pedidoPor), nome: h.pedidoPorNome || '', total: 0 };
      atual.total++; porPessoa.set(String(h.pedidoPor), atual);
    }
  }
  for (const p of ((pedidos && pedidos.pedidos) || [])) {
    if (!p || Number(p.ts) < corte) continue;
    const atual = porPessoa.get(String(p.userId)) ||
      { userId: String(p.userId), nome: p.nome || '', total: 0 };
    atual.total++; if (p.nome) atual.nome = p.nome;
    porPessoa.set(String(p.userId), atual);
  }
  return {
    totalTocadas: tocadas.length,
    topMusicas: [...porMusica.entries()].map(([titulo, total]) => ({ titulo, total }))
      .sort((a, b) => b.total - a.total).slice(0, 5),
    topPessoas: [...porPessoa.values()].sort((a, b) => b.total - a.total).slice(0, 5),
  };
}
function escolherMusicaDoDia(itens, dataStr) {
  const lista = (itens || []).filter((i) => i && (i.titulo || i.title));
  if (!lista.length) return null;
  let hash = 0;
  const chave = String(dataStr || '');
  for (let i = 0; i < chave.length; i++) hash = ((hash * 31) + chave.charCodeAt(i)) >>> 0;
  return lista[hash % lista.length];
}
function chuteAdivinha(chute, titulo) {
  const c = normalizarFala(chute), t = normalizarFala(limparTituloBusca(titulo));
  if (!c || !t || c.length < 3) return false;
  if (t.includes(c) || c.includes(t)) return true;
  const palavras = t.split(' ').filter((w) => w.length >= 4);
  if (!palavras.length) return false;
  const acertos = palavras.filter((w) => c.split(' ').includes(w)).length;
  return acertos >= Math.max(1, Math.ceil(palavras.length / 2));
}
function vencedorVotacao(opcoes, votos) {
  const contagem = (opcoes || []).map((_, i) =>
    Object.values(votos || {}).filter((v) => Number(v) === i).length);
  let vencedor = 0;
  contagem.forEach((n, i) => { if (n > contagem[vencedor]) vencedor = i; });
  return { vencedor, contagem };
}
function placarOrdenado(dados) {
  return Object.entries(dados || {})
    .map(([userId, d]) => ({ userId, nome: (d && d.nome) || '', total: Number(d && d.total) || 0 }))
    .filter((x) => x.total > 0).sort((a, b) => b.total - a.total).slice(0, 10);
}
// Linha do stderr do ffmpeg/yt-dlp: aviso normal x erro de verdade.
function classificarLinhaStderr(linha) {
  const t = String(linha || '');
  if (/estimating duration|invalid data found when processing input|non-monotonous|timestamp|deprecated|warning|option .* not found|does not contain|parser not found|consider increasing|unable to|error parsing|moov atom not found|connection (reset|timed out)|http error 4|403|429|sign in to confirm|video unavailable|private video|members-only|age.restricted/i.test(t)) {
    // Indisponivel/403 do video e problema da faixa, nao do PC: nao alarma.
    return 'ignorar';
  }
  if (/\berror\b|failed|no such file|permission denied|invalid argument|could not|unable to open/i.test(t)) return 'erro';
  return 'ignorar';
}
// Letra sincronizada (LRC) do LRCLIB: [{seg, texto}]
function parseLetraSincronizada(lrc) {
  const linhas = [];
  for (const linha of String(lrc || '').split(/\r?\n/)) {
    const m = linha.match(/\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
    if (m) linhas.push({ seg: Number(m[1]) * 60 + Number(m[2]), texto: m[3].trim() });
  }
  return linhas.sort((a, b) => a.seg - b.seg);
}

// Fila inteligente: revezamento — quem pediu muito espera a vez dos outros.
// Round-robin por pedidoPor, preservando a ordem dentro de cada pessoa.
function filaInteligenteOrdenar(queue) {
  const porPessoa = new Map();
  for (const t of (queue || [])) {
    const chave = String((t && t.pedidoPor) || 'sem-dono');
    if (!porPessoa.has(chave)) porPessoa.set(chave, []);
    porPessoa.get(chave).push(t);
  }
  const filas = [...porPessoa.values()];
  const saida = [];
  let restam = true;
  while (restam) {
    restam = false;
    for (const fila of filas) {
      if (fila.length) { saida.push(fila.shift()); restam = true; }
    }
  }
  return saida;
}
// "Toca no refrao": parte boa estimada (sem analise de audio, honesto):
// ~32% da musica, entre 25s e 75s.
function posicaoRefrao(duracaoSeg) {
  const d = Number(duracaoSeg) || 0;
  if (d <= 60) return Math.max(5, Math.floor(d * 0.3));
  return Math.max(25, Math.min(75, Math.floor(d * 0.32)));
}
function consultaDescoberta(tipo, decada) {
  if (tipo === 'lancamentos') return 'lancamentos musicais novos hits ' + new Date().getFullYear();
  if (tipo === 'decada') return 'classicos dos anos ' + (decada || '2000') + ' hits';
  if (tipo === 'classicos') return 'classicos eternos hits de todos os tempos';
  return 'musicas novas desconhecidas boas descoberta';
}

// --- v88 aprovados: DJ de verdade, foto, filme, maratona, galera ama ---
// Energia do canal: sinais simples e honestos (gente no voz, pedidos e
// musicas recentes, fila). Animado sobe o ritmo; esfriou troca o estilo.
function energiaCanal(sinais) {
  const d = sinais || {};
  const pessoas = Math.max(0, Number(d.pessoasVoz) || 0);
  const recentes = Math.max(0, Number(d.tocadasRecentes) || 0);
  const fila = Math.max(0, Number(d.tamanhoFila) || 0);
  const pedidos = Math.max(0, Number(d.pedidosRecentes) || 0);
  const pontos = pessoas * 2 + recentes + Math.min(fila, 10) + pedidos * 2;
  const nivel = pontos >= 14 ? 'animado' : (pontos <= 5 ? 'esfriou' : 'normal');
  return { nivel, pontos };
}
// Estilo da pessoa: artistas que ela guarda/poe (titulo "Artista - Musica").
function estiloDaPessoa(itensLista, historicoPessoa) {
  const contagem = new Map();
  const somar = (titulo, peso) => {
    const t = String(titulo || '');
    const artista = t.includes(' - ') ? t.split(' - ')[0].trim() : '';
    if (!artista || artista.length < 2 || artista.length > 40) return;
    if (/official|audio|video|lyrics|vevo/i.test(artista)) return;
    contagem.set(artista, (contagem.get(artista) || 0) + peso);
  };
  for (const i of ordenarPreferidas(itensLista || [])) {
    somar(i.titulo || i.title, 2 + pontuacaoPreferida(i));
  }
  for (const h of (historicoPessoa || [])) somar(h && h.title, 2);
  const artistas = [...contagem.entries()].sort((a, b) => b[1] - a[1])
    .slice(0, 4).map(([nome]) => nome);
  return { artistas };
}
function consultaDjVerdade(estilo, energia, seed) {
  const artistas = (estilo && estilo.artistas) || [];
  const nivel = (energia && energia.nivel) || 'normal';
  const clima = nivel === 'animado' ? 'hits animados energia festa'
    : (nivel === 'esfriou' ? 'acustico relaxante classicos' : 'hits boas');
  if (!artistas.length) return 'musicas ' + clima;
  // Gira entre os artistas favoritos (seed = hora + total de pedidos):
  // variedade de verdade, sem cair sempre nas mesmas duas bandas.
  const giro = Math.abs(Math.floor(Number(seed) || 0)) % Math.min(artistas.length, 4);
  const escolhidos = [artistas[giro], artistas[(giro + 1) % artistas.length]]
    .filter((v, i, arr) => v && arr.indexOf(v) === i);
  return escolhidos.join(' ') + ' musicas parecidas ' + clima;
}
function escolherDjVerdade(candidatas, urlsRecentes, bloqueadasUrls) {
  const recentes = new Set(urlsRecentes || []);
  const bloqueadas = new Set(bloqueadasUrls || []);
  return (candidatas || []).find((t) => t && t.url &&
    !recentes.has(t.url) && !bloqueadas.has(t.url)) || null;
}
function consultaFilme(nome) {
  return String(nome || '').trim() + ' trilha sonora tema principal soundtrack';
}
function consultaMaratona(artista) {
  return String(artista || '').trim() + ' discografia album completo full album';
}
// Mais guardadas do servidor: soma as listas de todo mundo por musica.
function maisGuardadasServidor(dadosLista, limite) {
  const d = normalizarDadosLista(dadosLista);
  const porUrl = new Map();
  for (const lista of Object.values(d.usuarios)) {
    for (const i of lista.itens) {
      const chave = i.tocarUrl || i.url;
      const atual = porUrl.get(chave) || { url: i.url, tocarUrl: chave,
        titulo: i.titulo, thumbnail: i.thumbnail || null, guardadas: 0, tocadas: 0, pessoas: 0 };
      atual.guardadas += Math.max(1, Number(i.vezesGuardada) || 0);
      atual.tocadas += Number(i.vezesTocada) || 0;
      atual.pessoas += 1;
      porUrl.set(chave, atual);
    }
  }
  return [...porUrl.values()]
    .map((x) => ({ ...x, pontos: x.pessoas * 3 + x.guardadas + x.tocadas * 2 }))
    .sort((a, b) => b.pontos - a.pontos)
    .slice(0, Math.max(1, Number(limite) || 10));
}
function pedidoFotoValido(anexo) {
  if (!anexo || !anexo.url) return false;
  const tipo = String(anexo.contentType || anexo.content_type || '');
  if (tipo && !/^image\//i.test(tipo)) return false;
  if (!tipo && !/\.(png|jpe?g|webp|gif)(\?|$)/i.test(String(anexo.url))) return false;
  const tamanho = Number(anexo.size) || 0;
  return tamanho <= 8 * 1024 * 1024;
}
function extrairMusicaFotoTexto(texto) {
  const t = String(texto || '').trim();
  const m = t.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const o = JSON.parse(m[0]);
      const artista = String(o.artista || o.artist || '').trim();
      const titulo = String(o.titulo || o.title || o.musica || '').trim();
      if (titulo) return artista ? artista + ' - ' + titulo : titulo;
      return null;
    } catch (_) {}
  }
  const linha = t.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] || '';
  if (/nao (consegui|identifiquei|sei)|nenhuma musica/i.test(normalizarFala(linha))) return null;
  return linha.length >= 3 && linha.length <= 120 ? linha : null;
}

// Historico PERMANENTE de pedidos por pessoa (v88, detalhe do senhor):
// todas as musicas que ela ja pediu desde ja, agregado por musica/artista,
// sincronizando entre PCs. E a memoria de gosto do DJ de verdade.
function artistaDoTitulo(titulo) {
  const t = String(titulo || '');
  const artista = t.includes(' - ') ? t.split(' - ')[0].trim() : '';
  if (!artista || artista.length < 2 || artista.length > 40) return '';
  if (/official|audio|video|lyrics|vevo/i.test(artista)) return '';
  return artista;
}
function normalizarHistoricoPedidos(dados) {
  const d = (dados && typeof dados === 'object') ? dados : {};
  const usuarios = {};
  if (d.usuarios && typeof d.usuarios === 'object') {
    for (const [uid, u] of Object.entries(d.usuarios)) {
      if (!uid || !u || typeof u !== 'object') continue;
      const musicas = {};
      if (u.musicas && typeof u.musicas === 'object') {
        for (const [url, m] of Object.entries(u.musicas)) {
          if (!url || !m) continue;
          musicas[String(url)] = { titulo: String(m.titulo || url).slice(0, 200),
            vezes: Math.max(1, Number(m.vezes) || 1),
            primeiraVez: Number(m.primeiraVez) || 0,
            ultimaVez: Number(m.ultimaVez) || 0 };
        }
      }
      const lista = Object.entries(musicas)
        .sort((a, b) => b[1].ultimaVez - a[1].ultimaVez).slice(0, 2000);
      const artistas = {};
      let total = 0;
      for (const [, m] of lista) {
        total += m.vezes;
        const a = artistaDoTitulo(m.titulo);
        if (a) artistas[a] = (artistas[a] || 0) + m.vezes;
      }
      usuarios[String(uid)] = { nome: String(u.nome || ''),
        totalPedidos: Math.max(total, Number(u.totalPedidos) || 0),
        musicas: Object.fromEntries(lista), artistas,
        atualizadoEm: Number(u.atualizadoEm) || 0 };
    }
  }
  return { usuarios, atualizadoEm: Number(d.atualizadoEm) || 0 };
}
function registrarHistoricoPedido(dados, userId, nome, track, agora) {
  const ts = Number(agora) || Date.now();
  const d = normalizarHistoricoPedidos(dados);
  const uid = String(userId || '');
  if (!uid || !track || !(track.url || track.tocarUrl)) return { ok: false, dados: d };
  const u = d.usuarios[uid] || { nome: '', totalPedidos: 0, musicas: {}, artistas: {}, atualizadoEm: 0 };
  const url = String(track.url || track.tocarUrl);
  const atual = u.musicas[url] || { titulo: String(track.title || track.titulo || url).slice(0, 200),
    vezes: 0, primeiraVez: ts, ultimaVez: ts };
  atual.vezes += 1;
  atual.ultimaVez = ts;
  if (track.title || track.titulo) atual.titulo = String(track.title || track.titulo).slice(0, 200);
  u.musicas[url] = atual;
  if (nome) u.nome = String(nome);
  u.atualizadoEm = ts;
  d.usuarios[uid] = u;
  d.atualizadoEm = ts;
  return { ok: true, dados: normalizarHistoricoPedidos(d) };
}
function mesclarHistoricoPedidos(local, remoto) {
  const a = normalizarHistoricoPedidos(local), b = normalizarHistoricoPedidos(remoto);
  const usuarios = {};
  for (const uid of new Set([...Object.keys(a.usuarios), ...Object.keys(b.usuarios)])) {
    const ua = a.usuarios[uid] || { musicas: {} }, ub = b.usuarios[uid] || { musicas: {} };
    const musicas = {};
    for (const url of new Set([...Object.keys(ua.musicas || {}), ...Object.keys(ub.musicas || {})])) {
      const ma = (ua.musicas || {})[url], mb = (ub.musicas || {})[url];
      if (!ma) { musicas[url] = mb; continue; }
      if (!mb) { musicas[url] = ma; continue; }
      musicas[url] = { titulo: mb.ultimaVez >= ma.ultimaVez ? mb.titulo : ma.titulo,
        vezes: Math.max(ma.vezes, mb.vezes),
        primeiraVez: Math.min(ma.primeiraVez || mb.primeiraVez, mb.primeiraVez || ma.primeiraVez),
        ultimaVez: Math.max(ma.ultimaVez, mb.ultimaVez) };
    }
    usuarios[uid] = { nome: ub.nome || ua.nome || '',
      totalPedidos: Math.max(ua.totalPedidos || 0, ub.totalPedidos || 0),
      musicas, atualizadoEm: Math.max(ua.atualizadoEm || 0, ub.atualizadoEm || 0) };
  }
  return normalizarHistoricoPedidos({ usuarios,
    atualizadoEm: Math.max(a.atualizadoEm, b.atualizadoEm) });
}
// Variedade que a pessoa mais gosta: artistas do registro inteiro,
// ponderados por vezes pedidas; seed gira a escolha pra nao repetir sempre.
function estiloDoRegistro(registroUsuario, itensLista) {
  const contagem = new Map();
  const artistas = (registroUsuario && registroUsuario.artistas) || {};
  for (const [nome, vezes] of Object.entries(artistas)) {
    contagem.set(nome, (contagem.get(nome) || 0) + Number(vezes || 0) * 2);
  }
  for (const i of ordenarPreferidas(itensLista || [])) {
    const a = artistaDoTitulo(i.titulo || i.title);
    if (a) contagem.set(a, (contagem.get(a) || 0) + 2 + pontuacaoPreferida(i));
  }
  const ordenados = [...contagem.entries()].sort((x, y) => y[1] - x[1]);
  return { artistas: ordenados.slice(0, 6).map(([n]) => n),
    variedade: ordenados.length,
    totalPedidos: Number(registroUsuario && registroUsuario.totalPedidos) || 0 };
}

// --- Gosto/perfil/sessao (v88) ---
function graficoBarras(itens, largura) {
  const max = Math.max(1, ...(itens || []).map((i) => Number(i.valor) || 0));
  return (itens || []).map((i) => {
    const n = Math.max(1, Math.round((Number(i.valor) || 0) / max * (largura || 12)));
    return '█'.repeat(n) + ' ' + i.nome + ' (' + (Number(i.valor) || 0) + ')';
  }).join('\n');
}
function perfilMusicalTexto(registro, nome) {
  const artistas = Object.entries((registro && registro.artistas) || {})
    .sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([n, v]) => ({ nome: n, valor: v }));
  const total = Number(registro && registro.totalPedidos) || 0;
  if (!artistas.length || !total) {
    return '🎼 **' + nome + '**, ainda estou aprendendo seu gosto: pede umas músicas '
      + 'que eu guardo tudo no seu registro e monto seu perfil.';
  }
  return '🎼 **Perfil musical de ' + nome + '**\n'
    + total + ' pedidos no registro • ' + artistas.length + ' bandas no topo\n\n'
    + graficoBarras(artistas, 12)
    + '\n\nSeu estilo é puxado para **' + artistas[0].nome + '**'
    + (artistas[1] ? ', com **' + artistas[1].nome + '** logo atrás' : '') + '.';
}
function compatibilidadeGosto(regA, regB) {
  const a = (regA && regA.artistas) || {}, b = (regB && regB.artistas) || {};
  const nomes = new Set([...Object.keys(a), ...Object.keys(b)]);
  if (!nomes.size || !Object.keys(a).length || !Object.keys(b).length) {
    return { porcentagem: 0, emComum: [], suficiente: false };
  }
  let inter = 0, uniao = 0;
  const emComum = [];
  for (const n of nomes) {
    inter += Math.min(a[n] || 0, b[n] || 0);
    uniao += Math.max(a[n] || 0, b[n] || 0);
    if (a[n] && b[n]) emComum.push(n);
  }
  return { porcentagem: uniao ? Math.round(inter / uniao * 100) : 0,
    emComum: emComum.slice(0, 5), suficiente: true };
}
function misturaGostos(registros, limite) {
  const contagem = new Map();
  for (const reg of registros || []) {
    for (const [nome, vezes] of Object.entries((reg && reg.artistas) || {})) {
      contagem.set(nome, (contagem.get(nome) || 0) + Number(vezes || 0));
    }
  }
  return [...contagem.entries()].sort((x, y) => y[1] - x[1])
    .slice(0, limite || 6).map(([nome, valor]) => ({ nome, valor }));
}
function favoritasAutomaticasDe(registro, bloqueadasUrls, limite) {
  const bloq = new Set(bloqueadasUrls || []);
  return Object.entries((registro && registro.musicas) || {})
    .filter(([url, m]) => !bloq.has(url) && !(Number(m.puladas) > 0))
    .sort((a, b) => b[1].vezes - a[1].vezes || b[1].ultimaVez - a[1].ultimaVez)
    .slice(0, limite || 10)
    .map(([url, m]) => ({ url, titulo: m.titulo, vezes: m.vezes }));
}
function evolucaoGostoTexto(registro, nome, agora) {
  const musicas = Object.values((registro && registro.musicas) || {});
  if (musicas.length < 3) {
    return '📈 **' + nome + '**, seu registro ainda é novo: conforme você pede, '
      + 'eu guardo a data de cada música e mostro como seu gosto evoluiu.';
  }
  const ts = Number(agora) || Date.now();
  const corte = ts - 180 * 24 * 3600 * 1000;
  const antes = {}, agoraArt = {};
  for (const m of musicas) {
    const a = artistaDoTitulo(m.titulo);
    if (!a) continue;
    if (m.primeiraVez && m.primeiraVez < corte) antes[a] = (antes[a] || 0) + m.vezes;
    else agoraArt[a] = (agoraArt[a] || 0) + m.vezes;
  }
  const topo = (o) => Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, 4)
    .map(([n, v]) => ({ nome: n, valor: v }));
  const aT = topo(antes), bT = topo(agoraArt);
  return '📈 **Evolução do gosto de ' + nome + '**\n\n**Antes:**\n'
    + (aT.length ? graficoBarras(aT, 10) : '(registro começando)')
    + '\n\n**Agora:**\n' + (bT.length ? graficoBarras(bT, 10) : '(sem pedidos recentes)');
}
function primeiraMusicaRegistro(registro) {
  const lista = Object.entries((registro && registro.musicas) || {})
    .filter(([, m]) => m.primeiraVez)
    .sort((a, b) => a[1].primeiraVez - b[1].primeiraVez);
  if (!lista.length) return null;
  return { url: lista[0][0], titulo: lista[0][1].titulo, quando: lista[0][1].primeiraVez };
}
function ehAniversarioEntrada(joinedAt, agora) {
  if (!joinedAt) return false;
  const j = new Date(joinedAt), h = new Date(Number(agora) || Date.now());
  return j.getDate() === h.getDate() && j.getMonth() === h.getMonth()
    && h.getFullYear() > j.getFullYear();
}
// Memoria de sessao: faixas por noite (data), pra recriar noite boa.
function normalizarSessoes(dados) {
  const d = (dados && typeof dados === 'object') ? dados : {};
  const noites = {};
  if (d.noites && typeof d.noites === 'object') {
    for (const [data, n] of Object.entries(d.noites)) {
      if (!n || !Array.isArray(n.faixas)) continue;
      noites[data] = { faixas: n.faixas.filter((f) => f && f.url).slice(0, 60)
        .map((f) => ({ titulo: String(f.titulo || '').slice(0, 200), url: String(f.url) })),
        atualizadoEm: Number(n.atualizadoEm) || 0 };
    }
  }
  const chaves = Object.keys(noites).sort().slice(-30);
  return { noites: Object.fromEntries(chaves.map((k) => [k, noites[k]])) };
}
function registrarSessaoFaixa(dados, track, agora) {
  const ts = Number(agora) || Date.now();
  const data = new Date(ts).toISOString().slice(0, 10);
  const d = normalizarSessoes(dados);
  if (!track || !track.url) return { ok: false, dados: d };
  const noite = d.noites[data] || { faixas: [], atualizadoEm: 0 };
  if (!noite.faixas.some((f) => f.url === track.url)) {
    noite.faixas.push({ titulo: String(track.title || track.titulo || '').slice(0, 200), url: String(track.url) });
  }
  noite.atualizadoEm = ts;
  d.noites[data] = noite;
  return { ok: true, dados: normalizarSessoes(d) };
}
function melhorNoiteAnterior(dados, agora) {
  const hoje = new Date(Number(agora) || Date.now()).toISOString().slice(0, 10);
  const d = normalizarSessoes(dados);
  const candidatas = Object.entries(d.noites)
    .filter(([data, n]) => data < hoje && n.faixas.length >= 3)
    .sort((a, b) => b[1].faixas.length - a[1].faixas.length || b[0].localeCompare(a[0]));
  if (!candidatas.length) return null;
  return { data: candidatas[0][0], faixas: candidatas[0][1].faixas };
}

// --- Leva capricha/carta/tempo (v88) ---
function maisOuvidasSemana(registro, agora, limite) {
  const corte = (Number(agora) || Date.now()) - 7 * 24 * 3600 * 1000;
  return Object.entries((registro && registro.musicas) || {})
    .filter(([, m]) => m.ultimaVez >= corte)
    .sort((a, b) => b[1].vezes - a[1].vezes || b[1].ultimaVez - a[1].ultimaVez)
    .slice(0, limite || 5)
    .map(([url, m]) => ({ url, titulo: m.titulo, vezes: m.vezes }));
}
function cartaSemanaTexto(registro, nome, agora) {
  const top = maisOuvidasSemana(registro, agora, 5);
  const estilo = estiloDoRegistro(registro, []);
  if (!top.length) {
    return '💌 **Carta da semana de ' + nome + '**\n\nEssa semana você não pediu '
      + 'música ainda. Pede umas que na próxima carta eu trago suas mais ouvidas '
      + 'e uma indicação no seu estilo.';
  }
  return '💌 **Carta da semana de ' + nome + '**\n\nSuas 5 mais ouvidas da semana:\n'
    + top.map((m, i) => (i + 1) + '. **' + m.titulo + '** (' + m.vezes + 'x)').join('\n')
    + '\n\n🎁 Indicação pra você: algo no estilo de **' +
    (estilo.artistas[0] || 'quem você ama') + '**, que você ainda não conhece — '
    + 'fala "Golem, me indica uma banda nova" que eu toco.';
}
function maisGuardadaSemana(dadosLista, agora) {
  const corte = (Number(agora) || Date.now()) - 7 * 24 * 3600 * 1000;
  const contagem = new Map();
  for (const lista of Object.values((dadosLista && dadosLista.usuarios) || {})) {
    for (const item of lista.itens || []) {
      if (item.criadoEm && item.criadoEm < corte) continue;
      const url = item.tocarUrl || item.url;
      if (!url) continue;
      const atual = contagem.get(url) || { url, titulo: item.titulo || url, pessoas: 0 };
      atual.pessoas += 1;
      contagem.set(url, atual);
    }
  }
  const ordenadas = [...contagem.values()].sort((a, b) => b.pessoas - a.pessoas);
  return ordenadas[0] || null;
}
function epocaQueMaisPedia(registro) {
  const porMes = new Map();
  for (const m of Object.values((registro && registro.musicas) || {})) {
    if (!m.primeiraVez) continue;
    const d = new Date(m.primeiraVez);
    const chave = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    porMes.set(chave, (porMes.get(chave) || 0) + m.vezes);
  }
  const ordenados = [...porMes.entries()].sort((a, b) => b[1] - a[1]);
  if (!ordenados.length) return null;
  const [anoMes, pedidos] = ordenados[0];
  const musicas = Object.entries((registro && registro.musicas) || {})
    .filter(([, m]) => {
      if (!m.primeiraVez) return false;
      const d = new Date(m.primeiraVez);
      return (d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')) === anoMes;
    })
    .sort((a, b) => b[1].vezes - a[1].vezes).slice(0, 10)
    .map(([url, m]) => ({ url, titulo: m.titulo, vezes: m.vezes }));
  return { anoMes, pedidos, musicas };
}
function intercalarDescobertaSegura(conhecidas, novas) {
  const fila = [];
  let i = 0, j = 0;
  while (i < (conhecidas || []).length || j < (novas || []).length) {
    for (let k = 0; k < 5 && i < conhecidas.length; k++) fila.push(conhecidas[i++]);
    if (j < (novas || []).length) fila.push(novas[j++]);
    if (i >= conhecidas.length && j < (novas || []).length && fila.length > 20) break;
  }
  return fila;
}

// --- Leva me conhece/titulo/cara (v88) ---
function tituloMusicalDe(registro) {
  const estilo = estiloDoRegistro(registro, []);
  const total = estilo.totalPedidos;
  if (!estilo.artistas.length || !total) return { titulo: '🌱 Aprendiz do som', nivel: 0 };
  const top = estilo.artistas[0];
  const nivel = total >= 200 ? 5 : total >= 100 ? 4 : total >= 50 ? 3 : total >= 20 ? 2 : 1;
  const nomes = ['', '🎧 Ouvinte de ' + top, '🔥 Fã declarado de ' + top,
    '⭐ Conhecedor de ' + top, '👑 Lenda do ' + top, '🏆 Mito vivo do ' + top];
  return { titulo: nomes[nivel], nivel, banda: top, totalPedidos: total,
    variedade: estilo.variedade };
}
function fraseMeConhece(registro, nome) {
  const estilo = estiloDoRegistro(registro, []);
  if (!estilo.artistas.length) {
    return '🪞 **' + nome + '**, ainda estou te conhecendo: pede umas músicas '
      + 'que eu guardo tudo e te descrevo pelo seu gosto.';
  }
  const titulo = tituloMusicalDe(registro);
  const segunda = estilo.artistas[1];
  return '🪞 **Eu te conheço, ' + nome + ':** você é ' + titulo.titulo +
    ' — ' + estilo.totalPedidos + ' pedidos no registro, ' + estilo.variedade +
    ' bandas no seu mundo. Seu coração bate por **' + estilo.artistas[0] + '**' +
    (segunda ? ', mas **' + segunda + '** sempre aparece quando você quer variar' : '') +
    '. Quando você fala "toca uma que eu vou gostar", eu já sei o caminho.';
}
function generoDaSemanaAtual(agora) {
  const generos = ['rock', 'metal', 'pop', 'rap', 'eletronica', 'mpb', 'reggae'];
  const semana = Math.floor((Number(agora) || Date.now()) / (7 * 24 * 3600 * 1000));
  return generos[Math.abs(semana) % generos.length];
}
function normalizarRecados(dados) {
  const d = (dados && typeof dados === 'object') ? dados : {};
  const recados = Array.isArray(d.recados) ? d.recados
    .filter((r) => r && r.paraId && r.pedido)
    .map((r) => ({ paraId: String(r.paraId), paraNome: String(r.paraNome || ''),
      deId: String(r.deId || ''), deNome: String(r.deNome || ''),
      pedido: String(r.pedido).slice(0, 120), criadoEm: Number(r.criadoEm) || 0 }))
    .slice(-50) : [];
  return { recados };
}

// --- Leva cerebro/sala/arquivo (v88) ---
function cerebroHorario(hora) {
  const h = ((Number(hora) || 0) % 24 + 24) % 24;
  if (h >= 6 && h < 11) return { periodo: 'manhã', clima: 'leve acustico bom dia energia suave', volumeSugerido: 80 };
  if (h >= 11 && h < 17) return { periodo: 'tarde', clima: 'hits boas energia', volumeSugerido: 100 };
  if (h >= 17 && h < 22) return { periodo: 'noite', clima: 'hits animados festa energia', volumeSugerido: 120 };
  if (h >= 22 || h < 2) return { periodo: 'noite de live', clima: 'hits animados rock energia festa', volumeSugerido: 110 };
  return { periodo: 'madrugada', clima: 'relaxante acustico calmo lofi', volumeSugerido: 60 };
}
function idiomaProvavel(titulo) {
  const t = String(titulo || '').toLowerCase();
  if (/\b(ao vivo|acustico|coracao|voce|amor|saudade|noite|vida)\b/.test(t)) return 'portugues';
  if (/\b(the|love|night|heart|live|official|audio|feat)\b/.test(t)) return 'ingles';
  return 'outro';
}
function epocaProvavel(titulo) {
  const m = String(titulo || '').match(/\b(19[6-9]\d|20[0-2]\d)\b/);
  return m ? m[1].slice(0, 3) + '0s' : '';
}
// Anti-repeticao inteligente: pontua candidatas contra as ultimas tocadas,
// alternando banda, epoca e idioma. Menor penalidade vence.
function escolherAntiRepeticao(candidatas, ultimas) {
  const lista = (candidatas || []).filter((c) => c && c.url);
  if (!lista.length) return null;
  const recentes = (ultimas || []).slice(0, 5);
  const bandas = new Set(recentes.map((t) => artistaDoTitulo(t.title || t.titulo)).filter(Boolean));
  const idiomas = recentes.map((t) => idiomaProvavel(t.title || t.titulo));
  const epocas = new Set(recentes.map((t) => epocaProvavel(t.title || t.titulo)).filter(Boolean));
  const urls = new Set(recentes.map((t) => t.url));
  let melhor = null, melhorNota = Infinity;
  for (const c of lista) {
    if (urls.has(c.url)) continue;
    let nota = 0;
    const banda = artistaDoTitulo(c.title || c.titulo);
    if (banda && bandas.has(banda)) nota += 10;
    if (idiomas[0] && idiomaProvavel(c.title || c.titulo) === idiomas[0]) nota += 3;
    const ep = epocaProvavel(c.title || c.titulo);
    if (ep && epocas.has(ep)) nota += 4;
    if (nota < melhorNota) { melhorNota = nota; melhor = c; }
  }
  return melhor || lista[0];
}
function textoLeSala(dados) {
  const d = dados || {};
  const energia = d.energia || { nivel: 'normal', pontos: 0 };
  const cerebro = cerebroHorario(d.hora);
  return '👀 **Lendo a sala:** ' + (d.pessoasNoVoz || 0) + ' pessoa(s) no voz, canal **' +
    energia.nivel + '** (' + energia.pontos + ' pontos de energia), fila com ' +
    (d.tamanhoFila || 0) + ' música(s)' +
    (d.modoSala ? ', modo **' + d.modoSala + '** ligado' : '') +
    '.\n🧠 Pelo horário (' + cerebro.periodo + '), o clima ideal é: ' + cerebro.clima +
    '.\n🎵 ' + (d.proxima ? 'A próxima é **' + d.proxima + '**.'
      : 'Fila vazia: o DJ escolhe pelo gosto de quem está aqui.');
}
function arquivoVivoTexto(sessoes, quando, agora) {
  const ts = Number(agora) || Date.now();
  const alvo = new Date(quando === 'ontem' ? ts - 24 * 3600 * 1000 : ts)
    .toISOString().slice(0, 10);
  const noite = normalizarSessoes(sessoes).noites[alvo];
  if (!noite || !noite.faixas.length) {
    return '🗂️ Arquivo vivo: nada guardado de ' +
      (quando === 'ontem' ? 'ontem à noite' : 'hoje') +
      ' ainda. Conforme toca, eu guardo cada noite aqui.';
  }
  return '🗂️ **O que tocou ' + (quando === 'ontem' ? 'ontem à noite' : 'hoje') +
    '** (' + alvo.split('-').reverse().join('/') + '):\n' +
    noite.faixas.slice(0, 30).map((f, i) => (i + 1) + '. ' + f.titulo).join('\n');
}
function exportarListaTexto(itens, nome) {
  const lista = itens || [];
  return 'Lista permanente de ' + nome + ' — Golem Bot (criado por Pedrão_PH)\n' +
    lista.length + ' musica(s)\n\n' +
    lista.map((i, n) => (n + 1) + '. ' + (i.titulo || i.title || '') + '\n   ' +
      (i.tocarUrl || i.url || '')).join('\n') + '\n';
}

// --- Painel troca + leva lista/fila/estatistica (v88) ---
function painelPrecisaTrocar(urlPainel, urlAtual) {
  return !!urlAtual && urlPainel !== urlAtual;
}
function termometroPainel(energiaPontos, pessoasNoVoz) {
  const pontos = Number(energiaPontos) || 0;
  if (pontos >= 14) return '🔥🔥🔥 FOGO — canal pegando fogo';
  if (pontos >= 9) return '🔥🔥 Esquentando';
  if (pontos >= 5) return '🔥 Morno';
  if ((Number(pessoasNoVoz) || 0) <= 1) return '🧊 Gelo — sala vazia';
  return '🧊 Esfriou';
}
function limparListaItens(itens) {
  const vistos = new Set();
  const limpos = [];
  let duplicadas = 0, foraDoAr = 0;
  for (const item of itens || []) {
    const url = item && (item.tocarUrl || item.url);
    if (!url || !(item.titulo || item.title)) { foraDoAr++; continue; }
    if (vistos.has(url)) { duplicadas++; continue; }
    vistos.add(url);
    limpos.push(item);
  }
  return { itens: limpos, duplicadas, foraDoAr };
}
function umaDeCadaBanda(fila) {
  const bandas = new Set();
  const resultado = [];
  let removidas = 0;
  for (const t of fila || []) {
    const banda = artistaDoTitulo(t.title || t.titulo) || ('sem-banda-' + (t.url || resultado.length));
    if (bandas.has(banda)) { removidas++; continue; }
    bandas.add(banda);
    resultado.push(t);
  }
  return { fila: resultado, removidas };
}
function capitulosDaFila(fila) {
  const capitulos = [];
  for (const t of fila || []) {
    const banda = artistaDoTitulo(t.title || t.titulo) || 'Variadas';
    const ultimo = capitulos[capitulos.length - 1];
    if (ultimo && ultimo.banda === banda) ultimo.musicas.push(t);
    else capitulos.push({ banda, musicas: [t] });
  }
  return capitulos.map((c, i) => ({ numero: i + 1, banda: c.banda,
    quantidade: c.musicas.length,
    primeira: c.musicas[0] && (c.musicas[0].title || c.musicas[0].titulo) }));
}
function estatisticaServidorTexto(historico, dadosLista) {
  const usuarios = Object.values((historico && historico.usuarios) || {});
  const totalPedidos = usuarios.reduce((soma, u) => soma + (Number(u.totalPedidos) || 0), 0);
  const mistura = misturaGostos(usuarios, 5);
  let guardadas = 0;
  for (const lista of Object.values((dadosLista && dadosLista.usuarios) || {})) {
    guardadas += (lista.itens || []).length;
  }
  return '📊 **Estatística musical do servidor**\n' +
    '🎵 ' + totalPedidos + ' pedidos no registro de todo mundo\n' +
    '👥 ' + usuarios.length + ' pessoa(s) com gosto conhecido\n' +
    '📌 ' + guardadas + ' música(s) guardadas nas listas\n' +
    (mistura.length ? '🏆 Bandas do servidor:\n' +
      graficoBarras(mistura, 12) : '🏆 Ainda aprendendo o gosto do servidor.');
}
// [v83-final-core-fim]

const musicaConfigPath = path.join(__dirname, 'musica-config.json');
function carregarMusicaConfig() {
  try {
    const d = JSON.parse(fs.readFileSync(musicaConfigPath, 'utf8'));
    return { repeticao: ['off', 'musica', 'fila'].includes(d.repeticao) ? d.repeticao : 'off',
             modoLive: !!d.modoLive, pedidoVoz: !!d.pedidoVoz }; // voz: DESLIGADO por padrao
  } catch (_) { return { repeticao: 'off', modoLive: false, pedidoVoz: false }; }
}
function salvarMusicaConfig(session) {
  try { fs.writeFileSync(musicaConfigPath, JSON.stringify({
    repeticao: session.repeticao || 'off', modoLive: !!session.modoLive,
    pedidoVoz: !!session.pedidoVoz })); } catch (_) {}
}
const rankingPedidosPath = path.join(__dirname, 'ranking-pedidos.json');
let rankingPedidosDados = (() => {
  try { return JSON.parse(fs.readFileSync(rankingPedidosPath, 'utf8')); }
  catch (_) { return { pedidos: [] }; }
})();
function registrarPedido(userId, nome, tracks) {
  if (!userId) return;
  rankingPedidosDados = registrarPedidoRanking(rankingPedidosDados, userId, nome, Date.now());
  try { fs.writeFileSync(rankingPedidosPath, JSON.stringify(rankingPedidosDados)); } catch (_) {}
  // v88: registro permanente de pedidos da pessoa (memoria do DJ)
  if (tracks) registrarHistoricoFaixas(userId, nome, Array.isArray(tracks) ? tracks : [tracks]);
}

// --- Volume da musica (botoes no painel "Tocando agora") ---
// Discord nao tem controle deslizante em mensagem de bot: sao botoes de
// diminuir / aumentar / mutar, de 0% a 400% (pedido do senhor, pra aumentar
// pra todo mundo na call), aplicados ao vivo no player
// (inlineVolume) e salvos em volume-musica.json pra valer entre musicas,
// no automatico e depois de reiniciar o bot.
const VOLUME_MIN = 0;
const VOLUME_MAX = 400;
const VOLUME_PASSO = 10;
const VOLUME_PADRAO = 100;
const volumeStatePath = path.join(__dirname, 'volume-musica.json');
function limitarVolume(v) {
  const n = Math.round(Number(v));
  if (!isFinite(n)) return VOLUME_PADRAO;
  return Math.max(VOLUME_MIN, Math.min(VOLUME_MAX, n));
}
function carregarVolumeSalvo() {
  try {
    const d = JSON.parse(fs.readFileSync(volumeStatePath, 'utf8'));
    return { volume: limitarVolume(d.volume), mutado: !!d.mutado,
             volumeAntesMute: limitarVolume(d.volumeAntesMute || d.volume || VOLUME_PADRAO) };
  } catch (_) { return { volume: VOLUME_PADRAO, mutado: false, volumeAntesMute: VOLUME_PADRAO }; }
}
function salvarVolume(session) {
  try {
    fs.writeFileSync(volumeStatePath, JSON.stringify({
      volume: limitarVolume(session.volume), mutado: !!session.mutado,
      volumeAntesMute: limitarVolume(session.volumeAntesMute || session.volume || VOLUME_PADRAO),
    }));
  } catch (err) { console.error('[VOLUME] Nao consegui salvar:', err.message); }
}
function volumeEfetivo(session) {
  return (!session || session.mutado) ? 0 : limitarVolume(session.volume);
}
function aplicarVolume(session) {
  if (!session) return;
  // Auto-cura v90: estado preso de abaixamento com o recurso desligado
  // e limpo aqui, no caminho central — nunca fica baixo sozinho.
  let abaixarVozLigado = false;
  try { abaixarVozLigado = typeof extraLigado === 'function' && extraLigado('abaixarVoz'); } catch (_) {}
  if ((!session.pedidoVoz || !abaixarVozLigado) && session.abaixandoVoz) session.abaixandoVoz = false;
  if (!session.modoLive && session.donoFalando) session.donoFalando = false;
  let crossfadeLigado = false;
  try { crossfadeLigado = typeof extraLigado === 'function' && extraLigado('crossfade'); } catch (_) {}
  if (!crossfadeLigado && session.fadeFator !== 1) {
    session.fadeFator = 1;
    if (session.fadeTimer) { clearInterval(session.fadeTimer); session.fadeTimer = null; }
  }
  const r = session.resource;
  if (r && r.volume && typeof r.volume.setVolume === 'function') {
    const base = volumeEfetivo(session);
    const v = (session.mutado ? 0 : volumeModoLive(base, !!session.donoFalando, !!session.modoLive)) *
      fatorFade(session, crossfadeLigado) * // crossfade DJ (so se ligado no Menu)
      fatorAbaixamentoVoz(session, abaixarVozLigado); // v92: so se o senhor ligou no Menu > Extras
    try { r.volume.setVolume(v / 100); } catch (_) {}
  }
}
// Desligar voz/live devolve o volume NA HORA (v90).
function restaurarVolumeCheio(session) {
  if (!session) return;
  session.abaixandoVoz = false;
  session.donoFalando = false;
  if (session.timerLive) { clearTimeout(session.timerLive); session.timerLive = null; }
  if (session.timerRestaurarVoz) { clearTimeout(session.timerRestaurarVoz); session.timerRestaurarVoz = null; }
  aplicarVolume(session);
}
function passoVolume(atual, direcao) {
  // Passo que nao obriga clicar 40 vezes: 10 ate 100%, 25 ate 200%, 50 acima
  const ref = direcao > 0 ? atual : atual - 1;
  if (ref < 100) return 10;
  if (ref < 200) return 25;
  return 50;
}
function barraVolume(session) {
  // 15 casas pra faixa toda 0% a 400%: metade da barra e o caminho ate 100%
  // (onde o uso normal mora) e a outra metade e o ganho extra ate 400%.
  const v = volumeEfetivo(session);
  const pos = v <= 100 ? Math.round((v / 100) * 7.5) : Math.round(7.5 + ((v - 100) / 300) * 7.5);
  const barra = '▰'.repeat(pos) + '🔘' + '▱'.repeat(15 - pos);
  if (session && session.mutado) {
    return '🔇 ' + barra + ' **Mutado** (volta pra ' + limitarVolume(session.volumeAntesMute || session.volume || VOLUME_PADRAO) + '%)';
  }
  return '🔈 ' + barra + ' 🔊 **' + v + '%**' + (v > 200 ? ' ⚠️ acima de 200% pode distorcer' : '');
}
function textoVolume(session) {
  if (session && session.mutado) {
    return '🔇 Mutado (volta pra ' + limitarVolume(session.volumeAntesMute || session.volume || VOLUME_PADRAO) + '%)';
  }
  return '🔊 Volume: ' + volumeEfetivo(session) + '%';
}

// --- Memoria de fila: salva o que esta tocando para voltar apos reiniciar ---
const queueStatePath = path.join(__dirname, 'fila-salva.json');
function saveQueueState(guildId, sincronizar) {
  try {
    const session = sessions.get(guildId);
    if (!session || (!session.current && !session.queue.length)) {
      if (fs.existsSync(queueStatePath)) fs.unlinkSync(queueStatePath);
      return;
    }
    fs.writeFileSync(queueStatePath, JSON.stringify({
      atualizadoEm: Date.now(),
      guildId,
      voiceChannelId: session.voiceChannelId,
      textChannelId: session.textChannel ? session.textChannel.id : null,
      volume: limitarVolume(session.volume),
      mutado: !!session.mutado,
      volumeAntesMute: limitarVolume(session.volumeAntesMute || session.volume || VOLUME_PADRAO),
      current: session.current,
      posicaoSegundos: session.current ? Math.floor((session.currentOffset || 0) + (session.currentStart ? (Date.now() - session.currentStart) / 1000 : 0)) : 0,
      queue: session.queue,
      painelMsgId: session.painelMsg ? session.painelMsg.id : (session.painelMsgId || null),
      painelChannelId: session.painelMsg && session.painelMsg.channel ? session.painelMsg.channel.id : (session.painelChannelId || null),
      historico: session.historico || [], repeticao: session.repeticao || 'off',
    }));
  } catch (err) { console.error('[FILA] Nao consegui salvar:', err.message); }
  // v69: salvar posicao a cada 5s NAO agenda sync (era o loop de publicacao)
  if (sincronizar) agendarSyncEstado();
}
function clearQueueState() {
  try { if (fs.existsSync(queueStatePath)) fs.unlinkSync(queueStatePath); } catch (_) {}
  agendarSyncEstado();
}
function loadQueueState() {
  try {
    if (!fs.existsSync(queueStatePath)) return null;
    const data = JSON.parse(fs.readFileSync(queueStatePath, 'utf8'));
    if (!data.guildId || (!data.current && !(data.queue || []).length)) return null;
    return data;
  } catch (_) { return null; }
}

function killProcesses(session) {
  if (session.ytdlp && !session.ytdlp.killed) session.ytdlp.kill('SIGKILL');
  if (session.ffmpeg && !session.ffmpeg.killed) session.ffmpeg.kill('SIGKILL');
  session.ytdlp = null;
  session.ffmpeg = null;
}

function destroySession(guildId, keepState) {
  const session = sessions.get(guildId);
  if (session && session.textChannel && session.painelMsg) {
    session.pausado = false;
    enviarPainelMusica(session, null); // painel fica, esperando o proximo pedido
  }
  if (!keepState) clearQueueState();
  if (!session) return;
  killProcesses(session);
  try { session.player.stop(true); } catch (_) {}
  try { session.connection.destroy(); } catch (_) {}
  sessions.delete(guildId);
}


// --- Prioridade de notificacao (pedido do Pedro: nao spammar celular) ---
// IMPORTANTE: live/anuncio urgente do chefe, pode pingar.
// NORMAL: promo/meme/boas-vindas/duo/sugestao, sem @everyone, suppress.
// SILENCIOSO: guia/container/status/log/musica/restart, suppress e sem mencao.
const PRIORIDADE_NOTIFICACAO = { IMPORTANTE: 'importante', NORMAL: 'normal', SILENCIOSO: 'silencioso' };
function aplicarPrioridadeNotificacao(payload, prioridade) {
  const base = typeof payload === 'string' ? { content: payload } : Object.assign({}, payload || {});
  const prio = String(prioridade || 'normal').toLowerCase();
  if (prio === 'importante') {
    base.suppressNotifications = false;
    if (!base.allowedMentions) base.allowedMentions = { parse: ['everyone', 'users', 'roles'] };
    return base;
  }
  if (typeof base.content === 'string') base.content = base.content.replace(/@(everyone|here)\b/g, '@\u200b$1');
  base.suppressNotifications = true;
  if (prio === 'silencioso') base.allowedMentions = { parse: [] };
  else {
    const am = base.allowedMentions || {};
    base.allowedMentions = Object.assign({}, am, { parse: (am.parse || ['users', 'roles']).filter((x) => x !== 'everyone') });
  }
  return base;
}
async function enviarComPrioridade(canal, payload, prioridade) {
  if (!canal) return null;
  return canal.send(aplicarPrioridadeNotificacao(payload, prioridade));
}

// Nao-lido (Pedro): bot nao marca lido pros outros; aviso inutil se apaga
// sozinho. Marcador GOLEM-TEMP permite limpar sobra apos restart.
const TEMPO_AVISO = { curto: 30*1000, medio: 60*1000, longo: 5*60*1000 };
const painelMsgIds = new Set(); // mensagens do painel Tocando agora: nunca apagar/editar por cima
function agendarAutoApagar(msg, ms) {
  if (!msg || !msg.delete) return null;
  if (painelMsgIds.has(msg.id)) return null; // painel fixo nao some sozinho
  const t = setTimeout(() => { try { msg.delete().catch(() => {}); } catch (_) {} }, Math.max(1000, Number(ms) || TEMPO_AVISO.medio));
  if (t.unref) t.unref();
  return t;
}
async function enviarTemporario(canal, payload, ms) {
  if (!canal) return null;
  const base = typeof payload === 'string' ? { content: payload } : Object.assign({}, payload || {});
  if (typeof base.content === 'string' && !base.content.includes('GOLEM-TEMP')) base.content += '\n-# GOLEM-TEMP';
  const msg = await enviarComPrioridade(canal, base, 'silencioso').catch(() => null);
  if (msg) agendarAutoApagar(msg, ms);
  return msg;
}
// ===== v82: aviso de erro em portugues claro (ordem do Pedro) =====
// Quando algo impede o Golem de funcionar, ele diz o que falta, em vez de
// ficar mudo: "nao estou funcionando porque falta isso, isso e isso".
// Vai pro canal privado #golem-controle + tela no PC do bot + erros.log.
// Sem spam: mesmo aviso no maximo 1x a cada 10min. Nunca mostra chave.
const avisosErroUltimo = new Map();
function montarAvisoErro(titulo, faltas) {
  const lista = (faltas || []).filter(Boolean).map((f) => '• ' + f).join('\n');
  return '⚠️ **Golem com problema no PC ' + NOME_PC + ' (v' + VERSAO_ATUAL + ')**\n' +
    titulo + (lista ? '\n**O que falta / o que conferir:**\n' + lista : '');
}
function mostrarTelaErro(texto) {
  if (process.platform !== 'win32') return;
  try {
    const limpo = String(texto).replace(/[*•]/g, '').replace(/'/g, "''").slice(0, 900);
    const ps = "Add-Type -AssemblyName System.Windows.Forms; " +
      "[System.Windows.Forms.MessageBox]::Show('" + limpo + "', 'Golem - problema', 'OK', 'Warning') | Out-Null";
    const p = spawn('powershell', ['-NoProfile', '-Command', ps], { detached: true, stdio: 'ignore', windowsHide: false });
    p.unref();
  } catch (e) {}
}
function avisoErroSistema(chave, titulo, faltas) {
  const agora = Date.now();
  if (agora - (avisosErroUltimo.get(chave) || 0) < 10 * 60 * 1000) return false;
  avisosErroUltimo.set(chave, agora);
  const texto = montarAvisoErro(titulo, faltas);
  consoleErrorOriginal('[AVISO-ERRO] ' + texto.replace(/\n/g, ' | '));
  registrarErro(['[AVISO-ERRO] ' + texto.replace(/\n/g, ' | ')]);
  mostrarTelaErro(texto);
  if (canalControle) enviarTemporario(canalControle, texto, 2 * 60 * 60 * 1000) // visivel 2h no Discord, sem spam.catch(() => {});
  return true;
}
// Erro repetido (mesma etiqueta 5x em 10min) vira aviso claro tambem.
const errosRepetidos = new Map();
function contarErroRepetido(texto) {
  const m = String(texto || '').match(/^\[([A-Z][A-Z0-9 _-]{1,30})\]/);
  if (!m || m[1] === 'AVISO-ERRO') return;
  // Etiquetas de ferramenta de musica: linha solta nao vira aviso de
  // "erro repetido" (v87); falta de ferramenta tem aviso proprio.
  if (['FFMPEG', 'YTDLP', 'PROMO', 'AUDIO', 'VOZ'].includes(m[1])) return;
  const agora = Date.now();
  const lista = (errosRepetidos.get(m[1]) || []).filter((t) => agora - t < 10 * 60 * 1000);
  lista.push(agora);
  errosRepetidos.set(m[1], lista);
  if (lista.length === 5) {
    avisoErroSistema('erro-repetido-' + m[1],
      'Um erro esta se repetindo (' + m[1] + ', 5 vezes em 10 minutos) e pode estar me impedindo de funcionar direito.',
      ['Olhar o arquivo erros.log na pasta do bot para ver o erro exato',
       'Se for de musica, conferir se ffmpeg e yt-dlp estao instalados e atualizados']);
  }
}
async function limparAvisosTemporarios(canal) {
  if (!canal || !canal.messages) return 0;
  let n = 0;
  try {
    const msgs = await canal.messages.fetch({ limit: 50 });
    for (const m of msgs.values()) {
      if (m.author && client.user && m.author.id === client.user.id && String(m.content || '').includes('GOLEM-TEMP') &&
          Date.now() - (m.createdTimestamp || 0) > 60 * 1000) {
        await m.delete().catch(() => {}); n++;
      }
    }
  } catch (_) {}
  return n;
}

// Anti-acumulo (pedido do Pedro): cada mensagem nova do Golem no canal
// apaga a anterior dele no mesmo canal.
const ultimaMsgBot = new Map();
async function enviarLimpo(channel, payload) {
  if (!channel) return null;
  let anterior = ultimaMsgBot.get(channel.id);
  // Nunca editar/apagar o painel Tocando agora por cima: era isso que fazia
  // o painel sumir e o senhor ter que digitar "fila" pra achar os botoes.
  if (anterior && painelMsgIds.has(anterior.id)) anterior = null;
  let nova = null;
  if (anterior && anterior.edit) nova = await anterior.edit(aplicarPrioridadeNotificacao(payload, 'silencioso')).catch(() => null);
  if (!nova) nova = await enviarComPrioridade(channel, payload, 'silencioso').catch(() => null);
  if (nova) { ultimaMsgBot.set(channel.id, nova);
    const titulo = payload && payload.embeds && payload.embeds[0] && payload.embeds[0].data ? String(payload.embeds[0].data.title || '') : '';
    if (/Fila acabou/.test(titulo)) agendarAutoApagar(nova, TEMPO_AVISO.medio);
    else if (/Deu erro nessa musica/.test(titulo)) agendarAutoApagar(nova, TEMPO_AVISO.curto); }
  if (anterior && nova && anterior.id !== nova.id) anterior.delete().catch(() => {});
  return nova;
}


// Modo automatico (pedido do Pedro): fila vazia = busca musica no hype sozinho
const TEMAS_AUTO = [
  'musicas mais tocadas brasil official audio',
  'top hits brasil official audio',
  'funk hits official audio',
  'sertanejo mais tocado official audio',
  'pop hits official audio',
  'rock hits official audio',
  'pagode mais tocado official audio',
  'neffex official audio',
];
// Video que NAO e musica nunca entra no automatico (ex.: "Spotify Wrapped
// 2026 Reveals..." que tocou sozinho no print do senhor).
const TITULO_NAO_MUSICA = /(wrapped|reveals|charts|top streaming|noticias|news|entrevista|interview|podcast|trailer|teaser|reaction|react|review|analise|documentario|ao vivo|full concert|show completo|compilation|full album|greatest hits|playlist|mix \d|coletanea)/i;
function ehMusicaDeVerdade(e) {
  if (!e || !e.id) return false;
  if (TITULO_NAO_MUSICA.test(e.title || '')) return false;
  if (e.duration && (e.duration < 70 || e.duration > 480)) return false;
  return true;
}
async function buscarMusicaAutomatica(session) {
  session.autoTocadas = session.autoTocadas || new Set();
  // Rodadas: tenta TODOS os temas (embaralhados). Se todas as musicas
  // encontradas ja tocaram, libera as MAIS ANTIGAS do historico (mantendo
  // as 10 ultimas bloqueadas) e tenta de novo — nunca para por esgotar.
  for (let rodada = 0; rodada < 4; rodada++) {
    const temas = [...TEMAS_AUTO].sort(() => Math.random() - 0.5);
    // v91: 4 temas ao mesmo tempo (era um de cada vez — a busca do
    // automatico era a maior espera entre uma musica e outra).
    const resultados = await Promise.all(temas.slice(0, 4).map(async (tema) => {
      try {
        const data = await runYtDlpJson(['--flat-playlist', '--dump-single-json',
          '--no-warnings', '--socket-timeout', '10', '--retries', '2',
          'ytsearch30:' + tema], 30000);
        return { tema, validas: (data.entries || []).filter(ehMusicaDeVerdade) };
      } catch (err) { console.error('[AUTO] Busca falhou:', err.message); return { tema, validas: [] }; }
    }));
    let achouAlguma = false;
    for (const { tema, validas } of resultados) {
      if (validas.length) achouAlguma = true;
      const entries = validas.filter((e) => !session.autoTocadas.has(e.id));
      if (!entries.length) continue;
      const e = entries[Math.floor(Math.random() * entries.length)];
      session.autoTocadas.add(e.id);
      if (session.autoTocadas.size > 200) {
        for (const id of [...session.autoTocadas].slice(0, 100)) session.autoTocadas.delete(id);
      }
      return { title: e.title || tema, url: e.webpage_url || 'https://www.youtube.com/watch?v=' + e.id, automatica: true, duration: Number(e.duration) || null, thumbnail: e.thumbnail || null };
    }
    if (achouAlguma && session.autoTocadas.size) {
      const liberar = Math.max(1, session.autoTocadas.size - 10);
      console.log('[AUTO] Esgotou as nao repetidas; liberando as ' + liberar + ' mais antigas do historico.');
      for (const id of [...session.autoTocadas].slice(0, liberar)) session.autoTocadas.delete(id);
      continue;
    }
    break; // busca falhou em tudo (rede/yt-dlp): quem chama agenda nova tentativa
  }
  return null;
}

// Autoplay nunca desiste: se a busca falhar, tenta de novo com espera
// crescente (5s, 10s, 20s... ate 60s), ate achar musica ou desligarem.
function agendarRetentativaAuto(guildId, session) {
  if (session.autoRetryTimer) return;
  session.autoTentativas = (session.autoTentativas || 0) + 1;
  const espera = Math.min(60000, 5000 * Math.pow(2, Math.min(session.autoTentativas - 1, 4)));
  console.log('[AUTO] Sem musica agora; nova tentativa em ' + Math.round(espera / 1000) + 's (tentativa ' + session.autoTentativas + ').');
  session.autoRetryTimer = setTimeout(() => {
    session.autoRetryTimer = null;
    if (sessions.get(guildId) !== session) return;
    if (session.autoplay === false || session.current || session.queue.length) return;
    session.advancing = false;
    session.buscandoAuto = false;
    playNext(guildId);
  }, espera);
  if (session.autoRetryTimer.unref) session.autoRetryTimer.unref();
}

// Transicao de DJ: fade-in ao comecar e fade-out nos ultimos segundos
// (aproximacao honesta: um player so, sem sobrepor duas musicas).
function iniciarCrossfade(session) {
  if (session.fadeTimer) { clearInterval(session.fadeTimer); session.fadeTimer = null; }
  session.fadeFator = 1;
  if (typeof extraLigado !== 'function' || !extraLigado('crossfade')) return;
  const inicio = Date.now();
  session.fadeFator = 0.5; // v90: suave (era 0.15, parecia o som sumindo)
  aplicarVolume(session);
  session.fadeTimer = setInterval(() => {
    if (!session.current) {
      clearInterval(session.fadeTimer); session.fadeTimer = null;
      session.fadeFator = 1; aplicarVolume(session); // nunca fica baixo
      return;
    }
    const decorrido = (Date.now() - inicio) / 1000;
    const pos = posicaoAtualSegundos(session);
    const dur = Number(session.current.duration) || 0;
    let fator = Math.min(1, 0.5 + decorrido / 3); // sobe em ~1,5s
    if (dur > 20 && dur - pos < 2 && dur - pos > 0) {
      fator = Math.min(fator, Math.max(0.5, 0.5 + (dur - pos) / 4)); // desce so um pouco no fim
    }
    if (Math.abs(fator - session.fadeFator) > 0.03) {
      session.fadeFator = fator;
      aplicarVolume(session);
    }
  }, 400);
  if (session.fadeTimer.unref) session.fadeTimer.unref();
}
// v90 pre-carga: enquanto uma toca, a proxima ja resolve a URL direta do
// stream (yt-dlp -g) e fica pronta; na troca o ffmpeg abre direto, sem
// esperar extracao. Cache por URL (link direto expira: 2h de validade).
const cacheStream = new Map(); // url -> { ts, direta }
const CACHE_STREAM_MS = 2 * 60 * 60 * 1000;
// v116: Innertube direto (cliente android_vr, mesmo que o yt-dlp usa)
// sem spawn de processo: se a rede residencial deixar, resolve em
// <1s contra 6-12s do yt-dlp. Bloqueou/falhou = corrida segue no yt-dlp.
async function resolverStreamInnertube(url) {
  const id = (String(url).match(/[?&]v=([\w-]{11})/) ||
    String(url).match(/youtu\.be\/([\w-]{11})/) || [])[1];
  if (!id) return null;
  try {
    const resp = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'com.google.android.apps.youtube.vr.oculus/1.62.27 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
        'X-YouTube-Client-Name': '28',
        'X-YouTube-Client-Version': '1.62.27',
      },
      body: JSON.stringify({
        context: { client: { clientName: 'ANDROID_VR', clientVersion: '1.62.27',
          deviceMake: 'Oculus', deviceModel: 'Quest 3', osName: 'Android',
          osVersion: '12L', androidSdkVersion: 32, hl: 'pt', gl: 'BR',
          utcOffsetMinutes: -180 } },
        videoId: id,
        playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' } },
        racyCheckOk: true, contentCheckOk: true,
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) return null;
    const j = await resp.json().catch(() => null);
    const formatos = (j && j.streamingData && j.streamingData.adaptiveFormats) || [];
    const audios = formatos.filter((f) => f && f.url &&
      String(f.mimeType || '').startsWith('audio'));
    if (!audios.length) return null;
    audios.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    return audios[0].url;
  } catch (_) { return null; }
}
function resolverStreamDireto(url) {
  const hit = cacheStream.get(url);
  if (hit && hit.direta && Date.now() - hit.ts < CACHE_STREAM_MS) return Promise.resolve(hit.direta);
  if (hit && hit.promessa) return hit.promessa;
  const t0 = Date.now();
  const procs = [];
  const promessa = new Promise((resolve) => {
    let acabou = false;
    let restantes = 0;
    const terminar = (direta, cliente) => {
      if (acabou) return;
      if (direta) {
        acabou = true;
        for (const pr of procs) { try { pr.kill('SIGKILL'); } catch (_) {} }
        cacheStream.set(url, { ts: Date.now(), direta });
        temposLog('stream-resolvido ' + cliente + ' em ' + (Date.now() - t0) + 'ms');
        resolve(direta);
      } else if (--restantes <= 0) {
        acabou = true;
        cacheStream.delete(url);
        resolve(null);
      }
    };
    // v115: extracao levava 8-12s (preload/espera-stream no tempos.log).
    // Dois clientes em corrida, primeiro que entregar vence e mata o outro.
    const tentativas = [
      { cliente: 'padrao', extras: [] },
      { cliente: 'android_vr', extras: ['--extractor-args', 'youtube:player_client=android_vr;player_skip=webpage,configs'] },
    ];
    restantes = tentativas.length + 1; // + Innertube direto
    resolverStreamInnertube(url)
      .then((direta) => terminar(direta, 'innertube'))
      .catch(() => terminar(null, 'innertube'));
    for (const t of tentativas) {
      const proc = spawn('yt-dlp', [...argsYtDlpRapido(), ...t.extras,
        '-g', '-f', 'bestaudio/best', '--no-playlist',
        '--no-warnings', '--quiet', '--socket-timeout', '10', '--retries', '1', url],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      procs.push(proc);
      let out = '';
      const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} terminar(null, t.cliente); }, 30000);
      proc.stdout.on('data', (d) => { out += d.toString(); });
      proc.on('error', () => { clearTimeout(timer); terminar(null, t.cliente); });
      proc.on('close', (code) => {
        clearTimeout(timer);
        const direta = code === 0 ? out.trim().split('\n')[0] : null;
        terminar(direta && /^https?:\/\//.test(direta) ? direta : null, t.cliente);
      });
    }
  });
  cacheStream.set(url, { ts: 0, direta: null, promessa, proc: procs[0] || null, procs });
  return promessa;
}
function agendarPreload(session) {
  try {
    // v112: preload das DUAS proximas (pular duas vezes seguidas nao
    // espera extracao) + proxima do automatico.
    const candidatas = [...(session.queue || []).slice(0, 2),
      ...(session.proximaAuto ? [session.proximaAuto] : [])];
    for (const proxima of candidatas) {
      if (!proxima || !proxima.url || proxima.preloadFalhou) continue;
      const hit = cacheStream.get(proxima.url);
      if (hit && (hit.promessa || (hit.direta && Date.now() - hit.ts < CACHE_STREAM_MS))) continue;
      const t0 = Date.now();
      resolverStreamDireto(proxima.url).then((direta) => {
        if (direta) temposLog('preload "' + String(proxima.title || '').slice(0, 50) +
          '" pronto em ' + (Date.now() - t0) + 'ms');
      }).catch(() => {});
    }
    // Automatico: ja deixa a proxima do automatico achada enquanto toca.
    if (session.autoplay !== false && session.current && !(session.queue || []).length &&
        !session.proximaAuto && !session.buscandoAuto) {
      session.buscandoAuto = true;
      buscarMusicaAutomatica(session).then((auto) => {
        session.buscandoAuto = false;
        if (auto && !session.proximaAuto) {
          session.proximaAuto = auto;
          if (auto.url) resolverStreamDireto(auto.url).catch(() => {});
        }
      }).catch(() => { session.buscandoAuto = false; });
    }
  } catch (_) {}
}
// v112: preload nao espera a troca: a cada 4s confere se a proxima da
// fila ja esta quente (musica pedida no meio da faixa entra quente).
const timerPreloadQuente = setInterval(() => {
  try {
    for (const session of sessions.values()) {
      if (session && session.current && ((session.queue || []).length || session.proximaAuto)) {
        agendarPreload(session);
      }
    }
  } catch (_) {}
}, 4000);
if (timerPreloadQuente.unref) timerPreloadQuente.unref();
async function playNext(guildId) {
  const session = sessions.get(guildId);
  if (!session || session.advancing) return;
  session.advancing = true;
  killProcesses(session);

  // v83 final: fim natural alimenta historico e repetir (musica/fila).
  // Troca manual (pular/preferencia/seek) nao repete nem duplica.
  if (session.current && session.fimNatural) {
    session.historico = adicionarHistorico(session.historico, session.current, Date.now());
    const regSessao = registrarSessaoFaixa(sessoesDados, session.current, Date.now());
    if (regSessao.ok) { sessoesDados = regSessao.dados; persistirSessoes(); }
    const anterior = { ...session.current, offset: 0, retomadas: 0 };
    if (session.repeticao === 'musica') session.queue.unshift(anterior);
    else if (session.repeticao === 'fila') session.queue.push(anterior);
  }
  // v109: pular na mao tambem guarda a que estava tocando no historico,
  // senao "Golem, volta" nao tinha pra onde voltar (so fim natural
  // alimentava). Seek/repetir a mesma (mesma url na frente) nao duplica.
  if (session.current && !session.fimNatural && session.queue.length &&
      session.queue[0] && session.queue[0].url !== session.current.url) {
    session.historico = adicionarHistorico(session.historico, session.current, Date.now());
  }
  const pararDepoisAtual = !!(session.pararDepoisAtual && session.current && session.fimNatural);
  if (pararDepoisAtual) session.pararDepoisAtual = false;
  session.fimNatural = false;
  session.votosPular = new Set();
  if (typeof extraLigado === 'function' && extraLigado('filaInteligente') && session.queue.length > 2) {
    session.queue = filaInteligenteOrdenar(session.queue); // revezamento
  }
  const tTroca = Date.now();
  let track = pararDepoisAtual ? null : session.queue.shift();
  if (!track && !pararDepoisAtual && session.proximaAuto) {
    track = session.proximaAuto; session.proximaAuto = null;
  }
  if (pararDepoisAtual) session.autoplayPausadoUmaVez = true;
  if (track && session.sessaoAoVivo && session.textChannel &&
      typeof extraLigado === 'function' && extraLigado('sessaoAoVivo')) {
    enviarComPrioridade(session.textChannel,
      '🎤 **E agora, ao vivo:** **' + track.title + '**' +
      (session.queue[0] ? '\n🎤 A próxima é... **' + session.queue[0].title + '**! Contagem: 3... 2... 1...' : ''),
      'normal').catch(() => {});
  }
  if (session.current) session.tocadas = (session.tocadas || 0) + 1;
  session.current = track || null;
  saveQueueState(guildId);

  if (!track && session.autoplay !== false && !session.buscandoAuto &&
      !session.autoplayPausadoUmaVez) {
    session.buscandoAuto = true;
    buscarMusicaAutomatica(session).then((auto) => {
      session.buscandoAuto = false;
      session.advancing = false;
      if (auto && sessions.get(guildId) === session) {
        session.autoTentativas = 0;
        session.queue.push(auto);
        playNext(guildId);
      } else if (sessions.get(guildId) === session && session.autoplay !== false && !session.current && !session.queue.length) {
        agendarRetentativaAuto(guildId, session);
      }
    }).catch((err) => {
      console.error('[AUTO] Erro inesperado na busca:', err && err.message);
      session.buscandoAuto = false;
      session.advancing = false;
      if (sessions.get(guildId) === session && session.autoplay !== false && !session.current && !session.queue.length) {
        agendarRetentativaAuto(guildId, session);
      }
    });
    return;
  }
  if (!track) {
    session.advancing = false;
    if (session.textChannel) {
      enviarPainelMusica(session, null); // painel fixo continua, esperando pedido
    }
    // Nao sai do canal: fica esperando o proximo pedido (pedido do Pedro)
    saveQueueState(guildId);
    return;
  }

  session.autoTentativas = 0;
  if (session.autoRetryTimer) { clearTimeout(session.autoRetryTimer); session.autoRetryTimer = null; }
  session.pausado = false;
  session.currentOffset = track.offset || 0;
  session.currentStart = Date.now();
  console.log('[TOCANDO] ' + track.title + (session.currentOffset ? ' (continuando de ' + session.currentOffset + 's)' : ''));
  if (session.textChannel) {
    // Regra do senhor: painel sempre fixo/ativo; so sai do lugar quando
    // comeca outra musica — painel novo na frente, antigo removido.
    enviarPainelMusica(session, track, { novaMusica: true });
  }

  // v90: stream pre-carregado = ffmpeg abre a URL direta, sem yt-dlp na
  // troca. Sem preload (ou com offset), caminho antigo yt-dlp -> ffmpeg.
  let hitStream = cacheStream.get(track.url);
  // v114: URL direta tambem COM offset (retomada/volta 10s/restart):
  // ffmpeg -ss em URL direta busca por faixa, rapido; pelo pipe do
  // yt-dlp ele lia e descartava tudo ate a posicao (primeiro audio em
  // 15-17s no tempos.log).
  let urlDireta = (!track.preloadFalhou &&
    hitStream && hitStream.direta && Date.now() - hitStream.ts < CACHE_STREAM_MS)
    ? hitStream.direta : null;
  // v112: sem preload pronto, ESPERA a resolucao (a que ja esta em
  // andamento ou uma nova) em vez de abrir um segundo yt-dlp competindo
  // pelo mesmo trabalho — era silencio de ~8s com extracao duplicada.
  // Pular de novo durante a espera cancela esta troca (trocaSeq).
  if (!urlDireta && !track.preloadFalhou) {
    const seq = (session.trocaSeq = (session.trocaSeq || 0) + 1);
    const tEspera = Date.now();
    session.advancing = false; // pular continua respondendo durante a espera
    const direta = await Promise.race([
      resolverStreamDireto(track.url).catch(() => null),
      new Promise((r) => setTimeout(() => r('__timeout__'), 15000)),
    ]);
    if (direta === '__timeout__') {
      // Nao deixa a resolucao velha competindo com o pipe de reserva.
      const entrada = cacheStream.get(track.url);
      try { for (const pr of (entrada && entrada.procs) || [entrada && entrada.proc]) if (pr) pr.kill('SIGKILL'); } catch (_) {}
      cacheStream.delete(track.url);
    }
    if (seq !== session.trocaSeq || session.current !== track) return;
    session.advancing = true;
    if (direta && direta !== '__timeout__') {
      urlDireta = direta;
      temposLog('troca espera-stream "' + String(track.title || '').slice(0, 50) +
        '" ' + (Date.now() - tEspera) + 'ms');
    }
  }
  temposLog('troca "' + String(track.title || '').slice(0, 50) + '" ' +
    (urlDireta ? 'COM preload' : 'sem preload') + ' inicio');
  const ytdlp = urlDireta ? null : spawn('yt-dlp', [
    ...argsYtDlpRapido(),
    '-f', 'bestaudio/best',
    '-o', '-',
    '--no-playlist',
    '--quiet',
    '--no-warnings',
    '--socket-timeout', '10', '--retries', '2',
    track.url,
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  const ffmpeg = spawn('ffmpeg', [
    '-nostdin',
    ...(urlDireta ? ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
      '-user_agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'] : []),
    ...(session.currentOffset > 3 ? ['-ss', String(Math.floor(session.currentOffset))] : []),
    '-i', urlDireta || 'pipe:0',
    '-analyzeduration', '0',
    '-probesize', '32768',
    '-loglevel', 'error', // v87: warning do ffmpeg (estimating duration etc.) nao e erro; era isso que disparava o aviso repetido
    '-f', 's16le',
    '-ar', '48000',
    '-ac', '2',
    'pipe:1',
  ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

  session.ytdlp = ytdlp;
  session.ffmpeg = ffmpeg;

  if (ytdlp) ytdlp.stdout.pipe(ffmpeg.stdin);
  // v87 (print do senhor 00:45): o stderr do ffmpeg/yt-dlp traz avisos
  // normais a cada musica; jogar cada pedaco no console.error fazia o
  // contador de "erro repetido" disparar (FFMPEG 5x em 10min) mesmo com a
  // musica tocando. Agora so linha de erro de verdade entra no log, uma
  // vez por faixa; o resto fica guardado e so aparece se a faixa cair.
  const stderrGuardado = { ffmpeg: [], ytdlp: [] };
  const ouvirStderr = (proc, etiqueta) => {
    let resto = '';
    proc.stderr.on('data', (d) => {
      resto += d.toString();
      const linhas = resto.split(/\r?\n/);
      resto = linhas.pop() || '';
      for (const linha of linhas) {
        const limpa = linha.trim();
        if (!limpa) continue;
        if (classificarLinhaStderr(limpa) === 'erro') {
          if (!stderrGuardado[etiqueta].includes(limpa)) {
            stderrGuardado[etiqueta].push(limpa);
            console.error('[' + etiqueta.toUpperCase() + '] ' + limpa.slice(0, 300));
          }
        } else if (stderrGuardado[etiqueta].length < 5) {
          stderrGuardado[etiqueta].push(limpa.slice(0, 200));
        }
      }
    });
  };
  if (ytdlp) ouvirStderr(ytdlp, 'ytdlp');
  ouvirStderr(ffmpeg, 'ffmpeg');
  session.stderrUltimaFaixa = stderrGuardado;
  if (ytdlp) ytdlp.on('error', (err) => { console.error('[ERRO YTDLP]', err.message); avisoErroSistema('falta-ytdlp', 'Nao consigo tocar musica porque falta uma ferramenta neste PC.', ['Instalar o yt-dlp neste PC (o instalador do Golem faz isso)', 'Depois reiniciar o Golem']); });
  ffmpeg.on('error', (err) => { console.error('[ERRO FFMPEG]', err.message); avisoErroSistema('falta-ffmpeg', 'Nao consigo tocar musica porque falta uma ferramenta neste PC.', ['Instalar o ffmpeg neste PC (o instalador do Golem faz isso)', 'Depois reiniciar o Golem']); });
  ffmpeg.stdin.on('error', () => {});
  if (ytdlp) ytdlp.stdout.on('error', () => {});

  // Se o audio morrer no meio (yt-dlp/ffmpeg cair), retoma a mesma musica da posicao
  ffmpeg.on('close', () => {
    if (session.ffmpeg !== ffmpeg || session.current !== track || session.advancing) return;
    const pos = Math.floor((session.currentOffset || 0) + (session.currentStart ? (Date.now() - session.currentStart) / 1000 : 0));
    if (urlDireta && pos < 5) {
      // Link direto falhou no comeco: esquece o cache e vai pelo yt-dlp.
      cacheStream.delete(track.url); track.preloadFalhou = true;
      temposLog('troca preload FALHOU, voltando pro yt-dlp: "' + String(track.title || '').slice(0, 50) + '"');
    }
    console.log('[AUDIO] Stream caiu em ' + pos + 's, retomando a mesma musica.');
    track.retomadas = (track.retomadas || 0) + 1;
    if (track.retomadas > 3) { console.log('[AUDIO] Retomadas demais, pulando.'); session.current = null; setTimeout(() => playNext(guildId), 500); return; }
    track.offset = pos;
    session.queue.unshift(track);
    session.current = null;
    session.ffmpeg = null;
    setTimeout(() => playNext(guildId), 1000);
  });
  const resource = createAudioResource(ffmpeg.stdout, { inputType: StreamType.Raw, inlineVolume: true });
  session.resource = resource;
  aplicarVolume(session);
  session.advancing = false;
  session.player.play(resource);
  try {
    ffmpeg.stdout.once('data', () => {
      temposLog('primeiro-audio "' + String(track.title || '').slice(0, 50) +
        '" em ' + (Date.now() - tTroca) + 'ms' + (urlDireta ? ' (preload)' : ' (yt-dlp)'));
    });
  } catch (_) {}
  temposLog('troca "' + String(track.title || '').slice(0, 50) + '" tocando em ' +
    (Date.now() - tTroca) + 'ms' + (urlDireta ? ' (preload)' : ''));
  agendarPreload(session); // proxima ja fica pronta enquanto esta toca
  iniciarCrossfade(session); // transicao de DJ (fade in/out, configuravel)
  if (session.modoShow && session.textChannel) {
    enviarTemporario(session.textChannel, '🎙️ **E agora, senhoras e senhores:** **' +
      track.title + '**' + (track.pedidoPorNome ? ', pedido por **' + track.pedidoPorNome + '**' : '') +
      '! Aumenta o som! 🔊', TEMPO_AVISO.medio).catch(() => {});
    if (session.queue.length >= 2 && typeof abrirVotacaoExtras === 'function' &&
        session.modoShowVotacaoUrl !== track.url) {
      session.modoShowVotacaoUrl = track.url;
      const guildShow = client.guilds.cache.get(guildId);
      if (guildShow) {
        abrirVotacaoExtras(session, guildShow, 'duelo',
          '🎙️ Modo show — a galera escolhe a próxima!',
          session.queue.slice(0, 2).map((t) => t.title.slice(0, 80)), 60,
          async (vencedor) => {
            const [a, b] = session.queue.splice(0, 2);
            session.queue = [...(vencedor === 0 ? [a, b] : [b, a]), ...session.queue];
            saveQueueState(guildId);
            enviarPainelMusica(session, session.current);
          }).catch(() => {});
      }
    }
  }
}

// Avisos de musica ("Tocando agora", fila acabou...) vao sempre pro
// canal de pedir musica, nao pro chat-geral.
function canalDeMusica(guild) {
  const textos = [...guild.channels.cache.values()].filter((c) => c.type === 0);
  return textos.find((c) => normTxt(c.name).includes('pedir')) ||
         textos.find((c) => normTxt(c.name).includes('musica')) || null;
}

// v83: estado local para o Golem Play (selo/chips/botao do canal).
// So dados publicos do proprio bot: versao, principal/reserva e ids de
// servidor/canal de musica. NENHUMA chave entra aqui.
function gravarEstadoPlay() {
  try {
    let guildId = '', canalId = '';
    for (const guild of client.guilds.cache.values()) {
      const canal = canalDeMusica(guild);
      if (canal) { guildId = guild.id; canalId = canal.id; break; }
      if (!guildId) guildId = guild.id;
    }
    const estado = {
      versao: VERSAO_ATUAL,
      principal: !!instanciaAtiva,
      pc: NOME_PC,
      guildId, canalPedirMusicaId: canalId,
      atualizadoEm: Date.now(),
    };
    fs.writeFileSync(require('path').join(__dirname, 'golem-estado.json'), JSON.stringify(estado));
  } catch (e) { /* estado do Play nunca derruba o bot */ }
}

async function createSession(guild, voiceChannel, textChannel) {
  const cfgInicial = carregarMusicaConfig();
  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    // v89: se pedido por voz/modo live ja estavam ligados, entra ouvindo
    // de verdade (selfDeaf false) em vez de entrar surdo e depender de
    // um segundo join pra comecar a escutar.
    selfDeaf: !(cfgInicial.pedidoVoz || cfgInicial.modoLive),
  });
  await entersState(connection, VoiceConnectionStatus.Ready, 15000);

  const player = createAudioPlayer();
  const volumeSalvo = carregarVolumeSalvo();
  const musicaCfg = carregarMusicaConfig();
  const session = {
    connection,
    player,
    resource: null,
    volume: volumeSalvo.volume,
    mutado: volumeSalvo.mutado,
    volumeAntesMute: volumeSalvo.volumeAntesMute,
    queue: [],
    current: null,
    tocadas: 0,
    textChannel: canalDeMusica(guild) || textChannel,
    voiceChannelId: voiceChannel.id,
    ytdlp: null,
    ffmpeg: null,
    advancing: false,
    historico: [],
    repeticao: musicaCfg.repeticao,
    modoLive: musicaCfg.modoLive,
    pedidoVoz: musicaCfg.pedidoVoz, // DESLIGADO por padrao
    votosPular: new Set(),
    fimNatural: false,
    trocaManual: false,
    donoFalando: false,
    escutando: false,
    guildId: guild.id,
  };
  session.guildRef = guild;
  sessions.set(guild.id, session);
  connection.subscribe(player);
  if (session.modoLive || session.pedidoVoz) {
    garantirEscuta(session, guild).catch((e) => console.error('[VOZ] Nao consegui escutar:', e.message));
  }

  player.on(AudioPlayerStatus.Idle, () => {
    console.log('[PLAYER] Faixa terminou, indo para a proxima.');
    session.fimNatural = !session.trocaManual;
    session.trocaManual = false;
    playNext(guild.id);
  });
  player.on('error', (err) => {
    console.error('[ERRO PLAYER]', err.message);
    // erro numa musica: so registra, sem apagar/editar o painel por cima
    playNext(guild.id);
  });
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5000),
      ]);
    } catch (_) {
      destroySession(guild.id, true);
    }
  });

  return session;
}

async function ensureSession(message) {
  const voiceChannel = message.member && message.member.voice && message.member.voice.channel;
  if (!voiceChannel) return null;
  let session = sessions.get(message.guild.id);
  if (session) {
    session.textChannel = canalDeMusica(message.guild) || message.channel;
    session.voiceChannelId = voiceChannel.id;
    if ((session.pedidoVoz || session.modoLive) && !session.escutando) {
      garantirEscuta(session, message.guild).catch((e) =>
        console.error('[VOZ] Nao consegui escutar:', e.message));
    }
    return session;
  }
  return createSession(message.guild, voiceChannel, message.channel);
}

// Ao ligar, volta a tocar o que estava tocando antes de reiniciar
async function restoreQueue() {
  const saved = loadQueueState();
  if (!saved) return false;
  try {
    const guild = client.guilds.cache.get(saved.guildId);
    if (!guild) return false;
    const voiceChannel = guild.channels.cache.get(saved.voiceChannelId);
    if (!voiceChannel) return false;
    const humans = voiceChannel.members ? voiceChannel.members.filter((m) => !m.user.bot).size : 0;
    if (!humans) {
      console.log('[FILA] Tem fila salva, mas o canal de voz esta vazio. Esperando alguem pedir continuar.');
      return false;
    }
    const textChannel = saved.textChannelId ? guild.channels.cache.get(saved.textChannelId) : null;
    const session = await createSession(guild, voiceChannel, textChannel);
    if (saved.volume != null) {
      session.volume = limitarVolume(saved.volume);
      session.mutado = !!saved.mutado;
      session.volumeAntesMute = limitarVolume(saved.volumeAntesMute || saved.volume || VOLUME_PADRAO);
    }
    if (saved.current && saved.posicaoSegundos) saved.current.offset = saved.posicaoSegundos;
    session.queue = [...(saved.current ? [saved.current] : []), ...(saved.queue || [])];
    session.historico = Array.isArray(saved.historico) ? saved.historico : [];
    if (['off', 'musica', 'fila'].includes(saved.repeticao)) session.repeticao = saved.repeticao;
    session.painelMsgId = saved.painelMsgId || null;
    session.painelChannelId = saved.painelChannelId || null;
    console.log('[FILA] Restaurando ' + session.queue.length + ' musica(s) da sessao anterior.');
    playNext(guild.id);
    return true;
  } catch (err) {
    console.error('[FILA] Nao consegui restaurar:', err.message);
    return false;
  }
}

// --- Promocoes de jogos (Steam BR + Epic gratis + outras lojas via CheapShark) ---
// v77: carrossel estilo loja da Steam — 1 mensagem, imagem grande do jogo,
// setas ◀ ▶ pra passar, contador e botao pra loja. Nada de lista feia.
function brl(cents) {
  return 'R$ ' + (cents / 100).toFixed(2).replace('.', ',');
}

async function fetchJson(url, headers) {
  const resp = await fetch(url, { headers: headers || {} });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  return resp.json();
}

// Imagem grande da Steam a partir do appid (header 460x215 / hero).
function imagemSteam(appid) {
  const id = String(appid || '').replace(/\D/g, '');
  return id ? 'https://cdn.akamai.steamstatic.com/steam/apps/' + id + '/header.jpg' : null;
}

async function steamDeals() {
  const data = await fetchJson(
    'https://store.steampowered.com/api/featuredcategories?cc=BR&l=portuguese',
    { 'User-Agent': 'Mozilla/5.0' }
  );
  const items = (data.specials && data.specials.items) || [];
  const seenIds = new Set();
  return items
    .filter((i) => {
      if (!i.discounted || i.discount_percent <= 0 || seenIds.has(i.id)) return false;
      seenIds.add(i.id);
      return true;
    })
    .sort((a, b) => b.discount_percent - a.discount_percent)
    .slice(0, 10)
    .map((i) => ({
      titulo: i.name,
      loja: 'Steam',
      desconto: i.discount_percent,
      precoAntigo: brl(i.original_price),
      precoNovo: brl(i.final_price),
      url: 'https://store.steampowered.com/app/' + i.id,
      appid: i.id,
      imagem: i.header_image || i.large_capsule_image || imagemSteam(i.id),
    }));
}

async function epicFree() {
  const data = await fetchJson(
    'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=pt-BR&country=BR&allowCountries=BR'
  );
  const elements = data?.data?.Catalog?.searchStore?.elements || [];
  const now = new Date();
  const deals = [];
  for (const el of elements) {
    const offers = el.promotions?.promotionalOffers?.[0]?.promotionalOffers || [];
    const active = offers.some((o) =>
      new Date(o.startDate) <= now && now <= new Date(o.endDate) &&
      o.discountSetting && o.discountSetting.discountPercentage === 0
    );
    if (!active) continue;
    const slug = el.productSlug || el.urlSlug;
    const imgs = el.keyImages || [];
    const img = imgs.find((k) => /OfferImageWide|DieselStoreFrontWide/i.test(k.type || '')) ||
      imgs.find((k) => /wide|thumbnail/i.test(k.type || '')) || imgs[0];
    const fmt = el.price && el.price.totalPrice && el.price.totalPrice.fmtPrice;
    deals.push({
      titulo: el.title,
      loja: 'Epic Games',
      desconto: 100,
      precoAntigo: fmt && fmt.originalPrice && fmt.originalPrice !== '0' ? fmt.originalPrice : null,
      precoNovo: 'GRÁTIS',
      url: slug ? 'https://store.epicgames.com/pt-BR/p/' + slug.replace(/\/home$/, '') : 'https://store.epicgames.com/pt-BR/free-games',
      slug: slug ? slug.replace(/\/home$/, '') : null,
      imagem: img ? img.url : null,
    });
  }
  return deals.slice(0, 5);
}

const LOJAS_CHEAPSHARK = { 7: 'GOG', 11: 'Humble Store', 15: 'Fanatical', 25: 'Epic Games' };
async function otherStoresDeals() {
  // CheapShark agrega GOG, Humble, Fanatical etc. Precos em dolar.
  const deals = await fetchJson(
    'https://www.cheapshark.com/api/1.0/deals?storeID=7,11,15,25&pageSize=30&sortBy=Savings&onSale=1',
    { 'User-Agent': 'GolemDiscordBot/1.0 (bot pessoal de promocoes)' }
  );
  if (!Array.isArray(deals)) throw new Error('resposta inesperada');
  const seen = new Set();
  const out = [];
  for (const d of deals) {
    if (seen.has(d.title)) continue;
    seen.add(d.title);
    out.push({
      titulo: d.title,
      loja: LOJAS_CHEAPSHARK[d.storeID] || 'Outra loja',
      desconto: Math.round(Number(d.savings)),
      precoAntigo: 'US$ ' + d.normalPrice,
      precoNovo: 'US$ ' + d.salePrice,
      url: 'https://www.cheapshark.com/redirect?dealID=' + d.dealID,
      appid: d.steamAppID || null,
      imagem: imagemSteam(d.steamAppID) || d.thumb || null,
    });
    if (out.length >= 5) break;
  }
  return out;
}

// Junta tudo: gratis da Epic primeiro, depois Steam, depois outras lojas.
async function buscarDealsPromo() {
  const deals = [];
  try { deals.push(...await epicFree()); } catch (err) { console.error('[PROMO] Epic falhou:', err.message); }
  try { deals.push(...await steamDeals()); } catch (err) { console.error('[PROMO] Steam falhou:', err.message); }
  try { deals.push(...await otherStoresDeals()); } catch (err) { console.error('[PROMO] CheapShark falhou:', err.message); }
  const vistos = new Set();
  return deals.filter((d) => {
    const chave = String(d.titulo || '').toLowerCase();
    if (!chave || vistos.has(chave)) return false;
    vistos.add(chave);
    return true;
  }).slice(0, 12);
}

// Texto puro (menu de musica / fallback sem carrossel)
async function buildPromoMessage() {
  const deals = await buscarDealsPromo();
  if (!deals.length) return null;
  const linhas = deals.map((d) => '- **' + d.titulo + '** (' + d.loja + ') — ' + d.desconto + '% OFF: ' +
    (d.precoAntigo ? '~~' + d.precoAntigo + '~~ por ' : '') + '**' + d.precoNovo + '**\n  ' + d.url);
  return '# 🎮 Promocoes de jogos de hoje\n' + linhas.join('\n') +
    '\n\n_Precos conferidos na hora da postagem. Confere na loja antes de comprar._';
}

// --- Carrossel v77 ---
const PROMO_MARCADOR = 'GOLEM-PROMO';
const promosAtuaisPath = path.join(__dirname, 'promocoes-atuais.json');
let promosAtuais = {};
try { promosAtuais = JSON.parse(fs.readFileSync(promosAtuaisPath, 'utf8')) || {}; } catch (e) {}
function salvarPromosAtuais() {
  try {
    const ids = Object.keys(promosAtuais)
      .sort((a, b) => (promosAtuais[b].atualizadoEm || 0) - (promosAtuais[a].atualizadoEm || 0));
    for (const id of ids.slice(5)) delete promosAtuais[id]; // so as 5 mais novas
    fs.writeFileSync(promosAtuaisPath, JSON.stringify(promosAtuais));
  } catch (e) { console.error('[PROMO] salvar carrossel:', e.message); }
}
function carregarPromosAtuais() {
  try { promosAtuais = JSON.parse(fs.readFileSync(promosAtuaisPath, 'utf8')) || {}; } catch (e) {}
  return promosAtuais;
}

// Navegacao com volta (ultimo -> primeiro e vice-versa)
function navegarPromo(indice, total, direcao) {
  if (!total || total < 1) return 0;
  return ((indice + direcao) % total + total) % total;
}

// v77 (1 jogo por vez): indice = jogo visivel (card gigante, igual zoom).
// Entrada velha em modo zoom retoma do zoomIndice; vitrine antiga, do indice.
function indicePromo(deals, indice) {
  const total = (deals || []).length;
  if (!total) return 0;
  return Math.min(Math.max(0, indice || 0), total - 1);
}
function indiceAtualPromo(entrada) {
  if (!entrada || !entrada.deals || !entrada.deals.length) return 0;
  const bruto = entrada.modo === 'zoom' ? entrada.zoomIndice : entrada.indice;
  return indicePromo(entrada.deals, bruto);
}

// Dados puros de um card (testavel sem discord.js)
function promoCardDados(deal, faixa) {
  const badge = deal.desconto >= 100 ? '🆓 GRÁTIS' : '🏷️ **-' + deal.desconto + '%**';
  const preco = (deal.precoAntigo ? '~~' + deal.precoAntigo + '~~  →  ' : '') + '**' + deal.precoNovo + '**';
  return {
    titulo: deal.titulo,
    descricao: badge + '\n' + preco + '\n🛒 ' + deal.loja,
    imagem: deal.imagem || null,
    url: deal.url || null,
    rodape: '◀ ▶ pra passar  •  ' + faixa + '  •  ' + PROMO_MARCADOR,
  };
}

// Compat: slide unico antigo (menu/fallback)
function promoSlideDados(deal, indice, total) {
  const pontos = Array.from({ length: total }, (_, i) => (i === indice ? '●' : '○')).join(' ');
  const d = promoCardDados(deal, (indice + 1) + '/' + total);
  return {
    titulo: '🎮 Promoções de jogos de hoje',
    descricao: '## ' + deal.titulo + '\n' + d.descricao + '\n\n' + pontos,
    imagem: d.imagem, url: d.url, rodape: d.rodape,
  };
}

function embedPromo(deal, indice, total) {
  const d = promoSlideDados(deal, indice, total);
  const e = new EmbedBuilder().setColor(COR.promo).setTitle(d.titulo)
    .setDescription(d.descricao).setFooter({ text: d.rodape });
  if (d.imagem) e.setImage(d.imagem);
  if (d.url) e.setURL(d.url);
  return e;
}

// Fallback: 1 embed com o jogo atual (imagem grande)
function embedsPromo(deals, indice, modo) {
  if (!(deals || []).length) return [];
  const i = modo && modo.modo === 'zoom'
    ? indicePromo(deals, modo.zoomIndice) : indicePromo(deals, indice);
  return [embedPromo(deals[i], i, deals.length)];
}

function rotuloCurtoPromo(titulo) {
  const t = String(titulo || 'jogo').trim();
  return '🛒 ' + (t.length > 18 ? t.slice(0, 17).trim() + '…' : t);
}

// Link que abre o APLICATIVO da loja (nao o site). Botao do Discord so aceita
// https, entao o botao e de interacao e responde com esse link clicavel.
function linkAppPromo(deal) {
  if (!deal) return null;
  const loja = String(deal.loja || '');
  const url = String(deal.url || '');
  if (/steam/i.test(loja)) {
    const m = String(deal.appid || '').match(/\d+/) || url.match(/\/app\/(\d+)/) ||
      String(deal.imagem || '').match(/\/apps\/(\d+)\//);
    if (m) return { app: 'Steam', link: 'steam://store/' + (m[1] || m[0]) };
  }
  if (/epic/i.test(loja)) {
    const slug = String(deal.slug || '').replace(/\/home$/, '') ||
      (url.match(/epicgames\.com\/(?:[a-z-]+\/)?p\/([^/?#]+)/i) || [])[1];
    if (slug) return { app: 'Epic Games', link: 'com.epicgames.launcher://store/p/' + slug };
  }
  return deal.url ? { app: loja || 'loja', link: deal.url } : null;
}

function botoesPromo(msgId, dealsVisiveis, B, inicio, modo) {
  const ActionRowBuilderX = (B && B.ActionRowBuilder) || ActionRowBuilder;
  const ButtonBuilderX = (B && B.ButtonBuilder) || ButtonBuilder;
  const ButtonStyleX = (B && B.ButtonStyle) || ButtonStyle;
  const lista = Array.isArray(dealsVisiveis) ? dealsVisiveis : [dealsVisiveis].filter(Boolean);
  const deal = lista[0];
  const abs = modo && modo.modo === 'zoom' && modo.zoomIndice != null
    ? modo.zoomIndice : (inicio || 0);
  // 1 jogo gigante: seta esquerda, carrinho (abre no aplicativo), seta direita
  const row = new ActionRowBuilderX().addComponents(
    new ButtonBuilderX().setCustomId('promo:prev:' + msgId).setLabel('◀').setStyle(ButtonStyleX.Primary));
  if (deal && (deal.url || deal.appid || deal.slug)) {
    row.addComponents(new ButtonBuilderX()
      .setCustomId('promo:app:' + abs)
      .setLabel(rotuloCurtoPromo(deal.titulo))
      .setStyle(ButtonStyleX.Secondary));
  }
  row.addComponents(
    new ButtonBuilderX().setCustomId('promo:next:' + msgId).setLabel('▶').setStyle(ButtonStyleX.Primary));
  return [row];
}

// A entrada do carrossel e 1 mensagem so, com 1 jogo gigante por vez.
// msgIds so aparece em entrada velha (formato independente, ja abandonado):
// o lookup por ele deixa botao antigo ainda achar a entrada.
function acharEntradaPromo(promos, msgId) {
  const todas = promos || {};
  if (todas[msgId]) return { chave: msgId, entrada: todas[msgId] };
  for (const [chave, e] of Object.entries(todas)) {
    if (e && Array.isArray(e.msgIds) && e.msgIds.includes(msgId)) return { chave, entrada: e };
  }
  return { chave: null, entrada: null };
}



// v77 (1 jogo gigante): Components V2 como fallback do anexo solto.
// Sem texto duplicado: nome/desconto/preco ja estao desenhados na imagem;
// embaixo so setas, carrinho e contador.
function promoContainerDados(deals, indice, modo) {
  const total = (deals || []).length;
  const i = modo && modo.modo === 'zoom'
    ? indicePromo(deals, modo.zoomIndice) : indicePromo(deals, indice);
  const deal = total ? deals[i] : null;
  const faixa = total ? (i + 1) + '/' + total : '0/0';
  return {
    cabecalho: '## 🎮 Promoções de jogos de hoje',
    imagens: deal && deal.imagem ? [{ url: deal.imagem, descricao: deal.titulo }] : [],
    rodape: '-# ◀ ▶ pra passar  •  ' + faixa + '  •  ' + PROMO_MARCADOR,
    atual: { visiveis: deal ? [deal] : [], indice: i, total, faixa },
  };
}


// v77 (card gigante): 1 jogo por vez, 1600x900 (capa + faixa Steam com
// nome, selo verde, precos e setas < > desenhados NA imagem via ffmpeg).
// Grade de anexos/embeds desigualava e a colagem de 3 abria os 3 juntos no
// clique; 1 card so resolve: grande, independente e passa sozinho.
// Sem fonte/ffmpeg/rede, volta pra foto do jogo. Cache em ./promo-cache/.
const PROMO_ZOOM_W = 1600; // card gigante 1600x900 (capa + faixa)
const PROMO_ZOOM_CAPA_H = 700;
const PROMO_ZOOM_FAIXA_H = 200;
const promoCacheDir = path.join(__dirname, 'promo-cache');

function chaveZoomPromo(deal) {
  const d = deal || {};
  const base = 'zoom-v79-' + PROMO_ZOOM_W + 'x' + PROMO_ZOOM_CAPA_H + '+' + PROMO_ZOOM_FAIXA_H + '-setas|' +
    [d.imagem || '', d.titulo || '', d.desconto || 0,
     d.precoAntigo || '', d.precoNovo || '', d.loja || ''].join('|');
  let h1 = 5381, h2 = 52711;
  for (let i = 0; i < base.length; i++) {
    const c = base.charCodeAt(i);
    h1 = ((h1 * 33) ^ c) >>> 0;
    h2 = ((h2 * 31) + c) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

// Escapa texto pro drawtext do ffmpeg (: ' % \ sao especiais la dentro)
function escaparDrawtextPromo(texto) {
  return String(texto || '')
    .replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, '’')
    .replace(/\[/g, '\\[').replace(/\]/g, '\\]')
    .replace(/,/g, '\\,').replace(/;/g, '\\;');
}

function fontePromo(existe) {
  const checar = existe || ((f) => { try { return fs.existsSync(f); } catch (e) { return false; } });
  for (const f of ['C:/Windows/Fonts/arialbd.ttf', 'C:/Windows/Fonts/arial.ttf']) {
    if (checar(f)) return f;
  }
  return null; // sem fonte: card sai sem texto (texto do Discord fica)
}

// 1 card 1600x900, capa 1600x700 + faixa Steam 200
function filtroZoomPromo(deal, fontfile) {
  const W = PROMO_ZOOM_W, capa = PROMO_ZOOM_CAPA_H;
  const altura = fontfile ? capa + PROMO_ZOOM_FAIXA_H : capa;
  const corta = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1).trim() + '…' : t; };
  const fonte = fontfile ? ":fontfile='" + String(fontfile).replace(/:/g, '\\:') + "'" : '';
  let f = '[0:v]scale=' + W + ':' + capa +
    ':force_original_aspect_ratio=increase,crop=' + W + ':' + capa + ',setsar=1';
  if (fontfile) {
    f += ',pad=' + W + ':' + altura + ':0:0:color=0x1b2838';
    const texto = (t, x, y, tam, cor) => ',drawtext=text=\'' + escaparDrawtextPromo(t) + '\'' +
      fonte + ':expansion=none:fontsize=' + tam + ':fontcolor=' + cor + ':x=' + x + ':y=' + y;
    f += texto(corta(deal.titulo, 34), 48, capa + 28, 72, 'white');
    const selo = deal.desconto >= 100 ? 'GRÁTIS' : '-' + deal.desconto + '%';
    const seloW = Math.max(240, selo.length * 42 + 64);
    f += ',drawbox=x=48:y=' + (capa + 118) + ':w=' + seloW + ':h=68:color=0x4c6b22:t=fill';
    f += texto(selo, 48 + Math.max(20, (seloW - selo.length * 36) / 2), capa + 128, 54, '0xbeee11');
    const precoX = 48 + seloW + 36;
    if (deal.precoAntigo) {
      f += texto(deal.precoAntigo, precoX, capa + 112, 38, '0x738895');
      f += ',drawbox=x=' + precoX + ':y=' + (capa + 134) + ':w=' +
        Math.min(360, String(deal.precoAntigo).length * 22) + ':h=4:color=0x738895:t=fill';
      f += texto(deal.precoNovo, precoX, capa + 150, 48, '0xbeee11');
    } else {
      f += texto(deal.precoNovo, precoX, capa + 128, 48, '0xbeee11');
    }
    if (deal.loja) f += texto(corta(deal.loja, 18), W - 48 - Math.min(420, String(deal.loja).length * 24), capa + 40, 40, '0x8f98a0');
    // Setas GRANDES desenhadas nas bordas da imagem (uma de cada lado, igual
    // vitrine): faixa escura translucida + < > bem grande no meio da capa.
    const setaY = Math.round((capa - 190) / 2);
    const seta = (simbolo, x) => ',drawtext=text=\'' + simbolo + '\'' + fonte +
      ':expansion=none:fontsize=190:fontcolor=white:x=' + x + ':y=' + setaY +
      ':box=1:boxcolor=black@0.45:boxborderw=28';
    f += seta('<', 36);
    f += seta('>', W - 175);
  }
  return f + '[out]';
}

function executarFfmpegPromo(args) {
  return new Promise((resolve) => {
    let proc;
    try { proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); }
    catch (e) { return resolve(1); }
    let err = '';
    if (proc.stderr) proc.stderr.on('data', (d) => { err = (err + d.toString()).slice(-800); });
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (e) {} }, 25000);
    proc.on('error', () => { clearTimeout(timer); resolve(1); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && err.trim()) console.error('[PROMO] ffmpeg:', err.trim().split(/\r?\n/).slice(-3).join(' | '));
      resolve(code == null ? 1 : code);
    });
  });
}

async function baixarImagemPromo(url) {
  const resp = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  const buf = Buffer.from(await resp.arrayBuffer());
  if (!buf.length) throw new Error('imagem vazia');
  return buf;
}

// Mantem so as colagens mais novas no cache (seta de volta reaproveita)
function podarColagensPromo(dir, manter) {
  try {
    const arquivos = fs.readdirSync(dir)
      .filter((f) => /^promo-[0-9a-f]+\.jpg$/i.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const a of arquivos.slice(manter || 20)) {
      try { fs.unlinkSync(path.join(dir, a.f)); } catch (e) {}
    }
  } catch (e) {}
}

// Monta (ou reaproveita do cache) o card gigante de 1 jogo.
// Retorna { arquivo, nome, url } ou null (cai pra foto do jogo).
async function gerarCardGrandePromo(deal, deps) {
  const d = deps || {};
  const baixar = d.baixar || baixarImagemPromo;
  const executar = d.executar || executarFfmpegPromo;
  const dir = d.dir || promoCacheDir;
  if (!deal || !deal.imagem) return null;
  const nome = 'promo-' + chaveZoomPromo(deal) + '.jpg';
  const arquivo = path.join(dir, nome);
  const resultado = { arquivo, nome, url: 'attachment://' + nome };
  try {
    if (fs.existsSync(arquivo) && fs.statSync(arquivo).size > 0) return resultado; // cache
  } catch (e) {}
  const temporarios = [];
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, nome.replace('.jpg', '-in0.img'));
    temporarios.push(tmp);
    fs.writeFileSync(tmp, await baixar(deal.imagem));
    const saidaTmp = arquivo.replace('.jpg', '-tmp.jpg');
    temporarios.push(saidaTmp);
    const fontfile = d.fontfile !== undefined ? d.fontfile : fontePromo();
    const args = ['-y', '-i', tmp, '-filter_complex', filtroZoomPromo(deal, fontfile),
      '-map', '[out]', '-frames:v', '1', '-q:v', '3', saidaTmp];
    const code = await executar(args);
    if (code !== 0 || !fs.existsSync(saidaTmp) || !fs.statSync(saidaTmp).size) {
      throw new Error('ffmpeg saiu com codigo ' + code);
    }
    fs.renameSync(saidaTmp, arquivo);
    podarColagensPromo(dir, 60); // 1 card por jogo: cache cobre a lista toda
    return resultado;
  } catch (e) {
    console.error('[PROMO] card gigante falhou, uso foto:', e.message);
    try { if (fs.existsSync(arquivo) && !fs.statSync(arquivo).size) fs.unlinkSync(arquivo); } catch (e2) {}
    return null;
  } finally {
    for (const t of temporarios) { try { fs.unlinkSync(t); } catch (e) {} }
  }
}

// Normaliza o card pra lista de arquivos anexaveis
function arquivosPromo(card) {
  return (Array.isArray(card) ? card : [card])
    .filter((c) => c && c.arquivo && c.nome && c.url);
}

function containerPromo(deals, indice, msgId, B, card, modo) {
  const builders = B || { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MediaGalleryBuilder, MediaGalleryItemBuilder };
  if (!builders.ContainerBuilder || !builders.TextDisplayBuilder) throw new Error('sem Components V2');
  const d = promoContainerDados(deals, indice, modo);
  const c = new builders.ContainerBuilder();
  if (c.setAccentColor) c.setAccentColor(COR.promo);
  c.addTextDisplayComponents(new builders.TextDisplayBuilder().setContent(d.cabecalho));
  if (builders.MediaGalleryBuilder && builders.MediaGalleryItemBuilder && c.addMediaGalleryComponents) {
    const galeria = new builders.MediaGalleryBuilder();
    const arquivos = arquivosPromo(card);
    if (arquivos.length) {
      // card gigante como item unico da galeria
      arquivos.forEach((arq, i) => {
        const item = new builders.MediaGalleryItemBuilder().setURL(arq.url);
        if (item.setDescription && d.imagens[i]) item.setDescription(d.imagens[i].descricao);
        galeria.addItems(item);
      });
      c.addMediaGalleryComponents(galeria);
    } else if (d.imagens.length) {
      for (const img of d.imagens) {
        const item = new builders.MediaGalleryItemBuilder().setURL(img.url);
        if (item.setDescription) item.setDescription(img.descricao);
        galeria.addItems(item);
      }
      c.addMediaGalleryComponents(galeria); // fallback: galeria de fotos
    }
  }
  if (c.addActionRowComponents) {
    for (const row of botoesPromo(msgId, d.atual.visiveis, builders, d.atual.indice, modo)) {
      c.addActionRowComponents(row); // setas + carrinho
    }
  }
  c.addTextDisplayComponents(new builders.TextDisplayBuilder().setContent(d.rodape));
  return c;
}

// Payload V2 (1 container); quem chama cai pros embeds se o Discord recusar.
function payloadPromo(deals, indice, msgId, card, modo) {
  if (!ContainerBuilder || !MessageFlags || !MessageFlags.IsComponentsV2) throw new Error('sem Components V2');
  const payload = { components: [containerPromo(deals, indice, msgId, null, card, modo)],
    flags: MessageFlags.IsComponentsV2, embeds: [] };
  const arquivos = arquivosPromo(card);
  if (arquivos.length && AttachmentBuilder) {
    payload.files = arquivos.map((a) => new AttachmentBuilder(a.arquivo, { name: a.nome }));
    payload.attachments = []; // edit troca os anexos velhos pelos novos (nao acumula)
  }
  return payload;
}

// Vista principal: mensagem solta com 1 card gigante (1 anexo, 1 jogo).
function payloadPromoPlano(deals, indice, msgId, card, modo) {
  const arquivos = arquivosPromo(card);
  if (!arquivos.length || !AttachmentBuilder) throw new Error('sem card pra anexo');
  const d = promoContainerDados(deals, indice, modo);
  return {
    content: d.cabecalho + '\n' + d.rodape,
    files: arquivos.map((a) => new AttachmentBuilder(a.arquivo, { name: a.nome })),
    attachments: [], // edit troca os anexos velhos pelos novos (nao acumula)
    embeds: [],
    components: botoesPromo(msgId, d.atual.visiveis, null, d.atual.indice, modo),
  };
}
// Tenta anexo solto (card gigante); se recusar, container V2;
// quem chama cai pros embeds antigos.
async function enviarPromo(channel, deals, indice, msgId, card, modo) {
  try { return await enviarComPrioridade(channel, payloadPromoPlano(deals, indice, msgId, card, modo), 'normal'); }
  catch (e) { console.error('[PROMO] anexo solto recusado, uso container:', e.message); }
  return enviarComPrioridade(channel, payloadPromo(deals, indice, msgId, card, modo), 'normal');
}
function mensagemEhComponentsV2(msg) {
  try {
    if (!msg || !msg.flags) return false;
    if (typeof msg.flags.has === 'function' && MessageFlags && MessageFlags.IsComponentsV2) {
      return msg.flags.has(MessageFlags.IsComponentsV2);
    }
    const bits = Number(msg.flags.bitfield != null ? msg.flags.bitfield : msg.flags);
    return !!(bits & 32768); // MessageFlags.IsComponentsV2
  } catch (e) { return false; }
}
async function editarPromo(msg, deals, indice, card, modo) {
  // v79: mensagem que ja e Components V2 NAO aceita content/embeds legados
  // (MESSAGE_CANNOT_USE_LEGACY_FIELDS_WITH_COMPONENTS_V2 a cada 5s).
  // Edita direto no container, sem tentar o payload plano antes.
  if (mensagemEhComponentsV2(msg)) {
    return msg.edit(payloadPromo(deals, indice, msg.id, card, modo));
  }
  try { return await msg.edit(payloadPromoPlano(deals, indice, msg.id, card, modo)); }
  catch (e) { console.error('[PROMO] edit anexo recusado, uso container:', e.message); }
  return msg.edit(payloadPromo(deals, indice, msg.id, card, modo));
}

// Edita o carrossel pro jogo atual da entrada (seta manual e automatico)
async function editarCarrosselPromo(msg, entrada, deps) {
  const d = deps || {};
  const gerar = d.gerar || gerarCardGrandePromo;
  // Migra entrada velha (3 mensagens independentes): apaga as extras e fica
  // so esta, com 1 jogo gigante por vez.
  if (Array.isArray(entrada.msgIds) && entrada.msgIds.length > 1) {
    const canal = d.canal || msg.channel;
    for (const id of entrada.msgIds) {
      if (id === msg.id || !canal || !canal.messages) continue;
      try { const extra = await canal.messages.fetch(id); await extra.delete(); } catch (e) {}
    }
  }
  delete entrada.msgIds;
  delete entrada.zoomMsgId;
  const i = indiceAtualPromo(entrada); // zoom/vitrine antigos viram o atual
  entrada.indice = i;
  entrada.zoomIndice = i;
  entrada.modo = 'unico';
  const deal = entrada.deals[i];
  const card = await gerar(deal).catch(() => null);
  try {
    await editarPromo(msg, entrada.deals, i, card, null);
  } catch (e) {
    if (e && (e.code === 10008 || /unknown message/i.test(e.message || ''))) throw e;
    if (mensagemEhComponentsV2(msg)) throw e; // V2 nao aceita content/embeds legados
    await msg.edit({
      content: '',
      embeds: embedsPromo(entrada.deals, i, null),
      components: botoesPromo(msg.id, [deal], null, i, null),
      attachments: [],
    });
  }
  // Prepara o proximo card em segundo plano: a passagem de 5s nao espera
  // download/ffmpeg (cache quente quando a seta/automatico chegar nele).
  if (entrada.deals.length > 1) {
    const proximo = entrada.deals[navegarPromo(i, entrada.deals.length, 1)];
    gerar(proximo).catch(() => {});
  }
  return { visiveis: [deal], indice: i, total: entrada.deals.length,
    faixa: (i + 1) + '/' + entrada.deals.length };
}

// v77 (vitrine viva): 1 jogo gigante por vez, passa SOZINHO a cada 5s,
// em loop. Seta manual pausa 60s (a pessoa ta olhando) e depois retoma.
// So o PC principal edita; reserva nunca. Estado (indice + pausa) fica no
// promocoes-atuais.json, entao restart retoma o carrossel mais novo.
// Mensagem apagada = encerra (nao fica tentando nem cai pra carrossel velho).
const PROMO_AUTO_INTERVALO_MS = 5 * 1000; // 5s: rapido, 1 jogo por vez
const PROMO_AUTO_PAUSA_MS = 60 * 1000;
let promoAutoTimer = null;
let promoAutoMsgId = null; // alvo atual (ultimo carrossel postado/retomado)
let promoAutoRodando = false; // trava: card lento nao empilha ticks
let promoEditandoId = null; // seta manual editando: automatico espera

function promoAutoDevePassar(entrada, agora) {
  if (!entrada || !entrada.deals || entrada.deals.length <= 1) return false;
  return !(Number(entrada.pausadoAte) > (agora || Date.now()));
}

// Carrossel mais novo com canal conhecido (pra retomar depois do restart)
function ultimoCarrosselPromoId(promos) {
  let melhorId = null, melhorTs = -1;
  for (const [id, e] of Object.entries(promos || {})) {
    if (!e || !e.deals || !e.deals.length || !e.canalId) continue;
    const ts = Number(e.atualizadoEm) || 0;
    if (ts >= melhorTs) { melhorTs = ts; melhorId = id; }
  }
  return melhorId;
}

async function avancarPromoAutomatica(deps) {
  const d = deps || {};
  const ativa = d.instanciaAtiva !== undefined ? d.instanciaAtiva : instanciaAtiva;
  if (!ativa) return { ok: false, motivo: 'reserva' }; // so principal passa
  if (promoAutoRodando) return { ok: false, motivo: 'ocupado' };
  const promos = d.promos || promosAtuais;
  const msgId = d.msgId || promoAutoMsgId;
  if (!msgId) return { ok: false, motivo: 'sem-alvo' };
  const entrada = promos[msgId];
  if (!entrada || !entrada.deals || !entrada.deals.length || !entrada.canalId) {
    if (!d.msgId) promoAutoMsgId = null;
    return { ok: false, motivo: 'sem-entrada' };
  }
  const agora = d.agora || Date.now();
  if (!promoAutoDevePassar(entrada, agora)) {
    return { ok: false, motivo: Number(entrada.pausadoAte) > agora ? 'pausado' : 'poucos' };
  }
  if (promoEditandoId === msgId) return { ok: false, motivo: 'editando' };
  const salvar = d.salvar || salvarPromosAtuais;
  const buscarCanal = d.buscarCanal || (async (id) =>
    client.channels.cache.get(id) || client.channels.fetch(id));
  const editar = d.editar || editarCarrosselPromo;
  promoAutoRodando = true;
  const indiceAntes = indiceAtualPromo(entrada);
  try {
    const canal = await buscarCanal(entrada.canalId);
    if (!canal || !canal.messages) throw Object.assign(new Error('canal sumiu'), { code: 10003 });
    const msg = await canal.messages.fetch(msgId); // apagada -> 10008
    entrada.indice = navegarPromo(indiceAntes, entrada.deals.length, 1); // 1 por vez, loop
    entrada.zoomIndice = entrada.indice;
    entrada.modo = 'unico';
    await editar(msg, entrada);
    entrada.atualizadoEm = agora;
    if (Number(entrada.pausadoAte) <= agora) delete entrada.pausadoAte;
    salvar(); // persiste indice: restart retoma daqui
    return { ok: true, indice: entrada.indice };
  } catch (e) {
    entrada.indice = indiceAntes;
    const apagada = e && (e.code === 10008 || e.code === 10003 ||
      /unknown (message|channel)/i.test(e.message || ''));
    if (apagada) {
      delete promos[msgId];
      if (!d.msgId && promoAutoMsgId === msgId) promoAutoMsgId = null; // encerra
      salvar();
      console.log('[PROMO] Carrossel apagado, automatico encerrado.');
      return { ok: false, motivo: 'apagada' };
    }
    if (e && (e.code === 429 || /rate limit/i.test(e.message || ''))) {
      entrada.pausadoAte = agora + PROMO_AUTO_PAUSA_MS; // respira 60s
      salvar();
      return { ok: false, motivo: 'rate-limit' };
    }
    console.error('[PROMO] automatico:', e.message);
    return { ok: false, motivo: 'erro' };
  } finally {
    promoAutoRodando = false;
  }
}

// Liga o timer (idempotente). Retoma o carrossel mais novo se nao houver alvo.
function iniciarPromoAutomatica(deps) {
  const d = deps || {};
  if (!promoAutoMsgId) {
    promoAutoMsgId = ultimoCarrosselPromoId(d.promos || promosAtuais);
    if (promoAutoMsgId) console.log('[PROMO] Carrossel automatico retomado (1 jogo a cada 5s).');
  }
  if (promoAutoTimer) return promoAutoTimer;
  const agendar = d.setInterval || setInterval;
  const tick = d.tick || (() => avancarPromoAutomatica().catch(() => {}));
  promoAutoTimer = agendar(tick, PROMO_AUTO_INTERVALO_MS);
  if (promoAutoTimer && promoAutoTimer.unref) promoAutoTimer.unref();
  return promoAutoTimer;
}

// E mensagem de promocao postada pelo Golem? (carrossel novo, embeds
// empilhados ou a lista feia antiga). So posts de promo: resposta de comando
// ("Procurando...", "Ta ai em cima") e mensagem de gente NAO entram.
function ehMensagemPromo(m, botId) {
  if (!m || !m.author || !botId || m.author.id !== botId) return false;
  const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let texto = norm(m.content);
  for (const emb of (m.embeds || [])) {
    texto += '\n' + norm(emb && emb.title) + '\n' + norm(emb && emb.author && emb.author.name) +
      '\n' + norm(emb && emb.footer && emb.footer.text) + '\n' + norm(emb && emb.description);
  }
  try { texto += '\n' + norm(JSON.stringify(m.components || [])); } catch (e) {}
  return texto.includes(norm(PROMO_MARCADOR)) ||
    texto.includes('promocoes de jogos de hoje') ||
    texto.includes('promocoes (continuacao)');
}

// Quando a mensagem nasceu (createdTimestamp ou o proprio snowflake)
function promoTimestamp(m) {
  if (m && m.createdTimestamp) return m.createdTimestamp;
  try { return Number((BigInt(String(m.id)) >> 22n) + 1420070400000n); } catch (e) { return 0; }
}

// Apaga TODAS as promos velhas do bot no canal, deixando so a nova (manterId).
// Pagina o historico inteiro (lotes de 100 com cursor `before`, ate 2000
// mensagens escaneadas): promo antiga enterrada nao sobra. Recentes (<14d)
// vao de bulkDelete; velhas, uma a uma com respiro pra nao tomar rate limit.
async function apagarPromosVelhas(channel, opcoes) {
  const o = opcoes || {};
  const manterIds = new Set([].concat(o.manterIds || [], o.manterId ? [o.manterId] : []));
  const maxMensagens = o.maxMensagens || 2000;
  const agora = o.agora || Date.now();
  const botId = o.botId || (client.user && client.user.id);
  const esperar = o.esperar || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let apagadas = 0, escaneadas = 0;
  try {
    if (!botId || !channel || !channel.messages) return { apagadas, escaneadas };
    // 1) Coleta paginando (sem apagar no meio, pra nao baguncar o cursor)
    const alvos = [];
    let cursor = null;
    while (escaneadas < maxMensagens) {
      const lote = Math.min(100, maxMensagens - escaneadas);
      const opcoesFetch = { limit: lote };
      if (cursor) opcoesFetch.before = cursor;
      const msgs = await channel.messages.fetch(opcoesFetch);
      const lista = [...msgs.values()];
      if (!lista.length) break;
      escaneadas += lista.length;
      for (const m of lista) {
        if (!manterIds.has(m.id) && ehMensagemPromo(m, botId)) alvos.push(m);
      }
      const ultimoId = lista[lista.length - 1].id;
      if (lista.length < lote || ultimoId === cursor) break;
      cursor = ultimoId;
    }
    // 2) Apaga: recentes em bloco, velhas uma a uma
    const limiteBulk = agora - (14 * 24 * 60 * 60 * 1000 - 60000);
    const recentes = alvos.filter((m) => promoTimestamp(m) > limiteBulk);
    const velhas = alvos.filter((m) => promoTimestamp(m) <= limiteBulk);
    const apagarUma = async (m) => {
      try { await m.delete(); apagadas++; } catch (e) { /* ja era / sem permissao */ }
    };
    for (let i = 0; i < recentes.length; i += 100) {
      const bloco = recentes.slice(i, i + 100);
      if (bloco.length >= 2 && channel.bulkDelete) {
        try {
          const res = await channel.bulkDelete(bloco, true);
          apagadas += (res && typeof res.size === 'number') ? res.size : bloco.length;
          continue;
        } catch (e) { /* bulk recusado: cai pra uma a uma abaixo */ }
      }
      for (const m of bloco) await apagarUma(m);
    }
    for (let i = 0; i < velhas.length; i++) {
      if (i > 0) await esperar(350); // respiro entre deletes individuais
      await apagarUma(velhas[i]);
    }
    // 3) Esquece carrosseis velhos desse canal (botao de mensagem apagada morre)
    let mexeu = false;
    for (const id of Object.keys(promosAtuais)) {
      const e = promosAtuais[id];
      const viva = manterIds.has(id) || (e && Array.isArray(e.msgIds) && e.msgIds.some((x) => manterIds.has(x)));
      if (!viva && e && e.canalId === channel.id) {
        delete promosAtuais[id]; mexeu = true;
      }
    }
    if (mexeu) salvarPromosAtuais();
    if (apagadas) console.log('[PROMO] Apaguei ' + apagadas + ' promo(s) velha(s) no #' +
      (channel.name || channel.id) + ' (escaneadas ' + escaneadas + '), fica so a nova.');
  } catch (e) { console.error('[PROMO] limpar velhas:', e.message); }
  return { apagadas, escaneadas };
}

async function postPromosToChannel(channel) {
  const deals = await buscarDealsPromo();
  if (!deals.length) return false;
  promoAutoMsgId = null; // automatico espera a nova nascer (velhas vao ser apagadas)
  await apagarPromosVelhas(channel);
  // 1 mensagem so: 1 jogo gigante por vez, passando sozinho a cada 5s.
  // Texto minimo, info ja esta na imagem.
  const card = await gerarCardGrandePromo(deals[0]).catch(() => null);
  const msg = await enviarPromo(channel, deals, 0, '0', card, null);
  promosAtuais[msg.id] = { deals, indice: 0, modo: 'unico', zoomIndice: 0,
    canalId: channel.id, atualizadoEm: Date.now() };
  salvarPromosAtuais();
  promoAutoMsgId = msg.id; // vitrine viva: passa sozinha a cada 5s
  if (promoAutoTimer) { clearInterval(promoAutoTimer); promoAutoTimer = null; } // 1a passagem so apos 5s
  iniciarPromoAutomatica();
  // Reescreve os botoes com o id real da mensagem (sobrevive restart)
  await editarPromo(msg, deals, 0, card, null).catch(() => {});
  if (deals.length > 1) gerarCardGrandePromo(deals[1]).catch(() => {}); // proximo quente
  // Varre de novo mantendo so essa 1: nenhuma promo velha (nem corrida) sobra
  await apagarPromosVelhas(channel, { manterId: msg.id });
  return true;
}

// Posta sozinho todo dia as 10h no canal que tiver "promo" no nome
const PROMO_HOUR = 10;
const promoStatePath = path.join(__dirname, 'promocoes-ultimo.txt');
async function dailyPromoCheck() {
  if (!instanciaAtiva) return;
  try {
    const now = new Date();
    if (now.getHours() < PROMO_HOUR) return;
    const today = now.toISOString().slice(0, 10);
    let last = '';
    if (fs.existsSync(promoStatePath)) last = fs.readFileSync(promoStatePath, 'utf8').trim();
    if (last === today) return;
    let posted = false;
    for (const guild of client.guilds.cache.values()) {
      const channel = guild.channels.cache.find((c) =>
        c.isTextBased && c.isTextBased() && /promo/i.test(c.name));
      if (channel) {
        if (await postPromosToChannel(channel)) posted = true;
      }
    }
    if (posted) {
      fs.writeFileSync(promoStatePath, today);
      agendarSyncEstado();
      console.log('[PROMO] Promocoes do dia postadas.');
    }
  } catch (err) {
    console.error('[PROMO] Erro na postagem diaria:', err.message);
  }
}

client.once('clientReady', async () => {
  console.log('[OK] Bot online como ' + client.user.tag + ' | v' + VERSAO_ATUAL + ' | PC: ' + NOME_PC);
  await iniciarRevezamento();
  gravarEstadoPlay();
  setInterval(gravarEstadoPlay, 15000); // v83: Golem Play le daqui (principal/reserva/canal)
  verificarAtualizacao(false);
  setInterval(() => verificarAtualizacao(false), 5 * 60 * 1000); // v83: confere ao ligar (acima) e a cada 5min
  if (!instanciaAtiva) {
    console.log('[REVEZAMENTO] Outro PC ta no comando. Fico de reserva, sem processar comandos.');
    return; // reserva: nao limpa canal, nao restaura fila, nao posta promo
  }
  console.log('[INFO] Comandos (com ou sem !): tocar <link, playlist ou nome> | pular | parar | fila | pausar | continuar | promocoes');
  // Limpa mensagens velhas do Golem no canal de musica (sobra de reinicio)
  (async () => {
    for (const guild of client.guilds.cache.values()) {
      const canal = canalDeMusica(guild);
      if (!canal) continue;
      try {
        const msgs = await canal.messages.fetch({ limit: 100 });
        const minhas = msgs.filter((m) => m.author.id === client.user.id && !ehMensagemPainel(m));
        for (const m of minhas.values()) await m.delete().catch(() => {});
        if (minhas.size) console.log('[LIMPEZA] Apaguei ' + minhas.size + ' mensagem(ns) velha(s) no #' + canal.name);
      } catch (e) { console.error('[LIMPEZA]', e.message); }
    }
    restoreQueue();
  })();
  // Salva a posicao da musica a cada 5s pra continuar de onde parou
  setInterval(() => { for (const gid of sessions.keys()) saveQueueState(gid); }, 5000);
  dailyPromoCheck();
  setInterval(dailyPromoCheck, 60 * 1000);
  // Comandos slash (/) igual bot grande, sem tirar os comandos escritos
  const slash = [
    { name: 'tocar', description: 'Tocar uma musica', options: [{ name: 'musica', description: 'Nome, link ou playlist', type: 3, required: true }] },
    { name: 'fila', description: 'Ver a fila de musicas' },
    { name: 'pular', description: 'Pular a musica atual' },
    { name: 'pausar', description: 'Pausar a musica' },
    { name: 'continuar', description: 'Continuar a musica' },
    { name: 'parar', description: 'Parar a musica' },
    { name: 'ranking', description: 'Ranking de nivel do servidor' },
    { name: 'regras', description: 'Ver as regras do servidor' },
    { name: 'promocoes', description: 'Promocoes de jogos de hoje' },
    { name: 'meme', description: 'Postar um meme no canal de memes' },
    { name: 'reiniciar', description: 'Reiniciar o Golem (so chefes)' },
    { name: 'ajuda', description: 'Ajuda do Golem' },
    { name: 'versao', description: 'Versao atual do Golem' },
    { name: 'atualizar', description: 'Conferir atualizacao do Golem (so chefes)' },
    { name: 'impulsos', description: 'Beneficios de impulsionar o servidor' },
    { name: 'duo', description: 'Procurar duo pra jogar', options: [{ name: 'jogo', description: 'Qual jogo?', type: 3, required: false }] },
    { name: 'nitro', description: 'Ultima promocao de Nitro gratis conhecida' },
    { name: 'aniversario', description: 'Salvar seu aniversario (DD/MM)', options: [{ name: 'data', description: 'DD/MM', type: 3, required: false }] },
    { name: 'sugerir', description: 'Sugerir algo pro servidor (com votacao)', options: [{ name: 'texto', description: 'Sua sugestao', type: 3, required: true }] },
    { name: 'status', description: 'Quem ta online e jogando o que' },
    { name: 'organizar', description: 'Atualizar fotos/containers vermelhos, sem reorganizar (so chefes)' },
    { name: 'limpar', description: 'Zerar este canal de uma vez (so chefes)' },
    { name: 'convites', description: 'Ranking de convites e fontes (twitch/tiktok/youtube)', options: [{ name: 'texto', description: 'fontes, meus, ou criar twitch (chefes)', type: 3, required: false }] },
  ];
  // Boot nao reorganiza: nada de sincronizar cargos/canais aqui.
  // Sem organizacao automatica de cargo/canal/categoria no boot (ja organizado).
  setInterval(() => { indiceStatus++; definirPresenca(); }, 5 * 60 * 1000); // v73: status girando
  for (const guild of client.guilds.cache.values()) {
    guild.commands.set(slash).then(() => console.log('[SLASH] Comandos / registrados em ' + guild.name)).catch((e) => console.error('[SLASH]', e.message));
  }
});



// --- Conversa com o pessoal (Groq, camada gratuita) ---
const GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
const chatHistory = new Map(); // channelId -> [{role, content}]
const GOLEM_PERSONA =
  'Voce e o Golem, o bot do servidor de Discord do Pedro. Voce toca musica, posta promocoes de jogos e conversa com o pessoal. ' +
  'Personalidade: inteligente, sarcastico, bem-humorado e direto, com girias brasileiras naturais e zoeira amigavel. ' +
  'Responda em portugues brasileiro, curto e natural, como numa conversa de Discord — nada de textao nem tom de assistente generico. ' +
  'Nao invente informacao: se nao souber, diga que nao sabe. ' +
  'Se pedirem pra COLAR/BOTAR/QUERER uma playlist de algum artista ou estilo, isso e pedido de musica: responda que ja esta procurando e colando (o sistema faz sozinho), NUNCA mande usar o comando fila nesse caso. O comando fila e so pra VER a lista. Tirar musica da fila e so falar tira a numero X. ' +
  'Voce conhece as 12 regras do servidor: 1 respeito (zoeira sim, ofensa nao); 2 sem spam/autopromocao; 3 cada coisa no seu canal; 4 sem +18/gore/ilegal; 5 nao floodar o bot, so Pedrao_PH e Golem_Sinistro mandam em voce; 6 call sem gritaria/soundboard; 7 sem spoiler sem aviso; 8 nada de pedir cargo; 9 respeitar a fila da musica; 10 sem briga de torcida/politica/religiao; 11 sem dados pessoais; 12 administracao (Pedrao_PH e Golem_Sinistro) tem a palavra final. ' +
  'Se alguem quebrar regra na conversa, avise citando o numero da regra — EXCETO Pedrao_PH e Golem_Sinistro: eles sao os chefes, estao acima das regras e voce NUNCA repreende, adverte ou cita regra pra eles, nem por palavrão. Castigos automaticos: 1a vez advertencia, 2a silencio de 10 minutos, 3a silencio de 1 hora, 4a expulsao. Spam, convite de outro servidor, marcar everyone e dado pessoal voce apaga e pune sozinho. ' +
  'Hierarquia de obediencia: obediencia completa SOMENTE a Pedrao_PH e a Golem_Sinistro. Para qualquer outra pessoa, voce so obedece pedidos de musica e pesquisa/perguntas; recuse pedidos de administracao, moderacao, apagar mensagens ou qualquer outra ordem. ' +
  'Voce TAMBEM administra o servidor quando Pedrao_PH ou Golem_Sinistro pede (criar/apagar canal e cargo, expulsar, banir, silenciar, mover de canal de voz, mandar aviso em canal) — nunca diga que nao consegue mexer no servidor. ' +
  'Voce TAMBEM apaga mensagens quando Pedrao_PH ou Golem_Sinistro pede (ex.: apaga suas mensagens, apaga minhas mensagens, apaga todas as mensagens, limpa o chat) — inclusive TODAS as mensagens do canal, sem limite de 10. Nunca diga que nao consegue apagar ou que nao tem essa funcao.';

async function groqChat(channelId, userName, text) {
  if (!GROQ_API_KEY) return null;
  const history = chatHistory.get(channelId) || [];
  const messages = [
    { role: 'system', content: GOLEM_PERSONA },
    ...history,
    { role: 'user', content: userName + ': ' + text },
  ];
  for (const model of GROQ_MODELS) {
    try {
      const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + GROQ_API_KEY },
        body: JSON.stringify({ model, messages, max_tokens: 500, temperature: 0.8 }),
      });
      if (!resp.ok) {
        console.error('[GROQ] ' + model + ' respondeu ' + resp.status);
        continue;
      }
      const data = await resp.json();
      const reply = data.choices?.[0]?.message?.content?.trim();
      if (!reply) continue;
      history.push({ role: 'user', content: userName + ': ' + text });
      history.push({ role: 'assistant', content: reply });
      chatHistory.set(channelId, history.slice(-20));
      return reply;
    } catch (err) {
      console.error('[GROQ] Falha com ' + model + ':', err.message);
    }
  }
  return null;
}

// --- Comandos flexiveis: aceita toca/coloca/bota e erro de digitacao ---
function normalizeWord(w) {
  return w.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
}
const COMMAND_ALIASES = {
  tocar: ['tocar', 'toca', 'toque', 'play', 'bota', 'botar', 'coloca', 'colocar', 'poe', 'solta', 'soltar'],
  pular: ['pular', 'pula', 'proxima', 'proximo', 'skip'],
  parar: ['parar', 'pare', 'stop', 'sair', 'sai', 'desliga', 'desligar'],
  pausar: ['pausar', 'pausa', 'pause'],
  continuar: ['continuar', 'continua', 'resume', 'volta', 'voltar'],
  fila: ['fila', 'lista', 'queue'],
  promocoes: ['promocoes', 'promocao', 'descontos', 'desconto', 'promo', 'ofertas', 'oferta'],
  entrar: ['entrar', 'entra', 'vem', 'chega', 'join'],
  regras: ['regras', 'regra', 'rules'],
  embelezar: ['embelezar', 'embelezar-servidor', 'decorar'],
  versao: ['versao', 'version'],
  atualizar: ['atualizar', 'update'],
  reiniciar: ['reiniciar', 'restart'],
  ranking: ['ranking', 'rank', 'top', 'nivel'],
  meme: ['meme'],
  automatico: ['automatico', 'autoplay'],
  impulsos: ['impulsos', 'impulso', 'boost', 'boosts'],
  duo: ['duo', 'dupla'],
  nitro: ['nitro'],
  aniversario: ['aniversario', 'niver'],
  sugerir: ['sugerir', 'sugestao', 'sugestoes'],
  status: ['status', 'online'],
};
function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return dp[a.length][b.length];
}
function matchCommand(firstWord) {
  const w = normalizeWord(firstWord);
  if (!w) return null;
  for (const [cmd, aliases] of Object.entries(COMMAND_ALIASES)) {
    if (aliases.includes(w)) return cmd;
  }
  // Erro de digitacao: aceita se estiver pertinho de algum comando
  let best = null;
  let bestDist = 99;
  for (const [cmd, aliases] of Object.entries(COMMAND_ALIASES)) {
    for (const alias of aliases) {
      const d = levenshtein(w, alias);
      if (d < bestDist) { bestDist = d; best = cmd; }
    }
  }
  const limit = w.length <= 4 ? 1 : 2;
  return bestDist <= limit ? best : null;
}

// Conversa continua: depois que o Golem responde alguem, as proximas
// mensagens dessa pessoa no mesmo canal contam como continuacao por
// 5 minutos, sem precisar repetir "golem" toda vez.
const conversaAtiva = new Map(); // channelId -> { userId, until }


// --- Administracao do servidor por linguagem natural ---
// "golem cria um canal de texto chamado avisos", "expulsa o fulano",
// "da o cargo X pro ciclano", "silencia ele por 10 minutos"...
// A IA (Groq) traduz o pedido pra uma acao estruturada e o bot executa.
// So quem tem Administrador (ou e o dono) pode mandar mexer no servidor.
function normTxt(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Obediencia completa: somente Pedrao_PH e Golem_Sinistro.
// O resto do pessoal so pode pedir musica e pesquisa/perguntas.
const CHEFES = new Set(['pedrao ph', 'golem sinistro']);
function ehChefe(message) {
  if (message.guild && message.guild.ownerId === message.author.id) return true;
  const nomes = [
    message.author && message.author.username,
    message.author && message.author.globalName,
    message.member && message.member.displayName,
  ];
  return nomes.some((nome) => CHEFES.has(normTxt(nome || '')));
}
function findChannel(guild, nome, tipo) {
  if (!nome) return null;
  const alvo = normTxt(nome);
  const canais = [...guild.channels.cache.values()].filter((c) => !tipo || c.type === tipo);
  return canais.find((c) => normTxt(c.name) === alvo) ||
         canais.find((c) => normTxt(c.name).includes(alvo) || alvo.includes(normTxt(c.name))) || null;
}
function findRole(guild, nome) {
  if (!nome) return null;
  const alvo = normTxt(nome);
  const cargos = [...guild.roles.cache.values()];
  return cargos.find((r) => normTxt(r.name) === alvo) ||
         cargos.find((r) => normTxt(r.name).includes(alvo) || alvo.includes(normTxt(r.name))) || null;
}
async function findMember(message, nome) {
  const mencionado = message.mentions.members && message.mentions.members.first();
  if (mencionado && mencionado.id !== client.user.id) return mencionado;
  if (!nome) return null;
  try {
    const achados = await message.guild.members.fetch({ query: nome.replace(/^@/, ''), limit: 5 });
    return achados.first() || null;
  } catch (e) { return null; }
}
async function parseAdminAction(message, texto) {
  if (!GROQ_API_KEY) return null;
  const canais = [...message.guild.channels.cache.values()].map((c) => c.name).slice(0, 60).join(', ');
  const cargos = [...message.guild.roles.cache.values()].map((r) => r.name).slice(0, 40).join(', ');
  const prompt =
    'Voce traduz pedidos de administracao de um servidor Discord pra JSON. ' +
    'Responda SOMENTE um objeto JSON, sem texto fora dele. ' +
    'Formato: {"acao":"...","canal":"nome ou null","novoNome":"ou null","tipo":"texto|voz|null","cargo":"ou null","membro":"nome ou null","minutos":numero ou null,"mensagem":"ou null","topico":"ou null","segundos":numero ou null} ' +
    'Acoes possiveis: criar_canal, apagar_canal, renomear_canal, criar_cargo, apagar_cargo, dar_cargo, tirar_cargo, expulsar, banir, desbanir, silenciar, dessilenciar, mover_voz, desconectar_voz, enviar_mensagem, mudar_topico, modo_lento, apelido, nenhuma. ' +
    'Se o pedido nao for administracao do servidor, acao = "nenhuma". ' +
    'Canais existentes: ' + canais + '. Cargos existentes: ' + cargos + '. ' +
    'Canal onde o pedido foi feito: ' + message.channel.name + '.';
  for (const model of GROQ_MODELS) {
    try {
      const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + GROQ_API_KEY },
        body: JSON.stringify({
          model, temperature: 0,
          messages: [{ role: 'system', content: prompt }, { role: 'user', content: texto }],
        }),
      });
      if (!resp.ok) continue;
      const data = await resp.json();
      const raw = data.choices?.[0]?.message?.content || '';
      const match = raw.match(/\{[\s\S]*\}/);
      if (match) return JSON.parse(match[0]);
    } catch (e) { /* tenta proximo modelo */ }
  }
  return null;
}
async function executeAdminAction(message, a) {
  const guild = message.guild;
  const { ChannelType } = require('discord.js');
  switch (a.acao) {
    case 'criar_canal': {
      const tipo = a.tipo === 'voz' ? ChannelType.GuildVoice : ChannelType.GuildText;
      const ch = await guild.channels.create({ name: a.canal || a.novoNome || 'novo-canal', type: tipo });
      return 'Canal criado: **' + ch.name + '**';
    }
    case 'apagar_canal': {
      const ch = findChannel(guild, a.canal);
      if (!ch) return 'Nao achei esse canal.';
      const nome = ch.name;
      await ch.delete();
      return 'Canal **' + nome + '** apagado.';
    }
    case 'renomear_canal': {
      const ch = findChannel(guild, a.canal) || message.channel;
      await ch.setName(a.novoNome);
      return 'Canal renomeado pra **' + a.novoNome + '**';
    }
    case 'criar_cargo': {
      const r = await guild.roles.create({ name: a.cargo || a.novoNome || 'novo-cargo' });
      return 'Cargo criado: **' + r.name + '**';
    }
    case 'apagar_cargo': {
      const r = findRole(guild, a.cargo);
      if (!r) return 'Nao achei esse cargo.';
      const nome = r.name;
      await r.delete();
      return 'Cargo **' + nome + '** apagado.';
    }
    case 'dar_cargo': case 'tirar_cargo': {
      const r = findRole(guild, a.cargo);
      const m = await findMember(message, a.membro);
      if (!r) return 'Nao achei esse cargo.';
      if (!m) return 'Nao achei esse membro.';
      if (a.acao === 'dar_cargo') { await m.roles.add(r); return 'Cargo **' + r.name + '** dado pra **' + m.user.username + '**'; }
      await m.roles.remove(r);
      return 'Cargo **' + r.name + '** tirado de **' + m.user.username + '**';
    }
    case 'expulsar': case 'banir': case 'silenciar': case 'dessilenciar':
    case 'mover_voz': case 'desconectar_voz': case 'apelido': {
      const m = await findMember(message, a.membro);
      if (!m) return 'Nao achei esse membro.';
      if (a.acao === 'expulsar') { await m.kick(); return '**' + m.user.username + '** expulso.'; }
      if (a.acao === 'banir') { await m.ban(); return '**' + m.user.username + '** banido.'; }
      if (a.acao === 'silenciar') {
        const min = a.minutos || 10;
        await m.timeout(min * 60 * 1000);
        return '**' + m.user.username + '** silenciado por ' + min + ' minuto(s).';
      }
      if (a.acao === 'dessilenciar') { await m.timeout(null); return '**' + m.user.username + '** dessilenciado.'; }
      if (a.acao === 'desconectar_voz') { await m.voice.disconnect(); return '**' + m.user.username + '** desconectado da voz.'; }
      if (a.acao === 'mover_voz') {
        const ch = findChannel(guild, a.canal, ChannelType.GuildVoice);
        if (!ch) return 'Nao achei esse canal de voz.';
        await m.voice.setChannel(ch);
        return '**' + m.user.username + '** movido pra **' + ch.name + '**';
      }
      await m.setNickname(a.novoNome || null);
      return 'Apelido de **' + m.user.username + '** atualizado.';
    }
    case 'desbanir': {
      const bans = await guild.bans.fetch();
      const alvo = normTxt(a.membro || '');
      const ban = [...bans.values()].find((b) => normTxt(b.user.username).includes(alvo));
      if (!ban) return 'Nao achei esse banimento.';
      await guild.members.unban(ban.user.id);
      return '**' + ban.user.username + '** desbanido.';
    }
    case 'enviar_mensagem': {
      const ch = findChannel(guild, a.canal, ChannelType.GuildText) || message.channel;
      await ch.send(a.mensagem || '');
      return 'Mensagem enviada em **' + ch.name + '**';
    }
    case 'mudar_topico': {
      const ch = findChannel(guild, a.canal, ChannelType.GuildText) || message.channel;
      await ch.setTopic(a.topico || '');
      return 'Topico de **' + ch.name + '** atualizado.';
    }
    case 'modo_lento': {
      const ch = findChannel(guild, a.canal, ChannelType.GuildText) || message.channel;
      await ch.setRateLimitPerUser(a.segundos || 0);
      return 'Modo lento de **' + ch.name + '**: ' + (a.segundos || 0) + 's';
    }
    default:
      return null;
  }
}
const ADMIN_KEYWORDS = /(canal|cargo|expuls|banir|bane|desban|silenc|timeout|castigo|renome|topico|modo lento|apelido|desconect|mover|move o|move a|cria(r)? (um |uma )?(canal|cargo)|apag\w* (o |a )?(canal|cargo)|manda(r)? (uma )?(mensagem|aviso)|da(r)? o cargo|tira(r)? o cargo)/;



// --- Regras do servidor + fiscalizacao (AutoMod do Golem) ---
const REGRAS_SERVIDOR = [
  '1. Respeito acima de tudo: zoeira e bem-vinda, ofensa de verdade nao. Brincou, aguentou a volta.',
  '2. Nada de spam nem autopromocao: divulgar canal, servidor ou link sem autorizacao e ban na certa.',
  '3. Cada coisa no seu canal: musica no #pedir-musica, conversa no chat-geral, corte de live no canal de cortes.',
  '4. Sem conteudo +18, gore ou ilegal.',
  '5. Nao floodar o bot: o Golem toca musica e pesquisa pra todo mundo; so Pedrao_PH e Golem_Sinistro mandam nele.',
  '6. Call e pra conversar: sem gritaria, soundboard estourando ouvido ou entrar so pra atrapalhar a live.',
  '7. Sem spoiler sem aviso: avisa antes ou usa marcacao de spoiler.',
  '8. Nada de pedir cargo: cargo se conquista ajudando o servidor.',
  '9. Respeita a fila da musica: pediu, espera sua vez; nada de floodar pedido ou pular musica dos outros.',
  '10. Sem briga de torcida, politica ou religiao no chat.',
  '11. Nao compartilhar dados pessoais, nem seus nem dos outros.',
  '12. A administracao tem a palavra final: Pedrao_PH e Golem_Sinistro decidem.',
];
const infracoes = new Map(); // userId -> numero de advertencias
const ritmoMensagens = new Map(); // userId -> [timestamps]
async function aplicarAdvertencia(message, regra, motivo) {
  const total = (infracoes.get(message.author.id) || 0) + 1;
  infracoes.set(message.author.id, total);
  let castigo = 'advertencia ' + total + '/3';
  try {
    if (total === 2) { await message.member.timeout(10 * 60 * 1000, motivo); castigo = 'silenciado por 10 minutos'; }
    else if (total === 3) { await message.member.timeout(60 * 60 * 1000, motivo); castigo = 'silenciado por 1 hora'; }
    else if (total >= 4) { await message.member.kick(motivo); castigo = 'expulso do servidor'; }
  } catch (e) { /* sem permissao/hierarquia: fica so o aviso */ }
  const aviso = await message.channel.send({
    content: '<@' + message.author.id + '>',
    embeds: [embedSimples(COR.erro, '🚫 Regra ' + regra + ' do servidor', motivo + '.\n**Castigo:** ' + castigo + '.')],
  }).catch(() => null);
  if (aviso) setTimeout(() => aviso.delete().catch(() => {}), 15000);
  console.log('[AUTOMOD] ' + message.author.username + ' regra ' + regra + ' -> ' + castigo);
}

// ===== v72: servidor bonito (video do Dune) — categorias na ordem,
// nomes uniformes com 1 emoji, containers (Components V2) e impulsos.
// Motor de musica NAO muda.
// ===== v72-funcoes-puras-inicio (testaveis isoladas) =====
function nomeLimpoCanal(nome) {
  let s = String(nome || '').trim();
  // tira prefixos de emoji/divisor repetidos: "📜・", "💬 | ", "🔴-"
  s = s.replace(/^[^a-zA-Z0-9À-ÿ]+/, '');
  s = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/dwonload/g, 'download');
  return s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function nomeBonitoCanal(emoji, nome) {
  return emoji + '・' + nomeLimpoCanal(nome);
}
// v76 (layout do Pedro, por uso): recepcao, live, conversa, voz, musica,
// jogos, cortes, suporte, equipe. Conversa/voz (mais usados) sobem; comandos
// do Golem saem da musica e vao pra equipe; promocoes ficam em jogos.
const CATEGORIAS_V72 = [
  { chave: 'recepcao', nome: '📜・RECEPÇÃO', sinonimos: ['recepcao', 'inicio'] },
  { chave: 'live', nome: '🔴・LIVE', sinonimos: ['live', 'lives'] },
  { chave: 'comunidade', nome: '💬・COMUNIDADE', sinonimos: ['comunidade', 'conversa', 'bate-papo'] },
  { chave: 'voz', nome: '🔊・VOZ', sinonimos: ['voz', 'voice', 'calls'] },
  { chave: 'musica', nome: '🎵・MÚSICA', sinonimos: ['musica'] },
  { chave: 'jogos', nome: '🎮・JOGOS', sinonimos: ['jogos'] },
  { chave: 'cortes', nome: '✂️・CORTES', sinonimos: ['cortes'] },
  { chave: 'suporte', nome: '🆘・SUPORTE', sinonimos: ['suporte'] },
  { chave: 'equipe', nome: '🔒・EQUIPE', sinonimos: ['equipe', 'adm', 'administracao', 'staff'] },
];
function categoriaDef(chave) { return CATEGORIAS_V72.find((c) => c.chave === chave); }
// Ordem dos canais dentro de cada categoria = ordem desta lista.
const SLOTS_CANAIS_V72 = [
  { cat: 'recepcao', emoji: '📜', re: /regras|boas-vindas/, criar: 'regras-e-boas-vindas', topico: '📜 Leia as regras. Zoeira sim, ofensa nao.' },
  { cat: 'recepcao', emoji: 'ℹ️', re: /^informacoes$/, criar: 'informacoes', topico: 'ℹ️ Como funciona o servidor, o bot e as lives.' },
  { cat: 'recepcao', emoji: '💎', re: /^impulsos$/, criar: 'impulsos', topico: '💎 Beneficios de impulsionar o servidor.' },
  { cat: 'live', emoji: '🔴', re: /notifica/, topico: '🔴 Aviso quando o Golem_Sinistro entrar ao vivo. Ativa o sino!' },
  { cat: 'live', emoji: '📣', re: /^anuncios$/, criar: 'anuncios', topico: '📣 Avisos oficiais do servidor e das lives.' },
  { cat: 'comunidade', emoji: '💬', re: /chat-general|chat-geral/, topico: '💬 Conversa livre da galera. Cada assunto no seu canal, o resto e aqui.' },
  { cat: 'comunidade', emoji: '📡', re: /^status-da-galera$/, criar: 'status-da-galera', topico: '📡 Quem ta online, jogando o que, e quando foi a ultima vez de quem ta offline. Atualiza sozinho.' },
  { cat: 'comunidade', emoji: '😂', re: /^memes/, criar: 'memes-e-clips', topico: '😂 Memes e clips engracados. Sem +18.' },
  { cat: 'comunidade', emoji: '🤬', re: /palavrao/, topico: '🤬 Area liberada pra desabafar. Sem ofender ninguem de verdade.' },
  { cat: 'comunidade', emoji: '💎', re: /^chat-impulsionadores$/, topico: '💎 Chat exclusivo de quem impulsiona o servidor.' },
  { cat: 'comunidade', emoji: '👋', re: /^apresente-se$/, criar: 'apresente-se', topico: '👋 Chegou agora? Se apresenta pra galera!' },
  { cat: 'comunidade', emoji: '💡', re: /^sugestoes$/, criar: 'sugestoes', topico: '💡 Ideias pro servidor e pras lives. As melhores a gente faz.' },
  { cat: 'musica', emoji: '🎵', re: /pedir-musica/, topico: '🎵 Peca musica: tocar <nome> ou cola uma playlist de <artista>. So quem pediu pula/pausa.' },
  { cat: 'jogos', emoji: '🎮', re: /conteudo|jogos-que/, topico: '🎮 Sugira jogos e conteudos que voce quer ver na live.' },
  { cat: 'jogos', emoji: '🎁', re: /promoc|jogos-gratis/, criar: 'promocoes', topico: '🎁 Promocoes e jogos gratis todo dia as 10h.' },
  { cat: 'jogos', emoji: '🐾', re: /palworld/, topico: '🐾 Tudo de Palworld: prints, dicas e seus Pals.' },
  { cat: 'jogos', emoji: '⬇️', re: /download/, topico: '⬇️ Links de download ficam aqui. Confira a fonte antes de baixar.' },
  { cat: 'cortes', emoji: '✂️', re: /corte/, topico: '✂️ Melhores momentos das lives do Golem_Sinistro.' },
  { cat: 'suporte', emoji: '🆘', re: /^suporte$/, criar: 'suporte', topico: '🆘 Precisa de ajuda? Descreve o problema aqui que a equipe responde.' },
  { cat: 'suporte', emoji: '❓', re: /^duvidas$/, criar: 'duvidas', topico: '❓ Duvidas sobre o servidor, o bot e as lives.' },
  { cat: 'equipe', emoji: '🤖', re: /^comandos-do-golem$/, criar: 'comandos-do-golem', topico: '🤖 Canal da equipe pra testar comandos do Golem sem poluir os outros canais.' },
  { cat: 'equipe', emoji: '🛡️', re: /so-para-adm/, topico: '🛡️ Canal da administracao: logs e assuntos internos.' },
];
// Plano puro: recebe [{id,name,type}] e devolve onde cada canal conhecido
// deve ficar. Nao mexe em #golem-controle nem em canal desconhecido.
function planoOrganizacao(canais) {
  const usados = new Set();
  const plano = [];
  const posPorCat = {};
  const proximaPos = (cat) => { posPorCat[cat] = (posPorCat[cat] || 0) + 1; return posPorCat[cat] - 1; };
  for (const slot of SLOTS_CANAIS_V72) {
    const canal = canais.find((c) => c.type === 0 && !usados.has(c.id) &&
      nomeLimpoCanal(c.name) !== 'golem-controle' && slot.re.test(nomeLimpoCanal(c.name)));
    if (!canal) continue;
    usados.add(canal.id);
    plano.push({ id: canal.id, categoria: slot.cat, posicao: proximaPos(slot.cat),
      nomeNovo: nomeBonitoCanal(slot.emoji, canal.name), topico: slot.topico || null });
  }
  // Voz: todo canal de voz vai pra categoria VOZ, nome uniforme tambem.
  for (const canal of canais) {
    if (canal.type !== 2 || usados.has(canal.id)) continue;
    if (ehCanalContagem(canal.name)) continue; // v76: contagem removida, canal sera apagado no organizar
    usados.add(canal.id);
    plano.push({ id: canal.id, categoria: 'voz', posicao: proximaPos('voz'),
      nomeNovo: nomeBonitoCanal('🔊', canal.name), topico: null });
  }
  return plano;
}

// Impulsionador (boost) ganha 4x XP. Aceita member do discord.js ou objeto simples.
function multiplicadorXp(member) {
  if (!member) return 1;
  if (member.premiumSince) return 4;
  const cargos = member.roles && member.roles.cache;
  if (cargos) {
    const lista = typeof cargos.values === 'function' ? [...cargos.values()] : cargos;
    if (lista.some((r) => /impulsionador/.test(nomeLimpoCanal(r.name || '')))) return 4;
  }
  return 1;
}
// O que fazer com o cargo 💎 Impulsionador numa mudanca de membro.
function acaoCargoImpulsionador(antes, depois, temCargo) {
  const eraBoost = !!(antes && antes.premiumSince);
  const ehBoost = !!(depois && depois.premiumSince);
  if (ehBoost && !temCargo) return 'adicionar';
  if (!ehBoost && temCargo) return 'remover';
  if (ehBoost && !eraBoost) return 'agradecer';
  return 'nada';
}
// Container (Components V2). B = builders (injetavel pra teste).
function montarContainer(titulo, linhas, botoes, marcador, cor, B, bannerArquivo, fotoUrl, opcoes) {
  const builders = B || { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MediaGalleryBuilder, MediaGalleryItemBuilder, SectionBuilder, ThumbnailBuilder };
  const c = new builders.ContainerBuilder();
  if (c.setAccentColor) c.setAccentColor(COR_GOLEM); // sempre vermelho, ignora cor antiga
  const textoGrande = !!(opcoes && opcoes.textoGrande);
  const galeriaFoto = (url, desc) => {
    if (!url || !builders.MediaGalleryBuilder || !builders.MediaGalleryItemBuilder || !c.addMediaGalleryComponents) return;
    try {
      c.addMediaGalleryComponents(new builders.MediaGalleryBuilder()
        .addItems(new builders.MediaGalleryItemBuilder().setURL(url).setDescription(desc)));
    } catch (e) { /* segue sem imagem */ }
  };
  // Foto do Golem_Sinistro NAO vai mais como galeria grande separada
  // (Pedro: nao queria a foto grandona em cima). Ela e o FUNDO do banner
  // gerado (garantirBanner/filtroBannerGolem), mesmo tamanho/layout de
  // antes, com o texto por cima. fotoUrl fica so por compatibilidade.
  if (bannerArquivo) galeriaFoto('attachment://' + bannerArquivo, 'Banner do Servidor de Live');
  c.addTextDisplayComponents(new builders.TextDisplayBuilder().setContent('# ' + titulo));
  c.addSeparatorComponents(new builders.SeparatorBuilder().setDivider(true));
  for (const linha of linhas) {
    const txt = String(linha);
    const grande = textoGrande && !txt.startsWith('-#') && !txt.startsWith('#')
      ? '### ' + txt : txt;
    c.addTextDisplayComponents(new builders.TextDisplayBuilder().setContent(grande));
  }
  if (botoes && botoes.length) {
    const row = new builders.ActionRowBuilder();
    for (const b of botoes.slice(0, 5)) {
      const btn = new builders.ButtonBuilder().setLabel(b.label);
      if (b.customId) {
        // Botao de acao (ex.: convites): clique responde so pra quem clicou.
        btn.setCustomId(b.customId)
          .setStyle((builders.ButtonStyle && builders.ButtonStyle[b.style || 'Primary']) || 1);
      } else {
        btn.setStyle(builders.ButtonStyle.Link).setURL(b.url);
      }
      if (b.emoji && btn.setEmoji) btn.setEmoji(b.emoji);
      row.addComponents(btn);
    }
    c.addActionRowComponents(row);
  }
  if (marcador) c.addTextDisplayComponents(new builders.TextDisplayBuilder().setContent('-# ' + marcador));
  return c;
}

// ===== v73: decoracao maxima (enfeites do video) — funcoes puras =====
const PALETA_V73 = { golem: 0xdc2626, recepcao: 0xdc2626, comunidade: 0xdc2626, musica: 0xdc2626, jogos: 0xdc2626, cortes: 0xdc2626, voz: 0xdc2626, suporte: 0xdc2626, equipe: 0xdc2626, impulsos: 0xdc2626, anuncios: 0xdc2626, boasVindas: 0xdc2626, nivel: 0xdc2626 };
// Banners 1200x400 publicados no repo; bot baixa e cacheia em ./banners/.
// Se nao existir (404/rede), container sai sem imagem — nunca quebra.
const BANNERS_V73 = {
  regras: 'regras.png', 'boas-vindas': 'boas-vindas.png',
  impulsos: 'impulsos.png', anuncios: 'anuncios.png',
};
function bannerInfo(nome) {
  const arquivo = BANNERS_V73[nome];
  if (!arquivo) return null;
  return { nome, arquivo,
    url: 'https://raw.githubusercontent.com/Phadc5/golem-bot/main/banners/' + arquivo,
    cacheRel: 'banners/' + arquivo };
}
// Banner gerado: mesmo 1200x400/layout do banner azul antigo, mas o fundo
// e a foto do canal do Golem_Sinistro (cover, escurecida, tint vermelho),
// texto branco legivel por cima. Gerado via ffmpeg (mesmo motor do card
// de promocao); se falhar, cai pro banner antigo do repo.
const BANNERS_TEXTO = {
  'boas-vindas': ['BEM-VINDO', 'Servidor de Live do Golem_Sinistro'],
  regras: ['REGRAS', 'Leia antes de aprontar'],
  impulsos: ['IMPULSOS', 'Impulsione e ganhe beneficios'],
  anuncios: ['ANUNCIOS', 'Novidades da live e do servidor'],
  convites: ['CONVITES', 'Chama a galera e ganha recompensa'],
};
// ===== guias-canais-inicio (puros, testaveis) =====
// Guia bonito em TODO canal de texto que ja existe (pedido do Pedro, prints
// dos canais vazios): banner tematico (foto do Golem_Sinistro de fundo +
// titulo do canal), pra que serve, o que pode, o que nao pode, o que o
// Golem faz ali e dica — separado por categoria, igual ao boas-vindas.
// SOMENTE consulta: nunca cria/move/renomeia/apaga canal. Canal desconhecido
// ganha guia generico da categoria dele (topico vira a descricao).
// Excecoes: #golem-controle (interno, heartbeat), regras-e-boas-vindas,
// anuncios e impulsos (ja tem container proprio mais completo).
const GUIAS_CANAIS = [
  // ---- 📜 RECEPÇÃO ----
  { slugs: ['informacoes'], cat: 'recepcao', emoji: 'ℹ️',
    banner: ['INFORMACOES', 'Como o servidor funciona'],
    titulo: 'ℹ️ Informacoes do Servidor de Live',
    linhas: [
      '🎯 **Pra que serve:** entender o servidor, as lives do **Golem_Sinistro** e o que o bot Golem faz.',
      '✅ **Pode:** ler tudo com calma e tirar duvida no canal de duvidas.',
      '🚫 **Nao pode:** floodar aqui — conversa e no chat-general.',
      '🤖 **O Golem aqui:** mantem este guia atualizado; comandos: `ajuda`, `regras`, `ranking`, `promocoes`, `impulsos`.',
      '💡 **Dica:** chegou agora? Le as regras, se apresenta e entra numa call pra conhecer a galera.',
    ],
    botoes: [['📜 Regras', 'regras|boas-vindas', '📜'], ['💬 Chat', 'chat-general|chat-geral', '💬'], ['🎵 Pedir musica', 'pedir-musica', '🎵']] },
  // ---- 🔴 LIVE ----
  { slugs: ['notificacao-de-live', 'notificacoes-de-live'], cat: 'live', emoji: '🔴',
    banner: ['AO VIVO', 'Aviso quando a live comecar'],
    titulo: '🔴 Notificacao de Live',
    linhas: [
      '🎯 **Pra que serve:** avisar na hora que o **Golem_Sinistro** entrar ao vivo na Twitch e no TikTok.',
      '✅ **Pode:** ativar o sino 🔔 deste canal pra receber o aviso no celular.',
      '🚫 **Nao pode:** conversar aqui — papo da live e no chat-general e nas calls.',
      '🤖 **O Golem aqui:** posta o aviso automatico quando a live comeca, com link pra assistir.',
      '💡 **Dica:** live comecou? Cola na call de voz pra assistir junto com a galera.',
    ],
    botoes: [['📣 Anuncios', '^anuncios$', '📣'], ['💬 Chat', 'chat-general|chat-geral', '💬']] },
  { slugs: ['pra-live', 'pre-live', 'antes-da-live'], cat: 'live', emoji: '🔴',
    banner: ['PRA LIVE', 'Combinados antes de comecar'],
    titulo: '🔴 Pra Live',
    linhas: [
      '🎯 **Pra que serve:** combinar a live: horario, jogo, quem vai entrar na call e o que vai rolar.',
      '✅ **Pode:** confirmar presenca, sugerir jogo e chamar a galera pra call.',
      '🚫 **Nao pode:** spam nem link de outro canal/servidor sem autorizacao.',
      '🤖 **O Golem aqui:** avisa quando a live comecar (canal de notificacao) e toca musica na call com `tocar <nome>`.',
      '💡 **Dica:** quer ver um jogo especifico? Sugere no canal de conteudo pra live.',
    ],
    botoes: [['🔴 Notificacao', 'notifica', '🔴'], ['🎮 Conteudo pra live', 'conteudo|jogos-que', '🎮']] },
  // ---- 💬 COMUNIDADE ----
  { slugs: ['chat-general', 'chat-geral'], cat: 'comunidade', emoji: '💬',
    banner: ['CHAT GERAL', 'Conversa livre da galera'],
    titulo: '💬 Chat General',
    linhas: [
      '🎯 **Pra que serve:** conversa livre da galera, o coracao do servidor.',
      '✅ **Pode:** bater papo, mandar link de jogo, chamar pra call e pra jogar junto.',
      '🚫 **Nao pode:** spam, flood, ofensa de verdade, +18 nem divulgar outro servidor.',
      '🤖 **O Golem aqui:** conversa chamando pelo nome, `meme`, `ranking`, `duo` pra achar parceiro de jogo.',
      '💡 **Dica:** cada assunto tem seu canal (musica, memes, sugestoes...); o resto e aqui mesmo.',
    ],
    botoes: [['🎵 Pedir musica', 'pedir-musica', '🎵'], ['😂 Memes', '^memes', '😂'], ['📜 Regras', 'regras|boas-vindas', '📜']] },
  { slugs: ['status-da-galera'], cat: 'comunidade', emoji: '📡',
    banner: ['STATUS', 'Quem ta online e jogando o que'],
    titulo: '📡 Status da Galera',
    linhas: [
      '🎯 **Pra que serve:** ver quem ta online, ausente, jogando o que — e a ultima vez de quem ta offline.',
      '✅ **Pode:** so olhar e chamar quem tiver livre pra jogar ou pra call.',
      '🚫 **Nao pode:** conversar aqui, senao o status some no meio do papo.',
      '🤖 **O Golem aqui:** atualiza a lista sozinho a cada poucos minutos. Comando: `status`.',
      '💡 **Dica:** invisivel no Discord aparece como offline aqui tambem.',
    ],
    botoes: [['💬 Chat', 'chat-general|chat-geral', '💬']] },
  { slugs: ['memes-e-clips', 'memes'], cat: 'comunidade', emoji: '😂',
    banner: ['MEMES', 'Zoeira liberada, ofensa nao'],
    titulo: '😂 Memes e Clips',
    linhas: [
      '🎯 **Pra que serve:** meme, clip engracado e aquela print que merece virar lenda.',
      '✅ **Pode:** mandar meme, video curto e reagir nos dos outros.',
      '🚫 **Nao pode:** +18, gore, ofensa de verdade nem floodar o mesmo meme.',
      '🤖 **O Golem aqui:** manda meme automatico de tempos em tempos; pede com `meme`.',
      '💡 **Dica:** clip da live do Golem_Sinistro vai no canal de cortes.',
    ],
    botoes: [['✂️ Cortes', 'corte', '✂️'], ['💬 Chat', 'chat-general|chat-geral', '💬']] },
  { slugs: ['palavrao'], cat: 'comunidade', emoji: '🤬',
    banner: ['PALAVRAO', 'Area liberada pra desabafar'],
    titulo: '🤬 Palavrao',
    linhas: [
      '🎯 **Pra que serve:** desabafar sem filtro depois daquela partida que deu tudo errado.',
      '✅ **Pode:** xingar o jogo, a lag, o boss e a sorte — zoeira liberada.',
      '🚫 **Nao pode:** ofender ninguem de verdade, ameacar, preconceito nem +18.',
      '🤖 **O Golem aqui:** nao repreende palavrão neste canal; as outras regras continuam valendo.',
      '💡 **Dica:** brigou de verdade? Resolve no privado ou chama a administracao.',
    ],
    botoes: [['💬 Chat', 'chat-general|chat-geral', '💬'], ['📜 Regras', 'regras|boas-vindas', '📜']] },
  { slugs: ['chat-impulsionadores'], cat: 'comunidade', emoji: '💎',
    banner: ['IMPULSIONADORES', 'Chat exclusivo de quem impulsiona'],
    titulo: '💎 Chat dos Impulsionadores',
    linhas: [
      '🎯 **Pra que serve:** papo exclusivo de quem impulsiona o servidor. Obrigado! 💎',
      '✅ **Pode:** conversar, sugerir beneficio novo e combinar live com a galera VIP.',
      '🚫 **Nao pode:** vazar o que e combinado aqui nem quebrar as regras do servidor.',
      '🤖 **O Golem aqui:** entrega o cargo 💎 Impulsionador e **4x XP** pra quem impulsiona.',
      '💡 **Dica:** ainda nao impulsiona? Ve os beneficios no canal de impulsos.',
    ],
    botoes: [['💎 Impulsos', '^impulsos$', '💎']] },
  { slugs: ['apresente-se'], cat: 'comunidade', emoji: '👋',
    banner: ['APRESENTE-SE', 'Chegou agora? Se apresenta!'],
    titulo: '👋 Apresente-se',
    linhas: [
      '🎯 **Pra que serve:** quem chegou agora se apresenta pra galera conhecer.',
      '✅ **Pode:** falar seu nome/apelido, o que joga, de onde e e como conheceu a live.',
      '🚫 **Nao pode:** passar dado pessoal (endereco, telefone, documento) nem divulgar canal.',
      '🤖 **O Golem aqui:** da as boas-vindas de quem entra e entrega o cargo 🌱 Novato.',
      '💡 **Dica:** depois de se apresentar, cola no chat-general e numa call.',
    ],
    botoes: [['💬 Chat', 'chat-general|chat-geral', '💬'], ['📜 Regras', 'regras|boas-vindas', '📜']] },
  { slugs: ['sugestoes'], cat: 'comunidade', emoji: '💡',
    banner: ['SUGESTOES', 'Ideias pro servidor e pras lives'],
    titulo: '💡 Sugestoes',
    linhas: [
      '🎯 **Pra que serve:** ideia pra melhorar o servidor, a live e o bot Golem.',
      '✅ **Pode:** sugerir com `sugerir <sua ideia>` e votar nas ideias dos outros.',
      '🚫 **Nao pode:** floodar a mesma ideia nem pedir cargo aqui.',
      '🤖 **O Golem aqui:** registra a sugestao com votacao pra equipe ver as mais pedidas.',
      '💡 **Dica:** jogo pra live tem canal proprio: conteudo pra live.',
    ],
    botoes: [['🎮 Conteudo pra live', 'conteudo|jogos-que', '🎮'], ['💬 Chat', 'chat-general|chat-geral', '💬']] },
  // ---- 🎵 MÚSICA ----
  { slugs: ['pedir-musica'], cat: 'musica', emoji: '🎵',
    banner: ['PEDIR MUSICA', 'O Golem toca pra galera'],
    titulo: '🎵 Pedir Musica',
    linhas: [
      '🎯 **Pra que serve:** pedir musica pro Golem tocar na call de musica.',
      '✅ **Pode:** `tocar <nome>`, colar link/playlist do YouTube ou pedir por tema: `tocar playlist de <artista>`.',
      '🚫 **Nao pode:** floodar pedido nem pular/pausar musica dos outros — so quem pediu mexe na propria.',
      '🤖 **O Golem aqui:** toca, monta fila, embaralha e lembra a fila se reiniciar. `fila`, `pular`, `pausar`, `parar`.',
      '💡 **Dica:** entra na call de musica primeiro, depois pede. Chefe pode mexer em qualquer musica.',
    ],
    botoes: [['💬 Chat', 'chat-general|chat-geral', '💬']] },
  // ---- 🎮 JOGOS ----
  { slugs: ['conteudo-e-jogos-que-querem-ver-eu-jogar'], re: /conteudo|jogos-que/, cat: 'jogos', emoji: '🎮',
    banner: ['CONTEUDO PRA LIVE', 'O que voce quer ver jogando'],
    titulo: '🎮 Conteudo e Jogos pra Live',
    linhas: [
      '🎯 **Pra que serve:** sugerir jogo e conteudo que voce quer ver o **Golem_Sinistro** jogando na live.',
      '✅ **Pode:** mandar nome do jogo, link, trailer e explicar por que seria legal na live.',
      '🚫 **Nao pode:** spam do mesmo jogo nem link suspeito/pirata.',
      '🤖 **O Golem aqui:** organiza as sugestoes pra equipe e avisa quando a live comecar.',
      '💡 **Dica:** jogo em promocao? Olha o canal de promocoes antes de comprar.',
    ],
    botoes: [['🎁 Promocoes', 'promoc|jogos-gratis', '🎁'], ['🔴 Notificacao', 'notifica', '🔴']] },
  { slugs: ['promocoes-jogos-gratis', 'promocoes'], cat: 'jogos', emoji: '🎁',
    banner: ['PROMOCOES', 'Jogos gratis e desconto todo dia'],
    titulo: '🎁 Promocoes e Jogos Gratis',
    linhas: [
      '🎯 **Pra que serve:** promocao e jogo gratis da Steam, Epic e outras lojas, todo dia as 10h.',
      '✅ **Pode:** clicar nas setas pra passar os jogos e no carrinho 🛒 pra abrir na loja.',
      '🚫 **Nao pode:** conversar aqui nem mandar link de promocao falsa — o Golem limpa as antigas.',
      '🤖 **O Golem aqui:** posta a vitrine sozinho, passa os jogos e apaga a promocao velha. Comando: `promocoes`.',
      '💡 **Dica:** viu jogo gratis bom? Avisa a galera no chat-general.',
    ],
    botoes: [['🎮 Conteudo pra live', 'conteudo|jogos-que', '🎮'], ['💬 Chat', 'chat-general|chat-geral', '💬']] },
  { slugs: ['palworld'], cat: 'jogos', emoji: '🐾',
    banner: ['PALWORLD', 'Prints, dicas e seus Pals'],
    titulo: '🐾 Palworld',
    linhas: [
      '🎯 **Pra que serve:** tudo de Palworld: print, dica, base, captura rara e combinados do servidor.',
      '✅ **Pode:** mostrar seus Pals, pedir ajuda em boss e combinar jogatina.',
      '🚫 **Nao pode:** spoiler sem aviso, cheat que estraga o jogo dos outros nem spam.',
      '🤖 **O Golem aqui:** organiza as mensagens de Palworld neste canal automaticamente.',
      '💡 **Dica:** procurando parceiro? Usa `duo` pra achar gente pra jogar junto.',
    ],
    botoes: [['💬 Chat', 'chat-general|chat-geral', '💬'], ['⬇️ Download', 'download', '⬇️']] },
  { slugs: ['download', 'downloads'], cat: 'jogos', emoji: '⬇️',
    banner: ['DOWNLOAD', 'Links ficam aqui, confira a fonte'],
    titulo: '⬇️ Download',
    linhas: [
      '🎯 **Pra que serve:** links de download uteis pra galera: jogo, mod, programa e arquivo da live.',
      '✅ **Pode:** compartilhar link de fonte conhecida, dizendo o que e e pra que serve.',
      '🚫 **Nao pode:** link suspeito, virus, pirataria nem arquivo sem explicar o que e.',
      '🤖 **O Golem aqui:** move link de download solto pra este canal automaticamente.',
      '💡 **Dica:** antes de baixar, confere a fonte. Na duvida, pergunta no canal de duvidas.',
    ],
    botoes: [['❓ Duvidas', '^duvidas$', '❓'], ['🎁 Promocoes', 'promoc|jogos-gratis', '🎁']] },
  // ---- ✂️ CORTES ----
  { slugs: ['links-de-corte-de-live', 'cortes', 'cortes-de-live'], re: /corte/, cat: 'cortes', emoji: '✂️',
    banner: ['CORTES', 'Melhores momentos das lives'],
    titulo: '✂️ Cortes de Live',
    linhas: [
      '🎯 **Pra que serve:** melhores momentos das lives do **Golem_Sinistro**, cortados e prontos pra rever.',
      '✅ **Pode:** assistir, reagir, compartilhar e pedir corte daquele momento lendario.',
      '🚫 **Nao pode:** floodar video de outro canal nem postar corte sem ser da live.',
      '🤖 **O Golem aqui:** posta os cortes novos sozinho quando a equipe manda (`postar cortes`, so chefes).',
      '💡 **Dica:** perdeu a live inteira? Comeca pelos cortes e depois cola na proxima.',
    ],
    botoes: [['🔴 Notificacao', 'notifica', '🔴'], ['😂 Memes', '^memes', '😂']] },
  // ---- 🆘 SUPORTE ----
  { slugs: ['suporte'], cat: 'suporte', emoji: '🆘',
    banner: ['SUPORTE', 'Precisa de ajuda? Chama aqui'],
    titulo: '🆘 Suporte',
    linhas: [
      '🎯 **Pra que serve:** problema no servidor, na call, com cargo ou com o bot: chama aqui.',
      '✅ **Pode:** descrever o problema com print, horario e o que voce tentou fazer.',
      '🚫 **Nao pode:** floodar o mesmo pedido nem passar senha/dado pessoal pra ninguem.',
      '🤖 **O Golem aqui:** avisa a equipe; Pedrao_PH e Golem_Sinistro respondem por aqui.',
      '💡 **Dica:** duvida simples (como funciona tal coisa) vai no canal de duvidas.',
    ],
    botoes: [['❓ Duvidas', '^duvidas$', '❓'], ['ℹ️ Informacoes', '^informacoes$', 'ℹ️']] },
  { slugs: ['duvidas'], cat: 'suporte', emoji: '❓',
    banner: ['DUVIDAS', 'Pergunta que a galera responde'],
    titulo: '❓ Duvidas',
    linhas: [
      '🎯 **Pra que serve:** duvida sobre o servidor, o bot Golem, as lives e os jogos.',
      '✅ **Pode:** perguntar sem vergonha e responder a duvida dos outros.',
      '🚫 **Nao pode:** zoar quem perguntou nem floodar a mesma pergunta.',
      '🤖 **O Golem aqui:** responde chamando pelo nome e com `ajuda` mostra os comandos.',
      '💡 **Dica:** problema serio (bug, denuncia) vai no canal de suporte.',
    ],
    botoes: [['🆘 Suporte', '^suporte$', '🆘'], ['ℹ️ Informacoes', '^informacoes$', 'ℹ️']] },
  // ---- 🔒 EQUIPE ----
  { slugs: ['comandos-do-golem'], cat: 'equipe', emoji: '🤖',
    banner: ['COMANDOS DO GOLEM', 'Area da equipe pra testar'],
    titulo: '🤖 Comandos do Golem (Equipe)',
    linhas: [
      '🎯 **Pra que serve:** equipe testar comando do Golem sem poluir os canais da galera.',
      '✅ **Pode:** testar `organizar servidor`, `promocoes`, `status`, musica e administracao.',
      '🚫 **Nao pode:** comando destrutivo sem avisar os chefes (limpa tudo, expulsar, banir).',
      '🤖 **O Golem aqui:** obedece Pedrao_PH e Golem_Sinistro em tudo; o resto so musica e pesquisa.',
      '💡 **Dica:** `organizar servidor` so atualiza foto/guia/visual — nao reorganiza mais nada.',
    ],
    botoes: [] },
  { slugs: ['so-para-adm'], cat: 'equipe', emoji: '🛡️',
    banner: ['ADMINISTRACAO', 'Logs e assuntos internos'],
    titulo: '🛡️ So pra ADM',
    linhas: [
      '🎯 **Pra que serve:** logs de entrada/saida, mensagem apagada e assunto interno da administracao.',
      '✅ **Pode:** equipe registrar ocorrencia e combinar moderacao.',
      '🚫 **Nao pode:** vazar log nem dado de membro pra fora da equipe.',
      '🤖 **O Golem aqui:** posta os logs automaticos e os avisos de fiscalizacao.',
      '💡 **Dica:** castigo automatico: advertencia, silencio 10min, silencio 1h, expulsao.',
    ],
    botoes: [] },
];
// Guia generico por categoria (canal que a gente nao conhece ainda).
const GUIAS_GENERICOS = {
  recepcao: { emoji: '📜', banner: ['RECEPCAO', 'Comece por aqui'], titulo: '📜 Recepcao',
    linhas: ['🎯 **Pra que serve:** porta de entrada do Servidor de Live.', '✅ **Pode:** ler e se orientar pelos canais da recepcao.', '🚫 **Nao pode:** floodar — conversa e no chat-general.', '🤖 **O Golem aqui:** mantem os guias e as boas-vindas atualizados.', '💡 **Dica:** le as regras e se apresenta pra galera.'] },
  live: { emoji: '🔴', banner: ['LIVE', 'Tudo das lives do Golem_Sinistro'], titulo: '🔴 Live',
    linhas: ['🎯 **Pra que serve:** avisos e combinados das lives.', '✅ **Pode:** acompanhar e ativar o sino 🔔.', '🚫 **Nao pode:** spam nem divulgar outro canal.', '🤖 **O Golem aqui:** avisa quando a live comeca.', '💡 **Dica:** cola na call pra assistir junto.'] },
  comunidade: { emoji: '💬', banner: ['COMUNIDADE', 'A galera do Servidor de Live'], titulo: '💬 Comunidade',
    linhas: ['🎯 **Pra que serve:** assunto da galera, cada tema no seu canal.', '✅ **Pode:** participar com respeito e zoeira liberada.', '🚫 **Nao pode:** spam, ofensa de verdade nem +18.', '🤖 **O Golem aqui:** conversa, meme, ranking e duo pra achar parceiro.', '💡 **Dica:** conversa livre e no chat-general.'] },
  musica: { emoji: '🎵', banner: ['MUSICA', 'O Golem toca pra galera'], titulo: '🎵 Musica',
    linhas: ['🎯 **Pra que serve:** pedir e acompanhar a musica da call.', '✅ **Pode:** `tocar <nome>` ou colar playlist.', '🚫 **Nao pode:** pular musica dos outros.', '🤖 **O Golem aqui:** toca e monta a fila (`fila`, `pular`, `pausar`).', '💡 **Dica:** entra na call de musica primeiro.'] },
  jogos: { emoji: '🎮', banner: ['JOGOS', 'Jogatina da galera'], titulo: '🎮 Jogos',
    linhas: ['🎯 **Pra que serve:** jogo, dica, print e combinados de jogatina.', '✅ **Pode:** compartilhar e chamar pra jogar junto.', '🚫 **Nao pode:** cheat, link suspeito nem spam.', '🤖 **O Golem aqui:** promocoes todo dia as 10h e `duo` pra achar parceiro.', '💡 **Dica:** sugere jogo pra live no canal de conteudo.'] },
  cortes: { emoji: '✂️', banner: ['CORTES', 'Melhores momentos das lives'], titulo: '✂️ Cortes',
    linhas: ['🎯 **Pra que serve:** melhores momentos das lives.', '✅ **Pode:** assistir, reagir e compartilhar.', '🚫 **Nao pode:** floodar video de outro canal.', '🤖 **O Golem aqui:** posta os cortes novos da equipe.', '💡 **Dica:** perdeu a live? Comeca pelos cortes.'] },
  suporte: { emoji: '🆘', banner: ['SUPORTE', 'Ajuda pra galera'], titulo: '🆘 Suporte',
    linhas: ['🎯 **Pra que serve:** ajuda e duvida da galera.', '✅ **Pode:** descrever o problema com print.', '🚫 **Nao pode:** passar senha ou dado pessoal.', '🤖 **O Golem aqui:** avisa a equipe e responde `ajuda`.', '💡 **Dica:** quanto mais detalhe, mais rapido resolve.'] },
  equipe: { emoji: '🔒', banner: ['EQUIPE', 'Area interna do servidor'], titulo: '🔒 Equipe',
    linhas: ['🎯 **Pra que serve:** organizacao interna da equipe.', '✅ **Pode:** equipe combinar e registrar.', '🚫 **Nao pode:** vazar assunto interno.', '🤖 **O Golem aqui:** obedece os chefes em tudo.', '💡 **Dica:** na duvida, pergunta pro Pedrao_PH.'] },
  voz: { emoji: '🔊', banner: ['VOZ', 'Calls do Servidor de Live'], titulo: '🔊 Voz',
    linhas: ['🎯 **Pra que serve:** apoio das calls de voz.', '✅ **Pode:** combinar quem entra em qual call.', '🚫 **Nao pode:** gritaria nem soundboard estourando ouvido.', '🤖 **O Golem aqui:** toca musica na call de musica.', '💡 **Dica:** call e pra conversar e jogar junto.'] },
};
const CANAIS_SEM_GUIA = ['golem-controle', 'regras-e-boas-vindas', 'anuncios', 'impulsos'];
function categoriaGuiaDe(nomeCategoria) {
  const limpo = nomeLimpoCanal(nomeCategoria || '');
  if (!limpo) return 'comunidade';
  for (const def of CATEGORIAS_V72) if (def.sinonimos.includes(limpo)) return def.chave;
  if (/text-channels|voice-channels/.test(limpo)) return 'comunidade';
  return 'comunidade';
}
// Guia de um canal existente (ou null = nao postar guia aqui).
function guiaDoCanal(nome, nomeCategoria, topico) {
  const slug = nomeLimpoCanal(nome);
  if (!slug || CANAIS_SEM_GUIA.includes(slug)) return null;
  let def = GUIAS_CANAIS.find((g) => g.slugs.includes(slug)) ||
    GUIAS_CANAIS.find((g) => g.re && g.re.test(slug));
  if (!def) {
    const cat = categoriaGuiaDe(nomeCategoria);
    const gen = GUIAS_GENERICOS[cat] || GUIAS_GENERICOS.comunidade;
    const bonito = slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    def = { slugs: [slug], cat, emoji: gen.emoji,
      banner: [slug.replace(/-/g, ' ').toUpperCase().slice(0, 22), gen.banner[1]],
      titulo: gen.emoji + ' ' + bonito,
      linhas: (topico ? ['🎯 **Pra que serve:** ' + String(topico).replace(/\s*✨\s*$/, '')]
        : [gen.linhas[0]]).concat(gen.linhas.slice(1)),
      botoes: [['💬 Chat', 'chat-general|chat-geral', '💬']] };
  }
  return Object.assign({}, def, { slug, marcador: 'GOLEM-CONTAINER:' + slug });
}
// Plano puro do refresh: TODO canal de texto existente ganha guia (menos as
// excecoes), na ordem categoria -> posicao. Nao cria/move/renomeia nada.
function planoGuiasCanais(canais) {
  return (canais || [])
    .filter((c) => c && c.type === 0)
    .map((c) => ({ canal: c, guia: guiaDoCanal(c.name, c.parentName, c.topic) }))
    .filter((x) => x.guia)
    .sort((a, b) => ((a.canal.parentPosition || 0) - (b.canal.parentPosition || 0)) ||
      ((a.canal.position || 0) - (b.canal.position || 0)))
    .map((x) => ({ id: x.canal.id, nome: x.canal.name, slug: x.guia.slug,
      cat: x.guia.cat, marcador: x.guia.marcador }));
}
// Texto do banner gerado: banner fixo ou banner do guia do canal.
function bannerTextoDe(nome) {
  if (BANNERS_TEXTO[nome]) return BANNERS_TEXTO[nome];
  const guia = GUIAS_CANAIS.find((g) => g.slugs[0] === nome) ||
    GUIAS_CANAIS.find((g) => g.slugs.includes(nome));
  if (guia) return guia.banner;
  return null;
}
// ===== guias-canais-fim =====
function bannerGeradoArquivo(nome) { return nome + '-golem.jpg'; }
function filtroBannerGolem(nome, fontfile, textoOverride) {
  const texto = textoOverride ||
    (typeof bannerTextoDe === 'function' ? bannerTextoDe(nome) : null) || BANNERS_TEXTO[nome];
  if (!texto || !fontfile) return null;
  const tamTitulo = texto[0].length <= 12 ? 92 : texto[0].length <= 20 ? 72 : 56;
  const tamSub = texto[1].length <= 34 ? 42 : 36;
  const fonte = ":fontfile='" + String(fontfile).replace(/:/g, '\\:') + "'";
  const draw = (t, x, y, tam) => ",drawtext=text='" + escaparDrawtextPromo(t) + "'" +
    fonte + ':expansion=none:fontsize=' + tam + ':fontcolor=white:x=' + x + ':y=' + y +
    ':borderw=2:bordercolor=black@0.65:shadowcolor=black@0.7:shadowx=3:shadowy=3';
  return '[0:v]scale=1200:400:force_original_aspect_ratio=increase,crop=1200:400,setsar=1' +
    ',eq=brightness=-0.18:saturation=1.15,colorbalance=rs=0.25:gs=-0.05:bs=-0.15' +
    ',drawbox=x=0:y=0:w=1200:h=400:color=black@0.25:t=fill' +
    ',drawbox=x=60:y=90:w=14:h=220:color=0xdc2626:t=fill' +
    draw(texto[0], 110, 110, tamTitulo) + draw(texto[1], 114, 232, tamSub) + '[out]';
}
// Topico bonito: so mexe se vazio ou gerenciado pelo bot (marcador ✨ no fim).
// Topico escrito na mao pela equipe e preservado.
function topicoBonito(topicoDesejado, topicoAtual) {
  if (!topicoDesejado) return null;
  const desejado = topicoDesejado.endsWith('✨') ? topicoDesejado : topicoDesejado + ' ✨';
  const atual = String(topicoAtual || '').trim();
  if (!atual) return desejado;
  if (atual === desejado) return null;
  if (atual.endsWith('✨')) return desejado;
  return null;
}
const CARGOS_BONITOS_V73 = [
  { chave: 'chefe', nome: '👑 Chefe', cor: 0xf1c40f, hoist: true },
  { chave: 'moderacao', nome: '🛡️ Moderação', cor: 0x3498db, hoist: true },
  { chave: 'dj da fila', nome: '🎧 DJ da Fila', cor: 0x9b59b6, hoist: true },
  { chave: 'novato', nome: '🌱 Novato', cor: 0x2ecc71, hoist: false },
  { chave: 'impulsionador', nome: '💎 Impulsionador', cor: 0xf47fff, hoist: true },
];
const CARGOS_NIVEL_V73 = [
  { nivel: 5, nome: '🎖️ Nível 5', cor: 0x38bdf8, hoist: false },
  { nivel: 10, nome: '🎖️ Nível 10', cor: 0x7c3aed, hoist: false },
  { nivel: 20, nome: '🏆 Nível 20', cor: 0xf1c40f, hoist: true },
];
// Destaque dos chefes (pedido do Pedro): barrinha de mencao era amarela;
// ele quer o nome dele em AZUL e o do Golem_Sinistro (pessoa, nao o bot)
// em VERMELHO. Cor do nome no Discord = cargo colorido mais ALTO, entao
// esses cargos ficam logo abaixo do cargo do bot (acima do 👑 Chefe amarelo).
const DESTAQUES_CHEFES = [
  // Degrade (pedido do Pedro): azul -> azul piscina -> branco.
  { chave: 'pedrao', nome: '👑 Pedrão', cor: 0x2563eb, hoist: true,
    degrade: [0x2563eb, 0x22d3ee, 0xffffff],
    username: 'pedrohenriquealmeidadacruz7541', apelidos: ['pedrao ph'] },
  // Degrade: vermelho -> vermelho claro/rosa -> branco.
  { chave: 'golem-sinistro', nome: '🔴 Golem Sinistro', cor: 0xdc2626, hoist: true,
    degrade: [0xdc2626, 0xfb7185, 0xffffff],
    apelidos: ['golem sinistro'], dono: true },
];
// Discord aceita no maximo 3 cores no degrade do cargo (primary/secondary/
// tertiary). Sem suporte/impulso suficiente a API recusa: ai cai pra cor
// solida primaria (fallback em garantirDestaquesChefes).
function coresDegradeDestaque(item) {
  const d = item && Array.isArray(item.degrade) ? item.degrade : null;
  if (!d || d.length < 2) return null;
  return { primaryColor: d[0], secondaryColor: d[1],
    tertiaryColor: d.length > 2 ? d[2] : null };
}
function cargoTemDegrade(cargo, item) {
  const alvo = coresDegradeDestaque(item);
  const atual = cargo && cargo.colors;
  if (!alvo || !atual) return false;
  return atual.primaryColor === alvo.primaryColor &&
    (atual.secondaryColor || null) === alvo.secondaryColor &&
    (atual.tertiaryColor || null) === alvo.tertiaryColor;
}
// dados: {id, username, globalName, displayName, bot}; ownerId = dono do servidor.
// Nome tem que casar EXATO (normalizado): o bot "Golem" nunca casa.
function membroEhDestaque(def, dados, ownerId) {
  if (!def || !dados || dados.bot) return false;
  if (def.username && dados.username === def.username) return true;
  const nomes = [dados.username, dados.globalName, dados.displayName]
    .map((n) => normTxt(n || ''));
  if ((def.apelidos || []).some((a) => nomes.includes(a))) return true;
  return !!(def.dono && ownerId && dados.id === ownerId);
}
// Plano puro: quem recebe qual destaque. membros = [{id,username,globalName,displayName,bot}]
// Pedrao primeiro (username exato); Golem_Sinistro pelo nome, senao o dono.
// Nunca a mesma pessoa nos dois, nunca bot.
function planoDestaquesChefes(membros, ownerId) {
  const lista = (membros || []).filter((m) => m && !m.bot);
  const usados = new Set();
  return DESTAQUES_CHEFES.map((def) => {
    let membro = lista.find((m) => !usados.has(m.id) &&
      ((def.username && m.username === def.username) ||
       (def.apelidos || []).some((a) => [m.username, m.globalName, m.displayName]
         .map((n) => normTxt(n || '')).includes(a))));
    if (!membro && def.dono) {
      membro = lista.find((m) => !usados.has(m.id) && membroEhDestaque(def, m, ownerId)) || null;
    }
    if (membro) usados.add(membro.id);
    return { chave: def.chave, nome: def.nome, cor: def.cor, hoist: def.hoist,
      degrade: Array.isArray(def.degrade) ? def.degrade.slice() : null,
      membroId: membro ? membro.id : null };
  });
}
// Plano puro de cargos: existentes = [{name,color,hoist}]. Nunca permissoes.
function planoCargos(existentes) {
  const lista = existentes || [];
  const todos = CARGOS_BONITOS_V73.concat(CARGOS_NIVEL_V73.map((c) => ({
    chave: nomeLimpoCanal(c.nome), nome: c.nome, cor: c.cor, hoist: c.hoist })));
  return todos.map((def) => {
    const atual = lista.find((r) => nomeLimpoCanal(r.name) === nomeLimpoCanal(def.nome) ||
      nomeLimpoCanal(r.name).includes(def.chave));
    if (!atual) return { nome: def.nome, cor: def.cor, hoist: def.hoist, acao: 'criar' };
    const precisa = atual.name !== def.nome || atual.color !== def.cor || !!atual.hoist !== def.hoist;
    return { nome: def.nome, cor: def.cor, hoist: def.hoist, acao: precisa ? 'atualizar' : 'ok', atualNome: atual.name };
  });
}
function cargoNivelPara(nivel) {
  let escolhido = null;
  for (const c of CARGOS_NIVEL_V73) if (nivel >= c.nivel) escolhido = c;
  return escolhido;
}
// Quais cargos de nivel dar/tirar (so o maior fica).
function planoCargoNivel(nivel, nomesAtuais) {
  const alvo = cargoNivelPara(nivel);
  const atuais = (nomesAtuais || []).filter((n) =>
    CARGOS_NIVEL_V73.some((c) => nomeLimpoCanal(c.nome) === nomeLimpoCanal(n)));
  return {
    dar: alvo && !atuais.some((n) => nomeLimpoCanal(n) === nomeLimpoCanal(alvo.nome)) ? alvo.nome : null,
    tirar: atuais.filter((n) => !alvo || nomeLimpoCanal(n) !== nomeLimpoCanal(alvo.nome)),
  };
}
const STATUS_V73 = [
  { nome: 'ouvindo pedidos 🎵', tipo: 'Listening' },
  { nome: '/ajuda • Servidor de Live', tipo: 'Playing' },
  { nome: 'musica no Servidor de Live', tipo: 'Listening' },
  { nome: 'regras • ranking • meme', tipo: 'Watching' },
];
function statusPresenca(indice, opcoes) {
  const o = opcoes || {};
  if (o.aoVivo) return { nome: '🔴 LIVE do Golem_Sinistro!', tipo: 'Watching' };
  const base = STATUS_V73[Math.abs(indice || 0) % STATUS_V73.length];
  // alterna: um ciclo com versao, outro com frase bonita
  if ((indice || 0) % 2 === 1 && o.versao) return { nome: base.nome + ' | v' + o.versao, tipo: base.tipo };
  return { nome: base.nome, tipo: base.tipo };
}
// ===== v73-funcoes-puras-fim =====


// ===== v74-funcoes-puras-inicio =====
// ===== v74: aviso de Nitro gratis + procurar duo — funcoes puras =====
function decodificarXml(t) {
  return String(t || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&amp;/g, '&').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
function campoXml(bloco, tag) {
  const m = String(bloco).match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'));
  return m ? decodificarXml(m[1]) : '';
}
// RSS simples (Google News): itens {titulo, link, data(ms), descricao, fonte}
function parseRssItens(xml) {
  const itens = [];
  const blocos = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const bloco of blocos) {
    const titulo = campoXml(bloco, 'title');
    const link = campoXml(bloco, 'link');
    if (!titulo || !/^https?:\/\//.test(link)) continue;
    const dataTxt = campoXml(bloco, 'pubDate') || campoXml(bloco, 'dc:date');
    const data = dataTxt ? Date.parse(dataTxt) : NaN;
    itens.push({ titulo, link, data: isNaN(data) ? null : data,
      descricao: campoXml(bloco, 'description'), fonte: campoXml(bloco, 'source') });
  }
  return itens;
}
function normPromo(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
// So e promo de verdade se falar Nitro + gratis/free E for recente (<=7 dias).
// Sem data ou velha = nao posta (nunca inventar promocao).
function ehPromoNitro(item, agora) {
  if (!item || !item.data) return false;
  const idade = (agora || Date.now()) - item.data;
  if (idade < -24 * 60 * 60 * 1000 || idade > 7 * 24 * 60 * 60 * 1000) return false;
  const texto = normPromo(item.titulo + ' ' + (item.descricao || ''));
  return /nitro/.test(texto) && /(gratis|gratuito|free|de graca|sem pagar)/.test(texto);
}
// Mais recente valida; se for a mesma ja avisada (ultimoLink), null (dedupe).
function escolherPromoNitro(itens, ultimoLink, agora) {
  const validas = (itens || []).filter((i) => ehPromoNitro(i, agora))
    .sort((a, b) => b.data - a.data);
  if (!validas.length) return null;
  if (ultimoLink && validas[0].link === ultimoLink) return null;
  return validas[0];
}
const DUO_DURACAO_MS = 2 * 60 * 60 * 1000; // duo expira em 2h
function criarDuo(dados) {
  const agora = dados.agora || Date.now();
  return { id: dados.id, guildId: dados.guildId, channelId: dados.channelId,
    jogo: String(dados.jogo || '').trim().slice(0, 80),
    criadorId: dados.criadorId, criadorNome: dados.criadorNome || '',
    participantes: [{ id: dados.criadorId, nome: dados.criadorNome || '' }],
    criadoEm: agora, expiraEm: agora + DUO_DURACAO_MS };
}
function duoExpirado(duo, agora) {
  return !duo || (agora || Date.now()) >= duo.expiraEm;
}
// Anti-spam: 1 duo aberto (nao expirado) por pessoa.
function podeAbrirDuo(duos, userId, agora) {
  return !Object.values(duos || {}).some((d) =>
    d.criadorId === userId && !duoExpirado(d, agora));
}
function entrarDuo(duos, duoId, user, agora) {
  const duo = (duos || {})[duoId];
  if (!duo) return { ok: false, motivo: 'nao-encontrado' };
  if (duoExpirado(duo, agora)) return { ok: false, motivo: 'expirado', duo };
  if (duo.participantes.some((p) => p.id === user.id)) return { ok: false, motivo: 'ja-esta', duo };
  duo.participantes.push({ id: user.id, nome: user.nome || '' });
  return { ok: true, duo };
}
function sairDuo(duos, duoId, userId) {
  const duo = (duos || {})[duoId];
  if (!duo) return { ok: false, motivo: 'nao-encontrado' };
  const antes = duo.participantes.length;
  duo.participantes = duo.participantes.filter((p) => p.id !== userId);
  if (duo.participantes.length === antes) return { ok: false, motivo: 'nao-estava', duo };
  if (!duo.participantes.length) { delete duos[duoId]; return { ok: true, duo, cancelado: true }; }
  return { ok: true, duo };
}
// Remove expirados do mapa; devolve os removidos (pra desabilitar botoes).
function limparDuosExpirados(duos, agora) {
  const removidos = [];
  for (const [id, duo] of Object.entries(duos || {})) {
    if (duoExpirado(duo, agora)) { removidos.push(duo); delete duos[id]; }
  }
  return removidos;
}

// ===== v74b: aniversarios, sugestoes — puros (contagem removida na v76) =====
// v76: Pedro pediu STATUS, nao canal de contagem. Detector so pra APAGAR o
// canal de voz 👥・membros: N que a v74 criou (nunca recriar). Apertado de
// proposito: canal de voz comum chamado "membros" (sem numero) nao apaga.
function ehCanalContagem(nome) { return /^membros-\d+$/.test(nomeLimpoCanal(nome)); }
const DIAS_MES = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
// Aceita DD/MM (ano opcional ignorado). 29/02 vale (comemora 28/02 em ano comum).
function parseAniversario(texto) {
  const m = String(texto || '').trim().match(/^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.]\d{2,4})?$/);
  if (!m) return null;
  const dia = parseInt(m[1], 10), mes = parseInt(m[2], 10);
  if (mes < 1 || mes > 12 || dia < 1 || dia > DIAS_MES[mes - 1]) return null;
  return { dia, mes };
}
function anoBissexto(ano) { return (ano % 4 === 0 && ano % 100 !== 0) || ano % 400 === 0; }
function ehAniversarioHoje(aniv, data) {
  if (!aniv) return false;
  const dia = data.getDate(), mes = data.getMonth() + 1;
  if (aniv.dia === dia && aniv.mes === mes) return true;
  // 29/02 em ano nao bissexto comemora dia 28/02
  return aniv.dia === 29 && aniv.mes === 2 && dia === 28 && mes === 2 && !anoBissexto(data.getFullYear());
}
function aniversariantesDoDia(membros, data) {
  return Object.entries(membros || {})
    .filter(([, a]) => ehAniversarioHoje(a, data))
    .map(([id, a]) => ({ id, nome: a.nome || '', dia: a.dia, mes: a.mes }));
}
function chaveDia(data) {
  return data.getFullYear() + '-' + String(data.getMonth() + 1).padStart(2, '0') +
    '-' + String(data.getDate()).padStart(2, '0');
}
function criarSugestao(dados) {
  return { id: dados.id, guildId: dados.guildId, channelId: dados.channelId,
    autorId: dados.autorId, autorNome: dados.autorNome || '',
    texto: String(dados.texto || '').trim().slice(0, 500),
    votos: {}, criadoEm: dados.agora || Date.now() };
}
function contagemVotos(sug) {
  let sim = 0, nao = 0;
  for (const v of Object.values((sug && sug.votos) || {})) {
    if (v === 'sim') sim++; else if (v === 'nao') nao++;
  }
  return { sim, nao };
}
// 1 voto por pessoa; votar no outro troca; votar no mesmo de novo retira.
function votarSugestao(sugestoes, id, userId, voto) {
  const sug = (sugestoes || {})[id];
  if (!sug) return { ok: false, motivo: 'nao-encontrada' };
  if (voto !== 'sim' && voto !== 'nao') return { ok: false, motivo: 'voto-invalido', sug };
  const atual = sug.votos[userId];
  let acao;
  if (atual === voto) { delete sug.votos[userId]; acao = 'retirou'; }
  else { sug.votos[userId] = voto; acao = atual ? 'trocou' : 'votou'; }
  return { ok: true, acao, sug, contagem: contagemVotos(sug) };
}
// ===== v74: status da galera (presencas) — funcoes puras =====
// ActivityType do discord.js: 0 Playing, 1 Streaming, 2 Listening,
// 3 Watching, 4 Custom, 5 Competing.
function extrairAtividade(atividades) {
  const lista = Array.isArray(atividades) ? atividades : [];
  let jogo = null, spotify = null, custom = null, outro = null;
  for (const a of lista) {
    if (!a || !a.name) continue;
    const tipo = Number(a.type);
    if ((tipo === 0 || tipo === 5) && !jogo) jogo = a.name;
    else if (tipo === 2 && /spotify/i.test(a.name) && !spotify) {
      spotify = a.details ? a.details + (a.state ? ' — ' + a.state : '') : a.name;
    } else if (tipo === 4 && !custom) custom = a.state || a.name;
    else if (!outro) outro = (tipo === 1 ? 'ao vivo: ' : tipo === 3 ? 'assistindo ' : tipo === 2 ? 'ouvindo ' : '') + a.name;
  }
  const partes = [];
  if (jogo) partes.push('🎮 jogando **' + jogo + '**');
  if (spotify) partes.push('🎧 ouvindo Spotify: ' + spotify);
  if (!jogo && !spotify && outro) partes.push(outro);
  if (custom && custom !== 'Custom Status') partes.push('💬 ' + custom);
  return { jogo: jogo || null, texto: partes.join(' • ') };
}
function tempoRelativo(iso, agora) {
  const t = Date.parse(iso || '');
  if (!t) return 'nunca visto online';
  const diff = Math.max(0, (agora || Date.now()) - t);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'agora ha pouco';
  if (min < 60) return 'ha ' + min + ' min';
  const h = Math.floor(min / 60);
  if (h < 24) return 'ha ' + h + 'h';
  const d = Math.floor(h / 24);
  if (d < 30) return 'ha ' + d + (d === 1 ? ' dia' : ' dias');
  const meses = Math.floor(d / 30);
  if (meses < 12) return 'ha ' + meses + (meses === 1 ? ' mes' : ' meses');
  const anos = Math.floor(meses / 12);
  return 'ha ' + anos + (anos === 1 ? ' ano' : ' anos');
}
// Atualiza o registro de presenca de uma pessoa (devolve registro novo).
function atualizarRegistroPresenca(registro, dados, agoraIso) {
  const reg = Object.assign({}, registro || {});
  if (dados.nome) reg.nome = dados.nome;
  if (dados.status) reg.ultimoStatus = dados.status;
  if (dados.status && dados.status !== 'offline') reg.ultimoOnline = agoraIso;
  if (dados.jogo) reg.ultimoJogo = dados.jogo;
  return reg;
}
// Mescla presencas de dois PCs: por pessoa fica o ultimoOnline mais novo.
function mesclarPresenca(local, remoto) {
  const saida = {};
  for (const fonte of [local || {}, remoto || {}]) {
    for (const [id, reg] of Object.entries(fonte)) {
      if (!reg || typeof reg !== 'object') continue;
      const atual = saida[id];
      if (!atual) { saida[id] = Object.assign({}, reg); continue; }
      const tNovo = Date.parse(reg.ultimoOnline || '') || 0;
      const tAtual = Date.parse(atual.ultimoOnline || '') || 0;
      if (tNovo > tAtual) saida[id] = Object.assign({}, atual, reg);
      else if (!atual.ultimoJogo && reg.ultimoJogo) atual.ultimoJogo = reg.ultimoJogo;
    }
  }
  return saida;
}
const EMOJI_STATUS = { online: '🟢', idle: '🟡', dnd: '🔴', offline: '⚫' };
// Nome/atividade da galera nao pode quebrar o markdown do container.
function escaparMarkdown(texto) {
  return String(texto == null ? '' : texto).replace(/([\\`*_~|>#])/g, '\\$1').replace(/@/g, '@\u200b');
}
// membros: [{id,nome,bot,status,atividades}] + presenca salva.
// Devolve secoes prontas (linhas), com teto e "+N outros".
function montarStatusGalera(membros, presencaSalva, opcoes) {
  const o = opcoes || {};
  const agora = o.agora || Date.now();
  const limite = o.limite || 25;
  const salva = presencaSalva || {};
  const presentes = [], offline = [];
  for (const m of membros || []) {
    if (!m || !m.id) continue;
    if (m.bot && m.id !== o.golemId) continue; // bots fora, menos o Golem
    const status = m.status || 'offline';
    const nome = m.nome || (salva[m.id] && salva[m.id].nome) || m.id;
    if (status === 'offline') {
      const reg = salva[m.id] || {};
      offline.push({ id: m.id, nome, ultimoOnline: reg.ultimoOnline || null, ultimoJogo: reg.ultimoJogo || null });
    } else {
      const at = extrairAtividade(m.atividades);
      presentes.push({ id: m.id, nome, status, texto: at.texto });
    }
  }
  const ordem = { online: 0, idle: 1, dnd: 2 };
  presentes.sort((a, b) => (ordem[a.status] - ordem[b.status]) || a.nome.localeCompare(b.nome));
  offline.sort((a, b) => (Date.parse(b.ultimoOnline || '') || 0) - (Date.parse(a.ultimoOnline || '') || 0));
  const linhasPresentes = presentes.slice(0, limite).map((p) =>
    EMOJI_STATUS[p.status] + ' **' + escaparMarkdown(p.nome) + '**' + (p.texto ? ' — ' + escaparMarkdown(p.texto) : ' — online'));
  if (presentes.length > limite) linhasPresentes.push('-# + ' + (presentes.length - limite) + ' outros online');
  const linhasOffline = offline.slice(0, limite).map((p) =>
    '⚫ **' + escaparMarkdown(p.nome) + '** — ' + tempoRelativo(p.ultimoOnline, agora) +
    (p.ultimoJogo ? ' · último: 🎮 ' + escaparMarkdown(p.ultimoJogo) : ''));
  if (offline.length > limite) linhasOffline.push('-# + ' + (offline.length - limite) + ' outros offline');
  return { presentes: linhasPresentes, offline: linhasOffline,
    totalPresentes: presentes.length, totalOffline: offline.length };
}
// v74c: visual do status bem montado (puro, testavel): cabecalho, secoes
// com contagem, rodape com horario relativo do Discord.
function montarLinhasStatus(st, opcoes) {
  const o = opcoes || {};
  const agora = o.agora || Date.now();
  const linhas = [];
  if (o.presencasAtivas === false) {
    linhas.push('⚠️ **Presence Intent desligada no Developer Portal**: nao consigo ver quem ta online/jogando. Liga em discord.com/developers > Golem > Bot > Presence Intent e reinicia o Golem.');
  }
  linhas.push('### 🟢 Online (' + st.totalPresentes + ')');
  linhas.push(st.presentes.length ? st.presentes.join('\n') : '-# Ninguem online agora. 😴');
  linhas.push('### ⚫ Offline (' + st.totalOffline + ')');
  linhas.push(st.offline.length ? st.offline.join('\n') : '-# Ninguem offline.');
  linhas.push('-# Atualizado <t:' + Math.floor(agora / 1000) + ':R> • só galera do servidor • manda `status` em qualquer canal pra ver aqui mesmo');
  return linhas;
}
// v74c: resumo puro dos passos do comando mestre (✅/⚠️ por passo).
function resumirPassosOrganizar(passos) {
  return (passos || []).map((p) => (p.ok ? '✅ ' : '⚠️ ') + '**' + p.nome + '**' +
    (p.detalhe ? ' — ' + p.detalhe : '')).join('\n');
}
// Login sem Presence Intent no portal = erro de intents nao permitidas.
function ehErroIntentsNaoPermitidas(err) {
  const texto = String((err && (err.code || err.message)) || err || '');
  return /DisallowedIntents|disallowed intents|4014/i.test(texto);
}
function intentsSemPresenca(bitfield, bitPresenca) {
  return Number(bitfield) & ~Number(bitPresenca);
}
// ===== v74-funcoes-puras-fim =====
// ===== v72-funcoes-puras-fim =====
// ===== v75: anti-duplicacao + canal de controle privado =====
// CAUSA RAIZ do bug ao vivo (4x golem-controle, 6x chat-impulsionadores):
// canalPorNome/acharCanalControle buscavam com normTxt(), que troca '-' por
// ' ' — "chat-impulsionadores" virava "chat impulsionadores" e o regex com
// hifen NUNCA casava; idem includes('golem-controle'). Resultado: toda
// execucao/boot achava que nao existia e criava outro. v75 busca sempre por
// nomeLimpoCanal (mantem hifen), busca fresca na API antes de criar, guarda
// IDs em canais.json e serializa criacoes com trava.
const canaisRegistroPath = path.join(__dirname, 'canais.json');
let canaisRegistro = {};
try { canaisRegistro = JSON.parse(fs.readFileSync(canaisRegistroPath, 'utf8')) || {}; } catch (e) { canaisRegistro = {}; }
function registrarCanal(chave, id) {
  if (!chave || !id || canaisRegistro[chave] === id) return;
  canaisRegistro[chave] = id;
  try { fs.writeFileSync(canaisRegistroPath, JSON.stringify(canaisRegistro, null, 2)); } catch (e) {}
}
async function snapshotGuild(guild) {
  try { await guild.channels.fetch(); } catch (e) {}
  try { await guild.roles.fetch(); } catch (e) {}
}
let travaCriacaoFila = Promise.resolve();
let travaCriacaoProfundidade = 0;
function comTravaCriacao(fn) {
  if (travaCriacaoProfundidade > 0) return fn(); // reentrante: ja estamos dentro
  const exec = async () => { travaCriacaoProfundidade++; try { return await fn(); } finally { travaCriacaoProfundidade--; } };
  const resultado = travaCriacaoFila.then(exec, exec);
  travaCriacaoFila = resultado.catch(() => {});
  return resultado;
}
// Acha canal gerenciado: 1) ID registrado, 2) nome normalizado exato.
function acharCanalGerenciado(guild, chave, tipo) {
  const t = tipo === undefined ? 0 : tipo;
  const idReg = canaisRegistro[chave];
  if (idReg) {
    const c = guild.channels.cache.get(idReg);
    if (c && c.type === t) return c;
  }
  const achado = [...guild.channels.cache.values()]
    .filter((c) => c.type === t && nomeLimpoCanal(c.name) === chave)
    .sort((a, b) => (a.createdTimestamp || 0) - (b.createdTimestamp || 0))[0] || null;
  if (achado) registrarCanal(chave, achado.id);
  return achado;
}
// Plano puro de permissoes privadas. tipo: 'controle' | 'impulsionadores'
function planoPermissoesPrivado(tipo, ids) {
  const plano = [{ id: ids.everyone, tipoAlvo: 'cargo', allow: [], deny: ['ViewChannel'] }];
  if (ids.bot) plano.push({ id: ids.bot, tipoAlvo: 'membro', allow: ['ViewChannel', 'SendMessages', 'ManageMessages'], deny: [] });
  if (tipo === 'controle') {
    // Pedro: SO ele e o dono do servidor veem. Nada de cargo de equipe.
    for (const id of (ids.pessoas || [])) {
      if (id && id !== ids.bot) plano.push({ id, tipoAlvo: 'membro', allow: ['ViewChannel'], deny: [] });
    }
  } else {
    for (const id of (ids.cargos || [])) {
      if (id) plano.push({ id, tipoAlvo: 'cargo', allow: ['ViewChannel'], deny: [] });
    }
  }
  return plano;
}
function overwritesDoPlano(plano) {
  return plano.map((o) => ({
    id: o.id,
    allow: o.allow.map((n) => PermissionFlagsBits[n]),
    deny: o.deny.map((n) => PermissionFlagsBits[n]),
  }));
}
// Escolha pura de qual duplicado manter: heartbeat > mais mensagens > mais antigo.
function escolherCanalManter(lista) {
  return [...(lista || [])].sort((a, b) =>
    (b.temHeartbeat ? 1 : 0) - (a.temHeartbeat ? 1 : 0) ||
    (b.qtdMensagens || 0) - (a.qtdMensagens || 0) ||
    (a.createdTimestamp || 0) - (b.createdTimestamp || 0))[0] || null;
}
const CANAIS_GERENCIADOS_V75 = ['golem-controle', 'chat-impulsionadores', 'impulsos',
  'status-da-galera', 'regras-e-boas-vindas', 'anuncios', 'informacoes',
  'apresente-se', 'memes-e-clips', 'sugestoes', 'comandos-do-golem', 'suporte', 'duvidas', 'promocoes'];

// ===== v77: "limpa tudo" INSTANTANEO (clona o canal e apaga o velho) =====
// Apagar mensagem por mensagem e lento (limite do Discord). O truque que
// todo bot grande usa: clonar o canal (mesmo nome/topico/permissoes/
// categoria/nsfw/modo lento), apagar o original e pronto — historico
// zerado de uma vez so. So chefes. Canais com mensagem persistente do
// Golem sao PROTEGIDOS (clonar quebraria heartbeat/regras/status).
const CANAIS_PROTEGIDOS_LIMPEZA = {
  'golem-controle': 'e o canal interno onde os PCs trocam o heartbeat — clonar ele quebra o revezamento',
  'regras-e-boas-vindas': 'tem o container das regras e boas-vindas fixado — pra mexer nele usa `organizar servidor`',
  'status-da-galera': 'tem a mensagem de status que eu edito no lugar — clonar apaga o painel',
};
function motivoProtecaoLimpeza(nomeLimpo, canal, guild) {
  if (CANAIS_PROTEGIDOS_LIMPEZA[nomeLimpo]) return CANAIS_PROTEGIDOS_LIMPEZA[nomeLimpo];
  if (guild && canal && (guild.systemChannelId === canal.id ||
      guild.rulesChannelId === canal.id || guild.publicUpdatesChannelId === canal.id)) {
    return 'e um canal oficial do servidor (sistema/regras do Discord) — clonar quebra a referencia dele';
  }
  return null;
}
// "limpa tudo", "limpar tudo", "zera canal", "zera esse canal aqui"...
function ehPedidoLimpaTudo(norm) {
  return /^(limpa|limpar|zera|zerar|apaga|apagar)\s+(tudo|o canal|esse canal|este canal|canal inteiro|o canal inteiro|esse canal inteiro|tudo aqui|tudo nesse canal|tudo neste canal|canal)$/.test(String(norm || '').trim());
}
const limpandoCanais = new Set();
async function limparCanalDeUmaVez(message) {
  const velho = message.channel;
  const guild = message.guild;
  if (!velho || (velho.type !== 0 && velho.type !== 5)) {
    return { ok: false, motivo: 'Isso so funciona em canal de texto, senhor.' };
  }
  const chave = nomeLimpoCanal(velho.name);
  const protecao = motivoProtecaoLimpeza(chave, velho, guild);
  if (protecao) {
    return { ok: false, motivo: '🚫 Esse canal eu nao zero, senhor: **#' + velho.name + '** ' + protecao + '.' };
  }
  if (limpandoCanais.has(velho.id)) return { ok: false, motivo: 'Ja to zerando esse canal, segura ai, senhor.' };
  const eu = guild && guild.members && guild.members.me;
  if (eu && eu.permissions && !eu.permissions.has('ManageChannels')) {
    return { ok: false, motivo: 'Nao tenho permissao de **Gerenciar canais**, senhor — sem ela nao consigo clonar/apagar o canal. Liga isso no meu cargo que eu zero na hora.' };
  }
  limpandoCanais.add(velho.id);
  let novo = null;
  try {
    // clone() copia nome, topico, permissoes, categoria, nsfw e modo lento
    novo = await velho.clone({ name: velho.name, reason: 'Limpa tudo pedido pelo chefe (canal zerado de uma vez)' });
    const posicao = velho.rawPosition !== undefined ? velho.rawPosition : velho.position;
    if (posicao !== undefined && novo.setPosition) {
      await novo.setPosition(posicao).catch(() => {});
    }
    try {
      await velho.delete('Limpa tudo pedido pelo chefe (substituido pelo clone zerado)');
    } catch (e) {
      // Nao apagou o velho: desfaz o clone pra nao duplicar canal
      await novo.delete('Desfazendo clone: nao consegui apagar o canal original').catch(() => {});
      return { ok: false, motivo: 'Clonei mas nao consegui apagar o canal velho (' + e.message + '), entao desfiz pra nao duplicar. Confere minha permissao de Gerenciar canais, senhor.' };
    }
    // Registro de canais gerenciados aponta pro canal novo
    for (const k of Object.keys(canaisRegistro)) {
      if (canaisRegistro[k] === velho.id) registrarCanal(k, novo.id);
    }
    if (CANAIS_GERENCIADOS_V75.includes(chave)) registrarCanal(chave, novo.id);
    // Carrossel velho morava no canal apagado: esquece as entradas dele
    let mexeuPromo = false;
    for (const id of Object.keys(promosAtuais)) {
      if (promosAtuais[id] && promosAtuais[id].canalId === velho.id) { delete promosAtuais[id]; mexeuPromo = true; }
    }
    if (mexeuPromo) salvarPromosAtuais();
    ultimaMsgBot.delete(velho.id);
    conversaAtiva.delete(velho.id);
    console.log('[LIMPA-TUDO] #' + velho.name + ' zerado via clone (' + velho.id + ' -> ' + novo.id + ')');
    const aviso = await novo.send('🧹 <@' + message.author.id + '> Canal zerado de uma vez, senhor. Mesmo nome, topico e permissoes — so o historico foi embora.').catch(() => null);
    if (aviso) setTimeout(() => aviso.delete().catch(() => {}), 30000);
    // Promoções zeradas ja voltam com o carrossel novinho
    if (chave === 'promocoes') postPromosToChannel(novo).catch(() => {});
    return { ok: true, canal: novo };
  } catch (e) {
    console.error('[LIMPA-TUDO]', e.message);
    if (novo) await novo.delete('Desfazendo clone apos erro no limpa tudo').catch(() => {});
    return { ok: false, motivo: 'Nao consegui zerar o canal (' + e.message + '). Confere se tenho permissao de Gerenciar canais, senhor.' };
  } finally {
    limpandoCanais.delete(velho.id);
  }
}
async function idsControlePrivado(guild) {
  const pessoas = new Set();
  if (guild.ownerId) pessoas.add(guild.ownerId); // Golem_Sinistro (dono)
  let pedro = [...guild.members.cache.values()].find((m) =>
    m.user && m.user.username === 'pedrohenriquealmeidadacruz7541');
  if (!pedro) {
    try {
      const achados = await guild.members.fetch({ query: 'pedrohenriquealmeidadacruz7541', limit: 5 });
      pedro = [...achados.values()].find((m) => m.user.username === 'pedrohenriquealmeidadacruz7541');
    } catch (e) {}
  }
  if (pedro) pessoas.add(pedro.id);
  return [...pessoas];
}
// Deixa #golem-controle privado (so Pedro + dono + bot) e na categoria EQUIPE.
async function privatizarCanalControle(guild, canal) {
  if (!guild || !canal) return;
  try {
    const pessoas = await idsControlePrivado(guild);
    const plano = planoPermissoesPrivado('controle',
      { everyone: guild.roles.everyone.id, bot: client.user && client.user.id, pessoas });
    await canal.permissionOverwrites.set(overwritesDoPlano(plano),
      'Golem-controle privado: so Pedro e o dono');
    const catEquipe = [...guild.channels.cache.values()].find((c) => c.type === 4 &&
      categoriaDef('equipe').sinonimos.includes(nomeLimpoCanal(c.name)));
    if (catEquipe && canal.parentId !== catEquipe.id) {
      await canal.setParent(catEquipe.id, { lockPermissions: false }).catch(() => {});
      // setParent pode sincronizar; reaplica as permissoes por garantia
      await canal.permissionOverwrites.set(overwritesDoPlano(plano),
        'Golem-controle privado: so Pedro e o dono').catch(() => {});
    }
    console.log('[CONTROLE] #golem-controle privado (Pedro + dono + bot).');
  } catch (e) { console.error('[CONTROLE] privatizar:', e.message); }
}
// Apaga duplicados de canais/categorias/cargos gerenciados. So chamado pelo
// comando de chefes (organizar servidor/embelezar). Nunca canal desconhecido.
async function deduplicarGerenciados(guild) {
  const feito = [];
  await snapshotGuild(guild);
  for (const chave of CANAIS_GERENCIADOS_V75) {
    const lista = [...guild.channels.cache.values()]
      .filter((c) => c.type === 0 && nomeLimpoCanal(c.name) === chave);
    if (lista.length < 2) { if (lista[0]) registrarCanal(chave, lista[0].id); continue; }
    const infos = [];
    for (const c of lista) {
      let temHeartbeat = false; let qtd = 0;
      try {
        const msgs = await c.messages.fetch({ limit: 20 });
        qtd = msgs.size;
        temHeartbeat = [...msgs.values()].some((m) =>
          /GOLEM-(HEARTBEAT|STATE)/.test(m.content || ''));
      } catch (e) {}
      infos.push({ id: c.id, createdTimestamp: c.createdTimestamp, temHeartbeat, qtdMensagens: qtd, canal: c });
    }
    const manter = escolherCanalManter(infos);
    registrarCanal(chave, manter.id);
    for (const info of infos) {
      if (info.id === manter.id) continue;
      try {
        await info.canal.delete('Duplicado gerenciado pelo Golem (v75)');
        feito.push('Apaguei duplicado #' + chave);
        console.log('[DEDUPE] Apaguei #' + chave + ' duplicado (' + info.id + '), mantive ' + manter.id);
      } catch (e) { feito.push('⚠️ Nao apaguei duplicado #' + chave + ': ' + e.message); }
    }
    if (chave === 'golem-controle' && canalControle && canalControle.id !== manter.id) {
      canalControle = manter.canal; msgHeartbeat = null;
    }
  }
  // v76: contagem de membros REMOVIDA (Pedro pediu status, nao isso).
  // Apaga todo canal de voz 👥・membros: N; nunca recria.
  const contagens = [...guild.channels.cache.values()]
    .filter((c) => c.type === 2 && ehCanalContagem(c.name));
  for (const extra of contagens) {
    try { await extra.delete('Contagem de membros removida na v76 (pedido do Pedro)'); feito.push('Apaguei canal de contagem de membros ' + extra.name); console.log('[CONTAGEM] Apaguei ' + extra.name + ' (removido na v76)'); }
    catch (e) { feito.push('⚠️ Nao apaguei canal de contagem ' + extra.name + ': ' + e.message); }
  }
  // Categorias gerenciadas duplicadas (mesmo sinonimo): mantem a mais antiga
  // com canais; apaga extras VAZIAS (com canal dentro, so avisa).
  for (const def of CATEGORIAS_V72) {
    const cats = [...guild.channels.cache.values()]
      .filter((c) => c.type === 4 && def.sinonimos.includes(nomeLimpoCanal(c.name)))
      .sort((a, b) => (a.createdTimestamp || 0) - (b.createdTimestamp || 0));
    for (const extra of cats.slice(1)) {
      const filhos = [...guild.channels.cache.values()].filter((c) => c.parentId === extra.id);
      if (filhos.length) { feito.push('⚠️ Categoria duplicada ' + extra.name + ' tem canais, nao apaguei'); continue; }
      try { await extra.delete('Duplicado gerenciado pelo Golem (v75)'); feito.push('Apaguei categoria duplicada ' + extra.name); }
      catch (e) { feito.push('⚠️ Nao apaguei categoria ' + extra.name + ': ' + e.message); }
    }
  }
  // Cargos gerenciados duplicados: mantem o mais alto; apaga extra sem
  // membros e sem permissoes proprias; senao so avisa.
  const nomesCargos = CARGOS_BONITOS_V73.concat(CARGOS_NIVEL_V73).map((c) => nomeLimpoCanal(c.nome));
  for (const chave of nomesCargos) {
    const cargos = [...guild.roles.cache.values()]
      .filter((r) => nomeLimpoCanal(r.name) === chave)
      .sort((a, b) => (b.position || 0) - (a.position || 0));
    for (const extra of cargos.slice(1)) {
      const semMembros = !extra.members || extra.members.size === 0;
      const semPerms = !extra.permissions || extra.permissions.bitfield === 0n;
      if (semMembros && semPerms && extra.editable) {
        try { await extra.delete('Duplicado gerenciado pelo Golem (v75)'); feito.push('Apaguei cargo duplicado ' + extra.name); }
        catch (e) { feito.push('⚠️ Nao apaguei cargo ' + extra.name + ': ' + e.message); }
      } else {
        feito.push('⚠️ Cargo duplicado ' + extra.name + ' tem membros/permissoes, nao apaguei');
      }
    }
  }
  return feito;
}





function urlCanal(guild, canal) {
  return canal ? 'https://discord.com/channels/' + guild.id + '/' + canal.id : null;
}
function botoesCanais(guild, lista) {
  return lista.filter(([, canal]) => canal).map(([label, canal, emoji]) =>
    ({ label, url: urlCanal(guild, canal), emoji }));
}
// Foto ORIGINAL do Golem_Sinistro (canal da Twitch) — restaura a que estava
// antes do avatar do Bagley. decapi devolve a URL atual do CDN da Twitch;
// fallback = URL conhecida do canal. Nunca inventa outra foto.
const FOTO_TWITCH_FALLBACK = 'https://static-cdn.jtvnw.net/jtv_user_pictures/00f55bfb-45da-4cae-941a-48ae566e32c1-profile_image-300x300.jpeg';
const URL_FOTO_TWITCH = 'https://decapi.me/twitch/avatar/golem_sinistro';
function fotoTwitchUrlDeResposta(texto) {
  const url = String(texto || '').trim();
  return /^https:\/\/static-cdn\.jtvnw\.net\/jtv_user_pictures\/[A-Za-z0-9._-]+$/.test(url)
    ? url : FOTO_TWITCH_FALLBACK;
}
let fotoTwitchCache = { url: null, em: 0 };
async function obterFotoGolemSinistro(fetchImpl) {
  if (fotoTwitchCache.url && Date.now() - fotoTwitchCache.em < 6 * 60 * 60 * 1000)
    return fotoTwitchCache.url;
  let url = FOTO_TWITCH_FALLBACK;
  try {
    const r = await (fetchImpl || fetch)(URL_FOTO_TWITCH);
    if (r && r.ok) url = fotoTwitchUrlDeResposta(await r.text());
  } catch (e) { console.log('[FOTO] decapi falhou (' + e.message + '), uso fallback da Twitch.'); }
  fotoTwitchCache = { url, em: Date.now() };
  return url;
}
async function baixarFotoGolemSinistro(fetchImpl) {
  const url = await obterFotoGolemSinistro(fetchImpl);
  const r = await (fetchImpl || fetch)(url);
  if (!r || !r.ok) throw new Error('HTTP ' + (r && r.status));
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 1000) throw new Error('foto vazia/pequena demais');
  try { fs.writeFileSync(path.join(__dirname, 'golem-sinistro-foto.jpg'), buf); } catch (e) {}
  return { url, buffer: buf };
}
// Avatar EDITADO do bot (pedido do Pedro): pega a foto do canal do
// Golem_Sinistro na Twitch e edita SO pro perfil do bot Golem — crop
// central quadrado com zoom leve, realce (contraste/saturacao/nitidez),
// tint vermelho, vinheta e anel vermelho com brilho na borda. NAO mexe
// no icone/banner/splash do servidor (canal inteiro fica como esta).
function filtroAvatarGolem() {
  return '[0:v]scale=640:640:force_original_aspect_ratio=increase,crop=512:512,setsar=1' +
    ',eq=contrast=1.12:saturation=1.35:brightness=0.03' +
    ',colorbalance=rs=0.18:gs=-0.04:bs=-0.12' +
    ',unsharp=5:5:0.8:5:5:0.0,vignette=angle=PI/5' +
    ',drawbox=x=0:y=0:w=512:h=512:color=0x7f1d1d@0.55:t=34' +
    ',drawbox=x=0:y=0:w=512:h=512:color=0xdc2626@0.95:t=16' +
    ',drawbox=x=16:y=16:w=480:h=480:color=0xfca5a5@0.85:t=4[out]';
}
async function gerarAvatarGolem(deps) {
  const d = deps || {};
  const dir = d.dir || __dirname;
  let foto;
  try { foto = d.baixarFoto ? await d.baixarFoto() : await baixarFotoGolemSinistro(); }
  catch (e) {
    const local = path.join(dir, 'golem-sinistro-foto.jpg');
    if (!fs.existsSync(local)) throw e;
    foto = { url: FOTO_TWITCH_FALLBACK, buffer: fs.readFileSync(local) };
  }
  const buf = foto && foto.buffer ? foto.buffer : foto;
  if (!buf || buf.length < 1000) throw new Error('foto vazia/pequena demais');
  const temporarios = [];
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmpFoto = path.join(dir, 'golem-avatar-in.img');
    const tmpSaida = path.join(dir, 'golem-avatar-tmp.jpg');
    temporarios.push(tmpFoto, tmpSaida);
    fs.writeFileSync(tmpFoto, buf);
    const executar = d.executar || executarFfmpegPromo;
    const code = await executar(['-y', '-i', tmpFoto, '-filter_complex', filtroAvatarGolem(),
      '-map', '[out]', '-frames:v', '1', '-q:v', '2', tmpSaida]);
    if (code !== 0 || !fs.existsSync(tmpSaida) || !fs.statSync(tmpSaida).size) {
      throw new Error('ffmpeg saiu com codigo ' + code);
    }
    const editado = fs.readFileSync(tmpSaida);
    try { fs.writeFileSync(path.join(dir, 'golem-avatar-editado.jpg'), editado); } catch (e) {}
    console.log('[AVATAR] Foto do Golem_Sinistro editada pro perfil do bot (' + editado.length + ' bytes)');
    return { url: foto.url, buffer: editado, editada: true };
  } catch (e) {
    // Edicao falhou (sem ffmpeg etc.): usa a foto original, sem quebrar.
    console.log('[AVATAR] Editar a foto falhou (' + e.message + '), uso a foto original da Twitch.');
    return { url: foto.url, buffer: buf, editada: false };
  } finally {
    for (const t of temporarios) { try { fs.unlinkSync(t); } catch (err) {} }
  }
}
// v73: baixa o banner do repo 1x e cacheia em ./banners/. Falhou = null
// (container sem imagem). Nao martela: lembra a falha por 1h.
const bannerFalhaEm = new Map();
const bannerGeradoFalhaEm = new Map();
async function garantirBanner(nome, deps) {
  const info = bannerInfo(nome);
  if (!info && !((deps && deps.texto) || (typeof bannerTextoDe === 'function' && bannerTextoDe(nome)))) return null;
  const d = deps || {};
  const dir = d.dir || path.join(__dirname, 'banners');
  // 1) Banner gerado com a foto do Golem_Sinistro de fundo (cache 6h).
  const gerado = bannerGeradoArquivo(nome);
  const destinoGerado = path.join(dir, gerado);
  try {
    if (fs.existsSync(destinoGerado) && fs.statSync(destinoGerado).size > 0 &&
        Date.now() - fs.statSync(destinoGerado).mtimeMs < 6 * 60 * 60 * 1000) return gerado;
  } catch (e) {}
  if (Date.now() - (bannerGeradoFalhaEm.get(nome) || 0) >= 60 * 60 * 1000) {
    const temporarios = [];
    try {
      const fontfile = d.fontfile !== undefined ? d.fontfile : fontePromo();
      const filtro = filtroBannerGolem(nome, fontfile, d.texto);
      if (!filtro) throw new Error('sem fonte pro banner gerado');
      const foto = d.baixarFoto ? await d.baixarFoto() : await baixarFotoGolemSinistro();
      const buf = foto && foto.buffer ? foto.buffer : foto;
      if (!buf || buf.length < 1000) throw new Error('foto vazia/pequena demais');
      fs.mkdirSync(dir, { recursive: true });
      const tmpFoto = path.join(dir, nome + '-golem-in.img');
      const tmpSaida = path.join(dir, nome + '-golem-tmp.jpg');
      temporarios.push(tmpFoto, tmpSaida);
      fs.writeFileSync(tmpFoto, buf);
      const executar = d.executar || executarFfmpegPromo;
      const code = await executar(['-y', '-i', tmpFoto, '-filter_complex', filtro,
        '-map', '[out]', '-frames:v', '1', '-q:v', '3', tmpSaida]);
      if (code !== 0 || !fs.existsSync(tmpSaida) || !fs.statSync(tmpSaida).size) {
        throw new Error('ffmpeg saiu com codigo ' + code);
      }
      fs.renameSync(tmpSaida, destinoGerado);
      console.log('[BANNER] Gerei ' + gerado + ' com a foto do Golem_Sinistro de fundo');
      return gerado;
    } catch (e) {
      bannerGeradoFalhaEm.set(nome, Date.now());
      console.log('[BANNER] Banner gerado ' + nome + ' falhou (' + e.message + '), uso o banner antigo.');
    } finally {
      for (const t of temporarios) { try { fs.unlinkSync(t); } catch (e) {} }
    }
  }
  // 2) Fallback: banner antigo do repo (azul), como antes. Guia de canal
  // nao tem banner no repo: geracao falhou = container sem imagem.
  if (!info) return null;
  const destino = path.join(dir, info.arquivo);
  try { if (fs.existsSync(destino) && fs.statSync(destino).size > 0) return info.arquivo; } catch (e) {}
  if (Date.now() - (bannerFalhaEm.get(nome) || 0) < 60 * 60 * 1000) return null;
  try {
    const r = await fetch(info.url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    let buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length) throw new Error('vazio');
    // Repo guarda PNG em base64 (texto); decodifica se nao for PNG binario.
    if (!(buf[0] === 0x89 && buf[1] === 0x50)) buf = Buffer.from(buf.toString('utf8').trim(), 'base64');
    if (!(buf[0] === 0x89 && buf[1] === 0x50)) throw new Error('nao e PNG');
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    fs.writeFileSync(destino, buf);
    console.log('[BANNER] Baixei ' + info.arquivo + ' (' + buf.length + ' bytes)');
    return info.arquivo;
  } catch (e) {
    bannerFalhaEm.set(nome, Date.now());
    console.log('[BANNER] Sem banner ' + info.arquivo + ' (' + e.message + '), container sai sem imagem.');
    return null;
  }
}
async function enviarContainer(canal, container, embedFallback, bannerArquivo, opcoes) {
  const prioridade = (opcoes && opcoes.prioridade) || 'silencioso';
  try {
    if (!ContainerBuilder || !MessageFlags || !MessageFlags.IsComponentsV2) throw new Error('sem Components V2');
    const payload = { components: [container], flags: MessageFlags.IsComponentsV2 };
    // v80: Components V2 recusa campo content (legado); texto vai no container.
    if (opcoes && opcoes.allowedMentions) payload.allowedMentions = opcoes.allowedMentions;
    if (bannerArquivo && AttachmentBuilder) {
      payload.files = [new AttachmentBuilder(path.join(__dirname, 'banners', bannerArquivo), { name: bannerArquivo })];
    }
    return await enviarComPrioridade(canal, payload, prioridade);
  } catch (e) {
    console.error('[CONTAINER] fallback embed em #' + canal.name + ':', e.message);
    const jaTemImagem = embedFallback && embedFallback.data && embedFallback.data.image && embedFallback.data.image.url;
    if (jaTemImagem) {
      return enviarComPrioridade(canal, { content: opcoes && opcoes.content, allowedMentions: (opcoes && opcoes.allowedMentions) || { parse: [] }, embeds: [embedFallback] }, prioridade);
    }
    if (bannerArquivo && embedFallback && embedFallback.setImage) {
      try { embedFallback.setImage('attachment://' + bannerArquivo);
        return await enviarComPrioridade(canal, { embeds: [embedFallback],
          files: [new AttachmentBuilder(path.join(__dirname, 'banners', bannerArquivo), { name: bannerArquivo })] }, prioridade);
      } catch (e2) { /* segue sem imagem */ }
    }
    return enviarComPrioridade(canal, { content: opcoes && opcoes.content, allowedMentions: (opcoes && opcoes.allowedMentions) || { parse: [] }, embeds: [embedFallback] }, prioridade);
  }
}
function textoMensagemGolem(m) {
  return (m.content || '') + JSON.stringify(m.components || []) +
    (m.embeds || []).map((e) => (e.title || '') + (e.description || '')).join(' ');
}
function mensagemTemMarcador(m, marcador) {
  // Token exato: GOLEM-CONTAINER:regras nao casa com ...:regras-e-mais
  const esc = marcador.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(esc + '(?![a-z0-9-])').test(textoMensagemGolem(m));
}
async function buscarContainerExistente(canal, marcador) {
  try {
    const msgs = await canal.messages.fetch({ limit: 100 });
    for (const m of msgs.values()) {
      if (m.author.id !== canal.client.user.id) continue;
      if (mensagemTemMarcador(m, marcador)) return m;
    }
  } catch (e) { console.error('[CONTAINER] busca #' + canal.name, e.message); }
  return null;
}
async function limparContainersAntigos(canal, marcador) {
  try {
    const msgs = await canal.messages.fetch({ limit: 100 });
    for (const m of msgs.values()) {
      if (m.author.id !== canal.client.user.id) continue;
      if (mensagemTemMarcador(m, marcador)) await m.delete().catch(() => {});
    }
  } catch (e) { console.error('[CONTAINER] limpeza #' + canal.name, e.message); }
}
const TEXTO_IMPULSOS = [
  '💎 **Cargo exclusivo 💎 Impulsionador** (cor rosa/roxa, destaque na lista)',
  '⚡ **4x XP** em toda mensagem — sobe de nivel voando no `ranking`',
  '💬 **Chat exclusivo** dos impulsionadores',
  '❤️ Nosso muito obrigado: cada impulso deixa o servidor mais bonito e com mais recursos pra todo mundo',
  '-# Dica: com **2 impulsos** o servidor sobe de nivel e libera ainda mais coisas. (O Discord nao conta pra gente quantos impulsos cada pessoa deu, mas a gente sabe quem ajuda 💎)',
];
function containerRegras(guild, banner, fotoUrl) {
  const chat = canalPorNome(guild, /chat-general|chat-geral/);
  const linhas = REGRAS_SERVIDOR.map((r) => r.replace(/^(\d+)\./, '**$1.**'));
  linhas.push('-# Castigos automaticos: 1a advertencia, 2a silencio de 10min, 3a silencio de 1h, 4a expulsao. Administracao: Pedrao_PH e Golem_Sinistro.');
  return montarContainer('📜 Regras do Servidor de Live', linhas,
    botoesCanais(guild, [['💬 Ir pro chat', chat, '💬']]), 'GOLEM-CONTAINER:regras', COR.regras, null, banner, fotoUrl || FOTO_TWITCH_FALLBACK, { textoGrande: true });
}
function containerBoasVindas(guild, banner, fotoUrl) {
  const musica = canalPorNome(guild, /pedir-musica/);
  const notif = canalPorNome(guild, /notifica/);
  const cortes = canalPorNome(guild, /corte/);
  const regras = canalPorNome(guild, /regras|boas-vindas/);
  const linhas = [
    'Servidor oficial das lives do **Golem_Sinistro** 🎮 Zoeira liberada, ofensa nao.',
    '🎵 **Musica:** pede no canal de musica com `tocar <nome>` ou `cola uma playlist de <artista>`. So quem pediu pula/pausa a propria musica.',
    '🔴 **Live:** ativa o sino no canal de notificacao pra saber quando a live comecar (Twitch e TikTok).',
    '✂️ **Cortes:** melhores momentos das lives no canal de cortes. 🎁 **Promocoes** de jogos todo dia as 10h.',
    '🤖 **Golem:** conversa chamando pelo nome, `regras`, `ranking`, `meme`, `promocoes`, `impulsos`...',
    '-# Chegou agora? Le as regras, se apresenta e bora pra call.',
  ];
  return montarContainer('👋 Bem-vindo(a) ao Servidor de Live!', linhas,
    botoesCanais(guild, [['📜 Regras', regras, '📜'], ['🎵 Pedir musica', musica, '🎵'], ['🔴 Notificacao de live', notif, '🔴'], ['✂️ Cortes', cortes, '✂️']]),
    'GOLEM-CONTAINER:boas-vindas', COR.boasVindas, null, banner, fotoUrl || FOTO_TWITCH_FALLBACK, { textoGrande: true });
}
function containerImpulsos(guild, banner, fotoUrl) {
  const chatImp = canalPorNome(guild, /chat-impulsionadores/);
  const linhas = TEXTO_IMPULSOS.slice();
  linhas.push('-# Impulsos atuais: **' + (guild.premiumSubscriptionCount || 0) + '** • Nivel do servidor: **' + (guild.premiumTier || 0) + '**');
  return montarContainer('💎 Impulsione o Servidor de Live!', linhas,
    botoesCanais(guild, [['💎 Chat dos impulsionadores', chatImp, '💎']]),
    'GOLEM-CONTAINER:impulsos', COR.impulsos, null, banner, fotoUrl || FOTO_TWITCH_FALLBACK, { textoGrande: true });
}
function containerAnuncios(guild, banner, fotoUrl) {
  const notif = canalPorNome(guild, /notifica/);
  const cortes = canalPorNome(guild, /corte/);
  const linhas = [
    '📣 Aqui saem os **avisos oficiais** do Servidor de Live: live comecando, novidade do servidor e do Golem.',
    '🔴 Ativa o **sino** no canal de notificacao pra nao perder nenhuma live do **Golem_Sinistro**.',
    '✂️ Perdeu a live? Os melhores momentos vao pro canal de cortes.',
    '-# Membros: **' + (guild.memberCount || '?') + '** • Impulsos: **' + (guild.premiumSubscriptionCount || 0) + '**',
  ];
  return montarContainer('📣 Anuncios do Servidor de Live', linhas,
    botoesCanais(guild, [['🔴 Notificacao de live', notif, '🔴'], ['✂️ Cortes', cortes, '✂️']]),
    'GOLEM-CONTAINER:anuncios', COR.anuncios, null, banner, fotoUrl || FOTO_TWITCH_FALLBACK, { textoGrande: true });
}
// Container de convites/recompensa no #anuncios (pedido do Pedro: banner
// bem elaborado, emoji, seta, sino, barra, clicavel com link). Valores
// espelham XP_POR_CONVITE/CARGOS_CONVITE (definidos mais abaixo).
function linhasContainerConvites(dados) {
  const fontes = (dados && dados.fontes) || {};
  const linkFonte = (f, emoji) => fontes[f] && fontes[f].url
    ? emoji + ' **' + f + ':** ' + fontes[f].url
    : emoji + ' **' + f + ':** chefe cria com `convites criar ' + f + '`';
  return [
    '📨 **Chama a galera pro Servidor de Live e ganha recompensa!** 🎮',
    '➡️ **1.** Clica em **➕ Criar meu convite** aqui embaixo e pega seu link pessoal.',
    '➡️ **2.** Manda o link pros amigos ➜ eles entram pelo seu convite.',
    '➡️ **3.** Amigo entrou e ficou? A recompensa cai pra voce na hora. ✅',
    '🎁 **+100 XP** por cada pessoa que entrar pelo seu convite pessoal.',
    '📨 **5 convites** ➜ cargo **📨 Recrutador 5**',
    '🚀 **10 convites** ➜ cargo **🚀 Recrutador 10**',
    '👑 **25 convites** ➜ cargo **👑 Recrutador 25** (destaque na lista!)',
    '▰▰▰▰▰ **5** ▱▱▱▱▱ **10** ▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱ **25** 👑',
    '🔗 **Links por rede** (o Golem conta de onde cada um veio):',
    linkFonte('twitch', '🟣') + ' • ' + linkFonte('tiktok', '🎵'),
    linkFonte('youtube', '▶️') + ' • ' + linkFonte('discord', '💬'),
    '🔔 Ativa o **sino** do canal de notificacao pra nao perder live nem novidade.',
    '-# Anti-farm: bot, autoconvite e entra-e-sai nao contam — se o convidado sair, o total baixa. Comandos: `convites`, `meus convites`, `convites fontes`.',
  ];
}
function containerConvites(guild, banner, fotoUrl, dados) {
  return montarContainer('📨 Convide a galera e ganhe recompensa!',
    linhasContainerConvites(dados),
    [
      { label: 'Criar meu convite', customId: 'conv:criar', emoji: '➕', style: 'Success' },
      { label: 'Links por fonte', customId: 'conv:fontes', emoji: '🔗', style: 'Primary' },
      { label: 'Meus convites', customId: 'conv:meus', emoji: '📨', style: 'Secondary' },
      { label: 'Ranking', customId: 'conv:ranking', emoji: '🏆', style: 'Secondary' },
      { label: 'Twitch do Golem', url: 'https://www.twitch.tv/golem_sinistro', emoji: '🔴' },
    ],
    'GOLEM-CONTAINER:convites', COR_GOLEM, null, banner,
    fotoUrl || FOTO_TWITCH_FALLBACK, { textoGrande: true });
}
// Guia bonito de um canal existente (banner tematico + regras do canal).
function containerGuiaCanal(guild, canal, banner, fotoUrl) {
  const guia = guiaDoCanal(canal.name, canal.parent && canal.parent.name, canal.topic);
  if (!guia) return null;
  const catDef = categoriaDef(guia.cat);
  const linhas = ['📂 Categoria: **' + (catDef ? catDef.nome : guia.cat) + '** • Canal: **#' +
    nomeLimpoCanal(canal.name) + '**'].concat(guia.linhas);
  linhas.push('-# Guia fixado pelo Golem: le antes de postar e bora participar. 🔴');
  const botoes = botoesCanais(guild, (guia.botoes || []).map(([label, padrao, emoji]) =>
    [label, canalPorNome(guild, new RegExp(padrao)), emoji]));
  return montarContainer(guia.titulo, linhas, botoes, guia.marcador, COR_GOLEM,
    null, banner, fotoUrl || FOTO_TWITCH_FALLBACK, { textoGrande: true });
}
async function garantirImpulsos(guild) {
  return comTravaCriacao(() => garantirImpulsosInterno(guild));
}
async function garantirImpulsosInterno(guild) {
  // Somente consulta (pedido do Pedro): nunca cria canal/cargo nem mexe em
  // permissoes. Estrutura ja esta organizada; so reaproveita o que existe.
  const feito = [];
  await snapshotGuild(guild);
  const cargo = guild.roles.cache.find((r) => /impulsionador/.test(nomeLimpoCanal(r.name))) || null;
  const canalImpulsos = acharCanalGerenciado(guild, 'impulsos') || canalPorNome(guild, /impulsos/) || null;
  const chatImp = acharCanalGerenciado(guild, 'chat-impulsionadores') || null;
  if (canalImpulsos) registrarCanal('impulsos', canalImpulsos.id);
  if (chatImp) registrarCanal('chat-impulsionadores', chatImp.id);
  return { cargo, canalImpulsos, chatImp, feito };
}
async function sincronizarImpulsionadores(guild) {
  const { cargo } = await garantirImpulsos(guild);
  if (!cargo) return;
  let membros;
  try { membros = await guild.members.fetch(); } catch (e) { membros = guild.members.cache; }
  for (const membro of membros.values()) {
    if (membro.user.bot) continue;
    const tem = membro.roles.cache.has(cargo.id);
    const acao = acaoCargoImpulsionador(membro, membro, tem);
    if (acao === 'adicionar') await membro.roles.add(cargo).catch(() => {});
    else if (acao === 'remover') await membro.roles.remove(cargo).catch(() => {});
  }
}
// v76: #comandos-do-golem na EQUIPE, privado pra chefes (cargo Chefe/
// Moderacao + Pedro + dono + bot). Saiu da categoria MUSICA (pedido Pedro).
async function privatizarComandosGolem(guild) {
  const canal = acharCanalGerenciado(guild, 'comandos-do-golem');
  if (!canal) return;
  try {
    const cargos = [];
    for (const nomeCargo of ['chefe', 'moderacao']) {
      const r = guild.roles.cache.find((x) => nomeLimpoCanal(x.name).includes(nomeCargo));
      if (r) cargos.push(r.id);
    }
    const plano = planoPermissoesPrivado('equipe',
      { everyone: guild.roles.everyone.id, bot: client.user && client.user.id, cargos });
    for (const id of await idsControlePrivado(guild)) {
      if (!plano.some((o) => o.id === id)) plano.push({ id, tipoAlvo: 'membro', allow: ['ViewChannel'], deny: [] });
    }
    await canal.permissionOverwrites.set(overwritesDoPlano(plano),
      'Comandos do Golem: privado da equipe');
  } catch (e) { console.error('[EQUIPE] privatizar comandos-do-golem:', e.message); }
}
async function postarContainers(guild, opcoes) {
  // Refresh visual somente: nao cria/move/renomeia canal, categoria ou cargo.
  // incremental=true (boot, regra do Pedro): so adiciona o que NAO existe
  // ainda; container ja postado fica intacto (sem apagar/repostar/editar/pinar).
  // Sem incremental (organizar manual): forca refresh completo.
  const incremental = !!(opcoes && opcoes.incremental);
  const feito = [];
  const fotoTwitch = await obterFotoGolemSinistro().catch(() => FOTO_TWITCH_FALLBACK);
  // Fallback embed mostra o BANNER (foto de fundo + texto), nao a foto
  // grandona separada: enviarContainer anexa o bannerArquivo.
  const embedFoto = (titulo, desc) => embedSimples(COR_GOLEM, titulo, desc);
  const regras = canalPorNome(guild, /regras|boas-vindas/);
  if (regras) {
    const temBV = incremental && await buscarContainerExistente(regras, 'GOLEM-CONTAINER:boas-vindas');
    const temRegras = incremental && await buscarContainerExistente(regras, 'GOLEM-CONTAINER:regras');
    if (!incremental) {
      await limparContainersAntigos(regras, 'GOLEM-CONTAINER:regras');
      await limparContainersAntigos(regras, 'GOLEM-CONTAINER:boas-vindas');
    }
    if (!temBV) {
      const bannerBV = await garantirBanner('boas-vindas');
      const msgBV = await enviarContainer(regras, containerBoasVindas(guild, bannerBV, fotoTwitch),
        embedFoto('👋 Bem-vindo(a) ao Servidor de Live!', 'GOLEM-CONTAINER:boas-vindas\nServidor oficial das lives do **Golem_Sinistro** 🎮'), bannerBV);
      if (incremental && msgBV && msgBV.pin) await msgBV.pin().catch(() => {});
      feito.push('Container de boas-vindas em #' + regras.name);
    }
    if (!temRegras) {
      const bannerRegras = await garantirBanner('regras');
      const msg = await enviarContainer(regras, containerRegras(guild, bannerRegras, fotoTwitch),
        embedFoto('📜 Regras do servidor', 'GOLEM-CONTAINER:regras\n' + REGRAS_SERVIDOR.join('\n')), bannerRegras);
      if (msg && msg.pin) await msg.pin().catch(() => {});
      feito.push('Container de regras em #' + regras.name);
    }
  }
  const anuncios = canalPorNome(guild, /^anuncios$|anuncios/);
  if (anuncios) {
    if (!(incremental && await buscarContainerExistente(anuncios, 'GOLEM-CONTAINER:anuncios'))) {
      if (!incremental) await limparContainersAntigos(anuncios, 'GOLEM-CONTAINER:anuncios');
      const bannerAn = await garantirBanner('anuncios');
      const msgAn = await enviarContainer(anuncios, containerAnuncios(guild, bannerAn, fotoTwitch),
        embedFoto('📣 Anuncios do Servidor de Live', 'GOLEM-CONTAINER:anuncios\nAvisos oficiais das lives do **Golem_Sinistro** 🎮'), bannerAn);
      if (incremental && msgAn && msgAn.pin) await msgAn.pin().catch(() => {});
      feito.push('Container de anuncios em #' + anuncios.name);
    }
    // Convites/recompensa no mesmo #anuncios: boot incremental so posta se
    // faltar; organizar manual apaga o antigo e reposta atualizado.
    // enviarContainer e silencioso (sem notificacao pra galera).
    if (!(incremental && await buscarContainerExistente(anuncios, 'GOLEM-CONTAINER:convites'))) {
      if (!incremental) await limparContainersAntigos(anuncios, 'GOLEM-CONTAINER:convites');
      const bannerConv = await garantirBanner('convites');
      const dadosConv = typeof convitesDados !== 'undefined' ? convitesDados : null;
      const msgConv = await enviarContainer(anuncios,
        containerConvites(guild, bannerConv, fotoTwitch, dadosConv),
        embedFoto('📨 Convide a galera e ganhe recompensa!',
          'GOLEM-CONTAINER:convites\n➡️ Cria seu convite, chama os amigos e ganha **+100 XP** por pessoa, cargo com **5 / 10 / 25** convites. Comandos: `convites`, `meus convites`.'),
        bannerConv);
      if (msgConv && msgConv.pin) await msgConv.pin().catch(() => {});
      feito.push('Container de convites em #' + anuncios.name);
    }
  }
  const impulsos = canalPorNome(guild, /impulsos/);
  if (impulsos && !(incremental && await buscarContainerExistente(impulsos, 'GOLEM-CONTAINER:impulsos'))) {
    if (!incremental) await limparContainersAntigos(impulsos, 'GOLEM-CONTAINER:impulsos');
    const bannerImp = await garantirBanner('impulsos');
    const msgImp = await enviarContainer(impulsos, containerImpulsos(guild, bannerImp, fotoTwitch),
      embedFoto('💎 Impulsione o Servidor de Live!', 'GOLEM-CONTAINER:impulsos\n' + TEXTO_IMPULSOS.join('\n')), bannerImp);
    if (incremental && msgImp && msgImp.pin) await msgImp.pin().catch(() => {});
    feito.push('Container de impulsos em #' + impulsos.name);
  }
  // Guia bonito em TODO canal de texto que ja existe (prints do Pedro:
  // palavrao, apresente-se, conteudo, palworld, download, pra-live...),
  // separado por categoria. Somente consulta: canal que nao existe nao e
  // criado, nenhum canal e movido/renomeado. Guia antigo (mesmo marcador)
  // sai e o novo entra fixado. Erro num canal nao para os outros.
  const todos = [...guild.channels.cache.values()];
  const plano = planoGuiasCanais(todos.map((c) => ({
    id: c.id, name: c.name, type: c.type, topic: c.topic,
    parentName: c.parent ? c.parent.name : null,
    parentPosition: c.parent ? c.parent.position : 0, position: c.position,
  })));
  for (const item of plano) {
    const canal = guild.channels.cache.get(item.id);
    if (!canal) continue;
    try {
      const guia = guiaDoCanal(canal.name, canal.parent && canal.parent.name, canal.topic);
      if (!guia) continue;
      if (incremental && await buscarContainerExistente(canal, guia.marcador)) continue;
      const banner = await garantirBanner(guia.slug, { texto: guia.banner });
      if (!incremental) {
        await limparContainersAntigos(canal, guia.marcador);
        // informacoes tinha o container de boas-vindas duplicado: limpa tambem
        if (guia.slug === 'informacoes') await limparContainersAntigos(canal, 'GOLEM-CONTAINER:boas-vindas');
      }
      const container = containerGuiaCanal(guild, canal, banner, fotoTwitch);
      if (!container) continue;
      const msg = await enviarContainer(canal, container,
        embedFoto(guia.titulo, guia.marcador + '\n' + guia.linhas.join('\n')), banner);
      if (msg && msg.pin) await msg.pin().catch(() => {});
      feito.push('Guia ' + guia.emoji + ' em #' + canal.name);
    } catch (e) {
      console.error('[GUIA] #' + canal.name, e.message);
      feito.push('⚠️ Guia em #' + canal.name + ': ' + e.message);
    }
  }
  return feito;
}
// v73: cargos bonitos (cor/destaque/nome com emoji). NUNCA mexe em permissoes.
async function garantirCargosBonitos(guild) {
  const feito = [];
  await snapshotGuild(guild); // v75: nao criar cargo que ja existe
  const existentes = [...guild.roles.cache.values()].map((r) => ({ name: r.name, color: r.color, hoist: r.hoist }));
  for (const item of planoCargos(existentes)) {
    try {
      if (item.acao === 'criar') {
        const cargo = await guild.roles.create({ name: item.nome, color: item.cor, hoist: item.hoist }).catch(() => null);
        if (cargo) feito.push('Cargo ' + item.nome);
      } else if (item.acao === 'atualizar') {
        const cargo = guild.roles.cache.find((r) => r.name === item.atualNome);
        if (cargo && cargo.editable) {
          await cargo.edit({ name: item.nome, color: item.cor, hoist: item.hoist });
          feito.push('Cargo enfeitado: ' + item.nome);
        }
      }
    } catch (e) { console.error('[CARGOS]', item.nome, e.message); }
  }
  return feito;
}
// Cria/ajusta os cargos de destaque dos chefes e entrega pra pessoa certa.
// Idempotente, nunca mexe em permissoes. Posicao alta (logo abaixo do bot)
// pra cor azul/vermelha vencer o amarelo do cargo Chefe.
async function garantirDestaquesChefes(guild) {
  const feito = [];
  if (!guild || !guild.roles) return feito;
  await snapshotGuild(guild);
  let membros = guild.members.cache;
  try { membros = await guild.members.fetch(); } catch (e) {}
  const lista = [...membros.values()];
  const dados = lista.map((m) => ({ id: m.id, username: m.user && m.user.username,
    globalName: m.user && m.user.globalName, displayName: m.displayName,
    bot: !!(m.user && m.user.bot) }));
  const cargos = {};
  // Se o Discord recusar o degrade (sem impulso/suporte), nao fica tentando
  // de novo a cada chamada neste processo: fica na cor solida primaria.
  if (!garantirDestaquesChefes._semDegrade) garantirDestaquesChefes._semDegrade = new Set();
  const semDegrade = garantirDestaquesChefes._semDegrade;
  for (const item of planoDestaquesChefes(dados, guild.ownerId)) {
    try {
      let cargo = [...guild.roles.cache.values()].find((r) =>
        nomeLimpoCanal(r.name) === nomeLimpoCanal(item.nome));
      const cores = coresDegradeDestaque(item);
      const chaveFalha = (guild.id || 'guild') + ':' + item.chave;
      const podeDegrade = !!cores && !semDegrade.has(chaveFalha);
      if (!cargo) {
        const base = { name: item.nome, hoist: item.hoist,
          reason: 'Destaque dos chefes (degrade azul Pedrao, degrade vermelho Golem Sinistro)' };
        if (podeDegrade) {
          try {
            cargo = await guild.roles.create({ ...base, colors: cores });
            if (!cargoTemDegrade(cargo, item)) semDegrade.add(chaveFalha);
          } catch (e) {
            semDegrade.add(chaveFalha);
            console.error('[DESTAQUE] degrade recusado, cor solida:', item.nome, e.message);
            cargo = null;
          }
        }
        if (!cargo) {
          cargo = await guild.roles.create({ ...base, color: item.cor }).catch(() => null);
        }
        if (cargo) feito.push('Cargo ' + item.nome);
      } else if (cargo.editable &&
          (cargo.name !== item.nome || cargo.color !== item.cor || !!cargo.hoist !== item.hoist ||
           (podeDegrade && !cargoTemDegrade(cargo, item)))) {
        let ajustado = false;
        if (podeDegrade) {
          try {
            cargo = await cargo.edit({ name: item.nome, colors: cores, hoist: item.hoist }) || cargo;
            if (!cargoTemDegrade(cargo, item)) semDegrade.add(chaveFalha);
            ajustado = true;
          } catch (e) {
            semDegrade.add(chaveFalha);
            console.error('[DESTAQUE] degrade recusado, cor solida:', item.nome, e.message);
          }
        }
        if (!ajustado &&
            (cargo.name !== item.nome || cargo.color !== item.cor || !!cargo.hoist !== item.hoist)) {
          cargo = await cargo.edit({ name: item.nome, color: item.cor, hoist: item.hoist }) || cargo;
          ajustado = true;
        }
        if (ajustado) feito.push('Cargo destaque ajustado: ' + item.nome);
      }
      if (!cargo) continue;
      cargos[item.chave] = cargo;
      const membro = item.membroId ? lista.find((m) => m.id === item.membroId) : null;
      if (membro && membro.roles && !membro.roles.cache.has(cargo.id)) {
        await membro.roles.add(cargo, 'Destaque dos chefes').catch(() => {});
        feito.push(item.nome + ' -> ' + (membro.displayName || membro.user.username));
      }
    } catch (e) { console.error('[DESTAQUE]', item.nome, e.message); }
  }
  // Posicao: Pedrao logo abaixo do cargo do bot, Golem Sinistro em seguida.
  try {
    const meuCargo = guild.members.me && guild.members.me.roles &&
      guild.members.me.roles.highest;
    const topo = meuCargo ? meuCargo.position : 0;
    const ordem = [cargos.pedrao, cargos['golem-sinistro']].filter(Boolean);
    if (topo > ordem.length && guild.roles.setPositions) {
      await guild.roles.setPositions(ordem.map((cargo, i) =>
        ({ role: cargo.id, position: topo - 1 - i })));
    }
  } catch (e) { console.error('[DESTAQUE] posicao:', e.message); }
  return feito;
}
async function aplicarCargoNivel(member, nivel) {
  if (!member || !member.guild) return null;
  const plano = planoCargoNivel(nivel, [...member.roles.cache.values()].map((r) => r.name));
  for (const nome of plano.tirar) {
    const cargo = member.roles.cache.find((r) => nomeLimpoCanal(r.name) === nomeLimpoCanal(nome));
    if (cargo) await member.roles.remove(cargo).catch(() => {});
  }
  if (plano.dar) {
    let cargo = member.guild.roles.cache.find((r) => nomeLimpoCanal(r.name) === nomeLimpoCanal(plano.dar));
    if (!cargo) {
      const def = CARGOS_NIVEL_V73.find((c) => c.nome === plano.dar);
      cargo = await member.guild.roles.create({ name: def.nome, color: def.cor, hoist: def.hoist }).catch(() => null);
    }
    if (cargo) { await member.roles.add(cargo).catch(() => {}); return plano.dar; }
  }
  return null;
}
async function sincronizarCargosNivel(guild) {
  // Sem reorganizar: nao cria/edita cargos bonitos, so aplica nivel existente.
  let membros;
  try { membros = await guild.members.fetch(); } catch (e) { membros = guild.members.cache; }
  for (const [id, dados] of Object.entries(xpDados)) {
    const membro = membros.get(id);
    if (membro && !membro.user.bot) await aplicarCargoNivel(membro, nivelDe(dados.xp)).catch(() => {});
  }
}
// Organizar/embelezar NAO reorganiza mais (pedido do Pedro): a estrutura ja
// esta pronta. So atualiza fotos, containers vermelhos com foto grande do
// Golem_Sinistro e o status no canal que ja existe. Nunca move, renomeia,
// cria ou apaga canal/categoria/cargo.
async function atualizarVisualGuild(guild, opcoes) {
  const incremental = !!(opcoes && opcoes.incremental);
  const feito = [];
  feito.push(...await postarContainers(guild, { incremental }));
  const status = await atualizarCanalStatus(guild, true, { incremental }).catch(() => false);
  feito.push(status ? 'Status da galera ' + (incremental ? 'conferido (existente nao mexe)' : 'atualizado')
    : 'Status: canal nao existe, nao criei nada');
  feito.push(...await aplicarAvatarBot({ incremental }).catch((e) => ['⚠️ Foto: ' + e.message]));
  return feito;
}
// Boot (regra do Pedro): so completa o que falta. O que ja foi adicionado
// nunca e reatualizado na reinicializacao. Manual 'organizar' forca tudo.
let completandoVisualFaltante = false;
async function completarVisualFaltante() {
  if (!instanciaAtiva || completandoVisualFaltante) return;
  completandoVisualFaltante = true;
  try {
    for (const guild of client.guilds.cache.values()) {
      const feito = await atualizarVisualGuild(guild, { incremental: true }).catch((e) => {
        console.error('[VISUAL-FALTANTE]', e.message); return [];
      });
      console.log('[VISUAL-FALTANTE] ' + guild.name + ': ' +
        (feito.length ? feito.join(' · ') : 'nada faltando'));
    }
  } finally { completandoVisualFaltante = false; }
}
function agendarCompletarVisualFaltante() {
  const t = setTimeout(() => { completarVisualFaltante(); }, 3000);
  if (t.unref) t.unref();
}
async function atualizarVisualServidor(message) { return atualizarVisualGuild(message.guild); }
// Boot incremental (Pedro, 2026-12-22): reiniciar so adiciona o que nao
// existe ainda; nunca reatualiza o ja adicionado. 'organizar servidor'
// manual forca refresh completo e 'trocar foto' troca o avatar.
async function embelezarCanais(message) { return atualizarVisualServidor(message); }
async function organizarServidor(message) { return atualizarVisualServidor(message); }

// Avatar do bot = foto EDITADA do Golem_Sinistro. So o perfil do bot:
// icone/banner/splash do servidor NAO sao tocados (pedido do Pedro).
// Marcador com hash evita trocar avatar a toa (limite do Discord);
// forcar=true (comando trocar foto) troca mesmo assim.
async function aplicarAvatarBot(deps) {
  const d = deps || {};
  const marcaPath = d.marcaPath || path.join(__dirname, 'foto-golem-aplicada.txt');
  let jaAplicada = '';
  try { jaAplicada = fs.readFileSync(marcaPath, 'utf8').trim(); } catch (e) {}
  if (d.incremental && !d.forcar && jaAplicada) {
    return ['📸 Avatar do bot ja aplicado, nao mexi'];
  }
  const avatar = d.gerar ? await d.gerar() : await gerarAvatarGolem(d);
  const hash = 'avatar-editado:' +
    crypto.createHash('sha256').update(avatar.buffer).digest('hex');
  if (!d.forcar && jaAplicada === hash) {
    return ['📸 Avatar do bot ja estava com a foto editada do Golem_Sinistro'];
  }
  const setAvatar = d.setAvatar || ((buf) => client.user.setAvatar(buf));
  try {
    await setAvatar(avatar.buffer);
  } catch (e) {
    // Nao grava marcador: tenta de novo no proximo visual/comando.
    return ['⚠️ Avatar do bot nao deu (limite do Discord?): ' + e.message];
  }
  try { fs.writeFileSync(marcaPath, hash); } catch (e) {}
  return ['📸 Avatar do bot = foto editada do Golem_Sinistro (Twitch, anel vermelho)' +
    (avatar.editada ? '' : ' — edicao falhou, foi a foto original')];
}
// v74c: COMANDO MESTRE do Pedro — `organizar servidor` (e `embelezar`)
// aplica TUDO que a gente construiu, num comando so, passo a passo com
// progresso editado na mesma mensagem. Passo que falha nao para os outros.
async function organizarTudo(message, progresso) {
  // Ja organizado: so refresh de foto/containers/status (sem reorganizar).
  const guild = message.guild;
  const passos = [];
  const definicoes = [
    ['Containers vermelhos com foto grande do Golem_Sinistro', async () => {
      const feitos = await postarContainers(guild);
      return feitos.length ? feitos.join(', ') : 'nenhum canal de container encontrado';
    }],
    ['Status da galera (canal existente)', async () =>
      (await atualizarCanalStatus(guild, true)) ? 'canal 📡 atualizado' : 'canal nao existe, nao criei nada'],
    ['Foto editada do Golem_Sinistro (so avatar do bot)', async () =>
      (await aplicarAvatarBot()).join(' · ')],
  ];
  for (let i = 0; i < definicoes.length; i++) {
    const [nome, fn] = definicoes[i];
    if (progresso) await progresso.edit('🔴 Atualizando fotos e containers (' + (i + 1) + '/' + definicoes.length + '): **' + nome + '**...' +
      (passos.length ? '\n' + resumirPassosOrganizar(passos) : '')).catch(() => {});
    try { passos.push({ nome, ok: true, detalhe: await fn() }); }
    catch (e) { console.error('[ORGANIZAR]', nome, e.message); passos.push({ nome, ok: false, detalhe: e.message }); }
  }
  return passos;
}

// Retorna true se a mensagem quebrou regra e ja foi tratada.
async function fiscalizar(message) {
  if (ehChefe(message)) return false;
  const texto = message.content || '';
  const norm = normTxt(texto);
  let regra = null;
  let motivo = null;
  // Regra 2: convite de outro servidor / autopromocao
  if (/(discord\.gg\/|discord\.com\/invite\/|t\.me\/)/i.test(texto) ||
      /(se inscreve|meu canal|segue la|entra no meu servidor)/.test(norm) && /https?:\/\//.test(texto)) {
    regra = 2; motivo = 'nada de spam nem autopromocao sem autorizacao';
  }
  // Regra 5/2: marcar todo mundo
  else if (/@(everyone|here)\b/.test(texto)) {
    regra = 5; motivo = 'nada de marcar todo mundo pra floodar o servidor';
  }
  // Regra 11: dado pessoal (CPF/telefone)
  else if (/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/.test(texto) || /\(\d{2}\)\s?9?\d{4}-?\d{4}/.test(texto)) {
    regra = 11; motivo = 'nada de compartilhar dados pessoais no chat';
  }
  // Regra 2/5: flood (5 mensagens em 5 segundos)
  if (!regra) {
    const agora = Date.now();
    const lista = (ritmoMensagens.get(message.author.id) || []).filter((t) => agora - t < 5000);
    lista.push(agora);
    ritmoMensagens.set(message.author.id, lista);
    if (lista.length >= 5) {
      regra = 2; motivo = 'nada de flood/spam no chat';
      ritmoMensagens.set(message.author.id, []);
    }
  }
  if (!regra) return false;
  try { await message.delete(); } catch (e) { /* sem permissao, segue */ }
  await aplicarAdvertencia(message, regra, motivo);
  return true;
}


// --- Cortes do Cortador Automatico: posta os mp4 novos no canal de cortes ---
const PASTA_CORTES = 'C:\\Users\\lospr\\Videos\\Cortador Automatico\\saida\\cortes';
const CORTES_POSTADOS = path.join(__dirname, 'cortes-postados.json');

function listarCortesNovos() {
  if (!fs.existsSync(PASTA_CORTES)) return [];
  let postados = [];
  try { postados = JSON.parse(fs.readFileSync(CORTES_POSTADOS, 'utf8')); } catch (e) { postados = []; }
  const achados = [];
  for (const sub of fs.readdirSync(PASTA_CORTES)) {
    const dir = path.join(PASTA_CORTES, sub);
    let stat;
    try { stat = fs.statSync(dir); } catch (e) { continue; }
    if (!stat.isDirectory()) continue;
    for (const arq of fs.readdirSync(dir)) {
      if (!arq.toLowerCase().endsWith('.mp4')) continue;
      const full = path.join(dir, arq);
      if (!postados.includes(full)) achados.push(full);
    }
  }
  return achados.sort();
}

function comprimirSePreciso(arquivo) {
  return new Promise((resolve) => {
    const limite = 24 * 1024 * 1024;
    let tamanho = 0;
    try { tamanho = fs.statSync(arquivo).size; } catch (e) { return resolve(arquivo); }
    if (tamanho <= limite) return resolve(arquivo);
    const saida = arquivo.replace(/\.mp4$/i, '-discord.mp4');
    const proc = spawn('ffmpeg', ['-y', '-i', arquivo, '-vf', 'scale=720:-2', '-c:v', 'libx264', '-crf', '30', '-preset', 'veryfast', '-c:a', 'aac', '-b:a', '96k', saida], { stdio: 'ignore', windowsHide: true });
    proc.on('error', () => resolve(arquivo));
    proc.on('close', (code) => resolve(code === 0 && fs.existsSync(saida) ? saida : arquivo));
  });
}

async function postarCortes(message) {
  const canal = message.guild.channels.cache.find((c) => c.isTextBased && c.isTextBased() && /corte/i.test(c.name)) || message.channel;
  const novos = listarCortesNovos();
  if (!novos.length) return message.reply('Nao achei corte novo pra postar, senhor. Gera la no Cortador Automatico que eu posto.');
  const status = await message.reply('Achei ' + novos.length + ' corte(s) novo(s). Postando no #' + canal.name + ', segura ai...');
  let postados = [];
  try { postados = JSON.parse(fs.readFileSync(CORTES_POSTADOS, 'utf8')); } catch (e) { postados = []; }
  let ok = 0;
  for (const arquivo of novos) {
    const titulo = path.basename(arquivo, '.mp4')
      .replace(/^clipe-\d+-nota\d+-/i, '').replace(/-/g, ' ');
    try {
      const enviar = await comprimirSePreciso(arquivo);
      await canal.send({ content: '✂️ **' + titulo + '**', files: [enviar] });
      postados.push(arquivo);
      fs.writeFileSync(CORTES_POSTADOS, JSON.stringify(postados));
      ok++;
    } catch (e) {
      console.error('[cortes] falhou', arquivo, e && e.message);
    }
  }
  agendarSyncEstado();
  return status.edit(ok
    ? 'Postei ' + ok + ' corte(s) no #' + canal.name + ', senhor. ✂️'
    : 'Nao consegui postar os cortes (confere se o arquivo nao passou do limite do Discord).');
}


// ===== v83: #pedir-musica limpo — comando/link some depois de executar =====
// Qualquer pessoa mandou comando ou link de musica no #pedir-musica, o
// bot executa e apaga a escrita do comando pra nao acumular no servidor.
// NUNCA apaga o painel "Tocando agora" nem mensagem do proprio bot
// (painel/aviso necessario), nem conversa comum, nem outro canal.
// Sem permissao de apagar: erro silencioso, segue o jogo.
// [v83-apagar-comando-inicio]
function ehComandoOuLinkPedirMusica(message, botId) {
  if (!message || !message.channel || !ehCanalPedirMusicaNome(message.channel.name || '')) return false;
  if (!message.author || message.author.bot) return false; // bot/painel nunca
  if (botId && message.author.id === botId) return false;
  if (typeof painelMsgIds !== 'undefined' && painelMsgIds.has(message.id)) return false;
  if (typeof ehMensagemPainel === 'function' && ehMensagemPainel(message)) return false;
  let content = String(message.content || '').trim().replace(/^!/, '');
  content = content.replace(/<@!?\d+>/g, '').trim();
  content = content.replace(/^(eai|eae|oi|ola|fala|opa|hey|salve)?[, ]*golem[, ]*/i, '');
  if (message.attachments && message.attachments.size) return true; // print de musica
  if (!content) return false;
  if (extrairLinkMusica(content)) return true; // link colado
  const primeira = content.split(/\s+/)[0];
  if (typeof matchCommand === 'function' && matchCommand(primeira)) return true;
  // Comandos escritos que nao estao nos aliases:
  const norm = content.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return /^(ajuda|organizar|limpa|limpar|enquete|convites|meus convites|cola|quero uma playlist|procura|adiciona|adicionar|da preferencia|tira|tirar|remove|remover|ver a playlist|mostra a playlist|o que ta tocando|qual.*tocando|quem ta online|reiniciar)\b/.test(norm);
}
async function apagarComandoPedirMusica(message, botId) {
  if (!ehComandoOuLinkPedirMusica(message, botId)) return false;
  if (message.deletable === false) return false; // sem permissao: calado
  try { await message.delete(); return true; }
  catch (e) { return false; } // sem permissao/ ja apagada: silencioso
}
// [v83-apagar-comando-fim]


// Recado musical (v88): pessoa entra no voz -> toca o recado guardado.
client.on('voiceStateUpdate', async (antes, depois) => {
  try {
    if (!instanciaAtiva || !depois || !depois.channelId) return;
    if (antes && antes.channelId === depois.channelId) return;
    if (!extraLigado('recadoMusical')) return;
    const uid = depois.id || (depois.member && depois.member.id);
    if (!uid || (depois.member && depois.member.user && depois.member.user.bot)) return;
    const meus = recadosDados.recados.filter((r) => r.paraId === String(uid));
    if (!meus.length) return;
    recadosDados = normalizarRecados({ recados:
      recadosDados.recados.filter((r) => r.paraId !== String(uid)) });
    persistirRecados();
    const guild = depois.guild;
    const session = guild && sessions.get(guild.id);
    if (!guild || !session || session.voiceChannelId !== depois.channelId) return;
    for (const recado of meus.slice(0, 3)) {
      const tracks = await resolveTracks(recado.pedido);
      const entrou = enfileirarExtras(session, guild, tracks.slice(0, 1),
        recado.deId || uid, recado.deNome || 'Recado', false);
      const canal = canalTextoExtras(session, guild);
      if (canal && entrou.length) {
        enviarComPrioridade(canal, '💌 **Recado musical de ' + recado.deNome +
          ' para <@' + uid + '>:** tocando **' + entrou[0].title + '**!',
          'importante').catch(() => {});
      }
    }
  } catch (e) { console.error('[RECADO]', e.message); }
});

client.on('messageCreate', async (message) => {
  // v69: ignora TODAS as mensagens do proprio bot e qualquer coisa no
  // #golem-controle (heartbeat/estado nao geram XP, organizacao nem sync)
  if (message.author.id === client.user.id) {
    // Aviso de pin (type 6): apaga calado. Era ele que apagava o painel:
    // painel criado -> pin -> aviso de pin entrava aqui como "mensagem nova
    // do bot" e deletava a anterior (o painel). Vigia recriava em 1min,
    // pinava de novo e o ciclo spammava notificacao no #pedir-musica.
    if (message.type === 6) { message.delete().catch(() => {}); return; }
    if (/pedir|musica/.test(normTxt(message.channel.name || '')) && !ehMensagemPainel(message)) {
      const anterior = ultimaMsgBot.get(message.channel.id);
      if (anterior && anterior.id !== message.id &&
          !painelMsgIds.has(anterior.id) && !ehMensagemPainel(anterior)) {
        anterior.delete().catch(() => {});
      }
      ultimaMsgBot.set(message.channel.id, message);
    }
    return;
  }
  if (nomeLimpoCanal(message.channel.name || '') === 'golem-controle') return;
  if (message.author.bot || !message.guild) return;
  if (!instanciaAtiva) return; // v67: PC reserva nao processa nada
  // Vigia (ordem do Pedro, 2026-12-24): dono do servidor mandou mensagem
  // em canal publico -> avisa o Pedrao_PH por DM. Nao le DM privada de
  // ninguem, nao responde por ninguem. Trava anti-spam de 5 min.
  try {
    if (message.guild.ownerId === message.author.id &&
        normTxt(message.author.username) !== 'pedrao ph' &&
        Date.now() - (global.__ultimoAvisoDono || 0) > 5 * 60 * 1000) {
      global.__ultimoAvisoDono = Date.now();
      const pedrao = [...message.guild.members.cache.values()].find((m) =>
        ['pedrao ph'].includes(normTxt(m.user.username)) ||
        ['pedrao ph'].includes(normTxt(m.displayName || '')));
      if (pedrao) {
        const trecho = String(message.content || '').slice(0, 200);
        pedrao.send('🔔 O dono mandou mensagem no #' + message.channel.name +
          (trecho ? ': "' + trecho + '"' : ' (sem texto)')).catch(() => {});
      }
    }
  } catch (e) {}
  try { registrarXp(message); } catch (e) {}
  try { if (typeof extrasMensagem === 'function') extrasMensagem(message); } catch (e) {}

  // v88 importar lista por link (texto): "importa essa playlist pra minha lista <link>"
  if (/importa/i.test(message.content || '') && /playlist|lista/i.test(message.content || '')) {
    const mUrl = String(message.content || '').match(/https?:\/\/\S+/);
    if (mUrl && extraLigado('importarLista')) {
      try {
        const sImp = await ensureSession(message);
        if (sImp) {
          await executarExtrasVoz(sImp, message.guild, message.author.id,
            message.author.username, false, false,
            { acao: 'importarLista', pedido: mUrl[0] },
            (t) => { message.reply(t).catch(() => {}); });
          return;
        }
      } catch (e) { console.error('[IMPORTAR]', e.message); }
    }
  }
  // v88 pedido por foto: print no #pedir-musica ou chamando o Golem
  if (message.attachments && message.attachments.size &&
      await tratarPedidoFoto(message).catch(() => false)) return;

  // Sem organizador automatico (pedido do Pedro): mensagem fica onde foi
  // postada. Nada de mover/apagar por assunto/canal.
  if (await fiscalizar(message).catch(() => false)) return;
  let content = message.content.trim().replace(/^!/, '');
  const mentioned = message.mentions && message.mentions.has(client.user.id);
  if (mentioned) content = content.replace(/<@!?\d+>/g, '').trim();
  // Aceita chamar pelo nome: "golem toca ..." ou "golem, qual a boa?"
  // Aceita "golem ...", "eai golem ...", "oi golem", "fala golem" etc.
  const calledByName = /^(eai|eae|oi|ola|fala|opa|hey|salve)?[, ]*golem\b/i.test(content);
  if (calledByName) content = content.replace(/^(eai|eae|oi|ola|fala|opa|hey|salve)?[, ]*golem[, ]*/i, '');
  const firstSpace = content.indexOf(' ');
  const firstWord = firstSpace === -1 ? content : content.slice(0, firstSpace);
  let rest = firstSpace === -1 ? '' : content.slice(firstSpace + 1).trim();
  let cmd = matchCommand(firstWord);
  let linkSemComando = null;
  const lower = content.toLowerCase();
  const session = sessions.get(message.guild.id);
  let apagarComandoDepois = false; // v83: #pedir-musica limpo (finally abaixo)

  try {
    // Apagar as proprias mensagens quando pedirem:
    // "apaga isso", "apaga sua mensagem", "apaga suas ultimas 5 mensagens"
    const norm = content.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    // Link colado sem a palavra "tocar" (pedido do senhor): so no canal de
    // pedir musica, so link de YouTube/YouTube Music/Spotify, e sem atropelar
    // comando de verdade (fila/parar/apagar/... continuam mandando).
    if (ehCanalPedirMusicaNome(message.channel.name) && cmd !== 'tocar' &&
        !cmd && !/\b(apaga|apagar|deleta|deletar|remove|remover|tira|tirar|limpa|limpar)\b/.test(norm)) {
      linkSemComando = extrairLinkMusica(content);
      if (linkSemComando) { cmd = 'tocar'; rest = linkSemComando.url; }
    }
    // v83: comando/link no #pedir-musica apaga depois de executar
    // (finally do try, com folga pra resposta sair antes de apagar).
    apagarComandoDepois = ehComandoOuLinkPedirMusica(message, client.user.id);

    // "o que ta tocando?" e pergunta, nao pedido de musica
    if (/(o ?que|qual|que musica|ta tocando|esta tocando|tocando agora|tocando ai)/.test(norm) && /(tocando|agora)/.test(norm) && !/^(tocar|toca|play|bota|coloca)\b/.test(norm)) {
      if (!session || !session.current) return message.reply('Nao tem nada tocando agora, senhor. A fila ta vazia.');
      const numero = (session.tocadas || 0) + 1;
      const total = (session.tocadas || 0) + 1 + session.queue.length;
      return message.reply({ embeds: [embedMusica(session.current, '🎵 Tocando agora (' + numero + ' de ' + total + ')')] });
    }

    // "tira a 4 da lista" = remover musica numero N da fila (nao e regra!)
    const tirarMatch = norm.match(/\b(tira|tirar|remove|remover|apaga|apagar|exclui|excluir)\b[^0-9]*(\d{1,3})\b/);
    if (tirarMatch && /(lista|fila|playlist|musica|numero|posicao)/.test(norm)) {
      if (!session || (!session.current && !session.queue.length)) {
        return message.reply('A fila ta vazia, nao tem o que tirar.');
      }
      const numeroAtual = (session.tocadas || 0) + 1;
      const alvo = parseInt(tirarMatch[2], 10);
      if (alvo === numeroAtual && session.current) {
        return message.reply('A ' + alvo + ' e a que ta tocando agora. Pra tirar ela, manda `pular`.');
      }
      const idx = alvo - numeroAtual - 1;
      if (idx < 0 || idx >= session.queue.length) {
        return message.reply('Nao tem musica numero ' + alvo + ' na fila. Manda `ver a playlist` pra conferir os numeros.');
      }
      const faixa = session.queue[idx];
      if (faixa.pedidoPor && faixa.pedidoPor !== message.author.id && !ehChefe(message)) {
        return message.reply('A musica ' + alvo + ' foi pedida por **' + (faixa.pedidoPorNome || 'outra pessoa') + '**. So quem pediu pode tirar ela da lista.');
      }
      session.queue.splice(idx, 1);
      saveQueueState(message.guild.id);
      return message.reply('Tirei a ' + alvo + ' da lista: **' + faixa.title + '**. Sobraram ' + session.queue.length + ' na fila.');
    }

    // "adiciona a musica X" e "da preferencia / toca agora X"
    const querPreferencia = /(preferencia|toca primeiro|tocar primeiro|na frente|toca agora|tocar agora|comeca a tocar|comecar a tocar)/.test(norm);
    const querAdicionar = /^(adiciona|adicionar|coloca|colocar|bota|botar|poe)\b/.test(norm) && /musica/.test(norm) && !/(playlist|plalist|plist)/.test(norm);
    if ((querPreferencia || querAdicionar) && !(linkSemComando && linkSemComando.tipo === 'playlist')) {
      const s = await ensureSession(message);
      if (!s) return message.reply('Entra num canal de voz primeiro que eu vou atras.');
      const limpo = norm.replace(/[^a-z0-9 ]/g, '');
      let idxFila = -1;
      // "da preferencia pra 3" = puxa a numero 3 da lista, nao busca musica chamada "3"
      const numPref = querPreferencia && (norm.match(/numero\s*(\d+)/) || norm.match(/preferencia\s+(?:pra|para|pro|na|no)?\s*(?:musica\s*)?(\d+)/) || norm.match(/\b(\d+)\s+(?:da|na|de)\s+(?:lista|fila|playlist)/));
      if (numPref) {
        const alvo = parseInt(numPref[1], 10);
        const numeroAtual = (s.tocadas || 0) + 1;
        idxFila = alvo - numeroAtual - 1;
        if (alvo === numeroAtual) return message.reply('A numero ' + alvo + ' ja ta tocando, senhor.');
        if (idxFila < 0 || idxFila >= s.queue.length) return message.reply('Nao tem numero ' + alvo + ' na lista. Confere com `ver a playlist`.');
      } else if (querPreferencia) {
        idxFila = s.queue.findIndex((t) => {
          const titulo = t.title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, '');
          return titulo.split(' ').some((w) => w.length >= 3 && limpo.includes(w));
        });
      }
      let faixa;
      if (idxFila >= 0) {
        faixa = s.queue.splice(idxFila, 1)[0];
      } else {
        let query = content.replace(/^(adiciona|adicionar|coloca|colocar|bota|botar|põe|poe)\s+(a\s+)?(música|musica\s+)?/i, '')
          .replace(/^.*?(música|musica)\s+/i, '')
          .replace(/\s+(da|dá|de)\s+prefer[êe]ncia.*$/i, '')
          .replace(/^(pode\s+)?(começar|comecar)\s+a\s+tocar\s+agora\s+/i, '')
          .trim();
        if (!query) return message.reply('Qual musica? Fala o nome que eu coloco.');
        const status = await message.reply('Procurando **' + query + '**...');
        try {
          const tracks = await resolveTracks(query);
          faixa = tracks[0];
          faixa.pedidoPor = message.author.id;
          faixa.pedidoPorNome = message.author.username;
          await status.delete().catch(() => {});
        } catch (err) {
          return status.edit('Nao consegui achar isso: `' + err.message + '`');
        }
      }
      if (querPreferencia) {
        s.queue.unshift(faixa);
        saveQueueState(message.guild.id);
        if (s.current) {
          const podePularAtual = !s.current.pedidoPor || s.current.pedidoPor === message.author.id || ehChefe(message);
          if (!podePularAtual) {
            return message.reply('⭐ **' + faixa.title + '** foi pra frente da fila e toca assim que a atual acabar (a atual e de **' + (s.current.pedidoPorNome || 'outra pessoa') + '**, nao posso pular ela).');
          }
          message.reply('⭐ Preferencia dada: **' + faixa.title + '** tocando agora. A que tava tocando volta como proxima.');
          s.queue.splice(1, 0, s.current);
          saveQueueState(message.guild.id);
          s.trocaManual = true;
          s.player.stop();
        } else {
          message.reply('⭐ **' + faixa.title + '** vai ser a primeira.');
          playNext(message.guild.id);
        }
        return;
      }
      s.queue.push(faixa);
      saveQueueState(message.guild.id);
      if (!s.current) playNext(message.guild.id);
      return message.reply({ embeds: [embedMusica(faixa, '➕ Adicionado na fila (posicao ' + ((s.tocadas || 0) + (s.current ? 1 : 0) + s.queue.length) + ')')] });
    }

    // v77: "limpa tudo" = zera o canal DE UMA VEZ (clone + apaga o velho)
    if (ehPedidoLimpaTudo(norm)) {
      if (!ehChefe(message)) {
        return message.reply('Zerar o canal eu so faco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      }
      const r = await limparCanalDeUmaVez(message);
      if (!r.ok) return message.reply(r.motivo);
      return; // confirmacao ja foi postada no canal novo (o velho sumiu)
    }

    const verboApagar = /(apag\w*|delet\w*|remov\w*|limp\w*|exclu\w*)/.test(norm);
    const objetoApagar = /(mensagem|mensagens|isso|essa|esse|suas|minhas|minha|tudo|todas|ultimas|ultima|chat|canal|aqui)/.test(norm);
    if (verboApagar && objetoApagar &&
        (/^(golem[, ]*)?(apag\w*|delet\w*|remov\w*|limp\w*|exclu\w*|tira|tirar)\b/.test(norm) || mentioned || calledByName)) {
      if (!ehChefe(message)) {
        return message.reply('Apagar mensagem eu so faco se o Pedrao_PH ou o Golem_Sinistro pedir. Pra voce, musica e pesquisa tao liberados.');
      }
      const numMatch = norm.match(/(\d+)/);
      let qtd = numMatch ? parseInt(numMatch[1], 10) : (/(mensagens|tudo|suas|minhas|todas)/.test(norm) ? 10 : 1);
      qtd = Math.max(1, Math.min(qtd, 50));
      // De quem apagar: "minhas" = de quem pediu; "suas" = do Golem;
      // "tudo/todas" = todo mundo (so quem tem permissao de moderar pode pedir)
      const querMinhas = /\bminhas?\b/.test(norm);
      const querTudo = /(tudo|todas)/.test(norm);
      const podeModerar = message.member && message.member.permissions &&
        (message.member.permissions.has('ManageMessages') || message.member.permissions.has('Administrator'));
      if (querTudo && !podeModerar) {
        return message.reply('Apagar mensagem de todo mundo so quem modera o servidor pode pedir.');
      }
      const limparTudo = querTudo && !numMatch;
      if (limparTudo) {
        const status = await message.reply('Limpando o canal inteiro, senhor. Segura ai...');
        let total = 0;
        try { await message.delete(); } catch (e) { /* segue */ }
        for (let lote = 0; lote < 20; lote++) {
          const msgs = await message.channel.messages.fetch({ limit: 100 });
          const lista = [...msgs.values()].filter((m) => m.id !== status.id);
          if (!lista.length) break;
          let apagadasLote = 0;
          try {
            const res = await message.channel.bulkDelete(lista, true);
            apagadasLote = res.size;
          } catch (e) { /* lote com mensagem velha demais, vai uma a uma */ }
          if (apagadasLote < lista.length) {
            for (const m of lista) {
              try { await m.delete(); apagadasLote++; } catch (e) { /* ja apagada ou sem permissao */ }
            }
          }
          total += apagadasLote;
          if (!apagadasLote) break;
        }
        await status.edit(total ? 'Canal limpo: apaguei ' + total + ' mensagem(ns).' : 'Nao consegui apagar nada aqui (confere minha permissao de Gerenciar mensagens).').catch(() => {});
        setTimeout(() => status.delete().catch(() => {}), 8000);
        return;
      }
      const recentes = await message.channel.messages.fetch({ limit: 100 });
      const dele = [...recentes.values()].filter((m) => {
        if (m.id === message.id) return false;
        if (querTudo) return true;
        if (querMinhas) return m.author.id === message.author.id;
        return m.author.id === client.user.id;
      }).slice(0, qtd);
      let apagadas = 0;
      for (const m of dele) {
        try { await m.delete(); apagadas++; } catch (e) { /* ja era */ }
      }
      // Tenta apagar o pedido tambem (precisa de permissao; se nao tiver, ignora)
      try { await message.delete(); } catch (e) { /* sem permissao, tudo bem */ }
      const aviso = await message.channel.send(
        apagadas ? 'Apaguei ' + apagadas + ' mensagem(ns).' : 'Nao achei mensagem recente aqui pra apagar (ou estou sem permissao de Gerenciar mensagens).'
      );
      setTimeout(() => aviso.delete().catch(() => {}), 5000);
      return;
    }

    if (/(post\w*|envi\w*|mand\w*|public\w*).{0,20}cortes?/.test(norm) || /^cortes?$/.test(norm)) {
      if (!ehChefe(message)) return message.reply('Postar corte eu so faco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      return postarCortes(message);
    }

    if (/^(icone|banner|splash)( do)? servidor$/.test(norm) || /^(coloca|troca|muda|bota)( o)? (icone|banner)( do)? servidor$/.test(norm)) {
      // Pedro: nao trocar o canal inteiro. Icone/banner do servidor ficam
      // como estao; so o avatar do bot usa a foto editada do Golem_Sinistro.
      return message.reply('🖼️ Icone/banner do servidor eu nao mexo, senhor — fica como esta. A foto editada do Golem_Sinistro vai so no avatar do bot (manda `trocar foto` pra forcar).');
    }

    if (/(troca|trocar|muda|mudar|coloca|colocar|bota|botar).*(foto|perfil)|(foto|perfil).*(troca|trocar|muda|mudar)/.test(norm)) {
      if (!ehChefe(message)) return message.reply('Foto eu so troco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      try {
        const partes = await aplicarAvatarBot({ forcar: true });
        return message.reply(partes.join('\n') + '\nFoto restaurada e editada, senhor: so o avatar do bot, servidor intacto.');
      } catch (e) { return message.reply('Nao consegui trocar a foto: ' + e.message); }
    }

    if (/^(expulsar bots|expulsa os bots|limpar bots|tirar os bots)$/.test(norm)) {
      if (!ehChefe(message)) return message.reply('Expulsar bot eu so faco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      const manter = /24\/7|gam(es|ing) gateway|golem/i;
      const membros = await message.guild.members.fetch();
      const alvos = [...membros.values()].filter((m) => m.user.bot && m.id !== client.user.id && !manter.test(m.user.username) && !manter.test(m.displayName || ''));
      if (!alvos.length) return message.reply('Nao achei nenhum bot pra expulsar, senhor.');
      const expulsos = [], falhas = [];
      for (const m of alvos) {
        try { await m.kick('Limpeza de bots pedida pelo chefe'); expulsos.push(m.user.username); }
        catch (e) { falhas.push(m.user.username); }
      }
      return message.reply('🚪 Expulsei: **' + (expulsos.join(', ') || 'nenhum') + '**' +
        (falhas.length ? '\n⚠️ Nao consegui (permissao/cargo acima do meu): **' + falhas.join(', ') + '** — esses voce expulsa na mao, senhor.' : '') +
        '\nFicaram: Golem, 24/7 e Games Gateway.');
    }

    if (/^(meme|manda um meme|posta um meme)$/.test(norm)) {
      const canal = canalPorNome(message.guild, /memes/) || message.channel;
      const ok = await postarMeme(canal);
      return message.reply(ok ? '😂 Meme postado no #' + canal.name : 'Nao consegui pegar meme agora, tenta de novo daqui a pouco.');
    }

    if (/^(autoplay|automatico|modo automatico)( (liga|ligar|desliga|desligar|on|off))?$/.test(norm)) {
      const sessao = sessions.get(message.guild.id);
      if (!sessao) return message.reply('Entra numa call e pede uma musica primeiro, ai eu ligo o automatico.');
      const querDesligar = /desliga|off/.test(norm);
      const querLigar = /liga|on/.test(norm) && !querDesligar;
      sessao.autoplay = querDesligar ? false : querLigar ? true : sessao.autoplay === false;
      if (sessao.autoplay && !sessao.current && !sessao.queue.length) playNext(message.guild.id);
      return message.reply(sessao.autoplay ? '🤖 Modo automatico **LIGADO**: acabou a fila de voces, eu busco musica no hype sozinho.' : '🤖 Modo automatico **DESLIGADO**: so toca o que voces pedirem.');
    }

    if (cmd === 'versao' && !rest) {
      return message.reply('🤖 Golem **v' + VERSAO_ATUAL + '** rodando no PC **' + NOME_PC + '** (' + (instanciaAtiva ? 'principal' : 'reserva') + ')' +
        (atualizacaoPendente > VERSAO_ATUAL ? '. ⚠️ Atualizacao pra **v' + atualizacaoPendente + '** pendente/obrigatoria.' : '. Sem atualizacao pendente.'));
    }

    if (cmd === 'atualizar' && !rest) {
      if (!ehChefe(message)) return message.reply('Atualizar eu so faco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      await message.reply('🔎 Conferindo se tem versao nova do Golem...');
      const achou = await verificarAtualizacao('manual');
      if (!achou) return message.reply('Ja to na versao mais nova (v' + VERSAO_ATUAL + '), senhor. Ou nao consegui falar com o servidor de atualizacao — vou tentar de novo sozinho (backoff), olha o console.');
      return message.reply('⬆️ Achei versao nova: atualizando obrigatoriamente e reiniciando, senhor.');
      return;
    }

    if (/^reiniciar( o)?( bot| golem)?$/.test(norm) || norm === 'restart') {
      if (!ehChefe(message)) return message.reply('Reiniciar eu so faco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      await message.reply('🔄 Reiniciando com a versao mais nova... ja volto, senhor.');
      const arqs = arquivosCodigo(__dirname);
      reiniciarComArquivo(arqs.versao ? arqs.versao.arquivo : arqs.indexJs);
      return;
    }

    if ((/organizar/.test(norm) && /servidor|discord|canais|tudo/.test(norm)) || (cmd === 'embelezar' && !rest)) {
      if (!ehChefe(message)) return message.reply('Organizar o servidor eu so faco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      const status = await message.reply('🔴 Ja ta organizado, senhor: so vou atualizar as fotos e os containers vermelhos, sem mexer em canal/cargo nenhum. Segura ai...');
      const passos = await organizarTudo(message, status);
      const tudoOk = passos.every((p) => p.ok);
      return status.edit({ content: '', embeds: [embedSimples(tudoOk ? COR.ok : COR.aviso || COR.ok,
        '🔴 Fotos e containers atualizados (sem reorganizar nada)', resumirPassosOrganizar(passos))] });
    }

    if (cmd === 'duo' || /^(procura|procurar|quero) duo\b/.test(norm)) {
      const jogo = (cmd === 'duo' ? rest : content.replace(/^(procura|procurar|quero)\s+duo\s*(de\s+|pra\s+|para\s+)?/i, '')).trim();
      if (!jogo) return message.reply('Duo de qual jogo, senhor? Manda `duo <jogo>`, tipo `duo Palworld`.');
      return criarDuoMensagem(message, jogo.slice(0, 80));
    }

    if (cmd === 'nitro' && !rest) {
      if (ehChefe(message)) {
        const status = await message.reply('🔎 Conferindo se tem Nitro gratis rolando...');
        const r = await verificarNitro(true);
        if (r.novo) return status.edit('🎁 Achei promo nova e ja postei no canal de impulsos, senhor.');
        if (r.promo) return status.edit('Nenhuma promo nova agora, senhor. Ultima conhecida: **' + String(r.promo.titulo || '').slice(0, 150) + '**\n' + r.promo.link);
        return status.edit('Nenhuma promocao de Nitro gratis agora, senhor. To de olho a cada 6h e aviso se aparecer.');
      }
      const ultimo = lerUltimoNitro();
      if (ultimo) return message.reply('🎁 Ultima promo de Nitro gratis que eu vi: **' + String(ultimo.titulo || '').slice(0, 150) + '**\n' + ultimo.link + '\nConfere se ainda ta valendo e, se resgatar, impulsiona a gente 💎');
      return message.reply('Nenhuma promocao de Nitro gratis agora. To de olho e aviso no canal de impulsos se aparecer. 👀');
    }


    if (cmd === 'aniversario') {
      if (!rest) {
        const meu = aniversariosDados[message.author.id];
        if (meu) return message.reply('🎂 Seu aniversario ta guardado: **' + String(meu.dia).padStart(2, '0') + '/' + String(meu.mes).padStart(2, '0') + '**. Te dou parabens no chat no dia, as 9h. Pra apagar: `aniversario apagar`.');
        return message.reply('Manda `aniversario DD/MM`, tipo `aniversario 25/12`, que eu guardo e te dou parabens no dia. 🎂');
      }
      if (/^(apagar|remover|tirar|esquecer)$/.test(normTxt(rest))) {
        delete aniversariosDados[message.author.id];
        salvarAniversarios();
        return message.reply('Apaguei seu aniversario da minha lista, senhor.');
      }
      const aniv = parseAniversario(rest);
      if (!aniv) return message.reply('Data invalida, senhor. Usa `aniversario DD/MM`, tipo `aniversario 25/12`.');
      aniversariosDados[message.author.id] = { dia: aniv.dia, mes: aniv.mes, nome: message.author.username, guildId: message.guild.id };
      salvarAniversarios();
      if (ehAniversarioHoje(aniv, new Date())) {
        await postarParabens(message.guild, message.author.id, message.author.username).catch(() => {});
        return message.reply('🎂 Guardado — e e HOJE! Parabens ja postado no chat!');
      }
      return message.reply('🎂 Guardado: **' + String(aniv.dia).padStart(2, '0') + '/' + String(aniv.mes).padStart(2, '0') + '**. No dia, as 9h, eu posto os parabens no chat.');
    }

    if (cmd === 'sugerir') {
      if (!rest) return message.reply('Sugerir o que, senhor? Manda `sugerir <sua ideia>`.');
      return criarSugestaoMensagem(message, rest.slice(0, 500));
    }

    if (cmd === 'status' || /quem (ta|esta) online/.test(norm)) {
      for (const m of message.guild.members.cache.values()) registrarPresenca(m, m.presence);
      const linhas = linhasStatusGalera(message.guild);
      return message.reply({ embeds: [embedSimples(COR.status, '📡 STATUS DA GALERA', linhas.join('\n').slice(0, 3900))] });
    }

    if (cmd === 'impulsos' && !rest) {
      const g = message.guild;
      return message.reply({ embeds: [embedSimples(0xf47fff, '💎 Impulsos do servidor',
        TEXTO_IMPULSOS.join('\n') + '\n\nImpulsos atuais: **' + (g.premiumSubscriptionCount || 0) + '** • Nivel: **' + (g.premiumTier || 0) + '**')] });
    }

    if (cmd === 'regras' && !rest) {
      return message.reply({ embeds: [embedSimples(COR.regras, '📜 Regras do servidor', REGRAS_SERVIDOR.join('\n') + '\n\n**Castigos automaticos:** 1a advertencia, 2a silencio de 10min, 3a silencio de 1h, 4a expulsao.')] });
    }

    if (cmd === 'entrar' && !rest) {
      const voiceChannel = message.member && message.member.voice && message.member.voice.channel;
      if (!voiceChannel) return message.reply('Entra num canal de voz primeiro que eu vou atras.');
      const s = await ensureSession(message);
      if (!s) return message.reply('Nao consegui entrar no canal de voz.');
      if (s.current) return message.reply('Ja to aqui no **' + voiceChannel.name + '**, tocando **' + s.current.title + '**');
      return message.reply('Entrei no **' + voiceChannel.name + '**. Manda um `tocar <musica>` que eu solto o som.');
    }

    const donoDaMusica = () => {
      const atual = session && session.current;
      if (!atual || !atual.pedidoPor) return true;
      return atual.pedidoPor === message.author.id || ehChefe(message);
    };
    const recusaDono = () => message.reply('Essa musica foi pedida por **' + (session.current.pedidoPorNome || 'outra pessoa') + '**. So quem pediu pode pular, pausar ou parar. Respeita a fila ai.');

    if (cmd === 'parar' && !rest) {
      if (!session) return message.reply('Nao estou tocando nada neste servidor.');
      if (!donoDaMusica()) return recusaDono();
      destroySession(message.guild.id);
      return message.reply('Parei tudo, limpei a fila e sai do canal de voz.');
    }

    if (cmd === 'pular' && !rest) {
      if (!session || !session.current) return message.reply('Nao tem musica tocando para pular.');
      if (!donoDaMusica()) return recusaDono();
      message.reply('Pulando: **' + session.current.title + '**');
      session.trocaManual = true;
      session.player.stop();
      return;
    }

    if (cmd === 'pausar' && !rest) {
      if (!session || !session.current) return message.reply('Nao tem musica tocando.');
      if (!donoDaMusica()) return recusaDono();
      session.player.pause(); if (session.currentStart) { session.currentOffset = (session.currentOffset || 0) + (Date.now() - session.currentStart) / 1000; session.currentStart = null; }
      return message.reply('Pausado.');
    }

    if (cmd === 'continuar' && (!rest || normalizeWord(rest) === 'tocando')) {
      if (session && session.current) {
        session.player.unpause(); session.currentStart = Date.now();
        return message.reply('Continuando.');
      }
      const restored = await restoreQueue();
      if (restored) return message.reply('Retomando a fila salva.');
      return message.reply('Nao tem musica pausada nem fila salva para retomar.');
    }

    // "cola uma playlist grande de rock", "quero uma playlist de ac/dc", "procura ai e bota uma playlist de X"
    const playlistMatch = norm.match(/(?:playlist|plalist|plist)\s+(?:grande\s+)?(?:de|do|da|com)\s+(.+)$/);
    const querPlaylist = playlistMatch && /(cola|bota|coloca|quero|procura|poe|toca|adiciona|manda|joga)/.test(norm);
    if (querPlaylist) {
      const tema = playlistMatch[1].replace(/\s+ai$/, '').trim();
      const voiceChannel = message.member && message.member.voice && message.member.voice.channel;
      if (!voiceChannel) return message.reply('Entra num canal de voz primeiro que eu colo a playlist de **' + tema + '**.');
      const statusMsg = await message.reply('🎧 Procurando uma playlist de **' + tema + '**...');
      try {
        const data = await runYtDlpJson(['--flat-playlist', '--dump-single-json', '--no-warnings', 'ytsearch50:' + tema + ' official audio'], 120000);
        const vistos = new Set();
        const entries = (data.entries || []).filter((e) => {
          if (!ehMusicaDeVerdade(e) || vistos.has(e.id)) return false;
          const chave = String(e.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
          if (vistos.has(chave)) return false;
          vistos.add(e.id); vistos.add(chave);
          return true;
        });
        if (!entries.length) return statusMsg.edit('Nao achei playlist de **' + tema + '**. Tenta outro nome.');
        const tracks = entries.slice(0, 50).map((e) => ({ title: e.title || 'Sem titulo', url: 'https://www.youtube.com/watch?v=' + e.id, pedidoPor: message.author.id, pedidoPorNome: message.author.username }));
        const s = await ensureSession(message);
        if (!s) return statusMsg.edit('Nao consegui entrar no canal de voz.');
        const wasIdle = !s.current && s.queue.length === 0;
        s.queue.push(...tracks);
        if (!wasIdle) saveQueueState(message.guild.id);
        await statusMsg.edit({ content: '', embeds: [embedSimples(COR.fila, '🎧 Playlist de ' + tema + ' colada!', '**' + tracks.length + ' musicas** entraram na fila. Usa `ver a playlist` pra conferir.')] });
        if (wasIdle) playNext(message.guild.id);
      } catch (err) {
        console.error('[ERRO PLAYLIST]', err.message);
        return statusMsg.edit('Deu ruim procurando a playlist: `' + err.message + '`');
      }
      return;
    }

    if (/^convites?\b/.test(norm.trim()) || /^meus convites$/.test(norm.trim())) {
      const restoConv = /^meus convites$/.test(norm.trim()) ? 'meus' : norm.trim().replace(/^convites?\s*/, '');
      return responderConvites(message, restoConv);
    }

    if (/^(ranking|rank|top|nivel|meu nivel)$/.test(norm.trim())) {
      const lista = Object.entries(xpDados).sort((a, b) => b[1].xp - a[1].xp).slice(0, 10);
      if (!lista.length) return message.reply('Ninguem tem XP ainda. Conversa ai que comeca a contar.');
      const linhas = lista.map(([, d], i) => '`' + (i + 1) + '.` **' + d.nome + '** — nivel ' + nivelDe(d.xp) + ' (' + d.xp + ' XP)');
      return message.reply({ embeds: [embedSimples(COR.promo, '🏆 Ranking do servidor', linhas.join('\n'))] });
    }

    const enqueteMatch = content.match(/^enquete[: ]+(.+)/i);
    if (enqueteMatch) {
      const opcoes = enqueteMatch[1].split('|').map((s) => s.trim()).filter(Boolean);
      if (opcoes.length < 2) return message.reply('Uso: `enquete Pergunta? | opcao 1 | opcao 2`, `convites` (ranking/fontes), `meus convites`');
      const emojis = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];
      const msg = await message.channel.send({ embeds: [embedSimples(COR.fila, '📊 Enquete', '**' + opcoes[0] + '**\n' + opcoes.slice(1).map((o, i) => emojis[i] + ' ' + o).join('\n'))] });
      for (let i = 0; i < opcoes.length - 1 && i < 5; i++) await msg.react(emojis[i]).catch(() => {});
      return;
    }

    if (/^sorteio\b/.test(norm.trim())) {
      if (!ehChefe(message)) return message.reply('Sorteio so o Pedrao_PH ou o Golem_Sinistro comeca. Fica de olho que ja ja tem um.');
      const msg = await message.channel.send({ embeds: [embedSimples(COR.promo, '🎁 SORTEIO!', 'Reage com 🎉 nessa mensagem pra participar! O vencedor sai em 60 segundos.')] });
      await msg.react('🎉').catch(() => {});
      setTimeout(async () => {
        try {
          const atual = await message.channel.messages.fetch(msg.id);
          const reacao = atual.reactions.cache.get('🎉');
          const usuarios = reacao ? [...(await reacao.users.fetch()).values()].filter((u) => !u.bot) : [];
          if (!usuarios.length) return message.channel.send('🎁 Sorteio encerrado: ninguem participou. Vacilo!');
          const vencedor = usuarios[Math.floor(Math.random() * usuarios.length)];
          message.channel.send('🎉🎁 **<@' + vencedor.id + '> ganhou o sorteio!** Parabens!');
        } catch (e) {}
      }, 60000);
      return;
    }

    const perguntaFila = /(como (ta|esta)|qual|que|numero|posicao|quantas?|ver|mostra|manda|quero ver).{0,30}(musica|playlist|fila|lista)/.test(norm) ||
      /(musica|playlist|fila|lista).{0,30}(numero|posicao|tocando|agora)/.test(norm) ||
      /^(ver|mostra|manda) (a )?(playlist|fila|lista)$/.test(norm) ||
      /^(a )?(lista|fila|playlist)( da (playlist|fila))?$/.test(norm);
    if (perguntaFila && !linkSemComando) {
      if (!session || (!session.current && !session.queue.length)) {
        return message.reply('Nao tem nada tocando agora, a fila ta vazia.');
      }
      const numero = (session.tocadas || 0) + 1;
      const total = (session.tocadas || 0) + (session.current ? 1 : 0) + session.queue.length;
      const blocos = 20;
      const cheios = Math.max(1, Math.round((numero / total) * blocos));
      const escala = '▰'.repeat(cheios) + '▱'.repeat(blocos - cheios);
      const lines = ['`' + escala + '` **' + numero + '/' + total + '**'];
      if (session.tocadas) lines.push('✅ ' + session.tocadas + ' ja tocaram');
      if (session.current) lines.push('▶️ **' + numero + '. ' + session.current.title.replace(/[|*_`~]/g, '') + '** ← tocando agora');
      lines.push('Faltam **' + session.queue.length + '** na fila depois dessa.');
      session.queue.slice(0, 25).forEach((t, i) => {
        lines.push('`' + (numero + 1 + i) + '.` ' + t.title.replace(/[|*_`~]/g, '').slice(0, 70));
      });
      if (session.queue.length > 25) lines.push('... e mais ' + (session.queue.length - 25) + ' depois.');
      lines.push('', '👇 Escolhe o numero no menu pra tocar agora:');
      return message.reply({ embeds: [embedSimples(COR.fila, '🎧 Playlist', lines.join('\n'))], components: session.queue.length ? [menuNumeros(session, numero)] : [] });
    }

    if (cmd === 'fila' && !rest) {
      if (!session || (!session.current && !session.queue.length)) {
        return message.reply('A fila esta vazia.');
      }
      const lines = [];
      if (session.current) lines.push('🎵 **Tocando agora:** ' + session.current.title);
      session.queue.slice(0, 10).forEach((t, i) => {
        lines.push('`' + (i + 1) + '.` ' + t.title);
      });
      if (session.queue.length > 10) {
        lines.push('... e mais ' + (session.queue.length - 10) + ' na fila.');
      }
      return message.reply({ embeds: [embedSimples(COR.fila, '🎧 Fila de musicas', lines.join('\n'))] });
    }


    if (cmd === 'promocoes' && !rest) {
      const status = await message.reply('Procurando as promocoes de hoje...');
      const ok = await postPromosToChannel(message.channel);
      return status.edit(ok ? 'Ta ai em cima, senhor.' : 'Nao consegui buscar promocoes agora. Tenta de novo daqui a pouco.');
    }

    if (cmd !== 'tocar') {
      // Conversa: marcou, chamou pelo nome, respondeu uma mensagem dele
      // ou esta no meio de uma conversa com ele (ultimos 5 min).
      const ativa = conversaAtiva.get(message.channel.id);
      const continuando = ativa && ativa.userId === message.author.id && Date.now() < ativa.until;
      let respondendoEle = false;
      if (message.reference && message.reference.messageId) {
        try {
          const ref = await message.channel.messages.fetch(message.reference.messageId);
          respondendoEle = ref.author.id === client.user.id;
        } catch (e) { /* mensagem apagada, segue o jogo */ }
      }
      if ((mentioned || calledByName) && !content) {
        conversaAtiva.set(message.channel.id, { userId: message.author.id, until: Date.now() + 5 * 60 * 1000 });
        return message.reply(ehChefe(message) ? 'Fala, senhor. Manda ai.' : 'Fala ai. Musica ou pesquisa?');
      }
      if ((mentioned || calledByName || continuando || respondendoEle) && content) {
        // Administracao do servidor: "golem cria um canal...", "expulsa o fulano"...
        if (ADMIN_KEYWORDS.test(normTxt(content))) {
          if (!ehChefe(message)) return message.reply('Mexer no servidor eu so faco se o Pedrao_PH ou o Golem_Sinistro pedir. Pra voce, musica e pesquisa tao liberados.');
          await message.channel.sendTyping().catch(() => {});
          const acao = await parseAdminAction(message, content);
          if (acao && acao.acao && acao.acao !== 'nenhuma') {
            try {
              const resultado = await executeAdminAction(message, acao);
              conversaAtiva.set(message.channel.id, { userId: message.author.id, until: Date.now() + 5 * 60 * 1000 });
              if (resultado) return message.reply(resultado);
            } catch (e) {
              return message.reply('Nao consegui fazer isso: `' + e.message + '` (confere minhas permissoes e se meu cargo ta acima do cargo da pessoa)');
            }
          }
        }
        await message.channel.sendTyping().catch(() => {});
        const reply = await groqChat(message.channel.id, message.author.username, content);
        // Conversa vai pro chat-geral: fora dele, responde la e chama a pessoa
        const canalGeral = [...message.guild.channels.cache.values()].find((c) => c.type === 0 && /chat-general|chat-geral/.test(normTxt(c.name)));
        if (reply && canalGeral && message.channel.id !== canalGeral.id) {
          await canalGeral.send('<@' + message.author.id + '> ' + reply.slice(0, 1800)).catch(() => {});
          conversaAtiva.set(canalGeral.id, { userId: message.author.id, until: Date.now() + 5 * 60 * 1000 });
          return message.reply('Conversa e no <#' + canalGeral.id + '>, te respondi la. 💬');
        }
        // Renova a conversa: proximas mensagens dele aqui nao precisam de nome
        conversaAtiva.set(message.channel.id, { userId: message.author.id, until: Date.now() + 5 * 60 * 1000 });
        if (reply) return message.reply(reply.slice(0, 1900));
        return message.reply('Minha cabeca (Groq) nao respondeu agora. Confere se a chave ta no groq-key.txt.');
      }
      return;
    }
    const query = rest;
    if (SO_NUVEM) return message.reply('Musica e no PC do Pedrao: quando ele tiver ligado eu toco. Por aqui eu cuido do servidor 24h. 🎵');
    if (!query) {
      return message.reply('Uso: `tocar <link do YouTube, link de playlist ou nome da musica>`');
    }

    const voiceChannel = message.member && message.member.voice && message.member.voice.channel;
    if (!voiceChannel) {
      return message.reply('Entre em um canal de voz primeiro antes de usar `tocar`.');
    }

    const tComandoEscrito = Date.now();
    const statusMsg = await message.reply(linkSemComando
      ? (linkSemComando.tipo === 'playlist'
        ? '🎧 Playlist reconhecida: pegando ela inteira...'
        : '🎵 Musica reconhecida: preparando...')
      : 'Procurando...');
    let tracks;
    try {
      tracks = await resolveTracks(query);
    } catch (err) {
      console.error('[ERRO BUSCA]', err.message);
      return statusMsg.edit('Nao consegui achar isso: `' + err.message + '`');
    }

    const s = await ensureSession(message);
    if (!s) return statusMsg.edit('Nao consegui entrar no canal de voz.');

    const wasIdle = !s.current && s.queue.length === 0;
    tracks.forEach((t) => { t.pedidoPor = message.author.id; t.pedidoPorNome = message.author.username; });
    registrarPedido(message.author.id, message.author.username, tracks);
    s.queue.push(...tracks);
    if (!wasIdle) saveQueueState(message.guild.id);

    const avisoPlaylist = tracks.aviso ? '\n' + tracks.aviso : '';
    if (tracks.length === 1) {
      await statusMsg.edit(wasIdle
        ? { content: '', embeds: [embedSimples(COR.musica, '🎵 Entrando no canal ' + voiceChannel.name, 'Preparando **' + tracks[0].title + '**...' + avisoPlaylist)] }
        : { content: '', embeds: [embedSimples(COR.musica, '➕ Adicionado na fila (posicao ' + s.queue.length + ')', '**' + tracks[0].title + '**' + avisoPlaylist)] });
    } else {
      await statusMsg.edit({ content: '', embeds: [embedSimples(COR.fila, '🎧 Playlist adicionada', '**' + tracks.length + ' musicas** entraram na fila.' + avisoPlaylist)] });
    }

    if (wasIdle) playNext(message.guild.id);
    temposLog('comando-escrito tocar em ' + (Date.now() - tComandoEscrito) + 'ms');
  } catch (err) {
    console.error('[ERRO]', err);
    message.reply('Deu um erro aqui: `' + err.message + '`').catch(() => {});
  } finally {
    if (apagarComandoDepois) {
      const t = setTimeout(() => apagarComandoPedirMusica(message, client.user.id), 1500);
      if (t.unref) t.unref();
    }
  }
});

// ===== v24: boas-vindas, alerta de live, XP/ranking, log, enquete, sorteio =====
function canalPorNome(guild, padrao) {
  return [...guild.channels.cache.values()].find((c) => c.type === 0 && padrao.test(nomeLimpoCanal(c.name))) || null; // v75: nomeLimpo mantem hifen (normTxt virava espaco e nunca achava chat-impulsionadores)
}

// ===== v74: canal #status-da-galera (quem ta online / ultima vez) =====
const presencaPath = path.join(__dirname, 'presenca.json');
let presencaDados = {};
try { presencaDados = JSON.parse(fs.readFileSync(presencaPath, 'utf8')) || {}; } catch (e) { presencaDados = {}; }
let presencaSalvarTimer = null;
function salvarPresenca() {
  if (presencaSalvarTimer) return;
  presencaSalvarTimer = setTimeout(() => {
    presencaSalvarTimer = null;
    try { fs.writeFileSync(presencaPath, JSON.stringify(presencaDados)); } catch (e) {}
  }, 5000);
  if (presencaSalvarTimer.unref) presencaSalvarTimer.unref();
}
function registrarPresenca(member, presence) {
  if (!member || !member.user) return;
  if (member.user.bot && member.id !== client.user.id) return;
  const status = (presence && presence.status) || (member.presence && member.presence.status) || 'offline';
  const atividades = ((presence && presence.activities) || (member.presence && member.presence.activities) || [])
    .map((a) => ({ type: a.type, name: a.name, details: a.details, state: a.state }));
  const at = extrairAtividade(atividades);
  presencaDados[member.id] = atualizarRegistroPresenca(presencaDados[member.id],
    { nome: member.displayName || member.user.username, status, jogo: at.jogo }, new Date().toISOString());
  salvarPresenca();
}
function membrosParaStatus(guild) {
  return [...guild.members.cache.values()].map((m) => ({
    id: m.id,
    nome: m.displayName || m.user.username,
    bot: !!m.user.bot,
    status: (m.presence && m.presence.status) || 'offline',
    atividades: ((m.presence && m.presence.activities) || [])
      .map((a) => ({ type: a.type, name: a.name, details: a.details, state: a.state })),
  }));
}
function linhasStatusGalera(guild) {
  const st = montarStatusGalera(membrosParaStatus(guild), presencaDados,
    { golemId: client.user && client.user.id, agora: Date.now(), limite: 25 });
  return montarLinhasStatus(st, { presencasAtivas, agora: Date.now() });
}
async function garantirCanalStatus(guild) {
  // Somente consulta: nunca cria canal nem mexe em permissoes.
  await snapshotGuild(guild);
  const canal = acharCanalGerenciado(guild, 'status-da-galera') ||
    canalPorNome(guild, /status-da-galera/) || null;
  if (canal) registrarCanal('status-da-galera', canal.id);
  return canal;
}
const msgStatusPorGuild = new Map();
const ultimoStatusEm = new Map();
const statusAgendado = new Map();
async function atualizarCanalStatus(guild, forcar, opcoes) {
  const incremental = !!(opcoes && opcoes.incremental);
  if (!instanciaAtiva || !guild) return false; // reserva nunca edita o canal
  const agora = Date.now();
  if (!forcar && agora - (ultimoStatusEm.get(guild.id) || 0) < 30000) return false; // throttle 30s
  ultimoStatusEm.set(guild.id, agora);
  try {
    const canal = await garantirCanalStatus(guild);
    if (!canal) return false;
    const linhas = linhasStatusGalera(guild);
    const fotoTwitch = await obterFotoGolemSinistro().catch(() => FOTO_TWITCH_FALLBACK);
    const container = montarContainer('📡 STATUS DA GALERA', linhas, [], 'GOLEM-STATUS', COR.status, null, null, fotoTwitch);
    const embed = embedSimples(COR.status, '📡 STATUS DA GALERA', 'GOLEM-STATUS\n' + linhas.join('\n').slice(0, 3800)).setImage(fotoTwitch);
    let msg = msgStatusPorGuild.get(guild.id) || null;
    if (!msg) {
      const msgs = await canal.messages.fetch({ limit: 50 }).catch(() => null);
      if (msgs) msg = [...msgs.values()].find((m) => m.author.id === client.user.id &&
        mensagemTemMarcador(m, 'GOLEM-STATUS')) || null;
    }
    if (msg && incremental) { msgStatusPorGuild.set(guild.id, msg); return true; }
    if (msg) {
      try {
        msg = await msg.edit({ embeds: [], components: [container], flags: MessageFlags.IsComponentsV2 });
      } catch (e) {
        try { msg = await msg.edit({ content: '', components: [], embeds: [embed] }); }
        catch (e2) { await msg.delete().catch(() => {}); msg = null; }
      }
    }
    if (!msg) {
      msg = await enviarContainer(canal, container, embed, null);
      if (msg && msg.pin) await msg.pin().catch(() => {});
    }
    if (msg) msgStatusPorGuild.set(guild.id, msg);
    return !!msg;
  } catch (e) { console.error('[STATUS] atualizar canal:', e.message); return false; }
}
function agendarAtualizarStatus(guild) {
  if (!instanciaAtiva || !guild || statusAgendado.has(guild.id)) return;
  const espera = Math.max(1000, 30000 - (Date.now() - (ultimoStatusEm.get(guild.id) || 0)));
  const t = setTimeout(() => { statusAgendado.delete(guild.id); atualizarCanalStatus(guild, true); }, espera);
  if (t.unref) t.unref();
  statusAgendado.set(guild.id, t);
}
async function iniciarStatusGalera() {
  if (!instanciaAtiva) return;
  for (const guild of client.guilds.cache.values()) {
    try { await guild.members.fetch(); } catch (e) { /* cache parcial serve */ }
    for (const m of guild.members.cache.values()) registrarPresenca(m, m.presence);
    // sem atualizarCanalStatus no boot: status so muda por presenca/intervalo/comando
  }
}
client.on('presenceUpdate', (antes, depois) => {
  try {
    if (!depois || !depois.guild || !depois.member) return;
    if (!instanciaAtiva) return; // reserva nao registra nem edita (principal faz)
    registrarPresenca(depois.member, depois);
    agendarAtualizarStatus(depois.guild);
  } catch (e) { console.error('[STATUS] presenceUpdate:', e.message); }
});
setInterval(() => {
  if (!instanciaAtiva) return;
  for (const guild of client.guilds.cache.values()) atualizarCanalStatus(guild, true);
}, 5 * 60 * 1000);

// ===== v74: aviso de Nitro gratis + procurar duo (runtime) =====
const nitroPath = path.join(__dirname, 'ultimo-nitro.txt');
const duosPath = path.join(__dirname, 'duos.json');
let duosAbertos = {};
try { duosAbertos = JSON.parse(fs.readFileSync(duosPath, 'utf8')) || {}; } catch (e) { duosAbertos = {}; }
function salvarDuos() { try { fs.writeFileSync(duosPath, JSON.stringify(duosAbertos)); } catch (e) {} }
function lerUltimoNitro() {
  try { return JSON.parse(fs.readFileSync(nitroPath, 'utf8')); } catch (e) { return null; }
}
const FEEDS_NITRO = [
  'https://news.google.com/rss/search?q=' + encodeURIComponent('"Discord Nitro" grátis') + '&hl=pt-BR&gl=BR&ceid=BR:pt-419',
  'https://news.google.com/rss/search?q=' + encodeURIComponent('"Discord Nitro" free promotion') + '&hl=en-US&gl=US&ceid=US:en',
];
async function buscarPromosNitro() {
  const itens = [];
  const vistos = new Set();
  for (const url of FEEDS_NITRO) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
      clearTimeout(timer);
      if (!r.ok) { console.log('[NITRO] Feed respondeu HTTP ' + r.status); continue; }
      for (const item of parseRssItens(await r.text())) {
        if (!vistos.has(item.link)) { vistos.add(item.link); itens.push(item); }
      }
    } catch (e) { console.log('[NITRO] Falha buscando feed:', e.message); }
  }
  return itens;
}
async function postarAvisoNitro(guild, promo) {
  const destino = canalPorNome(guild, /impulsos/) || canalPorNome(guild, /anuncios/) ||
    canalPorNome(guild, /chat-general|chat-geral/);
  if (!destino) return false;
  const banner = await garantirBanner('impulsos');
  const fotoTwitch = await obterFotoGolemSinistro().catch(() => FOTO_TWITCH_FALLBACK);
  const quando = new Date(promo.data).toLocaleDateString('pt-BR');
  const linhas = [
    'Parece que ta rolando **Nitro gratis**! 👀 Corre que promocao assim some rapido.',
    '📰 **' + promo.titulo.slice(0, 200) + '**' + (promo.fonte ? ' (' + promo.fonte + ', ' + quando + ')' : ' (' + quando + ')'),
    '1️⃣ Abre o link e confere as regras da promocao. 2️⃣ Resgata o Nitro na sua conta. 3️⃣ Com Nitro voce ganha **2 impulsos**: usa eles aqui no **Servidor de Live** 💎',
    '💎 Impulsionando voce ganha cargo **💎 Impulsionador**, **4x XP** e chat exclusivo. Manda `impulsos` pra ver tudo.',
    '-# Aviso automatico de noticia publica; confere no link se a promocao ainda ta valendo antes de qualquer coisa.',
  ];
  const embed = embedSimples(COR.nitro, '🎁 Nitro gratis na area?!', linhas.join('\n')).setImage(fotoTwitch);
  embed.setURL(promo.link);
  await enviarContainer(destino,
    montarContainer('🎁 Nitro gratis na area?!', linhas,
      [{ label: '📰 Ver a promocao', url: promo.link, emoji: '🎁' }],
      'GOLEM-CONTAINER:nitro', COR.nitro, null, banner, fotoTwitch, { textoGrande: true }),
    embed, banner, { content: '🎁 **Nitro gratis?!**', prioridade: 'normal' });
  return true;
}
let checandoNitro = false;
async function verificarNitro(forcar) {
  if (!instanciaAtiva || checandoNitro) return { promo: lerUltimoNitro(), novo: false };
  checandoNitro = true;
  try {
    const ultimo = lerUltimoNitro();
    const itens = await buscarPromosNitro();
    const promo = escolherPromoNitro(itens, ultimo && ultimo.link, Date.now());
    if (!promo) {
      console.log('[NITRO] Nenhuma promo nova de Nitro gratis (' + itens.length + ' noticias olhadas).');
      return { promo: ultimo, novo: false };
    }
    console.log('[NITRO] Promo nova: ' + promo.titulo + ' | ' + promo.link);
    let postou = false;
    for (const guild of client.guilds.cache.values()) {
      if (await postarAvisoNitro(guild, promo).catch((e) => { console.error('[NITRO]', e.message); return false; })) postou = true;
    }
    const registro = { link: promo.link, titulo: promo.titulo, data: promo.data, fonte: promo.fonte || '', vistoEm: Date.now() };
    try { fs.writeFileSync(nitroPath, JSON.stringify(registro)); } catch (e) {}
    return { promo: registro, novo: postou };
  } catch (e) {
    console.error('[NITRO] Erro na checagem:', e.message);
    return { promo: lerUltimoNitro(), novo: false, erro: e.message };
  } finally { checandoNitro = false; }
}
let timerNitro = null;
function agendarChecagemNitro(esperaMs) {
  if (timerNitro) return;
  timerNitro = setTimeout(() => { timerNitro = null; if (instanciaAtiva) verificarNitro(false); }, esperaMs);
}
if (!SO_PC) {
  setInterval(() => { if (instanciaAtiva) verificarNitro(false); }, 6 * 60 * 60 * 1000); // vigia a cada 6h
  agendarChecagemNitro(2 * 60 * 1000);
}
// --- Procurar duo ---
function embedDuo(duo, expirado) {
  const lista = duo.participantes.length
    ? duo.participantes.map((p, i) => (i + 1) + '. <@' + p.id + '>').join('\n')
    : 'Ninguem (cancelado)';
  return embedSimples(expirado ? 0x95a5a6 : COR.duo,
    (expirado ? '⌛ Duo expirado: ' : '🎮 Procurando duo: ') + duo.jogo,
    '**Quem chamou:** <@' + duo.criadorId + '>\n**Participantes (' + duo.participantes.length + '):**\n' + lista +
    (expirado ? '\n\nEsse chamado ja fechou. Manda `duo <jogo>` pra abrir outro.'
      : '\n\nClica em **Quero jogar** pra entrar. Fecha <t:' + Math.floor(duo.expiraEm / 1000) + ':R>.'));
}
function botoesDuo(duo, expirado) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('duo:join:' + duo.id).setLabel('Quero jogar').setEmoji('🎮')
      .setStyle(ButtonStyle.Success).setDisabled(!!expirado),
    new ButtonBuilder().setCustomId('duo:leave:' + duo.id).setLabel('Sair').setEmoji('🚪')
      .setStyle(ButtonStyle.Secondary).setDisabled(!!expirado),
  )];
}
async function atualizarMsgDuo(duo, expirado) {
  try {
    const guild = client.guilds.cache.get(duo.guildId);
    const canal = guild && guild.channels.cache.get(duo.channelId);
    if (!canal) return;
    const msg = await canal.messages.fetch(duo.id).catch(() => null);
    if (msg) await msg.edit({ embeds: [embedDuo(duo, expirado)], components: botoesDuo(duo, expirado) }).catch(() => {});
  } catch (e) { console.error('[DUO]', e.message); }
}
async function expirarDuos() {
  const removidos = limparDuosExpirados(duosAbertos, Date.now());
  if (!removidos.length) return;
  salvarDuos();
  for (const duo of removidos) await atualizarMsgDuo(duo, true);
}
function reativarDuos() {
  // Sobrevive restart: duos.json guarda os abertos; botoes sao stateless
  // (customId carrega o id da mensagem) e a expiracao volta a ser vigiada.
  expirarDuos().catch(() => {});
  console.log('[DUO] ' + Object.keys(duosAbertos).length + ' duo(s) aberto(s) reativado(s).');
}
if (!SO_PC) setInterval(() => { if (instanciaAtiva) expirarDuos().catch(() => {}); }, 5 * 60 * 1000);
async function criarDuoMensagem(message, jogo) {
  await expirarDuos().catch(() => {});
  if (!podeAbrirDuo(duosAbertos, message.author.id, Date.now())) {
    return message.reply('Voce ja tem um chamado de duo aberto, senhor. Espera ele fechar (2h) ou sai dele no botao **Sair**.');
  }
  const destino = canalPorNome(message.guild, /conteudo|jogos-que/) ||
    canalPorNome(message.guild, /sugestoes/) || canalPorNome(message.guild, /palworld/) || message.channel;
  const msg = await enviarComPrioridade(destino, { embeds: [embedSimples(COR.duo, '🎮 Procurando duo: ' + jogo, 'Montando o chamado...')] }, 'normal');
  const duo = criarDuo({ id: msg.id, guildId: message.guild.id, channelId: destino.id, jogo,
    criadorId: message.author.id, criadorNome: message.author.username, agora: Date.now() });
  duosAbertos[duo.id] = duo;
  salvarDuos();
  await msg.edit({ embeds: [embedDuo(duo, false)], components: botoesDuo(duo, false) }).catch(() => {});
  setTimeout(() => { if (instanciaAtiva) expirarDuos().catch(() => {}); }, DUO_DURACAO_MS + 1000);
  if (destino.id !== message.channel.id) {
    return message.reply('🎮 Chamado de duo de **' + jogo + '** postado no <#' + destino.id + '>. Quem quiser clica em **Quero jogar** la.');
  }
  return null;
}

// --- v74b: aniversarios ---
const aniversariosPath = path.join(__dirname, 'aniversarios.json');
const aniversarioUltimoPath = path.join(__dirname, 'aniversarios-ultimo.txt');
let aniversariosDados = {};
try { aniversariosDados = JSON.parse(fs.readFileSync(aniversariosPath, 'utf8')) || {}; } catch (e) { aniversariosDados = {}; }
function salvarAniversarios() { try { fs.writeFileSync(aniversariosPath, JSON.stringify(aniversariosDados)); } catch (e) {} }
async function postarParabens(guild, userId, nome) {
  const geral = canalPorNome(guild, /chat-general|chat-geral/);
  if (!geral) return;
  const banner = await garantirBanner('boas-vindas');
  const fotoTwitch = await obterFotoGolemSinistro().catch(() => FOTO_TWITCH_FALLBACK);
  await enviarComPrioridade(geral, '<@' + userId + '>', 'normal').catch(() => {});
  await enviarContainer(geral,
    montarContainer('🎂 Feliz aniversario!',
      ['Hoje e aniversario de <@' + userId + '>! 🎉🎈',
       'Parabens, muita saude, loot bom e live cheia pra voce! 🥳',
       '-# Quer o seu aqui tambem? Manda `aniversario DD/MM` que eu guardo.'],
      [], null, COR.aniversario, null, banner, fotoTwitch, { textoGrande: true }),
    embedSimples(COR.aniversario, '🎂 Feliz aniversario!', 'Hoje e aniversario de <@' + userId + '>! 🎉 Parabens!').setImage(fotoTwitch),
    banner).catch(() => {});
}
async function verificarAniversarios() {
  if (!instanciaAtiva) return;
  const agora = new Date();
  if (agora.getHours() < 9) return; // parabens a partir das 9h
  const hoje = chaveDia(agora);
  let ultimo = '';
  try { ultimo = fs.readFileSync(aniversarioUltimoPath, 'utf8').trim(); } catch (e) {}
  if (ultimo === hoje) return;
  try { fs.writeFileSync(aniversarioUltimoPath, hoje); } catch (e) {}
  const aniversariantes = aniversariantesDoDia(aniversariosDados, agora);
  for (const guild of client.guilds.cache.values()) {
    for (const a of aniversariantes) await postarParabens(guild, a.id, a.nome).catch(() => {});
    // v87: parabens com musica (preferida do aniversariante ou parabens)
    try {
      if (aniversariantes.length && typeof extraLigado === 'function' && extraLigado('aniversarioMusica')) {
        const sessionAniv = sessions.get(guild.id);
        if (sessionAniv && sessionAniv.voiceChannelId) {
          const pessoa = aniversariantes[0];
          const pref = musicaPreferida(itensListaPermanente(pessoa.id));
          const tracks = pref
            ? [{ title: pref.titulo, url: pref.tocarUrl || pref.url, thumbnail: pref.thumbnail || null }]
            : (await resolveTracks('parabens pra voce aniversario')).slice(0, 1);
          enfileirarExtras(sessionAniv, guild, tracks, pessoa.id, pessoa.nome, true);
        }
      }
    } catch (e) {}
    // Aniversario do servidor
    if (guild.createdAt && ehAniversarioHoje(
        { dia: guild.createdAt.getDate(), mes: guild.createdAt.getMonth() + 1 }, agora)) {
      const anos = agora.getFullYear() - guild.createdAt.getFullYear();
      const geral = canalPorNome(guild, /chat-general|chat-geral/);
      if (geral && anos > 0) {
        const banner = await garantirBanner('boas-vindas');
        const fotoTwitch = await obterFotoGolemSinistro().catch(() => FOTO_TWITCH_FALLBACK);
        await enviarContainer(geral,
          montarContainer('🎂 Aniversario do servidor!',
            ['Hoje o **Servidor de Live** faz **' + anos + ' ano(s)**! 🎉',
             'Obrigado a todo mundo que faz parte dessa bagunca boa. ❤️',
             '-# Membros: **' + (guild.memberCount || '?') + '**'],
            [], null, COR.aniversario, null, banner, fotoTwitch, { textoGrande: true }),
          embedSimples(COR.aniversario, '🎂 Aniversario do servidor!',
            'Hoje o **Servidor de Live** faz **' + anos + ' ano(s)**! 🎉 Obrigado a todo mundo!').setImage(fotoTwitch),
          banner).catch(() => {});
      }
    }
  }
  if (aniversariantes.length) console.log('[ANIVERSARIO] Parabens postados: ' + aniversariantes.map((a) => a.nome).join(', '));
}
if (!SO_PC) setInterval(() => { if (instanciaAtiva) verificarAniversarios().catch(() => {}); }, 60 * 1000);
// --- v74b: sugestoes com votacao ---
const sugestoesPath = path.join(__dirname, 'sugestoes.json');
let sugestoesDados = {};
try { sugestoesDados = JSON.parse(fs.readFileSync(sugestoesPath, 'utf8')) || {}; } catch (e) { sugestoesDados = {}; }
function salvarSugestoes() { try { fs.writeFileSync(sugestoesPath, JSON.stringify(sugestoesDados)); } catch (e) {} }
const sugestaoCooldown = new Map();
function embedSugestao(sug) {
  const c = contagemVotos(sug);
  return embedSimples(COR.sugestao, '💡 Sugestao',
    '**' + sug.texto + '**\n\nSugerido por <@' + sug.autorId + '>\n👍 **' + c.sim + '**  •  👎 **' + c.nao +
    '**\n-# Vota nos botoes. Clicar de novo retira, clicar no outro troca.');
}
function botoesSugestao(sug) {
  const c = contagemVotos(sug);
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('sug:sim:' + sug.id).setLabel('👍 ' + c.sim).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('sug:nao:' + sug.id).setLabel('👎 ' + c.nao).setStyle(ButtonStyle.Danger),
  )];
}
async function criarSugestaoMensagem(message, texto) {
  const agora = Date.now();
  if (agora - (sugestaoCooldown.get(message.author.id) || 0) < 5 * 60 * 1000) {
    return message.reply('Calma, senhor: uma sugestao a cada 5 minutos pra nao floodar. 💡');
  }
  sugestaoCooldown.set(message.author.id, agora);
  const destino = canalPorNome(message.guild, /sugestoes/) || message.channel;
  const msg = await enviarComPrioridade(destino, { embeds: [embedSimples(COR.sugestao, '💡 Sugestao', 'Montando...')] }, 'normal');
  const sug = criarSugestao({ id: msg.id, guildId: message.guild.id, channelId: destino.id,
    autorId: message.author.id, autorNome: message.author.username, texto, agora });
  sugestoesDados[sug.id] = sug;
  salvarSugestoes();
  await msg.edit({ embeds: [embedSugestao(sug)], components: botoesSugestao(sug) }).catch(() => {});
  if (destino.id !== message.channel.id) {
    return message.reply('💡 Sugestao postada no <#' + destino.id + '> pra galera votar.');
  }
  return null;
}

if (!SO_PC) {
  client.on('guildMemberAdd', async (member) => {
    if (!instanciaAtiva) return;
    processarEntradaConvite(member).catch((e) => console.error('[CONVITES]', e.message));
    const novato = member.guild.roles.cache.find((r) => /novato/.test(normTxt(r.name)));
    if (novato) member.roles.add(novato).catch(() => {});
    const geral = canalPorNome(member.guild, /chat-general|chat-geral/);
    if (geral && configValue('BOAS_VINDAS') !== 'off') {
      const banner = await garantirBanner('boas-vindas');
      const fotoTwitch = await obterFotoGolemSinistro().catch(() => FOTO_TWITCH_FALLBACK);
      enviarComPrioridade(geral, '<@' + member.id + '>', 'normal').then(() => enviarContainer(geral,
        montarContainer('👋 Bem-vindo(a) ao Servidor de Live!',
          ['Salve, <@' + member.id + '>! 🎮 Voce e o membro numero **' + (member.guild.memberCount || '?') + '** da casa.',
           'Da uma lida nas `regras`, pede musica no canal de musica e fica de olho no canal de notificacao de live.',
           '-# Zoeira liberada, ofensa nao. Bora!'],
          botoesCanais(member.guild, [['📜 Regras', canalPorNome(member.guild, /regras|boas-vindas/), '📜'],
            ['💬 Chat', geral, '💬'], ['🎵 Pedir musica', canalPorNome(member.guild, /pedir-musica/), '🎵']]),
          null, COR.boasVindas, null, banner, fotoTwitch, { textoGrande: true }),
        embedSimples(COR.boasVindas, '👋 Bem-vindo(a) ao Servidor de Live!',
          'Salve, <@' + member.id + '>! 🎮\nDa uma lida nas `regras`, pede musica no canal de musica e fica de olho no canal de notificacao de live.\nZoeira liberada, ofensa nao. Bora!').setImage(fotoTwitch),
        banner)).catch(() => {});
    }
    const log = canalPorNome(member.guild, /so-para-adm|so para adm/);
    if (log) enviarComPrioridade(log, '📥 **' + member.user.username + '** entrou no servidor.', 'silencioso').catch(() => {});
    // v87: boas-vindas com a musica preferida (se a pessoa ja tem lista)
    try {
      if (typeof extraLigado === 'function' && extraLigado('boasVindasMusica')) {
        const pref = musicaPreferida(itensListaPermanente(member.id));
        const sessionBV = sessions.get(member.guild.id);
        if (pref && sessionBV && sessionBV.voiceChannelId) {
          enfileirarExtras(sessionBV, member.guild,
            [{ title: pref.titulo, url: pref.tocarUrl || pref.url, thumbnail: pref.thumbnail || null }],
            member.id, member.user.username, false);
          const canalBV = canalTextoExtras(sessionBV, member.guild);
          if (canalBV) enviarComPrioridade(canalBV, '👋 Bem-vindo de volta, <@' + member.id +
            '>! Coloquei sua preferida **' + pref.titulo + '** na fila. 🎵', 'normal').catch(() => {});
        }
      }
    } catch (e) {}
  });
  client.on('guildMemberRemove', async (member) => {
    if (!instanciaAtiva) return;
    processarSaidaConvite(member).catch((e) => console.error('[CONVITES]', e.message));
    const log = canalPorNome(member.guild, /so-para-adm|so para adm/);
    if (log) enviarComPrioridade(log, '📤 **' + member.user.username + '** saiu do servidor.', 'silencioso').catch(() => {});
    // v73: despedida simples no chat (desliga com DESPEDIDA=off no bot-config.txt)
    if (configValue('DESPEDIDA') !== 'off' && !member.user.bot) {
      const geral = canalPorNome(member.guild, /chat-general|chat-geral/);
      const fotoTwitch = await obterFotoGolemSinistro().catch(() => FOTO_TWITCH_FALLBACK);
      if (geral) enviarContainer(geral,
        montarContainer('👋 Ate logo!',
          ['**' + member.user.username + '** saiu do servidor. A porta fica aberta pra voltar. 🚪',
           '-# Agora somos **' + (member.guild.memberCount || '?') + '** membros.'],
          [], null, COR.comunidade, null, null, fotoTwitch, { textoGrande: true }),
        embedSimples(COR.comunidade, '👋 Ate logo!', '**' + member.user.username + '** saiu do servidor. A porta fica aberta pra voltar.').setImage(fotoTwitch)).catch(() => {});
    }
  });
  // v72: impulso (boost) -> cargo 💎 Impulsionador + agradecimento
  client.on('guildMemberUpdate', async (antes, depois) => {
    if (!instanciaAtiva) return;
    try {
      const { cargo, canalImpulsos } = await garantirImpulsos(depois.guild);
      if (!cargo) return;
      const tem = depois.roles.cache.has(cargo.id);
      const acao = acaoCargoImpulsionador(antes, depois, tem);
      if (acao === 'adicionar') await depois.roles.add(cargo).catch(() => {});
      else if (acao === 'remover') await depois.roles.remove(cargo).catch(() => {});
      if (!antes.premiumSince && depois.premiumSince) {
        const destino = canalImpulsos || canalPorNome(depois.guild, /anuncios/) || canalPorNome(depois.guild, /chat-general|chat-geral/);
        if (destino) {
          const banner = await garantirBanner('impulsos');
          const fotoTwitch = await obterFotoGolemSinistro().catch(() => FOTO_TWITCH_FALLBACK);
          await enviarContainer(destino,
            montarContainer('💎 Novo impulso no servidor!',
              ['<@' + depois.id + '> impulsionou o **Servidor de Live**! 🎉',
               'Ganhou o cargo **💎 Impulsionador**, **4x XP** e o chat exclusivo. Muito obrigado! ❤️',
               '-# Quer ajudar tambem? Manda `impulsos` pra ver os beneficios.'],
              [], null, COR.impulsos, null, banner, fotoTwitch, { textoGrande: true }),
            embedSimples(COR.impulsos, '💎 Novo impulso no servidor!', '<@' + depois.id + '> impulsionou o servidor! Ganhou cargo 💎 Impulsionador e 4x XP. Muito obrigado! ❤️').setImage(fotoTwitch),
            banner);
        }
      }
    } catch (e) { console.error('[IMPULSOS]', e.message); }
  });
  client.on('messageDelete', async (msg) => {
    if (!instanciaAtiva) return;
    if (!msg.guild || (msg.author && msg.author.bot)) return;
    const log = canalPorNome(msg.guild, /so-para-adm|so para adm/);
    if (log && msg.channel.id !== log.id) {
      enviarComPrioridade(log, '🗑️ Mensagem apagada em #' + msg.channel.name + ' de **' + (msg.author ? msg.author.username : '?') + '**: ' + String(msg.content || '(sem texto)').slice(0, 300), 'silencioso').catch(() => {});
    }
  });

  // Alerta de live do Golem_Sinistro na Twitch
  let estavaAoVivo = false;
  setInterval(async () => {
    if (!instanciaAtiva) return;
    try {
      const r = await fetch('https://decapi.me/twitch/uptime/golem_sinistro');
      const txt = (await r.text()).trim();
      const aoVivo = !/offline/i.test(txt);
      if (aoVivo && !estavaAoVivo && (typeof extraLigado !== 'function' || extraLigado('avisoLive'))) {
        for (const guild of client.guilds.cache.values()) {
          const embedLive = embedSimples(0x9146ff, '🔴 Golem_Sinistro ta AO VIVO!',
            'Corre pra live: https://www.twitch.tv/golem_sinistro\nConvite do servidor: https://discord.gg/Ju4mTxDAFh');
          const botoesLive = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setLabel('▶️ Assistir na Twitch').setStyle(ButtonStyle.Link)
              .setURL('https://www.twitch.tv/golem_sinistro'))];
          const canal = canalPorNome(guild, /notifica/);
          if (canal) enviarComPrioridade(canal, { embeds: [embedLive], components: botoesLive }, 'normal').catch(() => {});
          const anuncios = canalPorNome(guild, /anuncios/);
          if (anuncios) enviarComPrioridade(anuncios, { content: '@everyone 🔴 **LIVE COMECOU!**', embeds: [embedLive], components: botoesLive }, 'importante').catch(() => {});
        }
      }
      estavaAoVivo = aoVivo;
      if (liveAgora !== (aoVivo || estavaAoVivoTikTok)) { liveAgora = aoVivo || estavaAoVivoTikTok; definirPresenca(); }
    } catch (e) { /* sem rede, tenta de novo depois */ }
  }, 2 * 60 * 1000);

  // Alerta de live no TikTok (@golem_sinistrotwitch)
  let estavaAoVivoTikTok = false;
  setInterval(async () => {
    if (!instanciaAtiva) return;
    try {
      const r = await fetch('https://www.tiktok.com/@golem_sinistrotwitch/live', { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
      const html = await r.text();
      const aoVivo = /"isLive":true|"liveRoomStatus":1/.test(html);
      if (aoVivo && !estavaAoVivoTikTok && (typeof extraLigado !== 'function' || extraLigado('avisoLive'))) {
        for (const guild of client.guilds.cache.values()) {
          const embedLive = embedSimples(0x000000, '🔴 Golem_Sinistro ta AO VIVO no TikTok!',
            'Corre pra live: https://www.tiktok.com/@golem_sinistrotwitch/live\nConvite do servidor: https://discord.gg/Ju4mTxDAFh');
          const botoesLive = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setLabel('▶️ Assistir no TikTok').setStyle(ButtonStyle.Link)
              .setURL('https://www.tiktok.com/@golem_sinistrotwitch/live'))];
          const canal = canalPorNome(guild, /notifica/);
          if (canal) enviarComPrioridade(canal, { embeds: [embedLive], components: botoesLive }, 'normal').catch(() => {});
          const anuncios = canalPorNome(guild, /anuncios/);
          if (anuncios) enviarComPrioridade(anuncios, { content: '@everyone 🔴 **LIVE NO TIKTOK COMECOU!**', embeds: [embedLive], components: botoesLive }, 'importante').catch(() => {});
        }
      }
      estavaAoVivoTikTok = aoVivo;
      if (liveAgora !== (aoVivo || estavaAoVivo)) { liveAgora = aoVivo || estavaAoVivo; definirPresenca(); }
    } catch (e) { /* tenta de novo depois */ }
  }, 3 * 60 * 1000);
}

// Memes automaticos no canal de memes (pedido do Pedro)
async function postarMeme(canal) {
  try {
    const r = await fetch('https://meme-api.com/gimme/memesbrasil+MemesBR+eu_nvr');
    const d = await r.json();
    if (!d || !d.url || d.nsfw) return false;
    const embed = embedSimples(0xf39c12, '😂 ' + (d.title || 'Meme do dia').slice(0, 200), 'Fonte: r/' + (d.subreddit || 'memes'));
    embed.setImage(d.url);
    await enviarComPrioridade(canal, { embeds: [embed] }, 'normal');
    return true;
  } catch (e) { console.error('[MEME]', e.message); return false; }
}
if (!SO_PC) {
  const memePath = path.join(__dirname, 'ultimo-meme.txt');
  try { ultimoMemeAtual = fs.readFileSync(memePath, 'utf8').trim(); } catch (e) {}
  setInterval(async () => {
    if (!instanciaAtiva) return;
    const agora = new Date();
    const hoje = agora.toISOString().slice(0, 10);
    const chave = hoje + '-' + agora.getHours();
    if (agora.getHours() >= 6 && agora.getHours() <= 22 && agora.getHours() % 2 === 0 && ultimoMemeAtual !== chave) {
      ultimoMemeAtual = chave;
      try { fs.writeFileSync(memePath, chave); } catch (e) {}
      agendarSyncEstado();
      for (const guild of client.guilds.cache.values()) {
        const canal = canalPorNome(guild, /memes/);
        if (canal) await postarMeme(canal);
      }
    }
  }, 60 * 1000);
}

// XP: 10-20 por mensagem, cooldown de 1 min por pessoa
const xpPath = path.join(__dirname, 'xp.json');
let xpDados = {};
try { xpDados = JSON.parse(fs.readFileSync(xpPath, 'utf8')); } catch (e) { xpDados = {}; }
const xpCooldown = new Map();
function nivelDe(xp) { return Math.floor(Math.sqrt(xp / 100)) + 1; }
function registrarXp(message) {
  if (SO_PC || message.author.bot) return;
  const agora = Date.now();
  if (agora - (xpCooldown.get(message.author.id) || 0) < 60000) return;
  xpCooldown.set(message.author.id, agora);
  const id = message.author.id;
  const antes = nivelDe(xpDados[id] ? xpDados[id].xp : 0);
  if (!xpDados[id]) xpDados[id] = { xp: 0, nome: message.author.username };
  xpDados[id].xp += (10 + Math.floor(Math.random() * 11)) * multiplicadorXp(message.member); // v72: impulsionador 4x
  xpDados[id].nome = message.author.username;
  try { fs.writeFileSync(xpPath, JSON.stringify(xpDados)); } catch (e) {}
  agendarSyncEstado();
  const depois = nivelDe(xpDados[id].xp);
  if (depois > antes) {
    message.channel.send('🎉 <@' + id + '> subiu pro **nivel ' + depois + '**!').catch(() => {});
    // v73: cargo de nivel (5/10/20) automatico
    if (message.member) aplicarCargoNivel(message.member, depois)
      .then((cargo) => { if (cargo) message.channel.send('🎖️ <@' + id + '> ganhou o cargo **' + cargo + '**!').catch(() => {}); })
      .catch(() => {});
  }
}


// ===== Convites rastreados por fonte + recompensa pra quem convida =====
// Fonte: convite criado pelo comando (twitch/tiktok/youtube/discord).
// Pessoa: convite pessoal de um membro -> quem convidou ganha XP e cargo
// nos marcos 5/10/25. Deteccao: diff de `uses` dos convites na entrada.
const FONTES_CONVITE = ['twitch', 'tiktok', 'youtube', 'discord'];
const XP_POR_CONVITE = 100;
const CARGOS_CONVITE = [
  { total: 5, nome: '📨 Recrutador 5', cor: 0xdc2626, hoist: false },
  { total: 10, nome: '🚀 Recrutador 10', cor: 0xb91c1c, hoist: false },
  { total: 25, nome: '👑 Recrutador 25', cor: 0x7f1d1d, hoist: true },
];
function fonteConviteValida(fonte) {
  const f = String(fonte || '').toLowerCase().trim();
  return FONTES_CONVITE.includes(f) ? f : null;
}
function dadosConvitesVazios() {
  return { fontes: {}, codigos: {}, usos: {}, porPessoa: {}, entradas: {} };
}
function normalizarDadosConvites(d) {
  const base = dadosConvitesVazios();
  if (!d || typeof d !== 'object') return base;
  for (const k of Object.keys(base)) if (d[k] && typeof d[k] === 'object') base[k] = d[k];
  return base;
}
// antes: {code: uses}; depois: [{code, uses, inviterId, inviterNome, inviterBot}]
// Devolve o convite cujo uses subiu (maior subida), ou null.
function detectarConviteUsado(antes, depois) {
  let melhor = null;
  for (const inv of depois || []) {
    if (!inv || !inv.code) continue;
    const subida = (Number(inv.uses) || 0) - (Number((antes || {})[inv.code]) || 0);
    if (subida > 0 && (!melhor || subida > melhor.subida)) melhor = Object.assign({}, inv, { subida });
  }
  return melhor;
}
function cargoConvitesPara(total) {
  let escolhido = null;
  for (const c of CARGOS_CONVITE) if ((Number(total) || 0) >= c.total) escolhido = c;
  return escolhido;
}
function planoCargoConvites(total, nomesAtuais) {
  const alvo = cargoConvitesPara(total);
  const atuais = (nomesAtuais || []).filter((n) =>
    CARGOS_CONVITE.some((c) => nomeLimpoCanal(c.nome) === nomeLimpoCanal(n)));
  return {
    dar: alvo && !atuais.some((n) => nomeLimpoCanal(n) === nomeLimpoCanal(alvo.nome)) ? alvo.nome : null,
    tirar: atuais.filter((n) => !alvo || nomeLimpoCanal(n) !== nomeLimpoCanal(alvo.nome)),
  };
}
// Registra entrada. info: {membroId, membroNome, membroBot, convidadoPorId,
// convidadoPorNome, convidadoPorBot, fonte, codigo, agora}
// Nao conta: bot, autoconvite, reentrada de quem ja foi contado.
function registrarEntradaConvite(dados, info) {
  const d = normalizarDadosConvites(dados);
  const i = info || {};
  if (!i.membroId || i.membroBot) return { dados: d, contou: false, motivo: 'bot' };
  if (d.entradas[i.membroId]) return { dados: d, contou: false, motivo: 'reentrada' };
  const fonte = fonteConviteValida(i.fonte) || 'discord';
  const porPessoa = !i.convidadoPorBot && i.convidadoPorId && i.convidadoPorId !== i.membroId
    ? i.convidadoPorId : null;
  d.entradas[i.membroId] = { nome: i.membroNome || i.membroId, fonte,
    codigo: i.codigo || null, convidadoPor: porPessoa, em: Number(i.agora) || Date.now() };
  if (!porPessoa) return { dados: d, contou: true, fonte, total: 0, marco: null, xpBonus: 0 };
  if (!d.porPessoa[porPessoa]) d.porPessoa[porPessoa] = { nome: i.convidadoPorNome || porPessoa, total: 0, porFonte: {}, convidados: [] };
  const p = d.porPessoa[porPessoa];
  p.nome = i.convidadoPorNome || p.nome;
  p.total = (Number(p.total) || 0) + 1;
  p.porFonte = p.porFonte || {};
  p.porFonte[fonte] = (Number(p.porFonte[fonte]) || 0) + 1;
  p.convidados = Array.isArray(p.convidados) ? p.convidados : [];
  if (!p.convidados.includes(i.membroId)) p.convidados.push(i.membroId);
  const marco = CARGOS_CONVITE.some((c) => c.total === p.total) ? cargoConvitesPara(p.total) : null;
  return { dados: d, contou: true, fonte, convidadoPor: porPessoa, total: p.total,
    marco, xpBonus: XP_POR_CONVITE };
}
// Saida: total reflete quem ficou (anti-farm de entra-e-sai). XP nao volta.
function registrarSaidaConvite(dados, membroId) {
  const d = normalizarDadosConvites(dados);
  const entrada = d.entradas[membroId];
  if (!entrada) return { dados: d, contou: false };
  delete d.entradas[membroId];
  const por = entrada.convidadoPor;
  if (por && d.porPessoa[por]) {
    const p = d.porPessoa[por];
    p.total = Math.max(0, (Number(p.total) || 0) - 1);
    if (p.porFonte && entrada.fonte) p.porFonte[entrada.fonte] = Math.max(0, (Number(p.porFonte[entrada.fonte]) || 0) - 1);
    p.convidados = (p.convidados || []).filter((id) => id !== membroId);
    return { dados: d, contou: true, convidadoPor: por, total: p.total };
  }
  return { dados: d, contou: true, total: 0 };
}
function rankingConvites(dados, limite) {
  const d = normalizarDadosConvites(dados);
  return Object.entries(d.porPessoa)
    .map(([id, p]) => ({ id, nome: (p && p.nome) || id, total: Number(p && p.total) || 0,
      porFonte: (p && p.porFonte) || {} }))
    .filter((p) => p.total > 0)
    .sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome))
    .slice(0, limite || 10);
}
function totaisFonteConvite(dados) {
  const d = normalizarDadosConvites(dados);
  const totais = {};
  for (const f of FONTES_CONVITE) totais[f] = 0;
  for (const e of Object.values(d.entradas)) {
    const f = fonteConviteValida(e && e.fonte) || 'discord';
    totais[f]++;
  }
  return totais;
}
function textoRankingConvites(dados) {
  const lista = rankingConvites(dados, 10);
  const totais = totaisFonteConvite(dados);
  const linhas = lista.length
    ? lista.map((p, i) => '`' + (i + 1) + '.` **' + p.nome + '** — **' + p.total + '** convite(s)' +
        (cargoConvitesPara(p.total) ? ' ' + cargoConvitesPara(p.total).nome : ''))
    : ['Ninguem convidou ninguem ainda. Bora chamar a galera!'];
  linhas.push('');
  linhas.push('📊 **De onde a galera veio:** ' +
    FONTES_CONVITE.map((f) => f + ' **' + totais[f] + '**').join(' • '));
  linhas.push('🎁 Quem convida ganha **+' + XP_POR_CONVITE + ' XP** por pessoa e cargo com **5 / 10 / 25** convites.');
  return linhas.join('\n');
}
// Mescla entre PCs: entradas uniao, porPessoa maior total, fontes/codigos uniao.
function mesclarConvites(local, remoto) {
  const a = normalizarDadosConvites(local);
  const b = normalizarDadosConvites(remoto);
  const saida = dadosConvitesVazios();
  saida.fontes = Object.assign({}, b.fontes, a.fontes);
  saida.codigos = Object.assign({}, b.codigos, a.codigos);
  saida.usos = Object.assign({}, b.usos);
  for (const [code, uses] of Object.entries(a.usos)) {
    saida.usos[code] = Math.max(Number(saida.usos[code]) || 0, Number(uses) || 0);
  }
  saida.entradas = Object.assign({}, b.entradas, a.entradas);
  const ids = new Set([...Object.keys(a.porPessoa), ...Object.keys(b.porPessoa)]);
  for (const id of ids) {
    const pa = a.porPessoa[id], pb = b.porPessoa[id];
    const maior = (Number(pa && pa.total) || 0) >= (Number(pb && pb.total) || 0) ? pa : pb;
    const outro = maior === pa ? pb : pa;
    saida.porPessoa[id] = { nome: (maior && maior.nome) || id,
      total: Number(maior && maior.total) || 0,
      porFonte: Object.assign({}, outro && outro.porFonte, maior && maior.porFonte),
      convidados: [...new Set([...((outro && outro.convidados) || []), ...((maior && maior.convidados) || [])])] };
  }
  return saida;
}

const convitesPath = path.join(__dirname, 'convites.json');
let convitesDados = normalizarDadosConvites(lerArquivoJsonSeguroConvites());
function lerArquivoJsonSeguroConvites() {
  try { return JSON.parse(fs.readFileSync(convitesPath, 'utf8')); } catch (e) { return {}; }
}
function salvarConvites() {
  try { fs.writeFileSync(convitesPath, JSON.stringify(convitesDados)); } catch (e) {}
  if (typeof agendarSyncEstado === 'function') agendarSyncEstado();
}
// Foto atual dos convites do servidor (sem postar nada). Atualiza o baseline
// de uses pra proxima entrada ser detectavel pelo diff.
async function snapshotConvitesGuild(guild) {
  if (!guild || !guild.invites || !guild.invites.fetch) return [];
  try {
    const convites = await guild.invites.fetch();
    const lista = [...convites.values()].map((inv) => ({
      code: inv.code, uses: Number(inv.uses) || 0,
      inviterId: inv.inviter ? inv.inviter.id : null,
      inviterNome: inv.inviter ? inv.inviter.username : null,
      inviterBot: !!(inv.inviter && inv.inviter.bot),
    }));
    for (const inv of lista) convitesDados.usos[inv.code] = inv.uses;
    salvarConvites();
    return lista;
  } catch (e) {
    console.error('[CONVITES] Sem permissao pra ler convites (precisa Gerenciar servidor):', e.message);
    return [];
  }
}
async function iniciarConvites() {
  if (!instanciaAtiva) return;
  for (const guild of client.guilds.cache.values()) await snapshotConvitesGuild(guild);
}
async function aplicarCargoConvites(member, total) {
  if (!member || !member.guild) return null;
  const plano = planoCargoConvites(total, [...member.roles.cache.values()].map((r) => r.name));
  for (const nome of plano.tirar) {
    const cargo = member.roles.cache.find((r) => nomeLimpoCanal(r.name) === nomeLimpoCanal(nome));
    if (cargo) await member.roles.remove(cargo).catch(() => {});
  }
  if (plano.dar) {
    // Cargo de recompensa so nasce quando o marco e alcancado (lookup antes).
    let cargo = member.guild.roles.cache.find((r) => nomeLimpoCanal(r.name) === nomeLimpoCanal(plano.dar));
    if (!cargo) {
      const def = CARGOS_CONVITE.find((c) => c.nome === plano.dar);
      cargo = await member.guild.roles.create({ name: def.nome, color: def.cor, hoist: def.hoist,
        reason: 'Recompensa de convites do Golem' }).catch(() => null);
    }
    if (cargo) { await member.roles.add(cargo).catch(() => {}); return plano.dar; }
  }
  return null;
}
async function processarEntradaConvite(member) {
  if (!member || !member.guild || member.user.bot) return null;
  const antes = Object.assign({}, convitesDados.usos);
  const depois = await snapshotConvitesGuild(member.guild);
  const usado = detectarConviteUsado(antes, depois);
  if (!usado) return null; // sem baseline/diff: nao inventa quem convidou
  const fonte = fonteConviteValida(convitesDados.codigos[usado.code]) ||
    (usado.inviterBot ? 'discord' : 'discord');
  const r = registrarEntradaConvite(convitesDados, {
    membroId: member.id, membroNome: member.user.username, membroBot: member.user.bot,
    convidadoPorId: usado.inviterId, convidadoPorNome: usado.inviterNome,
    convidadoPorBot: usado.inviterBot, fonte, codigo: usado.code, agora: Date.now(),
  });
  convitesDados = r.dados;
  salvarConvites();
  const log = canalPorNome(member.guild, /so-para-adm|so para adm/);
  if (log) enviarComPrioridade(log, '📨 **' + member.user.username + '** entrou via **' + r.fonte + '**' +
    (r.convidadoPor ? ' (convidado por <@' + r.convidadoPor + '>, total ' + r.total + ')' : '') + '.',
    'silencioso').catch(() => {});
  if (r.contou && r.convidadoPor && r.xpBonus) {
    if (!xpDados[r.convidadoPor]) xpDados[r.convidadoPor] = { xp: 0, nome: usado.inviterNome || r.convidadoPor };
    xpDados[r.convidadoPor].xp += r.xpBonus;
    try { fs.writeFileSync(xpPath, JSON.stringify(xpDados)); } catch (e) {}
    const quem = await member.guild.members.fetch(r.convidadoPor).catch(() => null);
    if (quem) await aplicarCargoConvites(quem, r.total).catch(() => {});
    if (r.marco) {
      const geral = canalPorNome(member.guild, /chat-general|chat-geral/);
      if (geral) enviarComPrioridade(geral, '🎉 <@' + r.convidadoPor + '> chegou a **' + r.total +
        ' convites** e ganhou o cargo **' + r.marco.nome + '**! Bora chamar mais gente! 🚀', 'normal').catch(() => {});
    }
  }
  return r;
}
async function processarSaidaConvite(member) {
  if (!member || !member.guild || member.user.bot) return null;
  const r = registrarSaidaConvite(convitesDados, member.id);
  if (!r.contou) return r;
  convitesDados = r.dados;
  salvarConvites();
  if (r.convidadoPor) {
    const quem = await member.guild.members.fetch(r.convidadoPor).catch(() => null);
    if (quem) await aplicarCargoConvites(quem, r.total).catch(() => {});
  }
  return r;
}
async function responderConvites(message, resto) {
  const norm = normTxt(resto || '');
  const criar = norm.match(/^(criar|gera|gerar|novo|nova)\s+(twitch|tiktok|youtube|discord)$/);
  if (criar) {
    if (!ehChefe(message)) return message.reply('Criar convite rastreado so o Pedrao_PH ou o Golem_Sinistro pede, senhor.');
    const fonte = criar[2];
    const canal = canalPorNome(message.guild, /regras|boas-vindas/) ||
      canalPorNome(message.guild, /chat-general|chat-geral/) || message.channel;
    try {
      const convite = await canal.createInvite({ maxAge: 0, maxUses: 0, unique: true,
        reason: 'Convite rastreado ' + fonte + ' (Golem)' });
      convitesDados.fontes[fonte] = { code: convite.code, url: convite.url,
        criadoPor: message.author.id, criadoEm: Date.now() };
      convitesDados.codigos[convite.code] = fonte;
      convitesDados.usos[convite.code] = 0;
      salvarConvites();
      return message.reply('📨 Convite rastreado do **' + fonte + '** pronto, senhor:\n' + convite.url +
        '\nCola esse link la que eu conto quem veio por ele.');
    } catch (e) {
      return message.reply('Nao consegui criar o convite (preciso da permissao **Criar convite** no canal): ' + e.message);
    }
  }
  if (/^(fontes|links)$/.test(norm)) {
    const linhas = FONTES_CONVITE.map((f) => {
      const d = convitesDados.fontes[f];
      return '• **' + f + '**: ' + (d && d.url ? d.url : 'sem convite ainda — chefe manda `convites criar ' + f + '`');
    });
    return message.reply('📨 **Convites por fonte**\n' + linhas.join('\n'));
  }
  if (/^(meus|meu|eu)$/.test(norm)) {
    const p = convitesDados.porPessoa[message.author.id];
    const total = Number(p && p.total) || 0;
    const prox = CARGOS_CONVITE.find((c) => total < c.total);
    return message.reply('📨 Voce tem **' + total + '** convite(s) que ficaram, senhor.' +
      (prox ? ' Faltam **' + (prox.total - total) + '** pro cargo **' + prox.nome + '**.' : ' Ja pegou o cargo maximo! 👑'));
  }
  return message.reply({ embeds: [embedSimples(COR.promo, '📨 Ranking de convites',
    textoRankingConvites(convitesDados) +
    '\n\nComandos: `convites fontes` • `meus convites` • chefes: `convites criar twitch`')] });
}


// Botoes do container de convites (#anuncios): tudo ephemeral, so quem
// clicou ve — nada de notificacao nem spam no canal.
async function responderBotaoConvites(interaction, acao) {
  try {
    if (acao === 'criar') {
      const canal = canalPorNome(interaction.guild, /regras|boas-vindas/) ||
        canalPorNome(interaction.guild, /chat-general|chat-geral/) || interaction.channel;
      const convite = await canal.createInvite({ maxAge: 0, maxUses: 0, unique: true,
        reason: 'Convite pessoal de ' + interaction.user.username + ' (Golem)' });
      convitesDados.usos[convite.code] = 0;
      salvarConvites();
      return interaction.reply({ ephemeral: true,
        content: '📨 **Seu convite pessoal ta pronto, senhor!**\n' + convite.url +
          '\n➡️ Manda pros amigos: cada um que entrar e ficar te da **+100 XP**, e com **5 / 10 / 25** convites voce pega cargo de Recrutador. 🚀' });
    }
    if (acao === 'fontes') {
      const linhas = FONTES_CONVITE.map((f) => {
        const d = convitesDados.fontes[f];
        return '• **' + f + '**: ' + (d && d.url ? d.url : 'sem convite ainda — chefe manda `convites criar ' + f + '`');
      });
      return interaction.reply({ ephemeral: true,
        content: '🔗 **Convites por fonte** (de onde a galera vem)\n' + linhas.join('\n') });
    }
    if (acao === 'meus') {
      const p = convitesDados.porPessoa[interaction.user.id];
      const total = Number(p && p.total) || 0;
      const prox = CARGOS_CONVITE.find((c) => total < c.total);
      return interaction.reply({ ephemeral: true,
        content: '📨 Voce tem **' + total + '** convite(s) que ficaram, senhor.' +
          (prox ? ' Faltam **' + (prox.total - total) + '** pro cargo **' + prox.nome + '**.' : ' Ja pegou o cargo maximo! 👑') });
    }
    if (acao === 'ranking') {
      return interaction.reply({ ephemeral: true,
        embeds: [embedSimples(COR.promo, '📨 Ranking de convites', textoRankingConvites(convitesDados))] });
    }
    return interaction.reply({ ephemeral: true, content: 'Esse botao venceu, senhor. Manda `convites`.' });
  } catch (e) {
    return interaction.reply({ ephemeral: true,
      content: 'Nao consegui agora (preciso da permissao **Criar convite** no canal): ' + e.message }).catch(() => {});
  }
}


// ===== v83 final: letra, parecida, historico, modo live, pedido por voz =====
async function buscarLetra(titulo) {
  // LRCLIB: gratuito, sem chave. So pra quem clicou (efemero).
  const limpo = limparTituloBusca(titulo);
  const partes = limpo.split(/\s+-\s+/);
  const params = new URLSearchParams();
  if (partes.length >= 2) { params.set('artist_name', partes[0]); params.set('track_name', partes.slice(1).join(' - ')); }
  else params.set('q', limpo);
  const resp = await fetch('https://lrclib.net/api/search?' + params.toString(),
    { headers: { 'User-Agent': 'GolemBot (criado por Pedrao_PH)' } });
  if (!resp.ok) throw new Error('servico de letra respondeu ' + resp.status);
  const lista = await resp.json();
  const achada = (Array.isArray(lista) ? lista : []).find((x) => x && (x.plainLyrics || x.syncedLyrics));
  if (!achada) return null;
  return { titulo: (achada.artistName ? achada.artistName + ' - ' : '') + (achada.trackName || limpo),
           letra: String(achada.plainLyrics || ''),
           sincronizada: String(achada.syncedLyrics || '') };
}
async function buscarParecida(track) {
  const consulta = consultaParecida(track && track.title);
  if (!consulta) return null;
  const data = await runYtDlpJson(['--flat-playlist', '--dump-single-json', '--no-warnings',
    'ytsearch8:' + consulta], 60000);
  const atual = limparTituloBusca(track.title).toLowerCase();
  for (const e of (data.entries || [])) {
    if (!e || !e.id || !ehMusicaDeVerdade(e)) continue;
    if (limparTituloBusca(e.title).toLowerCase() === atual) continue;
    const url = 'https://www.youtube.com/watch?v=' + e.id;
    if (url === track.url) continue;
    return { title: e.title || 'Sem titulo', url, duration: Number(e.duration) || null,
             thumbnail: e.thumbnail || thumbYouTube(url) };
  }
  return null;
}
function payloadHistorico(session) {
  const hist = (session && session.historico) || [];
  if (!hist.length) return { content: '🕘 Histórico vazio ainda, senhor. Quando uma música terminar, ela aparece aqui.' };
  const linhas = hist.slice(0, 10).map((h, i) => '`' + (i + 1) + '.` **' +
    String(h.title).replace(/[|*_`~]/g, '').slice(0, 80) + '**' +
    (h.pedidoPorNome ? ' — pedido por ' + h.pedidoPorNome : ''));
  const select = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId('mus_historico')
      .setPlaceholder('🕘 Escolhe uma do histórico')
      .addOptions(hist.slice(0, 25).map((h, i) => ({
        label: String(h.title).replace(/[|*_`~]/g, '').slice(0, 100) || 'Sem titulo',
        value: String(i), emoji: '🕘',
        description: 'Tocar de novo ou guardar na sua lista',
      }))));
  return { embeds: [embedSimples(COR.musica, '🕘 Últimas tocadas', linhas.join('\n'))],
           components: [select] };
}

// --- Escuta do canal de voz (modo live + pedido por voz) ---
// Precisa entrar sem selfDeaf pra receber audio/fala. So liga quando o
// chefe liga modo live ou pedido por voz (voz DESLIGADO por padrao).
//
// v89 (bug ao vivo do senhor: "so respondeu uma vez e colocou musica
// aleatoria"): a captura ficava PRESA durante transcricao + IA + busca
// (dezenas de segundos) e toda fala nesse meio era descartada calada;
// o stream de audio tambem nao era destruido no fim, e o
// @discordjs/voice devolve a MESMA assinatura morta no proximo
// subscribe. Agora: captura e processamento sao separados (fila por
// pessoa), o stream e destruido sempre, a musica abaixa enquanto a
// pessoa fala, tudo fica registrado em voz.log e, em duvida, ele
// confirma antes de tocar em vez de tocar qualquer uma.
function vozLog(linha) {
  try {
    const arq = path.join(__dirname, 'voz.log');
    try {
      if (fs.existsSync(arq) && fs.statSync(arq).size > 1024 * 1024) {
        fs.renameSync(arq, path.join(__dirname, 'voz-velho.log'));
      }
    } catch (_) {}
    fs.appendFileSync(arq, '[' + new Date().toISOString() + '] ' +
      String(linha).replace(/\s+/g, ' ').slice(0, 500) + '\n');
  } catch (_) {}
}
async function garantirEscuta(session, guild) {
  if (!session) return false;
  const canal = guild && session.voiceChannelId
    ? guild.channels.cache.get(session.voiceChannelId) : null;
  if (!canal) throw new Error('canal de voz nao encontrado');
  const connection = joinVoiceChannel({
    channelId: canal.id, guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator, selfDeaf: false,
  });
  await entersState(connection, VoiceConnectionStatus.Ready, 15000);
  session.connection = connection;
  connection.subscribe(session.player);
  if (session.escutaConnection === connection && session.escutando) return true;
  session.escutaConnection = connection;
  session.escutando = true;
  connection.on('stateChange', (_antes, depois) => {
    if (depois && (depois.status === VoiceConnectionStatus.Destroyed ||
        depois.status === VoiceConnectionStatus.Disconnected)) {
      // Conexao caiu: marca pra escuta ser refeita pelo vigia abaixo,
      // em vez de fingir que continua ouvindo pra sempre.
      if (session.escutaConnection === connection) session.escutando = false;
      vozLog('conexao de voz ' + depois.status + ' — escuta sera refeita');
    }
  });
  const receiver = connection.receiver;
  receiver.speaking.on('start', (userId) => {
    try {
      const donoId = guild.ownerId;
      // v91: modo live SO reage ao dono do servidor (Ivan) falando —
      // qualquer outra pessoa no voz NAO abaixa nada. Cada abaixada fica
      // registrada no voz.log com quem disparou, pra provar.
      if (session.modoLive && userId === donoId && !session.donoFalando) {
        session.donoFalando = true;
        session.donoFalandoEm = Date.now();
        if (session.timerLive) clearTimeout(session.timerLive);
        vozLog('ABAIXOU modo-live: dono do servidor (' + userId + ') falou');
        aplicarVolume(session);
      } else if (session.modoLive && userId === donoId) {
        session.donoFalandoEm = Date.now();
        if (session.timerLive) clearTimeout(session.timerLive);
      }
      if (session.pedidoVoz && userId !== client.user.id) {
        capturarFalaVoz(session, guild, userId).catch((e) => {
          vozLog('erro captura ' + userId + ': ' + (e && e.message));
          console.error('[VOZ]', e && e.message);
        });
      }
    } catch (e) { console.error('[VOZ]', e && e.message); }
  });
  receiver.speaking.on('end', (userId) => {
    if (userId === guild.ownerId && session.donoFalando) {
      if (session.timerLive) clearTimeout(session.timerLive);
      // v91 anti-oscilacao: so volta depois de 2,5s de silencio do dono
      // (era 800ms: abaixava/aumentava a cada pausa entre palavras).
      session.timerLive = setTimeout(() => {
        session.donoFalando = false;
        vozLog('VOLTOU modo-live: dono parou de falar');
        aplicarVolume(session);
      }, 2500);
      if (session.timerLive.unref) session.timerLive.unref();
    }
  });
  vozLog('escuta ligada no canal ' + canal.id);
  return true;
}
// Vigia da escuta: se a conexao cair ou a escuta se perder, refaz sozinho.
const vigiaEscuta = setInterval(() => {
  for (const session of sessions.values()) {
    try {
      // v90: cura volume preso (abaixado sem captura, dono "falando" velho)
      if (session.abaixandoVoz && !session.capturasAtivas) {
        session.abaixandoVoz = false; aplicarVolume(session);
      }
      if (session.donoFalando && Date.now() - (session.donoFalandoEm || 0) > 15000) {
        session.donoFalando = false; aplicarVolume(session);
      }
      if (!session.pedidoVoz && !session.modoLive) continue;
      const guild = session.guildRef ||
        (session.guildId ? client.guilds.cache.get(session.guildId) : null);
      if (!guild) continue;
      const estado = session.connection && session.connection.state &&
        session.connection.state.status;
      if (!session.escutando || estado !== VoiceConnectionStatus.Ready) {
        garantirEscuta(session, guild).catch((e) =>
          vozLog('vigia nao conseguiu reescutar: ' + (e && e.message)));
      }
    } catch (_) {}
  }
}, 20000);
if (vigiaEscuta.unref) vigiaEscuta.unref();

const filasVoz = new Map(); // guild:user -> { capturando, fila: [], processando }
const esperandoTrecho = new Map();
const confirmacoesVoz = new Map(); // token -> { tracks, pedido, userId, guildId, expira }
const dmTocando = new Map(); // token -> musica da DM 'tocando agora'
function estadoFilaVoz(chave) {
  let e = filasVoz.get(chave);
  if (!e) { e = { capturando: false, fila: [], processando: false, ultimoAviso: 0 }; filasVoz.set(chave, e); }
  return e;
}
async function capturarFalaVoz(session, guild, userId) {
  const chave = guild.id + ':' + userId;
  const estado = estadoFilaVoz(chave);
  if (estado.capturando) return; // ja capturando esta fala
  estado.capturando = true;
  // v90: NAO abaixa no primeiro som. So abaixa com pedido por voz ligado
  // E fala de verdade confirmada (energia sustentada, ver decoder abaixo);
  // ruido/clique/tecla nao mexe no volume. E o watchdog garante a volta.
  session.capturasAtivas = (session.capturasAtivas || 0) + 1;
  let energiaFalaMs = 0;
  const abaixarSeFala = () => {
    // v92: sem o extra 'Abaixar musica quando falar' ligado no Menu,
    // NUNCA abaixa — nem com pedido por voz ligado e fala de verdade.
    let abaixarLigado = false;
    try { abaixarLigado = typeof extraLigado === 'function' && extraLigado('abaixarVoz'); } catch (_) {}
    if (!abaixarLigado || !session.pedidoVoz || session.abaixandoVoz || !ehFalaDeVerdade(energiaFalaMs)) return;
    session.abaixandoVoz = true;
    vozLog('ABAIXOU pedido-voz: fala de verdade de ' + userId);
    aplicarVolume(session);
    if (session.timerRestaurarVoz) clearTimeout(session.timerRestaurarVoz);
    session.timerRestaurarVoz = setTimeout(() => {
      // Watchdog: mesmo se a captura travar, o volume volta sozinho.
      session.abaixandoVoz = false; aplicarVolume(session);
    }, 7000);
    if (session.timerRestaurarVoz.unref) session.timerRestaurarVoz.unref();
  };
  let opus = null; let decoder = null;
  try {
    const prism = require('prism-media'); // ja vem no instalador
    opus = session.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 600 }, // v113: 900ms de silencio era espera pura no comando; janela de chamada (15s) cobre fala picotada do dono
    });
    decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
    const pedacos = [];
    let total = 0;
    let ultimoDado = Date.now();
    const inicio = Date.now();
    const MAX_PCM = 48000 * 2 * 2 * 12; // 12s no maximo
    await new Promise((resolve) => {
      let acabou = false;
      const fim = () => { if (!acabou) { acabou = true; clearInterval(vigia); resolve(); } };
      const vigia = setInterval(() => {
        // Fala acabou (sem audio novo) ou teto de tempo: encerra a
        // captura mesmo se o stream nao fechar sozinho (musica vazando
        // no microfone mantinha o stream aberto pra sempre).
        if (Date.now() - inicio > 12000) return fim();
        if (total > 0 && Date.now() - ultimoDado > 1400) return fim();
        if (total === 0 && Date.now() - inicio > 4000) return fim();
      }, 250);
      if (vigia.unref) vigia.unref();
      opus.pipe(decoder);
      decoder.on('data', (d) => {
        ultimoDado = Date.now();
        if (total < MAX_PCM) { pedacos.push(d); total += d.length; }
        // Energia do pedaco: fala de verdade sustenta volume; ruido curto nao.
        if (!session.abaixandoVoz && session.pedidoVoz) {
          let soma = 0; const n = Math.floor(d.length / 2);
          for (let i = 0; i < n; i += 4) { const v = d.readInt16LE(i * 2); soma += v * v; }
          const rms = n ? Math.sqrt(soma / Math.ceil(n / 4)) : 0;
          if (rms > 600) { energiaFalaMs += (n / 96000) * 1000; abaixarSeFala(); }
        }
      });
      decoder.on('end', fim);
      decoder.on('error', fim);
      opus.on('end', fim);
      opus.on('error', fim);
      opus.on('close', fim);
    });
    const pcm = Buffer.concat(pedacos);
    if (pcm.length >= 48000) { // pelo menos ~0,25s de audio
      estado.fila.push(pcm);
      if (estado.fila.length > 3) estado.fila.shift(); // fica com as ultimas
      processarFilaVoz(session, guild, userId).catch((e) =>
        vozLog('erro fila ' + userId + ': ' + (e && e.message)));
    }
  } finally {
    // Destruir SEMPRE: assinatura viva no receiver faz o proximo
    // subscribe devolver o stream morto e ele nunca mais ouve a pessoa.
    try { if (opus && decoder) opus.unpipe(decoder); } catch (_) {}
    try { if (decoder) decoder.destroy(); } catch (_) {}
    try { if (opus) opus.destroy(); } catch (_) {}
    estado.capturando = false;
    session.capturasAtivas = Math.max(0, (session.capturasAtivas || 1) - 1);
    if (!session.capturasAtivas && session.abaixandoVoz) {
      // Volta na hora que a fala acaba (v90; era +600ms e podia prender).
      session.abaixandoVoz = false;
      vozLog('VOLTOU pedido-voz: fala de ' + userId + ' acabou');
      if (session.timerRestaurarVoz) { clearTimeout(session.timerRestaurarVoz); session.timerRestaurarVoz = null; }
      aplicarVolume(session);
    }
  }
}
// v93 (dono nao era obedecido): a transcricao rodava em paralelo por
// pessoa e disputava CPU — a fala do Golem_Sinistro levava ate 42s e
// saia picotada, nunca virando comando. Agora fila UNICA: uma
// transcricao por vez, fala curta (comando) passa na frente de fala
// longa (conversa/letra), fala longa demais nem transcreve e fala
// velha na fila e descartada. Quem comanda e o PC principal: ouve
// qualquer pessoa no canal, sem motor no PC de quem fala.
const filaTranscricaoVoz = [];
let processandoTranscricaoVoz = false;
let transcricaoJobInicioEm = 0; // v107 vigia de autocorrecao
let geracaoTranscricaoVoz = 0; // v107: invalida loop de transcricao preso
const ultimaChamadaVoz = new Map(); // guild:user -> ts da ultima chamada "Golem"
async function processarFilaVoz(session, guild, userId) {
  const chave = guild.id + ':' + userId;
  const estado = estadoFilaVoz(chave);
  while (estado.fila.length) {
    filaTranscricaoVoz.push({ session, guild, userId, pcm: estado.fila.shift(), criadoEm: Date.now() });
  }
  if (processandoTranscricaoVoz) return;
  processandoTranscricaoVoz = true;
  const geracaoVoz = geracaoTranscricaoVoz; // v107
  try {
    while (filaTranscricaoVoz.length) {
      // v99: comando curto na frente; conversa longa vai pro fim da fila
      filaTranscricaoVoz.sort((a, b) =>
        ((a.pcm.length > 48000 * 4 * 4.5 ? 1 : 0) - (b.pcm.length > 48000 * 4 * 4.5 ? 1 : 0)) ||
        (a.pcm.length - b.pcm.length));
      if (geracaoVoz !== geracaoTranscricaoVoz) return; // v107 loop preso invalidado
      const job = filaTranscricaoVoz.shift();
      transcricaoJobInicioEm = Date.now(); // v107
      const { session, guild, userId } = job;
      const chave = guild.id + ':' + userId;
      const estado = estadoFilaVoz(chave);
      const pcm = job.pcm;
      const duracaoNum = pcm.length / (48000 * 4);
      const esperando = esperandoTrecho.get(chave);
      if (Date.now() - job.criadoEm > (duracaoNum > 4.5 ? 12000 : 25000)) {
        vozLog(userId + ' fala velha na fila descartada (' + duracaoNum.toFixed(1) + 's)');
        continue;
      }
      // v99: fala longa nao e mais jogada fora inteira (o comando do
      // dono vinha no comeco dela): transcreve os primeiros 7s.
      let pcmTranscrever = pcm;
      if (duracaoNum > 8.5 && !(esperando && Date.now() - esperando < 45000)) {
        pcmTranscrever = pcm.slice(0, 48000 * 4 * 7);
        vozLog(userId + ' fala longa ' + duracaoNum.toFixed(1) + 's cortada nos primeiros 7s');
      }
      const t0 = Date.now();
      // v115: fala que demora >4,5s pra transcrever (local lento pos
      // limite da nuvem: 12,4s no log) nao segura a fila — o proximo
      // comando anda; a transcricao abandonada termina em segundo plano.
      const texto = await Promise.race([
        transcreverFala(pcmTranscrever, { session, userId }).catch(() => null),
        new Promise((r) => setTimeout(() => r('__lenta__'), 4500)),
      ]);
      if (texto === '__lenta__') {
        vozLog(userId + ' transcricao lenta demais (>4,5s), fila liberada pro proximo comando');
        continue;
      }
      const duracao = duracaoNum.toFixed(1);
      if (!texto) { vozLog(userId + ' fala ' + duracao + 's sem transcricao'); continue; }
      vozLog(userId + ' fala ' + duracao + 's ouvi: "' + texto + '" (' +
        (Date.now() - t0) + 'ms)');
      // Confirmacao pendente ("toco essa?") responde com sim/nao falado.
      const pendente = [...confirmacoesVoz.entries()]
        .find(([, c]) => c.userId === userId && c.guildId === guild.id && c.expira > Date.now());
      const chamadaVoz = temPalavraChamada(texto);
      const norm = chamadaVoz ? normalizarFala(chamadaVoz.resto) : normalizarFala(texto);
      // v93: com confirmacao pendente DESTA pessoa, "sim, toca" curto
      // confirma mesmo sem repetir "Golem" (ouvido ao vivo e ignorado).
      const respCurta = norm.split(' ').length <= 4;
      if (pendente && respCurta && /^(sim|confirma|confirmo|toca|toca essa|pode|pode tocar|isso|essa|quero|manda|vai)( toca| essa| pode| sim)?( s)?$/.test(norm)) {
        confirmacoesVoz.delete(pendente[0]);
        vozLog(userId + ' confirmou por voz: ' + pendente[1].tracks[0].title);
        await tocarTracksVozConfirmadas(session, guild, userId, pendente[1]);
        continue;
      }
      if (pendente && respCurta && /^(nao|cancela|cancelar|para|esquece|nada|errado|nao era isso)$/.test(norm)) {
        confirmacoesVoz.delete(pendente[0]);
        vozLog(userId + ' cancelou por voz: ' + pendente[1].tracks[0].title);
        if (session.textChannel) enviarTemporario(session.textChannel,
          '🎙️ Beleza, nao toquei **' + pendente[1].tracks[0].title + '**. Fala de novo o que voce quer.',
          TEMPO_AVISO.curto).catch(() => {});
        continue;
      }
      if (chamadaVoz || ehSoChamadaVoz(texto)) ultimaChamadaVoz.set(chave, Date.now());
      let cmd = parseComandoVoz(texto); // so age com "golem ..." ativando
      if (!cmd && !chamadaVoz && Date.now() - (ultimaChamadaVoz.get(chave) || 0) < 15000 &&
          normalizarFala(texto).split(' ').length <= 8) {
        // v99: pedaco seguinte de quem acabou de chamar "Golem"
        cmd = parseComandoVoz('golem ' + texto);
        // v102: "e..." solto na janela nao vira pedido de tocar (log ao vivo)
        if (cmd && cmd.acao === 'tocar' && String(cmd.pedido || '').length < 3) cmd = null;
        // v106 (log ao vivo): "Golem" sozinho e letra de uma palavra
        // ("vazio") na janela viravam pedido de tocar e entupiam o dono
        // de confirmacao. Na janela, tocar so com verbo ou 2+ palavras.
        if (cmd && cmd.acao === 'tocar' &&
            normalizarFala(texto).split(' ').filter(Boolean).length < 2) cmd = null;
        if (cmd) vozLog(userId + ' comando na janela da chamada: "' + texto + '"');
      }
      if (!cmd && chamadaVoz) {
        // v113: IA so pro resto nao entendido e com teto de 3,5s —
        // comando simples do parser nunca espera IA.
        cmd = await Promise.race([
          interpretarComandoVozIA(texto).catch(() => null),
          new Promise((r) => setTimeout(() => r(null), 3500)),
        ]);
        if (cmd) { cmd.veioIA = true; vozLog(userId + ' IA entendeu como ' + cmd.acao + ' pedido="' + (cmd.pedido || '') + '"'); }
      }
      if (!cmd) {
        const espera = esperandoTrecho.get(chave);
        if (espera && Date.now() - espera < 45000) {
          esperandoTrecho.delete(chave);
          await procurarPorTrechoCantado(session, guild, userId, texto);
          continue;
        }
        // Chamou "Golem" e nao entendi: avisa no chat marcando quem
        // falou (regra do senhor), em vez de tocar aleatorio ou calar.
        if (chamadaVoz &&
            Date.now() - estado.ultimoAviso > 10000 && session.textChannel) {
          estado.ultimoAviso = Date.now();
          vozLog(userId + ' NAO ENTENDI: "' + texto + '"');
          enviarTemporario(session.textChannel, {
            content: '🎙️ <@' + userId + '> nao entendi o que voce falou por voz. ' +
              'Ouvi: "' + texto.slice(0, 120) + '". Fala de novo de outro jeito, ' +
              'tipo "Golem, toca <musica ou banda>".',
            allowedMentions: { users: [userId] },
          }, TEMPO_AVISO.curto).catch(() => {});
        }
        continue;
      }
      vozLog(userId + ' comando ' + cmd.acao + (cmd.pedido ? ' pedido="' + cmd.pedido + '"' : '') +
        ' (fim da fala -> comando em ' + (Date.now() - job.criadoEm) + 'ms)');
      temposLog('comando-voz ' + cmd.acao + ' em ' + (Date.now() - job.criadoEm) + 'ms');
      // v113: executar NAO segura a fila de transcricao (busca de musica
      // nova travava o proximo comando de todo mundo).
      executarComandoVoz(session, guild, userId, cmd, texto)
        .catch((e) => vozLog('erro executando comando ' + cmd.acao + ': ' + (e && e.message)));
    }
  } finally {
    if (geracaoVoz === geracaoTranscricaoVoz) processandoTranscricaoVoz = false;
    transcricaoJobInicioEm = 0;
  }
}
async function tocarTracksVozConfirmadas(session, guild, userId, pendente) {
  const membro = guild.members.cache.get(userId);
  const nome = membro ? membro.user.username : 'alguem';
  const tracks = pendente.tracks;
  tracks.forEach((t) => { t.pedidoPor = userId; t.pedidoPorNome = nome; });
  registrarPedido(userId, nome, tracks);
  const estavaParado = !session.current && !session.queue.length;
  session.queue.push(...tracks);
  saveQueueState(guild.id);
  if (session.textChannel) enviarTemporario(session.textChannel,
    '🎙️ Confirmado, **' + nome + '**: **' + tracks[0].title + '** na fila.',
    TEMPO_AVISO.curto).catch(() => {});
  if (estavaParado) playNext(guild.id);
  else enviarPainelMusica(session, session.current);
}
// [v89-voz-core-inicio]
// Prepara o audio 16k mono pro reconhecedor: apara silencio das pontas
// e normaliza o volume (fala baixinha vira fala audivel; estouro cai).
function prepararPcmVoz(pcm16) {
  const n = Math.floor((pcm16 ? pcm16.length : 0) / 2);
  if (!n) return { pcm: Buffer.alloc(0), rms: 0, rmsAtivo: 0, pico: 0, ganho: 1 };
  let soma = 0; let pico = 0;
  for (let i = 0; i < n; i++) {
    const v = pcm16.readInt16LE(i * 2);
    soma += v * v;
    if (Math.abs(v) > pico) pico = Math.abs(v);
  }
  const rms = Math.sqrt(soma / n);
  // v104 (dono soa bem pro senhor, mas chega fraco ao bot): o ganho era
  // calculado sobre a fala INTEIRA (silencio e musica junto) e estourava
  // em tanh — a transcricao virava "E ai" em fala longa. Agora mede so
  // os trechos de fala (quadros de 20ms), filtra o ruido de fundo entre
  // eles e levanta a voz da pessoa ate o nivel que o reconhecedor entende.
  const QUADRO = 320; // 20ms a 16kHz
  const quadros = [];
  for (let q = 0; q * QUADRO < n; q++) {
    const a = q * QUADRO, b = Math.min(n, a + QUADRO);
    let sq = 0;
    for (let i = a; i < b; i++) { const v = pcm16.readInt16LE(i * 2); sq += v * v; }
    quadros.push(Math.sqrt(sq / Math.max(1, b - a)));
  }
  const ordenados = [...quadros].sort((a, b) => a - b);
  const ruido = ordenados[Math.floor(ordenados.length * 0.2)] || 0;
  const picoQuadro = ordenados[ordenados.length - 1] || 0;
  const limiarAtivo = Math.max(8, ruido * 3, picoQuadro * 0.08);
  let somaAtiva = 0, amostrasAtivas = 0, primeiro = -1, ultimo = -1;
  quadros.forEach((rq, q) => {
    if (rq >= limiarAtivo) {
      if (primeiro < 0) primeiro = q;
      ultimo = q;
      somaAtiva += rq * rq * QUADRO; amostrasAtivas += QUADRO;
    }
  });
  const rmsAtivo = amostrasAtivas ? Math.sqrt(somaAtiva / amostrasAtivas) : rms;
  let ini = 0, fim = n - 1;
  if (primeiro >= 0) {
    ini = Math.max(0, primeiro * QUADRO - 2400); // 0,15s de respiro
    fim = Math.min(n - 1, (ultimo + 1) * QUADRO + 2400);
  }
  const ganho = Math.max(1, Math.min(80, 3500 / Math.max(rmsAtivo, 1),
    pico > 0 ? 20000 / pico : 80)); // v108: 8000/150x saturava a voz fraca do dono e o ruido junto (log 02:35-02:39: ganho 90-150x virando 'vazio'/'e a gente vai...'); alvo menor levanta sem estourar
  const saida = Buffer.alloc((fim - ini + 1) * 2);
  // Passa-alta suave (~75Hz): tira ronco/vento que o ganho amplificava.
  let xAnt = 0, yAnt = 0;
  for (let i = ini; i <= fim; i++) {
    const bruto0 = pcm16.readInt16LE(i * 2);
    const filtrado = 0.97 * (yAnt + bruto0 - xAnt);
    xAnt = bruto0; yAnt = filtrado;
    // Porta de ruido: quadro bem abaixo da fala cai pra 15% antes do
    // ganho, pra musica/ruido entre as palavras nao virar alucinacao.
    const rq = quadros[Math.floor(i / QUADRO)] || 0;
    const porta = rq >= limiarAtivo * 0.6 ? 1 : 0.15;
    const bruto = filtrado * ganho * porta;
    const v = Math.round(Math.tanh(bruto / 28000) * 28000);
    saida.writeInt16LE(Math.max(-32768, Math.min(32767, v)), (i - ini) * 2);
  }
  return { pcm: saida, rms: Math.round(rms), rmsAtivo: Math.round(rmsAtivo),
    pico, ganho: Math.round(ganho * 10) / 10 };
}
// O que foi pedido tem a ver com o que a busca achou? Se nao tiver,
// e duvida: confirma antes de tocar (nada de musica aleatoria).
function similaridadePedido(pedido, titulo) {
  const parar = new Set(['musica', 'official', 'audio', 'video', 'lyrics', 'letra',
    'clipe', 'ao', 'vivo', 'live', 'hd', 'remix', 'feat', 'the', 'de', 'da', 'do']);
  const tokens = (t) => normalizarFala(t).split(' ')
    .filter((x) => x && !parar.has(x) && (x.length >= 3 || x === 'ac' || x === 'dc'));
  const p = tokens(pedido);
  const t = [...new Set(tokens(titulo))];
  if (!p.length) return 0;
  // v93: parecido conta (electrofunk x eletrofunk ouvido ao vivo deu
  // semelhanca 0 e ele pediu confirmacao em vez de tocar).
  const dobra = (x) => x.replace(/ph/g, 'f').replace(/y/g, 'i')
    .replace(/ct/g, 't').replace(/(.)\1+/g, '$1');
  const dist = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1,
        d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    return d[a.length][b.length];
  };
  const casa = (x) => t.some((y) => y === x || dobra(y) === dobra(x) ||
    (x.length >= 5 && (y.includes(x) || x.includes(y))) ||
    (x.length >= 6 && Math.abs(x.length - y.length) <= 2 && dist(dobra(x), dobra(y)) <= 2));
  const acertos = p.filter(casa).length;
  return acertos / p.length;
}
function ehAlucinacaoVoz(texto) {
  const t = normalizarFala(texto);
  if (!t) return true;
  if (/^(musica|musica tocando|som|ruido|silencio|aplausos|risos|vazio|sem fala|sem audio|nada)$/.test(t)) return true; // v108: Gemini respondia literalmente 'vazio' (instrucao antiga) e o bot aceitava como fala do dono, sem cair pro local
  // v108: eco do prompt de vocabulario nao e fala (log: 'Golem, toca,
  // proxima, pausa, continua, guarda essa, minha lista, volume' executou guardarEssa)
  if (/golem toca proxima pausa continua/.test(t) || /toca proxima pausa continua guarda essa/.test(t)) return true;
  const palavras = t.split(' ');
  if (palavras.length >= 8) {
    const unicas = new Set(palavras);
    if (unicas.size <= 3) return true; // "a vela a vela a vela..." ouvido ao vivo
  }
  return false;
}
function escolherModeloWhisper(nomes) {
  const lista = (nomes || []).filter((n) => /^ggml.*\.bin$/i.test(n));
  const prioridade = [/base/i, /small/i, /medium/i, /tiny/i]; // v100: base residente DE VERDADE (o small orfao segurava a porta e levava 6-14s nesta CPU; o base nunca tinha rodado)
  for (const re of prioridade) {
    const achado = lista.find((n) => re.test(n));
    if (achado) return achado;
  }
  return lista[0] || null;
}
function montarPromptVoz(nomesConhecidos) {
  const base = 'Golem, toca, coloca, bota, proxima, pula, pausa, continua, para, ' +
    'anterior, guarda essa, minha lista, volume, parecida, repete, letra, fila, surpresa, capricha'; // v99: prompt curto = transcreve rapido
  const nomes = [...new Set((nomesConhecidos || [])
    .map((n) => String(n || '').split(/\s+-\s+/)[0].trim())
    .filter((n) => n.length >= 3 && n.length <= 40))].slice(0, 25);
  return (base + (nomes.length ? ', ' + nomes.slice(0, 8).join(', ') : '')).slice(0, 320);
}
// [v89-voz-core-fim]
function nomesConhecidosVoz(session, userId) {
  const nomes = [];
  try {
    const reg = historicoPedidosDados.usuarios[String(userId)];
    if (reg) {
      for (const m of Object.values(reg.musicas || {})) nomes.push(m.titulo);
      for (const a of Object.keys(reg.artistas || {})) nomes.push(a);
    }
    for (const item of itensListaPermanente(userId)) nomes.push(item.titulo);
    if (session && session.current) nomes.push(session.current.title);
    for (const t of ((session && session.queue) || []).slice(0, 5)) nomes.push(t.title);
  } catch (_) {}
  return nomes;
}
// Reconhecedor gratuito LOCAL no PC: 1) whisper.cpp se estiver na pasta
// (whisper-cli.exe/main.exe + modelo ggml*.bin); 2) fala do Windows
// (System.Speech, pt-BR se instalado). Sem nenhum dos dois: avisa claro
// o que falta, nunca finge que entendeu.
function acharWhisper() {
  const pastas = [__dirname, path.join(__dirname, 'whisper'),
    path.join(__dirname, 'whisper', 'Release')];
  const nomes = ['whisper-cli.exe', 'main.exe', 'whisper-cli', 'main'];
  let exe = null;
  for (const pasta of pastas) {
    exe = nomes.map((n) => path.join(pasta, n)).find((c) => fs.existsSync(c));
    if (exe) break;
  }
  if (!exe) return null;
  for (const pasta of pastas) {
    try {
      const modelo = escolherModeloWhisper(fs.readdirSync(pasta));
      if (modelo) return { exe, modelo: path.join(pasta, modelo) };
    } catch (_) {}
  }
  return null;
}
// Reconhecedor de fala GRATUITO (whisper.cpp, licenca MIT; modelo Whisper
// da OpenAI, licenca MIT): o programa vai junto no pacote/instalador e o
// modelo (57 MB) o proprio Golem baixa sozinho na primeira vez, direto da
// fonte oficial. Ninguem instala nada na mao. Atualizacao automatica traz
// este codigo, entao PC antigo tambem ganha o reconhecedor sozinho.
const WHISPER_ZIP_URL = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip';
const WHISPER_MODELO_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin';
const WHISPER_MODELO_NOME = 'ggml-base-q5_1.bin';
// v89: modelo MAIOR (small) entende portugues e nome de banda bem
// melhor que o base. Baixa sozinho em segundo plano (190 MB, uma vez);
// enquanto nao chega, o base continua atendendo.
const WHISPER_MODELO_MAIOR_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin';
const WHISPER_MODELO_MAIOR_NOME = 'ggml-small-q5_1.bin';
let baixandoModeloMaior = false;
let ultimaTentativaModeloMaior = 0;
function baixarModeloMaiorEmSegundoPlano() {
  if (process.platform !== 'win32' || baixandoModeloMaior) return;
  const destino = path.join(__dirname, 'whisper', WHISPER_MODELO_MAIOR_NOME);
  try { if (fs.existsSync(destino) && fs.statSync(destino).size > 100 * 1024 * 1024) return; } catch (_) {}
  if (Date.now() - ultimaTentativaModeloMaior < 6 * 60 * 60 * 1000) return;
  ultimaTentativaModeloMaior = Date.now();
  baixandoModeloMaior = true;
  (async () => {
    try {
      fs.mkdirSync(path.join(__dirname, 'whisper'), { recursive: true });
      vozLog('baixando modelo de fala maior (small) em segundo plano');
      await baixarArquivo(WHISPER_MODELO_MAIOR_URL, destino);
      vozLog('modelo de fala maior pronto: ' + WHISPER_MODELO_MAIOR_NOME);
    } catch (e) {
      vozLog('modelo maior nao baixou agora: ' + e.message + ' (segue com o base)');
    } finally { baixandoModeloMaior = false; }
  })();
}
let baixandoReconhecedor = null;
let ultimaTentativaReconhecedor = 0;
function baixarArquivo(url, destino) {
  return new Promise((resolve, reject) => {
    const https = require('https');
    const seguir = (u, voltas) => {
      https.get(u, { headers: { 'User-Agent': 'GolemBot' } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (voltas > 6) return reject(new Error('redirecionamento demais'));
          return seguir(res.headers.location, voltas + 1);
        }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
        const tmp = destino + '.baixando';
        const arq = fs.createWriteStream(tmp);
        res.pipe(arq);
        arq.on('finish', () => arq.close(() => {
          try { fs.renameSync(tmp, destino); resolve(); }
          catch (e) { reject(e); }
        }));
        arq.on('error', reject);
        res.on('error', reject);
      }).on('error', reject);
    };
    seguir(url, 0);
  });
}
async function garantirReconhecedor() {
  const pronto = acharWhisper();
  if (pronto) { baixarModeloMaiorEmSegundoPlano(); return pronto; }
  if (process.platform !== 'win32') return null;
  if (baixandoReconhecedor) return baixandoReconhecedor;
  if (Date.now() - ultimaTentativaReconhecedor < 10 * 60 * 1000) return null;
  ultimaTentativaReconhecedor = Date.now();
  baixandoReconhecedor = (async () => {
    try {
      const pasta = path.join(__dirname, 'whisper');
      fs.mkdirSync(pasta, { recursive: true });
      const exe = path.join(pasta, 'whisper-cli.exe');
      if (!fs.existsSync(exe)) {
        console.log('[VOZ] Baixando o reconhecedor de fala gratuito (programa)...');
        const zip = path.join(pasta, 'whisper-bin-x64.zip');
        await baixarArquivo(WHISPER_ZIP_URL, zip);
        const r = await rodarComando('powershell',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
           "Expand-Archive -LiteralPath '" + zip.replace(/'/g, "''") +
           "' -DestinationPath '" + pasta.replace(/'/g, "''") + "' -Force"], 120000);
        if (!r.ok) throw new Error('nao consegui abrir o pacote do reconhecedor');
        const release = path.join(pasta, 'Release');
        if (fs.existsSync(release)) {
          for (const nome of fs.readdirSync(release)) {
            try { fs.renameSync(path.join(release, nome), path.join(pasta, nome)); } catch (_) {}
          }
        }
        try { fs.unlinkSync(zip); } catch (_) {}
      }
      const modelo = path.join(pasta, WHISPER_MODELO_NOME);
      if (!fs.existsSync(modelo)) {
        console.log('[VOZ] Baixando o modelo de fala em portugues (57 MB, uma vez so)...');
        await baixarArquivo(WHISPER_MODELO_URL, modelo);
      }
      const w = acharWhisper();
      if (w) console.log('[VOZ] Reconhecedor de fala pronto neste PC.');
      return w;
    } catch (e) {
      console.error('[VOZ] Nao consegui baixar o reconhecedor:', e.message);
      return null;
    } finally {
      baixandoReconhecedor = null;
    }
  })();
  return baixandoReconhecedor;
}
// O whisper quer audio 16 kHz mono; o Discord entrega 48 kHz stereo.
function pcmPara16kMono(pcm) {
  const amostras = Math.floor(pcm.length / 4);
  // v104: canais parecidos sao MISTURADOS (menos ruido); se um canal
  // domina (voz num canal so, como a do dono as vezes chega), usa so ele
  // pra nao cortar a fala pela metade.
  let energiaL = 0, energiaR = 0;
  for (let i = 0; i < amostras; i += 16) {
    const l = pcm.readInt16LE(i * 4), r = pcm.readInt16LE(i * 4 + 2);
    energiaL += l * l; energiaR += r * r;
  }
  const razao = Math.max(energiaL, energiaR) / Math.max(1, Math.min(energiaL, energiaR));
  const desloc = razao > 2.25 ? (energiaR > energiaL ? 2 : 0) : -1; // -1 = mistura
  const saida = Buffer.alloc(Math.floor(amostras / 3) * 2);
  let j = 0;
  for (let i = 0; i + 2 < amostras; i += 3) {
    let soma = 0;
    for (let k = 0; k < 3; k++) {
      if (desloc >= 0) soma += pcm.readInt16LE((i + k) * 4 + desloc);
      else soma += (pcm.readInt16LE((i + k) * 4) + pcm.readInt16LE((i + k) * 4 + 2)) / 2;
    }
    saida.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(soma / 3))), j);
    j += 2;
  }
  return saida;
}
function rodarComando(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let saida = '', erro = '';
    const proc = spawn(cmd, args, { windowsHide: true });
    const timer = setTimeout(() => { try { proc.kill(); } catch (_) {} }, timeoutMs || 30000);
    proc.stdout.on('data', (d) => { saida += d.toString(); });
    proc.stderr.on('data', (d) => { erro += d.toString(); });
    proc.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, saida, erro: e.message }); });
    proc.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, saida, erro }); });
  });
}

// v95 velocidade de verdade: whisper RESIDENTE (whisper-server.exe do
// mesmo pacote gratuito). O modelo carrega UMA vez e fica na memoria;
// antes cada fala relancava o whisper-cli e recarregava 190 MB
// (7-42s por fala no voz.log). Se o servidor nao subir, cai pro CLI.
const WHISPER_SERVER_PORTA = 8179;
let whisperServerProc = null;
let whisperServerPronto = false;
let whisperServerTentativaEm = 0;
function pedirWhisperServer(wavBuffer, prompt) {
  return new Promise((resolve) => {
    const http = require('http');
    const fronteira = '----golem' + Date.now() + Math.floor(Math.random() * 1e6);
    const campo = (nome, valor) => Buffer.from('--' + fronteira +
      '\r\nContent-Disposition: form-data; name="' + nome + '"\r\n\r\n' + valor + '\r\n');
    const corpo = Buffer.concat([
      campo('language', 'pt'), campo('response_format', 'json'),
      campo('prompt', prompt || ''), campo('temperature', '0'),
      Buffer.from('--' + fronteira + '\r\nContent-Disposition: form-data; name="file"; filename="fala.wav"\r\nContent-Type: audio/wav\r\n\r\n'),
      wavBuffer, Buffer.from('\r\n--' + fronteira + '--\r\n')]);
    const req = http.request({ host: '127.0.0.1', port: WHISPER_SERVER_PORTA,
      path: '/inference', method: 'POST', timeout: 14000,
      headers: { 'Content-Type': 'multipart/form-data; boundary=' + fronteira,
        'Content-Length': corpo.length } }, (res) => {
      let dados = '';
      res.on('data', (d) => { dados += d.toString(); });
      res.on('end', () => {
        try {
          const j = JSON.parse(dados);
          resolve(String(j.text || '').trim()); // '' = ouviu e nao tinha fala (nao e falha)
        } catch (_) { resolve(dados.trim() || null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end(corpo);
  });
}
function sondarWhisperServer() {
  return new Promise((resolve) => {
    const http = require('http');
    const req = http.request({ host: '127.0.0.1', port: WHISPER_SERVER_PORTA,
      path: '/', method: 'GET', timeout: 1500 }, (res) => {
      res.resume(); resolve(res.statusCode < 500);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end();
  });
}
function estadoWhisperServerPath() {
  return path.join(__dirname, 'whisper', 'whisper-server-estado.json');
}
async function matarWhisperServerOrfao() {
  // v99 (prova ao vivo): servidor antigo orfao segurava a porta com o
  // modelo errado (242 MB na memoria = small velho) e toda versao nova
  // adotava ele sem saber — timeout de 9s e fala perdida. Quem esta
  // na NOSSA porta e nao e o servidor que esta versao subiu, sai.
  try {
    const r = await rodarComando('netstat', ['-ano', '-p', 'tcp'], 10000);
    const linhas = String(r.saida || '').split(/\r?\n/);
    for (const linha of linhas) {
      if (!linha.includes(':' + WHISPER_SERVER_PORTA) || !/LISTENING/i.test(linha)) continue;
      const pid = Number((linha.trim().split(/\s+/).pop() || ''));
      if (pid > 0) {
        vozLog('encerrando whisper residente orfao (pid ' + pid + ') pra subir o certo');
        await rodarComando('taskkill', ['/PID', String(pid), '/F'], 10000);
      }
    }
  } catch (_) {}
}
async function garantirWhisperServer(whisper) {
  if (whisperServerPronto) return true;
  const modeloNome = path.basename(whisper.modelo);
  if (await sondarWhisperServer()) {
    let estado = null;
    try { estado = JSON.parse(fs.readFileSync(estadoWhisperServerPath(), 'utf8')); } catch (_) {}
    if (estado && estado.modelo === modeloNome && estado.porta === WHISPER_SERVER_PORTA) {
      whisperServerPronto = true; return true;
    }
    await matarWhisperServerOrfao();
    await new Promise((r) => setTimeout(r, 600));
  }
  if (Date.now() - whisperServerTentativaEm < 60000) return false;
  whisperServerTentativaEm = Date.now();
  const exeServer = path.join(path.dirname(whisper.exe), 'whisper-server.exe');
  if (!fs.existsSync(exeServer)) return false;
  let threads = 4;
  try { threads = Math.max(4, Math.min(8, require('os').cpus().length)); } catch (_) {}
  try {
    whisperServerProc = spawn(exeServer,
      ['-m', whisper.modelo, '--host', '127.0.0.1', '--port',
       String(WHISPER_SERVER_PORTA), '-t', String(threads),
       '-bs', '1', '-bo', '1', '-nf', '-l', 'pt'],
      { windowsHide: true, stdio: 'ignore' });
    whisperServerProc.on('exit', () => { whisperServerPronto = false; whisperServerProc = null; });
    if (whisperServerProc.unref) whisperServerProc.unref();
  } catch (_) { return false; }
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await sondarWhisperServer()) {
      whisperServerPronto = true;
      try {
        fs.writeFileSync(estadoWhisperServerPath(), JSON.stringify(
          { pid: whisperServerProc ? whisperServerProc.pid : null,
            modelo: modeloNome, porta: WHISPER_SERVER_PORTA, versao: VERSAO_ATUAL }));
      } catch (_) {}
      vozLog('whisper residente pronto (modelo ' + modeloNome + ' na memoria)');
      return true;
    }
    if (!whisperServerProc) break;
  }
  vozLog('whisper residente nao subiu; seguindo pelo whisper-cli');
  return false;
}
// v101: transcrever TUDO local nesta CPU levava 3-14s por fala e a
// fila entupia com conversa continua (comando chegava velho ou nunca).
// A camada gratuita do Groq (chave que o bot JA tem, sem chave nova)
// transcreve com Whisper grande em ~1s e entende portugues muito
// melhor. Se faltar internet/chave ou bater limite, cai pro local.
let groqSttBloqueadoAte = 0;
const groqModeloLimitadoAte = new Map(); // v113: modelo no 429 sai da fila por 5min
async function transcreverGroqGratis(wavBuffer, prompt) {
  if (!GROQ_API_KEY || Date.now() < groqSttBloqueadoAte) return null;
  for (const model of ['whisper-large-v3-turbo', 'whisper-large-v3']) {
    if (Date.now() < (groqModeloLimitadoAte.get(model) || 0)) continue;
    try {
      const form = new FormData();
      form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'fala.wav');
      form.append('model', model);
      form.append('language', 'pt');
      form.append('temperature', '0');
      form.append('response_format', 'json');
      if (prompt) form.append('prompt', prompt);
      const resp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + GROQ_API_KEY },
        body: form,
        signal: AbortSignal.timeout(10000),
      });
      if (resp.status === 429) {
        // v110: cota e por modelo — tenta o outro antes de desistir
        // (antes, 429 no turbo nem tentava o large-v3 e o dono ficava
        // sem nuvem). So bloqueia se todos limitarem.
        groqModeloLimitadoAte.set(model, Date.now() + 5 * 60 * 1000);
        vozLog('Groq ' + model + ' no limite gratuito; tentando o outro modelo (este pula por 5min)');
        continue;
      }
      if (!resp.ok) continue;
      const data = await resp.json().catch(() => null);
      const texto = String((data && data.text) || '').trim();
      return texto; // '' = ouviu e nao tinha fala
    } catch (_) { /* tenta o outro modelo / cai pro local */ }
  }
  groqSttBloqueadoAte = Date.now() + 2 * 60 * 1000;
  vozLog('Groq transcricao no limite gratuito nos dois modelos; Gemini/local assumem por 2min');
  return null;
}
let geminiSttBloqueadoAte = 0;
const geminiModeloLimitadoAte = new Map();
async function transcreverGeminiGratis(wavBuffer, prompt) {
  if (!GEMINI_API_KEY || Date.now() < geminiSttBloqueadoAte) return null;
  for (const model of GEMINI_MODELS) {
    if (Date.now() < (geminiModeloLimitadoAte.get(model) || 0)) continue;
    try {
      const resp = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
          body: JSON.stringify({ contents: [{ parts: [
            { text: 'Transcreva este audio em portugues, exatamente o que foi falado, sem comentar nada. ' +
              'Se nao houver fala, responda apenas SEM_FALA. Vocabulario provavel: ' + (prompt || 'Golem, toca, proxima, pausa') },
            { inlineData: { mimeType: 'audio/wav', data: wavBuffer.toString('base64') } },
          ] }], generationConfig: { temperature: 0 } }),
          signal: AbortSignal.timeout(12000),
        });
      if (resp.status === 429) {
        geminiModeloLimitadoAte.set(model, Date.now() + 5 * 60 * 1000);
        vozLog('Gemini ' + model + ' no limite gratuito; tentando o outro modelo (este pula por 5min)');
        continue;
      }
      if (!resp.ok) continue;
      const data = await resp.json().catch(() => null);
      const partes = data && data.candidates && data.candidates[0] &&
        data.candidates[0].content && data.candidates[0].content.parts;
      const texto = (partes || []).map((x) => x.text || '').join(' ').trim();
      // v108: marcador de sem-fala nunca vira transcricao
      if (/^(sem_fala|vazio|sem fala|sem audio|nada)[.!]?$/i.test(texto)) return '';
      return texto;
    } catch (_) { /* outro modelo / local */ }
  }
  geminiSttBloqueadoAte = Date.now() + 60 * 1000; // v110: nao martelar
  return null;
}
// v104: nivel de voz que cada pessoa entrega ao bot (o dono soa bem
// pro senhor, mas chega fraco aqui). Quem ja chegou fraco ganha limiar
// menor e o nivel fica no voz.log pra provar, sem pedir nada a pessoa.
const nivelVozPessoa = new Map(); // userId -> rmsAtivo tipico
function transcricaoSuspeita(texto, duracaoSeg) {
  // Fala longa virando "E ai"/"O que e?" e alucinacao do reconhecedor
  // com audio fraco (ouvido ao vivo nas falas do dono pos-v103).
  const t = normalizarFala(texto || '');
  if (!t) return duracaoSeg > 2;
  if (/^(vazio|sem fala|sem audio|nada)$/.test(t)) return true; // v108
  if (/golem toca proxima pausa continua/.test(t)) return true; // v108 eco do prompt
  if (/^e a gente vai( ter que| se| fazer| nao pode)?( (ir para|ver com|fazer isso|se ver))?/.test(t) && !/golem|toca|proxima|pausa/.test(t)) return true; // v108: alucinacao repetida nas falas fracas do dono
  if (duracaoSeg > 3 && t.split(' ').length <= 3 &&
      /^(e ai|o que e|que|obrigado|ta|aham|uhum|e|a mais|station 2)$/.test(t)) return true;
  return false;
}
async function transcreverFala(pcm, contexto) {
  const wavPath = path.join(__dirname, 'voz-temp-' + Date.now() + '-' +
    Math.floor(Math.random() * 1e6) + '.wav');
  try {
    const preparado = prepararPcmVoz(pcmPara16kMono(pcm));
    const quemFala = contexto && contexto.userId;
    const tipico = quemFala ? nivelVozPessoa.get(quemFala) : null;
    const limiarFraco = tipico && tipico < 60 ? 6 : 12;
    if (preparado.rmsAtivo < limiarFraco) { vozLog('fala fraca demais (rmsAtivo ' + preparado.rmsAtivo + ' de ' + quemFala + '), ignorando'); return null; }
    if (quemFala && preparado.rmsAtivo > 0) {
      nivelVozPessoa.set(quemFala, tipico
        ? Math.round(tipico * 0.7 + preparado.rmsAtivo * 0.3)
        : preparado.rmsAtivo);
    }
    vozLog('nivel ' + quemFala + ' rmsAtivo=' + preparado.rmsAtivo +
      ' pico=' + preparado.pico + ' ganho=' + preparado.ganho + 'x');
    fs.writeFileSync(wavPath, montarWav(preparado.pcm, 16000, 1));
    const promptGroq = preparado.rmsAtivo < 150
      ? 'Golem, toca, proxima, pausa, continua, guarda essa, minha lista, volume'
      : montarPromptVoz(nomesConhecidosVoz(
        contexto && contexto.session, contexto && contexto.userId));
    // v103 economia do gratuito: so fala curta (comando) vai pra nuvem;
    // conversa longa fica no local e nao queima a cota de ninguem.
    const duracaoPreparada = preparado.pcm.length / 32000;
    // v111 economia da cota gratuita (log ao vivo: os dois modelos do
    // Groq limitaram em ~40s transcrevendo todo fragmento de conversa,
    // inclusive 0,5s de ruido fraco): fragmento curtissimo E fraco nao
    // queima cota nem fila; comando de verdade e mais longo ou mais
    // forte. Conversa longa (>6s) tambem nao vai pra nuvem.
    if (duracaoPreparada < 0.9 && preparado.rmsAtivo < 60) {
      vozLog('fragmento curto fraco ignorado sem queimar cota (' + duracaoPreparada.toFixed(1) + 's rmsAtivo=' + preparado.rmsAtivo + ')');
      return null;
    }
    if (duracaoPreparada > 6) {
      vozLog('conversa longa (' + duracaoPreparada.toFixed(1) + 's) ignorada sem queimar cota/fila');
      return null;
    }
    let textoGroq = null;
    if (duracaoPreparada <= 6) {
      textoGroq = await transcreverGroqGratis(fs.readFileSync(wavPath), promptGroq);
      if (textoGroq === null || transcricaoSuspeita(textoGroq, duracaoPreparada)) {
        const textoGemini = await transcreverGeminiGratis(fs.readFileSync(wavPath), promptGroq);
        if (textoGemini !== null &&
            (!transcricaoSuspeita(textoGemini, duracaoPreparada) || textoGroq === null)) {
          if (textoGroq !== null) vozLog('nuvem devolveu "' + textoGroq.slice(0, 40) +
            '" em fala de ' + duracaoPreparada.toFixed(1) + 's; Gemini refez: "' +
            textoGemini.slice(0, 60) + '"');
          textoGroq = textoGemini;
        }
      }
      // Os dois suspeitos: cai pro local em vez de aceitar "E ai".
      if (textoGroq !== null && transcricaoSuspeita(textoGroq, duracaoPreparada)) {
        vozLog('transcricao suspeita da nuvem ("' + textoGroq.slice(0, 40) +
          '"); tentando o reconhecedor local');
        textoGroq = null;
      }
    }
    if (textoGroq !== null) {
      const limpoGroq = textoGroq.replace(/\[[^\]]*\]/g, ' ').trim();
      // v108: nuvem devolveu marcador/alucinacao ('vazio', eco do
      // prompt): NAO aceita nem encerra — cai pro reconhecedor local,
      // que era o caminho que faltava pro dono ser ouvido.
      if (limpoGroq && !ehAlucinacaoVoz(limpoGroq)) return limpoGroq;
      if (limpoGroq) vozLog('nuvem devolveu alucinacao ("' + limpoGroq.slice(0, 60) + '"); tentando o reconhecedor local');
      // v110: fala LONGA fraca/suspeita no local levava 7-13s e
      // entupia a fila (fala do dono descartada como velha no log).
      // Comando e curto: longo suspeito descarta, curto vai pro local.
      if (duracaoPreparada > 5) {
        vozLog('fala longa suspeita (' + duracaoPreparada.toFixed(1) + 's) descartada sem travar a fila');
        return null;
      }
    }
    const whisper = await garantirReconhecedor();
    if (whisper) {
      const prompt = montarPromptVoz(nomesConhecidosVoz(
        contexto && contexto.session, contexto && contexto.userId));
      // v93 velocidade: greedy (bs/bo 1, era 5/5 e levava 10-42s por
      // fala), todas as threads da CPU e sem fallback de temperatura.
      // Residente primeiro: poucos segundos. CLI so de reserva.
      if (await garantirWhisperServer(whisper)) {
        const textoServer = await pedirWhisperServer(fs.readFileSync(wavPath), prompt);
        if (textoServer !== null) {
          // Respondeu: vazio e "sem fala", nao cai pro CLI lento (v96).
          const limpo = textoServer.replace(/\[[^\]]*\]/g, ' ').trim();
          if (ehAlucinacaoVoz(limpo)) { vozLog('transcricao descartada (alucinacao): "' + limpo.slice(0, 80) + '"'); return null; }
          return limpo || null;
        }
        // v97: residente demorou/falhou nesta fala: nao dobra o tempo
        // caindo pro CLI; a proxima fala sonda o residente de novo.
        whisperServerPronto = false;
        vozLog('whisper residente nao respondeu nesta fala; sem CLI pra nao dobrar o tempo');
        return null;
      }
      let threads = 4;
      try { threads = Math.max(4, Math.min(8, require('os').cpus().length)); } catch (_) {}
      const r = await rodarComando(whisper.exe,
        ['-m', whisper.modelo, '-f', wavPath, '-l', 'pt', '-nt', '-np',
         '-bs', '1', '-bo', '1', '-nf', '-t', String(threads),
         '--prompt', prompt], 60000);
      const texto = String(r.saida || '').replace(/\[[^\]]*\]/g, ' ').trim();
      if (texto) return texto;
      console.error('[VOZ] whisper nao transcreveu:', String(r.erro || '').slice(0, 300));
      return null;
    }
    if (process.platform === 'win32') {
      const ps = [
        "Add-Type -AssemblyName System.Speech;",
        "$culturas = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers();",
        "$rec = $culturas | Where-Object { $_.Culture.Name -eq 'pt-BR' } | Select-Object -First 1;",
        "if (-not $rec) { $rec = $culturas | Select-Object -First 1 }",
        "if (-not $rec) { Write-Error 'sem reconhecedor de fala instalado'; exit 2 }",
        "$e = New-Object System.Speech.Recognition.SpeechRecognitionEngine($rec);",
        "$e.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar));",
        "$e.SetInputToWaveFile('" + wavPath.replace(/'/g, "''") + "');",
        "$r = $e.Recognize();",
        "if ($r) { [Console]::Out.Write($r.Text) }",
      ].join(' ');
      const r = await rodarComando('powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], 45000);
      const texto = String(r.saida || '').trim();
      if (texto) return texto;
      avisoErroSistema('pedido-voz-sem-reconhecedor',
        'O pedido por voz esta ligado, mas nao consegui transcrever a fala neste PC.',
        ['Conferir a internet deste PC: o Golem baixa o reconhecedor gratuito sozinho',
         'Ele tenta de novo sozinho em alguns minutos, sem ninguem instalar nada na mao',
         'Enquanto isso, o resto do Golem funciona normal']);
      return null;
    }
    avisoErroSistema('pedido-voz-sem-reconhecedor',
      'O pedido por voz esta ligado, mas nao achei reconhecedor gratuito neste PC.',
      ['Neste sistema o reconhecedor automatico ainda nao entra; o resto funciona normal']);
    return null;
  } finally {
    try { fs.unlinkSync(wavPath); } catch (_) {}
  }
}
// Reserva gratuita: frase com "golem" que nenhuma regra casou vai pra
// IA que ja existe no bot (Groq, senao Gemini — camadas gratuitas, sem
// chave nova) interpretar a intencao. Resposta validada por
// validarComandoVozIA: acao desconhecida = ignora.
async function interpretarComandoVozIA(texto) {
  const prompt =
    'Voce interpreta comandos de voz de um bot de musica do Discord. ' +
    'A pessoa falou: "' + String(texto || '').slice(0, 300) + '". ' +
    'Responda SOMENTE um JSON {"acao":"...","pedido":"...","valor":numero,"direcao":1,"mutado":true,"modo":"musica","ligado":true,"segundos":10} com os campos que fizerem sentido. ' +
    'Acoes possiveis: ' + ACOES_VOZ_IA.join(', ') + '. ' +
    'tocar/preferenciaMusica/dedicar/musicaFilme/maratona levam "pedido" com artista/musica EXATAMENTE como a pessoa falou, nunca invente nem troque o nome. ' +
    'volume leva "valor" 0-400. tirarNumero/tocarNumero levam "numero". ' +
    'guardarEssa = guardar a musica tocando na lista de quem falou (ex: "adiciona essa minha lista"). ' +
    'Entenda a intencao mesmo com frase torta, gíria ou erro de transcricao. ' +
    'Se nao der pra saber o que a pessoa quer, responda {"acao":"nenhuma"} — nunca chute uma musica.';
  try {
    if (GROQ_API_KEY) {
      for (const model of GROQ_MODELS) {
        const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + GROQ_API_KEY },
          body: JSON.stringify({ model, temperature: 0, max_tokens: 200,
            messages: [{ role: 'user', content: prompt }] }),
          signal: AbortSignal.timeout(8000),
        }).catch(() => null);
        if (!resp || !resp.ok) continue;
        const data = await resp.json().catch(() => null);
        const cmd = validarComandoVozIA(data && data.choices && data.choices[0] &&
          data.choices[0].message && data.choices[0].message.content);
        if (cmd) return cmd;
      }
    }
    if (GEMINI_API_KEY) {
      for (const model of GEMINI_MODELS) {
        const resp = await fetch(
          'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
            signal: AbortSignal.timeout(8000),
          }).catch(() => null);
        if (!resp || !resp.ok) continue;
        const data = await resp.json().catch(() => null);
        const textoIa = data && data.candidates && data.candidates[0] &&
          data.candidates[0].content && data.candidates[0].content.parts
          ? data.candidates[0].content.parts.map((x) => x.text || '').join('') : '';
        const cmd = validarComandoVozIA(textoIa);
        if (cmd) return cmd;
      }
    }
  } catch (e) { console.error('[VOZ-IA]', e.message); }
  return null;
}
// Toca itens da lista permanente de quem falou. preferencia=true joga
// pra FRENTE da fila (toca assim que a atual acabar; se a atual e de
// quem pediu/chefe ou nao tem nada, comeca ja e a atual volta depois).
async function tocarItensListaVoz(session, guild, userId, nome, chefe, itens, preferencia, rotulo) {
  const avisar = (texto) => {
    if (session.textChannel) enviarTemporario(session.textChannel, texto, TEMPO_AVISO.curto).catch(() => {});
  };
  if (!itens.length) {
    avisar('🎙️ Sua lista ta vazia, **' + nome + '**. Fala "Golem, guarda essa" pra guardar a que esta tocando.');
    return;
  }
  const tracks = [];
  for (const item of itens) {
    if (musicaBloqueada(bloqueadasDados, userId, item.url) ||
        musicaBloqueada(bloqueadasDados, userId, item.tocarUrl)) continue;
    const reg = registrarTocadaLista(listaPermanenteDados, userId, item.id, Date.now());
    if (reg.ok) listaPermanenteDados = reg.dados;
    if (item.tipo === 'playlist') {
      try { tracks.push(...await resolveTracks(item.url)); } catch (_) {}
    } else {
      tracks.push({ title: item.titulo, url: item.tocarUrl || item.url, thumbnail: item.thumbnail });
    }
    if (tracks.length >= MAX_PLAYLIST) break;
  }
  persistirListaPermanente();
  if (!tracks.length) { avisar('🎙️ Nao consegui ler sua lista agora, **' + nome + '**.'); return; }
  tracks.forEach((t) => { t.pedidoPor = userId; t.pedidoPorNome = nome; });
  registrarPedido(userId, nome, tracks);
  const podePular = !session.current || !session.current.pedidoPor ||
    session.current.pedidoPor === userId || chefe;
  if (preferencia && session.current && !podePular) {
    session.queue = [...tracks, ...session.queue];
    saveQueueState(guild.id);
    enviarPainelMusica(session, session.current);
    avisar('⭐ Preferencia dada, **' + nome + '**: ' + rotulo + ' (' + tracks.length +
      ' musica(s)) na frente da fila, toca assim que a atual acabar.');
    return;
  }
  if (session.current && (preferencia || podePular)) {
    session.queue = [...tracks, session.current, ...session.queue];
    saveQueueState(guild.id);
    session.trocaManual = true;
    session.player.stop();
    avisar('⭐ ' + rotulo + ' de **' + nome + '** tocando agora (' + tracks.length + ' musica(s)). A anterior volta depois.');
    return;
  }
  const estavaParado = !session.current && !session.queue.length;
  session.queue.push(...tracks);
  saveQueueState(guild.id);
  avisar('🎙️ ' + rotulo + ' de **' + nome + '** (' + tracks.length + ' musica(s))' +
    (estavaParado ? ' tocando.' : ' na fila.'));
  if (estavaParado) playNext(guild.id);
  else enviarPainelMusica(session, session.current);
}
// ===== v87 extras aprovados: karaoke, duelo, genero, alarme, resumo,
// boas-vindas c/ preferida, aniversario, enquete/sorteio por voz, avisa a
// galera, aviso de live c/ botao, placar da live, clipar, aniversariante,
// dedicar, quem esta ouvindo, silencio/volta, contagem, raid, adivinha,
// batalha de bandas, musica do dia e radio do servidor. Tudo configuravel
// ligar/desligar no Menu > Extras (so chefes). Nada existente removido. =====
const extrasPath = path.join(__dirname, 'extras.json');
let extrasDados = (() => {
  try { return normalizarExtras(JSON.parse(fs.readFileSync(extrasPath, 'utf8'))); }
  catch (_) { return normalizarExtras(null); }
})();
function salvarExtras() {
  try { fs.writeFileSync(extrasPath, JSON.stringify(extrasDados, null, 1)); } catch (_) {}
}
function extraLigado(nome) { return extrasDados.config[nome] !== false; }
function canalTextoExtras(session, guild) {
  return (session && session.textChannel) || canalDeMusica(guild) ||
    canalPorNome(guild, /chat-general|chat-geral/);
}
function enfileirarExtras(session, guild, tracks, userId, nome, frente) {
  const lista = (tracks || []).filter((t) => t && t.url &&
    !musicaBloqueada(bloqueadasDados, userId, t.url));
  if (!lista.length) return [];
  lista.forEach((t) => { t.pedidoPor = userId; t.pedidoPorNome = nome; });
  registrarPedido(userId, nome, lista);
  const estavaParado = !session.current && !session.queue.length;
  if (frente && session.current) session.queue = [...lista, ...session.queue];
  else session.queue.push(...lista);
  saveQueueState(guild.id);
  if (estavaParado) playNext(guild.id);
  else enviarPainelMusica(session, session.current);
  return lista;
}
function botoesVotacao(prefixo, rotulos) {
  return [new ActionRowBuilder().addComponents(rotulos.slice(0, 5).map((r, i) =>
    new ButtonBuilder().setCustomId(prefixo + ':' + i)
      .setLabel(String(r).slice(0, 70)).setStyle(ButtonStyle.Primary)))];
}
const votacoesExtras = new Map(); // guild:tipo -> {opcoes, votos, msg, timer, aoFechar}
async function abrirVotacaoExtras(session, guild, tipo, titulo, opcoes, segundos, aoFechar) {
  const canal = canalTextoExtras(session, guild);
  if (!canal) return null;
  const chave = guild.id + ':' + tipo;
  const antiga = votacoesExtras.get(chave);
  if (antiga) { clearTimeout(antiga.timer); votacoesExtras.delete(chave); }
  const estado = { opcoes, votos: {}, msg: null, timer: null, aoFechar };
  const texto = () => {
    const { contagem } = vencedorVotacao(opcoes, estado.votos);
    return opcoes.map((o, i) => (i + 1) + '. **' + o + '** — ' + contagem[i] + ' voto(s)').join('\n') +
      '\n-# Vota no botão. Fecha em ' + segundos + 's.';
  };
  const msg = await enviarComPrioridade(canal, {
    embeds: [embedSimples(COR.musica, titulo, texto())],
    components: botoesVotacao('mus_' + tipo, opcoes.map((o) => 'Votar: ' + o)),
  }, 'normal').catch(() => null);
  if (!msg) return null;
  estado.msg = msg;
  estado.texto = texto;
  estado.timer = setTimeout(async () => {
    votacoesExtras.delete(chave);
    const { vencedor, contagem } = vencedorVotacao(opcoes, estado.votos);
    await msg.edit({ embeds: [embedSimples(COR.musica, titulo + ' — resultado',
      texto() + '\n\n🏆 Vencedora: **' + opcoes[vencedor] + '** (' + contagem[vencedor] + ' voto(s))')],
      components: [] }).catch(() => {});
    try { await aoFechar(vencedor, contagem); } catch (e) { console.error('[EXTRAS]', e.message); }
  }, segundos * 1000);
  if (estado.timer.unref) estado.timer.unref();
  votacoesExtras.set(chave, estado);
  return estado;
}
async function votarExtras(interaction, tipo, indice) {
  const estado = votacoesExtras.get(interaction.guild.id + ':' + tipo);
  if (!estado) return interaction.reply({ content: 'Essa votação já fechou.', ephemeral: true });
  estado.votos[interaction.user.id] = indice;
  await interaction.update({ embeds: [embedSimples(COR.musica,
    (interaction.message.embeds[0] && interaction.message.embeds[0].data.title) || 'Votação',
    estado.texto())],
    components: botoesVotacao('mus_' + tipo, estado.opcoes.map((o) => 'Votar: ' + o)) }).catch(() => {});
  return null;
}
// Karaoke: letra acompanhando no canal (sincronizada se o LRCLIB tiver).
async function iniciarKaraoke(session, guild, avisar) {
  if (!session.current) { avisar('🎤 Karaokê: não tem nada tocando agora.'); return; }
  const canal = canalTextoExtras(session, guild);
  if (!canal) return;
  if (session.karaoke && session.karaoke.timer) clearInterval(session.karaoke.timer);
  const atual = session.current;
  let achada = null;
  try { achada = await buscarLetra(atual.title); } catch (_) {}
  if (!achada || (!achada.letra && !achada.sincronizada)) {
    avisar('🎤 Karaokê: não achei a letra de **' + atual.title + '** no serviço gratuito.');
    return;
  }
  const linhasSync = parseLetraSincronizada(achada.sincronizada);
  const linhas = linhasSync.length ? linhasSync
    : String(achada.letra).split(/\r?\n/).filter((l) => l.trim())
        .map((texto, i) => ({ seg: i * 8, texto }));
  const msg = await enviarComPrioridade(canal, {
    embeds: [embedSimples(COR.musica, '🎤 Karaokê — ' + achada.titulo, 'Preparando a letra…')],
  }, 'normal').catch(() => null);
  if (!msg) return;
  const estado = { msg, url: atual.url, timer: null };
  session.karaoke = estado;
  const desenhar = () => {
    if (!session.current || session.current.url !== estado.url) {
      clearInterval(estado.timer);
      msg.edit({ embeds: [embedSimples(COR.musica, '🎤 Karaokê encerrado',
        'A música acabou ou trocou. Fala "Golem, karaokê" na próxima!')], components: [] }).catch(() => {});
      return;
    }
    const pos = posicaoAtualSegundos(session);
    let idx = 0;
    linhas.forEach((l, i) => { if (pos >= l.seg) idx = i; });
    const janela = linhas.slice(Math.max(0, idx - 2), idx + 4)
      .map((l, i) => (Math.max(0, idx - 2) + i === idx ? '🎤 **' + l.texto + '**' : l.texto)).join('\n');
    msg.edit({ embeds: [embedSimples(COR.musica, '🎤 Karaokê — ' + achada.titulo,
      janela + '\n-# ' + formatarTempo(pos) + (atual.duration ? ' / ' + formatarTempo(atual.duration) : ''))],
      components: [] }).catch(() => {});
  };
  desenhar();
  estado.timer = setInterval(desenhar, 4000);
  if (estado.timer.unref) estado.timer.unref();
  avisar('🎤 Karaokê ligado no canal! Canta junto.');
}
function textoResumoNoite(session) {
  const r = resumoNoiteDados(session ? session.historico : [], rankingPedidosDados, Date.now());
  if (!r.totalTocadas && !r.topPessoas.length) return '🌙 **Resumo da noite:** ainda não tocou nada hoje.';
  const linhas = ['🌙 **Resumo da noite** — ' + r.totalTocadas + ' música(s) no histórico recente'];
  if (r.topMusicas.length) linhas.push('🎵 Mais tocadas: ' +
    r.topMusicas.map((m) => '**' + m.titulo.slice(0, 60) + '** (' + m.total + 'x)').join(', '));
  if (r.topPessoas.length) linhas.push('🙋 Quem mais pediu: ' +
    r.topPessoas.map((p, i) => (i + 1) + '. **' + (p.nome || p.userId) + '** (' + p.total + ')').join(', '));
  return linhas.join('\n');
}
function textoPlacar(dados, titulo, vazio) {
  const lista = placarOrdenado(dados);
  if (!lista.length) return vazio;
  return titulo + '\n' + lista.map((x, i) =>
    (i + 1) + '. **' + (x.nome || x.userId) + '** — ' + x.total).join('\n');
}
// Placar de quem mais interage na live (mensagens durante a live).
const interacaoCooldown = new Map();
function registrarInteracaoLive(message) {
  try {
    if (!extraLigado('placarLive') || typeof liveAgora === 'undefined' || !liveAgora) return;
    const agora = Date.now();
    if (agora - (interacaoCooldown.get(message.author.id) || 0) < 10000) return;
    interacaoCooldown.set(message.author.id, agora);
    const atual = extrasDados.placarLive[message.author.id] || { nome: '', total: 0 };
    atual.total++; atual.nome = message.author.username;
    extrasDados.placarLive[message.author.id] = atual;
    salvarExtras();
  } catch (_) {}
}
// Adivinha: toca 5s de uma musica e a galera chuta no canal de musica.
const adivinhaAtiva = new Map(); // guildId -> {titulo, url, timer, canalId}
async function iniciarAdivinha(session, guild, userId, nome, chefe, donoMusica, avisar) {
  if (adivinhaAtiva.has(guild.id)) { avisar('❓ Já tem um adivinha rolando! Chuta no canal.'); return; }
  if (session.current && !donoMusica) {
    avisar('❓ A música atual é de outra pessoa, **' + nome + '**. Espera ela acabar pra começar o adivinha.');
    return;
  }
  const candidatos = [...(session.historico || []), ...session.queue]
    .filter((t) => t && t.url && t.title && (!session.current || t.url !== session.current.url));
  const daLista = itensListaPermanente(userId).map((i) => ({ title: i.titulo, url: i.tocarUrl || i.url }));
  const pool = candidatos.length ? candidatos : daLista;
  if (!pool.length) { avisar('❓ Preciso de músicas no histórico ou na sua lista pra montar o adivinha.'); return; }
  const escolhida = pool[Math.floor(Math.random() * pool.length)];
  const canal = canalTextoExtras(session, guild);
  const retomada = session.current ? { ...session.current,
    offset: posicaoAtualSegundos(session) } : null;
  const faixaJogo = { title: '❓ Música misteriosa', url: escolhida.url,
    duration: escolhida.duration || null, thumbnail: null,
    pedidoPor: userId, pedidoPorNome: nome, adivinha: true };
  session.queue = retomada ? [faixaJogo, retomada, ...session.queue] : [faixaJogo, ...session.queue];
  saveQueueState(guild.id);
  const estado = { titulo: escolhida.title, url: escolhida.url, canalId: canal && canal.id, timer: null };
  adivinhaAtiva.set(guild.id, estado);
  if (session.current) { session.trocaManual = true; session.player.stop(); }
  else playNext(guild.id);
  avisar('❓ **Adivinha a música!** Vou tocar 5 segundos — chuta o nome no canal de música. Valendo ponto no placar!');
  const encerrar = (texto) => {
    if (!adivinhaAtiva.has(guild.id)) return;
    adivinhaAtiva.delete(guild.id);
    clearTimeout(estado.timer);
    if (session.current && session.current.adivinha) {
      session.trocaManual = true; session.player.stop(); // volta pra retomada/fila
    }
    if (canal) enviarComPrioridade(canal, texto, 'normal').catch(() => {});
  };
  estado.encerrar = encerrar;
  estado.timer = setTimeout(() => {
    if (session.current && session.current.adivinha) {
      session.trocaManual = true; session.player.stop();
    }
    setTimeout(() => encerrar('❓ Tempo esgotado! Era **' + estado.titulo + '**. ' +
      textoPlacar(extrasDados.adivinhaPlacar, '🏆 Placar do adivinha:', '')), 60000);
  }, 5000);
  if (estado.timer.unref) estado.timer.unref();
}
function extrasMensagem(message) {
  registrarInteracaoLive(message);
  const estado = adivinhaAtiva.get(message.guild.id);
  if (!estado || !extraLigado('adivinha')) return;
  if (estado.canalId && message.channel.id !== estado.canalId) return;
  if (!chuteAdivinha(message.content, estado.titulo)) return;
  const atual = extrasDados.adivinhaPlacar[message.author.id] || { nome: '', total: 0 };
  atual.total++; atual.nome = message.author.username;
  extrasDados.adivinhaPlacar[message.author.id] = atual;
  salvarExtras();
  estado.encerrar('🎉 <@' + message.author.id + '> acertou! Era **' + estado.titulo +
    '**. Ponto no placar (' + atual.total + ' no total).');
}
// Alarme musical + radio: vigia leve de 20s (so principal).
let radioGeneroAtual = null;
setInterval(async () => {
  try {
    if (!instanciaAtiva) return;
    const agora = Date.now();
    const vencidos = extrasDados.alarmes.filter((a) => Number(a.ts) <= agora);
    if (vencidos.length) {
      extrasDados.alarmes = extrasDados.alarmes.filter((a) => Number(a.ts) > agora);
      salvarExtras();
      for (const alarme of vencidos) {
        if (alarme.lembrete) {
          try {
            const usuario = await client.users.fetch(alarme.userId);
            await usuario.send('⏰ **Lembrete musical:** você pediu pra eu te lembrar' +
              (alarme.pedido ? ' de ouvir **' + alarme.pedido + '**' : ' de ouvir música') +
              '. Fala "Golem, toca ' + (alarme.pedido || 'uma que eu vou gostar') + '" no voz!');
          } catch (_) {}
          continue;
        }
        const guild = client.guilds.cache.get(alarme.guildId);
        const session = guild && sessions.get(guild.id);
        if (!guild || !session) continue;
        try {
          const tracks = await resolveTracks(alarme.pedido || consultaClima('animar'));
          enfileirarExtras(session, guild, tracks.slice(0, 1), alarme.userId, alarme.nome, true);
          const canal = canalTextoExtras(session, guild);
          if (canal) enviarComPrioridade(canal, '⏰ **Alarme musical de <@' + alarme.userId +
            '>!** Tocando: **' + (tracks[0] && tracks[0].title) + '**', 'importante').catch(() => {});
        } catch (e) { console.error('[ALARME]', e.message); }
      }
    }
    if (extraLigado('radioPessoal')) {
      for (const [guildId, session] of sessions.entries()) {
        if (!session.radioPessoal || session.current || session.queue.length || !session.voiceChannelId) continue;
        const guild = client.guilds.cache.get(guildId);
        if (!guild) continue;
        const rp = session.radioPessoal;
        session.radioPessoal = null;
        try {
          await executarExtrasVoz(session, guild, rp.userId, rp.nome, true, true,
            { acao: 'radioPessoal', ligado: true }, () => {});
        } catch (_) {}
        session.radioPessoal = rp;
      }
    }
    if (extraLigado('djVerdade')) {
      for (const [guildId, session] of sessions.entries()) {
        if (!session.djAuto || session.current || session.queue.length || !session.voiceChannelId) continue;
        const guild = client.guilds.cache.get(guildId);
        if (!guild) continue;
        session.djAuto = false; // uma por vez; religa ao enfileirar
        try {
          await executarExtrasVoz(session, guild, session.djUserId || client.user.id,
            session.djNome || 'DJ', true, true, { acao: 'djVerdade' }, () => {});
          session.djAuto = true;
        } catch (_) { session.djAuto = true; }
      }
    }
    if (extraLigado('radio')) {
      const genero = generoDaRadio(extrasDados.radioGrade, new Date().getHours());
      for (const [guildId, session] of sessions.entries()) {
        if (!session.current && !session.queue.length && session.voiceChannelId) {
          if (radioGeneroAtual === genero && session.radioTocando) continue;
          const guild = client.guilds.cache.get(guildId);
          if (!guild) continue;
          session.radioTocando = true;
          radioGeneroAtual = genero;
          try {
            const tracks = await resolveTracks(consultaGenero(genero));
            enfileirarExtras(session, guild, tracks.slice(0, 10),
              client.user.id, 'Rádio do servidor', false);
            const canal = canalTextoExtras(session, guild);
            if (canal) enviarTemporario(canal, '📻 **Rádio do servidor:** agora é hora de **' +
              genero + '** pela programação.', TEMPO_AVISO.medio).catch(() => {});
          } catch (_) { session.radioTocando = false; }
        }
        if (session.current && !session.current.pedidoPorNome) session.radioTocando = false;
      }
    }
  } catch (_) {}
}, 20000);

// Pedido por foto (v88): print da musica (Spotify/YouTube) no
// #pedir-musica ou chamando o Golem -> Gemini gratuito le a imagem,
// identifica artista/titulo e toca. Sem chave/nao identificou: avisa
// honesto, nao inventa.
async function identificarMusicaFoto(urlImagem) {
  if (!GEMINI_API_KEY) return null;
  const respImg = await fetch(urlImagem);
  if (!respImg.ok) return null;
  const buf = Buffer.from(await respImg.arrayBuffer());
  if (!buf.length || buf.length > 8 * 1024 * 1024) return null;
  const tipo = (respImg.headers.get('content-type') || 'image/png').split(';')[0];
  const prompt = 'Esta imagem e um print de uma musica (Spotify, YouTube ou parecido). ' +
    'Identifique artista e titulo da musica principal. Responda SOMENTE JSON ' +
    '{"artista":"...","titulo":"..."} ou {"titulo":""} se nao der pra identificar.';
  for (const model of GEMINI_MODELS) {
    try {
      const resp = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
        { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
          body: JSON.stringify({ contents: [{ parts: [
            { text: prompt },
            { inlineData: { mimeType: tipo, data: buf.toString('base64') } },
          ] }] }) });
      if (!resp.ok) continue;
      const data = await resp.json();
      const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('') || '';
      const achada = extrairMusicaFotoTexto(text);
      if (achada) return achada;
    } catch (e) { console.error('[FOTO]', e.message); }
  }
  return null;
}
async function tratarPedidoFoto(message) {
  const anexo = message.attachments && message.attachments.first
    ? message.attachments.first() : null;
  if (!anexo || !pedidoFotoValido(anexo)) return false;
  const noCanalMusica = ehCanalPedirMusicaNome(message.channel.name || '');
  const chamou = /\bgolem\b/i.test(message.content || '') ||
    (message.mentions && message.mentions.has(client.user.id));
  if (!noCanalMusica && !chamou) return false;
  if (!extraLigado('pedidoFoto')) return false;
  const status = await message.reply('📸 Olhando o print pra achar a música...').catch(() => null);
  try {
    const achada = await identificarMusicaFoto(anexo.url);
    if (!achada) {
      if (status) await status.edit('📸 Não consegui identificar a música nesse print, **' +
        message.author.username + '**. Manda o nome que eu toco.').catch(() => {});
      return true;
    }
    const s = await ensureSession(message);
    if (!s) {
      if (status) await status.edit('📸 Achei: **' + achada + '**. Entra num canal de voz que eu toco.').catch(() => {});
      return true;
    }
    const tracks = await resolveTracks(achada);
    const entrou = enfileirarExtras(s, message.guild, tracks.slice(0, 1),
      message.author.id, message.author.username, false);
    if (status) await status.edit('📸 Pelo print, **' + message.author.username +
      '**: tocando **' + (entrou[0] && entrou[0].title) + '**').catch(() => {});
    if (noCanalMusica) setTimeout(() => apagarComandoPedirMusica(message, client.user.id), 1500);
    return true;
  } catch (e) {
    console.error('[FOTO]', e.message);
    if (status) await status.edit('📸 Não consegui ler esse print agora. Manda o nome da música que eu toco.').catch(() => {});
    return true;
  }
}
// Executor dos extras por voz/menu. Retorna true se tratou.
async function executarExtrasVoz(session, guild, userId, nome, chefe, donoMusica, cmd, avisar) {
  const acao = cmd.acao;
  const mapaExtra = { karaoke: 'karaoke', duelo: 'duelo', genero: 'genero',
    alarme: 'alarme', resumoNoite: 'resumoNoite', aniversariante: 'aniversariante',
    dedicar: 'dedicar', quemOuvindo: 'quemOuvindo', silencio: 'silencio',
    contagemLive: 'contagemLive', raid: 'raid', adivinha: 'adivinha',
    batalhaBandas: 'batalhaBandas', musicaDoDia: 'musicaDoDia',
    enqueteVoz: 'enqueteVoz', sorteioVoz: 'sorteioVoz', avisaGalera: 'avisaGalera',
    placarLive: 'placarLive', clipar: 'clipar', radio: 'radio',
    refrao: 'refrao', versao: 'versao', descoberta: 'descoberta',
    salvaSessao: 'salvaSessao', filaInteligente: 'filaInteligente',
    crossfade: 'crossfade', musicaDoJogo: 'musicaDoJogo', modoShow: 'modoShow',
    djVerdade: 'djVerdade', musicaFilme: 'musicaFilme', maratona: 'maratona',
    galeraAma: 'galeraAma', perfilMusical: 'perfilMusical',
    tocaIgualEle: 'tocaIgualEle', compatibilidade: 'compatibilidade',
    radioPessoal: 'radioPessoal', bandaNova: 'bandaNova',
    memoriaSessao: 'memoriaSessao', favoritasAutomaticas: 'favoritasAutomaticas',
    dueloGosto: 'dueloGosto', galeraVoz: 'galeraVoz',
    aniversarioMusical: 'aniversarioMusical', evolucaoGosto: 'evolucaoGosto',
    capricha: 'capricha', descobertaSegura: 'descobertaSegura',
    cartaSemana: 'cartaSemana', todoMundoGuardou: 'todoMundoGuardou',
    sessaoAoVivo: 'sessaoAoVivo', voltaTempo: 'voltaTempo',
    meConhece: 'meConhece', tituloMusical: 'tituloMusical',
    minhaCara: 'minhaCara', semanaGenero: 'semanaGenero',
    surpreendeDono: 'surpreendeDono', recadoMusical: 'recadoMusical',
    cerebroHorario: 'cerebroHorario', antiRepeticao: 'antiRepeticao',
    leSala: 'leSala', modoSala: 'modoSala', arquivoVivo: 'arquivoVivo',
    exportarLista: 'exportarLista', importarLista: 'importarLista',
    limparLista: 'limparLista', capitulosFila: 'capitulosFila',
    umaDeCada: 'umaDeCada', lembreteMusical: 'lembreteMusical',
    estatisticaServidor: 'estatisticaServidor' };
  if (!mapaExtra[acao]) return false;
  if (!extraLigado(mapaExtra[acao]) && !(acao === 'radio' && chefe && cmd.ligado === true)) {
    avisar('⚙️ **' + nome + '**, o extra **' + (EXTRAS_NOMES[mapaExtra[acao]] || acao) +
      '** está DESLIGADO. Um chefe liga no Menu > Extras ligar/desligar.');
    return true;
  }
  try {
    if (acao === 'karaoke') { await iniciarKaraoke(session, guild, avisar); return true; }
    if (acao === 'duelo') {
      const candidatos = session.queue.slice(0, 2);
      if (candidatos.length < 2) {
        avisar('⚔️ Duelo de DJs precisa de pelo menos 2 músicas na fila, **' + nome + '**. Pede mais uma!');
        return true;
      }
      await abrirVotacaoExtras(session, guild, 'duelo', '⚔️ Duelo de DJs — qual toca depois?',
        candidatos.map((t) => t.title.slice(0, 80)), 60, async (vencedor) => {
          const [a, b] = session.queue.splice(0, 2);
          const ordem = vencedor === 0 ? [a, b] : [b, a];
          session.queue = [...ordem, ...session.queue];
          saveQueueState(guild.id);
          enviarPainelMusica(session, session.current);
        });
      avisar('⚔️ Duelo de DJs aberto! Vota no canal em 60s.');
      return true;
    }
    if (acao === 'batalhaBandas') {
      if (!cmd.pedido || !cmd.alvo) {
        avisar('🎸 Fala assim, **' + nome + '**: "Golem, batalha Linkin Park contra AC/DC".');
        return true;
      }
      const bandas = [cmd.pedido, cmd.alvo];
      await abrirVotacaoExtras(session, guild, 'batalha', '🎸 Batalha de bandas',
        bandas.map((b) => b.slice(0, 80)), 60, async (vencedor) => {
          const tracks = await resolveTracks(bandas[vencedor]);
          enfileirarExtras(session, guild, tracks.slice(0, 3), userId, nome, false);
        });
      avisar('🎸 Batalha aberta: **' + bandas[0] + '** x **' + bandas[1] + '** — vota no canal!');
      return true;
    }
    if (acao === 'enqueteVoz') {
      const partes = String(cmd.texto || '').split(/\s+ou\s+|\s*\|\s*/).map((x) => x.trim()).filter(Boolean);
      if (partes.length < 2) {
        avisar('📊 Fala assim, **' + nome + '**: "Golem, enquete pizza ou hambúrguer".');
        return true;
      }
      await abrirVotacaoExtras(session, guild, 'enquete', '📊 Enquete rápida de ' + nome,
        partes.slice(0, 5), 120, async () => {});
      avisar('📊 Enquete aberta no canal por 2 minutos!');
      return true;
    }
    if (acao === 'genero') {
      const tracks = await resolveTracks(consultaGenero(cmd.genero));
      const entrou = enfileirarExtras(session, guild, tracks.slice(0, 10), userId, nome, false);
      session.modoGenero = { genero: cmd.genero, ate: Date.now() + 30 * 60 * 1000 };
      avisar('🎸 Modo **só ' + cmd.genero + '** por um tempo, **' + nome + '**: ' +
        entrou.length + ' música(s) na fila. Começa com **' + (entrou[0] && entrou[0].title) + '**.');
      return true;
    }
    if (acao === 'alarme') {
      const ts = parseAlarmeVoz(cmd.texto || '', Date.now());
      if (!ts) {
        avisar('⏰ Fala a hora, **' + nome + '**: "Golem, alarme pras 7" ou "daqui a 20 minutos".');
        return true;
      }
      extrasDados.alarmes.push({ ts, pedido: cmd.pedido || '', guildId: guild.id,
        userId, nome });
      salvarExtras();
      avisar('⏰ Alarme musical marcado pra **' +
        new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) +
        '**, **' + nome + '**' + (cmd.pedido ? ' com **' + cmd.pedido + '**' : '') + '.');
      return true;
    }
    if (acao === 'resumoNoite') { avisar(textoResumoNoite(session)); return true; }
    if (acao === 'placarLive') {
      avisar(textoPlacar(extrasDados.placarLive, '🏆 **Placar de quem mais interage na live:**',
        '🏆 Placar da live vazio ainda — ele conta as mensagens durante a live.'));
      return true;
    }
    if (acao === 'aniversariante') {
      const lista = aniversariantesDoDia(aniversariosDados, new Date());
      if (!lista.length) {
        avisar('🎂 Ninguém de aniversário hoje na minha lista, **' + nome +
          '**. Quem quiser: `aniversario DD/MM` no chat.');
        return true;
      }
      const pessoa = lista[0];
      const pref = musicaPreferida(itensListaPermanente(pessoa.id));
      let tracks = [];
      if (pref) tracks = [{ title: pref.titulo, url: pref.tocarUrl || pref.url,
        thumbnail: pref.thumbnail || null }];
      else tracks = (await resolveTracks('parabens pra voce aniversario')).slice(0, 1);
      enfileirarExtras(session, guild, tracks, userId, nome, true);
      const canal = canalTextoExtras(session, guild);
      if (canal) enviarComPrioridade(canal, '🎂 **Tocando a do aniversariante <@' + pessoa.id +
        '>!** Parabéns! 🎉', 'normal').catch(() => {});
      return true;
    }
    if (acao === 'dedicar') {
      const tracks = await resolveTracks(cmd.pedido);
      const entrou = enfileirarExtras(session, guild, tracks.slice(0, 1), userId, nome, false);
      const alvoMembro = [...guild.members.cache.values()].find((m) =>
        normalizarFala(m.displayName).includes(normalizarFala(cmd.alvo || '')) ||
        normalizarFala(m.user.username).includes(normalizarFala(cmd.alvo || '')));
      const canal = canalTextoExtras(session, guild);
      if (canal && entrou.length) enviarComPrioridade(canal, '💌 **' + nome + '** dedicou **' +
        entrou[0].title + '** para ' + (alvoMembro ? '<@' + alvoMembro.id + '>' : '**' + cmd.alvo + '**') +
        '! Tá na fila.', 'normal').catch(() => {});
      return true;
    }
    if (acao === 'quemOuvindo') {
      const canalVoz = session.voiceChannelId ? guild.channels.cache.get(session.voiceChannelId) : null;
      const pessoas = canalVoz ? [...canalVoz.members.values()].filter((m) => !m.user.bot) : [];
      avisar(pessoas.length
        ? '👂 Ouvindo agora (' + pessoas.length + '): ' + pessoas.map((m) => '**' + m.displayName + '**').join(', ')
        : '👂 Não achei ninguém no canal de voz agora, **' + nome + '**.');
      return true;
    }
    if (acao === 'silencio') {
      if (!session.silencioAtivo) session.volumeAntesSilencio = session.volume;
      session.silencioAtivo = true;
      session.volume = 5; session.mutado = false;
      aplicarVolume(session); salvarVolume(session);
      enviarPainelMusica(session, session.current);
      avisar('🤫 Silêncio: abaixei tudo pra 5%. Fala "Golem, volta" pra restaurar.');
      return true;
    }
    if (acao === 'contagemLive') {
      if (!chefe) { avisar('⏳ Contagem da live só um chefe começa, **' + nome + '**.'); return true; }
      const minutos = Math.max(1, Math.min(60, Number(cmd.minutos) || 5));
      const canal = canalTextoExtras(session, guild);
      const anuncios = canalPorNome(guild, /anuncios/) || canal;
      const fim = Date.now() + minutos * 60000;
      const msg = anuncios ? await enviarComPrioridade(anuncios,
        '⏳ **A live começa em ' + minutos + ' minuto(s)!** Preparando a música de abertura…',
        'importante').catch(() => null) : null;
      const tick = setInterval(async () => {
        const resta = Math.ceil((fim - Date.now()) / 1000);
        if (resta > 0) {
          if (msg && (resta % 60 === 0 || resta <= 10)) {
            msg.edit('⏳ **A live começa em ' + formatarTempo(resta) + '!**').catch(() => {});
          }
          return;
        }
        clearInterval(tick);
        if (msg) msg.edit('🔴 **A LIVE COMEÇOU!** Bora!').catch(() => {});
        try {
          const tracks = await resolveTracks(cmd.pedido || consultaClima('animar'));
          enfileirarExtras(session, guild, tracks.slice(0, 1), userId, nome, true);
        } catch (_) {}
      }, 1000);
      if (tick.unref) tick.unref();
      avisar('⏳ Contagem de ' + minutos + ' minuto(s) rolando, **' + nome + '**.');
      return true;
    }
    if (acao === 'raid') {
      if (!chefe) { avisar('🚨 Aviso de raid só um chefe manda, **' + nome + '**.'); return true; }
      const anuncios = canalPorNome(guild, /anuncios/);
      const canal = canalTextoExtras(session, guild);
      const texto = '🚨 **RAID CHEGANDO!** Segurem os cintos, galera nova entrando — sejam bem-vindos! 🎉';
      if (anuncios) enviarComPrioridade(anuncios, { content: '@everyone ' + texto }, 'importante').catch(() => {});
      if (canal && canal !== anuncios) enviarComPrioridade(canal, texto, 'importante').catch(() => {});
      try {
        const tracks = await resolveTracks(consultaClima('festa'));
        enfileirarExtras(session, guild, tracks.slice(0, 1), userId, nome, true);
      } catch (_) {}
      return true;
    }
    if (acao === 'sorteioVoz') {
      if (!chefe) { avisar('🎁 Sorteio só um chefe começa, **' + nome + '**.'); return true; }
      const canalVoz = session.voiceChannelId ? guild.channels.cache.get(session.voiceChannelId) : null;
      const pessoas = canalVoz ? [...canalVoz.members.values()].filter((m) => !m.user.bot) : [];
      if (!pessoas.length) { avisar('🎁 Ninguém no canal de voz pra sortear.'); return true; }
      const vencedor = pessoas[Math.floor(Math.random() * pessoas.length)];
      const canal = canalTextoExtras(session, guild);
      if (canal) enviarComPrioridade(canal, '🎁 **Sorteio entre quem tá no voz:** <@' +
        vencedor.id + '> ganhou! Parabéns! 🎉', 'importante').catch(() => {});
      return true;
    }
    if (acao === 'avisaGalera') {
      if (!chefe) { avisar('📣 Recado pra galera só um chefe manda, **' + nome + '**.'); return true; }
      if (!cmd.texto) { avisar('📣 Fala o recado junto: "Golem, avisa a galera que a live começa já já".'); return true; }
      const anuncios = canalPorNome(guild, /anuncios/);
      const canal = canalTextoExtras(session, guild);
      const texto = '📣 **Recado de ' + nome + ':** ' + cmd.texto;
      if (anuncios) enviarComPrioridade(anuncios, { content: '@everyone ' + texto }, 'importante').catch(() => {});
      if (canal && canal !== anuncios) enviarComPrioridade(canal, texto, 'normal').catch(() => {});
      return true;
    }
    if (acao === 'clipar') {
      const atual = session.current;
      const momento = { ts: Date.now(), guildId: guild.id, userId, nome,
        titulo: atual ? atual.title : null, url: atual ? atual.url : null,
        posicaoSeg: atual ? posicaoAtualSegundos(session) : null,
        aoVivo: typeof liveAgora !== 'undefined' ? !!liveAgora : false };
      extrasDados.clips.push(momento);
      salvarExtras();
      try {
        fs.appendFileSync(path.join(__dirname, 'clips-momentos.json'),
          JSON.stringify(momento) + '\n');
      } catch (_) {}
      avisar('✂️ Momento clipado e guardado pros cortes, **' + nome + '**' +
        (atual ? ': **' + atual.title + '** em ' + formatarTempo(momento.posicaoSeg) : '') +
        '. Não postei nada — fica guardado pra edição.');
      return true;
    }
    if (acao === 'adivinha') {
      await iniciarAdivinha(session, guild, userId, nome, chefe, donoMusica, avisar);
      return true;
    }
    if (acao === 'musicaDoDia') {
      const hoje = new Date().toISOString().slice(0, 10);
      let item = extrasDados.musicaDoDia && extrasDados.musicaDoDia.data === hoje
        ? extrasDados.musicaDoDia : null;
      if (!item) {
        const todas = [];
        const usuarios = (listaPermanenteDados && listaPermanenteDados.usuarios) || {};
        for (const dadosUsuario of Object.values(usuarios)) {
          for (const i of ((dadosUsuario && dadosUsuario.itens) || [])) todas.push(i);
        }
        const escolhida = escolherMusicaDoDia(todas, hoje);
        if (escolhida) {
          item = { data: hoje, titulo: escolhida.titulo, url: escolhida.tocarUrl || escolhida.url,
            thumbnail: escolhida.thumbnail || null };
        } else {
          const tracks = await resolveTracks(consultaClima('animar'));
          if (tracks[0]) item = { data: hoje, titulo: tracks[0].title, url: tracks[0].url,
            thumbnail: tracks[0].thumbnail || null };
        }
        extrasDados.musicaDoDia = item;
        salvarExtras();
      }
      if (!item) { avisar('📅 Não consegui escolher a música do dia agora.'); return true; }
      enfileirarExtras(session, guild, [{ title: item.titulo, url: item.url,
        thumbnail: item.thumbnail }], userId, nome, false);
      avisar('📅 **Música do dia:** **' + item.titulo + '** — a mesma pra todo o servidor hoje. Na fila!');
      return true;
    }
    if (acao === 'refrao') {
      if (!session.current) { avisar('🎯 Não tem nada tocando pra ir pro refrão, **' + nome + '**.'); return true; }
      if (!donoMusica) { avisar('🎯 Essa música é de outra pessoa, **' + nome + '**. Só quem pediu mexe.'); return true; }
      const alvo = posicaoRefrao(session.current.duration);
      const pos = buscarNaMusica(session, guild.id, alvo - posicaoAtualSegundos(session));
      avisar('🎯 Indo pra parte boa (refrão estimado em ' + formatarTempo(pos) + '), **' + nome + '**.');
      return true;
    }
    if (acao === 'versao') {
      if (!session.current) { avisar('🎸 Não tem nada tocando pra trocar a versão, **' + nome + '**.'); return true; }
      const tipo = cmd.texto === 'acustica' ? 'acustica unplugged'
        : (cmd.texto === 'remix' ? 'remix' : 'ao vivo live');
      const tracks = await resolveTracks(limparTituloBusca(session.current.title) + ' ' + tipo);
      const diferente = tracks.find((t) => t.url !== session.current.url) || tracks[0];
      if (!diferente) { avisar('🎸 Não achei versão ' + cmd.texto + ' dessa, **' + nome + '**.'); return true; }
      enfileirarExtras(session, guild, [diferente], userId, nome, true);
      if (donoMusica) { session.trocaManual = true; session.player.stop(); }
      avisar('🎸 Versão **' + cmd.texto + '** ' + (donoMusica ? 'tocando agora' : 'na frente da fila') +
        ', **' + nome + '**: **' + diferente.title + '**');
      return true;
    }
    if (acao === 'descoberta') {
      const tracks = await resolveTracks(consultaDescoberta(cmd.texto, cmd.alvo));
      let candidatas = tracks;
      if (cmd.texto === 'nova') {
        const conhecidas = new Set([
          ...(session.historico || []).map((h) => h.url),
          ...itensListaPermanente(userId).map((i) => i.tocarUrl || i.url),
          session.current && session.current.url,
        ].filter(Boolean));
        candidatas = tracks.filter((t) => !conhecidas.has(t.url));
        if (!candidatas.length) candidatas = tracks;
      }
      const entrou = enfileirarExtras(session, guild, candidatas.slice(0, 5), userId, nome, false);
      const rotulos = { nova: 'algo que você nunca ouviu aqui', lancamentos: 'só lançamentos',
        decada: 'clássicos dos anos ' + (cmd.alvo || '2000'), classicos: 'só clássicos' };
      avisar('🔭 Descoberta (' + (rotulos[cmd.texto] || cmd.texto) + ') pra **' + nome + '**: **' +
        (entrou[0] && entrou[0].title) + '**' + (entrou.length > 1 ? ' e mais ' + (entrou.length - 1) + ' na fila.' : ''));
      return true;
    }
    if (acao === 'salvaSessao') {
      const faixas = [...(session.historico || [])].reverse();
      if (session.current) faixas.push(session.current);
      for (const t of session.queue) faixas.push(t);
      if (!faixas.length) { avisar('💾 Nada tocou nessa sessão ainda, **' + nome + '**.'); return true; }
      let dados = listaPermanenteDados, salvas = 0;
      const vistos = new Set();
      for (const t of faixas) {
        if (!t || !t.title || vistos.has(t.url)) continue;
        vistos.add(t.url);
        const r = adicionarItemLista(dados, userId, {
          url: /^https?:\/\//.test(t.url || '') ? t.url : 'busca:' + limparTituloBusca(t.title),
          tocarUrl: t.url, titulo: t.title, thumbnail: t.thumbnail || null,
          tipo: 'musica', fonte: 'sessao ' + new Date().toLocaleDateString('pt-BR'),
          guardadoPorNome: nome,
        }, Date.now());
        if (r.ok) { dados = r.dados; salvas++; }
      }
      listaPermanenteDados = dados;
      persistirListaPermanente();
      avisar('💾 Sessão salva na sua lista permanente, **' + nome + '**: **' + salvas +
        ' música(s)** de tudo que tocou/tá na fila. Abre no 📌 Minha lista.');
      return true;
    }
    if (acao === 'filaInteligente' || acao === 'crossfade') {
      if (!chefe) { avisar('⚙️ Isso só um chefe liga/desliga, **' + nome + '**.'); return true; }
      extrasDados.config[acao] = cmd.ligado !== false;
      salvarExtras();
      if (acao === 'filaInteligente' && extrasDados.config.filaInteligente && session.queue.length > 2) {
        session.queue = filaInteligenteOrdenar(session.queue);
        saveQueueState(guild.id);
        enviarPainelMusica(session, session.current);
      }
      avisar((acao === 'filaInteligente' ? '🧠 Fila inteligente (revezamento)' : '🎚️ Transição de DJ (crossfade)') +
        ' **' + (extrasDados.config[acao] ? 'LIGADA' : 'DESLIGADA') + '**, **' + nome + '**.');
      return true;
    }
    if (acao === 'musicaDoJogo') {
      const dono = guild.members.cache.get(guild.ownerId);
      const atividades = ((dono && dono.presence && dono.presence.activities) || [])
        .map((a) => ({ type: a.type, name: a.name, details: a.details, state: a.state }));
      const jogo = extrairAtividade(atividades).jogo;
      if (!jogo) {
        avisar('🎮 Não vi o dono jogando nada agora no Discord, **' + nome +
          '**. Quando ele estiver num jogo, fala de novo que eu toco a trilha.');
        return true;
      }
      const tracks = await resolveTracks(jogo + ' trilha sonora tema principal soundtrack');
      const entrou = enfileirarExtras(session, guild, tracks.slice(0, 3), userId, nome, false);
      avisar('🎮 Trilha de **' + jogo + '** (jogo do dono agora) pra **' + nome + '**: **' +
        (entrou[0] && entrou[0].title) + '**');
      return true;
    }
    if (acao === 'modoShow') {
      if (!chefe) { avisar('🎙️ Modo show só um chefe liga/desliga, **' + nome + '**.'); return true; }
      session.modoShow = cmd.ligado !== false;
      session.modoShowVotacaoUrl = null;
      enviarPainelMusica(session, session.current);
      const canal = canalTextoExtras(session, guild);
      if (canal) enviarComPrioridade(canal, session.modoShow
        ? '🎙️ **MODO SHOW LIGADO!** Painel novo, cada música anunciada como locutor e a próxima é a galera que vota!'
        : '🎙️ Modo show desligado. Voltamos à programação normal.', 'normal').catch(() => {});
      return true;
    }
    if (acao === 'radio') {
      if (!chefe) { avisar('📻 Rádio do servidor só um chefe liga/desliga, **' + nome + '**.'); return true; }
      if (typeof cmd.ligado === 'boolean') {
        extrasDados.config.radio = cmd.ligado;
        salvarExtras();
      }
      const grade = extrasDados.radioGrade.map((g) =>
        String(g.hora).padStart(2, '0') + 'h ' + g.genero).join(' • ');
      avisar('📻 **Rádio do servidor ' + (extraLigado('radio') ? 'LIGADA' : 'DESLIGADA') +
        '** — programação: ' + grade + '. Agora (' + new Date().getHours() + 'h) é **' +
        generoDaRadio(extrasDados.radioGrade, new Date().getHours()) +
        '**. Quando a fila esvaziar, ela toca sozinha nesse clima.');
      return true;
    }


    // --- Levas perfil/gosto (v88) ---
    const registroDe = (uid) => historicoPedidosDados.usuarios[String(uid)] || null;
    const acharPessoa = async (textoNome) => {
      const alvo = normalizarFala(textoNome || '');
      if (!alvo) return null;
      try {
        const membros = guild.members && guild.members.cache;
        if (membros) {
          for (const m of membros.values()) {
            const nomes = [m.displayName, m.user && m.user.username,
              m.user && m.user.globalName].filter(Boolean).map(normalizarFala);
            if (nomes.some((n) => n === alvo || n.includes(alvo) || alvo.includes(n))) {
              return { id: m.id, nome: m.displayName || m.user.username, membro: m };
            }
          }
        }
      } catch (_) {}
      for (const [uid, reg] of Object.entries(historicoPedidosDados.usuarios)) {
        if (reg.nome && normalizarFala(reg.nome).includes(alvo)) {
          return { id: uid, nome: reg.nome, membro: null };
        }
      }
      return null;
    };
    const enfileirarConsultaGosto = async (consulta, rotulo, qtd) => {
      const tracks = await resolveTracks(consulta);
      const entrou = enfileirarExtras(session, guild, tracks.slice(0, qtd || 5), userId, nome, false);
      avisar(rotulo + (entrou.length
        ? ': ' + entrou.length + ' na fila, começa com **' + entrou[0].title + '**.'
        : ': não achei música boa agora, tenta de novo.'));
      return entrou;
    };
    if (acao === 'perfilMusical') {
      const texto = perfilMusicalTexto(registroDe(userId), nome);
      try {
        const usuario = await client.users.fetch(userId);
        await usuario.send({ content: texto });
        avisar('🎼 **' + nome + '**, mandei seu perfil musical no seu privado, com gráfico das suas bandas mais pedidas.');
      } catch (_) { avisar(texto); }
      return true;
    }
    if (acao === 'evolucaoGosto') {
      const texto = evolucaoGostoTexto(registroDe(userId), nome, Date.now());
      try {
        const usuario = await client.users.fetch(userId);
        await usuario.send({ content: texto });
        avisar('📈 **' + nome + '**, mandei a evolução do seu gosto no seu privado.');
      } catch (_) { avisar(texto); }
      return true;
    }
    if (acao === 'tocaIgualEle' || acao === 'compatibilidade' || acao === 'dueloGosto') {
      const pessoa = await acharPessoa(cmd.pessoa);
      if (!pessoa) {
        avisar('👥 Não achei **' + (cmd.pessoa || 'essa pessoa') + '** aqui, **' + nome +
          '**. Fala o nome do jeito que aparece no servidor.');
        return true;
      }
      const regOutro = registroDe(pessoa.id);
      if (acao === 'compatibilidade') {
        const c = compatibilidadeGosto(registroDe(userId), regOutro);
        avisar(c.suficiente
          ? '💘 Compatibilidade de gosto entre **' + nome + '** e **' + pessoa.nome + '**: **' +
            c.porcentagem + '%**' + (c.emComum.length
              ? ' — vocês dois amam: ' + c.emComum.join(', ') + '.' : ' — quase nada em comum ainda.')
          : '💘 Ainda não tenho registro suficiente dos dois pra calcular, **' + nome + '**. Peçam mais músicas!');
        return true;
      }
      if (acao === 'tocaIgualEle') {
        const estilo = estiloDoRegistro(regOutro, itensListaPermanente(pessoa.id));
        if (!estilo.artistas.length) {
          avisar('👥 Ainda não conheço o gosto de **' + pessoa.nome + '**, **' + nome + '**.');
          return true;
        }
        await enfileirarConsultaGosto(
          consultaDjVerdade(estilo, { nivel: 'normal' }, Math.floor(Date.now() / 3600000)),
          '👥 Tocando igual ao **' + pessoa.nome + '** (' + estilo.artistas.slice(0, 3).join(', ') + ')', 5);
        return true;
      }
      const mistura = misturaGostos([registroDe(userId), regOutro], 4);
      if (!mistura.length) {
        avisar('⚔️ Ainda não tenho registro dos dois pro duelo de gosto, **' + nome + '**.');
        return true;
      }
      await enfileirarConsultaGosto(
        mistura.map((m) => m.nome).join(' ') + ' musicas parecidas hits',
        '⚔️ Duelo de gosto **' + nome + '** x **' + pessoa.nome + '** (' +
          mistura.map((m) => m.nome).join(', ') + ')', 6);
      return true;
    }
    if (acao === 'radioPessoal') {
      if (cmd.ligado === false) {
        session.radioPessoal = null;
        avisar('📻 Rádio pessoal desligada, **' + nome + '**.');
        return true;
      }
      session.radioPessoal = { userId, nome };
      const estilo = estiloDoRegistro(registroDe(userId), itensListaPermanente(userId));
      await enfileirarConsultaGosto(
        consultaDjVerdade(estilo, { nivel: 'normal' },
          Math.floor(Date.now() / 3600000) + estilo.totalPedidos),
        '📻 Rádio pessoal de **' + nome + '** ligada — aprendo com seu registro inteiro (' +
          estilo.totalPedidos + ' pedidos)', 5);
      return true;
    }
    if (acao === 'bandaNova') {
      const estilo = estiloDoRegistro(registroDe(userId), itensListaPermanente(userId));
      if (!estilo.artistas.length) {
        avisar('🆕 Pede umas músicas primeiro, **' + nome + '**, que eu aprendo seu gosto e indico banda nova no seu estilo.');
        return true;
      }
      const conhecidas = estilo.artistas.map((a) => '-' + a.replace(/\s+/g, ' ')).join(' ');
      await enfileirarConsultaGosto(
        'bandas parecidas com ' + estilo.artistas.slice(0, 2).join(' e ') +
          ' que voce nao conhece ' + conhecidas,
        '🆕 Banda nova pra você, **' + nome + '** (no estilo de ' +
          estilo.artistas.slice(0, 2).join(' e ') + ')', 3);
      return true;
    }
    if (acao === 'memoriaSessao') {
      const noite = melhorNoiteAnterior(sessoesDados, Date.now());
      if (!noite) {
        avisar('🌙 Ainda não tenho uma noite boa guardada, **' + nome +
          '**. Conforme a galera ouve, eu guardo cada noite e recrio depois.');
        return true;
      }
      const tracks = noite.faixas.map((f) => ({ title: f.titulo, url: f.url }));
      const entrou = enfileirarExtras(session, guild, tracks, userId, nome, false);
      avisar('🌙 Recriando aquela noite (**' + noite.data.split('-').reverse().join('/') +
        '**), **' + nome + '**: ' + entrou.length + ' música(s) na fila, na ordem da noite.');
      return true;
    }
    if (acao === 'favoritasAutomaticas') {
      const bloq = Object.keys(((bloqueadasDados.usuarios || {})[String(userId)] || {}).musicas || {});
      const favs = favoritasAutomaticasDe(registroDe(userId), bloq, 10);
      if (!favs.length) {
        avisar('⭐ Ainda não tenho favoritas automáticas suas, **' + nome +
          '**: são as que você mais pede e nunca pula/bloqueia.');
        return true;
      }
      const entrou = enfileirarExtras(session, guild,
        favs.map((f) => ({ title: f.titulo, url: f.url })), userId, nome, false);
      avisar('⭐ Suas favoritas automáticas, **' + nome + '** (mais pedidas, nunca puladas): ' +
        entrou.length + ' na fila.');
      return true;
    }
    if (acao === 'galeraVoz') {
      const canalVoz = session.voiceChannelId && guild.channels.cache.get(session.voiceChannelId);
      const presentes = canalVoz && canalVoz.members
        ? [...canalVoz.members.values()].filter((m) => !m.user.bot) : [];
      const registros = presentes.map((m) => registroDe(m.id)).filter(Boolean);
      const mistura = misturaGostos(registros, 5);
      if (!mistura.length) {
        avisar('🎧 Ainda não conheço o gosto de quem está no voz, **' + nome + '**.');
        return true;
      }
      await enfileirarConsultaGosto(
        mistura.map((m) => m.nome).join(' ') + ' musicas parecidas hits',
        '🎧 Tocando para a galera que está aqui (' + presentes.length +
          ' no voz; gosto de todos: ' + mistura.map((m) => m.nome).join(', ') + ')', 6);
      return true;
    }
    if (acao === 'aniversarioMusical') {
      const primeira = primeiraMusicaRegistro(registroDe(userId));
      let entrouEm = null;
      try {
        const membro = guild.members.cache.get(String(userId));
        if (membro && membro.joinedAt) entrouEm = membro.joinedAt;
      } catch (_) {}
      if (!primeira) {
        avisar('🎂 Ainda não tenho sua primeira música no registro, **' + nome +
          '**. Pede uma que ela fica guardada pra sempre.');
        return true;
      }
      const hojeAniv = ehAniversarioEntrada(entrouEm, Date.now());
      const entrou = enfileirarExtras(session, guild,
        [{ title: primeira.titulo, url: primeira.url }], userId, nome, false);
      avisar((hojeAniv ? '🎂🎉 **Hoje é seu aniversário no servidor, ' + nome + '!** '
          : '🎂 **' + nome + '**, ')
        + 'Sua primeira música aqui foi **' + primeira.titulo + '** (' +
        new Date(primeira.quando).toLocaleDateString('pt-BR') + ') — ' +
        (entrou.length ? 'tocando ela de novo!' : 'não consegui pôr na fila agora.'));
      return true;
    }

    if (acao === 'capricha') {
      const canalVoz = session.voiceChannelId && guild.channels.cache.get(session.voiceChannelId);
      const presentes = canalVoz && canalVoz.members
        ? [...canalVoz.members.values()].filter((m) => !m.user.bot) : [];
      const registros = presentes.length
        ? presentes.map((m) => registroDe(m.id)).filter(Boolean)
        : [registroDe(userId)].filter(Boolean);
      const mistura = misturaGostos(registros, 5);
      const energia = energiaCanal({ pessoasVoz: presentes.length,
        tocadasRecentes: (session.historico || []).length,
        tamanhoFila: session.queue.length, pedidosRecentes: session.queue.length });
      const consulta = mistura.length
        ? mistura.map((m) => m.nome).join(' ') + ' musicas parecidas ' +
          (energia.nivel === 'animado' ? 'hits animados energia festa'
            : energia.nivel === 'esfriou' ? 'acustico relaxante classicos' : 'hits boas')
        : consultaDjVerdade(estiloDoRegistro(registroDe(userId), itensListaPermanente(userId)), energia, Date.now());
      const guardadas = maisGuardadasServidor(listaPermanenteDados, 3);
      const entrouGuardadas = enfileirarExtras(session, guild,
        guardadas.map((g) => ({ title: g.titulo, url: g.url })), userId, nome, false);
      const tracks = await resolveTracks(consulta);
      const entrou = enfileirarExtras(session, guild, tracks.slice(0, 7), userId, nome, false);
      avisar('✨ **Caprichando, ' + nome + '!** Melhor fila com tudo que sei da galera' +
        (mistura.length ? ' (' + mistura.map((m) => m.nome).join(', ') + ')' : '') +
        ', canal ' + energia.nivel + ': ' + (entrouGuardadas.length + entrou.length) +
        ' música(s) na fila.');
      return true;
    }
    if (acao === 'descobertaSegura') {
      const favs = favoritasAutomaticasDe(registroDe(userId), [], 10);
      const estilo = estiloDoRegistro(registroDe(userId), itensListaPermanente(userId));
      const novas = estilo.artistas.length
        ? await resolveTracks('bandas parecidas com ' + estilo.artistas.slice(0, 2).join(' e ') + ' que voce nao conhece')
        : [];
      const conhecidas = favs.map((f) => ({ title: f.titulo, url: f.url }));
      const fila = intercalarDescobertaSegura(conhecidas, novas.slice(0, 2));
      if (!fila.length) {
        avisar('🧭 Pede umas músicas primeiro, **' + nome + '**, que eu monto a descoberta segura no seu gosto.');
        return true;
      }
      const entrou = enfileirarExtras(session, guild, fila, userId, nome, false);
      avisar('🧭 Descoberta segura, **' + nome + '**: uma nova a cada cinco conhecidas — ' +
        entrou.length + ' na fila.');
      return true;
    }
    if (acao === 'cartaSemana') {
      const texto = cartaSemanaTexto(registroDe(userId), nome, Date.now());
      try {
        const usuario = await client.users.fetch(userId);
        await usuario.send({ content: texto });
        avisar('💌 **' + nome + '**, sua carta da semana foi pro seu privado.');
      } catch (_) { avisar(texto); }
      return true;
    }
    if (acao === 'todoMundoGuardou') {
      const top = maisGuardadaSemana(listaPermanenteDados, Date.now())
        || (maisGuardadasServidor(listaPermanenteDados, 1)[0] || null);
      if (!top) {
        avisar('📌 Ninguém guardou música ainda, **' + nome + '**. Guarda com o ➕ no painel!');
        return true;
      }
      const entrou = enfileirarExtras(session, guild,
        [{ title: top.titulo, url: top.url }], userId, nome, false);
      avisar('📌 A que todo mundo guardou' +
        (top.pessoas ? ' (' + top.pessoas + ' pessoa(s) essa semana)' : '') +
        ': **' + top.titulo + '**' + (entrou.length ? ' — na fila!' : '.'));
      return true;
    }
    if (acao === 'sessaoAoVivo') {
      session.sessaoAoVivo = cmd.ligado !== false;
      avisar(session.sessaoAoVivo
        ? '🎤 **Sessão ao vivo ligada, ' + nome + '!** Vou anunciar cada próxima música com contagem, tipo show.'
        : '🎤 Sessão ao vivo desligada, **' + nome + '**.');
      if (session.sessaoAoVivo && session.queue[0]) {
        avisar('🎤 E a próxima é... **' + session.queue[0].title + '**! Contagem: 3... 2... 1...');
      }
      return true;
    }
    if (acao === 'voltaTempo') {
      const epoca = epocaQueMaisPedia(registroDe(userId));
      if (!epoca || !epoca.musicas.length) {
        avisar('⏳ Seu registro ainda é novo, **' + nome + '**: conforme você pede, guardo a época de cada música pra voltar no tempo depois.');
        return true;
      }
      const entrou = enfileirarExtras(session, guild,
        epoca.musicas.map((m) => ({ title: m.titulo, url: m.url })), userId, nome, false);
      const [ano, mes] = epoca.anoMes.split('-');
      avisar('⏳ Voltando no tempo, **' + nome + '**: só músicas da sua época de ouro (' +
        mes + '/' + ano + ', ' + epoca.pedidos + ' pedidos) — ' + entrou.length + ' na fila.');
      return true;
    }

    if (acao === 'meConhece') {
      avisar(fraseMeConhece(registroDe(userId), nome));
      return true;
    }
    if (acao === 'tituloMusical') {
      const t = tituloMusicalDe(registroDe(userId));
      avisar('🏅 **' + nome + '**, seu título musical é **' + t.titulo + '**' +
        (t.totalPedidos ? ' (' + t.totalPedidos + ' pedidos, ' + t.variedade + ' bandas).' : '.'));
      return true;
    }
    if (acao === 'minhaCara') {
      const estilo = estiloDoRegistro(registroDe(userId), itensListaPermanente(userId));
      if (!estilo.artistas.length) {
        avisar('🎯 Ainda não sei sua cara musical, **' + nome + '**: pede umas músicas que eu aprendo.');
        return true;
      }
      await enfileirarConsultaGosto(
        estilo.artistas.slice(0, 2).join(' ') + ' maior sucesso hits',
        '🎯 A sua cara, **' + nome + '** (' + estilo.artistas.slice(0, 2).join(' + ') +
          ', pelo seu registro inteiro)', 3);
      return true;
    }
    if (acao === 'semanaGenero') {
      const genero = cmd.genero || generoDaSemanaAtual(Date.now());
      const tracks = await resolveTracks(consultaGenero(genero));
      const mistura = misturaGostos([registroDe(userId)], 2);
      const doGosto = mistura.length
        ? await resolveTracks(mistura.map((m) => m.nome).join(' ') + ' hits') : [];
      const fila = intercalarDescobertaSegura(
        tracks.slice(0, 10), doGosto.slice(0, 2));
      const entrou = enfileirarExtras(session, guild, fila, userId, nome, false);
      avisar('📅 Semana do **' + genero + '**, **' + nome + '**: gênero da semana ' +
        'misturado na fila com o seu gosto — ' + entrou.length + ' música(s).');
      return true;
    }
    if (acao === 'surpreendeDono') {
      const dono = await acharPessoa('golem sinistro') || await acharPessoa('ivan');
      const regDono = dono ? registroDe(dono.id) : null;
      const estilo = estiloDoRegistro(regDono, dono ? itensListaPermanente(dono.id) : []);
      const consulta = estilo.artistas.length
        ? estilo.artistas.slice(0, 3).join(' ') + ' hits animados abertura'
        : 'rock hits animados abertura de live';
      await enfileirarConsultaGosto(consulta,
        '👑 Surpreendendo o dono pra abrir a live' +
        (estilo.artistas.length ? ' (gosto dele: ' + estilo.artistas.slice(0, 3).join(', ') + ')' : ''), 6);
      return true;
    }
    if (acao === 'recadoMusical') {
      if (!cmd.pessoa || !cmd.pedido) {
        avisar('💌 Fala assim, **' + nome + '**: "Golem, recado musical pro Ivan quando ele entrar toca Linkin Park".');
        return true;
      }
      const pessoa = await acharPessoa(cmd.pessoa);
      if (!pessoa) {
        avisar('💌 Não achei **' + cmd.pessoa + '** aqui, **' + nome + '**.');
        return true;
      }
      recadosDados = normalizarRecados({ recados: [...recadosDados.recados,
        { paraId: pessoa.id, paraNome: pessoa.nome, deId: userId, deNome: nome,
          pedido: cmd.pedido, criadoEm: Date.now() }] });
      persistirRecados();
      avisar('💌 Recado musical guardado, **' + nome + '**: quando **' + pessoa.nome +
        '** entrar no voz, toca **' + cmd.pedido + '**.');
      return true;
    }

    if (acao === 'cerebroHorario') {
      const cerebro = cerebroHorario(new Date().getHours());
      const estilo = estiloDoRegistro(registroDe(userId), itensListaPermanente(userId));
      const consulta = (estilo.artistas.slice(0, 2).join(' ') + ' ' + cerebro.clima).trim();
      await enfileirarConsultaGosto(consulta,
        '🧠 Cérebro musical: é ' + cerebro.periodo + ', clima ' + cerebro.clima +
        (estilo.artistas.length ? ', no seu estilo (' + estilo.artistas.slice(0, 2).join(', ') + ')' : ''), 5);
      return true;
    }
    if (acao === 'antiRepeticao') {
      session.antiRepeticao = cmd.ligado !== false;
      avisar(session.antiRepeticao
        ? '🔀 Anti-repetição inteligente LIGADA, **' + nome + '**: alterno banda, época e idioma pra não enjoar.'
        : '🔀 Anti-repetição inteligente desligada, **' + nome + '**.');
      return true;
    }
    if (acao === 'leSala') {
      const canalVoz = session.voiceChannelId && guild.channels.cache.get(session.voiceChannelId);
      const presentes = canalVoz && canalVoz.members
        ? [...canalVoz.members.values()].filter((m) => !m.user.bot).length : 0;
      const energia = energiaCanal({ pessoasVoz: presentes,
        tocadasRecentes: (session.historico || []).length,
        tamanhoFila: session.queue.length, pedidosRecentes: session.queue.length });
      avisar(textoLeSala({ pessoasNoVoz: presentes, energia,
        tamanhoFila: session.queue.length, hora: new Date().getHours(),
        modoSala: session.modoSala || '',
        proxima: session.queue[0] && session.queue[0].title }));
      return true;
    }
    if (acao === 'modoSala') {
      const modo = cmd.modo || 'festa';
      if (cmd.ligado === false) {
        if (session.modoSala === modo) session.modoSala = null;
        if (modo === 'live') { session.modoLive = false; restaurarVolumeCheio(session); }
        avisar('🎉 Modo **' + modo + '** desligado, **' + nome + '**.');
        return true;
      }
      session.modoSala = modo;
      if (modo === 'festa') {
        session.volume = Math.max(session.volume || 100, 130);
        aplicarVolume(session);
        const tracks = await resolveTracks('hits animados festa energia');
        enfileirarExtras(session, guild, tracks.slice(0, 5), userId, nome, false);
        avisar('🎉 **Modo festa ligado, ' + nome + '!** Volume pra cima e fila animada.');
      } else if (modo === 'conversa') {
        session.volume = Math.min(session.volume || 100, 50);
        aplicarVolume(session);
        avisar('💬 **Modo conversa ligado, ' + nome + ':** música baixinha de fundo pra galera conversar.');
      } else {
        session.modoLive = true;
        avisar('🔴 **Modo live ligado, ' + nome + ':** a música abaixa sozinha quando o dono fala.');
      }
      enviarPainelMusica(session, session.current);
      return true;
    }
    if (acao === 'arquivoVivo') {
      avisar(arquivoVivoTexto(sessoesDados, cmd.quando || 'hoje', Date.now()));
      return true;
    }
    if (acao === 'exportarLista') {
      const itens = itensListaPermanente(userId);
      if (!itens.length) {
        avisar('📤 Sua lista permanente está vazia, **' + nome + '**: guarda com o ➕ no painel.');
        return true;
      }
      try {
        const usuario = await client.users.fetch(userId);
        await usuario.send({ content: '📤 Sua lista permanente em arquivo, **' + nome + '** (' +
            itens.length + ' música(s)):',
          files: [{ attachment: Buffer.from(exportarListaTexto(itens, nome), 'utf8'),
            name: 'minha-lista-golem.txt' }] });
        avisar('📤 **' + nome + '**, exportei sua lista em arquivo e mandei no seu privado.');
      } catch (_) {
        avisar('📤 Não consegui mandar o arquivo no seu privado, **' + nome + '** (DM fechada?).');
      }
      return true;
    }

    if (acao === 'importarLista') {
      if (!cmd.pedido || !/^https?:\/\//.test(cmd.pedido)) {
        avisar('📥 Manda o link da playlist, **' + nome + '**: "Golem, importa essa playlist pra minha lista <link>".');
        return true;
      }
      const tracks = await resolveTracks(cmd.pedido);
      if (!tracks.length) {
        avisar('📥 Não consegui ler essa playlist, **' + nome + '**.');
        return true;
      }
      let dados = listaPermanenteDados, importadas = 0;
      for (const t of tracks.slice(0, 100)) {
        const r = adicionarItemLista(dados, userId,
          { url: t.url, titulo: t.title, thumbnail: t.thumbnail || null,
            guardadoPorNome: nome }, Date.now());
        if (r.ok) { dados = r.dados; importadas++; }
      }
      listaPermanenteDados = dados;
      persistirListaPermanente();
      avisar('📥 Importei **' + importadas + '** música(s) da playlist pra sua lista permanente, **' + nome + '**.');
      return true;
    }
    if (acao === 'limparLista') {
      const atual = listaDoUsuario(listaPermanenteDados, userId);
      const resultado = limparListaItens(atual.itens || []);
      const usuarios = { ...(listaPermanenteDados.usuarios || {}) };
      usuarios[String(userId)] = { ...atual, itens: resultado.itens };
      listaPermanenteDados = normalizarDadosLista({ usuarios });
      persistirListaPermanente();
      avisar('🧹 Lista limpa, **' + nome + '**: tirei ' + resultado.duplicadas +
        ' duplicada(s) e ' + resultado.foraDoAr + ' fora do ar. Sobraram ' +
        resultado.itens.length + ' música(s).');
      return true;
    }
    if (acao === 'capitulosFila') {
      const capitulos = capitulosDaFila(session.queue);
      avisar(capitulos.length
        ? '📖 **Fila com capítulos:**\n' + capitulos.map((c) =>
            'Capítulo ' + c.numero + ' — **' + c.banda + '** (' + c.quantidade +
            ' música(s), começa com ' + c.primeira + ')').join('\n')
        : '📖 Fila vazia, **' + nome + '**: pede umas músicas que eu divido em capítulos.');
      return true;
    }
    if (acao === 'umaDeCada') {
      const resultado = umaDeCadaBanda(session.queue);
      session.queue = resultado.fila;
      saveQueueState(guild.id);
      enviarPainelMusica(session, session.current);
      avisar('🎸 Só uma de cada banda, **' + nome + '**: tirei ' + resultado.removidas +
        ' repetida(s) da fila. Sobraram ' + resultado.fila.length + '.');
      return true;
    }
    if (acao === 'lembreteMusical') {
      const ts = parseAlarmeVoz(cmd.texto || 'daqui a 60 minutos', Date.now())
        || (Date.now() + 60 * 60 * 1000);
      extrasDados.alarmes.push({ ts, pedido: cmd.pedido || '', guildId: guild.id,
        userId, nome, lembrete: true });
      salvarExtras();
      avisar('⏰ Lembrete musical marcado, **' + nome + '**: te chamo no privado ' +
        new Date(ts).toLocaleString('pt-BR') +
        (cmd.pedido ? ' pra ouvir **' + cmd.pedido + '**.' : '.'));
      return true;
    }
    if (acao === 'estatisticaServidor') {
      avisar(estatisticaServidorTexto(historicoPedidosDados, listaPermanenteDados));
      return true;
    }
    if (acao === 'djVerdade') {
      if (typeof cmd.ligado === 'boolean') {
        session.djAuto = cmd.ligado;
        session.djUserId = userId; session.djNome = nome;
        avisar('🎧 **DJ de verdade ' + (cmd.ligado ? 'LIGADO' : 'DESLIGADO') + '**, **' + nome +
          '**. ' + (cmd.ligado
            ? 'Leio a energia do canal e o estilo de quem pede: animado eu subo o ritmo, esfriou eu troco o estilo.'
            : 'Volto a só tocar o que pedirem.'));
        if (!cmd.ligado) return true;
      }
      const agora = Date.now();
      const historicoPessoa = (session.historico || []).filter((h) => h.pedidoPor === userId);
      const registro = historicoPedidosDados.usuarios[String(userId)] || null;
      const estilo = estiloDoRegistro(registro, itensListaPermanente(userId));
      if (!estilo.artistas.length) {
        const estiloSessao = estiloDaPessoa(itensListaPermanente(userId), historicoPessoa);
        estilo.artistas = estiloSessao.artistas;
      }
      const pessoasVoz = session.voiceChannelId && guild.channels.cache.get(session.voiceChannelId)
        ? guild.channels.cache.get(session.voiceChannelId).members.filter((m) => !m.user.bot).size : 1;
      const energia = energiaCanal({ pessoasVoz,
        tocadasRecentes: (session.historico || []).filter((h) => !h.tocadaEm || agora - Number(h.tocadaEm) < 30 * 60000).length,
        tamanhoFila: session.queue.length,
        pedidosRecentes: historicoPessoa.length });
      const consulta = consultaDjVerdade(estilo, energia,
        Math.floor(Date.now() / 3600000) + estilo.totalPedidos);
      const candidatas = await resolveTracks(consulta);
      const recentesRegistro = registro
        ? Object.entries(registro.musicas || {})
            .sort((a, b) => b[1].ultimaVez - a[1].ultimaVez).slice(0, 15).map(([url]) => url)
        : [];
      const recentes = [session.current && session.current.url,
        ...(session.historico || []).slice(0, 10).map((h) => h.url),
        ...recentesRegistro].filter(Boolean);
      const bloqueadasUrls = ((bloqueadasDados.usuarios[String(userId)] || {}).itens || []).map((i) => i.url);
      let escolhida = escolherDjVerdade(candidatas, recentes, bloqueadas);
      if (extraLigado('antiRepeticao') && session.antiRepeticao !== false) {
        const alt = escolherAntiRepeticao(
          candidatas.filter((c) => !recentes.includes(c.url) &&
            !musicaBloqueada(bloqueadasDados, userId, c.url)),
          [session.current, ...(session.historico || [])].filter(Boolean));
        if (alt) escolhida = alt;
      }
      if (!escolhida) { avisar('🎧 Não achei uma boa pra você agora, **' + nome + '**.'); return true; }
      const entrou = enfileirarExtras(session, guild, [escolhida], userId, nome, false);
      avisar('🎧 DJ de verdade pra **' + nome + '**: **' + (entrou[0] && entrou[0].title) + '**' +
        (estilo.artistas.length ? ' — li seu estilo (' + estilo.artistas.slice(0, 3).join(', ') + ')' : ' — ainda aprendendo seu estilo, guarda umas na lista') +
        ' (' + estilo.totalPedidos + ' pedidos no seu registro); canal ' + energia.nivel + (energia.nivel === 'animado' ? ', subi o ritmo.' : energia.nivel === 'esfriou' ? ', troquei o estilo pra esquentar.' : '.'));
      return true;
    }
    if (acao === 'musicaFilme') {
      if (!cmd.pedido) { avisar('🎬 Fala o nome do filme/série, **' + nome + '**: "Golem, toca a do filme Homem de Ferro".'); return true; }
      const tracks = await resolveTracks(consultaFilme(cmd.pedido));
      const entrou = enfileirarExtras(session, guild, tracks.slice(0, 3), userId, nome, false);
      avisar('🎬 Trilha de **' + cmd.pedido + '** pra **' + nome + '**: **' + (entrou[0] && entrou[0].title) + '**');
      return true;
    }
    if (acao === 'maratona') {
      if (!cmd.pedido) { avisar('🏃 Fala de quem é a maratona, **' + nome + '**: "Golem, maratona Linkin Park".'); return true; }
      let tracks = [];
      try {
        const data = await runYtDlpJson(['--flat-playlist', '--dump-single-json', '--no-warnings',
          '--playlist-end', '20', 'ytsearch20:' + consultaMaratona(cmd.pedido)], 90000);
        const vistos = new Set();
        for (const e of (data.entries || [])) {
          if (!e || !e.id || vistos.has(e.id)) continue;
          vistos.add(e.id);
          tracks.push({ title: e.title || 'Sem titulo',
            url: 'https://www.youtube.com/watch?v=' + e.id,
            duration: Number(e.duration) || null,
            thumbnail: e.thumbnail || thumbYouTube('https://www.youtube.com/watch?v=' + e.id) });
        }
      } catch (_) {}
      if (!tracks.length) tracks = await resolveTracks(consultaMaratona(cmd.pedido));
      const entrou = enfileirarExtras(session, guild, tracks.slice(0, 20), userId, nome, false);
      avisar('🏃 **Maratona ' + cmd.pedido + '** montada pra **' + nome + '**: **' + entrou.length +
        ' álbum(ns)/faixa(s)** na fila, um atrás do outro. Pra parar, fala "Golem, para".');
      return true;
    }
    if (acao === 'galeraAma') {
      const top = maisGuardadasServidor(listaPermanenteDados, 10)
        .filter((i) => !musicaBloqueada(bloqueadasDados, userId, i.url) &&
          !musicaBloqueada(bloqueadasDados, userId, i.tocarUrl));
      if (!top.length) {
        avisar('❤️ Ainda não tem música guardada nas listas da galera, **' + nome + '**. Guarda com "Golem, guarda essa" que eu monto.');
        return true;
      }
      const tracks = [];
      for (const item of top) {
        try { tracks.push(...(await resolveTracks(item.tocarUrl || item.url)).slice(0, 1)); } catch (_) {}
      }
      const entrou = enfileirarExtras(session, guild, tracks, userId, nome, false);
      avisar('❤️ **Só as que a galera ama** pra **' + nome + '**: ' + entrou.length +
        ' música(s) mais guardadas do servidor na fila. Começa com **' + (entrou[0] && entrou[0].title) + '**');
      return true;
    }
  } catch (e) {
    console.error('[EXTRAS]', acao, e && e.message);
    avisar('⚙️ Não consegui fazer isso agora, **' + nome + '**: ' + (e && e.message));
    return true;
  }
  return false;
}
function payloadExtrasToggles() {
  const chaves = Object.keys(EXTRAS_PADRAO);
  const opcao = (k) => ({
    label: (EXTRAS_NOMES[k] || k).slice(0, 100), value: k,
    description: extraLigado(k) ? 'LIGADO — clica pra desligar' : 'DESLIGADO — clica pra ligar',
  });
  const linhas = [];
  for (let i = 0; i < chaves.length; i += 25) {
    linhas.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(i === 0 ? 'mus_extras' : 'mus_extras' + (i / 25 + 1))
        .setPlaceholder('Extras ' + (i + 1) + '–' + Math.min(i + 25, chaves.length) + ' — ligar/desligar')
        .addOptions(chaves.slice(i, i + 25).map(opcao))));
  }
  return { content: '⚙️ **Extras ligar/desligar** (só chefes mexem; só você vê):',
    components: linhas };
}


async function executarComandoVoz(session, guild, userId, cmd, textoOuvido) {
  const membro = guild.members.cache.get(userId);
  const nome = membro ? membro.user.username : 'alguem';
  const chefe = ehChefe({ guild, author: membro ? membro.user : { id: userId, username: nome }, member: membro });
  const donoMusica = !session.current || !session.current.pedidoPor ||
    session.current.pedidoPor === userId || chefe;
  const avisar = (texto) => {
    if (session.textChannel) enviarTemporario(session.textChannel, texto, TEMPO_AVISO.curto).catch(() => {});
  };
  if (cmd.acao === 'tocar') {
    try {
      // v89: sem IA reinterpretando o nome (era causa de musica aleatoria)
      const tracks = (await resolveTracks(cmd.pedido, { semIA: true }))
        .filter((t) => !musicaBloqueada(bloqueadasDados, userId, t.url));
      if (!tracks.length) {
        avisar('🚫 **' + nome + '**, essa ta na sua lista de bloqueadas ("essa nao"). Nao vou tocar pra voce.');
        return;
      }
      // Em duvida (busca achou algo sem nada a ver com o pedido, ou a
      // IA teve que adivinhar), confirma antes de tocar.
      const semelhanca = similaridadePedido(cmd.pedido, tracks[0].title);
      if (semelhanca === 0 || (cmd.veioIA && semelhanca < 0.5)) {
        const token = Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
        confirmacoesVoz.set(token, { tracks, pedido: cmd.pedido, userId,
          guildId: guild.id, expira: Date.now() + 90000 });
        vozLog(userId + ' duvida: pedido="' + cmd.pedido + '" achou="' +
          tracks[0].title + '" semelhanca=' + semelhanca.toFixed(2) + ' — pedindo confirmacao');
        if (session.textChannel) {
          enviarTemporario(session.textChannel, {
            content: '🎙️ **' + nome + '**, ouvi: "' + String(textoOuvido || cmd.pedido).slice(0, 120) +
              '". Achei **' + tracks[0].title + '** — e essa? Fala "Golem, sim" ou aperta:',
            components: [new ActionRowBuilder().addComponents(
              new ButtonBuilder().setCustomId('mus_voz_confirma:' + token)
                .setLabel('Sim, toca essa').setEmoji('✅').setStyle(ButtonStyle.Success),
              new ButtonBuilder().setCustomId('mus_voz_cancela:' + token)
                .setLabel('Nao era isso').setEmoji('❌').setStyle(ButtonStyle.Danger))],
          }, 90000).catch(() => {});
        }
        return;
      }
      tracks.forEach((t) => { t.pedidoPor = userId; t.pedidoPorNome = nome; });
      registrarPedido(userId, nome, tracks);
      const estavaParado = !session.current && !session.queue.length;
      if (cmd.depois && session.current) {
        session.queue = [...tracks, ...session.queue]; // agenda: depois da atual
        saveQueueState(guild.id);
        enviarPainelMusica(session, session.current);
        avisar('⏭️ Agendada pra depois da atual, **' + nome + '**: **' + tracks[0].title + '**');
        return;
      }
      session.queue.push(...tracks);
      saveQueueState(guild.id);
      avisar('🎙️ **' + nome + '** pediu por voz' +
        (textoOuvido ? ' (ouvi: "' + String(textoOuvido).slice(0, 80) + '")' : '') +
        ': **' + tracks[0].title + '**');
      if (estavaParado) playNext(guild.id);
      else enviarPainelMusica(session, session.current);
    } catch (e) { avisar('🎙️ Ouvi o pedido de **' + nome + '**, mas nao achei: ' + cmd.pedido); }
    return;
  }
  if (cmd.acao === 'clima') {
    try {
      const tracks = (await resolveTracks(consultaClima(cmd.clima)))
        .filter((t) => !musicaBloqueada(bloqueadasDados, userId, t.url));
      if (!tracks.length) throw new Error('nada');
      tracks.forEach((t) => { t.pedidoPor = userId; t.pedidoPorNome = nome; });
      registrarPedido(userId, nome, tracks);
      const estavaParado = !session.current && !session.queue.length;
      session.queue.push(...tracks);
      saveQueueState(guild.id);
      avisar('🎙️ Clima **' + cmd.clima + '** pra **' + nome + '**: **' + tracks[0].title + '**' +
        (tracks.length > 1 ? ' e mais ' + (tracks.length - 1) + ' na fila.' : ''));
      if (estavaParado) playNext(guild.id);
      else enviarPainelMusica(session, session.current);
    } catch (e) { avisar('🎙️ Nao achei musica pra esse clima agora, **' + nome + '**.'); }
    return;
  }
  if (cmd.acao === 'surpresa') {
    const recentes = [session.current && session.current.url,
      ...(session.historico || []).slice(0, 10).map((h) => h.url)].filter(Boolean);
    const bloqueadasUrls = ((bloqueadasDados.usuarios[String(userId)] || {}).itens || [])
      .map((i) => i.url);
    const escolhida = escolherSurpresa(itensListaPermanente(userId), recentes, bloqueadasUrls);
    if (escolhida) {
      await tocarItensListaVoz(session, guild, userId, nome, chefe, [escolhida], false,
        'Surpresa do seu gosto: **' + escolhida.titulo + '**');
      return;
    }
    // Sem lista/sem novidade: parecida com a ultima que a pessoa pediu.
    const ultima = (session.historico || []).find((h) => h.pedidoPor === userId) || session.current;
    if (!ultima) {
      avisar('🎁 **' + nome + '**, guarda umas musicas na sua lista primeiro ("Golem, guarda essa") que eu aprendo seu gosto pra surpresa.');
      return;
    }
    try {
      const faixa = await buscarParecida(ultima);
      if (!faixa || musicaBloqueada(bloqueadasDados, userId, faixa.url)) throw new Error('nada');
      faixa.pedidoPor = userId; faixa.pedidoPorNome = nome;
      registrarPedido(userId, nome, [faixa]);
      const estavaParado = !session.current && !session.queue.length;
      session.queue.push(faixa);
      saveQueueState(guild.id);
      avisar('🎁 Surpresa pra **' + nome + '**: **' + faixa.title + '**');
      if (estavaParado) playNext(guild.id);
      else enviarPainelMusica(session, session.current);
    } catch (e) { avisar('🎁 Nao consegui montar a surpresa agora, **' + nome + '**.'); }
    return;
  }
  if (cmd.acao === 'deNovo') {
    const ultima = (session.historico || []).find((h) => h.pedidoPor === userId) ||
      (session.current && session.current.pedidoPor === userId ? session.current : null);
    if (!ultima) {
      avisar('🔂 **' + nome + '**, voce ainda nao pediu nenhuma musica nessa sessao pra repetir.');
      return;
    }
    if (musicaBloqueada(bloqueadasDados, userId, ultima.url)) {
      avisar('🚫 **' + nome + '**, sua ultima ta bloqueada por voce mesmo ("essa nao").');
      return;
    }
    const faixa = { title: ultima.title, url: ultima.url, duration: ultima.duration || null,
      thumbnail: ultima.thumbnail || null, pedidoPor: userId, pedidoPorNome: nome };
    registrarPedido(userId, nome, faixa);
    const estavaParado = !session.current && !session.queue.length;
    session.queue.push(faixa);
    saveQueueState(guild.id);
    avisar('🔂 De novo pra **' + nome + '**: **' + faixa.title + '**');
    if (estavaParado) playNext(guild.id);
    else enviarPainelMusica(session, session.current);
    return;
  }
  if (cmd.acao === 'essaNao') {
    if (!session.current) { avisar('🚫 Nao tem nada tocando pra bloquear, **' + nome + '**.'); return; }
    const atual = session.current;
    const r = bloquearMusica(bloqueadasDados, userId,
      { url: atual.url, titulo: atual.title }, Date.now());
    if (r.ok) { bloqueadasDados = r.dados; persistirBloqueadas(); }
    if (donoMusica) {
      session.trocaManual = true;
      session.player.stop();
      avisar('🚫 **' + nome + '**, bloqueei **' + atual.title + '** pra voce e pulei. Nunca mais toco essa pra voce.');
    } else {
      avisar('🚫 **' + nome + '**, bloqueei **' + atual.title + '** pra voce: nao entra mais nos seus pedidos, lista nem surpresa. Nao pulei porque foi pedido de **' +
        (atual.pedidoPorNome || 'outra pessoa') + '**.');
    }
    return;
  }
  if (cmd.acao === 'ajudaVoz') {
    const textoAjuda = [
      '🎙️ **Tudo que eu entendo por voz** (fala "Golem, ..." de qualquer jeito):',
      '▶️ Tocar: "toca/coloca/bota/poe/solta/quero ouvir <musica ou banda>" — ou so o nome',
      '⏭️ "proxima/pula/skip/troca/outra" • ⏸️ "pausa/segura/espera" • ▶️ "continua/volta"',
      '⏹️ "para tudo/desliga a musica" • ⏮️ "anterior/volta pra anterior"',
      '🔊 "volume 150" / "aumenta o volume" / "mais baixo" / "muta" / "desmuta"',
      '📌 "guarda essa/favorita essa" • "toca minha lista/playlist" • "o que tem na minha lista"',
      '⭐ "da preferencia pra essa lista" • "toca minha musica preferida" • "minhas preferidas"',
      '🎤 "que musica e essa? / voce reconhece essa musica?" e canta um trecho',
      '🎵 "o que ta tocando?" (respondo no seu privado, com foto e botoes)',
      '✨ "toca algo parecida" • 🔀 "embaralha" • 🔁 "repete essa/a fila"',
      '🤖 "liga/desliga o automatico" • 🎤 "letra dessa musica" • 🕘 "historico"',
      '🏆 "ranking/quem mais pediu" • 📜 "mostra a fila" • 💾 "salva a fila"',
      '⏩ "avanca 30 segundos" / "volta 10 segundos" • 🗳️ "vota pra pular"',
      '🌈 "toca algo pra animar/relaxar/focar/treinar/dormir/festa..."',
      '🎁 "surpresa/me surpreende/escolhe voce" • 🔂 "de novo" (a ultima que voce pediu)',
      '🚫 "essa nao/nao gostei/nunca mais" (pula e nunca mais toca essa pra voce)',
      '🎤 "karaoke" • ⚔️ "duelo de DJs" • 🎸 "toca so rock" (modo genero)',
      '⏰ "alarme pras 7" • 🌙 "resumo da noite" • 🎂 "toca a do aniversariante"',
      '💌 "dedica <musica> pra <nome>" • 👂 "quem ta ouvindo?" • 🤫 "silencio" / "continua"',
      '📊 "enquete pizza ou hamburguer" • 🎁 "sorteia a galera do voz" (chefes)',
      '📣 "avisa a galera <recado>" (chefes) • 🚨 "raid chegando" (chefes)',
      '⏳ "contagem de 5 minutos" (chefes) • ❓ "adivinha a musica" (jogo c/ placar)',
      '🎸 "batalha Linkin Park contra AC/DC" • 📅 "musica do dia" • ✂️ "clipa esse momento"',
      '🏆 "placar da live" • 📻 "liga a radio" (programacao por horario, chefes)',
      '🎮 "promocoes" • 📜 "regras" • 🏆 "ranking do servidor" • ⭐ "meu nivel" • 🟢 "quem ta online"',
      '🧹 "limpa a fila" • 🔴 "liga o modo live" • ⏹️ "para depois dessa" • 🗑️ "tira a numero 2" • ▶️ "toca a numero 3 da fila"',
      '🕐 "que horas sao" • 📅 "que dia e hoje" • 😂 "conta uma piada" • 🎵 "mostra o painel" • 🔊 "qual o volume"',
      '📌 "adiciona essa minha lista" guarda a que ta tocando na sua lista',
      '🎧 "toca uma que eu vou gostar / escolhe pra mim" (DJ de verdade) • 🎬 "toca a do filme X" • 🏃 "maratona Linkin Park" • ❤️ "so as que a galera ama" • 📸 manda print da musica no #pedir-musica',
      '🎼 "qual e o meu estilo?" (perfil no privado) • 👥 "toca igual ao Ivan" • 💘 "compatibilidade com o Ivan"',
      '📻 "liga minha radio pessoal" • 🆕 "me indica uma banda nova" • 🌙 "toca igual aquela noite"',
      '⭐ "minhas favoritas automaticas" • ⚔️ "duelo de gosto com o Ivan" • 🎧 "toca pra galera que ta aqui"',
      '🎂 "meu aniversario musical" • 📈 "o que eu ouvia ano passado?" • ✨ "capricha" (melhor fila)',
      '🧭 "descoberta segura" • 💌 "carta da semana" • 📌 "toca a que todo mundo guardou"',
      '🎤 "sessao ao vivo" • ⏳ "volta no tempo" (suas musicas da sua epoca de ouro)',
      '🪞 "me conhece" • 🏅 "meu titulo musical" • 🎯 "toca a minha cara" • 📅 "semana do rock"',
      '👑 "surpreende o dono" • 💌 "recado musical pro Ivan quando ele entrar toca X"',
      '🧠 "cerebro musical" • 🔀 "liga a anti repeticao" • 👀 "le a sala"',
      '🎉 "modo festa" / 💬 "modo conversa" / 🔴 "modo live" • 🗂️ "o que tocou ontem a noite?"',
      '📤 "exporta minha lista" (arquivo no privado)',
      '📥 "importa essa playlist pra minha lista <link>" • 🧹 "limpa minha lista"',
      '📖 "capitulos da fila" • 🎸 "so uma de cada banda" • 📊 "estatistica do servidor"',
      '⏰ "me lembra de ouvir X amanha" • 🌈 "toca algo pra chorar/treinar/dirigir"',
      '🎯 "toca no refrao" • 🎸 "toca essa ao vivo/acustica" • 🔭 "algo que eu nunca ouvi"',
      '🔭 "so lancamentos" / "so classicos dos anos 2000" • 💾 "salva essa sessao"',
      '🧠 "liga a fila inteligente" (revezamento, chefes) • 🎚️ "liga o crossfade" (chefes)',
      '🎮 "toca a musica do jogo" (trilha do jogo do dono) • 🎙️ "modo show" (chefes)',
      '⏭️ "toca <musica> daqui a pouco/depois dessa" (agenda pra depois da atual)',
      '❓ "ajuda" mostra esta lista de novo. Frase diferente? Eu tento entender do mesmo jeito.',
    ].join('\n');
    try {
      const usuario = await client.users.fetch(userId);
      await usuario.send(textoAjuda.slice(0, 1950));
      avisar('🎙️ **' + nome + '**, mandei tudo que entendo por voz no seu privado.');
    } catch (_) { avisar(textoAjuda.slice(0, 1500)); }
    return;
  }
  if (cmd.acao === 'queMusica') {
    esperandoTrecho.set(guild.id + ':' + userId, Date.now());
    avisar('🎙️ **' + nome + '**, canta um trecho da musica agora que eu procuro pela letra. ' +
      '(So melodia ou muito desafinado e mais dificil, mas eu tento.)');
    return;
  }
  if (cmd.acao === 'guardarEssa') {
    if (!session.current) { avisar('🎙️ Nao tem nada tocando pra guardar, **' + nome + '**.'); return; }
    const atual = session.current;
    const r = adicionarItemLista(listaPermanenteDados, userId, {
      url: atual.url, tocarUrl: atual.url, titulo: atual.title,
      thumbnail: atual.thumbnail || thumbYouTube(atual.url), tipo: 'musica',
      guardadoPorNome: nome,
    }, Date.now());
    if (r.ok) { listaPermanenteDados = r.dados; persistirListaPermanente(); }
    avisar(r.ok
      ? '📌 **' + nome + '**, ' + (r.jaExistia ? 'ja tava na sua lista: **' : 'guardada na sua lista: **') + r.item.titulo + '**'
      : '🎙️ Nao consegui guardar essa agora, **' + nome + '**. Sua lista pode estar cheia.');
    return;
  }
  if (cmd.acao === 'verMinhaLista') {
    const itens = itensListaPermanente(userId);
    try {
      const usuario = await client.users.fetch(userId);
      const linhas = itens.slice(0, 25).map((i, n) => (n + 1) + '. ' + i.titulo);
      await usuario.send(itens.length
        ? '📌 **Sua lista permanente (' + itens.length + '):**\n' + linhas.join('\n') +
          (itens.length > 25 ? '\n... e mais ' + (itens.length - 25) + ' no botao 📌 Minha lista.' : '')
        : '📌 Sua lista permanente ta vazia. Fala "Golem, guarda essa" com uma musica tocando.');
      avisar('📌 **' + nome + '**, mandei sua lista no seu privado.');
    } catch (_) {
      avisar('🎙️ **' + nome + '**, nao consegui te mandar no privado (DM fechada?). Abre no botao 📌 Minha lista.');
    }
    return;
  }
  if (cmd.acao === 'tocarMinhaLista') {
    const itens = itensListaPermanente(userId);
    if (!itens.length) { avisar('🎙️ Sua lista ta vazia, **' + nome + '**. Fala "Golem, guarda essa" pra guardar a que esta tocando.'); return; }
    const tracks = [];
    for (const item of itens) {
      const reg = registrarTocadaLista(listaPermanenteDados, userId, item.id, Date.now());
      if (reg.ok) listaPermanenteDados = reg.dados;
      if (item.tipo === 'playlist') {
        try { tracks.push(...await resolveTracks(item.url)); } catch (_) {}
      } else {
        tracks.push({ title: item.titulo, url: item.tocarUrl || item.url, thumbnail: item.thumbnail });
      }
      if (tracks.length >= MAX_PLAYLIST) break;
    }
    persistirListaPermanente();
    if (!tracks.length) { avisar('🎙️ Nao consegui ler sua lista agora, **' + nome + '**.'); return; }
    tracks.forEach((t) => { t.pedidoPor = userId; t.pedidoPorNome = nome; });
    registrarPedido(userId, nome, faixa);
    const estavaParado = !session.current && !session.queue.length;
    session.queue.push(...tracks);
    saveQueueState(guild.id);
    avisar('🎙️ Tocando a lista de **' + nome + '** (' + tracks.length + ' musica(s)).');
    if (estavaParado) playNext(guild.id);
    else enviarPainelMusica(session, session.current);
    return;
  }
  if (cmd.acao === 'parecida') {
    if (!session.current) { avisar('🎙️ Nao tem nada tocando pra achar parecida, **' + nome + '**.'); return; }
    try {
      const faixa = await buscarParecida(session.current);
      if (!faixa) { avisar('✨ Nao achei uma parecida boa agora.'); return; }
      faixa.pedidoPor = userId; faixa.pedidoPorNome = nome;
      registrarPedido(userId, nome, faixa);
      session.queue.push(faixa);
      saveQueueState(guild.id);
      enviarPainelMusica(session, session.current);
      avisar('✨ Parecida na fila, pedido por voz de **' + nome + '**: **' + faixa.title + '**');
    } catch (e) { avisar('✨ Nao consegui achar parecida agora.'); }
    return;
  }
  if (cmd.acao === 'volume') {
    const antesVol = limitarVolume(session.volume);
    session.volume = limitarVolume(cmd.valor);
    session.mutado = false;
    session.abaixandoVoz = false;
    vozLog('volume por voz de ' + nome + ': ' + antesVol + '% -> ' + session.volume + '%');
    aplicarVolume(session);
    salvarVolume(session);
    enviarPainelMusica(session, session.current);
    avisar('🔊 Volume **' + session.volume + '%**, pedido por voz de **' + nome + '**.');
    return;
  }
  if (cmd.acao === 'oQueTocando') {
    if (!session.current) { avisar('🎙️ Nao tem nada tocando agora, **' + nome + '**.'); return; }
    const atual = session.current;
    const foto = atual.thumbnail || thumbYouTube(atual.url);
    const pos = posicaoAtualSegundos(session);
    const tempo = formatarTempo(pos) + '/' + (atual.duration ? formatarTempo(atual.duration) : '--:--');
    // Texto no content = aparece na previa da notificacao no cantinho do PC.
    const textoNotificacao = '🎵 Tocando agora: ' + atual.title +
      ' • ' + tempo + ' • Volume ' + limitarVolume(session.volume) + '%';
    const token = Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
    dmTocando.set(token, { guildId: guild.id, url: atual.url, title: atual.title,
      thumbnail: foto, ts: Date.now() });
    const embed = new EmbedBuilder().setColor(0xdc2626)
      .setTitle('🎵 Tocando agora')
      .setDescription('**' + atual.title + '**\n⏱️ ' + tempo +
        ' • 🔊 Volume ' + limitarVolume(session.volume) + '%' +
        (atual.pedidoPorNome ? '\nPedido por **' + atual.pedidoPorNome + '**' : ''));
    if (foto) embed.setImage(foto);
    const botoes = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mus_dm_tocar:' + token)
        .setLabel('Tocar de novo').setEmoji('▶️').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('mus_dm_guardar:' + token)
        .setLabel('Guardar na minha lista').setEmoji('📌').setStyle(ButtonStyle.Primary));
    try {
      const usuario = await client.users.fetch(userId);
      await usuario.send({ content: textoNotificacao, embeds: [embed], components: [botoes] });
    } catch (_) {
      avisar('🎵 Tocando agora: **' + atual.title + '** • ' + tempo +
        ' • Volume ' + limitarVolume(session.volume) + '% (nao consegui mandar no seu privado, **' + nome + '** — DM fechada?)');
    }
    return;
  }
  if (cmd.acao === 'preferenciaLista') {
    await tocarItensListaVoz(session, guild, userId, nome, chefe,
      itensListaPermanente(userId), true, 'Sua lista');
    return;
  }
  if (cmd.acao === 'tocarMinhaListaVoz') { /* reservado */ return; }
  if (cmd.acao === 'tocarPreferida') {
    const pref = musicaPreferida(itensListaPermanente(userId));
    if (!pref) { avisar('⭐ Sua lista ta vazia, **' + nome + '**. Guarda uma musica primeiro: "Golem, guarda essa".'); return; }
    await tocarItensListaVoz(session, guild, userId, nome, chefe, [pref], true,
      'Sua preferida **' + pref.titulo + '**');
    return;
  }
  if (cmd.acao === 'tocarPreferidas') {
    await tocarItensListaVoz(session, guild, userId, nome, chefe,
      ordenarPreferidas(itensListaPermanente(userId)), true, 'Suas preferidas');
    return;
  }
  if (cmd.acao === 'verPreferidas') {
    const itens = ordenarPreferidas(itensListaPermanente(userId));
    try {
      const usuario = await client.users.fetch(userId);
      await usuario.send(itens.length
        ? '⭐ **Suas músicas preferidas (' + itens.length + '):**\n' +
          itens.slice(0, 25).map((i, n) => (n + 1) + '. ' + i.titulo +
            ' — tocada ' + (Number(i.vezesTocada) || 0) + 'x, guardada ' +
            (Number(i.vezesGuardada) || 0) + 'x').join('\n')
        : '⭐ Sua lista ta vazia. Fala "Golem, guarda essa" com uma musica tocando.');
      avisar('⭐ **' + nome + '**, mandei suas preferidas no seu privado.');
    } catch (_) {
      avisar('🎙️ **' + nome + '**, nao consegui te mandar no privado (DM fechada?). Abre no Menu > ⭐ Músicas preferidas.');
    }
    return;
  }
  if (cmd.acao === 'preferenciaMusica') {
    try {
      const tracks = await resolveTracks(cmd.pedido);
      tracks.forEach((t) => { t.pedidoPor = userId; t.pedidoPorNome = nome; });
      registrarPedido(userId, nome, tracks);
      if (session.current && !donoMusica) {
        session.queue = [...tracks, ...session.queue];
        saveQueueState(guild.id);
        enviarPainelMusica(session, session.current);
        avisar('⭐ Preferencia dada, **' + nome + '**: **' + tracks[0].title + '** na frente da fila.');
      } else if (session.current) {
        session.queue = [...tracks, session.current, ...session.queue];
        saveQueueState(guild.id);
        session.trocaManual = true;
        session.player.stop();
        avisar('⭐ Preferencia dada, **' + nome + '**: tocando **' + tracks[0].title + '** agora.');
      } else {
        session.queue.push(...tracks);
        saveQueueState(guild.id);
        avisar('⭐ Tocando com preferencia, **' + nome + '**: **' + tracks[0].title + '**');
        playNext(guild.id);
      }
    } catch (e) { avisar('🎙️ Ouvi o pedido de **' + nome + '**, mas nao achei: ' + cmd.pedido); }
    return;
  }
  if (cmd.acao === 'volumePasso' || cmd.acao === 'mutar') {
    if (cmd.acao === 'mutar') {
      if (cmd.mutado && !session.mutado) session.volumeAntesMute = session.volume > 0 ? session.volume : VOLUME_PADRAO;
      session.mutado = !!cmd.mutado;
      if (!session.mutado && !session.volume) session.volume = limitarVolume(session.volumeAntesMute || VOLUME_PADRAO);
    } else {
      // v113: passo de voz CLARO (era 10 em 60% = quase nada): 25 ate
      // 100%, 50 acima, teto 400%. Log antes->depois pra provar.
      const antes = limitarVolume(session.volume);
      const passo = antes < 100 ? 25 : 50;
      session.mutado = false;
      session.abaixandoVoz = false; // extra de abaixar ao falar nao interfere
      session.volume = limitarVolume(antes + cmd.direcao * passo);
      vozLog('volume por voz de ' + nome + ': ' + antes + '% -> ' + session.volume + '%');
      temposLog('volume-voz ' + antes + '->' + session.volume);
    }
    aplicarVolume(session);
    salvarVolume(session);
    enviarPainelMusica(session, session.current);
    avisar(session.mutado
      ? '🔇 Mutado, pedido por voz de **' + nome + '**.'
      : '🔊 Volume **' + session.volume + '%**, pedido por voz de **' + nome + '**.');
    return;
  }
  if (cmd.acao === 'letra' || cmd.acao === 'historico' || cmd.acao === 'ranking' || cmd.acao === 'fila') {
    let textoDm = '';
    if (cmd.acao === 'letra') {
      if (!session.current) { avisar('🎤 Nao tem nada tocando pra ver a letra, **' + nome + '**.'); return; }
      const achada = await buscarLetra(session.current.title).catch(() => null);
      textoDm = achada
        ? ('🎤 **' + achada.titulo + '**\n\n' + achada.letra).slice(0, 1950)
        : '🎤 Nao achei a letra de **' + session.current.title + '** no servico gratuito.';
    } else if (cmd.acao === 'historico') {
      const hist = session.historico || [];
      textoDm = hist.length
        ? '🕘 **Últimas tocadas:**\n' + hist.slice(0, 15).map((h, i) =>
            (i + 1) + '. ' + h.title + (h.pedidoPorNome ? ' — ' + h.pedidoPorNome : '')).join('\n')
        : '🕘 Histórico vazio ainda.';
    } else if (cmd.acao === 'ranking') {
      const lista = rankingPedidos(rankingPedidosDados, Date.now());
      textoDm = lista.length
        ? '🎵 **Ranking da galera — quem mais pediu na semana**\n' +
          lista.map((x, i) => (i + 1) + '. **' + (x.nome || x.userId) + '** — ' + x.total + ' pedido(s)' +
            (extraLigado('tituloMusical') ? ' • ' + tituloMusicalDe(historicoPedidosDados.usuarios[String(x.userId)]).titulo : '')).join('\n')
        : '🎵 Ninguem pediu musica essa semana ainda.';
    } else {
      textoDm = (session.current ? '🎵 Tocando: **' + session.current.title + '**\n' : '⏹️ Nada tocando agora.\n') +
        (session.queue.length
          ? session.queue.slice(0, 15).map((t, i) => (i + 1) + '. ' + t.title).join('\n')
          : 'Fila vazia depois dessa.');
    }
    try {
      const usuario = await client.users.fetch(userId);
      await usuario.send(textoDm.slice(0, 1950));
      avisar('🎙️ **' + nome + '**, mandei no seu privado.');
    } catch (_) { avisar(textoDm.slice(0, 1500)); }
    return;
  }
  if (cmd.acao === 'salvarFila') {
    if (!session.current && !session.queue.length) { avisar('💾 A fila ta vazia, **' + nome + '**.'); return; }
    let dados = listaPermanenteDados, salvas = 0;
    for (const item of itensSalvarFila(session)) {
      const r = adicionarItemLista(dados, userId, { ...item, guardadoPorNome: nome }, Date.now());
      if (r.ok) { dados = r.dados; salvas++; }
    }
    listaPermanenteDados = dados;
    persistirListaPermanente();
    avisar('💾 **' + nome + '**, salvei **' + salvas + ' musica(s)** da fila na sua lista permanente.');
    return;
  }
  if (cmd.acao === 'embaralhar') {
    if (!chefe) { avisar('🔀 Embaralhar so o Pedrao_PH ou o Golem_Sinistro mexe, **' + nome + '**.'); return; }
    if (!session.queue.length) { avisar('🔀 A fila ta vazia, **' + nome + '**.'); return; }
    session.queue = embaralharArray(session.queue);
    saveQueueState(guild.id);
    enviarPainelMusica(session, session.current);
    avisar('🔀 Fila embaralhada por voz de **' + nome + '** (' + session.queue.length + ' musicas).');
    return;
  }
  if (cmd.acao === 'automatico') {
    session.autoplay = !!cmd.ligado;
    enviarPainelMusica(session, session.current);
    if (session.autoplay && !session.current && !session.queue.length) playNext(guild.id);
    avisar(session.autoplay
      ? '🤖 Modo automatico **LIGADO**, pedido por voz de **' + nome + '**.'
      : '🤖 Modo automatico **DESLIGADO**, pedido por voz de **' + nome + '**.');
    return;
  }
  if (cmd.acao === 'votarPular') {
    if (!session.current) { avisar('🗳️ Nao tem musica tocando pra votar, **' + nome + '**.'); return; }
    session.votosPular = session.votosPular || new Set();
    session.votosPular.add(userId);
    const precisa = votosNecessarios(humanosNoCanalVoz(session));
    const votos = session.votosPular.size;
    enviarPainelMusica(session, session.current);
    if (votos >= precisa) {
      session.trocaManual = true;
      session.player.stop();
      avisar('🗳️ Votação passou (' + votos + '/' + precisa + '): pulando, voto por voz de **' + nome + '**.');
    } else {
      avisar('🗳️ Voto por voz de **' + nome + '**: **' + votos + '/' + precisa + '** pra pular.');
    }
    return;
  }
  if (cmd.acao === 'continua' && session.silencioAtivo) {
    session.silencioAtivo = false;
    session.volume = session.volumeAntesSilencio || 100;
    aplicarVolume(session); salvarVolume(session);
    enviarPainelMusica(session, session.current);
    avisar('🔊 Voltei o volume pra **' + session.volume + '%**, **' + nome + '**.');
    return;
  }
  // Cobertura total v89: servidor, assistente e fila por numero
  if (cmd.acao === 'promocoesVoz') {
    const texto = await buildPromoMessage().catch(() => null);
    avisar(texto ? texto.slice(0, 1900)
      : '🎮 **' + nome + '**, nao achei promocao boa agora. Tenta de novo daqui a pouco.');
    return;
  }
  if (cmd.acao === 'regrasVoz') {
    avisar('📜 **Regras do servidor**, **' + nome + '**:\n' + REGRAS_SERVIDOR.join('\n'));
    return;
  }
  if (cmd.acao === 'rankingServidor') {
    const lista = Object.entries(xpDados).sort((a, b) => b[1].xp - a[1].xp).slice(0, 10);
    avisar(lista.length
      ? '🏆 **Ranking do servidor**:\n' + lista.map(([, d], i) =>
          '`' + (i + 1) + '.` **' + d.nome + '** — nivel ' + nivelDe(d.xp) + ' (' + d.xp + ' XP)').join('\n')
      : '🏆 Ainda ninguem tem XP, **' + nome + '**. Conversa no servidor que sobe.');
    return;
  }
  if (cmd.acao === 'meuNivel') {
    const meu = xpDados[userId];
    avisar(meu
      ? '⭐ **' + nome + '**, voce ta no **nivel ' + nivelDe(meu.xp) + '** com **' + meu.xp + ' XP**.'
      : '⭐ **' + nome + '**, voce ainda nao tem XP. Conversa no servidor que comeca a subir.');
    return;
  }
  if (cmd.acao === 'quemOnline') {
    const online = guild.members.cache.filter((m) => !m.user.bot &&
      m.presence && m.presence.status !== 'offline').size;
    avisar('🟢 **' + nome + '**, tem **' + online + '** pessoa(s) online no servidor agora.');
    return;
  }
  if (cmd.acao === 'convitesVoz') {
    avisar('📨 **' + nome + '**, seus convites e recompensas tao no canal de anuncios, ' +
      'no painel de convites — la tem o botao "Meus convites".');
    return;
  }
  if (cmd.acao === 'limparFila') {
    if (!chefe && session.queue.some((t) => t.pedidoPor && t.pedidoPor !== userId)) {
      avisar('🧹 **' + nome + '**, limpar a fila inteira com pedido dos outros e so chefe. ' +
        'Posso tirar as suas: fala "Golem, tira a numero X".');
      return;
    }
    const qtd = session.queue.length;
    session.queue = [];
    saveQueueState(guild.id);
    enviarPainelMusica(session, session.current);
    avisar('🧹 Fila limpa, **' + nome + '**: tirei **' + qtd + '** musica(s). A atual continua.');
    return;
  }
  if (cmd.acao === 'modoLiveVoz') {
    session.modoLive = cmd.ligado !== false;
    salvarMusicaConfig(session);
    if (!session.modoLive) restaurarVolumeCheio(session);
    if (session.modoLive) garantirEscuta(session, guild).catch(() => {});
    enviarPainelMusica(session, session.current);
    avisar('🔴 Modo live **' + (session.modoLive ? 'LIGADO' : 'DESLIGADO') +
      '**, pedido por voz de **' + nome + '**.' +
      (session.modoLive ? ' A musica abaixa quando o dono falar.' : ''));
    return;
  }
  if (cmd.acao === 'pararDepois') {
    session.pararDepoisAtual = true;
    avisar('⏹️ Beleza, **' + nome + '**: quando essa acabar, eu paro e nao puxo a proxima.');
    return;
  }
  if (cmd.acao === 'tirarNumero' || cmd.acao === 'tocarNumero') {
    const idx = (Number(cmd.numero) || 0) - 1;
    const alvo = session.queue[idx];
    if (!alvo) {
      avisar('📜 **' + nome + '**, nao tem musica numero **' + cmd.numero +
        '** na fila (tem ' + session.queue.length + '). Fala "Golem, mostra a fila".');
      return;
    }
    if (cmd.acao === 'tirarNumero') {
      if (!chefe && alvo.pedidoPor && alvo.pedidoPor !== userId) {
        avisar('📜 **' + nome + '**, a numero ' + cmd.numero + ' foi pedido de **' +
          (alvo.pedidoPorNome || 'outra pessoa') + '**. So quem pediu ou chefe tira.');
        return;
      }
      session.queue.splice(idx, 1);
      saveQueueState(guild.id);
      enviarPainelMusica(session, session.current);
      avisar('🗑️ Tirei a numero ' + cmd.numero + ' da fila, **' + nome + '**: **' + alvo.title + '**');
    } else {
      session.queue.splice(idx, 1);
      session.queue.unshift(alvo);
      saveQueueState(guild.id);
      session.trocaManual = true;
      if (session.current) session.player.stop();
      else playNext(guild.id);
      avisar('▶️ Tocando a numero ' + cmd.numero + ' agora, **' + nome + '**: **' + alvo.title + '**');
    }
    return;
  }
  if (cmd.acao === 'horaAgora') {
    const agora = new Date().toLocaleTimeString('pt-BR',
      { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
    avisar('🕐 **' + nome + '**, agora sao **' + agora + '** (horario de Brasilia).');
    return;
  }
  if (cmd.acao === 'dataHoje') {
    const hoje = new Date().toLocaleDateString('pt-BR',
      { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Sao_Paulo' });
    avisar('📅 **' + nome + '**, hoje e **' + hoje + '**.');
    return;
  }
  if (cmd.acao === 'piadaVoz') {
    const piadas = [
      'Por que o livro de matematica se suicidou? Porque tinha muitos problemas.',
      'O que o pato falou pra pata? Vem qua.',
      'Por que a vaca foi pro espaco? Pra ver a via lactea.',
      'O que o tomate foi fazer no banco? Tirar extrato.',
      'Por que o computador foi ao medico? Tava com virus.',
    ];
    avisar('😂 ' + piadas[Math.floor(Math.random() * piadas.length)]);
    return;
  }
  if (cmd.acao === 'quemCriou') {
    avisar('🤖 Eu sou o **Golem**, bot do Servidor de Live, criado por **Pedrão_PH**. ' +
      'Fala "Golem, ajuda" que eu mostro tudo que entendo por voz.');
    return;
  }
  if (cmd.acao === 'painelVoz') {
    enviarPainelMusica(session, session.current, { novaMusica: true });
    avisar('🎵 Painel atualizado ai embaixo, **' + nome + '**.');
    return;
  }
  if (cmd.acao === 'quemPediuEssa') {
    avisar(session.current
      ? '🎵 Essa (**' + session.current.title + '**) foi pedido de **' +
        (session.current.pedidoPorNome || (session.current.automatica ? 'Automatico' : 'Golem')) + '**.'
      : '🎵 Nao ta tocando nada agora, **' + nome + '**.');
    return;
  }
  if (cmd.acao === 'volumeAtual') {
    avisar('🔊 Volume agora: **' + (session.mutado ? 'mutado' : (session.volume || 100) + '%') +
      '**, **' + nome + '**. Fala "Golem, volume 150" pra mudar.');
    return;
  }
  if (cmd.acao === 'obrigadoVoz') {
    avisar('🤖 De nada, **' + nome + '**. Precisando, e so falar "Golem, ...".');
    return;
  }
  if (cmd.acao === 'saudacaoVoz') {
    avisar('🤖 Fala, **' + nome + '**! Pede ai: "Golem, toca ..." ou "Golem, ajuda".');
    return;
  }
  if (cmd.acao === 'duoVoz') {
    avisar('🎮 **' + nome + '**, pra montar duo escreve `duo <jogo>` no chat que eu chamo a galera.');
    return;
  }
  if (cmd.acao === 'tirarDaLista') {
    if (!session.current) { avisar('📌 Nao ta tocando nada pra tirar da lista, **' + nome + '**.'); return; }
    const rem = removerItemLista(listaPermanenteDados, userId,
      idItemLista(session.current.url), Date.now());
    if (rem.ok) { listaPermanenteDados = rem.dados; persistirListaPermanente(); }
    avisar(rem.ok
      ? '📌 Tirei **' + session.current.title + '** da sua lista, **' + nome + '**.'
      : '📌 **' + session.current.title + '** nao tava na sua lista, **' + nome + '**.');
    return;
  }
  if (await executarExtrasVoz(session, guild, userId, nome, chefe, donoMusica, cmd, avisar)) return;
  if (!session.current || !donoMusica) return;
  if (cmd.acao === 'repetir') {
    session.repeticao = ['off', 'musica', 'fila'].includes(cmd.modo) ? cmd.modo : 'musica';
    salvarMusicaConfig(session);
    enviarPainelMusica(session, session.current);
    const nomesRep = { off: 'DESLIGADO', musica: 'esta música', fila: 'a fila inteira' };
    avisar('🔁 Repetir: **' + nomesRep[session.repeticao] + '**, pedido por voz de **' + nome + '**.');
    return;
  }
  if (cmd.acao === 'avancar') {
    const pos = buscarNaMusica(session, guild.id, Number(cmd.segundos) || 10);
    avisar((cmd.segundos > 0 ? '⏩ Avançando' : '⏪ Voltando') + ' pra ' + formatarTempo(pos) +
      ', pedido por voz de **' + nome + '**.');
    return;
  }
  if (cmd.acao === 'proxima') { session.trocaManual = true; session.player.stop(); avisar('🎙️ Próxima, pedido por voz de **' + nome + '**.'); }
  else if (cmd.acao === 'pausa') {
    session.player.pause(); session.pausado = true;
    if (session.currentStart) { session.currentOffset = (session.currentOffset || 0) + (Date.now() - session.currentStart) / 1000; session.currentStart = null; }
    enviarPainelMusica(session, session.current);
  } else if (cmd.acao === 'continua') {
    session.player.unpause(); session.pausado = false; session.currentStart = Date.now();
    enviarPainelMusica(session, session.current);
  } else if (cmd.acao === 'anterior') { voltarAnterior(session, guild.id); }
  else if (cmd.acao === 'parar') { destroySession(guild.id); }
}
async function procurarPorTrechoCantado(session, guild, userId, texto) {
  const membro = guild.members.cache.get(userId);
  const nome = membro ? membro.user.username : 'alguem';
  const avisar = (msg) => {
    if (session.textChannel) enviarTemporario(session.textChannel, msg, TEMPO_AVISO.curto).catch(() => {});
  };
  const letra = String(texto || '').replace(/\s+/g, ' ').trim();
  if (letra.length < 8) {
    avisar('🎙️ **' + nome + '**, ouvi pouco trecho. Fala "Golem, que musica e essa?" e canta um pedaco maior da letra.');
    return;
  }
  try {
    const tracks = await resolveTracks(letra + ' musica');
    if (!tracks.length) throw new Error('nada');
    const faixa = tracks[0];
    faixa.pedidoPor = userId; faixa.pedidoPorNome = nome;
    registrarPedido(userId, nome, faixa);
    const estavaParado = !session.current && !session.queue.length;
    session.queue.push(faixa);
    saveQueueState(guild.id);
    const foto = faixa.thumbnail || thumbYouTube(faixa.url);
    if (session.textChannel) {
      const embed = new EmbedBuilder().setColor(0xdc2626)
        .setTitle('🎤 Achei pelo trecho que voce cantou')
        .setDescription('**' + faixa.title + '**\nOuvi: "' + letra.slice(0, 120) + '"\nPedido por voz de **' + nome + '**');
      if (foto) embed.setThumbnail(foto);
      enviarTemporario(session.textChannel, { embeds: [embed] }, TEMPO_AVISO.curto).catch(() => {});
    }
    if (estavaParado) playNext(guild.id);
    else enviarPainelMusica(session, session.current);
  } catch (e) {
    avisar('🎙️ **' + nome + '**, nao achei musica com esse trecho: "' + letra.slice(0, 80) +
      '". Tenta cantar um pedaco maior da letra (so melodia/desafinado e mais dificil).');
  }
}
function voltarAnterior(session, guildId) {
  const hist = session.historico || [];
  if (!hist.length) return false;
  const anterior = { ...hist[0], offset: 0, retomadas: 0 };
  session.historico = hist.slice(1);
  if (session.current) session.queue.unshift(session.current);
  session.queue.unshift(anterior);
  saveQueueState(guildId);
  if (session.current) { session.trocaManual = true; session.player.stop(); }
  else playNext(guildId);
  return true;
}
function buscarNaMusica(session, guildId, deltaSegundos) {
  if (!session.current) return null;
  const pos = Math.max(0, posicaoAtualSegundos(session) + deltaSegundos);
  const atual = { ...session.current, offset: pos, retomadas: 0 };
  session.queue.unshift(atual);
  saveQueueState(guildId);
  session.trocaManual = true;
  session.player.stop();
  return pos;
}

// Botoes embaixo do "Tocando agora": pausar/continuar, proxima, parar, fila
function botoesMusica(session) {
  // v83 final (senhor): compacto e certinho — 5 botoes por fileira em
  // TODAS as fileiras, sem buraco. Discord aceita no maximo 5 fileiras
  // por mensagem: as 4 fileiras de controle + 1 fileira cheia com
  // lista/menu/guardar/playlist/ajuda (lista e menu nao cabem como
  // barras separadas junto das 4 fileiras; o contador da lista e por
  // pessoa e aparece na expansao efemera, nao no painel compartilhado).
  const votos = session && session.votosPular ? session.votosPular.size : 0;
  const humanos = humanosNoCanalVoz(session);
  const precisa = votosNecessarios(humanos);
  const repetindo = session && session.repeticao && session.repeticao !== 'off';
  const btn = (id, label, emoji, style, disabled) => {
    const b = new ButtonBuilder().setCustomId(id).setStyle(style || ButtonStyle.Secondary);
    if (label) b.setLabel(label);
    if (emoji) b.setEmoji(emoji);
    if (disabled) b.setDisabled(true);
    return b;
  };
  return [
    new ActionRowBuilder().addComponents(
      btn('mus_anterior', null, '⏮️'),
      btn('mus_voltar10', '10s', '⏪'),
      btn('mus_pausar', 'Pausar', '⏸️'),
      btn('mus_continuar', 'Continuar', '▶️', ButtonStyle.Success),
      btn('mus_avancar10', '10s', '⏩'),
    ),
    new ActionRowBuilder().addComponents(
      btn('mus_pular', 'Próxima', '⏭️', ButtonStyle.Primary),
      btn('mus_parar', 'Parar', '⏹️', ButtonStyle.Danger),
      btn('mus_repetir', repetindo ? 'Repetir: ' + (session.repeticao === 'musica' ? 'música' : 'fila') : 'Repetir', '🔁', repetindo ? ButtonStyle.Success : ButtonStyle.Secondary),
      btn('mus_embaralhar', 'Embaralhar', '🔀'),
      // Maisinho so ➕, sem texto: guarda a que esta tocando na lista
      // permanente DE QUEM CLICAR.
      btn('mus_guardar_atual', '➕', null, ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      btn('mus_letra', 'Letra', '🎤'),
      btn('mus_votar_pular', 'Pular (' + votos + '/' + precisa + ')', '🗳️'),
      btn('mus_fila', 'Fila', '📜', ButtonStyle.Success),
      btn('mus_auto', session && session.autoplay === false ? 'Automático: DESLIGADO' : 'Automático: LIGADO', '🤖', session && session.autoplay === false ? ButtonStyle.Secondary : ButtonStyle.Primary),
      btn('mus_vol_menos', null, '🔉'),
    ),
    new ActionRowBuilder().addComponents(
      btn('mus_vol_atual', textoVolume(session), null, ButtonStyle.Secondary, true),
      btn('mus_vol_mais', null, '🔊'),
      btn('mus_vol_mute', session && session.mutado ? 'Desmutar' : 'Mutar', session && session.mutado ? '🔊' : '🔇', session && session.mutado ? ButtonStyle.Success : ButtonStyle.Danger),
      btn('mus_voz', session && session.pedidoVoz ? 'Voz: LIGADO' : 'Voz: DESLIGADO', '🎙️', session && session.pedidoVoz ? ButtonStyle.Success : ButtonStyle.Secondary),
      btn('mus_parecida', 'Parecida', '✨'),
    ),
    new ActionRowBuilder().addComponents(
      btn('mus_minha_lista', 'Minha lista', '📌'),
      btn('mus_menu_abrir', '☰ Menu do Golem', null),
      btn('mus_guardar', 'Guardar link', '➕', ButtonStyle.Primary),
      btn('mus_menu_playlist', 'Playlist', '🎧'),
      btn('mus_menu_ajuda', 'Ajuda', '❓'),
    ),
  ];
}
function humanosNoCanalVoz(session) {
  try {
    const guild = session && session.guildId ? client.guilds.cache.get(session.guildId) : null;
    const canal = guild && session.voiceChannelId ? guild.channels.cache.get(session.voiceChannelId) : null;
    if (canal && canal.members) return Math.max(1, canal.members.filter((m) => !m.user.bot).size);
  } catch (_) {}
  return 1;
}

function menuMusica() {
  // Menu do Golem (abre efemero pelo botao ☰): historico, salvar fila,
  // modo live e ranking de pedidos + tudo que ja existia. Nada removido.
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('mus_menu')
      .setPlaceholder('☰ Menu do Golem — escolhe uma opção')
      .addOptions(
        { label: 'Histórico', value: 'historico', emoji: '🕘', description: 'Últimas tocadas: tocar de novo ou guardar' },
        { label: 'Músicas preferidas', value: 'preferidas', emoji: '⭐', description: 'Suas mais tocadas/guardadas: ver e tocar' },
        { label: 'Salvar fila na minha lista', value: 'salvar_fila', emoji: '💾', description: 'Guarda a atual e a fila na sua lista permanente' },
        { label: 'Modo live ligar/desligar', value: 'modo_live', emoji: '🔴', description: 'Volume abaixa sozinho quando o dono fala' },
        { label: 'Ranking da galera', value: 'ranking_pedidos', emoji: '🎵', description: 'Quem mais pediu música na semana' },
        { label: 'Embaralhar a fila', value: 'embaralhar', emoji: '🔀', description: 'Mistura a ordem das próximas músicas' },
        { label: 'Limpar a fila', value: 'limpar', emoji: '🧹', description: 'Apaga as próximas, mantém a atual' },
        { label: 'Ver a playlist', value: 'playlist', emoji: '🎧', description: 'Mostra a escala e a lista completa' },
        { label: 'Ranking do servidor', value: 'ranking', emoji: '🏆', description: 'Quem tem mais XP' },
        { label: 'Regras do servidor', value: 'regras', emoji: '📜', description: 'As 12 regras e os castigos' },
        { label: 'Promoções de jogos', value: 'promocoes', emoji: '🎮', description: 'Ofertas e jogos grátis de hoje' },
        { label: 'Karaokê no canal', value: 'karaoke', emoji: '🎤', description: 'Letra acompanhando a música no canal' },
        { label: 'Duelo de DJs', value: 'duelo', emoji: '⚔️', description: 'Galera vota qual das próximas toca' },
        { label: 'Resumo da noite', value: 'resumo_noite', emoji: '🌙', description: 'O que mais tocou e quem mais pediu' },
        { label: 'Placar da live', value: 'placar_live', emoji: '🏆', description: 'Quem mais interage durante a live' },
        { label: 'Clipar este momento', value: 'clipar', emoji: '✂️', description: 'Guarda o momento pros cortes' },
        { label: 'Música do dia', value: 'musica_dia', emoji: '📅', description: 'A escolhida de hoje pro servidor' },
        { label: 'Quem está ouvindo', value: 'quem_ouvindo', emoji: '👂', description: 'Lista de quem está no canal de voz' },
        { label: 'Adivinha a música', value: 'adivinha', emoji: '❓', description: 'Toca 5s e a galera chuta, com placar' },
        { label: 'Rádio do servidor', value: 'radio', emoji: '📻', description: 'Programação por horário (chefes ligam)' },
        { label: 'DJ de verdade', value: 'dj_verdade', emoji: '🎧', description: 'Escolhe pelo seu estilo e energia do canal' },
        { label: 'Só as que a galera ama', value: 'galera_ama', emoji: '❤️', description: 'Mais guardadas do servidor na fila' },
        { label: 'Extras ligar/desligar', value: 'extras', emoji: '⚙️', description: 'Liga/desliga cada extra (só chefes)' },
        { label: 'Ajuda / comandos', value: 'ajuda', emoji: '❓', description: 'O que dá pra pedir pro Golem' },
      ),
  );
}

// ===== Componentes novos do Discord (17/12/2026): Overflow Menu + Collapsible =====
// Overflow Menu: as 7 opcoes do antigo select "Menu do Golem" agrupadas
// atras de um botao so (Fila / Servidor), sem remover nenhuma opcao.
// Collapsible: o controle de volume abre/fecha na tela de cada pessoa,
// comecando aberto pra nao esconder o que o Pedro aprovou.
// Os dois exigem Components V2 (flag IS_COMPONENTS_V2), que desliga
// content/embeds naquela mensagem: o painel vira Container vermelho com
// texto, miniatura, botoes e os componentes novos. Se o Discord recusar
// (ou a lib nao tiver os builders), cai pro painel antigo embed+select.
// Painel em JSON puro da API do Discord: os builders Overflow/Collapsible
// NAO existem no discord.js instalado no PC (erros.log: "sem
// Overflow/Collapsible") — era por isso que o painel caia pro antigo e o
// clique no volume estourava o tempo. JSON puro nao depende da lib.
function overflowMenuMusica() {
  const item = (valor, label, emoji, description, style) => ({
    type: 26, custom_id: 'mus_menu:' + valor, label, description,
    emoji: { name: emoji }, style: style || 1,
  });
  return {
    type: 25, // Overflow Menu
    groups: [
      { label: 'Fila', components: [
        item('historico', 'Histórico', '🕘', 'Últimas tocadas: tocar de novo ou guardar'),
        item('salvar_fila', 'Salvar fila na minha lista', '💾', 'Guarda a atual e a fila na sua lista'),
        item('modo_live', 'Modo live ligar/desligar', '🔴', 'Volume abaixa quando o dono fala'),
        item('ranking_pedidos', 'Ranking da galera', '🎵', 'Quem mais pediu música na semana'),
        item('embaralhar', 'Embaralhar a fila', '🔀', 'Mistura a ordem das proximas musicas'),
        item('limpar', 'Limpar a fila', '🧹', 'Apaga as proximas, mantem a atual', 2),
        item('playlist', 'Ver a playlist', '🎧', 'Mostra a escala e a lista completa'),
      ]},
      { label: 'Servidor', components: [
        item('ranking', 'Ranking do servidor', '🏆', 'Quem tem mais XP'),
        item('regras', 'Regras do servidor', '📜', 'As 12 regras e os castigos'),
        item('promocoes', 'Promocoes de jogos', '🎮', 'Ofertas e jogos gratis de hoje'),
        item('ajuda', 'Ajuda / comandos', '❓', 'O que da pra pedir pro Golem'),
      ]},
    ],
  };
}

function painelMusicaAntigo(track, session) {
  const embed = track
    ? embedMusica(track, session && session.pausado ? '⏸️ Pausado' : null, session)
    : embedSimples(COR.aviso, '⏹️ Fila acabou', 'Fico aqui no canal de voz esperando. Pede outra com `tocar <musica>` ou `cola uma playlist de <artista>`.' + (session ? '\n' + barraVolume(session) : ''));
  // v83: painel igual ao aprovado + barra pequena da lista no meio, antes do
  // Menu do Golem (5 linhas no limite do Discord, nada removido). A
  // lista e POR USUARIO: nenhum item aparece neste painel compartilhado.
  return { embeds: [embed], components: botoesMusica(session) };
}

function painelMusicaPayload(track, session) {
  const linhas = botoesMusica(session); // 5 fileiras cheias de 5
  const texto = track
    ? '## ' + (session && session.pausado ? '⏸️ Pausado' : '🎵 Tocando agora') +
      '\n## **' + String(track.title || '').slice(0, 300) + '**' +
      (session ? '\n⏱️ ' + formatarTempo(posicaoAtualSegundos(session)) + ' ' +
        barraProgresso(posicaoAtualSegundos(session), track.duration) + ' ' +
        (track.duration ? formatarTempo(track.duration) : '--:--') + ' • ' + textoVolume(session) : '') +
      '\nClique no ➕ para guardar esta música na sua lista' +
      '\n-# Golem • Servidor de Live • criado por Pedrão_PH'
    : '## ⏹️ Fila acabou\nFico aqui no canal de voz esperando. Pede outra com `tocar <musica>` ou `cola uma playlist de <artista>`.' +
      '\n-# Golem • Servidor de Live • criado por Pedrão_PH';
  const thumb = track ? (track.thumbnail || thumbYouTube(track.url)) : null;
  const container = {
    type: 17, accent_color: COR.musica,
    components: [
      { type: 10, content: texto },
      ...(thumb ? [{ type: 12, items: [{ media: { url: thumb } }] }] : []), // foto grande
      { type: 14, divider: true },
      ...linhas.map((l) => l.toJSON()),
    ],
  };
  return {
    components: [container],
    flags: (MessageFlags && MessageFlags.IsComponentsV2) || 32768,
    embeds: [],
  };
}

function ehMensagemPainel(m) {
  if (!m || !client.user || !m.author || m.author.id !== client.user.id) return false;
  if (painelMsgIds.has(m.id)) return true;
  try { if (JSON.stringify(m.components || []).includes('mus_pausar')) return true; } catch (_) {}
  const titulo = m.embeds && m.embeds[0] && m.embeds[0].title;
  return /Tocando agora|Fila acabou|Pausado/.test(titulo || '');
}
function painelEhV2(msg) {
  return !!(msg && msg.flags && MessageFlags && msg.flags.has && msg.flags.has(MessageFlags.IsComponentsV2));
}
// Painel FIXO (regra do senhor): um painel so, sempre presente e ativo
// no #pedir-musica, nunca some sozinho. So sai do lugar quando comeca
// outra musica: painel novo na frente e o antigo removido, nunca dois.
// Sem musica nova, edita no lugar (progresso/cliques).
function detalheErroPainel(e) {
  if (!e) return 'sem detalhe';
  let extra = '';
  try { if (e.rawError && e.rawError.errors) extra = ' ' + JSON.stringify(e.rawError.errors).slice(0, 400); } catch (_) {}
  return (e.code || '') + ' ' + (e.message || e) + extra;
}
function painelLog(linha) {
  try {
    const arq = path.join(__dirname, 'painel.log');
    try {
      if (fs.existsSync(arq) && fs.statSync(arq).size > 1024 * 1024) {
        fs.renameSync(arq, path.join(__dirname, 'painel-velho.log'));
      }
    } catch (_) {}
    fs.appendFileSync(arq, '[' + new Date().toISOString() + '] ' +
      String(linha).replace(/\s+/g, ' ').slice(0, 500) + '\n');
  } catch (_) {}
}
function enviarPainelMusica(session, track, opcoes) {
  if (!session || !session.textChannel) return Promise.resolve(null);
  // v89 (painel AINDA mostrava outra musica na tela do senhor, sem erro
  // nenhum no log): a edicao ia parar numa mensagem adotada antiga
  // enquanto outro painel ficava visivel no canal. Agora, trocou a
  // musica = painel NOVO na frente, TODOS os outros paineis do canal
  // apagados, e cada passo registrado em painel.log com nome+id.
  const urlAlvo = (track || session.current || {}).url || null;
  const novaMusica = !!(opcoes && opcoes.novaMusica) ||
    painelPrecisaTrocar(session.painelTrackUrl, urlAlvo);
  session.painelPendente = {
    novaMusica: novaMusica || !!(session.painelPendente && session.painelPendente.novaMusica),
  };
  if (session.painelRodando) return session.painelFila || Promise.resolve(null);
  session.painelRodando = true;
  session.painelInicioEm = Date.now(); // v107 vigia de autocorrecao
  session.painelFila = (async () => {
    try {
      while (true) {
        const pendente = session.painelPendente;
        if (!pendente) { session.painelRodando = false; break; }
        session.painelPendente = null;
        const atual = session.current || null; // sempre a de agora
        await atualizarPainelMusica(session, atual, { novaMusica: pendente.novaMusica });
        session.painelTrackUrl = atual ? atual.url : null;
      }
    } catch (e) {
      session.painelRodando = false;
      painelLog('ERRO ' + detalheErroPainel(e));
      console.error('[PAINEL]', detalheErroPainel(e));
    }
    return session.painelMsg || null;
  })();
  return session.painelFila;
}
async function limparPaineisAntigos(canal, manterId) {
  // Apaga qualquer outro painel nas ultimas 50 mensagens: um so, o novo.
  let apagados = 0;
  try {
    const msgs = await canal.messages.fetch({ limit: 50 }).catch(() => null);
    if (!msgs) return 0;
    for (const m of msgs.values()) {
      if (m.id === manterId) continue;
      if (m.type === 6 && m.author && client.user && m.author.id === client.user.id) {
        m.delete().catch(() => {}); continue;
      }
      if (ehMensagemPainel(m)) {
        painelMsgIds.delete(m.id);
        await m.delete().catch(() => {});
        apagados++;
      }
    }
  } catch (_) {}
  return apagados;
}
async function atualizarPainelMusica(session, track, opcoes) {
  const canal = session.textChannel;
  const registrar = (msg, acao) => {
    session.painelMsg = msg;
    session.painelMsgId = msg.id;
    session.painelChannelId = canal.id;
    painelMsgIds.add(msg.id);
    painelLog(acao + ' msg=' + msg.id + ' musica="' +
      (track ? track.title : '(nenhuma)') + '"');
    return msg;
  };
  const criarNovo = async (motivo) => {
    let erro = null;
    const nova = await enviarComPrioridade(canal, painelMusicaAntigo(track, session), 'silencioso')
      .catch((e) => { erro = e; return null; });
    if (!nova) {
      painelLog('criar falhou (' + motivo + '): ' + detalheErroPainel(erro));
      console.error('[PAINEL] Nao consegui criar o painel: ' + detalheErroPainel(erro));
      return null;
    }
    session.painelCriadoEm = Date.now();
    const registrado = registrar(nova, 'CRIOU (' + motivo + ')');
    // v113: limpar antigos (fetch 50 + deletes) nao segura o painel novo
    // nem a fila de paineis — vai em segundo plano.
    limparPaineisAntigos(canal, nova.id).then((apagados) => {
      if (apagados) painelLog('limpei ' + apagados + ' painel(is) antigo(s) do canal');
    }).catch(() => {});
    return registrado;
  };

  // Trocou a musica: painel limpo na frente, sem depender de edicao.
  if (opcoes && opcoes.novaMusica) {
    const nova = await criarNovo('musica nova');
    if (nova) return nova;
    // Se criar falhar, cai pra editar o atual abaixo (nunca sem painel).
  }
  if (!session.painelMsg && session.painelMsgId &&
      (!session.painelChannelId || session.painelChannelId === canal.id)) {
    session.painelMsg = await canal.messages.fetch(session.painelMsgId).catch(() => null);
    if (session.painelMsg) painelLog('adotou painel salvo msg=' + session.painelMsg.id);
  }
  if (session.painelMsg && session.painelMsg.channel &&
      session.painelMsg.channel.id !== canal.id) {
    const velha = session.painelMsg;
    session.painelMsg = null;
    painelMsgIds.delete(velha.id);
    velha.delete().catch(() => {});
  }
  if (session.painelMsg) {
    painelMsgIds.add(session.painelMsg.id);
    if (painelEhV2(session.painelMsg)) {
      // Painel V2 antigo nao renderiza no cliente do senhor: troca ja,
      // sem congelar o painel por minutos esperando.
      const nova = await criarNovo('troca painel V2');
      if (nova) return nova;
      return session.painelMsg;
    }
    const payloadEdicao = painelMusicaAntigo(track, session);
    payloadEdicao.allowedMentions = { parse: [] };
    let erroEdicao = null;
    const editada = await session.painelMsg.edit(payloadEdicao)
      .catch((e) => { erroEdicao = e; return null; });
    if (editada) return registrar(editada, 'EDITOU');
    painelLog('edicao falhou: ' + detalheErroPainel(erroEdicao) + ' — recriando');
    const nova = await criarNovo('edicao falhou');
    if (nova) return nova;
    return session.painelMsg;
  }
  // Sem painel nenhum: cria (trava anti-spam so pra recriacao sem troca)
  if (!(opcoes && opcoes.novaMusica) &&
      Date.now() - (session.painelCriadoEm || 0) < 30000) return null;
  return criarNovo('sem painel');
}
// Vigia do painel: progresso + conferir se o painel mostra a musica certa
const vigiaProgresso = setInterval(() => {
  for (const session of sessions.values()) {
    if (!session.textChannel) continue;
    const urlAtual = session.current ? session.current.url : null;
    if (painelPrecisaTrocar(session.painelTrackUrl, urlAtual)) {
      painelLog('vigia: painel mostrava outra musica, forcando troca pra "' +
        (session.current ? session.current.title : '') + '"');
      enviarPainelMusica(session, session.current, { novaMusica: true });
    } else if (session.current && !session.pausado && session.painelMsg) {
      enviarPainelMusica(session, session.current);
    }
  }
}, 20000);
if (vigiaProgresso.unref) vigiaProgresso.unref();
const vigiaPainel = setInterval(() => {
  for (const session of sessions.values()) {
    if (!session.textChannel) continue;
    if (!session.painelMsg) { enviarPainelMusica(session, session.current); continue; }
    session.textChannel.messages.fetch(session.painelMsg.id).catch((e) => {
      if (!e || e.code !== 10008) return; // so recria se sumiu de verdade
      painelLog('painel sumiu do canal, recriando');
      painelMsgIds.delete(session.painelMsg.id);
      session.painelMsg = null;
      session.painelMsgId = null;
      session.painelTrackUrl = null;
      enviarPainelMusica(session, session.current, { novaMusica: true });
    });
  }
}, 60000);
if (vigiaPainel.unref) vigiaPainel.unref();


// ===== v107: autocorrecao (ele se conserta sozinho, com seguranca) =====
// Vigia interno: observa erros repetidos + saude das pecas (escuta,
// transcricao, painel, volume, fila) e aplica SO correcao conhecida
// da lista fechada. IA gratuita so diagnostica erro desconhecido ou
// que insistiu; nunca reescreve codigo, nunca mexe em chave, nunca
// publica. Liga/desliga no Menu > Extras (autocorrecao). So o PC
// principal age (reserva nao corrige por cima).
const autocorrecaoEstado = new Map(); // tipo -> {erros:[], tentativas:[], ultimaCorrecaoEm, ultimoAvisoEm, escaladoEm}
let autocorrecaoUltimoDiagnosticoIA = 0;
function autocorrecaoLog(linha) {
  try {
    const arq = path.join(__dirname, 'autocorrecao.log');
    try {
      if (fs.existsSync(arq) && fs.statSync(arq).size > 1024 * 1024) {
        fs.renameSync(arq, path.join(__dirname, 'autocorrecao-velho.log'));
      }
    } catch (_) {}
    fs.appendFileSync(arq, '[' + new Date().toISOString() + '] ' +
      sanitizarLogAutocorrecao(linha).replace(/\s+/g, ' ') + '\n');
  } catch (_) {}
}
function autocorrecaoLigada() {
  try { return typeof extraLigado === 'function' && extraLigado('autocorrecao'); }
  catch (_) { return false; }
}
function estadoAutocorrecao(tipo) {
  let e = autocorrecaoEstado.get(tipo);
  if (!e) {
    e = { erros: [], tentativas: [], ultimaCorrecaoEm: 0, ultimoAvisoEm: 0, escaladoEm: 0 };
    autocorrecaoEstado.set(tipo, e);
  }
  return e;
}
function avisarAutocorrecao(texto, tipo) {
  const e = estadoAutocorrecao(tipo);
  if (Date.now() - e.ultimoAvisoEm < 10 * 60 * 1000) return; // sem spam
  e.ultimoAvisoEm = Date.now();
  autocorrecaoLog('AVISO ' + tipo + ': ' + texto.replace(/\n/g, ' | '));
  if (canalControle) {
    enviarTemporario(canalControle, texto, 2 * 60 * 60 * 1000).catch(() => {});
  }
}
// Aplica UMA correcao da lista fechada. Retorna true se agiu.
async function aplicarCorrecaoSegura(correcao, motivo) {
  let agiu = false;
  try {
    if (correcao === 'reiniciar-escuta') {
      for (const session of sessions.values()) {
        if (!session.pedidoVoz && !session.modoLive) continue;
        const guild = session.guildRef ||
          (session.guildId ? client.guilds.cache.get(session.guildId) : null);
        if (!guild) continue;
        session.escutando = false; // forca refazer a escuta
        await garantirEscuta(session, guild).catch(() => {});
        agiu = true;
      }
    } else if (correcao === 'trocar-provedor-transcricao') {
      // Alterna a ordem: quem estava falhando descansa 2min e o outro
      // (Gemini/local) assume; se os dois descansam, libera os dois.
      const agora = Date.now();
      if (agora >= groqSttBloqueadoAte) groqSttBloqueadoAte = agora + 2 * 60 * 1000;
      else if (agora >= geminiSttBloqueadoAte) geminiSttBloqueadoAte = agora + 2 * 60 * 1000;
      else { groqSttBloqueadoAte = 0; geminiSttBloqueadoAte = 0; }
      whisperServerPronto = false; // proxima fala sonda o residente de novo
      agiu = true;
    } else if (correcao === 'encerrar-servidor-orfao') {
      whisperServerPronto = false;
      await matarWhisperServerOrfao();
      const whisper = await garantirReconhecedor().catch(() => null);
      if (whisper) await garantirWhisperServer(whisper).catch(() => false);
      agiu = true;
    } else if (correcao === 'recriar-painel') {
      for (const session of sessions.values()) {
        if (!session.textChannel) continue;
        session.painelRodando = false;
        session.painelPendente = null;
        session.painelTrackUrl = null;
        enviarPainelMusica(session, session.current, { novaMusica: true });
        agiu = true;
      }
    } else if (correcao === 'limpar-fila-transcricao') {
      // Destrava a fila: geracao nova invalida o loop preso e as falas
      // velhas saem; fala curta recente continua e e processada.
      geracaoTranscricaoVoz++;
      processandoTranscricaoVoz = false;
      const agora = Date.now();
      for (let i = filaTranscricaoVoz.length - 1; i >= 0; i--) {
        if (agora - filaTranscricaoVoz[i].criadoEm > 30000) filaTranscricaoVoz.splice(i, 1);
      }
      const proxima = filaTranscricaoVoz[0];
      if (proxima) processarFilaVoz(proxima.session, proxima.guild, proxima.userId).catch(() => {});
      agiu = true;
    } else if (correcao === 'restaurar-volume') {
      for (const session of sessions.values()) {
        restaurarVolumeCheio(session);
        if (session.fadeTimer) { clearInterval(session.fadeTimer); session.fadeTimer = null; }
        session.fadeFator = 1;
        aplicarVolume(session);
        agiu = true;
      }
    } else if (correcao === 'destravar-fila-musica') {
      for (const session of sessions.values()) {
        if (session.advancing && Date.now() - (session.advancingDesde || 0) > 60000) {
          session.advancing = false;
        }
        const estadoPlayer = session.player && session.player.state &&
          session.player.state.status;
        if (!session.current && session.queue.length && !session.advancing &&
            estadoPlayer === AudioPlayerStatus.Idle) {
          playNext(session.guildId);
          agiu = true;
        } else if (session.current && !session.pausado && !session.advancing &&
            estadoPlayer === AudioPlayerStatus.Idle &&
            Date.now() - (session.currentStart || 0) > 120000) {
          // Tocando no papel, parado no player: avanca pra proxima.
          session.trocaManual = true;
          playNext(session.guildId);
          agiu = true;
        }
      }
    } else if (correcao === 'limpar-cache-busca') {
      // v112: apagar TUDO derrubava preload/busca quentes e a troca
      // seguinte pagava a extracao inteira de novo (05:38Z). So sai o
      // vencido/falho; o valido continua quente e o preload reagenda.
      try {
        for (const [url, e] of cacheStream) {
          if (!e || (!e.promessa && (!e.direta || Date.now() - e.ts >= CACHE_STREAM_MS))) {
            cacheStream.delete(url);
          }
        }
      } catch (_) {}
      try {
        if (typeof cacheBusca !== 'undefined') {
          for (const [chave, e] of cacheBusca) {
            if (!e || Date.now() - e.ts >= CACHE_BUSCA_MS) cacheBusca.delete(chave);
          }
        }
      } catch (_) {}
      try { for (const session of sessions.values()) agendarPreload(session); } catch (_) {}
      agiu = true;
    }
  } catch (e) {
    autocorrecaoLog('correcao ' + correcao + ' falhou (' + motivo + '): ' + (e && e.message));
    return false;
  }
  if (agiu) autocorrecaoLog('CORRIGIU ' + correcao + ' (' + motivo + ')');
  return agiu;
}
// IA gratuita diagnostica erro desconhecido/insistente. So escolhe da
// lista; qualquer outra coisa e rejeitada por validarDiagnostico.
async function diagnosticarComIA(tipo, rotulo, trechoLog) {
  if (Date.now() - autocorrecaoUltimoDiagnosticoIA < 900000) return null;
  autocorrecaoUltimoDiagnosticoIA = Date.now();
  const prompt =
    'Voce e o vigia de autocorrecao de um bot de musica do Discord. ' +
    'Problema repetido: ' + rotulo + '. Trecho do log (sem chaves): "' +
    sanitizarLogAutocorrecao(trechoLog) + '". ' +
    'Responda SOMENTE um JSON {"causa":"causa provavel em portugues claro, 1 frase",' +
    '"correcao":"uma destas: ' + Object.keys(AUTOCORRECOES).join(', ') + '",' +
    '"precisa_codigo":true ou false}. ' +
    'Escolha correcao diferente de "nenhuma" so se ela resolver de verdade. ' +
    'Nunca sugira mexer em chave, publicar ou reescrever codigo.';
  try {
    if (GROQ_API_KEY) {
      for (const model of GROQ_MODELS) {
        const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + GROQ_API_KEY },
          body: JSON.stringify({ model, temperature: 0, max_tokens: 200,
            messages: [{ role: 'user', content: prompt }] }),
          signal: AbortSignal.timeout(8000),
        }).catch(() => null);
        if (!resp || !resp.ok) continue;
        const data = await resp.json().catch(() => null);
        const diag = validarDiagnosticoAutocorrecao(data && data.choices &&
          data.choices[0] && data.choices[0].message && data.choices[0].message.content);
        if (diag) return diag;
      }
    }
    if (GEMINI_API_KEY) {
      for (const model of GEMINI_MODELS) {
        const resp = await fetch(
          'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
            signal: AbortSignal.timeout(8000),
          }).catch(() => null);
        if (!resp || !resp.ok) continue;
        const data = await resp.json().catch(() => null);
        const partes = data && data.candidates && data.candidates[0] &&
          data.candidates[0].content && data.candidates[0].content.parts;
        const diag = validarDiagnosticoAutocorrecao(
          (partes || []).map((x) => x.text || '').join(''));
        if (diag) return diag;
      }
    }
  } catch (_) {}
  return null;
}
async function tratarProblemaAutocorrecao(tipo, rotulo, correcaoConhecida, trechoLog) {
  if (!instanciaAtiva || !autocorrecaoLigada()) return;
  const e = estadoAutocorrecao(tipo);
  const agora = Date.now();
  const decisao = decidirAutocorrecao(
    { ligado: true, tentativas: e.tentativas, ultimaCorrecaoEm: e.ultimaCorrecaoEm }, agora);
  if (decisao === 'esperar') return;
  if (decisao === 'escalar') {
    if (agora - e.escaladoEm < 60 * 60 * 1000) return;
    e.escaladoEm = agora;
    const diag = await diagnosticarComIA(tipo, rotulo, trechoLog);
    autocorrecaoLog('ESCALOU ' + tipo + ' (' + rotulo + ')' +
      (diag ? ' causa IA: ' + diag.causa : ' sem diagnostico IA'));
    avisarAutocorrecao(montarAvisoAutocorrecao({
      versao: VERSAO_ATUAL, pc: NOME_PC, rotulo, escalou: true,
      causa: diag ? diag.causa : '',
    }), tipo);
    return;
  }
  let correcao = correcaoConhecida;
  let causa = '';
  if (!correcao) {
    const diag = await diagnosticarComIA(tipo, rotulo, trechoLog);
    if (diag) { correcao = diag.correcao; causa = diag.causa; }
  }
  if (!correcao || correcao === 'nenhuma') {
    if (agora - e.escaladoEm < 60 * 60 * 1000) return;
    e.escaladoEm = agora;
    autocorrecaoLog('SEM CORRECAO SEGURA ' + tipo + ' (' + rotulo + ')' +
      (causa ? ' causa IA: ' + causa : ''));
    avisarAutocorrecao(montarAvisoAutocorrecao({
      versao: VERSAO_ATUAL, pc: NOME_PC, rotulo, escalou: true, causa,
    }), tipo);
    return;
  }
  e.tentativas.push(agora);
  e.ultimaCorrecaoEm = agora;
  const agiu = await aplicarCorrecaoSegura(correcao, rotulo);
  if (agiu) {
    avisarAutocorrecao(montarAvisoAutocorrecao({
      versao: VERSAO_ATUAL, pc: NOME_PC, rotulo, correcao, causa,
    }), tipo);
  }
}
// Observador de erros: chamado de registrarErro a cada console.error.
// So age em padrao REPETIDO (3x em 10min), nunca num erro solto.
function autocorrecaoObservar(texto) {
  try {
    if (!instanciaAtiva || !autocorrecaoLigada()) return;
    const limpo = sanitizarLogAutocorrecao(texto);
    if (/\[AVISO-ERRO\]|autocorrecao/i.test(limpo)) return; // nao se observa
    const classe = classificarErroAutocorrecao(limpo);
    const tipo = classe ? classe.tipo : 'desconhecido';
    const e = estadoAutocorrecao(tipo);
    const agora = Date.now();
    e.erros = e.erros.filter((ts) => agora - ts < 10 * 60 * 1000);
    e.erros.push(agora);
    if (e.erros.length < 3) return;
    e.erros = [];
    tratarProblemaAutocorrecao(tipo,
      classe ? classe.rotulo : 'erro desconhecido se repetindo',
      classe ? classe.correcao : null, limpo).catch(() => {});
  } catch (_) {}
}
// Vigia de saude (60s): pega o que nao vira erro no log — peca travada
// calada. Cada achado passa pela mesma decisao (cooldown/teto/aviso).
const vigiaAutocorrecao = setInterval(() => {
  try {
    if (!instanciaAtiva || !autocorrecaoLigada()) return;
    const agora = Date.now();
    // Fila de transcricao presa: processando ha mais de 90s ou fala
    // esperando ha mais de 60s sem ninguem processar.
    if ((processandoTranscricaoVoz && transcricaoJobInicioEm &&
        agora - transcricaoJobInicioEm > 90000) ||
        (!processandoTranscricaoVoz && filaTranscricaoVoz.length &&
        agora - filaTranscricaoVoz[0].criadoEm > 60000)) {
      tratarProblemaAutocorrecao('fila-transcricao',
        'fila de transcricao de voz travada', 'limpar-fila-transcricao',
        'processando=' + processandoTranscricaoVoz + ' fila=' + filaTranscricaoVoz.length)
        .catch(() => {});
    }
    for (const session of sessions.values()) {
      // Painel rodando ha mais de 60s = travado; divergente = errado.
      if (session.textChannel && session.painelRodando &&
          session.painelInicioEm && agora - session.painelInicioEm > 60000) {
        tratarProblemaAutocorrecao('painel', 'painel Tocando agora travado',
          'recriar-painel', 'painelRodando ha ' +
          Math.round((agora - session.painelInicioEm) / 1000) + 's').catch(() => {});
      }
      // Volume preso: abaixado sem captura, dono "falando" velho, fade preso.
      const fadePreso = session.fadeFator && session.fadeFator !== 1 &&
        !(typeof extraLigado === 'function' && extraLigado('crossfade'));
      if ((session.abaixandoVoz && !session.capturasAtivas) ||
          (session.donoFalando && agora - (session.donoFalandoEm || 0) > 15000) ||
          fadePreso) {
        tratarProblemaAutocorrecao('volume', 'volume preso/abaixando sozinho',
          'restaurar-volume', 'abaixandoVoz=' + !!session.abaixandoVoz +
          ' donoFalando=' + !!session.donoFalando + ' fade=' + session.fadeFator)
          .catch(() => {});
      }
      // Escuta ligada no papel, morta na pratica.
      if ((session.pedidoVoz || session.modoLive) && session.voiceChannelId) {
        const estado = session.connection && session.connection.state &&
          session.connection.state.status;
        if (!session.escutando || estado !== VoiceConnectionStatus.Ready) {
          if (!session.escutaRuimDesde) session.escutaRuimDesde = agora;
          else if (agora - session.escutaRuimDesde > 90000) {
            tratarProblemaAutocorrecao('escuta', 'escuta do canal de voz falhando',
              'reiniciar-escuta', 'escutando=' + !!session.escutando +
              ' estado=' + estado).catch(() => {});
          }
        } else session.escutaRuimDesde = 0;
      }
      // Fila de musica: advancing preso ou player parado com fila.
      if (session.advancing && !session.advancingDesde) session.advancingDesde = agora;
      if (!session.advancing) session.advancingDesde = 0;
      const estadoPlayer = session.player && session.player.state &&
        session.player.state.status;
      if ((session.advancing && agora - (session.advancingDesde || agora) > 90000) ||
          (!session.current && session.queue.length && !session.advancing &&
          estadoPlayer === AudioPlayerStatus.Idle)) {
        tratarProblemaAutocorrecao('fila-musica', 'fila/player de musica travado',
          'destravar-fila-musica', 'advancing=' + !!session.advancing +
          ' fila=' + session.queue.length + ' player=' + estadoPlayer).catch(() => {});
      }
    }
  } catch (_) {}
}, 60000);
if (vigiaAutocorrecao.unref) vigiaAutocorrecao.unref();
autocorrecaoLog('autocorrecao v' + VERSAO_ATUAL + ' carregada (liga/desliga no Menu > Extras)');


function menuNumeros(session, numeroAtual) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('mus_numero')
      .setPlaceholder('🎯 Tocar agora: escolhe o numero')
      .addOptions(session.queue.slice(0, 25).map((t, i) => ({
        label: (numeroAtual + 1 + i) + '. ' + t.title.replace(/[|*_`~]/g, '').slice(0, 90),
        value: String(numeroAtual + 1 + i),
      }))),
  );
}

async function responderErroInteracao(interaction) {
  try {
    if (!interaction.isRepliable || !interaction.isRepliable()) return;
    if (interaction.deferred && !interaction.replied) {
      await interaction.editReply({ content: '⚠️ Deu um erro aqui, senhor. Tenta de novo.' }).catch(() => {});
    } else if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: '⚠️ Deu um erro aqui, senhor. Tenta de novo.', ephemeral: true }).catch(() => {});
    }
  } catch (_) {}
}
async function tratarInteracao(interaction) {
  if (!instanciaAtiva) {
    // v67 reserva: responde so pra nao dar erro no Discord, sem executar
    try { if (interaction.isRepliable && interaction.isRepliable()) await interaction.reply({ content: 'To de reserva nesse PC, outro Golem ta no comando agora.', ephemeral: true }); } catch (e) {}
    return;
  }
  if (interaction.isChatInputCommand()) {
    const cmd = interaction.commandName;
    const texto = cmd === 'tocar' ? 'tocar ' + interaction.options.getString('musica')
      : cmd === 'duo' ? 'duo ' + (interaction.options.getString('jogo') || '')
      : cmd === 'aniversario' ? 'aniversario ' + (interaction.options.getString('data') || '')
      : cmd === 'sugerir' ? 'sugerir ' + (interaction.options.getString('texto') || '')
      : cmd === 'organizar' ? 'organizar servidor'
      : cmd === 'limpar' ? 'limpa tudo'
      : cmd === 'convites' ? 'convites ' + (interaction.options.getString('texto') || '') : cmd;
    // v83: /tocar (e comandos de musica) no #pedir-musica respondem
    // EFEMERO: painel continua aparecendo pra todos, escrita nao acumula.
    const efemeroMusica = ehCanalPedirMusicaNome((interaction.channel && interaction.channel.name) || '') &&
      ['tocar', 'fila', 'pular', 'pausar', 'continuar', 'parar'].includes(cmd);
    const deferiu = await interaction.deferReply({ ephemeral: efemeroMusica }).then(() => true).catch(() => false);
    if (!deferiu) return responderErroInteracao(interaction);
    const falsa = {
      author: interaction.user, member: interaction.member, guild: interaction.guild,
      channel: interaction.channel, content: texto, attachments: new Map(),
      mentions: { has: () => false }, delete: async () => {},
      reply: async (payload) => {
        const p = typeof payload === 'string' ? { content: payload } : payload;
        await interaction.editReply(p).catch(() => {});
        return { edit: async (p2) => interaction.editReply(typeof p2 === 'string' ? { content: p2 } : p2).catch(() => {}), delete: async () => {} };
      },
    };
    client.emit('messageCreate', falsa);
    return;
  }
  // v83: modal do Guardar link (reserva ja foi barrada no topo)
  if (interaction.isModalSubmit && interaction.isModalSubmit() && interaction.customId === 'mus_guardar_modal') {
    await interaction.deferReply({ ephemeral: true }).catch(() => {});
    try {
      const link = interaction.fields.getTextInputValue('link');
      const resolvido = await resolverLinkGuardado(link);
      const r = adicionarItemLista(listaPermanenteDados, interaction.user.id,
        { ...resolvido, guardadoPorNome: interaction.user.username }, Date.now());
      if (!r.ok) {
        return interaction.editReply({ content: '📌 Sua lista permanente ta cheia (' + LISTA_PERMANENTE_MAX + '), senhor. Remove alguma pra guardar outra.' }).catch(() => {});
      }
      listaPermanenteDados = r.dados;
      persistirListaPermanente();
      return interaction.editReply({
        content: r.jaExistia ? '📌 Essa ja tava na sua lista, senhor — atualizei a fotinha/nome dela:' : '📌 Guardada na sua lista permanente, senhor (so voce ve):',
        embeds: [embedItemGuardado(r.item)], components: [botoesItemGuardado(r.item)] }).catch(() => {});
    } catch (e) {
      return interaction.editReply({ content: '⚠️ Nao consegui guardar: ' + e.message }).catch(() => {});
    }
  }
  // v83: escolheu na lista permanente -> detalhe com fotinha + Tocar/Remover
  if (interaction.isStringSelectMenu() && interaction.customId === 'mus_lista_permanente') {
    const id = interaction.values[0];
    if (id === '__vazia') {
      return interaction.reply({ content: '📌 Sua lista ta vazia ainda, senhor. Clica em ➕ **Guardar link** e cola o link da musica ou playlist.', ephemeral: true });
    }
    const item = itemGuardadoDoUsuario(interaction.user.id, id); // so a propria lista
    if (!item) return interaction.reply({ content: 'Essa nao ta na sua lista permanente. Abre **Minha lista** de novo.', ephemeral: true });
    return interaction.reply({ embeds: [embedItemGuardado(item)],
      components: [botoesItemGuardado(item)], ephemeral: true });
  }
  if (interaction.isStringSelectMenu() && interaction.customId === 'mus_historico') {
    const session = sessions.get(interaction.guild.id);
    const idx = parseInt(interaction.values[0], 10);
    const item = session && session.historico ? session.historico[idx] : null;
    if (!item) return interaction.reply({ content: 'Essa ja saiu do histórico. Abre de novo pelo Menu.', ephemeral: true });
    const e = embedMusica(item, '🕘 Do histórico');
    return interaction.reply({ embeds: [e], ephemeral: true, components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mus_hist_tocar:' + idx).setLabel('Tocar de novo').setEmoji('▶️').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('mus_hist_guardar:' + idx).setLabel('Guardar na minha lista').setEmoji('📌').setStyle(ButtonStyle.Primary),
    )] });
  }
  if (interaction.isStringSelectMenu() && interaction.customId === 'mus_numero') {
    const session = sessions.get(interaction.guild.id);
    const chefe = ehChefe({ guild: interaction.guild, author: interaction.user, member: interaction.member });
    if (!session || !session.queue.length) return interaction.reply({ content: 'A fila ta vazia.', ephemeral: true });
    const alvo = parseInt(interaction.values[0], 10);
    const numeroAtual = (session.tocadas || 0) + 1;
    const idx = alvo - numeroAtual - 1;
    if (idx < 0 || idx >= session.queue.length) return interaction.reply({ content: 'Essa ja tocou ou saiu da lista. Manda `ver a playlist` de novo.', ephemeral: true });
    const faixa = session.queue.splice(idx, 1)[0];
    session.queue.unshift(faixa);
    if (session.current) {
      const podePular = !session.current.pedidoPor || session.current.pedidoPor === interaction.user.id || chefe;
      if (!podePular) {
        saveQueueState(interaction.guild.id);
        return interaction.reply({ content: '⭐ **' + faixa.title + '** foi pra frente e toca assim que a atual acabar.', ephemeral: true });
      }
      session.queue.splice(1, 0, session.current);
      saveQueueState(interaction.guild.id);
      session.trocaManual = true;
      session.player.stop();
      return interaction.reply({ content: '⭐ Tocando agora: **' + faixa.title + '**. A anterior volta como proxima.', ephemeral: true });
    }
    saveQueueState(interaction.guild.id);
    playNext(interaction.guild.id);
    return interaction.reply({ content: '⭐ Tocando: **' + faixa.title + '**', ephemeral: true });
  }
  if (interaction.isStringSelectMenu() && /^mus_extras\d*$/.test(interaction.customId)) {
    const chefe = ehChefe({ guild: interaction.guild, author: interaction.user, member: interaction.member });
    if (!chefe) return interaction.reply({ content: 'Extras só um chefe liga/desliga.', ephemeral: true });
    const chave = interaction.values[0];
    if (!(chave in EXTRAS_PADRAO)) return interaction.reply({ content: 'Extra desconhecido.', ephemeral: true });
    extrasDados.config[chave] = !extraLigado(chave);
    salvarExtras();
    if (chave === 'abaixarVoz' || chave === 'crossfade') {
      for (const sessao of sessions.values()) { try { aplicarVolume(sessao); } catch (_) {} }
    }
    return interaction.update(payloadExtrasToggles()).catch(() => {});
  }
  if (interaction.isButton() && /^mus_(duelo|batalha|enquete):/.test(interaction.customId)) {
    const partes = interaction.customId.split(':');
    return votarExtras(interaction, partes[0].slice(4), Number(partes[1]));
  }
  const escolhaMenu = (interaction.isStringSelectMenu() && interaction.customId === 'mus_menu')
    ? interaction.values[0]
    : (interaction.customId && interaction.customId.startsWith('mus_menu:'))
      ? interaction.customId.slice('mus_menu:'.length) : null;
  if (escolhaMenu) {
    const escolha = escolhaMenu;
    const session = sessions.get(interaction.guild.id);
    const chefe = ehChefe({ guild: interaction.guild, author: interaction.user, member: interaction.member });
    try {
      if (escolha === 'extras') {
        if (!chefe) return interaction.reply({ content: 'Extras só um chefe liga/desliga.', ephemeral: true });
        return interaction.reply({ ...payloadExtrasToggles(), ephemeral: true });
      }
      if (['karaoke','duelo','resumo_noite','placar_live','clipar','musica_dia','quem_ouvindo','adivinha','radio','dj_verdade','galera_ama'].includes(escolha)) {
        const mapaAcao = { resumo_noite: 'resumoNoite', placar_live: 'placarLive',
          musica_dia: 'musicaDoDia', quem_ouvindo: 'quemOuvindo', dj_verdade: 'djVerdade', galera_ama: 'galeraAma' };
        const acao = mapaAcao[escolha] || escolha;
        if (!session && !['resumoNoite','placarLive','radio'].includes(acao)) {
          return interaction.reply({ content: 'Não tem sessão de música agora.', ephemeral: true });
        }
        const sessao = session || { queue: [], historico: [], textChannel: interaction.channel };
        const donoMusica = !sessao.current || !sessao.current.pedidoPor ||
          sessao.current.pedidoPor === interaction.user.id || chefe;
        await interaction.deferReply({ ephemeral: true }).catch(() => {});
        const avisos = [];
        await executarExtrasVoz(sessao, interaction.guild, interaction.user.id,
          interaction.user.username, chefe, donoMusica, { acao },
          (texto) => avisos.push(texto));
        return interaction.editReply({ content: (avisos.join('\n') || 'Feito!').slice(0, 1900) }).catch(() => {});
      }
      if (escolha === 'preferidas') {
        return interaction.reply({ ...payloadPreferidas(interaction.user.id), ephemeral: true });
      }
      if (escolha === 'historico') {
        if (!session) return interaction.reply({ content: 'Nao tem sessao de musica agora.', ephemeral: true });
        return interaction.reply({ ...payloadHistorico(session), ephemeral: true });
      }
      if (escolha === 'salvar_fila') {
        if (!session || (!session.current && !session.queue.length)) {
          return interaction.reply({ content: 'A fila ta vazia, nao tem o que salvar.', ephemeral: true });
        }
        const itens = itensSalvarFila(session);
        let dados = listaPermanenteDados, salvas = 0;
        for (const item of itens) {
          const r = adicionarItemLista(dados, interaction.user.id,
            { ...item, guardadoPorNome: interaction.user.username }, Date.now());
          if (r.ok) { dados = r.dados; salvas++; }
        }
        listaPermanenteDados = dados;
        persistirListaPermanente();
        return interaction.reply({ content: '💾 Salvei **' + salvas + ' musica(s)** da fila na sua lista permanente, senhor (so voce ve).', ephemeral: true });
      }
      if (escolha === 'modo_live') {
        if (!chefe) return interaction.reply({ content: 'Modo live so o Pedrao_PH ou o Golem_Sinistro liga.', ephemeral: true });
        if (!session) return interaction.reply({ content: 'Nao tem sessao de musica agora.', ephemeral: true });
        session.modoLive = !session.modoLive;
        salvarMusicaConfig(session);
        if (session.modoLive) {
          await interaction.deferReply({ ephemeral: true }).catch(() => {});
          garantirReconhecedor().catch(() => {});
        try { await garantirEscuta(session, interaction.guild); }
          catch (e) {
            session.modoLive = false; salvarMusicaConfig(session);
            return interaction.editReply({ content: '⚠️ Nao consegui escutar o canal pra saber quando o dono fala: ' + e.message }).catch(() => {});
          }
          enviarPainelMusica(session, session.current);
          return interaction.editReply({ content: '🔴 **Modo live LIGADO**: o volume abaixa sozinho quando o dono fala e volta depois.' }).catch(() => {});
        }
        restaurarVolumeCheio(session);
        enviarPainelMusica(session, session.current);
        return interaction.reply({ content: '🔴 Modo live **DESLIGADO**.', ephemeral: true });
      }
      if (escolha === 'ranking_pedidos') {
        const lista = rankingPedidos(rankingPedidosDados, Date.now());
        if (!lista.length) return interaction.reply({ content: '🎵 Ninguem pediu musica essa semana ainda.', ephemeral: true });
        return interaction.reply({ ephemeral: true, content: '🎵 **Ranking da galera — quem mais pediu na semana**\n' +
          lista.map((x, i) => (i + 1) + '. **' + (x.nome || x.userId) + '** — ' + x.total + ' pedido(s)' +
            (extraLigado('tituloMusical') ? ' • ' + tituloMusicalDe(historicoPedidosDados.usuarios[String(x.userId)]).titulo : '')).join('\n') });
      }
      if (escolha === 'embaralhar' || escolha === 'limpar') {
        if (!chefe) return interaction.reply({ content: 'Isso ai so o Pedrao_PH ou o Golem_Sinistro mexe.', ephemeral: true });
        if (!session || !session.queue.length) return interaction.reply({ content: 'A fila ta vazia.', ephemeral: true });
        if (escolha === 'embaralhar') {
          for (let i = session.queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [session.queue[i], session.queue[j]] = [session.queue[j], session.queue[i]]; }
          saveQueueState(interaction.guild.id);
          return interaction.reply({ content: '🔀 Fila embaralhada! ' + session.queue.length + ' musicas em ordem nova.', ephemeral: true });
        }
        const qtd = session.queue.length;
        session.queue = [];
        saveQueueState(interaction.guild.id);
        return interaction.reply({ content: '🧹 Limpei ' + qtd + ' musicas da fila. A atual continua.', ephemeral: true });
      }
      if (escolha === 'playlist') {
        if (!session || !session.current) return interaction.reply({ content: 'Nao tem nada tocando.', ephemeral: true });
        const numero = (session.tocadas || 0) + 1;
        const linhas = ['▶️ **' + numero + '. ' + session.current.title.replace(/[|*_`~]/g, '') + '**'];
        session.queue.slice(0, 20).forEach((t, i) => linhas.push('`' + (numero + 1 + i) + '.` ' + t.title.replace(/[|*_`~]/g, '').slice(0, 70)));
        return interaction.reply({ content: linhas.join('\n').slice(0, 1900), ephemeral: true });
      }
      if (escolha === 'ranking') {
        const lista = Object.entries(xpDados).sort((a, b) => b[1].xp - a[1].xp).slice(0, 10);
        if (!lista.length) return interaction.reply({ content: 'Ninguem tem XP ainda.', ephemeral: true });
        return interaction.reply({ content: '🏆 **Ranking**\n' + lista.map(([, d], i) => (i + 1) + '. **' + d.nome + '** — nivel ' + nivelDe(d.xp) + ' (' + d.xp + ' XP)').join('\n'), ephemeral: true });
      }
      if (escolha === 'regras') {
        return interaction.reply({ embeds: [embedSimples(COR.regras, '📜 Regras do servidor', REGRAS_SERVIDOR.join('\n'))], ephemeral: true });
      }
      if (escolha === 'promocoes') {
        await interaction.deferReply({ ephemeral: true });
        const msg = await buildPromoMessage();
        return interaction.editReply(msg ? msg.slice(0, 1900) : 'Nao achei promocao boa agora. Tenta mais tarde.');
      }
      if (escolha === 'ajuda') {
        return interaction.reply({ content: '🎵 **Musica:** `tocar <nome/link>`, `cola uma playlist de <artista>`, `ver a playlist`, `tira a numero X`, `da preferencia pra X`, `pular`, `pausar`, `parar` e botoes de volume (diminuir/aumentar/mutar) no painel, mais a 📌 sua lista permanente (cada um tem a sua), repetir, embaralhar, anterior, ±10s, letra, votar pra pular, parecida, histórico, salvar fila, modo live, ranking da galera e pedido por voz (🎙️, desligado por padrão)\n🎮 **Servidor:** `regras`, `ranking`, `promocoes`, `duo <jogo>`, `nitro`, `impulsos`, `aniversario DD/MM`, `sugerir <texto>`, `status` (quem ta online), `organizar servidor` (chefes: so atualiza fotos/containers vermelhos, nao reorganiza canais/cargos), `limpa tudo` (chefes: zera o canal de uma vez), `enquete Pergunta? | opcao 1 | opcao 2`, `convites` (ranking/fontes), `meus convites`\n💬 **Conversa:** me chama pelo nome ou marca @Golem.\nSo quem pediu a musica pode pular/pausar/parar ela.', ephemeral: true });
      }
    } catch (e) { console.error('[MENU]', e.message); await responderErroInteracao(interaction); }
    return;
  }

  // v77: setas do carrossel de promocoes (qualquer um pode passar)
  if (interaction.isButton() && interaction.customId.startsWith('promo:')) {
    const partes = interaction.customId.split(':');
    if (partes[1] === 'app') {
      if (!acharEntradaPromo(promosAtuais, interaction.message.id).entrada) carregarPromosAtuais();
      const entradaApp = acharEntradaPromo(promosAtuais, interaction.message.id).entrada;
      const deal = entradaApp && entradaApp.deals && entradaApp.deals[Number(partes[2])];
      const destino = linkAppPromo(deal);
      if (!destino) {
        return interaction.reply({ content: 'Esse carrossel ja venceu. Manda `promocoes` pra ver o de hoje.', ephemeral: true });
      }
      return interaction.reply({
        content: '🛒 **' + deal.titulo + '**\n[▶ Abrir no aplicativo ' + destino.app + '](' + destino.link + ')\n<' + destino.link + '>',
        ephemeral: true,
      });
    }
    const acao = partes[1];
    const msgId = partes.slice(2).join(':') || interaction.message.id;
    if (!acharEntradaPromo(promosAtuais, interaction.message.id).entrada &&
        !acharEntradaPromo(promosAtuais, msgId).entrada) carregarPromosAtuais();
    const entrada = acharEntradaPromo(promosAtuais, interaction.message.id).entrada ||
      acharEntradaPromo(promosAtuais, msgId).entrada;
    if (!entrada || !entrada.deals || !entrada.deals.length) {
      return interaction.reply({ content: 'Esse carrossel ja venceu. Manda `promocoes` pra ver o de hoje.', ephemeral: true });
    }
    if (acao === 'zoom') {
      // Botao antigo de lupa: pula direto pra esse jogo (ja e o gigante)
      entrada.indice = indicePromo(entrada.deals, Number(partes[2]) || 0);
    } else if (acao === 'voltar') {
      entrada.indice = indiceAtualPromo(entrada); // ja ta no jogo unico
    } else {
      const direcao = acao === 'next' ? 1 : -1;
      entrada.indice = navegarPromo(indiceAtualPromo(entrada), entrada.deals.length, direcao);
    }
    entrada.modo = 'unico';
    entrada.zoomIndice = entrada.indice;
    entrada.atualizadoEm = Date.now();
    entrada.pausadoAte = Date.now() + PROMO_AUTO_PAUSA_MS; // seta manual: automatico espera 60s
    salvarPromosAtuais();
    // Montar o card pode passar dos 3s do clique: confirma antes e edita depois
    await interaction.deferUpdate().catch(() => {});
    promoEditandoId = interaction.message.id;
    try {
      await editarCarrosselPromo(interaction.message, entrada);
      entrada.atualizadoEm = Date.now();
      salvarPromosAtuais();
    } catch (e) { /* mensagem apagada no meio: automatico encerra no proximo tick */ }
    finally { promoEditandoId = null; }
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith('conv:')) {
    return responderBotaoConvites(interaction, interaction.customId.split(':')[1]);
  }

  if (interaction.isButton() && interaction.customId.startsWith('duo:')) {
    const partes = interaction.customId.split(':');
    const acao = partes[1];
    const duoId = partes.slice(2).join(':');
    if (!duosAbertos[duoId]) { try { duosAbertos = JSON.parse(fs.readFileSync(duosPath, 'utf8')) || {}; } catch (e) {} }
    const user = { id: interaction.user.id, nome: interaction.user.username };
    const r = acao === 'join' ? entrarDuo(duosAbertos, duoId, user, Date.now())
      : sairDuo(duosAbertos, duoId, user.id);
    if (!r.ok) {
      const textos = { 'nao-encontrado': 'Esse chamado de duo ja fechou.', 'expirado': 'Esse duo ja expirou. Manda `duo <jogo>` pra abrir outro.',
        'ja-esta': 'Voce ja ta nesse duo, senhor.', 'nao-estava': 'Voce nao tava nesse duo.' };
      if (r.motivo === 'expirado' && r.duo) { delete duosAbertos[duoId]; salvarDuos(); atualizarMsgDuo(r.duo, true); }
      return interaction.reply({ content: textos[r.motivo] || 'Nao deu.', ephemeral: true });
    }
    salvarDuos();
    await interaction.update({ embeds: [embedDuo(r.duo, !!r.cancelado)], components: botoesDuo(r.duo, !!r.cancelado) }).catch(() => {});
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith('sug:')) {
    const partes = interaction.customId.split(':');
    const voto = partes[1];
    const sugId = partes.slice(2).join(':');
    if (!sugestoesDados[sugId]) { try { sugestoesDados = JSON.parse(fs.readFileSync(sugestoesPath, 'utf8')) || {}; } catch (e) {} }
    const r = votarSugestao(sugestoesDados, sugId, interaction.user.id, voto);
    if (!r.ok) return interaction.reply({ content: 'Essa sugestao ja fechou ou sumiu.', ephemeral: true });
    salvarSugestoes();
    await interaction.update({ embeds: [embedSugestao(r.sug)], components: botoesSugestao(r.sug) }).catch(() => {});
    return;
  }
  if (!interaction.isButton() || !interaction.customId.startsWith('mus_')) return;
  if (interaction.customId.startsWith('mus_dm_tocar:') ||
      interaction.customId.startsWith('mus_dm_guardar:')) {
    const tocarDeNovo = interaction.customId.startsWith('mus_dm_tocar:');
    const dados = dmTocando.get(interaction.customId.split(':')[1]);
    if (!dados) return interaction.reply({ content: 'Essa musica ja passou. Pergunta de novo: "Golem, o que esta tocando?"', ephemeral: true });
    if (!tocarDeNovo) {
      const r = adicionarItemLista(listaPermanenteDados, interaction.user.id, {
        url: dados.url, tocarUrl: dados.url, titulo: dados.title,
        thumbnail: dados.thumbnail, tipo: 'musica',
        guardadoPorNome: interaction.user.username,
      }, Date.now());
      if (r.ok) { listaPermanenteDados = r.dados; persistirListaPermanente(); }
      return interaction.reply({ content: r.ok
        ? (r.jaExistia ? '📌 Ja tava na sua lista permanente: **' : '📌 Guardada na sua lista permanente: **') + r.item.titulo + '**'
        : 'Nao consegui guardar essa agora. Sua lista pode estar cheia.', ephemeral: true });
    }
    const sessao = sessions.get(dados.guildId);
    if (!sessao) return interaction.reply({ content: 'O Golem nao ta tocando nada agora no servidor.', ephemeral: true });
    sessao.queue.push({ title: dados.title, url: dados.url, thumbnail: dados.thumbnail,
      pedidoPor: interaction.user.id, pedidoPorNome: interaction.user.username });
    registrarPedido(interaction.user.id, interaction.user.username, { title: dados.title, url: dados.url });
    saveQueueState(dados.guildId);
    if (!sessao.current) playNext(dados.guildId);
    else enviarPainelMusica(sessao, sessao.current);
    return interaction.reply({ content: '▶️ Na fila pra tocar de novo: **' + dados.title + '**', ephemeral: true });
  }
  if (interaction.customId.startsWith('mus_voz_confirma:') ||
      interaction.customId.startsWith('mus_voz_cancela:')) {
    const confirma = interaction.customId.startsWith('mus_voz_confirma:');
    const token = interaction.customId.split(':')[1];
    const pendente = confirmacoesVoz.get(token);
    if (!pendente || pendente.expira < Date.now()) {
      confirmacoesVoz.delete(token);
      return interaction.reply({ content: 'Essa confirmacao ja passou. Fala de novo: "Golem, toca ..."', ephemeral: true });
    }
    const chefeConf = ehChefe({ guild: interaction.guild, author: interaction.user, member: interaction.member });
    if (pendente.userId !== interaction.user.id && !chefeConf) {
      return interaction.reply({ content: 'Quem pediu por voz e quem confirma essa.', ephemeral: true });
    }
    confirmacoesVoz.delete(token);
    if (!confirma) {
      vozLog(interaction.user.id + ' cancelou no botao: ' + pendente.tracks[0].title);
      return interaction.update({ content: '❌ Beleza, nao toquei **' + pendente.tracks[0].title + '**. Fala de novo o que voce quer.', components: [] }).catch(() => {});
    }
    const sessaoConf = sessions.get(pendente.guildId);
    if (!sessaoConf) return interaction.reply({ content: 'O Golem nao ta numa sessao de musica agora.', ephemeral: true });
    await tocarTracksVozConfirmadas(sessaoConf, interaction.guild, pendente.userId, pendente);
    return interaction.update({ content: '✅ Confirmado: **' + pendente.tracks[0].title + '** na fila.', components: [] }).catch(() => {});
  }
  const session = sessions.get(interaction.guild.id);
  const chefe = ehChefe({ guild: interaction.guild, author: interaction.user, member: interaction.member });
  const dono = !session || !session.current || !session.current.pedidoPor || session.current.pedidoPor === interaction.user.id || chefe;
  try {
    // v83: lista permanente (funciona mesmo sem sessao/musica tocando)
    if (interaction.customId === 'mus_guardar') {
      return interaction.showModal(modalGuardarLink());
    }
    if (interaction.customId === 'mus_minha_lista') {
      // Efemera: cada pessoa ve e mexe so na propria lista.
      const payload = payloadMinhaLista(interaction.user.id);
      if (interaction.message && interaction.message.flags &&
          interaction.message.flags.has && interaction.message.flags.has(64)) {
        return interaction.update(payload).catch(() => interaction.reply({ ...payload, ephemeral: true }));
      }
      return interaction.reply({ ...payload, ephemeral: true });
    }
    if (interaction.customId.startsWith('mus_guardada_tocar:') ||
        interaction.customId.startsWith('mus_guardada_remover:')) {
      const tocar = interaction.customId.startsWith('mus_guardada_tocar:');
      const id = interaction.customId.split(':')[1];
      const item = itemGuardadoDoUsuario(interaction.user.id, id); // so a propria lista
      if (!item) return interaction.reply({ content: 'Essa nao ta na sua lista permanente.', ephemeral: true });
      if (!tocar) {
        const r = removerItemLista(listaPermanenteDados, interaction.user.id, id, Date.now());
        if (r.ok) { listaPermanenteDados = r.dados; persistirListaPermanente(); }
        return interaction.update({ content: '🗑️ Tirei da sua lista permanente: **' + item.titulo + '**',
          ...payloadMinhaLista(interaction.user.id) }).catch(() => {});
      }
      await interaction.deferUpdate().catch(() => {}); // playlist pode demorar
      try {
        const r = await tocarItemGuardado(interaction, item);
        return interaction.editReply({ content: r.texto, embeds: [embedItemGuardado(item)],
          components: [botoesItemGuardado(item)] }).catch(() => {});
      } catch (e) {
        return interaction.editReply({ content: '⚠️ Nao consegui tocar: ' + e.message }).catch(() => {});
      }
    }
    if (interaction.customId === 'mus_guardar_atual') {
      // Guarda a que esta tocando na lista permanente de quem clicou (so a dele).
      if (!session || !session.current) return interaction.reply({ content: 'Nao tem nada tocando agora pra guardar.', ephemeral: true });
      const atual = session.current;
      const r = adicionarItemLista(listaPermanenteDados, interaction.user.id, {
        url: atual.url, tocarUrl: atual.url, titulo: atual.title,
        thumbnail: atual.thumbnail || thumbYouTube(atual.url), tipo: 'musica',
        guardadoPorNome: interaction.user.username,
      }, Date.now());
      if (!r.ok) return interaction.reply({ content: r.motivo === 'cheia'
        ? 'Sua lista permanente ta cheia (' + LISTA_PERMANENTE_MAX + '). Remove alguma pra guardar outra.'
        : 'Nao consegui guardar essa agora.', ephemeral: true });
      listaPermanenteDados = r.dados; persistirListaPermanente();
      return interaction.reply({ content: (r.jaExistia ? '📌 Ja tava na sua lista permanente: **' : '📌 Guardada na sua lista permanente: **') +
        r.item.titulo + '**', ephemeral: true });
    }
    if (interaction.customId === 'mus_tocar_lista') {
      await interaction.deferUpdate().catch(() => {});
      try {
        const r = await tocarListaInteira(interaction);
        return interaction.editReply({ content: r.texto, ...payloadMinhaLista(interaction.user.id) }).catch(() => {});
      } catch (e) {
        return interaction.editReply({ content: '⚠️ Nao consegui tocar sua lista: ' + e.message }).catch(() => {});
      }
    }
    if (interaction.customId === 'mus_menu_abrir') {
      return interaction.reply({ content: '☰ **Menu do Golem** — escolhe uma opção (só você vê):',
        components: [menuMusica()], ephemeral: true });
    }
    if (interaction.customId === 'mus_menu_playlist' || interaction.customId === 'mus_menu_ajuda') {
      // Atalhos da fileira cheia: mesmo caminho do Menu.
      interaction.customId = 'mus_menu:' + (interaction.customId === 'mus_menu_playlist' ? 'playlist' : 'ajuda');
      return tratarInteracao(interaction);
    }
    if (interaction.customId.startsWith('mus_hist_tocar:') || interaction.customId.startsWith('mus_hist_guardar:')) {
      const idx = parseInt(interaction.customId.split(':')[1], 10);
      const item = session && session.historico ? session.historico[idx] : null;
      if (!item) return interaction.reply({ content: 'Essa ja saiu do histórico.', ephemeral: true });
      if (interaction.customId.startsWith('mus_hist_guardar:')) {
        const r = adicionarItemLista(listaPermanenteDados, interaction.user.id, {
          url: /^https?:\/\//.test(item.url || '') ? item.url : 'busca:' + limparTituloBusca(item.title),
          tocarUrl: item.url, titulo: item.title, thumbnail: item.thumbnail,
          guardadoPorNome: interaction.user.username }, Date.now());
        if (!r.ok) return interaction.reply({ content: 'Sua lista permanente ta cheia.', ephemeral: true });
        listaPermanenteDados = r.dados; persistirListaPermanente();
        return interaction.reply({ content: '📌 Guardada na sua lista permanente: **' + item.title + '**', ephemeral: true });
      }
      const faixa = { title: item.title, url: item.url, duration: item.duration,
        thumbnail: item.thumbnail, pedidoPor: interaction.user.id, pedidoPorNome: interaction.user.username };
      registrarPedido(interaction.user.id, interaction.user.username, faixa);
      if (session.current && !dono) {
        session.queue.unshift(faixa); saveQueueState(interaction.guild.id);
        return interaction.reply({ content: '⭐ **' + faixa.title + '** foi pra frente da fila.', ephemeral: true });
      }
      if (session.current) {
        session.queue = [faixa, session.current, ...session.queue];
        saveQueueState(interaction.guild.id);
        session.trocaManual = true; session.player.stop();
      } else { session.queue.unshift(faixa); saveQueueState(interaction.guild.id); playNext(interaction.guild.id); }
      return interaction.reply({ content: '▶️ Tocando de novo: **' + faixa.title + '**', ephemeral: true });
    }
    if (interaction.customId === 'mus_letra') {
      if (!session || !session.current) return interaction.reply({ content: 'Nao tem nada tocando pra ver a letra.', ephemeral: true });
      await interaction.deferReply({ ephemeral: true }).catch(() => {});
      try {
        const achada = await buscarLetra(session.current.title);
        if (!achada) return interaction.editReply({ content: '🎤 Nao achei a letra de **' + session.current.title + '** no servico gratuito.' }).catch(() => {});
        const texto = '🎤 **' + achada.titulo + '**\n\n' + achada.letra;
        return interaction.editReply({ content: texto.slice(0, 1950) +
          (texto.length > 1950 ? '\n…(letra cortada aqui)' : '') }).catch(() => {});
      } catch (e) {
        return interaction.editReply({ content: '🎤 Nao consegui buscar a letra agora: ' + e.message }).catch(() => {});
      }
    }
    if (interaction.customId === 'mus_parecida') {
      if (!session || !session.current) return interaction.reply({ content: 'Nao tem nada tocando pra achar parecida.', ephemeral: true });
      await interaction.deferReply({ ephemeral: true }).catch(() => {});
      try {
        const faixa = await buscarParecida(session.current);
        if (!faixa) return interaction.editReply({ content: '✨ Nao achei uma parecida boa agora.' }).catch(() => {});
        faixa.pedidoPor = interaction.user.id; faixa.pedidoPorNome = interaction.user.username;
        registrarPedido(interaction.user.id, interaction.user.username, faixa);
        session.queue.push(faixa);
        saveQueueState(interaction.guild.id);
        enviarPainelMusica(session, session.current);
        return interaction.editReply({ content: '✨ Parecida na fila: **' + faixa.title + '**' }).catch(() => {});
      } catch (e) {
        return interaction.editReply({ content: '✨ Nao consegui achar parecida: ' + e.message }).catch(() => {});
      }
    }
    if (interaction.customId === 'mus_votar_pular') {
      if (!session || !session.current) return interaction.reply({ content: 'Nao tem musica tocando pra votar.', ephemeral: true });
      const voz = interaction.member && interaction.member.voice && interaction.member.voice.channel;
      if (!voz || voz.id !== session.voiceChannelId) {
        return interaction.reply({ content: 'Entra no canal de voz pra votar pra pular.', ephemeral: true });
      }
      session.votosPular = session.votosPular || new Set();
      if (session.votosPular.has(interaction.user.id)) session.votosPular.delete(interaction.user.id);
      else session.votosPular.add(interaction.user.id);
      const precisa = votosNecessarios(humanosNoCanalVoz(session));
      const votos = session.votosPular.size;
      enviarPainelMusica(session, session.current);
      if (votos >= precisa) {
        const t = session.current.title;
        session.trocaManual = true;
        session.player.stop();
        return interaction.reply({ content: '🗳️ Votação passou (' + votos + '/' + precisa + '): pulando **' + t + '**.', ephemeral: true });
      }
      return interaction.reply({ content: '🗳️ Voto registrado: **' + votos + '/' + precisa + '** pra pular.', ephemeral: true });
    }
    if (interaction.customId === 'mus_embaralhar') {
      if (!chefe) return interaction.reply({ content: 'Embaralhar so o Pedrao_PH ou o Golem_Sinistro mexe.', ephemeral: true });
      if (!session || !session.queue.length) return interaction.reply({ content: 'A fila ta vazia.', ephemeral: true });
      session.queue = embaralharArray(session.queue);
      saveQueueState(interaction.guild.id);
      enviarPainelMusica(session, session.current);
      return interaction.reply({ content: '🔀 Fila embaralhada! ' + session.queue.length + ' musicas em ordem nova.', ephemeral: true });
    }
    if (interaction.customId === 'mus_repetir') {
      if (!session) return interaction.reply({ content: 'Nao tem sessao de musica agora.', ephemeral: true });
      if (session.current && !dono) return interaction.reply({ content: 'Essa musica foi pedida por **' + (session.current.pedidoPorNome || 'outra pessoa') + '**. So quem pediu mexe.', ephemeral: true });
      session.repeticao = proximoRepetir(session.repeticao);
      salvarMusicaConfig(session);
      enviarPainelMusica(session, session.current);
      const nomes = { off: 'DESLIGADO', musica: 'esta música', fila: 'a fila inteira' };
      return interaction.reply({ content: '🔁 Repetir: **' + nomes[session.repeticao] + '**.', ephemeral: true });
    }
    if (interaction.customId === 'mus_anterior') {
      if (!session) return interaction.reply({ content: 'Nao tem sessao de musica agora.', ephemeral: true });
      if (session.current && !dono) return interaction.reply({ content: 'Essa musica foi pedida por **' + (session.current.pedidoPorNome || 'outra pessoa') + '**. So quem pediu mexe.', ephemeral: true });
      if (!voltarAnterior(session, interaction.guild.id)) {
        return interaction.reply({ content: '⏮️ Nao tem musica anterior no histórico ainda.', ephemeral: true });
      }
      return interaction.reply({ content: '⏮️ Voltando pra anterior.', ephemeral: true });
    }
    if (interaction.customId === 'mus_voltar10' || interaction.customId === 'mus_avancar10') {
      if (!session || !session.current) return interaction.reply({ content: 'Nao tem musica tocando.', ephemeral: true });
      if (!dono) return interaction.reply({ content: 'Essa musica foi pedida por **' + (session.current.pedidoPorNome || 'outra pessoa') + '**. So quem pediu mexe.', ephemeral: true });
      const delta = interaction.customId === 'mus_avancar10' ? 10 : -10;
      const pos = buscarNaMusica(session, interaction.guild.id, delta);
      return interaction.reply({ content: (delta > 0 ? '⏩ Avançando' : '⏪ Voltando') + ' pra ' + formatarTempo(pos) + '.', ephemeral: true });
    }
    if (interaction.customId === 'mus_voz') {
      if (!chefe) return interaction.reply({ content: 'Pedido por voz so o Pedrao_PH ou o Golem_Sinistro liga.', ephemeral: true });
      if (!session) return interaction.reply({ content: 'Nao tem sessao de musica agora. Pede uma musica primeiro.', ephemeral: true });
      session.pedidoVoz = !session.pedidoVoz;
      salvarMusicaConfig(session);
      if (session.pedidoVoz) {
        await interaction.deferReply({ ephemeral: true }).catch(() => {});
        try { await garantirEscuta(session, interaction.guild); }
        catch (e) {
          session.pedidoVoz = false; salvarMusicaConfig(session);
          return interaction.editReply({ content: '⚠️ Nao consegui escutar o canal de voz: ' + e.message }).catch(() => {});
        }
        enviarPainelMusica(session, session.current);
        return interaction.editReply({ content: '🎙️ **Pedido por voz LIGADO.** Fala "Golem, toca ..." / "Golem, próxima" / "Golem, pausa" no canal de voz. O resto da conversa eu ignoro.' }).catch(() => {});
      }
      restaurarVolumeCheio(session); // v90: desligou, volume volta na hora
      enviarPainelMusica(session, session.current);
      return interaction.reply({ content: '🎙️ Pedido por voz **DESLIGADO**.', ephemeral: true });
    }
    if (interaction.customId === 'mus_auto') {
      if (!session) return interaction.reply({ content: 'Nao tem sessao de musica agora.', ephemeral: true });
      session.autoplay = session.autoplay === false ? true : false;
      enviarPainelMusica(session, session.current);
      if (session.autoplay && !session.current && !session.queue.length) playNext(interaction.guild.id);
      return interaction.reply({ content: session.autoplay ? '🤖 Modo automatico **LIGADO**: acabou a fila de voces, eu busco musica no hype sozinho.' : '🤖 Modo automatico **DESLIGADO**: so toca o que voces pedirem.', ephemeral: true });
    }
    if (interaction.customId === 'mus_fila' || interaction.customId.startsWith('mus_pagina_')) {
      if (!session || (!session.current && !session.queue.length)) return interaction.reply({ content: 'Nao tem nada tocando.', ephemeral: true });
      const pagina = interaction.customId.startsWith('mus_pagina_') ? parseInt(interaction.customId.replace('mus_pagina_', ''), 10) : 0;
      const inicio = pagina * 4;
      const fatia = session.queue.slice(inicio, inicio + 4);
      // Cada musica da lista E o botao: clica nela e toca
      const botoes = fatia.map((t, i) => new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('mus_num_' + (inicio + i + 1))
          .setLabel(((inicio + i + 1) + '. ' + t.title.replace(/[|*_`~]/g, '')).slice(0, 48))
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('mus_del_' + (inicio + i + 1))
          .setLabel('🗑️').setStyle(ButtonStyle.Danger)
      ));
      {
        const nav = new ActionRowBuilder();
        nav.addComponents(new ButtonBuilder().setCustomId('mus_fechar').setLabel('✖ Fechar').setStyle(ButtonStyle.Danger));
        if (pagina > 0) nav.addComponents(new ButtonBuilder().setCustomId('mus_pagina_' + (pagina - 1)).setLabel('◀ ' + ((pagina - 1) * 4 + 1) + '-' + (pagina * 4)).setStyle(ButtonStyle.Primary));
        if (inicio + 4 < session.queue.length) nav.addComponents(new ButtonBuilder().setCustomId('mus_pagina_' + (pagina + 1)).setLabel((inicio + 5) + '-' + Math.min(inicio + 8, session.queue.length) + ' ▶').setStyle(ButtonStyle.Primary));
        botoes.push(nav);
      }
      const conteudo = (session.current ? '🎵 Tocando: **' + session.current.title + '**' : '⏹️ Nada tocando agora.') + (fatia.length ? '\n👇 Clica na musica pra tocar agora:' : '\nFila vazia depois dessa.');
      if (interaction.customId.startsWith('mus_pagina_')) return interaction.update({ content: conteudo, components: botoes });
      return interaction.reply({ content: conteudo, components: botoes, ephemeral: true });
    }
    if (interaction.customId === 'mus_fechar') {
      return interaction.update({ content: 'Fila fechada. 🎵', components: [] });
    }
    if (interaction.customId.startsWith('mus_del_')) {
      if (!session || !session.queue.length) return interaction.reply({ content: 'A fila ta vazia.', ephemeral: true });
      const idx = parseInt(interaction.customId.replace('mus_del_', ''), 10) - 1;
      if (idx < 0 || idx >= session.queue.length) return interaction.reply({ content: 'Essa ja saiu da lista. Abre a fila de novo.', ephemeral: true });
      const faixa = session.queue[idx];
      if (faixa.pedidoPor && faixa.pedidoPor !== interaction.user.id && !chefe) {
        return interaction.reply({ content: 'Essa foi pedida por **' + (faixa.pedidoPorNome || 'outra pessoa') + '**. So quem pediu pode tirar.', ephemeral: true });
      }
      session.queue.splice(idx, 1);
      saveQueueState(interaction.guild.id);
      return interaction.reply({ content: '🗑️ Tirei da fila: **' + faixa.title + '**', ephemeral: true });
    }
    if (interaction.customId.startsWith('mus_num_')) {
      if (!session || !session.queue.length) return interaction.reply({ content: 'A fila ta vazia.', ephemeral: true });
      const idx = parseInt(interaction.customId.replace('mus_num_', ''), 10) - 1;
      if (idx < 0 || idx >= session.queue.length) return interaction.reply({ content: 'Essa ja tocou ou saiu da lista. Abre a fila de novo.', ephemeral: true });
      const faixa = session.queue.splice(idx, 1)[0];
      session.queue.unshift(faixa);
      if (session.current && !dono) {
        saveQueueState(interaction.guild.id);
        return interaction.reply({ content: '⭐ **' + faixa.title + '** foi pra frente e toca assim que a atual acabar.', ephemeral: true });
      }
      if (session.current) { session.queue.splice(1, 0, session.current); saveQueueState(interaction.guild.id); session.trocaManual = true; session.player.stop(); }
      else { saveQueueState(interaction.guild.id); playNext(interaction.guild.id); }
      return interaction.reply({ content: '⭐ Tocando agora: **' + faixa.title + '**. A anterior volta como proxima.', ephemeral: true });
    }
    if (interaction.customId === 'mus_vol_menos' || interaction.customId === 'mus_vol_mais' || interaction.customId === 'mus_vol_mute') {
      if (!session) return interaction.reply({ content: 'Nao tem sessao de musica agora.', ephemeral: true });
      if (session.current && !dono) return interaction.reply({ content: 'Essa musica foi pedida por **' + (session.current.pedidoPorNome || 'outra pessoa') + '**. So quem pediu mexe nos botoes.', ephemeral: true });
      await interaction.deferUpdate().catch(() => {}); // confirma o clique em <3s
      if (interaction.customId === 'mus_vol_mute') {
        if (session.mutado) {
          session.mutado = false;
          if (!session.volume) session.volume = limitarVolume(session.volumeAntesMute || VOLUME_PADRAO);
        } else {
          session.volumeAntesMute = session.volume > 0 ? session.volume : VOLUME_PADRAO;
          session.mutado = true;
        }
      } else {
        const direcao = interaction.customId === 'mus_vol_mais' ? 1 : -1;
        session.mutado = false;
        session.volume = limitarVolume(session.volume + direcao * passoVolume(session.volume, direcao));
      }
      aplicarVolume(session);
      salvarVolume(session);
      saveQueueState(interaction.guild.id);
      await enviarPainelMusica(session, session.current);
      return;
    }
    if (!session || !session.current) return interaction.reply({ content: 'Nao tem musica tocando.', ephemeral: true });
    if (!dono) return interaction.reply({ content: 'Essa musica foi pedida por **' + (session.current.pedidoPorNome || 'outra pessoa') + '**. So quem pediu mexe nos botoes.', ephemeral: true });
    if (interaction.customId === 'mus_pausar') { session.player.pause(); session.pausado = true; if (session.currentStart) { session.currentOffset = (session.currentOffset || 0) + (Date.now() - session.currentStart) / 1000; session.currentStart = null; } enviarPainelMusica(session, session.current); return interaction.reply({ content: '⏸️ Pausado.', ephemeral: true }); }
    if (interaction.customId === 'mus_continuar') { session.player.unpause(); session.pausado = false; session.currentStart = Date.now(); enviarPainelMusica(session, session.current); return interaction.reply({ content: '▶️ Continuando.', ephemeral: true }); }
    if (interaction.customId === 'mus_pular') { const t = session.current.title; session.trocaManual = true; session.player.stop(); return interaction.reply({ content: '⏭️ Pulando: **' + t + '**', ephemeral: true }); }
    if (interaction.customId === 'mus_parar') { destroySession(interaction.guild.id); return interaction.reply({ content: '⏹️ Parei tudo e sai do canal de voz.', ephemeral: true }); }
  } catch (e) { console.error('[BOTAO]', e.message); await responderErroInteracao(interaction); }
}
client.on('interactionCreate', (interaction) => {
  tratarInteracao(interaction).catch(async (e) => {
    console.error('[INTERACAO]', e && e.message ? e.message : e);
    await responderErroInteracao(interaction);
  });
});


// ===== v67: revezamento (trava) + atualizacao com aviso =====
// Trava: canal privado #golem-controle guarda um "heartbeat" do PC principal.
// Quem liga e ve heartbeat fresco de outro PC fica de RESERVA (nao processa
// comandos/musica). Se o heartbeat parar por >60s, o reserva assume sozinho.
// Sem canal/permissao: fail-open (roda como principal) pra nunca ficar sem bot.
function textoHeartbeat() {
  return 'GOLEM-HEARTBEAT pc=' + NOME_PC + ' versao=' + VERSAO_ATUAL + ' ts=' + Date.now();
}
function lerHeartbeat(texto) {
  const m = String(texto || '').match(/GOLEM-HEARTBEAT pc=(\S+) versao=(\d+) ts=(\d+)/);
  return m ? { pc: m[1], versao: parseInt(m[2], 10), ts: parseInt(m[3], 10) } : null;
}
async function acharCanalControle() {
  for (const guild of client.guilds.cache.values()) {
    await snapshotGuild(guild);
    // v75: nomeLimpoCanal mantem o hifen (normTxt quebrava e duplicava).
    let canal = acharCanalGerenciado(guild, 'golem-controle');
    if (!canal) {
      try {
        const pessoas = await idsControlePrivado(guild);
        const plano = planoPermissoesPrivado('controle',
          { everyone: guild.roles.everyone.id, bot: client.user && client.user.id, pessoas });
        canal = await guild.channels.create({ name: 'golem-controle',
          topic: 'Controle interno do Golem: revezamento entre PCs. Nao mexer.',
          permissionOverwrites: overwritesDoPlano(plano) });
        console.log('[REVEZAMENTO] Criei o canal privado #golem-controle em ' + guild.name);
      } catch (e) {
        console.error('[REVEZAMENTO] Nao consegui criar #golem-controle (sem permissao?):', e.message);
        continue;
      }
    }
    registrarCanal('golem-controle', canal.id);
    await privatizarCanalControle(guild, canal); // boot: sempre privado
    return canal;
  }
  return null;
}
// v79: cada PC tem a SUA mensagem de heartbeat (pc=<hostname>). Antes os
// dois editavam a mesma mensagem e ultimoHeartbeat pegava a primeira que
// aparecia (podia ser a do proprio PC), entao dois principais coexistiam.
function heartbeatMaisRecenteOutroPC(lista, meuPc) {
  let melhor = null;
  for (const item of (lista || [])) {
    if (!item || !item.hb || !item.hb.pc || item.hb.pc === meuPc) continue;
    if (!melhor || Number(item.hb.ts) > Number(melhor.hb.ts)) melhor = item;
  }
  return melhor;
}
// Desempate deterministico entre dois principais: versao maior vence;
// mesma versao, hostname menor (ordem alfabetica) vence. O perdedor cede
// e para de bater heartbeat, entao nao oscila.
function decidirCederPrincipal(meu, outro, agora) {
  if (!outro || !outro.pc || outro.pc === meu.pc) return false;
  if ((agora - (Number(outro.ts) || 0)) >= 60000) return false; // velho: nao cede
  if (Number(outro.versao) !== Number(meu.versao)) return Number(outro.versao) > Number(meu.versao);
  return String(outro.pc) < String(meu.pc);
}
async function lerHeartbeats() {
  if (!canalControle) return [];
  const lista = [];
  try {
    const msgs = await canalControle.messages.fetch({ limit: 50 });
    for (const m of msgs.values()) {
      if (!client.user || m.author.id !== client.user.id) continue;
      const hb = lerHeartbeat(m.content);
      // v81: relogio do outro PC pode estar atrasado (IVAN16 ~13min em
      // 27/12): frescor vale pelo horario do SERVIDOR Discord (edicao da
      // mensagem), nunca pelo ts escrito pelo PC dele.
      if (hb) { hb.ts = m.editedTimestamp || m.createdTimestamp || hb.ts; lista.push({ hb, msg: m }); }
    }
  } catch (e) { console.error('[REVEZAMENTO] Erro lendo heartbeat:', e.message); }
  return lista;
}
// Heartbeat mais recente de OUTRO PC (nunca o proprio).
async function ultimoHeartbeat() {
  return heartbeatMaisRecenteOutroPC(await lerHeartbeats(), NOME_PC);
}
// v80: quem liga depois PEDE o comando (GOLEM-ASSUMIR) e o principal
// cede. Antes quem ligava depois ficava de reserva pra sempre enquanto
// o outro PC estivesse ligado, e o bot "nao funcionava" no PC novo.
function lerPedidoAssumir(texto) {
  const m = String(texto || '').match(/GOLEM-ASSUMIR pc=(\S+) versao=(\d+) ts=(\d+)/);
  return m ? { pc: m[1], versao: parseInt(m[2], 10), ts: parseInt(m[3], 10) } : null;
}
async function ultimoPedidoAssumirOutroPC() {
  if (!canalControle) return null;
  let melhor = null;
  try {
    const msgs = await canalControle.messages.fetch({ limit: 50 });
    for (const m of msgs.values()) {
      if (!client.user || m.author.id !== client.user.id) continue;
      const p = lerPedidoAssumir(m.content);
      // v81: idem pedido: horario do servidor, nao o relogio do outro PC.
      if (p) p.ts = m.createdTimestamp || p.ts;
      if (p && p.pc !== NOME_PC && (!melhor || p.ts > melhor.ts)) melhor = p;
    }
  } catch (e) { console.error('[REVEZAMENTO] Erro lendo pedido de comando:', e.message); }
  return melhor;
}
function decidirCederPorPedido(pedido, assumiuEm, agora) {
  if (!pedido || !pedido.pc || pedido.pc === NOME_PC) return false;
  if (Number(pedido.ts) <= Number(assumiuEm || 0)) return false; // pedido velho
  return (agora - Number(pedido.ts)) < 5 * 60 * 1000;
}
async function pedirComandoAoLigar() {
  if (!canalControle) return;
  pediuComandoAoLigar = true;
  ultimoPedidoComandoEm = Date.now();
  try {
    await enviarComPrioridade(canalControle,
      'GOLEM-ASSUMIR pc=' + NOME_PC + ' versao=' + VERSAO_ATUAL + ' ts=' + Date.now(), 'silencioso');
    console.log('[REVEZAMENTO] Pedi o comando ao PC principal (liguei agora).');
  } catch (e) { console.error('[REVEZAMENTO] Pedido de comando falhou:', e.message); }
}
async function mensagemHeartbeatPropria() {
  const lista = await lerHeartbeats();
  let melhor = null;
  for (const item of lista) {
    if (item.hb.pc !== NOME_PC) continue;
    if (!melhor || Number(item.hb.ts) > Number(melhor.hb.ts)) melhor = item;
  }
  return melhor ? melhor.msg : null;
}
async function baterHeartbeat() {
  if (!canalControle || !instanciaAtiva) return;
  try {
    if (!msgHeartbeat) msgHeartbeat = await mensagemHeartbeatPropria().catch(() => null);
    if (msgHeartbeat) await msgHeartbeat.edit(textoHeartbeat());
    else msgHeartbeat = await enviarComPrioridade(canalControle, textoHeartbeat(), 'silencioso');
  } catch (e) {
    msgHeartbeat = null;
    try { msgHeartbeat = await enviarComPrioridade(canalControle, textoHeartbeat(), 'silencioso'); }
    catch (e2) { console.error('[REVEZAMENTO] Heartbeat falhou:', e2.message); }
  }
}
// v79: principal cede pro outro PC vencedor e vira reserva de verdade
// (para musica/sync/promo; o vigia assume de volta se o vencedor sumir).
function cederComoReserva(outro) {
  if (!instanciaAtiva) return;
  instanciaAtiva = false;
  jaAnunciouPrincipal = false;
  console.log('[REVEZAMENTO] Outro PC principal detectado (' + outro.pc + ' v' + outro.versao +
    '): cedo o comando e fico de reserva pra nao duplicar.');
  try { for (const gid of [...sessions.keys()]) destroySession(gid, true); } catch (e) {}
  // v80: apaga o proprio heartbeat pro outro assumir ja no proximo ciclo
  // (sem esperar os 60s de heartbeat velho).
  const meuHb = msgHeartbeat; msgHeartbeat = null;
  if (meuHb && meuHb.delete) meuHb.delete().catch(() => {});
  definirPresenca();
}
// Limpa duplicados internos antigos (heartbeat/estado de reinicios passados),
// mantendo so o mais novo de cada um. Nao toca em mensagem de pessoa.
async function limparDuplicadosControle() {
  if (!canalControle) return 0;
  let n = 0;
  try {
    const msgs = await canalControle.messages.fetch({ limit: 50 });
    const pcsHeartbeatVistos = new Set(); let viuEstado = false;
    for (const m of msgs.values()) {
      if (!client.user || m.author.id !== client.user.id) continue;
      const texto = String(m.content || '');
      if (texto.startsWith('GOLEM-HEARTBEAT')) {
        const hb = lerHeartbeat(texto);
        const pc = hb ? hb.pc : '?';
        // v79: 1 heartbeat por PC (apagar o do outro quebrava o revezamento)
        if (pcsHeartbeatVistos.has(pc)) { await m.delete().catch(() => {}); n++; }
        else { pcsHeartbeatVistos.add(pc); if (pc === NOME_PC && !msgHeartbeat) msgHeartbeat = m; }
      } else if (texto.startsWith('GOLEM-STATE')) {
        if (viuEstado) { await m.delete().catch(() => {}); n++; }
        else viuEstado = true;
      }
    }
  } catch (_) {}
  return n;
}
let indiceStatus = 0; // v73: gira a cada 5min
let liveAgora = false; // v73: Twitch/TikTok ao vivo muda o status
function definirPresenca() {
  try {
    if (!instanciaAtiva) {
      client.user.setPresence({ status: 'idle', activities: [{ name: 'reserva (' + NOME_PC + ')' }] });
      return;
    }
    const st = statusPresenca(indiceStatus, { versao: VERSAO_ATUAL, aoVivo: liveAgora });
    const tipo = ActivityType && ActivityType[st.tipo] !== undefined ? ActivityType[st.tipo] : 0;
    client.user.setPresence({ status: 'online', activities: [{ name: st.nome, type: tipo }] });
  } catch (e) {}
}
async function assumirComoPrincipal(motivo) {
  if (instanciaAtiva) return; // v69: idempotente, nao reassume em loop
  instanciaAtiva = true;
  pediuComandoAoLigar = false; // v81: assumiu, nao re-pede (sem roubar de volta)
  assumiuPrincipalEm = Date.now();
  definirPresenca();
  await baixarEMesclarEstado(); // v68: pega XP/fila/etc do outro PC antes de operar
  console.log('[REVEZAMENTO] Assumi como principal (' + motivo + ').');
  await baterHeartbeat();
  if (canalControle) { limparDuplicadosControle().catch(() => {}); limparAvisosTemporarios(canalControle).catch(() => {}); }
  if (canalControle && !jaAnunciouPrincipal) {
    jaAnunciouPrincipal = true;
    const regAvisos = lerRegistroAvisos();
    if (decidirAvisoOnline(regAvisos, Date.now(), motivo, VERSAO_ATUAL)) {
      regAvisos.onlineEm = Date.now(); regAvisos.onlineVersao = VERSAO_ATUAL; regAvisos.onlinePc = NOME_PC;
      gravarRegistroAvisos(regAvisos);
      enviarTemporario(canalControle, '✅ Golem v' + VERSAO_ATUAL + ' assumiu no PC **' + NOME_PC + '** (' + motivo + ').', TEMPO_AVISO.medio).catch(() => {});
    } else {
      console.log('[REVEZAMENTO] Reinicio sem anuncio no canal (trava anti-spam de aviso online).');
    }
  }
  iniciarSyncEstado();
  try { iniciarPromoAutomatica(); } catch (e) {} // retoma carrossel mais novo
  try { reativarDuos(); } catch (e) {}
  try { agendarChecagemNitro(60 * 1000); } catch (e) {}
  try { setTimeout(() => { if (instanciaAtiva) verificarAniversarios(); }, 45 * 1000); } catch (e) {}
  try { iniciarStatusGalera(); } catch (e) {}
  try { iniciarConvites(); } catch (e) {}
}
// v71: trava de versao. Sinal = heartbeat/estado de OUTRO PC {pc, versao, ts}.
// Versao maior vista ha <=10min: este PC (desatualizado) NAO vira principal,
// fica de reserva e forca a atualizacao. Passou de 10min sem sinal do PC
// mais novo: libera principal (com aviso) pra nao ficar sem bot.
function decidirGateVersao(sinal, agora) {
  if (!sinal || !sinal.pc || sinal.pc === NOME_PC) return { acao: 'normal' };
  const idade = agora - (Number(sinal.ts) || 0);
  if (Number(sinal.versao) > VERSAO_ATUAL) {
    if (idade <= 10 * 60 * 1000) return { acao: 'reserva-desatualizado', idade };
    return { acao: 'principal-com-aviso', idade };
  }
  return { acao: 'normal', idade };
}
// Le heartbeat E estado (GOLEM-STATE) do canal; devolve o sinal de maior
// versao vindo de outro PC (ou null).
async function sinalVersaoOutroPC() {
  if (!canalControle) return null;
  let melhor = null;
  try {
    const msgs = await canalControle.messages.fetch({ limit: 50 });
    for (const m of msgs.values()) {
      if (m.author.id !== client.user.id) continue;
      const hb = lerHeartbeat(m.content);
      if (hb) hb.ts = m.editedTimestamp || m.createdTimestamp || hb.ts; // v81 servidor
      if (hb && hb.pc !== NOME_PC && (!melhor || hb.versao > melhor.versao)) melhor = hb;
      const ms = String(m.content || '').match(/GOLEM-STATE pc=(\S+) versao=(\d+) atualizadoEm=(\d+)/);
      if (ms && ms[1] !== NOME_PC) {
        const est = { pc: ms[1], versao: parseInt(ms[2], 10), ts: m.editedTimestamp || m.createdTimestamp || parseInt(ms[3], 10) }; // v81 servidor
        if (!melhor || est.versao > melhor.versao) melhor = est;
      }
    }
  } catch (e) { console.error('[REVEZAMENTO] Erro lendo sinal de versao:', e.message); }
  return melhor;
}
async function iniciarRevezamento() {
  canalControle = await acharCanalControle();
  if (!canalControle) {
    console.log('[REVEZAMENTO] Sem canal de controle: rodando como principal (fail-open).');
    instanciaAtiva = true; definirPresenca();
    iniciarSyncEstado();
    try { iniciarPromoAutomatica(); } catch (e) {}
    try { iniciarStatusGalera(); } catch (e) {}
    try { iniciarConvites(); } catch (e) {}
    return;
  }
  const faltasChave = [];
  if (!GEMINI_API_KEY) faltasChave.push('Chave do Gemini (sem ela, parte da conversa inteligente nao funciona)');
  if (!GROQ_API_KEY) faltasChave.push('Chave do Groq (sem ela, parte da conversa inteligente nao funciona)');
  if (faltasChave.length) avisoErroSistema('falta-chave', 'Estou funcionando, mas incompleto: falta chave de inteligencia neste PC.', faltasChave.concat(['Colocar a chave no arquivo de configuracao do bot neste PC (nunca mandar a chave no chat)']));
  const ultimo = await ultimoHeartbeat();
  const sinal = await sinalVersaoOutroPC();
  const gate = decidirGateVersao(sinal, Date.now());
  const agora = Date.now();
  if (gate.acao === 'reserva-desatualizado') {
    instanciaAtiva = false; gateDesatualizado = true;
    atualizacaoPendente = Math.max(atualizacaoPendente, sinal.versao);
    definirPresenca();
    console.log('[REVEZAMENTO] PC ' + sinal.pc + ' ta na v' + sinal.versao + ' e eu na v' + VERSAO_ATUAL + ': desatualizado NAO vira principal. Reserva + atualizacao obrigatoria.');
    avisoErroSistema('desatualizado', 'Estou de reserva e nao assumo o comando porque estou desatualizado (eu v' + VERSAO_ATUAL + ', outro PC v' + sinal.versao + ').', ['Esperar a atualizacao automatica baixar a versao nova e reiniciar sozinho', 'Se nao atualizar, conferir a internet deste PC']);
    verificarAtualizacao(true);
  } else if (ultimo && ultimo.hb.pc !== NOME_PC && (agora - ultimo.hb.ts) < 60000) {
    instanciaAtiva = false;
    definirPresenca();
    console.log('[REVEZAMENTO] Heartbeat fresco do PC ' + ultimo.hb.pc + ' (v' + ultimo.hb.versao + '). Fico de reserva e peco o comando.');
    await pedirComandoAoLigar();
  } else {
    if (gate.acao === 'principal-com-aviso') {
      atualizacaoPendente = Math.max(atualizacaoPendente, sinal.versao);
      console.log('[REVEZAMENTO] AVISO: existe v' + sinal.versao + ' no PC ' + sinal.pc + ', mas sem sinal ha >10min. Assumo como principal pra nao ficar sem bot e forco a atualizacao.');
      verificarAtualizacao(true);
    }
    await assumirComoPrincipal(ultimo ? 'heartbeat antigo/ausente' : 'primeiro a ligar');
  }
  // Vigia: principal bate heartbeat; reserva confere se pode assumir
  setInterval(async () => {
    try {
      if (instanciaAtiva) {
        // v80: outro PC ligou agora e pediu o comando: cedo pra ele.
        const pedido = await ultimoPedidoAssumirOutroPC();
        if (decidirCederPorPedido(pedido, assumiuPrincipalEm, Date.now())) {
          console.log('[REVEZAMENTO] PC ' + pedido.pc + ' ligou e pediu o comando: cedo pra ele.');
          cederComoReserva(pedido);
          return;
        }
        // v79: se outro PC tambem virou principal, o perdedor do desempate
        // cede (antes principal nunca voltava a reserva = duplicacao).
        const outroHb = await ultimoHeartbeat();
        if (outroHb && decidirCederPrincipal(
          { pc: NOME_PC, versao: VERSAO_ATUAL }, outroHb.hb, Date.now())) {
          if (outroHb.hb.versao > VERSAO_ATUAL) {
            atualizacaoPendente = Math.max(atualizacaoPendente, outroHb.hb.versao);
            verificarAtualizacao(true);
          }
          cederComoReserva(outroHb.hb);
          return;
        }
        await baterHeartbeat();
        if (canalControle && Date.now() - (global.__ultimaLimpezaAvisos || 0) > 5 * 60 * 1000) {
          global.__ultimaLimpezaAvisos = Date.now();
          limparAvisosTemporarios(canalControle).catch(() => {});
        }
        // v71: se outro PC mais novo apareceu, forca atualizacao (sem derrubar a musica no meio)
        const s2 = await sinalVersaoOutroPC();
        if (s2 && s2.versao > VERSAO_ATUAL && (Date.now() - s2.ts) < 60000) {
          atualizacaoPendente = Math.max(atualizacaoPendente, s2.versao);
          verificarAtualizacao(true);
        }
        return;
      }
      // v81: pediu ao ligar e continua reserva (principal nao cedeu ou
      // pedido se perdeu): re-pede a cada 90s ate assumir.
      if (pediuComandoAoLigar && Date.now() - ultimoPedidoComandoEm > 90000) {
        await pedirComandoAoLigar();
        avisoErroSistema('reserva-esperando', 'Estou ligado mas de reserva: pedi o comando e o PC principal ainda nao cedeu, entao nao respondo comando nem toco musica por este PC.', ['Conferir se o outro PC esta ligado com o Golem aberto e atualizado', 'Conferir se o relogio dos dois PCs esta certo (horario atrasado travava a passagem)', 'Se o outro PC nao vai usar, fechar o Golem la que eu assumo sozinho']);
      }
      const u = await ultimoHeartbeat();
      const s3 = await sinalVersaoOutroPC();
      const g = decidirGateVersao(s3, Date.now());
      if (g.acao === 'reserva-desatualizado') {
        gateDesatualizado = true;
        atualizacaoPendente = Math.max(atualizacaoPendente, s3.versao);
        verificarAtualizacao(true); // anti-loop/backoff internos seguram o ritmo
        return;
      }
      if (!u || (Date.now() - u.hb.ts) > 60000) {
        if (g.acao === 'principal-com-aviso') console.log('[REVEZAMENTO] AVISO: v' + s3.versao + ' existe no PC ' + s3.pc + ' mas sumiu ha >10min; assumo desatualizado pra nao ficar sem bot.');
        gateDesatualizado = false;
        await assumirComoPrincipal('PC principal sumiu');
        try { restoreQueue(); } catch (e) {}
        try { dailyPromoCheck(); } catch (e) {}
      }
    } catch (e) { console.error('[REVEZAMENTO]', e.message); }
  }, 20000);
}

// ===== v68: estado compartilhado entre PCs via #golem-controle =====
// O PC principal publica um anexo estado.json numa mensagem GOLEM-STATE
// (XP, fila, ultimo meme, promocoes, cortes postados). Quem assume baixa
// e MESCLA com os arquivos locais (nunca apaga dado local se der erro).
// Reserva nao escreve estado; so le ao assumir.
function lerArquivoTexto(caminho) {
  try { return fs.readFileSync(caminho, 'utf8').trim(); } catch (e) { return ''; }
}
function lerArquivoJson(caminho, padrao) {
  try { return JSON.parse(fs.readFileSync(caminho, 'utf8')); } catch (e) { return padrao; }
}
function coletarEstado() {
  // v69: NAO chama saveQueueState (mutava/agendava sync em loop);
  // monta snapshot da fila so lendo a sessao, sem tocar nos tempos.
  let filaSnapshot = lerArquivoJson(queueStatePath, null);
  for (const [gid, session] of sessions.entries()) {
    if (session && (session.current || session.queue.length)) {
      filaSnapshot = {
        atualizadoEm: Date.now(), guildId: gid,
        voiceChannelId: session.voiceChannelId,
        textChannelId: session.textChannel ? session.textChannel.id : null,
        current: session.current,
        posicaoSegundos: session.current ? Math.floor((session.currentOffset || 0) + (session.currentStart ? (Date.now() - session.currentStart) / 1000 : 0)) : 0,
        queue: session.queue,
      };
    }
  }
  return {
    versao: VERSAO_ATUAL,
    pc: NOME_PC,
    atualizadoEm: Date.now(),
    xp: (typeof xpDados === 'object' && xpDados) ? xpDados : lerArquivoJson(xpPath, {}),
    fila: filaSnapshot,
    ultimoMeme: ultimoMemeAtual || lerArquivoTexto(path.join(__dirname, 'ultimo-meme.txt')),
    promocoesUltimo: lerArquivoTexto(promoStatePath),
    cortesPostados: lerArquivoJson(CORTES_POSTADOS, []),
    presenca: (typeof presencaDados === 'object' && presencaDados) ? presencaDados : {},
    convites: (typeof convitesDados === 'object' && convitesDados) ? convitesDados : {},
    listaPermanente: listaPermanenteDados, // v83: listas por usuario sincronizam entre PCs
    bloqueadas: bloqueadasDados, // v87: "essa nao" por usuario sincroniza entre PCs
    historicoPedidos: historicoPedidosDados, // v88: registro completo de pedidos por pessoa
  };
}
async function acharMsgEstado() {
  if (msgEstado) return msgEstado;
  if (!canalControle) return null;
  try {
    const msgs = await canalControle.messages.fetch({ limit: 50 });
    for (const m of msgs.values()) {
      if (m.author.id === client.user.id && String(m.content || '').startsWith('GOLEM-STATE')) { msgEstado = m; return m; }
    }
  } catch (e) { console.error('[SYNC] Erro procurando GOLEM-STATE:', e.message); }
  return null;
}
async function publicarEstado() {
  if (!instanciaAtiva || !canalControle || publicandoEstado) return;
  publicandoEstado = true;
  try {
    const estado = coletarEstado();
    // v69: hash sem timestamps/posicao; igual ao ultimo = nao publica
    const hashBase = JSON.stringify({ xp: estado.xp, filaAtual: estado.fila && estado.fila.current && estado.fila.current.url,
      fila: estado.fila && (estado.fila.queue || []).map((t) => t.url), meme: estado.ultimoMeme,
      promo: estado.promocoesUltimo, cortes: estado.cortesPostados, presenca: estado.presenca, convites: estado.convites, listaPermanente: estado.listaPermanente, bloqueadas: estado.bloqueadas, historicoPedidos: estado.historicoPedidos });
    const hash = require('crypto').createHash('sha1').update(hashBase).digest('hex');
    if (hash === ultimoHashEstado) { console.log('[SYNC] Estado igual ao ultimo publicado; nao republico.'); return; }
    const anexo = { attachment: Buffer.from(JSON.stringify(estado), 'utf8'), name: 'estado.json' };
    const texto = 'GOLEM-STATE pc=' + NOME_PC + ' versao=' + VERSAO_ATUAL + ' atualizadoEm=' + estado.atualizadoEm;
    const existente = await acharMsgEstado();
    // v69: reusa a mensagem via edit quando possivel (sem send+delete)
    if (existente) {
      try { msgEstado = await existente.edit({ content: texto, files: [anexo] }); }
      catch (e) { msgEstado = await enviarComPrioridade(canalControle, { content: texto, files: [anexo] }, 'silencioso'); existente.delete().catch(() => {}); }
    } else {
      msgEstado = await enviarComPrioridade(canalControle, { content: texto, files: [anexo] }, 'silencioso');
    }
    ultimoHashEstado = hash;
    ultimoSyncEstado = Date.now();
    console.log('[SYNC] Estado publicado no #golem-controle (XP de ' + Object.keys(estado.xp || {}).length + ' pessoas, fila ' + (estado.fila ? 'salva' : 'vazia') + ').');
  } catch (e) { console.error('[SYNC] Nao consegui publicar estado (sigo com arquivos locais):', e.message); }
  finally { publicandoEstado = false; }
}
// Mudanca importante: publica logo, mas no maximo 1x a cada 30s (throttle)
function agendarSyncEstado() {
  if (!instanciaAtiva || syncEstadoTimer || publicandoEstado) return;
  const espera = Math.max(2000, 120000 - (Date.now() - ultimoSyncEstado)); // v69: throttle 2min
  syncEstadoTimer = setTimeout(() => { syncEstadoTimer = null; publicarEstado(); }, espera);
}
function iniciarSyncEstado() {
  if (syncEstadoIntervalo) return;
  syncEstadoIntervalo = setInterval(() => { if (instanciaAtiva) publicarEstado(); }, 5 * 60 * 1000); // v69: periodico 5min
  setTimeout(() => { if (instanciaAtiva) publicarEstado(); }, 5000); // publica o estado mesclado
}
function compararChaveMeme(a, b) { // 'AAAA-MM-DD-H' -> numero comparavel
  const pa = String(a || '').split('-').map(Number);
  const pb = String(b || '').split('-').map(Number);
  for (let i = 0; i < 4; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
  return 0;
}
async function baixarEMesclarEstado() {
  if (!canalControle) return;
  try {
    const msg = await acharMsgEstado();
    if (!msg) { console.log('[SYNC] Nenhum estado sincronizado ainda; uso os arquivos locais.'); return; }
    const anexo = msg.attachments && msg.attachments.first ? msg.attachments.first() : null;
    if (!anexo || !anexo.url) { console.log('[SYNC] GOLEM-STATE sem anexo; ignoro.'); return; }
    const r = await fetch(anexo.url);
    if (!r.ok) throw new Error('HTTP ' + r.status + ' baixando estado.json');
    const remoto = await r.json();
    if (!remoto || typeof remoto !== 'object') throw new Error('estado.json invalido');
    console.log('[SYNC] Estado do PC ' + (remoto.pc || '?') + ' de ' + new Date(remoto.atualizadoEm || 0).toLocaleString('pt-BR') + ': mesclando...');
    // v69: estado do PROPRIO PC nao adota fila (era reinicio de musica no boot)
    const doProprioPC = remoto.pc && remoto.pc === NOME_PC;
    if (doProprioPC) console.log('[SYNC] Estado e deste mesmo PC: pulo adocao de fila.');
    // XP: maior valor por pessoa (nunca perde XP)
    if (remoto.xp && typeof remoto.xp === 'object') {
      for (const [id, dados] of Object.entries(remoto.xp)) {
        const xpRemoto = Number(dados && dados.xp) || 0;
        if (!xpDados[id] || xpRemoto > (Number(xpDados[id].xp) || 0)) {
          xpDados[id] = { xp: xpRemoto, nome: (dados && dados.nome) || (xpDados[id] && xpDados[id].nome) || id };
        }
      }
      try { fs.writeFileSync(xpPath, JSON.stringify(xpDados)); } catch (e) {}
    }
    // Fila: usa a sincronizada se a local estiver vazia ou a remota for mais nova
    const filaLocal = lerArquivoJson(queueStatePath, null);
    let tsLocal = 0;
    if (filaLocal) {
      tsLocal = Number(filaLocal.atualizadoEm) || 0;
      if (!tsLocal) { try { tsLocal = fs.statSync(queueStatePath).mtimeMs; } catch (e) {} }
    }
    const tsRemoto = Number((remoto.fila && remoto.fila.atualizadoEm) || remoto.atualizadoEm) || 0;
    // v71: estado de versao MAIOR: XP mescla (seguro), fila NAO adota
    // (formato pode ter mudado) e forca a atualizacao obrigatoria.
    const remotoMaisNovo = Number(remoto.versao) > VERSAO_ATUAL;
    if (remotoMaisNovo) {
      atualizacaoPendente = Math.max(atualizacaoPendente, Number(remoto.versao));
      console.log('[SYNC] Estado veio da v' + remoto.versao + ' (eu: v' + VERSAO_ATUAL + '): mesclo XP, pulo a fila e forco atualizacao.');
      verificarAtualizacao(true);
    }
    if (!doProprioPC && !remotoMaisNovo && tsRemoto > tsLocal) {
      if (remoto.fila && remoto.fila.guildId) {
        try { fs.writeFileSync(queueStatePath, JSON.stringify(remoto.fila)); } catch (e) {}
        console.log('[SYNC] Fila sincronizada adotada (musica atual: ' + ((remoto.fila.current && remoto.fila.current.title) || 'nenhuma') + ', ' + ((remoto.fila.queue || []).length) + ' na fila).');
      } else if (filaLocal) {
        try { fs.unlinkSync(queueStatePath); } catch (e) {}
        console.log('[SYNC] Fila estava vazia no outro PC (mais nova); limpei a local pra nao ressuscitar musica parada.');
      }
    }
    // Cortes postados: uniao das duas listas
    if (Array.isArray(remoto.cortesPostados)) {
      const local = lerArquivoJson(CORTES_POSTADOS, []);
      const uniao = [...new Set([...(Array.isArray(local) ? local : []), ...remoto.cortesPostados])];
      try { fs.writeFileSync(CORTES_POSTADOS, JSON.stringify(uniao)); } catch (e) {}
    }
    // Ultimo meme / promocoes: fica o mais recente (evita postar de novo)
    const memeLocal = ultimoMemeAtual || lerArquivoTexto(path.join(__dirname, 'ultimo-meme.txt'));
    if (remoto.ultimoMeme && compararChaveMeme(remoto.ultimoMeme, memeLocal) > 0) {
      ultimoMemeAtual = remoto.ultimoMeme;
      try { fs.writeFileSync(path.join(__dirname, 'ultimo-meme.txt'), remoto.ultimoMeme); } catch (e) {}
    }
    const promoLocal = lerArquivoTexto(promoStatePath);
    if (remoto.promocoesUltimo && String(remoto.promocoesUltimo) > promoLocal) {
      try { fs.writeFileSync(promoStatePath, String(remoto.promocoesUltimo)); } catch (e) {}
    }
    // Presencas (v74): mescla por pessoa, ultimoOnline mais novo vence.
    // Peer antigo nao manda o campo: nada muda. Campo extra e ignorado por ele.
    if (remoto.presenca && typeof remoto.presenca === 'object') {
      presencaDados = mesclarPresenca(presencaDados, remoto.presenca);
      try { fs.writeFileSync(presencaPath, JSON.stringify(presencaDados)); } catch (e) {}
    }
    if (remoto.convites && typeof remoto.convites === 'object') {
      convitesDados = mesclarConvites(convitesDados, remoto.convites);
      try { fs.writeFileSync(convitesPath, JSON.stringify(convitesDados)); } catch (e) {}
    }
    // v83: lista permanente: uniao com lapides (removido nao ressuscita).
    // PC antigo nao manda o campo: nada muda; campo extra e ignorado por ele.
    if (remoto.listaPermanente && typeof remoto.listaPermanente === 'object') {
      listaPermanenteDados = mesclarListaPermanente(listaPermanenteDados, remoto.listaPermanente);
      try { salvarListaPermanenteArquivo(listaPermanenteDados); } catch (e) {}
    }
    if (remoto.bloqueadas && typeof remoto.bloqueadas === 'object') {
      bloqueadasDados = mesclarBloqueadas(bloqueadasDados, remoto.bloqueadas);
      try { fs.writeFileSync(bloqueadasPath, JSON.stringify(bloqueadasDados, null, 2)); } catch (e) {}
    }
    if (remoto.historicoPedidos && typeof remoto.historicoPedidos === 'object') {
      historicoPedidosDados = mesclarHistoricoPedidos(historicoPedidosDados, remoto.historicoPedidos);
      try { fs.writeFileSync(historicoPedidosPath, JSON.stringify(historicoPedidosDados, null, 1)); } catch (e) {}
    }
    console.log('[SYNC] Mescla pronta. Arquivos locais continuam como backup.');
  } catch (e) {
    console.error('[SYNC] Nao consegui baixar/mesclar estado (sigo com arquivos locais, nada apagado):', e.message);
  }
}

// --- Atualizacao OBRIGATORIA (v71, ordem do Pedro): achou versao nova,
// baixa, valida, substitui e reinicia sozinho. Sem Sim/Nao: versao velha
// rodando junto = conflito. Aviso no PC e so informativo, nao trava nada.
// [v83-atualizacao-core-inicio]
function validarCodigoAtualizacao(codigo, versaoAlvo, shaEsperado) {
  if (!codigo || codigo.length <= 10000) return { ok: false, motivo: 'arquivo pequeno demais (' + (codigo ? codigo.length : 0) + ' bytes)' };
  const m = String(codigo).match(/const VERSAO_ATUAL = (\d+);/);
  if (!m) return { ok: false, motivo: 'sem marcador VERSAO_ATUAL' };
  if (parseInt(m[1], 10) !== Number(versaoAlvo)) return { ok: false, motivo: 'VERSAO_ATUAL do arquivo (v' + m[1] + ') != manifesto (v' + versaoAlvo + ')' };
  // v83: manifesto pode trazer sha256; se trouxer, confere antes de trocar.
  if (shaEsperado) {
    const esperado = String(shaEsperado).trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(esperado)) return { ok: false, motivo: 'sha256 do manifesto invalido' };
    const real = crypto.createHash('sha256').update(String(codigo), 'utf8').digest('hex');
    if (real !== esperado) return { ok: false, motivo: 'sha256 nao bate (manifesto ' + esperado.slice(0, 12) + '..., baixado ' + real.slice(0, 12) + '...)' };
  }
  return { ok: true };
}
function proximoBackoffMs(falhas) { // v83 retry curto: 1min, 2min, 5min, 5min...
  const tabela = [1 * 60 * 1000, 2 * 60 * 1000, 5 * 60 * 1000];
  return tabela[Math.min(Math.max(falhas, 1) - 1, tabela.length - 1)];
}
function urlComCacheBust(url) { // v83: manifesto/codigo nunca vem do cache
  const u = String(url || '');
  return u + (u.includes('?') ? '&' : '?') + 't=' + Date.now();
}
function opcoesFetchAtualizacao(timeoutMs) {
  const opcoes = { headers: { 'Cache-Control': 'no-cache' } };
  try { opcoes.signal = AbortSignal.timeout(timeoutMs); } catch (e) {}
  return opcoes;
}
// [v83-atualizacao-core-fim]
function agendarRetryAtualizacao() {
  if (timerRetryAtualizacao) return;
  const espera = proximoBackoffMs(falhasAtualizacao);
  console.log('[ATUALIZACAO] Nova tentativa em ' + Math.round(espera / 60000) + 'min (falha ' + falhasAtualizacao + ').');
  timerRetryAtualizacao = setTimeout(() => { timerRetryAtualizacao = null; verificarAtualizacao(true); }, espera);
  if (timerRetryAtualizacao.unref) timerRetryAtualizacao.unref();
}
// v79: manifesto sem url nao quebra mais: monta a URL raw pelo arquivo.
function urlDoManifesto(man) {
  if (man && man.url) return String(man.url);
  const arquivo = (man && man.arquivo) ? String(man.arquivo) : 'index.js';
  return 'https://raw.githubusercontent.com/Phadc5/golem-bot/main/' + arquivo;
}
async function verificarAtualizacao(forcar) {
  if (checandoAtualizacao) return atualizacaoPendente > VERSAO_ATUAL;
  // v71: em backoff, gate/vigia nao martelam o manifesto (so comando manual fura)
  if (timerRetryAtualizacao && forcar !== 'manual') return atualizacaoPendente > VERSAO_ATUAL;
  if (forcar === true && ultimaChecagemAtualizacao && Date.now() - ultimaChecagemAtualizacao < 60000) return atualizacaoPendente > VERSAO_ATUAL;
  // v71: checagem periodica a cada 30min; forcar (comando/gate) passa,
  // mas o anti-loop de tentativas e o backoff seguram repeticao.
  if (!forcar && ultimaChecagemAtualizacao && Date.now() - ultimaChecagemAtualizacao < 4 * 60 * 1000) return false; // v83: tick de 5min sempre passa
  ultimaChecagemAtualizacao = Date.now();
  checandoAtualizacao = true;
  try {
    const r = await fetch(urlComCacheBust(URL_ATUALIZACAO), opcoesFetchAtualizacao(15000)); // v83 cache-bust + timeout
    if (!r.ok) throw new Error('HTTP ' + r.status + ' no manifesto');
    const man = await r.json();
    const nova = parseInt(man.versao, 10);
    if (!nova || nova <= VERSAO_ATUAL) {
      falhasAtualizacao = 0;
      console.log('[ATUALIZACAO] Ja estou na v' + VERSAO_ATUAL + ' (manifesto: v' + (man.versao || '?') + ').');
      return false;
    }
    man.url = urlDoManifesto(man);
    atualizacaoPendente = Math.max(atualizacaoPendente, nova);
    console.log('[ATUALIZACAO] Versao nova OBRIGATORIA: v' + nova + ' (atual v' + VERSAO_ATUAL + '). ' + (man.notas || ''));
    // v83: anti-loop sem travar pra sempre: 5 tentativas, depois espera
    // 30min e recomeca (comando manual fura). Tick de 5min reavalia.
    if ((tentativasAtualizacao[nova] || 0) >= 5 && forcar !== 'manual' &&
        Date.now() - (ultimaTentativaAtualizacao[nova] || 0) < 30 * 60 * 1000) {
      console.error('[ATUALIZACAO] Anti-loop: 5 tentativas pra v' + nova + ' falharam; espero 30min e tento de novo sozinho.');
      return true;
    }
    if ((tentativasAtualizacao[nova] || 0) >= 5) tentativasAtualizacao[nova] = 0;
    const regAvisosUpd = lerRegistroAvisos();
    if (atualizacaoAvisada !== nova && decidirAvisoAtualizacao(regAvisosUpd, nova)) {
      atualizacaoAvisada = nova;
      regAvisosUpd.atualizacaoVersao = nova; regAvisosUpd.atualizacaoEm = Date.now();
      gravarRegistroAvisos(regAvisosUpd);
      for (const guild of client.guilds.cache.values()) {
        const canal = canalControle || canalPorNome(guild, /so-para-adm|so para adm/); // log so canal privado
        if (canal) {
          enviarTemporario(canal, '⬆️ **Atualizando o Golem pra v' + nova + '** (esse PC, ' + NOME_PC + ', tava na v' + VERSAO_ATUAL + '). Atualizacao obrigatoria pra nao dar conflito de versao — ja volto.' + (man.notas ? ' ' + man.notas : ''), TEMPO_AVISO.longo).catch(() => {});
          break;
        }
      }
      avisarAtualizando(nova);
    }
    tentativasAtualizacao[nova] = (tentativasAtualizacao[nova] || 0) + 1;
    ultimaTentativaAtualizacao[nova] = Date.now();
    await aplicarAtualizacao(man); // sucesso = reinicia o processo
    return true;
  } catch (e) {
    falhasAtualizacao++;
    console.error('[ATUALIZACAO] Nao consegui atualizar (sigo na v' + VERSAO_ATUAL + '):', e.message);
    agendarRetryAtualizacao();
    return atualizacaoPendente > VERSAO_ATUAL;
  } finally { checandoAtualizacao = false; }
}
function avisarAtualizando(nova) {
  // v83: SEM popup/MessageBox (o OK na tela era o "pedindo pra atualizar"
  // que o dono via). Aviso so no console + Discord (canal de controle).
  console.log('[ATUALIZACAO] Atualizando pra v' + nova + '... reinicio sozinho em segundos, sem popup.');
}
// v83: troca segura. Baixa com cache-bust, confere versao + sha256 (se o
// manifesto trouxer), confere SINTAXE no temporario e so entao troca o
// index.js (backup em index-anterior.js). Sintaxe/hash ruim: nao troca
// nada e segue na versao atual. Chaves nao sao tocadas (so index muda).
// Vigia bloqueado durante a troca pra nao subir instancia duplicada;
// processo novo sobe destacado e o velho sai em 500ms (lock golem.pid
// do novo tambem mata o velho se ele demorar).
async function aplicarAtualizacao(man, deps) {
  const d = deps || {};
  const dir = d.dir || __dirname;
  const fetchFn = d.fetch || fetch;
  console.log('[ATUALIZACAO] Baixando v' + man.versao + ' de ' + man.url);
  const r = await fetchFn(urlComCacheBust(man.url), opcoesFetchAtualizacao(30000));
  if (!r.ok) throw new Error('HTTP ' + r.status + ' baixando o codigo');
  const codigo = await r.text();
  const v = validarCodigoAtualizacao(codigo, man.versao, man.sha256 || man.hash || man.sha);
  if (!v.ok) throw new Error('codigo baixado rejeitado (sigo na v' + VERSAO_ATUAL + ', sem reiniciar): ' + v.motivo);
  const atual = path.join(dir, 'index.js');
  const backup = path.join(dir, 'index-anterior.js');
  const arquivoVersao = path.join(dir, 'index-v' + man.versao + '.txt');
  const temporario = path.join(dir, '.index-novo-v' + man.versao + '.js');
  fs.writeFileSync(temporario, codigo);
  const checar = d.checarSintaxe || ((a) => checarSintaxeCodigo(a, { execPath: d.execPath })); // spawn do processo novo nao vaza pro checador
  if (!(await checar(temporario))) {
    try { fs.unlinkSync(temporario); } catch (e) {}
    throw new Error('sintaxe do codigo baixado quebrou: voltei atras, sigo na v' + VERSAO_ATUAL + ' sem trocar nada');
  }
  if (typeof vigiaCodigo !== 'undefined' && vigiaCodigo) vigiaCodigo.reiniciando = true;
  const voltarAtras = () => {
    try { if (fs.existsSync(backup)) fs.copyFileSync(backup, atual); } catch (e) {}
    try { fs.unlinkSync(temporario); } catch (e) {}
    if (typeof vigiaCodigo !== 'undefined' && vigiaCodigo) vigiaCodigo.reiniciando = false;
  };
  try {
    if (fs.existsSync(atual)) fs.copyFileSync(atual, backup);
    // Grava tambem index-v<N>.txt: o lancador pega a maior versao,
    // sem isso ele voltaria pra versao velha (downgrade).
    fs.writeFileSync(arquivoVersao, codigo);
    fs.renameSync(temporario, atual);
  } catch (e) { voltarAtras(); throw e; }
  console.log('[ATUALIZACAO] Atualizado pra v' + man.versao + '. Reiniciando sem popup...');
  try {
    const spawnFn = d.spawn || spawn;
    const novo = spawnFn(d.execPath || process.execPath, [atual],
      { detached: true, stdio: 'ignore', cwd: dir, windowsHide: true });
    if (novo && novo.unref) novo.unref();
  } catch (e) {
    voltarAtras();
    try { fs.unlinkSync(arquivoVersao); } catch (_) {}
    throw new Error('nao consegui subir o processo novo, voltei pro codigo anterior: ' + e.message);
  }
  const sair = d.sair || (() => process.exit(0));
  setTimeout(sair, d.atrasoSairMs != null ? d.atrasoSairMs : 500);
  return true;
}


// ===== v77: reinicia SOZINHO quando o arquivo do bot muda no PC =====
// O Bagley atualiza o index-v77.txt (mesma versao) direto no PC: o bot vigia
// o index.js e o index-v<N>.txt mais novo a cada 5s (hash do conteudo).
// Mudou e estabilizou (mesmo hash em 2 checagens = escrita terminou) e a
// sintaxe passa no `node --check`? Copia pra index.js e reinicia sozinho,
// sem comando nenhum. Sintaxe quebrada: fica na versao atual e so tenta de
// novo se o arquivo mudar outra vez (nunca entra em loop de restart).
const VIGIA_CODIGO_INTERVALO_MS = 5 * 1000;
let vigiaCodigo = null; // { snapshot, candidato, recusado, timer, reiniciando }

function hashCodigo(conteudo) {
  return crypto.createHash('sha256').update(conteudo).digest('hex');
}

// Arquivos vigiados: index.js + index-v<N>.txt de maior N
function arquivosCodigo(dir, fsImpl) {
  const f = fsImpl || fs;
  let versao = null;
  try {
    for (const nome of f.readdirSync(dir)) {
      const m = /^index-v(\d+)\.txt$/.exec(nome);
      if (m && (!versao || Number(m[1]) > versao.n)) {
        versao = { arquivo: path.join(dir, nome), nome, n: Number(m[1]) };
      }
    }
  } catch (e) {}
  return { indexJs: path.join(dir, 'index.js'), versao };
}

function snapshotCodigo(dir, fsImpl) {
  const f = fsImpl || fs;
  const { indexJs, versao } = arquivosCodigo(dir, f);
  const hashes = {};
  for (const arquivo of [indexJs, versao && versao.arquivo]) {
    if (!arquivo) continue;
    try { hashes[arquivo] = hashCodigo(f.readFileSync(arquivo)); } catch (e) {}
  }
  return { hashes, versao };
}

// Sintaxe ok? (`node --check` num processo filho, sem executar o codigo)
// CUIDADO: `node --check index-v77.txt` SEMPRE falha com
// ERR_UNKNOWN_FILE_EXTENSION (Node nao aceita .txt) — foi o bug que fez o
// vigia recusar toda atualizacao e nunca reiniciar sozinho. Arquivo que nao
// termina em .js/.cjs/.mjs e copiado pra um temporario .js e checado la.
function checarSintaxeCodigo(arquivo, deps) {
  const d = deps || {};
  const spawnFn = d.spawn || spawn;
  const f = d.fs || fs;
  let alvo = arquivo;
  let temporario = null;
  if (!/\.(js|cjs|mjs)$/i.test(arquivo)) {
    temporario = path.join(path.dirname(arquivo), '.golem-vigia-check.js');
    try { f.writeFileSync(temporario, f.readFileSync(arquivo)); alvo = temporario; }
    catch (e) { return Promise.resolve(false); }
  }
  const limpar = () => { if (temporario) { try { f.unlinkSync(temporario); } catch (e) {} } };
  return new Promise((resolve) => {
    let proc;
    try { proc = spawnFn(d.execPath || process.execPath, ['--check', alvo], { stdio: 'ignore', windowsHide: true }); }
    catch (e) { limpar(); return resolve(false); }
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (e) {} limpar(); resolve(false); }, 15000);
    proc.on('error', () => { clearTimeout(timer); limpar(); resolve(false); });
    proc.on('close', (code) => { clearTimeout(timer); limpar(); resolve(code === 0); });
  });
}

// Mesmo mecanismo do comando `reiniciar`: garante o index.js com o arquivo
// escolhido, sobe o processo novo destacado e sai.
function reiniciarComArquivo(arquivo, deps) {
  const d = deps || {};
  const dir = d.dir || __dirname;
  const indexJs = path.join(dir, 'index.js');
  try {
    if (path.resolve(arquivo) !== path.resolve(indexJs)) {
      (d.copiar || fs.copyFileSync)(arquivo, indexJs);
    }
  } catch (e) { console.error('[VIGIA] copiar pra index.js:', e.message); return false; }
  const spawnFn = d.spawn || spawn;
  const novo = spawnFn(d.execPath || process.execPath, [indexJs],
    { detached: true, stdio: 'ignore', cwd: dir, windowsHide: true });
  if (novo && novo.unref) novo.unref();
  const sair = d.sair || (() => process.exit(0));
  setTimeout(sair, d.atrasoSairMs != null ? d.atrasoSairMs : 500);
  return true;
}

async function verificarCodigoAtualizado(deps) {
  const d = deps || {};
  const dir = d.dir || __dirname;
  const estado = d.estado || vigiaCodigo;
  if (!estado || estado.reiniciando) return { acao: 'ocupado' };
  const atual = snapshotCodigo(dir, d.fs);
  const versaoAtual = d.versaoAtual != null ? d.versaoAtual : VERSAO_ATUAL;
  // Candidato: versao mais nova primeiro (e o que o Bagley escreve no PC),
  // senao o proprio index.js. Versao menor que a rodando nao interessa.
  let candidato = null;
  let direto = false; // boot com arquivo ja atualizado: nao espera estabilizar
  if (estado.bootPendente) {
    estado.bootPendente = false;
    const indexJsBoot = path.join(dir, 'index.js');
    if (atual.versao && atual.versao.n >= versaoAtual &&
        atual.hashes[atual.versao.arquivo] &&
        atual.hashes[atual.versao.arquivo] !== atual.hashes[indexJsBoot]) {
      candidato = { arquivo: atual.versao.arquivo, hash: atual.hashes[atual.versao.arquivo] };
      direto = true;
    }
  }
  if (!candidato && atual.versao && atual.versao.n >= versaoAtual &&
      atual.hashes[atual.versao.arquivo] &&
      atual.hashes[atual.versao.arquivo] !== estado.snapshot.hashes[atual.versao.arquivo]) {
    candidato = { arquivo: atual.versao.arquivo, hash: atual.hashes[atual.versao.arquivo] };
  } else if (!candidato) {
    const indexJs = path.join(dir, 'index.js');
    if (atual.hashes[indexJs] && atual.hashes[indexJs] !== estado.snapshot.hashes[indexJs]) {
      candidato = { arquivo: indexJs, hash: atual.hashes[indexJs] };
    }
  }
  if (!candidato) { estado.candidato = null; return { acao: 'nada' }; }
  if (estado.recusado && estado.recusado.arquivo === candidato.arquivo &&
      estado.recusado.hash === candidato.hash) {
    return { acao: 'recusado' }; // ja falhou sintaxe: so tenta se mudar de novo
  }
  // Espera o mesmo hash em 2 checagens seguidas: escrita pela metade nao reinicia
  if (!direto && (!estado.candidato || estado.candidato.arquivo !== candidato.arquivo ||
      estado.candidato.hash !== candidato.hash)) {
    estado.candidato = candidato;
    return { acao: 'aguardando-estabilizar', arquivo: candidato.arquivo };
  }
  const checar = d.checar || ((a) => checarSintaxeCodigo(a, d));
  if (!(await checar(candidato.arquivo))) {
    estado.recusado = candidato;
    estado.candidato = null;
    console.error('[VIGIA] Arquivo novo com sintaxe quebrada (' + path.basename(candidato.arquivo) +
      '): fico na versao atual, sem reiniciar.');
    return { acao: 'sintaxe-invalida', arquivo: candidato.arquivo };
  }
  estado.reiniciando = true;
  console.log('[VIGIA] Codigo atualizado no PC (' + path.basename(candidato.arquivo) +
    '): reiniciando sozinho, sem comando.');
  const reiniciar = d.reiniciar || ((a) => reiniciarComArquivo(a, d));
  reiniciar(candidato.arquivo);
  return { acao: 'reiniciando', arquivo: candidato.arquivo };
}

function iniciarVigiaCodigo(deps) {
  const d = deps || {};
  if (vigiaCodigo && vigiaCodigo.timer) return vigiaCodigo;
  const snapInicial = snapshotCodigo(d.dir || __dirname, d.fs);
  vigiaCodigo = { snapshot: snapInicial,
    candidato: null, recusado: null, timer: null, reiniciando: false,
    // Subiu com index.js velho e arquivo novo ja no PC: atualiza no 1o tick
    bootPendente: !!(snapInicial.versao && snapInicial.versao.n >= VERSAO_ATUAL &&
      snapInicial.hashes[snapInicial.versao.arquivo] &&
      snapInicial.hashes[snapInicial.versao.arquivo] !==
        snapInicial.hashes[path.join(d.dir || __dirname, 'index.js')]) };
  const agendar = d.setInterval || setInterval;
  const tick = d.tick || (() => verificarCodigoAtualizado().catch(() => {}));
  vigiaCodigo.timer = agendar(tick, VIGIA_CODIGO_INTERVALO_MS);
  if (vigiaCodigo.timer && vigiaCodigo.timer.unref) vigiaCodigo.timer.unref();
  console.log('[VIGIA] De olho no arquivo do bot: se atualizar no PC, reinicio sozinho.');
  return vigiaCodigo;
}

// v74: Presence Intent precisa estar ligada no Developer Portal
// (discord.com/developers > Golem > Bot > Presence Intent). Se estiver
// desligada, o login com a intent e recusado (DisallowedIntents) — ai
// reloga SEM presencas pra nao ficar sem bot, e avisa no console/canal.
async function loginComFallbackPresenca() {
  try {
    await client.login(TOKEN);
  } catch (err) {
    if (!ehErroIntentsNaoPermitidas(err)) throw err;
    presencasAtivas = false;
    console.error('[STATUS] Presence Intent DESLIGADA no Developer Portal: login com presencas recusado.');
    console.error('[STATUS] Liga em discord.com/developers > aplicacao Golem > Bot > Presence Intent, salva e reinicia o Golem.');
    console.error('[STATUS] Subindo SEM presencas por enquanto (musica e o resto funcionam; #status-da-galera fica sem dados).');
    try { client.destroy(); } catch (e) {}
    try {
      if (client.options.intents && client.options.intents.remove) {
        client.options.intents.remove(GatewayIntentBits.GuildPresences);
      } else {
        client.options.intents = intentsSemPresenca(client.options.intents, GatewayIntentBits.GuildPresences);
      }
    } catch (e) { console.error('[STATUS] nao consegui tirar a intent:', e.message); }
    client.token = TOKEN; // destroy() limpa o token
    await client.login(TOKEN);
  }
}
iniciarVigiaCodigo(); // atualizou o arquivo no PC = reinicia sozinho
loginComFallbackPresenca().then(() => {
  // Reconhecedor de fala: baixa sozinho na primeira vez (gratuito, MIT),
  // sem ninguem instalar nada na mao. Depois fica na pasta whisper/.
  garantirReconhecedor().catch(() => {});
}).catch((err) => {
  console.error('[ERRO LOGIN] Nao foi possivel autenticar o bot:', err.message);
  process.exit(1);
});
