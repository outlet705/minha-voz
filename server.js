// Servidor sem dependências próprias. Precisa de Node 18 ou mais novo.
// A voz gratuita (Edge neural) vem do pacote msedge-tts, instalado sozinho na partida.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { exec } = require("child_process");

const PORT = process.env.PORT || 3000;
const limpa = (v) => (v && !/^COLOQUE/i.test(v) ? v : "");
const API_KEY = limpa(process.env.ELEVENLABS_API_KEY);
const VOICE_ID = limpa(process.env.VOICE_ID);
const MINHA_ATIVA = !!(API_KEY && VOICE_ID); // sua voz clonada no ElevenLabs
const PASSWORD = process.env.SITE_PASSWORD || "";
const MODEL = process.env.MODEL_ID || "eleven_multilingual_v2";
const BASE = process.env.ELEVENLABS_BASE || "https://api.elevenlabs.io";
const MAX_CHUNK = 5000;

// Vozes extras do ElevenLabs, opcional. Formato: ELEVEN_VOICES="Nando=idAAA;Bruno=idBBB"
const ELEVEN_EXTRAS = {};
if (API_KEY && process.env.ELEVEN_VOICES) {
  for (const par of process.env.ELEVEN_VOICES.split(";")) {
    const [nome, id] = par.split("=").map((s) => (s || "").trim());
    if (nome && id) ELEVEN_EXTRAS["eleven:" + nome.toLowerCase().replace(/[^a-z0-9]+/g, "-")] = { label: "ElevenLabs · " + nome, id };
  }
}

// Vozes gratuitas da Microsoft, todas em inglês. Cada "base" é uma voz diferente de verdade;
// os presets mudam só tom (pitch) e velocidade (rate) em cima dela.
const EDGE_BASE = {
  christopher: "en-US-ChristopherNeural", guy: "en-US-GuyNeural", eric: "en-US-EricNeural", roger: "en-US-RogerNeural",
  steffan: "en-US-SteffanNeural", brian: "en-US-BrianNeural", william: "en-AU-WilliamMultilingualNeural",
  ryan: "en-GB-OliverNeural", thomas: "en-IE-ConnorNeural",
  jenny: "en-US-JennyNeural", aria: "en-US-AriaNeural", michelle: "en-US-MichelleNeural", ana: "en-US-AnaNeural",
  libby: "en-GB-HollieNeural", sonia: "en-IE-EmilyNeural",
};
// Reserva quando uma voz falha (a Microsoft às vezes derruba uma voz específica).
const FALLBACK = {
  christopher: "guy", guy: "christopher", eric: "guy", roger: "christopher", steffan: "guy", brian: "guy", william: "guy",
  ryan: "christopher", thomas: "christopher",
  jenny: "aria", aria: "jenny", michelle: "jenny", ana: "jenny", libby: "jenny", sonia: "jenny",
};
// Vozes que falharam há pouco: pula direto para a reserva.
const vozRuim = {};
const RUIM_MS = 5 * 60 * 1000;
const H = "Vozes masculinas (inglês)";
const M = "Vozes femininas e infantil (inglês)";
const PRESETS = [
  { key: "narrador", label: "Christopher · narrador grave", group: H, base: "christopher", pitch: -3, rate: -8 },
  { key: "christopher", label: "Christopher · normal", group: H, base: "christopher", pitch: 0, rate: 0 },
  { key: "guy", label: "Guy · normal", group: H, base: "guy", pitch: 0, rate: 0 },
  { key: "guy-jovem", label: "Guy · jovem e animado", group: H, base: "guy", pitch: 4, rate: 5 },
  { key: "eric-nervoso", label: "Eric · agudo e nervoso", group: H, base: "eric", pitch: 6, rate: 9 },
  { key: "brian", label: "Brian · normal", group: H, base: "brian", pitch: 0, rate: 0 },
  { key: "william-debochado", label: "William · australiano, debochado e lento", group: H, base: "william", pitch: -3, rate: -8 },
  { key: "roger-rouco", label: "Roger · muito grave e rouco", group: H, base: "roger", pitch: -10, rate: -10 },
  { key: "thomas-serio", label: "Connor · irlandês, sério e formal", group: H, base: "thomas", pitch: -5, rate: -3 },
  { key: "ryan-idoso", label: "Oliver · britânico, idoso e calmo", group: H, base: "ryan", pitch: -6, rate: -14 },
  { key: "ryan-calmo", label: "Oliver · britânico, calmo e calculista", group: H, base: "ryan", pitch: -3, rate: -6 },
  { key: "steffan-viajante", label: "Steffan · viajante cansado e rústico", group: H, base: "steffan", pitch: -7, rate: -7 },
  { key: "jenny", label: "Jenny · normal", group: M, base: "jenny", pitch: 0, rate: 0 },
  { key: "jenny-cansada", label: "Jenny · adulta e cansada", group: M, base: "jenny", pitch: -4, rate: -8 },
  { key: "aria-fofoca", label: "Aria · aguda, rápida e fofoqueira", group: M, base: "aria", pitch: 6, rate: 11 },
  { key: "libby-vendedora", label: "Hollie · britânica, vendedora animada e simpática", group: M, base: "libby", pitch: 2, rate: 7 },
  { key: "michelle", label: "Michelle · normal", group: M, base: "michelle", pitch: 0, rate: 0 },
  { key: "sonia", label: "Emily · irlandesa, elegante", group: M, base: "sonia", pitch: 0, rate: 0 },
  { key: "ana-infantil", label: "Ana · criança", group: M, base: "ana", pitch: 0, rate: 0 },
];
const PRESET_BY_KEY = Object.fromEntries(PRESETS.map((p) => [p.key, p]));

