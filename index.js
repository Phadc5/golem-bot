const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, MessageFlags, PermissionFlagsBits, AttachmentBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, ActivityType } = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  StreamType,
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
const VERSAO_ATUAL = 75;
// TROCAR se o repositorio mudar: manifesto publico {versao, url, notas}
const URL_ATUALIZACAO = process.env.GOLEM_URL_ATUALIZACAO || 'https://raw.githubusercontent.com/Phadc5/golem-bot/main/versao.json';
const NOME_PC = require('os').hostname();
let instanciaAtiva = false; // so vira true apos a trava de revezamento liberar
let canalControle = null;
let msgHeartbeat = null;
let atualizacaoAvisada = 0; // ultima versao ja avisada no Discord (1x por versao)
let checandoAtualizacao = false;
let atualizacaoPendente = 0; // v71: versao mais nova conhecida (manifesto/heartbeat/estado)
let tentativasAtualizacao = {}; // v71: tentativas por versao alvo (anti-loop, max 3)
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
let jaAnunciouPrincipal = false; // v69: anuncio de assumir 1x por processo
let erroAtualizacaoLogado = false; // v69: falha de manifesto loga 1x e recua
let ultimaChecagemAtualizacao = 0;

// Uma sessao por servidor: { connection, player, queue, current, textChannel, ytdlp, ffmpeg, advancing }
const sessions = new Map();
// --- Visual: cartoes coloridos (embeds) em vez de texto seco ---
// v73: paleta consistente (roxo Golem #7C3AED como cor-mae)
const COR = { golem: 0x7c3aed, musica: 0x7c3aed, fila: 0x5865f2, ok: 0x22c55e, aviso: 0xfee75c, erro: 0xed4245, regras: 0xeb459e, promo: 0xf5a623, anuncios: 0xf59e0b, boasVindas: 0x22c55e, impulsos: 0xf47fff, nitro: 0x5865f2, duo: 0x22c55e, aniversario: 0xec4899, sugestao: 0xf59e0b, status: 0x7c3aed, live: 0xed4245, nivel: 0xf1c40f, comunidade: 0x38bdf8, suporte: 0xfb923c };
function thumbYouTube(url) {
  const m = String(url || '').match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{6,})/);
  return m ? 'https://i.ytimg.com/vi/' + m[1] + '/hqdefault.jpg' : null;
}
function embedMusica(track, titulo) {
  const e = new EmbedBuilder().setColor(COR.musica)
    .setTitle(titulo || '🎵 Tocando agora')
    .setDescription('**' + track.title + '**')
    .setFooter({ text: 'Golem • Servidor de Live' });
  const t = thumbYouTube(track.url);
  if (t) e.setThumbnail(t);
  if (track.url) e.setURL(track.url);
  return e;
}
function embedSimples(cor, titulo, descricao) {
  const e = new EmbedBuilder().setColor(cor).setTitle(titulo).setFooter({ text: 'Golem • Servidor de Live' });
  if (descricao) e.setDescription(descricao);
  return e;
}

const MAX_PLAYLIST = 100;

function runYtDlpJson(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error('yt-dlp demorou demais para responder.'));
    }, 60000);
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
async function resolveTracks(query) {
  const isUrl = /^https?:\/\//i.test(query);
  const isPlaylist = isUrl && /[?&]list=/.test(query);

  if (isPlaylist) {
    const data = await runYtDlpJson([
      '--flat-playlist',
      '--dump-single-json',
      '--no-warnings',
      '--playlist-end', String(MAX_PLAYLIST),
      query,
    ]);
    const entries = (data.entries || []).filter(Boolean);
    if (!entries.length) throw new Error('A playlist veio vazia ou nao consegui ler ela.');
    return entries.map((e) => ({
      title: e.title || 'Sem titulo',
      url: e.url && e.url.startsWith('http') ? e.url : 'https://www.youtube.com/watch?v=' + e.id,
    }));
  }

  if (isUrl) {
    const data = await runYtDlpJson([
      '--no-playlist',
      '--dump-single-json',
      '--no-warnings',
      query,
    ]);
    const entry = data.entries && data.entries.length ? data.entries[0] : data;
    if (!entry || (!entry.webpage_url && !entry.id)) {
      throw new Error('Nao achei nada para esse link.');
    }
    return [{
      title: entry.title || query,
      url: entry.webpage_url || 'https://www.youtube.com/watch?v=' + entry.id,
    }];
  }

  // Pedido em texto: a IA interpreta, depois busca cada musica no YouTube
  const interpreted = await interpretWithGemini(query);
  const searches = interpreted && interpreted.length ? interpreted : [query];
  if (interpreted) console.log('[GEMINI] Entendeu "' + query + '" como: ' + searches.join(' | '));

  const tracks = [];
  for (const search of searches) {
    try {
      const data = await runYtDlpJson([
        '--no-playlist',
        '--dump-single-json',
        '--no-warnings',
        'ytsearch1:' + search,
      ]);
      const entry = data.entries && data.entries.length ? data.entries[0] : data;
      if (entry && (entry.webpage_url || entry.id)) {
        tracks.push({
          title: entry.title || search,
          url: entry.webpage_url || 'https://www.youtube.com/watch?v=' + entry.id,
        });
      }
    } catch (err) {
      console.error('[BUSCA] Falhou para "' + search + '":', err.message);
    }
  }
  if (!tracks.length) throw new Error('Nao achei nada para esse pedido.');
  return tracks;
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
      current: session.current,
      posicaoSegundos: session.current ? Math.floor((session.currentOffset || 0) + (session.currentStart ? (Date.now() - session.currentStart) / 1000 : 0)) : 0,
      queue: session.queue,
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
  if (!keepState) clearQueueState();
  if (!session) return;
  killProcesses(session);
  try { session.player.stop(true); } catch (_) {}
  try { session.connection.destroy(); } catch (_) {}
  sessions.delete(guildId);
}

// Anti-acumulo (pedido do Pedro): cada mensagem nova do Golem no canal
// apaga a anterior dele no mesmo canal.
const ultimaMsgBot = new Map();
async function enviarLimpo(channel, payload) {
  if (!channel) return null;
  const anterior = ultimaMsgBot.get(channel.id);
  const nova = await channel.send(payload).catch(() => null);
  if (nova) ultimaMsgBot.set(channel.id, nova);
  if (anterior && (!nova || anterior.id !== nova.id)) anterior.delete().catch(() => {});
  return nova;
}


// Modo automatico (pedido do Pedro): fila vazia = busca musica no hype sozinho
const TEMAS_AUTO = [
  'musicas mais tocadas spotify brasil 2026',
  'top hits brasil 2026',
  'lancamentos funk 2026',
  'sertanejo mais tocado 2026',
  'pop hits 2026 official audio',
  'musicas em alta brasil agora',
  'rock hits mais tocados',
  'pagode mais tocado 2026',
];
async function buscarMusicaAutomatica(session) {
  session.autoTocadas = session.autoTocadas || new Set();
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const tema = TEMAS_AUTO[Math.floor(Math.random() * TEMAS_AUTO.length)];
    try {
      const data = await runYtDlpJson(['--flat-playlist', '--dump-single-json', '--no-warnings', 'ytsearch20:' + tema]);
      const entries = (data.entries || []).filter((e) => e && e.id && !session.autoTocadas.has(e.id) && (!e.duration || (e.duration > 60 && e.duration < 600)));
      if (!entries.length) continue;
      const e = entries[Math.floor(Math.random() * entries.length)];
      session.autoTocadas.add(e.id);
      if (session.autoTocadas.size > 100) session.autoTocadas.clear();
      return { title: e.title || tema, url: e.webpage_url || 'https://www.youtube.com/watch?v=' + e.id, automatica: true };
    } catch (err) { console.error('[AUTO] Busca falhou:', err.message); }
  }
  return null;
}

