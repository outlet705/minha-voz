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

// Vozes gratuitas. Só existe um homem em português do Brasil (Antônio), então os
// outros "homens" são o mesmo Antônio com tom (pitch) e velocidade (rate) diferentes.
const EDGE_BASE = {
  antonio: "pt-BR-AntonioNeural",
  francisca: "pt-BR-FranciscaNeural",
  thalita: "pt-BR-ThalitaMultilingualNeural",
  duarte: "pt-PT-DuarteNeural",
  raquel: "pt-PT-RaquelNeural",
};
const FALLBACK = { thalita: "francisca", duarte: "antonio", raquel: "francisca" };
const BR = "Vozes do Brasil";
const PT = "Portugal";
const PRESETS = [
  { key: "narrador", label: "Antônio · narrador de suspense", group: BR, base: "antonio", pitch: -4, rate: -8 },
  { key: "antonio", label: "Antônio · normal", group: BR, base: "antonio", pitch: 0, rate: 0 },
  { key: "antonio-jovem", label: "Antônio · jovem", group: BR, base: "antonio", pitch: 5, rate: 4 },
  { key: "antonio-nervoso", label: "Antônio · agudo e nervoso", group: BR, base: "antonio", pitch: 11, rate: 9 },
  { key: "antonio-serio", label: "Antônio · sério e formal", group: BR, base: "antonio", pitch: -9, rate: -3 },
  { key: "antonio-debochado", label: "Antônio · grave e debochado (lento)", group: BR, base: "antonio", pitch: -9, rate: -10 },
  { key: "antonio-rouco", label: "Antônio · muito grave e rouco (lento)", group: BR, base: "antonio", pitch: -17, rate: -14 },
  { key: "antonio-idoso", label: "Antônio · idoso e calmo", group: BR, base: "antonio", pitch: -4, rate: -16 },
  { key: "antonio-viajante", label: "Antônio · viajante cansado e rústico", group: BR, base: "antonio", pitch: -11, rate: -7 },
  { key: "francisca", label: "Francisca · normal", group: BR, base: "francisca", pitch: 0, rate: 0 },
  { key: "francisca-cansada", label: "Francisca · adulta e cansada", group: BR, base: "francisca", pitch: -5, rate: -8 },
  { key: "francisca-fofoca", label: "Francisca · aguda e rápida", group: BR, base: "francisca", pitch: 8, rate: 12 },
  { key: "thalita", label: "Thalita · normal", group: BR, base: "thalita", pitch: 0, rate: 0 },
  { key: "thalita-vendedora", label: "Thalita · vendedora animada e simpática", group: BR, base: "thalita", pitch: 3, rate: 7 },
  { key: "thalita-infantil", label: "Thalita · infantil", group: BR, base: "thalita", pitch: 19, rate: 4 },
  { key: "duarte", label: "Duarte · homem (sotaque de Portugal)", group: PT, base: "duarte", pitch: 0, rate: 0 },
  { key: "duarte-calmo", label: "Duarte · calmo e calculista (Portugal)", group: PT, base: "duarte", pitch: -5, rate: -7 },
  { key: "raquel", label: "Raquel · mulher (sotaque de Portugal)", group: PT, base: "raquel", pitch: 0, rate: 0 },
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
  return { tipo: "edge", preset: PRESET_BY_KEY[key === "minha" ? "narrador" : "antonio"] };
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
  const nomes = [EDGE_BASE[preset.base]];
  if (FALLBACK[preset.base]) nomes.push(EDGE_BASE[FALLBACK[preset.base]]);
  let ultimoErro = "";
  for (const nome of nomes) {
    // duas tentativas com ajuste de tom/velocidade e uma sem, caso a biblioteca recuse o ajuste
    const planos = comTom ? [comTom, comTom, null] : [null, null];
    for (const opcoes of planos) {
      try {
        return { ok: true, audio: await umaTentativaEdge(nome, texto, opcoes) };
      } catch (e) {
        ultimoErro = e.message;
        console.error(`edge falhou (${nome}${opcoes ? " com ajuste" : ""}): ${e.message}`);
        await espera(700);
      }
    }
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

// ---- Autoteste de diagnóstico (só escreve no log; não afeta o site) ----
(async () => {
  try {
    await edgeReady;
    if (!edgeLib) return console.log("SELFTEST sem biblioteca");
    const { MsEdgeTTS, OUTPUT_FORMAT } = edgeLib;
    let ver = "?"; try { ver = require("msedge-tts/package.json").version; } catch (e) {}
    console.log(`SELFTEST node=${process.version} msedge-tts=${ver} formatos=${Object.keys(OUTPUT_FORMAT).filter((k) => /MP3/.test(k)).join(",")}`);
    try {
      const t = new MsEdgeTTS(); const vs = await t.getVoices();
      console.log("SELFTEST getVoices ok:", vs.length);
    } catch (e) { console.log("SELFTEST getVoices erro:", e && e.message); }
    for (const fmt of Object.keys(OUTPUT_FORMAT).filter((k) => /MP3|OPUS/.test(k)).slice(0, 8)) {
      const tts = new MsEdgeTTS();
      try {
        await tts.setMetadata("pt-BR-AntonioNeural", OUTPUT_FORMAT[fmt]);
        const r = tts.toStream("Teste de voz.");
        const s = r.audioStream || r; let n = 0;
        await Promise.race([new Promise((ok, er) => { s.on("data", (c) => (n += c.length)); s.on("end", ok); s.on("close", ok); s.on("error", er); }), espera(15000).then(() => { throw new Error("tempo"); })]);
        console.log(`SELFTEST ${fmt}: ${n} bytes`);
      } catch (e) { console.log(`SELFTEST ${fmt}: ERRO ${e && e.message}`); }
      try { tts.close && tts.close(); } catch (e) {}
    }
    // biblioteca alternativa
    await new Promise((ok) => exec("npm install --no-audit --no-fund edge-tts-universal", { cwd: __dirname }, (err) => { if (err) console.log("SELFTEST instalar alt erro:", err.message); ok(); }));
    try {
      const alt = require("edge-tts-universal");
      console.log("SELFTEST alt exports:", Object.keys(alt).join(","));
      const tts = new alt.EdgeTTS("Teste de voz.", "pt-BR-AntonioNeural");
      const res = await Promise.race([tts.synthesize(), espera(20000).then(() => { throw new Error("tempo"); })]);
      const buf = Buffer.from(await res.audio.arrayBuffer());
      console.log("SELFTEST alt synth bytes:", buf.length);
    } catch (e) { console.log("SELFTEST alt erro:", e && e.message); }
  } catch (e) { console.log("SELFTEST falhou:", e && e.message); }
})();