function listaDeVozes() {
  const out = [];
  if (MINHA_ATIVA) out.push({ key: "minha", label: "Minha voz (clonada)", group: "Sua voz" });
  for (const [key, v] of Object.entries(ELEVEN_EXTRAS)) out.push({ key, label: v.label, group: "ElevenLabs" });
  for (const p of PRESETS) out.push({ key: p.key, label: p.label, group: p.group });
  return out;
}

// Descobre qual voz usar a partir da chave pedida pela página.
function resolveVoz(key) {
  if (key === "minha" && MINHA_ATIVA) return { tipo: "eleven", id: VOICE_ID };
  if (ELEVEN_EXTRAS[key]) return { tipo: "eleven", id: ELEVEN_EXTRAS[key].id };
  if (PRESET_BY_KEY[key]) return { tipo: "edge", preset: PRESET_BY_KEY[key] };
  if (!key && MINHA_ATIVA) return { tipo: "eleven", id: VOICE_ID };
  return { tipo: "edge", preset: PRESET_BY_KEY[key === "minha" ? "narrador" : "guy"] };
}

const page = fs.readFileSync(path.join(__dirname, "public", "index.html"));

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 50_000) { reject(new Error("grande")); req.destroy(); return; }
      parts.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });
}

const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
const num = (v, min, max) => Math.max(min, Math.min(max, Math.round(Number(v) || 0)));
const pct = (n) => (n >= 0 ? "+" : "") + n + "%";

// Instala a biblioteca da voz gratuita já na partida, sem travar o servidor.
let edgeLib = null;
const edgeReady = new Promise((resolve) => {
  try { edgeLib = require("msedge-tts"); return resolve(); } catch (e) { /* instala abaixo */ }
  exec("npm install --no-audit --no-fund msedge-tts@2.1.1", { cwd: __dirname }, (err) => {
    if (err) console.error("Falha ao instalar msedge-tts:", err.message);
    try { edgeLib = require("msedge-tts"); } catch (e) { console.error("msedge-tts indisponível:", e.message); }
    resolve();
  });
});