function playNext(guildId) {
  const session = sessions.get(guildId);
  if (!session || session.advancing) return;
  session.advancing = true;
  killProcesses(session);

  const track = session.queue.shift();
  if (session.current) session.tocadas = (session.tocadas || 0) + 1;
  session.current = track || null;
  saveQueueState(guildId);

  if (!track && session.autoplay !== false && !session.buscandoAuto) {
    session.buscandoAuto = true;
    buscarMusicaAutomatica(session).then((auto) => {
      session.buscandoAuto = false;
      session.advancing = false;
      if (auto && sessions.get(guildId) === session) { session.queue.push(auto); playNext(guildId); }
      else if (session.textChannel) enviarLimpo(session.textChannel, { embeds: [embedSimples(COR.aviso, '⏹️ Fila acabou', 'Nao achei musica automatica agora. Pede uma com `tocar <musica>`.')] }).catch(() => {});
    });
    return;
  }
  if (!track) {
    session.advancing = false;
    if (session.textChannel) {
      enviarLimpo(session.textChannel, { embeds: [embedSimples(COR.aviso, '⏹️ Fila acabou', 'Fico aqui no canal de voz esperando. Pede outra com `tocar <musica>` ou `cola uma playlist de <artista>`.')] }).catch(() => {});
    }
    // Nao sai do canal: fica esperando o proximo pedido (pedido do Pedro)
    saveQueueState(guildId);
    return;
  }

  session.currentOffset = track.offset || 0;
  session.currentStart = Date.now();
  console.log('[TOCANDO] ' + track.title + (session.currentOffset ? ' (continuando de ' + session.currentOffset + 's)' : ''));
  if (session.textChannel) {
    enviarLimpo(session.textChannel, { embeds: [embedMusica(track)], components: [...botoesMusica(session), menuMusica()] });
  }

  const ytdlp = spawn('yt-dlp', [
    '-f', 'bestaudio/best',
    '-o', '-',
    '--no-playlist',
    '--quiet',
    '--no-warnings',
    track.url,
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  const ffmpeg = spawn('ffmpeg', [
    ...(session.currentOffset > 3 ? ['-ss', String(Math.floor(session.currentOffset))] : []),
    '-i', 'pipe:0',
    '-analyzeduration', '0',
    '-loglevel', 'warning',
    '-f', 's16le',
    '-ar', '48000',
    '-ac', '2',
    'pipe:1',
  ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

  session.ytdlp = ytdlp;
  session.ffmpeg = ffmpeg;

  ytdlp.stdout.pipe(ffmpeg.stdin);
  ytdlp.stderr.on('data', (d) => console.error('[YTDLP] ' + d.toString().trim()));
  ffmpeg.stderr.on('data', (d) => console.error('[FFMPEG] ' + d.toString().trim()));
  ytdlp.on('error', (err) => console.error('[ERRO YTDLP]', err.message));
  ffmpeg.on('error', (err) => console.error('[ERRO FFMPEG]', err.message));
  ffmpeg.stdin.on('error', () => {});
  ytdlp.stdout.on('error', () => {});

  // Se o audio morrer no meio (yt-dlp/ffmpeg cair), retoma a mesma musica da posicao
  ffmpeg.on('close', () => {
    if (session.ffmpeg !== ffmpeg || session.current !== track || session.advancing) return;
    const pos = Math.floor((session.currentOffset || 0) + (session.currentStart ? (Date.now() - session.currentStart) / 1000 : 0));
    console.log('[AUDIO] Stream caiu em ' + pos + 's, retomando a mesma musica.');
    track.retomadas = (track.retomadas || 0) + 1;
    if (track.retomadas > 3) { console.log('[AUDIO] Retomadas demais, pulando.'); session.current = null; setTimeout(() => playNext(guildId), 500); return; }
    track.offset = pos;
    session.queue.unshift(track);
    session.current = null;
    session.ffmpeg = null;
    setTimeout(() => playNext(guildId), 1000);
  });
  const resource = createAudioResource(ffmpeg.stdout, { inputType: StreamType.Raw });
  session.advancing = false;
  session.player.play(resource);
}

// Avisos de musica ("Tocando agora", fila acabou...) vao sempre pro
// canal de pedir musica, nao pro chat-geral.
function canalDeMusica(guild) {
  const textos = [...guild.channels.cache.values()].filter((c) => c.type === 0);
  return textos.find((c) => normTxt(c.name).includes('pedir')) ||
         textos.find((c) => normTxt(c.name).includes('musica')) || null;
}

async function createSession(guild, voiceChannel, textChannel) {
  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true,
  });
  await entersState(connection, VoiceConnectionStatus.Ready, 15000);

  const player = createAudioPlayer();
  const session = {
    connection,
    player,
    queue: [],
    current: null,
    tocadas: 0,
    textChannel: canalDeMusica(guild) || textChannel,
    voiceChannelId: voiceChannel.id,
    ytdlp: null,
    ffmpeg: null,
    advancing: false,
  };
  sessions.set(guild.id, session);
  connection.subscribe(player);

  player.on(AudioPlayerStatus.Idle, () => {
    console.log('[PLAYER] Faixa terminou, indo para a proxima.');
    playNext(guild.id);
  });
  player.on('error', (err) => {
    console.error('[ERRO PLAYER]', err.message);
    if (session.textChannel) {
      enviarLimpo(session.textChannel, { embeds: [embedSimples(COR.erro, '⚠️ Deu erro nessa musica', 'Pulando para a proxima da fila.')] }).catch(() => {});
    }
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
    if (saved.current && saved.posicaoSegundos) saved.current.offset = saved.posicaoSegundos;
    session.queue = [...(saved.current ? [saved.current] : []), ...(saved.queue || [])];
    console.log('[FILA] Restaurando ' + session.queue.length + ' musica(s) da sessao anterior.');
    playNext(guild.id);
    return true;
  } catch (err) {
    console.error('[FILA] Nao consegui restaurar:', err.message);
    return false;
  }
}

// --- Promocoes de jogos (Steam BR + Epic gratis + outras lojas via CheapShark) ---
function brl(cents) {
  return 'R$ ' + (cents / 100).toFixed(2).replace('.', ',');
}

async function fetchJson(url, headers) {
  const resp = await fetch(url, { headers: headers || {} });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  return resp.json();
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
    .map((i) =>
      '- **' + i.name + '** — ' + i.discount_percent + '% OFF: ~~' + brl(i.original_price) +
      '~~ por **' + brl(i.final_price) + '**\n  https://store.steampowered.com/app/' + i.id
    );
}

async function epicFree() {
  const data = await fetchJson(
    'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=pt-BR&country=BR&allowCountries=BR'
  );
  const elements = data?.data?.Catalog?.searchStore?.elements || [];
  const now = new Date();
  const lines = [];
  for (const el of elements) {
    const offers = el.promotions?.promotionalOffers?.[0]?.promotionalOffers || [];
    const active = offers.some((o) =>
      new Date(o.startDate) <= now && now <= new Date(o.endDate) &&
      o.discountSetting && o.discountSetting.discountPercentage === 0
    );
    if (!active) continue;
    const slug = el.productSlug || el.urlSlug;
    lines.push('- **' + el.title + '** — GRATIS pra resgatar e ficar pra sempre' +
      (slug ? '\n  https://store.epicgames.com/pt-BR/p/' + slug.replace(/\/home$/, '') : ''));
  }
  return lines.slice(0, 5);
}

async function otherStoresDeals() {
  // CheapShark agrega GOG, Humble, Fanatical etc. Precos em dolar.
  const deals = await fetchJson(
    'https://www.cheapshark.com/api/1.0/deals?storeID=7,11,15,25&pageSize=30&sortBy=Savings&onSale=1',
    { 'User-Agent': 'GolemDiscordBot/1.0 (bot pessoal de promocoes)' }
  );
  if (!Array.isArray(deals)) throw new Error('resposta inesperada');
  const seen = new Set();
  const lines = [];
  for (const d of deals) {
    if (seen.has(d.title)) continue;
    seen.add(d.title);
    lines.push('- **' + d.title + '** — ' + Math.round(Number(d.savings)) + '% OFF: US$ ' +
      d.salePrice + ' (era US$ ' + d.normalPrice + ')\n  https://www.cheapshark.com/redirect?dealID=' + d.dealID);
    if (lines.length >= 5) break;
  }
  return lines;
}

async function buildPromoMessage() {
  const parts = ['# 🎮 Promocoes de jogos de hoje'];
  try {
    const steam = await steamDeals();
    if (steam.length) parts.push('## Steam Brasil (preco em real)\n' + steam.join('\n'));
  } catch (err) { console.error('[PROMO] Steam falhou:', err.message); }
  try {
    const epic = await epicFree();
    if (epic.length) parts.push('## Epic Games — gratis da semana\n' + epic.join('\n'));
  } catch (err) { console.error('[PROMO] Epic falhou:', err.message); }
  try {
    const other = await otherStoresDeals();
    if (other.length) parts.push('## Outras lojas (GOG, Humble, Fanatical — preco em dolar)\n' + other.join('\n'));
  } catch (err) { console.error('[PROMO] CheapShark falhou:', err.message); }
  if (parts.length === 1) return null;
  parts.push('_Precos conferidos na hora da postagem. Confere na loja antes de comprar._');
  return parts.join('\n\n');
}

async function postPromosToChannel(channel) {
  const text = await buildPromoMessage();
  if (!text) return false;
  // Discord limita 2000 caracteres por mensagem: quebra em pedacos
  let rest = text;
  let primeiro = true;
  while (rest.length > 3500) {
    let cut = rest.lastIndexOf('\n', 3500);
    if (cut < 500) cut = 3500;
    await channel.send({ embeds: [embedSimples(COR.promo, primeiro ? '🎮 Promocoes de jogos de hoje' : '🎮 Promocoes (continuacao)', rest.slice(0, cut))] });
    primeiro = false;
    rest = rest.slice(cut).trimStart();
  }
  if (rest) await channel.send({ embeds: [embedSimples(COR.promo, primeiro ? '🎮 Promocoes de jogos de hoje' : '🎮 Promocoes (continuacao)', rest)] });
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

client.once('ready', async () => {
  console.log('[OK] Bot online como ' + client.user.tag + ' | v' + VERSAO_ATUAL + ' | PC: ' + NOME_PC);
  await iniciarRevezamento();
  verificarAtualizacao(false);
  setInterval(() => verificarAtualizacao(false), 30 * 60 * 1000); // v71: atualizacao obrigatoria, confere a cada 30min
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
        const minhas = msgs.filter((m) => m.author.id === client.user.id);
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
    { name: 'organizar', description: 'Organizar servidor: faz TUDO num comando so (so chefes)' },
  ];
  for (const guild of client.guilds.cache.values()) sincronizarImpulsionadores(guild).catch(() => {});
  for (const guild of client.guilds.cache.values()) sincronizarCargosNivel(guild).catch(() => {}); // v73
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
const CATEGORIAS_V72 = [
  { chave: 'recepcao', nome: '📜・RECEPÇÃO', sinonimos: ['recepcao', 'informacoes', 'informacao', 'inicio'] },
  { chave: 'comunidade', nome: '💬・COMUNIDADE', sinonimos: ['comunidade'] },
  { chave: 'musica', nome: '🎵・MÚSICA', sinonimos: ['musica'] },
  { chave: 'jogos', nome: '🎮・JOGOS', sinonimos: ['jogos'] },
  { chave: 'cortes', nome: '✂️・CORTES', sinonimos: ['cortes'] },
  { chave: 'voz', nome: '🔊・VOZ', sinonimos: ['voz', 'voice', 'calls'] },
  { chave: 'suporte', nome: '🆘・SUPORTE', sinonimos: ['suporte'] },
  { chave: 'equipe', nome: '🔒・EQUIPE', sinonimos: ['equipe', 'adm', 'administracao', 'staff'] },
];
// Ordem dos canais dentro de cada categoria = ordem desta lista.
const SLOTS_CANAIS_V72 = [
  { cat: 'recepcao', emoji: '📜', re: /regras|boas-vindas/, criar: 'regras-e-boas-vindas', topico: '📜 Leia as regras. Zoeira sim, ofensa nao.' },
  { cat: 'recepcao', emoji: '📣', re: /^anuncios$/, criar: 'anuncios', topico: '📣 Avisos oficiais do servidor e das lives.' },
  { cat: 'recepcao', emoji: 'ℹ️', re: /^informacoes$/, criar: 'informacoes', topico: 'ℹ️ Como funciona o servidor, o bot e as lives.' },
  { cat: 'recepcao', emoji: '💎', re: /^impulsos$/, criar: 'impulsos', topico: '💎 Beneficios de impulsionar o servidor.' },
  { cat: 'recepcao', emoji: '🔴', re: /notifica/, topico: '🔴 Aviso quando o Golem_Sinistro entrar ao vivo. Ativa o sino!' },
  { cat: 'recepcao', emoji: '💎', re: /^chat-impulsionadores$/, topico: '💎 Chat exclusivo de quem impulsiona o servidor.' },
  { cat: 'comunidade', emoji: '💬', re: /chat-general|chat-geral/, topico: '💬 Conversa livre da galera. Cada assunto no seu canal, o resto e aqui.' },
  { cat: 'comunidade', emoji: '👋', re: /^apresente-se$/, criar: 'apresente-se', topico: '👋 Chegou agora? Se apresenta pra galera!' },
  { cat: 'comunidade', emoji: '😂', re: /^memes/, criar: 'memes-e-clips', topico: '😂 Memes e clips engracados. Sem +18.' },
  { cat: 'comunidade', emoji: '💡', re: /^sugestoes$/, criar: 'sugestoes', topico: '💡 Ideias pro servidor e pras lives. As melhores a gente faz.' },
  { cat: 'comunidade', emoji: '📡', re: /^status-da-galera$/, criar: 'status-da-galera', topico: '📡 Quem ta online, jogando o que, e quando foi a ultima vez de quem ta offline. Atualiza sozinho.' },
  { cat: 'comunidade', emoji: '🤬', re: /palavrao/, topico: '🤬 Area liberada pra desabafar. Sem ofender ninguem de verdade.' },
  { cat: 'musica', emoji: '🎵', re: /pedir-musica/, topico: '🎵 Peca musica: tocar <nome> ou cola uma playlist de <artista>. So quem pediu pula/pausa.' },
  { cat: 'musica', emoji: '🤖', re: /^comandos-do-golem$/, criar: 'comandos-do-golem', topico: '🤖 Teste comandos do Golem aqui sem poluir os outros canais.' },
  { cat: 'jogos', emoji: '🎮', re: /conteudo|jogos-que/, topico: '🎮 Sugira jogos e conteudos que voce quer ver na live.' },
  { cat: 'jogos', emoji: '🐾', re: /palworld/, topico: '🐾 Tudo de Palworld: prints, dicas e seus Pals.' },
  { cat: 'jogos', emoji: '🎁', re: /promo|jogos-gratis/, topico: '🎁 Promocoes e jogos gratis todo dia as 10h.' },
  { cat: 'jogos', emoji: '⬇️', re: /download/, topico: '⬇️ Links de download ficam aqui. Confira a fonte antes de baixar.' },
  { cat: 'cortes', emoji: '✂️', re: /corte/, topico: '✂️ Melhores momentos das lives do Golem_Sinistro.' },
  { cat: 'suporte', emoji: '🆘', re: /^suporte$/, criar: 'suporte', topico: '🆘 Precisa de ajuda? Descreve o problema aqui que a equipe responde.' },
  { cat: 'suporte', emoji: '❓', re: /^duvidas$/, criar: 'duvidas', topico: '❓ Duvidas sobre o servidor, o bot e as lives.' },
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
    if (/membros/.test(nomeLimpoCanal(canal.name))) continue; // v74: canal de contagem nao renomeia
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
function montarContainer(titulo, linhas, botoes, marcador, cor, B, bannerArquivo) {
  const builders = B || { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MediaGalleryBuilder, MediaGalleryItemBuilder };
  const c = new builders.ContainerBuilder();
  if (cor && c.setAccentColor) c.setAccentColor(cor);
  // v73: banner (imagem larga) no topo do container, via anexo attachment://
  if (bannerArquivo && builders.MediaGalleryBuilder && builders.MediaGalleryItemBuilder && c.addMediaGalleryComponents) {
    try {
      const galeria = new builders.MediaGalleryBuilder()
        .addItems(new builders.MediaGalleryItemBuilder().setURL('attachment://' + bannerArquivo));
      c.addMediaGalleryComponents(galeria);
    } catch (e) { /* sem galeria: container segue sem imagem */ }
  }
  c.addTextDisplayComponents(new builders.TextDisplayBuilder().setContent('## ' + titulo));
  c.addSeparatorComponents(new builders.SeparatorBuilder().setDivider(true));
  for (const linha of linhas) {
    c.addTextDisplayComponents(new builders.TextDisplayBuilder().setContent(linha));
  }
  if (botoes && botoes.length) {
    const row = new builders.ActionRowBuilder();
    for (const b of botoes.slice(0, 5)) {
      const btn = new builders.ButtonBuilder().setLabel(b.label).setStyle(builders.ButtonStyle.Link).setURL(b.url);
      if (b.emoji && btn.setEmoji) btn.setEmoji(b.emoji);
      row.addComponents(btn);
    }
    c.addActionRowComponents(row);
  }
  if (marcador) c.addTextDisplayComponents(new builders.TextDisplayBuilder().setContent('-# ' + marcador));
  return c;
}

// ===== v73: decoracao maxima (enfeites do video) — funcoes puras =====
const PALETA_V73 = { golem: 0x7c3aed, recepcao: 0xeb459e, comunidade: 0x38bdf8, musica: 0x7c3aed, jogos: 0x22c55e, cortes: 0xf59e0b, voz: 0x5865f2, suporte: 0xfb923c, equipe: 0x64748b, impulsos: 0xf47fff, anuncios: 0xf59e0b, boasVindas: 0x22c55e, nivel: 0xf1c40f };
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

// ===== v74b: contagem de membros, aniversarios, sugestoes — puros =====
function nomeCanalContagem(total) { return '👥・membros: ' + total; }
function ehCanalContagem(nome) { return /membros/.test(nomeLimpoCanal(nome)); }
// Rename de canal tem rate limit (2/10min): no maximo 1 rename a cada 10min,
// agrupando entradas/saidas que chegarem no meio (so o total final importa).
function decidirRenomeContagem(estado, total, agora) {
  const nomeNovo = nomeCanalContagem(total);
  if (estado.nomeAtual === nomeNovo) return { acao: 'nada', nomeNovo };
  const desde = agora - (estado.ultimoRenameEm || 0);
  if (!estado.ultimoRenameEm || desde >= 10 * 60 * 1000) return { acao: 'renomear', nomeNovo };
  return { acao: 'agendar', nomeNovo, esperaMs: 10 * 60 * 1000 - desde };
}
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
  'apresente-se', 'memes-e-clips', 'sugestoes', 'comandos-do-golem', 'suporte', 'duvidas'];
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
      CATEGORIAS_V72[7].sinonimos.includes(nomeLimpoCanal(c.name)));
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
  // Contagem de membros (voz): mantem o mais antigo.
  const contagens = [...guild.channels.cache.values()]
    .filter((c) => c.type === 2 && ehCanalContagem(c.name))
    .sort((a, b) => (a.createdTimestamp || 0) - (b.createdTimestamp || 0));
  for (const extra of contagens.slice(1)) {
    try { await extra.delete('Duplicado gerenciado pelo Golem (v75)'); feito.push('Apaguei canal de contagem duplicado'); }
    catch (e) { feito.push('⚠️ Nao apaguei contagem duplicada: ' + e.message); }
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
// v73: baixa o banner do repo 1x e cacheia em ./banners/. Falhou = null
// (container sem imagem). Nao martela: lembra a falha por 1h.
const bannerFalhaEm = new Map();
async function garantirBanner(nome) {
  const info = bannerInfo(nome);
  if (!info) return null;
  const destino = path.join(__dirname, 'banners', info.arquivo);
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
  try {
    if (!ContainerBuilder || !MessageFlags || !MessageFlags.IsComponentsV2) throw new Error('sem Components V2');
    const payload = { components: [container], flags: MessageFlags.IsComponentsV2 };
    if (opcoes && opcoes.content) { payload.content = opcoes.content; payload.allowedMentions = opcoes.allowedMentions || { parse: [] }; }
    if (bannerArquivo && AttachmentBuilder) {
      payload.files = [new AttachmentBuilder(path.join(__dirname, 'banners', bannerArquivo), { name: bannerArquivo })];
    }
    return await canal.send(payload);
  } catch (e) {
    console.error('[CONTAINER] fallback embed em #' + canal.name + ':', e.message);
    if (bannerArquivo && embedFallback && embedFallback.setImage) {
      try { embedFallback.setImage('attachment://' + bannerArquivo);
        return await canal.send({ embeds: [embedFallback],
          files: [new AttachmentBuilder(path.join(__dirname, 'banners', bannerArquivo), { name: bannerArquivo })] });
      } catch (e2) { /* segue sem imagem */ }
    }
    return canal.send({ content: opcoes && opcoes.content, allowedMentions: (opcoes && opcoes.allowedMentions) || { parse: [] }, embeds: [embedFallback] });
  }
}
async function limparContainersAntigos(canal, marcador) {
  try {
    const msgs = await canal.messages.fetch({ limit: 50 });
    for (const m of msgs.values()) {
      if (m.author.id !== canal.client.user.id) continue;
      const texto = (m.content || '') + JSON.stringify(m.components || []) +
        (m.embeds || []).map((e) => (e.title || '') + (e.description || '')).join(' ');
      if (texto.includes(marcador)) await m.delete().catch(() => {});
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
function containerRegras(guild, banner) {
  const chat = canalPorNome(guild, /chat-general|chat-geral/);
  const linhas = REGRAS_SERVIDOR.map((r) => r.replace(/^(\d+)\./, '**$1.**'));
  linhas.push('-# Castigos automaticos: 1a advertencia, 2a silencio de 10min, 3a silencio de 1h, 4a expulsao. Administracao: Pedrao_PH e Golem_Sinistro.');
  return montarContainer('📜 Regras do Servidor de Live', linhas,
    botoesCanais(guild, [['💬 Ir pro chat', chat, '💬']]), 'GOLEM-CONTAINER:regras', COR.regras, null, banner);
}
function containerBoasVindas(guild, banner) {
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
    'GOLEM-CONTAINER:boas-vindas', COR.boasVindas, null, banner);
}
function containerImpulsos(guild, banner) {
  const chatImp = canalPorNome(guild, /chat-impulsionadores/);
  const linhas = TEXTO_IMPULSOS.slice();
  linhas.push('-# Impulsos atuais: **' + (guild.premiumSubscriptionCount || 0) + '** • Nivel do servidor: **' + (guild.premiumTier || 0) + '**');
  return montarContainer('💎 Impulsione o Servidor de Live!', linhas,
    botoesCanais(guild, [['💎 Chat dos impulsionadores', chatImp, '💎']]),
    'GOLEM-CONTAINER:impulsos', COR.impulsos, null, banner);
}
function containerAnuncios(guild, banner) {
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
    'GOLEM-CONTAINER:anuncios', COR.anuncios, null, banner);
}
async function garantirImpulsos(guild) {
  return comTravaCriacao(() => garantirImpulsosInterno(guild));
}
async function garantirImpulsosInterno(guild) {
  const feito = [];
  await snapshotGuild(guild);
  let cargo = guild.roles.cache.find((r) => /impulsionador/.test(nomeLimpoCanal(r.name)));
  if (!cargo) {
    cargo = await guild.roles.create({ name: '💎 Impulsionador', color: 0xf47fff, hoist: true }).catch(() => null);
    if (cargo) feito.push('Cargo 💎 Impulsionador');
  }
  const catRecepcao = [...guild.channels.cache.values()].find((c) => c.type === 4 &&
    CATEGORIAS_V72[0].sinonimos.includes(nomeLimpoCanal(c.name)));
  let canalImpulsos = acharCanalGerenciado(guild, 'impulsos');
  if (!canalImpulsos) {
    canalImpulsos = await guild.channels.create({ name: '💎・impulsos', type: 0,
      topic: '💎 Beneficios de impulsionar o servidor.', parent: catRecepcao ? catRecepcao.id : undefined }).catch(() => null);
    if (canalImpulsos) feito.push('Canal 💎・impulsos');
  }
  let chatImp = acharCanalGerenciado(guild, 'chat-impulsionadores');
  if (!chatImp && cargo) {
    const overwrites = [{ id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: cargo.id, allow: [PermissionFlagsBits.ViewChannel] }];
    for (const nomeCargo of ['chefe', 'moderacao']) {
      const r = guild.roles.cache.find((x) => nomeLimpoCanal(x.name).includes(nomeCargo));
      if (r) overwrites.push({ id: r.id, allow: [PermissionFlagsBits.ViewChannel] });
    }
    chatImp = await guild.channels.create({ name: '💎・chat-impulsionadores', type: 0,
      topic: '💎 Chat exclusivo de quem impulsiona o servidor.',
      parent: catRecepcao ? catRecepcao.id : undefined, permissionOverwrites: overwrites }).catch(() => null);
    if (chatImp) { feito.push('Canal privado 💎・chat-impulsionadores'); registrarCanal('chat-impulsionadores', chatImp.id); }
  }
  if (canalImpulsos) registrarCanal('impulsos', canalImpulsos.id);
  if (chatImp && cargo) {
    // v75: garante privacidade mesmo se o canal ja existia publico.
    try {
      const cargos = [cargo.id];
      for (const nomeCargo of ['chefe', 'moderacao']) {
        const r = guild.roles.cache.find((x) => nomeLimpoCanal(x.name).includes(nomeCargo));
        if (r) cargos.push(r.id);
      }
      const plano = planoPermissoesPrivado('impulsionadores',
        { everyone: guild.roles.everyone.id, bot: client.user && client.user.id, cargos });
      await chatImp.permissionOverwrites.set(overwritesDoPlano(plano),
        'Chat dos impulsionadores: privado');
    } catch (e) { console.error('[IMPULSOS] privatizar chat:', e.message); }
  }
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
async function postarContainers(guild) {
  const feito = [];
  const { feito: feitoImp } = await garantirImpulsos(guild);
  feito.push(...feitoImp);
  const bannerBV = await garantirBanner('boas-vindas');
  const bannerRegras = await garantirBanner('regras');
  const bannerImp = await garantirBanner('impulsos');
  const bannerAn = await garantirBanner('anuncios');
  const regras = canalPorNome(guild, /regras|boas-vindas/);
  if (regras) {
    await limparContainersAntigos(regras, 'GOLEM-CONTAINER:regras');
    await limparContainersAntigos(regras, 'GOLEM-CONTAINER:boas-vindas');
    await enviarContainer(regras, containerBoasVindas(guild, bannerBV),
      embedSimples(COR.boasVindas, '👋 Bem-vindo(a) ao Servidor de Live!', 'GOLEM-CONTAINER:boas-vindas\nServidor oficial das lives do **Golem_Sinistro** 🎮'), bannerBV);
    const msg = await enviarContainer(regras, containerRegras(guild, bannerRegras),
      embedSimples(COR.regras, '📜 Regras do servidor', 'GOLEM-CONTAINER:regras\n' + REGRAS_SERVIDOR.join('\n')), bannerRegras);
    if (msg && msg.pin) await msg.pin().catch(() => {});
    feito.push('Containers de boas-vindas e regras em #' + regras.name);
  }
  const anuncios = canalPorNome(guild, /^anuncios$|anuncios/);
  if (anuncios) {
    await limparContainersAntigos(anuncios, 'GOLEM-CONTAINER:anuncios');
    await enviarContainer(anuncios, containerAnuncios(guild, bannerAn),
      embedSimples(COR.anuncios, '📣 Anuncios do Servidor de Live', 'GOLEM-CONTAINER:anuncios\nAvisos oficiais das lives do **Golem_Sinistro** 🎮'), bannerAn);
    feito.push('Container de anuncios em #' + anuncios.name);
  }
  const informacoes = canalPorNome(guild, /^informacoes$|informacoes/);
  if (informacoes) {
    await limparContainersAntigos(informacoes, 'GOLEM-CONTAINER:boas-vindas');
    await enviarContainer(informacoes, containerBoasVindas(guild, bannerBV),
      embedSimples(COR.boasVindas, '👋 Bem-vindo(a) ao Servidor de Live!', 'GOLEM-CONTAINER:boas-vindas\nServidor oficial das lives do **Golem_Sinistro** 🎮'), bannerBV);
    feito.push('Container de boas-vindas em #' + informacoes.name);
  }
  const impulsos = canalPorNome(guild, /impulsos/);
  if (impulsos) {
    await limparContainersAntigos(impulsos, 'GOLEM-CONTAINER:impulsos');
    await enviarContainer(impulsos, containerImpulsos(guild, bannerImp),
      embedSimples(COR.impulsos, '💎 Impulsione o Servidor de Live!', 'GOLEM-CONTAINER:impulsos\n' + TEXTO_IMPULSOS.join('\n')), bannerImp);
    feito.push('Container de impulsos em #' + impulsos.name);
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
  await garantirCargosBonitos(guild).catch(() => {});
  let membros;
  try { membros = await guild.members.fetch(); } catch (e) { membros = guild.members.cache; }
  for (const [id, dados] of Object.entries(xpDados)) {
    const membro = membros.get(id);
    if (membro && !membro.user.bot) await aplicarCargoNivel(membro, nivelDe(dados.xp)).catch(() => {});
  }
}
// Embelezar v73: nomes + topicos + cargos + containers com banner.
async function embelezarCanais(message) {
  const guild = message.guild;
  const mudados = [];
  const plano = planoOrganizacao([...guild.channels.cache.values()]);
  for (const item of plano) {
    const canal = guild.channels.cache.get(item.id);
    if (!canal || canal.name === item.nomeNovo) continue;
    try { await canal.setName(item.nomeNovo); mudados.push(item.nomeNovo); }
    catch (e) { console.error('[EMBELEZAR]', canal.name, e.message); }
  }
  for (const item of plano) {
    const canal = guild.channels.cache.get(item.id);
    if (!canal || canal.type !== 0) continue;
    const topico = topicoBonito(item.topico, canal.topic);
    if (topico) { try { await canal.setTopic(topico); mudados.push('Topico de #' + canal.name); } catch (e) {} }
  }
  mudados.push(...await garantirCargosBonitos(guild).catch(() => []));
  mudados.push(...await postarContainers(guild));
  await atualizarCanalStatus(guild, true).catch(() => {}); // v74: status da galera
  return mudados;
}
// Organizar v72: categorias na ordem do video (recepcao no topo, equipe
// por ultimo), canais nos lugares certos, nomes uniformes. Idempotente:
// rodar de novo nao empilha emoji nem renomeia a toa (rate limit!).
async function organizarServidor(message) {
  const guild = message.guild;
  const feito = [];
  // v75: primeiro limpa duplicados gerenciados e esconde o controle.
  feito.push(...await deduplicarGerenciados(guild).catch((e) => ['⚠️ Dedupe: ' + e.message]));
  const controle = acharCanalGerenciado(guild, 'golem-controle');
  if (controle) await privatizarCanalControle(guild, controle);
  await snapshotGuild(guild);
  const falhas = [];
  // 1) Categorias: reaproveita existente (sinonimo), cria faltante, ordena.
  const categorias = {};
  for (let i = 0; i < CATEGORIAS_V72.length; i++) {
    const def = CATEGORIAS_V72[i];
    let cat = [...guild.channels.cache.values()].find((c) => c.type === 4 &&
      def.sinonimos.includes(nomeLimpoCanal(c.name)));
    if (!cat) {
      await snapshotGuild(guild);
      cat = [...guild.channels.cache.values()].find((c) => c.type === 4 &&
        def.sinonimos.includes(nomeLimpoCanal(c.name)));
    }
    if (!cat) {
      cat = await guild.channels.create({ name: def.nome, type: 4 }).catch(() => null);
      if (cat) feito.push('Categoria ' + def.nome);
    }
    if (!cat) { falhas.push('categoria ' + def.nome); continue; }
    categorias[def.chave] = cat;
    try {
      if (cat.name !== def.nome) { await cat.setName(def.nome); feito.push('Categoria renomeada: ' + def.nome); }
      if (cat.position !== i) await cat.setPosition(i);
    } catch (e) { falhas.push(def.nome + ' (' + e.message + ')'); }
  }
  // 2) Cria canais que faltam (so os da lista; chat-impulsionadores e privado).
  await garantirImpulsos(guild).then((r) => feito.push(...r.feito)).catch(() => {});
  for (const slot of SLOTS_CANAIS_V72) {
    if (!slot.criar) continue;
    const existe = [...guild.channels.cache.values()].some((c) => c.type === 0 && slot.re.test(nomeLimpoCanal(c.name)));
    if (existe) continue;
    const cat = categorias[slot.cat];
    await snapshotGuild(guild); // v75: confere fresco antes de criar
    if ([...guild.channels.cache.values()].some((c) => c.type === 0 && slot.re.test(nomeLimpoCanal(c.name)))) continue;
    const novo = await guild.channels.create({ name: nomeBonitoCanal(slot.emoji, slot.criar), type: 0,
      topic: slot.topico, parent: cat ? cat.id : undefined }).catch(() => null);
    if (novo) { feito.push('Canal ' + novo.name); registrarCanal(slot.criar, novo.id); }
  }
  // 3) Move/renomeia/posiciona conforme o plano (sem tocar permissoes).
  const plano = planoOrganizacao([...guild.channels.cache.values()]);
  for (const item of plano) {
    const canal = guild.channels.cache.get(item.id);
    const cat = categorias[item.categoria];
    if (!canal || !cat) continue;
    try {
      if (canal.name !== item.nomeNovo) { await canal.setName(item.nomeNovo); feito.push('Renomeado: ' + item.nomeNovo); }
      if (canal.parentId !== cat.id) { await canal.setParent(cat.id, { lockPermissions: false }); feito.push(item.nomeNovo + ' -> ' + cat.name); }
      if (canal.position !== item.posicao) await canal.setPosition(item.posicao);
      const topicoNovo = canal.type === 0 ? topicoBonito(item.topico, canal.topic) : null;
      if (topicoNovo) { await canal.setTopic(topicoNovo); feito.push('Topico de ' + item.nomeNovo); }
    } catch (e) { falhas.push(canal.name + ' (' + e.message + ')'); }
  }
  // 4) Cargos bonitos (cor/destaque) + impulsionador + cargos de nivel.
  feito.push(...await garantirCargosBonitos(guild).catch(() => []));
  await sincronizarImpulsionadores(guild).catch(() => {});
  await sincronizarCargosNivel(guild).catch(() => {});
  await atualizarCanalStatus(guild, true).catch(() => {}); // v74: cria/atualiza #status-da-galera
  if (falhas.length) feito.push('⚠️ Nao consegui: ' + falhas.join(', ') + ' (permissao ou limite de renomeacao do Discord — tenta de novo daqui a pouco)');
  return feito;
}

// v74c: icone/banner/splash do servidor (usado pelo comando e pelo mestre).
async function aplicarIconeServidor(guild) {
  const foto = path.join(__dirname, 'golem-foto.png');
  if (!fs.existsSync(foto)) return ['⚠️ Nao achei a golem-foto.png na minha pasta'];
  const partes = [];
  try { await guild.setIcon(foto); partes.push('🖼️ Icone do servidor trocado'); }
  catch (e) { partes.push('⚠️ Icone nao deu: ' + e.message); }
  const bannerLocal = path.join(__dirname, 'banners', 'anuncios.png');
  const imagemBanner = fs.existsSync(bannerLocal) ? bannerLocal : foto;
  try { await guild.setBanner(imagemBanner); partes.push('🎨 Banner do servidor trocado'); }
  catch (e) { partes.push('ℹ️ Banner nao liberado (precisa de impulsos/nivel do servidor)'); }
  try { await guild.setSplash(imagemBanner); partes.push('✨ Splash do convite trocado'); }
  catch (e) { partes.push('ℹ️ Splash nao liberado (precisa de impulsos)'); }
  return partes;
}
// v74c: COMANDO MESTRE do Pedro — `organizar servidor` (e `embelezar`)
// aplica TUDO que a gente construiu, num comando so, passo a passo com
// progresso editado na mesma mensagem. Passo que falha nao para os outros.
async function organizarTudo(message, progresso) {
  const guild = message.guild;
  const passos = [];
  const definicoes = [
    ['Estrutura, canais, nomes e topicos', async () => {
      const feito = await organizarServidor(message);
      const avisos = feito.filter((f) => f.startsWith('⚠️'));
      return (feito.length - avisos.length) + ' ajuste(s)' + (avisos.length ? ' · ' + avisos.join(' ') : '');
    }],
    ['Cargos bonitos, de nivel e impulsionador', async () => {
      const mudados = await garantirCargosBonitos(guild);
      await sincronizarImpulsionadores(guild);
      await sincronizarCargosNivel(guild);
      return mudados.length ? mudados.join(', ') : 'ja estavam certos';
    }],
    ['Containers com banner (regras, boas-vindas, anuncios, impulsos)', async () => {
      const feitos = await postarContainers(guild);
      return feitos.length ? feitos.join(', ') : 'ja estavam postados';
    }],
    ['Contagem de membros', async () => { await atualizarContagemMembros(guild); return 'canal 👥 conferido'; }],
    ['Status da galera', async () => { await atualizarCanalStatus(guild, true); return 'canal 📡 atualizado'; }],
    ['Icone, banner e splash do servidor', async () => (await aplicarIconeServidor(guild)).join(' · ')],
  ];
  for (let i = 0; i < definicoes.length; i++) {
    const [nome, fn] = definicoes[i];
    if (progresso) await progresso.edit('🛠️ Organizando tudo (' + (i + 1) + '/' + definicoes.length + '): **' + nome + '**...' +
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

client.on('messageCreate', async (message) => {
  // v69: ignora TODAS as mensagens do proprio bot e qualquer coisa no
  // #golem-controle (heartbeat/estado nao geram XP, organizacao nem sync)
  if (message.author.id === client.user.id) {
    if (/pedir|musica/.test(normTxt(message.channel.name || ''))) {
      const anterior = ultimaMsgBot.get(message.channel.id);
      if (anterior && anterior.id !== message.id) anterior.delete().catch(() => {});
      ultimaMsgBot.set(message.channel.id, message);
    }
    return;
  }
  if (nomeLimpoCanal(message.channel.name || '') === 'golem-controle') return;
  if (message.author.bot || !message.guild) return;
  if (!instanciaAtiva) return; // v67: PC reserva nao processa nada
  try { registrarXp(message); } catch (e) {}

  // Organizacao automatica: download fora do canal de downloads vai pra la
  const nomeCanal = normTxt(message.channel.name || '');
  const ehPalworld = /(palworld|\bpals?\b|lamball|cattiva|chillet|lifmunk|foxparks|pengullet|depresso|daedream|rushoar|celaray|direhowl|gobfin|hangyu|mossanda|woolipop|caprity|melpaca|eikthyrdeer|nitewing|ribbuny|incineram|arsox|dumud|cawgnito|leezpunk|loupmoon|galeclaw|robinquill|gorirat|beegarde|elizabee|grintale|sweepa|chikipi|univolt|foxicle|pyrin|reindrix|rayhound|kitsun|dinossom|surfent|maraith|digtoise|tombat|lovander|flambelle|vanwyrm|bushi|beakon|ragnahawk|katress|wixen|verdash|sibelyx|elphidran|kelpsea|azurobe|cryolinx|blazehowl|relaxaurus|petallia|kingpaca|mammorest|wumpo|warsect|fenglope|felbat|quivern|blazamut|helzephyr|astegon|menasting|anubis|jormuntide|suzaku|grizzbolt|lyleen|orserk|shadowbeak|paladius|necromus|frostallion|jetragon|esfera pal)/i.test((message.content || '') + ' ' + [...message.attachments.values()].map((a) => a.name || '').join(' '));
  const ehDownload = !SO_PC && !ehPalworld && (message.attachments.size > 0 ||
    /(https?:\/\/\S+\.(zip|rar|7z|exe|msi|apk|iso|torrent)\b|mediafire|mega\.nz|drive\.google|dropbox|pixeldrain|gofile)/i.test(message.content) ||
    (/\bdownload\b/i.test(message.content) && /https?:\/\//.test(message.content)));
  if (ehDownload && !/dwonload|download/.test(nomeCanal)) {
    const destino = [...message.guild.channels.cache.values()].find((c) => c.type === 0 && /dwonload|download/.test(normTxt(c.name)));
    if (destino) {
      const anexos = [...message.attachments.values()].map((a) => a.url).join('\n');
      await destino.send('📥 Download de <@' + message.author.id + '> (movido do #' + message.channel.name + '):\n' + (message.content || '') + (anexos ? '\n' + anexos : '')).catch(() => {});
      await message.delete().catch(() => {});
      const aviso = await message.channel.send('<@' + message.author.id + '> movi seu download pro <#' + destino.id + '>, pra manter organizado. 📥').catch(() => null);
      if (aviso) setTimeout(() => aviso.delete().catch(() => {}), 15000);
      return;
    }
  }

  // Organizacao total: cada coisa no seu canal
  const textoNorm = normTxt(message.content || '');
  const acharCanal = (padrao) => [...message.guild.channels.cache.values()].find((c) => c.type === 0 && padrao.test(normTxt(c.name)));
  const moverPara = async (destino, rotulo) => {
    if (!destino || destino.id === message.channel.id) return false;
    const anexos = [...message.attachments.values()].map((a) => a.url).join('\n');
    await destino.send(rotulo + ' de <@' + message.author.id + '> (movido do #' + message.channel.name + '):\n' + (message.content || '') + (anexos ? '\n' + anexos : '')).catch(() => {});
    await message.delete().catch(() => {});
    const aviso = await message.channel.send('<@' + message.author.id + '> movi isso pro <#' + destino.id + '>, cada coisa no seu canal. 📌').catch(() => null);
    if (aviso) setTimeout(() => aviso.delete().catch(() => {}), 15000);
    return true;
  };
  if (!SO_PC && !/so-para-adm|so para adm/.test(nomeCanal)) {
    if (ehPalworld && await moverPara(acharCanal(/palworld/), '🐾 Palworld')) return;
    if (/(tiktok\.com|youtube\.com\/shorts|clips\.twitch|twitch\.tv\/\S+\/clip)/i.test(message.content) &&
        await moverPara(acharCanal(/corte/), '✂️ Corte de live')) return;
    if (/(store\.steampowered|epicgames\.com\/.*(free|gratis)|promocao|desconto de \d+%)/i.test(textoNorm) &&
        await moverPara(acharCanal(/promo/), '🎮 Promoção')) return;
    if (/(joga|jogar|queria ver|quero ver|faz live de|streama)/.test(textoNorm) && textoNorm.length > 12 &&
        !/pedir-musica|pedir musica/.test(nomeCanal) &&
        await moverPara(acharCanal(/conteudo|jogos-que/), '🎮 Sugestão de jogo')) return;
    // Link solto no pedir-musica (que nao e de musica) vai pro chat-geral
    if (/pedir-musica|pedir musica/.test(nomeCanal) && /https?:\/\//.test(message.content) &&
        !/(youtube\.com|youtu\.be|spotify\.com)/i.test(message.content) &&
        !/^(golem|!)?\s*(tocar|toca|adiciona|coloca|bota)/.test(textoNorm)) {
      console.log('[ORGANIZADOR] link solto no pedir-musica -> chat-geral');
      if (await moverPara(acharCanal(/chat-general|chat-geral/), '🔗')) return;
    }
    // Conversa solta no pedir-musica (sem ser comando) vai pro chat-geral
    if (/pedir-musica|pedir musica/.test(nomeCanal) &&
        !/^(golem|!)?\s*(tocar|toca|fila|pular|parar|pausar|continuar|adiciona|coloca|bota|tira|ver a|a lista|lista|playlist|promocoes|regras|entrar|sair|versao|atualizar|reiniciar|restart|meme|ranking|rank|nivel|automatico|autoplay|embelezar|expulsar|organizar|cortes|postar cortes|impulsos|boost|icone|duo|nitro|aniversario|sugerir|sugestao|status)/.test(textoNorm) &&
        !/(preferencia|toca agora|toca primeiro)/.test(textoNorm) &&
        message.content.trim().length > 0) {
      if (await moverPara(acharCanal(/chat-general|chat-geral/), '💬')) return;
    }
  }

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
  const rest = firstSpace === -1 ? '' : content.slice(firstSpace + 1).trim();
  const cmd = matchCommand(firstWord);
  const lower = content.toLowerCase();
  const session = sessions.get(message.guild.id);

  try {
    // Apagar as proprias mensagens quando pedirem:
    // "apaga isso", "apaga sua mensagem", "apaga suas ultimas 5 mensagens"
    const norm = content.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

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
    if (querPreferencia || querAdicionar) {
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
      if (!ehChefe(message)) return message.reply('Icone do servidor eu so troco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      return message.reply((await aplicarIconeServidor(message.guild)).join('\n'));
    }

    if (/(troca|trocar|muda|mudar|coloca|colocar|bota|botar).*(foto|perfil)|(foto|perfil).*(troca|trocar|muda|mudar)/.test(norm)) {
      if (!ehChefe(message)) return message.reply('Foto eu so troco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      try {
        await client.user.setAvatar(path.join(__dirname, 'golem-foto.png'));
        return message.reply('📸 Foto trocada, senhor. Agora eu tenho cara.');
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
      try {
        const versoes = fs.readdirSync(__dirname).filter((f) => /^index-v\d+\.txt$/.test(f))
          .sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
        if (versoes.length) fs.copyFileSync(path.join(__dirname, versoes[versoes.length - 1]), path.join(__dirname, 'index.js'));
      } catch (e) { console.error('[REINICIAR]', e.message); }
      const { spawn: spawnNovo } = require('child_process');
      const novo = spawnNovo(process.execPath, [path.join(__dirname, 'index.js')], { detached: true, stdio: 'ignore', cwd: __dirname, windowsHide: true });
      novo.unref();
      setTimeout(() => process.exit(0), 500);
      return;
    }

    if ((/organizar/.test(norm) && /servidor|discord|canais|tudo/.test(norm)) || (cmd === 'embelezar' && !rest)) {
      if (!ehChefe(message)) return message.reply('Organizar o servidor eu so faco se o Pedrao_PH ou o Golem_Sinistro pedir.');
      const status = await message.reply('🛠️ Organizando TUDO, senhor: estrutura, cargos, containers com banner, contagem, status da galera e icone. Segura ai...');
      const passos = await organizarTudo(message, status);
      const tudoOk = passos.every((p) => p.ok);
      return status.edit({ content: '', embeds: [embedSimples(tudoOk ? COR.ok : COR.aviso || COR.ok,
        '🏆 Servidor organizado (tudo num comando so)', resumirPassosOrganizar(passos))] });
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
        const data = await runYtDlpJson(['--flat-playlist', '--dump-single-json', '--no-warnings', 'ytsearch30:' + tema + ' best songs playlist']);
        const entries = (data.entries || []).filter((e) => e && e.id && !/(playlist|mix|greatest hits|compilation|full album|best songs|coletanea)/i.test(e.title || ''));
        if (!entries.length) return statusMsg.edit('Nao achei playlist de **' + tema + '**. Tenta outro nome.');
        const tracks = entries.slice(0, 30).map((e) => ({ title: e.title || 'Sem titulo', url: 'https://www.youtube.com/watch?v=' + e.id, pedidoPor: message.author.id, pedidoPorNome: message.author.username }));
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

    if (/^(ranking|rank|top|nivel|meu nivel)$/.test(norm.trim())) {
      const lista = Object.entries(xpDados).sort((a, b) => b[1].xp - a[1].xp).slice(0, 10);
      if (!lista.length) return message.reply('Ninguem tem XP ainda. Conversa ai que comeca a contar.');
      const linhas = lista.map(([, d], i) => '`' + (i + 1) + '.` **' + d.nome + '** — nivel ' + nivelDe(d.xp) + ' (' + d.xp + ' XP)');
      return message.reply({ embeds: [embedSimples(COR.promo, '🏆 Ranking do servidor', linhas.join('\n'))] });
    }

    const enqueteMatch = content.match(/^enquete[: ]+(.+)/i);
    if (enqueteMatch) {
      const opcoes = enqueteMatch[1].split('|').map((s) => s.trim()).filter(Boolean);
      if (opcoes.length < 2) return message.reply('Uso: `enquete Pergunta? | opcao 1 | opcao 2`');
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
    if (perguntaFila) {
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

    const statusMsg = await message.reply('Procurando...');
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
    s.queue.push(...tracks);
    if (!wasIdle) saveQueueState(message.guild.id);

    if (tracks.length === 1) {
      await statusMsg.edit(wasIdle
        ? { content: '', embeds: [embedSimples(COR.musica, '🎵 Entrando no canal ' + voiceChannel.name, 'Preparando **' + tracks[0].title + '**...')] }
        : { content: '', embeds: [embedMusica(tracks[0], '➕ Adicionado na fila (posicao ' + s.queue.length + ')')] });
    } else {
      await statusMsg.edit({ content: '', embeds: [embedSimples(COR.fila, '🎧 Playlist adicionada', '**' + tracks.length + ' musicas** entraram na fila.')] });
    }

    if (wasIdle) playNext(message.guild.id);
  } catch (err) {
    console.error('[ERRO]', err);
    message.reply('Deu um erro aqui: `' + err.message + '`').catch(() => {});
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
  await snapshotGuild(guild);
  let canal = acharCanalGerenciado(guild, 'status-da-galera');
  if (!canal) {
    const cat = [...guild.channels.cache.values()].find((c) => c.type === 4 &&
      CATEGORIAS_V72[1].sinonimos.includes(nomeLimpoCanal(c.name)));
    canal = await guild.channels.create({
      name: '📡・status-da-galera', type: 0,
      topic: '📡 Quem ta online, jogando o que, e quando foi a ultima vez de quem ta offline. Atualiza sozinho. ✨',
      parent: cat ? cat.id : undefined,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.SendMessages] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages] },
      ],
    }).catch((e) => { console.error('[STATUS] Nao criei #status-da-galera:', e.message); return null; });
    if (canal) { console.log('[STATUS] Canal #status-da-galera criado.'); registrarCanal('status-da-galera', canal.id); }
    return canal;
  }
  // Ja existe: garante somente-leitura pros membros (sem apagar o resto).
  try {
    const atual = canal.permissionOverwrites.cache.get(guild.roles.everyone.id);
    if (!atual || !atual.deny.has(PermissionFlagsBits.SendMessages)) {
      await canal.permissionOverwrites.edit(guild.roles.everyone.id,
        { SendMessages: false }, { reason: 'Status da galera: somente leitura' });
    }
  } catch (e) { console.error('[STATUS] permissao somente-leitura:', e.message); }
  return canal;
}
const msgStatusPorGuild = new Map();
const ultimoStatusEm = new Map();
const statusAgendado = new Map();
async function atualizarCanalStatus(guild, forcar) {
  if (!instanciaAtiva || !guild) return; // reserva nunca edita o canal
  const agora = Date.now();
  if (!forcar && agora - (ultimoStatusEm.get(guild.id) || 0) < 30000) return; // throttle 30s
  ultimoStatusEm.set(guild.id, agora);
  try {
    const canal = await garantirCanalStatus(guild);
    if (!canal) return;
    const linhas = linhasStatusGalera(guild);
    const container = montarContainer('📡 STATUS DA GALERA', linhas, [], 'GOLEM-STATUS', COR.status, null, null);
    const embed = embedSimples(COR.status, '📡 STATUS DA GALERA', 'GOLEM-STATUS\n' + linhas.join('\n').slice(0, 3800));
    let msg = msgStatusPorGuild.get(guild.id) || null;
    if (!msg) {
      const msgs = await canal.messages.fetch({ limit: 50 }).catch(() => null);
      if (msgs) msg = [...msgs.values()].find((m) => m.author.id === client.user.id &&
        ((m.content || '') + JSON.stringify(m.components || []) +
          (m.embeds || []).map((e) => (e.title || '') + (e.description || '')).join(' ')).includes('GOLEM-STATUS')) || null;
    }
    if (msg) {
      try {
        msg = await msg.edit({ content: '', embeds: [], components: [container], flags: MessageFlags.IsComponentsV2 });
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
  } catch (e) { console.error('[STATUS] atualizar canal:', e.message); }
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
    await atualizarCanalStatus(guild, true);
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
  const quando = new Date(promo.data).toLocaleDateString('pt-BR');
  const linhas = [
    'Parece que ta rolando **Nitro gratis**! 👀 Corre que promocao assim some rapido.',
    '📰 **' + promo.titulo.slice(0, 200) + '**' + (promo.fonte ? ' (' + promo.fonte + ', ' + quando + ')' : ' (' + quando + ')'),
    '1️⃣ Abre o link e confere as regras da promocao. 2️⃣ Resgata o Nitro na sua conta. 3️⃣ Com Nitro voce ganha **2 impulsos**: usa eles aqui no **Servidor de Live** 💎',
    '💎 Impulsionando voce ganha cargo **💎 Impulsionador**, **4x XP** e chat exclusivo. Manda `impulsos` pra ver tudo.',
    '-# Aviso automatico de noticia publica; confere no link se a promocao ainda ta valendo antes de qualquer coisa.',
  ];
  const embed = embedSimples(COR.nitro, '🎁 Nitro gratis na area?!', linhas.join('\n'));
  embed.setURL(promo.link);
  await enviarContainer(destino,
    montarContainer('🎁 Nitro gratis na area?!', linhas,
      [{ label: '📰 Ver a promocao', url: promo.link, emoji: '🎁' }],
      'GOLEM-CONTAINER:nitro', COR.nitro, null, banner),
    embed, banner, { content: '@here 🎁 **Nitro gratis?!**', allowedMentions: { parse: ['everyone'] } });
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
  const msg = await destino.send({ embeds: [embedSimples(COR.duo, '🎮 Procurando duo: ' + jogo, 'Montando o chamado...')] });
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

// --- v74b: contagem de membros (canal de voz travado) ---
const contagemEstado = new Map(); // guildId -> {ultimoRenameEm, timer}
async function atualizarContagemMembros(guild) {
  if (!guild || !instanciaAtiva) return;
  try {
    await snapshotGuild(guild);
    let canal = [...guild.channels.cache.values()]
      .filter((c) => c.type === 2 && ehCanalContagem(c.name))
      .sort((a, b) => (a.createdTimestamp || 0) - (b.createdTimestamp || 0))[0] || null;
    const total = guild.memberCount || 0;
    if (!canal) {
      const catRecepcao = [...guild.channels.cache.values()].find((c) => c.type === 4 &&
        CATEGORIAS_V72[0].sinonimos.includes(nomeLimpoCanal(c.name)));
      canal = await guild.channels.create({ name: nomeCanalContagem(total), type: 2,
        parent: catRecepcao ? catRecepcao.id : undefined,
        permissionOverwrites: [{ id: guild.roles.everyone.id,
          deny: [PermissionFlagsBits.Connect], allow: [PermissionFlagsBits.ViewChannel] }] }).catch(() => null);
      if (canal) {
        contagemEstado.set(guild.id, { ultimoRenameEm: Date.now(), timer: null });
        console.log('[CONTAGEM] Canal de contagem criado: ' + canal.name);
      }
      return;
    }
    const estado = contagemEstado.get(guild.id) || { ultimoRenameEm: 0, timer: null };
    const decisao = decidirRenomeContagem(
      { ultimoRenameEm: estado.ultimoRenameEm, nomeAtual: canal.name }, total, Date.now());
    if (decisao.acao === 'renomear') {
      estado.ultimoRenameEm = Date.now();
      contagemEstado.set(guild.id, estado);
      await canal.setName(decisao.nomeNovo).catch((e) => console.error('[CONTAGEM]', e.message));
    } else if (decisao.acao === 'agendar' && !estado.timer) {
      estado.timer = setTimeout(() => {
        estado.timer = null;
        if (instanciaAtiva) atualizarContagemMembros(guild).catch(() => {});
      }, decisao.esperaMs + 1000);
      contagemEstado.set(guild.id, estado);
      console.log('[CONTAGEM] Rename agrupado pra daqui a ' + Math.ceil(decisao.esperaMs / 1000) + 's (rate limit).');
    }
  } catch (e) { console.error('[CONTAGEM]', e.message); }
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
  await geral.send('<@' + userId + '>').catch(() => {});
  await enviarContainer(geral,
    montarContainer('🎂 Feliz aniversario!',
      ['Hoje e aniversario de <@' + userId + '>! 🎉🎈',
       'Parabens, muita saude, loot bom e live cheia pra voce! 🥳',
       '-# Quer o seu aqui tambem? Manda `aniversario DD/MM` que eu guardo.'],
      [], null, COR.aniversario, null, banner),
    embedSimples(COR.aniversario, '🎂 Feliz aniversario!', 'Hoje e aniversario de <@' + userId + '>! 🎉 Parabens!'),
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
    // Aniversario do servidor
    if (guild.createdAt && ehAniversarioHoje(
        { dia: guild.createdAt.getDate(), mes: guild.createdAt.getMonth() + 1 }, agora)) {
      const anos = agora.getFullYear() - guild.createdAt.getFullYear();
      const geral = canalPorNome(guild, /chat-general|chat-geral/);
      if (geral && anos > 0) {
        const banner = await garantirBanner('boas-vindas');
        await enviarContainer(geral,
          montarContainer('🎂 Aniversario do servidor!',
            ['Hoje o **Servidor de Live** faz **' + anos + ' ano(s)**! 🎉',
             'Obrigado a todo mundo que faz parte dessa bagunca boa. ❤️',
             '-# Membros: **' + (guild.memberCount || '?') + '**'],
            [], null, COR.aniversario, null, banner),
          embedSimples(COR.aniversario, '🎂 Aniversario do servidor!',
            'Hoje o **Servidor de Live** faz **' + anos + ' ano(s)**! 🎉 Obrigado a todo mundo!'),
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
  const msg = await destino.send({ embeds: [embedSimples(COR.sugestao, '💡 Sugestao', 'Montando...')] });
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
    atualizarContagemMembros(member.guild).catch(() => {});
    const novato = member.guild.roles.cache.find((r) => /novato/.test(normTxt(r.name)));
    if (novato) member.roles.add(novato).catch(() => {});
    const geral = canalPorNome(member.guild, /chat-general|chat-geral/);
    if (geral && configValue('BOAS_VINDAS') !== 'off') {
      const banner = await garantirBanner('boas-vindas');
      geral.send('<@' + member.id + '>').then(() => enviarContainer(geral,
        montarContainer('👋 Bem-vindo(a) ao Servidor de Live!',
          ['Salve, <@' + member.id + '>! 🎮 Voce e o membro numero **' + (member.guild.memberCount || '?') + '** da casa.',
           'Da uma lida nas `regras`, pede musica no canal de musica e fica de olho no canal de notificacao de live.',
           '-# Zoeira liberada, ofensa nao. Bora!'],
          botoesCanais(member.guild, [['📜 Regras', canalPorNome(member.guild, /regras|boas-vindas/), '📜'],
            ['💬 Chat', geral, '💬'], ['🎵 Pedir musica', canalPorNome(member.guild, /pedir-musica/), '🎵']]),
          null, COR.boasVindas, null, banner),
        embedSimples(COR.boasVindas, '👋 Bem-vindo(a) ao Servidor de Live!',
          'Salve, <@' + member.id + '>! 🎮\nDa uma lida nas `regras`, pede musica no canal de musica e fica de olho no canal de notificacao de live.\nZoeira liberada, ofensa nao. Bora!'),
        banner)).catch(() => {});
    }
    const log = canalPorNome(member.guild, /so-para-adm|so para adm/);
    if (log) log.send('📥 **' + member.user.username + '** entrou no servidor.').catch(() => {});
  });
  client.on('guildMemberRemove', async (member) => {
    if (!instanciaAtiva) return;
    atualizarContagemMembros(member.guild).catch(() => {});
    const log = canalPorNome(member.guild, /so-para-adm|so para adm/);
    if (log) log.send('📤 **' + member.user.username + '** saiu do servidor.').catch(() => {});
    // v73: despedida simples no chat (desliga com DESPEDIDA=off no bot-config.txt)
    if (configValue('DESPEDIDA') !== 'off' && !member.user.bot) {
      const geral = canalPorNome(member.guild, /chat-general|chat-geral/);
      if (geral) enviarContainer(geral,
        montarContainer('👋 Ate logo!',
          ['**' + member.user.username + '** saiu do servidor. A porta fica aberta pra voltar. 🚪',
           '-# Agora somos **' + (member.guild.memberCount || '?') + '** membros.'],
          [], null, COR.comunidade),
        embedSimples(COR.comunidade, '👋 Ate logo!', '**' + member.user.username + '** saiu do servidor. A porta fica aberta pra voltar.')).catch(() => {});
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
          await enviarContainer(destino,
            montarContainer('💎 Novo impulso no servidor!',
              ['<@' + depois.id + '> impulsionou o **Servidor de Live**! 🎉',
               'Ganhou o cargo **💎 Impulsionador**, **4x XP** e o chat exclusivo. Muito obrigado! ❤️',
               '-# Quer ajudar tambem? Manda `impulsos` pra ver os beneficios.'],
              [], null, COR.impulsos, null, banner),
            embedSimples(COR.impulsos, '💎 Novo impulso no servidor!', '<@' + depois.id + '> impulsionou o servidor! Ganhou cargo 💎 Impulsionador e 4x XP. Muito obrigado! ❤️'),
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
      log.send('🗑️ Mensagem apagada em #' + msg.channel.name + ' de **' + (msg.author ? msg.author.username : '?') + '**: ' + String(msg.content || '(sem texto)').slice(0, 300)).catch(() => {});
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
      if (aoVivo && !estavaAoVivo) {
        for (const guild of client.guilds.cache.values()) {
          const embedLive = embedSimples(0x9146ff, '🔴 Golem_Sinistro ta AO VIVO!',
            'Corre pra live: https://www.twitch.tv/golem_sinistro\nConvite do servidor: https://discord.gg/Ju4mTxDAFh');
          const canal = canalPorNome(guild, /notifica/);
          if (canal) canal.send({ embeds: [embedLive] }).catch(() => {});
          const anuncios = canalPorNome(guild, /anuncios/);
          if (anuncios) anuncios.send({ content: '@everyone 🔴 **LIVE COMECOU!**', embeds: [embedLive] }).catch(() => {});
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
      if (aoVivo && !estavaAoVivoTikTok) {
        for (const guild of client.guilds.cache.values()) {
          const embedLive = embedSimples(0x000000, '🔴 Golem_Sinistro ta AO VIVO no TikTok!',
            'Corre pra live: https://www.tiktok.com/@golem_sinistrotwitch/live\nConvite do servidor: https://discord.gg/Ju4mTxDAFh');
          const canal = canalPorNome(guild, /notifica/);
          if (canal) canal.send({ embeds: [embedLive] }).catch(() => {});
          const anuncios = canalPorNome(guild, /anuncios/);
          if (anuncios) anuncios.send({ content: '@everyone 🔴 **LIVE NO TIKTOK COMECOU!**', embeds: [embedLive] }).catch(() => {});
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
    await canal.send({ embeds: [embed] });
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

// Botoes embaixo do "Tocando agora": pausar/continuar, proxima, parar, fila
function botoesMusica(session) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mus_pausar').setLabel('Pausar').setEmoji('⏸️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mus_continuar').setLabel('Continuar').setEmoji('▶️').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('mus_pular').setLabel('Proxima').setEmoji('⏭️').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('mus_parar').setLabel('Parar').setEmoji('⏹️').setStyle(ButtonStyle.Danger),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mus_fila').setLabel('Fila — ver e escolher').setEmoji('📜').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('mus_auto').setLabel(session && session.autoplay === false ? 'Automatico: DESLIGADO' : 'Automatico: LIGADO').setEmoji('🤖').setStyle(session && session.autoplay === false ? ButtonStyle.Secondary : ButtonStyle.Primary),
    ),
  ];
}

function menuMusica() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('mus_menu')
      .setPlaceholder('☰ Menu do Golem — escolhe uma opcao')
      .addOptions(
        { label: 'Embaralhar a fila', value: 'embaralhar', emoji: '🔀', description: 'Mistura a ordem das proximas musicas' },
        { label: 'Limpar a fila', value: 'limpar', emoji: '🧹', description: 'Apaga as proximas, mantem a atual' },
        { label: 'Ver a playlist', value: 'playlist', emoji: '🎧', description: 'Mostra a escala e a lista completa' },
        { label: 'Ranking do servidor', value: 'ranking', emoji: '🏆', description: 'Quem tem mais XP' },
        { label: 'Regras do servidor', value: 'regras', emoji: '📜', description: 'As 12 regras e os castigos' },
        { label: 'Promocoes de jogos', value: 'promocoes', emoji: '🎮', description: 'Ofertas e jogos gratis de hoje' },
        { label: 'Ajuda / comandos', value: 'ajuda', emoji: '❓', description: 'O que da pra pedir pro Golem' },
      ),
  );
}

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

client.on('interactionCreate', async (interaction) => {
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
      : cmd === 'organizar' ? 'organizar servidor' : cmd;
    await interaction.deferReply().catch(() => {});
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
      session.player.stop();
      return interaction.reply({ content: '⭐ Tocando agora: **' + faixa.title + '**. A anterior volta como proxima.', ephemeral: true });
    }
    saveQueueState(interaction.guild.id);
    playNext(interaction.guild.id);
    return interaction.reply({ content: '⭐ Tocando: **' + faixa.title + '**', ephemeral: true });
  }
  if (interaction.isStringSelectMenu() && interaction.customId === 'mus_menu') {
    const escolha = interaction.values[0];
    const session = sessions.get(interaction.guild.id);
    const chefe = ehChefe({ guild: interaction.guild, author: interaction.user, member: interaction.member });
    try {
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
        return interaction.reply({ content: '🎵 **Musica:** `tocar <nome/link>`, `cola uma playlist de <artista>`, `ver a playlist`, `tira a numero X`, `da preferencia pra X`, `pular`, `pausar`, `parar`\n🎮 **Servidor:** `regras`, `ranking`, `promocoes`, `duo <jogo>`, `nitro`, `impulsos`, `aniversario DD/MM`, `sugerir <texto>`, `status` (quem ta online), `organizar servidor` (chefes: faz TUDO num comando so — estrutura, cargos, containers, contagem, status e icone), `enquete Pergunta? | opcao 1 | opcao 2`\n💬 **Conversa:** me chama pelo nome ou marca @Golem.\nSo quem pediu a musica pode pular/pausar/parar ela.', ephemeral: true });
      }
    } catch (e) { console.error('[MENU]', e.message); }
    return;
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
  const session = sessions.get(interaction.guild.id);
  const chefe = ehChefe({ guild: interaction.guild, author: interaction.user, member: interaction.member });
  const dono = !session || !session.current || !session.current.pedidoPor || session.current.pedidoPor === interaction.user.id || chefe;
  try {
    if (interaction.customId === 'mus_auto') {
      if (!session) return interaction.reply({ content: 'Nao tem sessao de musica agora.', ephemeral: true });
      session.autoplay = session.autoplay === false ? true : false;
      if (session.autoplay && !session.current && !session.queue.length) playNext(interaction.guild.id);
      return interaction.reply({ content: session.autoplay ? '🤖 Modo automatico **LIGADO**: acabou a fila de voces, eu busco musica no hype sozinho.' : '🤖 Modo automatico **DESLIGADO**: so toca o que voces pedirem.', ephemeral: true });
    }
    if (interaction.customId === 'mus_fila' || interaction.customId.startsWith('mus_pagina_')) {
      if (!session || !session.current) return interaction.reply({ content: 'Nao tem nada tocando.', ephemeral: true });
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
      const conteudo = '🎵 Tocando: **' + session.current.title + '**' + (fatia.length ? '\n👇 Clica na musica pra tocar agora:' : '\nFila vazia depois dessa.');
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
      if (session.current) { session.queue.splice(1, 0, session.current); saveQueueState(interaction.guild.id); session.player.stop(); }
      else { saveQueueState(interaction.guild.id); playNext(interaction.guild.id); }
      return interaction.reply({ content: '⭐ Tocando agora: **' + faixa.title + '**. A anterior volta como proxima.', ephemeral: true });
    }
    if (!session || !session.current) return interaction.reply({ content: 'Nao tem musica tocando.', ephemeral: true });
    if (!dono) return interaction.reply({ content: 'Essa musica foi pedida por **' + (session.current.pedidoPorNome || 'outra pessoa') + '**. So quem pediu mexe nos botoes.', ephemeral: true });
    if (interaction.customId === 'mus_pausar') { session.player.pause(); if (session.currentStart) { session.currentOffset = (session.currentOffset || 0) + (Date.now() - session.currentStart) / 1000; session.currentStart = null; } return interaction.reply({ content: '⏸️ Pausado.', ephemeral: true }); }
    if (interaction.customId === 'mus_continuar') { session.player.unpause(); session.currentStart = Date.now(); return interaction.reply({ content: '▶️ Continuando.', ephemeral: true }); }
    if (interaction.customId === 'mus_pular') { const t = session.current.title; session.player.stop(); return interaction.reply({ content: '⏭️ Pulando: **' + t + '**', ephemeral: true }); }
    if (interaction.customId === 'mus_parar') { destroySession(interaction.guild.id); return interaction.reply({ content: '⏹️ Parei tudo e sai do canal de voz.', ephemeral: true }); }
  } catch (e) { console.error('[BOTAO]', e.message); }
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
async function ultimoHeartbeat() {
  if (!canalControle) return null;
  try {
    const msgs = await canalControle.messages.fetch({ limit: 50 });
    for (const m of msgs.values()) {
      if (m.author.id !== client.user.id) continue;
      const hb = lerHeartbeat(m.content);
      if (hb) return { hb, msg: m };
    }
  } catch (e) { console.error('[REVEZAMENTO] Erro lendo heartbeat:', e.message); }
  return null;
}
async function baterHeartbeat() {
  if (!canalControle || !instanciaAtiva) return;
  try {
    if (msgHeartbeat) await msgHeartbeat.edit(textoHeartbeat());
    else msgHeartbeat = await canalControle.send(textoHeartbeat());
  } catch (e) {
    // mensagem apagada ou sem permissao: tenta postar de novo
    try { msgHeartbeat = await canalControle.send(textoHeartbeat()); }
    catch (e2) { console.error('[REVEZAMENTO] Heartbeat falhou:', e2.message); }
  }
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
  definirPresenca();
  await baixarEMesclarEstado(); // v68: pega XP/fila/etc do outro PC antes de operar
  console.log('[REVEZAMENTO] Assumi como principal (' + motivo + ').');
  await baterHeartbeat();
  if (canalControle && !jaAnunciouPrincipal) { jaAnunciouPrincipal = true; canalControle.send('✅ Golem v' + VERSAO_ATUAL + ' assumiu no PC **' + NOME_PC + '** (' + motivo + ').').catch(() => {}); }
  iniciarSyncEstado();
  try { reativarDuos(); } catch (e) {}
  try { agendarChecagemNitro(60 * 1000); } catch (e) {}
  try { for (const g of client.guilds.cache.values()) atualizarContagemMembros(g); } catch (e) {}
  try { setTimeout(() => { if (instanciaAtiva) verificarAniversarios(); }, 45 * 1000); } catch (e) {}
  try { iniciarStatusGalera(); } catch (e) {}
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
      if (hb && hb.pc !== NOME_PC && (!melhor || hb.versao > melhor.versao)) melhor = hb;
      const ms = String(m.content || '').match(/GOLEM-STATE pc=(\S+) versao=(\d+) atualizadoEm=(\d+)/);
      if (ms && ms[1] !== NOME_PC) {
        const est = { pc: ms[1], versao: parseInt(ms[2], 10), ts: parseInt(ms[3], 10) };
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
    try { iniciarStatusGalera(); } catch (e) {}
    return;
  }
  const ultimo = await ultimoHeartbeat();
  const sinal = await sinalVersaoOutroPC();
  const gate = decidirGateVersao(sinal, Date.now());
  const agora = Date.now();
  if (gate.acao === 'reserva-desatualizado') {
    instanciaAtiva = false; gateDesatualizado = true;
    atualizacaoPendente = Math.max(atualizacaoPendente, sinal.versao);
    definirPresenca();
    console.log('[REVEZAMENTO] PC ' + sinal.pc + ' ta na v' + sinal.versao + ' e eu na v' + VERSAO_ATUAL + ': desatualizado NAO vira principal. Reserva + atualizacao obrigatoria.');
    verificarAtualizacao(true);
  } else if (ultimo && ultimo.hb.pc !== NOME_PC && (agora - ultimo.hb.ts) < 60000) {
    instanciaAtiva = false;
    definirPresenca();
    console.log('[REVEZAMENTO] Heartbeat fresco do PC ' + ultimo.hb.pc + ' (v' + ultimo.hb.versao + '). Fico de reserva.');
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
        await baterHeartbeat();
        // v71: se outro PC mais novo apareceu, forca atualizacao (sem derrubar a musica no meio)
        const s2 = await sinalVersaoOutroPC();
        if (s2 && s2.versao > VERSAO_ATUAL && (Date.now() - s2.ts) < 60000) {
          atualizacaoPendente = Math.max(atualizacaoPendente, s2.versao);
          verificarAtualizacao(true);
        }
        return;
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
      promo: estado.promocoesUltimo, cortes: estado.cortesPostados, presenca: estado.presenca });
    const hash = require('crypto').createHash('sha1').update(hashBase).digest('hex');
    if (hash === ultimoHashEstado) { console.log('[SYNC] Estado igual ao ultimo publicado; nao republico.'); return; }
    const anexo = { attachment: Buffer.from(JSON.stringify(estado), 'utf8'), name: 'estado.json' };
    const texto = 'GOLEM-STATE pc=' + NOME_PC + ' versao=' + VERSAO_ATUAL + ' atualizadoEm=' + estado.atualizadoEm;
    const existente = await acharMsgEstado();
    // v69: reusa a mensagem via edit quando possivel (sem send+delete)
    if (existente) {
      try { msgEstado = await existente.edit({ content: texto, files: [anexo] }); }
      catch (e) { msgEstado = await canalControle.send({ content: texto, files: [anexo] }); existente.delete().catch(() => {}); }
    } else {
      msgEstado = await canalControle.send({ content: texto, files: [anexo] });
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
    console.log('[SYNC] Mescla pronta. Arquivos locais continuam como backup.');
  } catch (e) {
    console.error('[SYNC] Nao consegui baixar/mesclar estado (sigo com arquivos locais, nada apagado):', e.message);
  }
}

// --- Atualizacao OBRIGATORIA (v71, ordem do Pedro): achou versao nova,
// baixa, valida, substitui e reinicia sozinho. Sem Sim/Nao: versao velha
// rodando junto = conflito. Aviso no PC e so informativo, nao trava nada.
function validarCodigoAtualizacao(codigo, versaoAlvo) {
  if (!codigo || codigo.length <= 10000) return { ok: false, motivo: 'arquivo pequeno demais (' + (codigo ? codigo.length : 0) + ' bytes)' };
  const m = String(codigo).match(/const VERSAO_ATUAL = (\d+);/);
  if (!m) return { ok: false, motivo: 'sem marcador VERSAO_ATUAL' };
  if (parseInt(m[1], 10) !== Number(versaoAlvo)) return { ok: false, motivo: 'VERSAO_ATUAL do arquivo (v' + m[1] + ') != manifesto (v' + versaoAlvo + ')' };
  return { ok: true };
}
function proximoBackoffMs(falhas) { // 5min, 15min, 1h, 1h...
  const tabela = [5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000];
  return tabela[Math.min(Math.max(falhas, 1) - 1, tabela.length - 1)];
}
function agendarRetryAtualizacao() {
  if (timerRetryAtualizacao) return;
  const espera = proximoBackoffMs(falhasAtualizacao);
  console.log('[ATUALIZACAO] Nova tentativa em ' + Math.round(espera / 60000) + 'min (falha ' + falhasAtualizacao + ').');
  timerRetryAtualizacao = setTimeout(() => { timerRetryAtualizacao = null; verificarAtualizacao(true); }, espera);
  if (timerRetryAtualizacao.unref) timerRetryAtualizacao.unref();
}
async function verificarAtualizacao(forcar) {
  if (checandoAtualizacao) return atualizacaoPendente > VERSAO_ATUAL;
  // v71: em backoff, gate/vigia nao martelam o manifesto (so comando manual fura)
  if (timerRetryAtualizacao && forcar !== 'manual') return atualizacaoPendente > VERSAO_ATUAL;
  if (forcar === true && ultimaChecagemAtualizacao && Date.now() - ultimaChecagemAtualizacao < 60000) return atualizacaoPendente > VERSAO_ATUAL;
  // v71: checagem periodica a cada 30min; forcar (comando/gate) passa,
  // mas o anti-loop de tentativas e o backoff seguram repeticao.
  if (!forcar && ultimaChecagemAtualizacao && Date.now() - ultimaChecagemAtualizacao < 30 * 60 * 1000) return false;
  ultimaChecagemAtualizacao = Date.now();
  checandoAtualizacao = true;
  try {
    const r = await fetch(URL_ATUALIZACAO, { headers: { 'Cache-Control': 'no-cache' } });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' no manifesto');
    const man = await r.json();
    const nova = parseInt(man.versao, 10);
    if (!nova || nova <= VERSAO_ATUAL || !man.url) {
      falhasAtualizacao = 0;
      console.log('[ATUALIZACAO] Ja estou na v' + VERSAO_ATUAL + ' (manifesto: v' + (man.versao || '?') + ').');
      return false;
    }
    atualizacaoPendente = Math.max(atualizacaoPendente, nova);
    console.log('[ATUALIZACAO] Versao nova OBRIGATORIA: v' + nova + ' (atual v' + VERSAO_ATUAL + '). ' + (man.notas || ''));
    if ((tentativasAtualizacao[nova] || 0) >= 3) {
      console.error('[ATUALIZACAO] Anti-loop: ja tentei atualizar pra v' + nova + ' 3x neste processo. Paro de tentar ate reiniciar na mao.');
      return true;
    }
    if (atualizacaoAvisada !== nova) {
      atualizacaoAvisada = nova;
      for (const guild of client.guilds.cache.values()) {
        const canal = canalControle || canalPorNome(guild, /so-para-adm|so para adm/) || canalPorNome(guild, /anuncios/);
        if (canal) {
          canal.send('⬆️ **Atualizando o Golem pra v' + nova + '** (esse PC, ' + NOME_PC + ', tava na v' + VERSAO_ATUAL + '). Atualizacao obrigatoria pra nao dar conflito de versao — ja volto.' + (man.notas ? ' ' + man.notas : '')).catch(() => {});
          break;
        }
      }
      avisarAtualizando(nova);
    }
    tentativasAtualizacao[nova] = (tentativasAtualizacao[nova] || 0) + 1;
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
  // Popup informativo, NAO bloqueante: processo separado, sem esperar clique.
  if (process.platform !== 'win32') return;
  try {
    const texto = ('Atualizando o Golem pra v' + nova + '... ele reinicia sozinho em segundos.').replace(/'/g, "''");
    const ps = "Add-Type -AssemblyName System.Windows.Forms; " +
      "[System.Windows.Forms.MessageBox]::Show('" + texto + "', 'Golem - atualizacao obrigatoria', 'OK', 'Information') | Out-Null";
    const p = spawn('powershell', ['-NoProfile', '-Command', ps], { detached: true, stdio: 'ignore', windowsHide: false });
    p.unref();
  } catch (e) {}
}
async function aplicarAtualizacao(man) {
  console.log('[ATUALIZACAO] Baixando v' + man.versao + ' de ' + man.url);
  const r = await fetch(man.url);
  if (!r.ok) throw new Error('HTTP ' + r.status + ' baixando o codigo');
  const codigo = await r.text();
  const v = validarCodigoAtualizacao(codigo, man.versao);
  if (!v.ok) throw new Error('codigo baixado rejeitado (anti-loop, nao reinicio): ' + v.motivo);
  const atual = path.join(__dirname, 'index.js');
  if (fs.existsSync(atual)) fs.copyFileSync(atual, path.join(__dirname, 'index-anterior.js'));
  // Grava tambem index-v<N>.txt: o lancador/reiniciar pega a maior versao,
  // entao sem isso ele voltaria pra versao velha (downgrade).
  fs.writeFileSync(path.join(__dirname, 'index-v' + man.versao + '.txt'), codigo);
  fs.writeFileSync(path.join(__dirname, 'index-novo.js'), codigo);
  fs.renameSync(path.join(__dirname, 'index-novo.js'), atual);
  console.log('[ATUALIZACAO] Atualizado pra v' + man.versao + '. Reiniciando...');
  const novo = spawn(process.execPath, [atual], { detached: true, stdio: 'ignore', cwd: __dirname, windowsHide: true });
  novo.unref();
  setTimeout(() => process.exit(0), 500);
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
loginComFallbackPresenca().catch((err) => {
  console.error('[ERRO LOGIN] Nao foi possivel autenticar o bot:', err.message);
  process.exit(1);
});
