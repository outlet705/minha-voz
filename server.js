// Servidor sem dependências. Precisa de Node 18 ou mais novo.
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const limpa = (v) => (v && !/^COLOQUE/i.test(v) ? v : "");
const API_KEY = limpa(process.env.ELEVENLABS_API_KEY);
const VOICE_ID = limpa(process.env.VOICE_ID);
const USE_ELEVEN = !!(API_KEY && VOICE_ID);
const EDGE_VOICE = process.env.EDGE_VOICE || "pt-BR-AntonioNeural";
const PASSWORD = process.env.SITE_PASSWORD || "";
const MODEL = process.env.MODEL_ID || "eleven_multilingual_v2";
const BASE = process.env.ELEVENLABS_BASE || "https://api.elevenlabs.io";
const MAX_CHUNK = 5000;

const page = fs.readFileSync(path.join(__dirname, "public", "index.html"));

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type });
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

// Voz neural gratuita (sem chave). Usado quando o ElevenLabs não está configurado.
async function callEdge(text) {
  let lib;
  try { lib = require("msedge-tts"); }
  catch (e) {
    require("child_process").execSync("npm install --no-audit --no-fund msedge-tts@2", { cwd: __dirname, stdio: "inherit" });
    lib = require("msedge-tts");
  }
  const { MsEdgeTTS, OUTPUT_FORMAT } = lib;
  const limpo = text.replace(/[<>&]/g, " ");
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata(EDGE_VOICE, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      const r = tts.toStream(limpo);
      const stream = r.audioStream || r;
      const partes = [];
      await new Promise((ok, erro) => {
        stream.on("data", (c) => partes.push(c));
        stream.on("end", ok);
        stream.on("close", ok);
        stream.on("error", erro);
      });
      const audio = Buffer.concat(partes);
      if (!audio.length) throw new Error("áudio vazio");
      return { ok: true, audio };
    } catch (e) {
      if (tentativa === 3) return { ok: false, status: 500, detail: e.message };
      await new Promise((ok) => setTimeout(ok, 1000 * tentativa));
    }
  }
}

async function callEleven(payload) {
  const url = `${BASE}/v1/text-to-speech/${VOICE_ID}?output_format=mp3_44100_128`;
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "xi-api-key": API_KEY, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify(payload),
    });
    if (r.ok) return { ok: true, audio: Buffer.from(await r.arrayBuffer()) };
    if ((r.status === 429 || r.status >= 500) && tentativa < 3) {
      await new Promise((ok) => setTimeout(ok, 1500 * tentativa));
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
      return send(res, 200, { needsPassword: !!PASSWORD, configured: true });
    }
    if (req.method === "POST" && req.url === "/api/tts") {
      if (PASSWORD && req.headers["x-password"] !== PASSWORD) {
        return send(res, 401, { error: "Senha incorreta." });
      }
      const body = JSON.parse(await readBody(req));
      const text = String(body.text || "").trim();
      if (!text) return send(res, 400, { error: "Texto vazio." });
      if (text.length > MAX_CHUNK) return send(res, 400, { error: "Pedaço de texto grande demais." });
      const payload = { text, model_id: MODEL };
      if (body.previous_text) payload.previous_text = String(body.previous_text).slice(-1000);
      if (body.next_text) payload.next_text = String(body.next_text).slice(0, 1000);
      const out = USE_ELEVEN ? await callEleven(payload) : await callEdge(text);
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