async function umaTentativaEdge(nomeVoz, texto, opcoes) {
  const { MsEdgeTTS, OUTPUT_FORMAT } = edgeLib;
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(nomeVoz, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    const r = opcoes ? tts.toStream(texto, opcoes) : tts.toStream(texto);
    const stream = r.audioStream || r;
    const partes = [];
    await Promise.race([
      new Promise((ok, erro) => {
        stream.on("data", (c) => partes.push(c));
        stream.on("end", ok);
        stream.on("close", ok);
        stream.on("error", erro);
      }),
      espera(40000).then(() => { throw new Error("tempo esgotado"); }),
    ]);
    const audio = Buffer.concat(partes);
    if (!audio.length) throw new Error("áudio vazio");
    return audio;
  } finally {
    try { tts.close && tts.close(); } catch (e) { /* ignora */ }
  }
}

async function callEdge(text, preset, mods) {
  await edgeReady;
  if (!edgeLib) return { ok: false, status: 500, detail: "biblioteca de voz não instalada" };
  const texto = text.replace(/&/g, " e ").replace(/[<>]/g, " ");
  const pitch = num(preset.pitch + mods.pitch, -45, 45);
  const rate = num(preset.rate + mods.rate, -45, 45);
  const volume = num(mods.volume, -60, 30);
  const comTom = pitch || rate || volume
    ? { pitch: pct(pitch), rate: pct(rate), ...(volume ? { volume: pct(volume) } : {}) }
    : null;
  let bases = [preset.base];
  if (FALLBACK[preset.base]) bases.push(FALLBACK[preset.base]);
  const sadia = bases.filter((b) => !(vozRuim[b] && Date.now() - vozRuim[b] < RUIM_MS));
  if (sadia.length) bases = sadia;
  let ultimoErro = "";
  for (let k = 0; k < bases.length; k++) {
    const nome = EDGE_BASE[bases[k]];
    const ultima = k === bases.length - 1;
    // com reserva disponível, desiste mais cedo da voz principal
    const planos = comTom ? (ultima ? [comTom, comTom, null] : [comTom, null]) : (ultima ? [null, null] : [null]);
    for (const opcoes of planos) {
      try {
        const audio = await umaTentativaEdge(nome, texto, opcoes);
        delete vozRuim[bases[k]];
        return { ok: true, audio };
      } catch (e) {
        ultimoErro = e.message;
        console.error(`edge falhou (${nome}${opcoes ? " com ajuste" : ""}): ${e.message}`);
        await espera(500);
      }
    }
    vozRuim[bases[k]] = Date.now();
  }
  return { ok: false, status: 500, detail: ultimoErro };
}

// Voz mais natural: lê frase por frase, cada uma com entonação própria
// (pergunta sobe o tom, exclamação acelera, reticências desaceleram) e uma
// variação pequena e repetível, para a fala não soar monótona nem "de robô".
function fraseAFrase(texto) {
  const frases = (texto.match(/[^.!?…]+(?:\.\.\.|[.!?…])*\s*/g) || [texto]).map((f) => f.trim()).filter(Boolean);
  const grupos = [];
  for (const f of frases) {
    const ult = grupos[grupos.length - 1];
    if (ult && (ult.length < 28 || f.length < 18) && ult.length + f.length < 220) grupos[grupos.length - 1] = ult + " " + f;
    else grupos.push(f);
  }
  return grupos.slice(0, 12).length === grupos.length ? grupos : [texto];
}
function entonacao(frase, i) {
  const fim = frase.trim().slice(-3);
  let p = 0, r = 0;
  if (/\?$/.test(fim)) { p += 4; }
  else if (/!$/.test(fim)) { p += 2; r += 5; }
  else if (/(\.\.\.|…)$/.test(fim)) { p -= 3; r -= 8; }
  const v = [0, 1.5, -1, 2, -1.5, 1][i % 6];
  return { dp: p + v, dr: r + (i % 2 ? 1.5 : -1) };
}
async function callEdgeNatural(texto, preset, mods) {
  const partes = fraseAFrase(texto);
  if (partes.length < 2) return callEdge(texto, preset, mods);
  const audios = [];
  for (let i = 0; i < partes.length; i++) {
    const e = entonacao(partes[i], i);
    const r = await callEdge(partes[i], preset, { ...mods, pitch: mods.pitch + Math.round(e.dp), rate: mods.rate + Math.round(e.dr) });
    if (!r.ok) return callEdge(texto, preset, mods); // plano B: tudo de uma vez
    audios.push(r.audio);
  }
  return { ok: true, audio: Buffer.concat(audios) };
}

async function callEleven(payload, voiceId) {
  const url = `${BASE}/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`;
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "xi-api-key": API_KEY, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify(payload),
    });
    if (r.ok) return { ok: true, audio: Buffer.from(await r.arrayBuffer()) };
    if ((r.status === 429 || r.status >= 500) && tentativa < 3) {
      await espera(1500 * tentativa);
      continue;
    }
    return { ok: false, status: r.status, detail: (await r.text()).slice(0, 400) };
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/?"))) {
      return send(res, 200, page, "text/html; charset=utf-8");
    }
    if (req.method === "GET" && req.url === "/api/config") {
      return send(res, 200, { needsPassword: !!PASSWORD, configured: true, minhaVoz: MINHA_ATIVA });
    }
    if (req.method === "GET" && req.url === "/api/voices") {
      return send(res, 200, { voices: listaDeVozes() });
    }
    if (req.method === "POST" && req.url === "/api/tts") {
      if (PASSWORD && req.headers["x-password"] !== PASSWORD) {
        return send(res, 401, { error: "Senha incorreta." });
      }
      const body = JSON.parse(await readBody(req));
      const text = String(body.text || "").trim();
      if (!text) return send(res, 400, { error: "Texto vazio." });
      if (text.length > MAX_CHUNK) return send(res, 400, { error: "Pedaço de texto grande demais." });
      const voz = resolveVoz(String(body.voice || ""));
      const mods = { rate: num(body.rate, -40, 40), pitch: num(body.pitch, -40, 40), volume: num(body.volume, -60, 30) };
      let out;
      if (voz.tipo === "eleven") {
        const payload = { text, model_id: MODEL };
        if (body.previous_text) payload.previous_text = String(body.previous_text).slice(-1000);
        if (body.next_text) payload.next_text = String(body.next_text).slice(0, 1000);
        out = await callEleven(payload, voz.id);
      } else {
        out = await callEdgeNatural(text, voz.preset, mods);
      }
      if (!out.ok) {
        const msg = out.status === 401 ? "Chave do ElevenLabs inválida."
          : out.status === 402 || out.status === 429 ? "Cota do ElevenLabs acabou ou muitas requisições. Tente de novo ou confira seu plano."
          : `Erro ao gerar a voz (${out.status}): ${out.detail}`;
        return send(res, 502, { error: msg });
      }
      return send(res, 200, out.audio, "audio/mpeg");
    }
    send(res, 404, { error: "Não encontrado." });
  } catch (e) {
    send(res, 500, { error: "Erro no servidor: " + e.message });
  }
});

server.listen(PORT, () => console.log("Rodando na porta " + PORT));

// Confere no log se todas as vozes configuradas existem no serviço.
(async () => {
  try {
    await edgeReady;
    if (!edgeLib) return;
    const lista = await new edgeLib.MsEdgeTTS().getVoices();
    const nomes = new Set(lista.map((v) => v.ShortName || v.Name));
    const faltam = Object.entries(EDGE_BASE).filter(([, n]) => !nomes.has(n)).map(([k, n]) => n);
    console.log("ING:", lista.filter((v) => /^en-(GB|AU|IE|US)/.test(v.ShortName || v.Name)).map((v) => `${v.ShortName || v.Name}|${v.Gender}`).join(" "));
    console.log(faltam.length ? "VOZES AUSENTES: " + faltam.join(", ") : "Todas as vozes existem (" + Object.keys(EDGE_BASE).length + ")");
  } catch (e) { console.log("conferência de vozes falhou:", e && e.message); }
})();
