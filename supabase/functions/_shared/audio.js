// Leitura de quadros AAC (ADTS) e MP3 sem decodificar: só lê os cabeçalhos para saber
// a duração exata do que chegou e cortar o áudio em quadros inteiros. Custa pouquíssima CPU,
// o que importa no limite de 2 s de CPU por worker das Edge Functions.
// JS puro com APIs web: roda no Deno (Supabase) e no Node (testes).

const ADTS_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
const MP3_L3_KBPS = {
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

export const MIME = { aac: 'audio/aac', mp3: 'audio/mp3' };

/** Cabeçalho ADTS em `b[i]` → { len, samples, rate } ou null. */
export function adtsHeader(b, i) {
  if (i + 7 > b.length) return null;
  if (b[i] !== 0xff || (b[i + 1] & 0xf6) !== 0xf0) return null; // sync 0xFFF + layer 00
  const rateIdx = (b[i + 2] >> 2) & 0x0f;
  const rate = ADTS_RATES[rateIdx];
  if (!rate) return null;
  const len = ((b[i + 3] & 0x03) << 11) | (b[i + 4] << 3) | (b[i + 5] >> 5);
  const headerLen = (b[i + 1] & 0x01) ? 7 : 9;
  if (len < headerLen) return null;
  const blocks = (b[i + 6] & 0x03) + 1;
  return { len, samples: 1024 * blocks, rate };
}

/** Cabeçalho MP3 (Layer III) em `b[i]` → { len, samples, rate } ou null. */
export function mp3Header(b, i) {
  if (i + 4 > b.length) return null;
  if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const ver = (b[i + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5, 1 = reservado
  const layer = (b[i + 1] >> 1) & 3; // 1 = Layer III
  if (ver === 1 || layer !== 1) return null;
  const brIdx = (b[i + 2] >> 4) & 0x0f;
  const srIdx = (b[i + 2] >> 2) & 3;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const kbps = (ver === 3 ? MP3_L3_KBPS.v1 : MP3_L3_KBPS.v2)[brIdx];
  const rate = MP3_RATES[ver][srIdx];
  const pad = (b[i + 2] >> 1) & 1;
  const len = Math.floor(((ver === 3 ? 144000 : 72000) * kbps) / rate) + pad;
  return { len, samples: ver === 3 ? 1152 : 576, rate };
}

const HEADERS = { aac: adtsHeader, mp3: mp3Header };

/** Descobre o formato pelo Content-Type ou pela URL. */
export function guessFormat(contentType = '', url = '') {
  const ct = contentType.toLowerCase();
  if (ct.includes('aac') || ct.includes('aacp')) return 'aac';
  if (ct.includes('mpeg') || ct.includes('mp3')) return 'mp3';
  if (/\.aac(\?|$)/i.test(url)) return 'aac';
  if (/\.mp3(\?|$)/i.test(url)) return 'mp3';
  return null;
}

/**
 * Recebe pedaços do stream (Uint8Array) e separa quadros inteiros.
 * Um sync só vale se o próximo quadro também começar com cabeçalho válido (evita falso sync),
 * exceto no fim do buffer, onde ainda não há como conferir.
 */
export class FrameCounter {
  constructor(format) {
    this.header = HEADERS[format];
    if (!this.header) throw new Error(`formato não suportado: ${format}`);
    this.format = format;
    this.pending = new Uint8Array(0);
    this.parts = [];
    this.frames = 0;
    this.samplesByRate = new Map();
    this.skippedBytes = 0;
    this.byteLength = 0;
  }

  get durationS() {
    let s = 0;
    for (const [rate, n] of this.samplesByRate) s += n / rate;
    return s;
  }

  get sampleRate() {
    let best = null;
    let max = -1;
    for (const [rate, n] of this.samplesByRate) if (n > max) { max = n; best = rate; }
    return best;
  }

  push(chunk) {
    let b;
    if (this.pending.length) {
      b = new Uint8Array(this.pending.length + chunk.length);
      b.set(this.pending, 0);
      b.set(chunk, this.pending.length);
    } else {
      b = chunk;
    }
    let i = 0;
    let runStart = -1;
    const closeRun = (end) => {
      if (runStart >= 0 && end > runStart) {
        this.parts.push(b.slice(runStart, end));
        this.byteLength += end - runStart;
      }
      runStart = -1;
    };
    while (i < b.length) {
      const h = this.header(b, i);
      if (!h) {
        if (b.length - i < 9) break; // pode ser cabeçalho cortado: espera mais dados
        closeRun(i);
        i++;
        this.skippedBytes++;
        continue;
      }
      const end = i + h.len;
      if (end > b.length) break; // quadro incompleto
      if (end + 4 <= b.length && !this.header(b, end) && b.length - end >= 9) {
        closeRun(i); // falso sync: o próximo quadro não confere
        i++;
        this.skippedBytes++;
        continue;
      }
      if (runStart < 0) runStart = i;
      this.frames++;
      this.samplesByRate.set(h.rate, (this.samplesByRate.get(h.rate) ?? 0) + h.samples);
      i = end;
    }
    closeRun(i);
    this.pending = b.slice(i);
  }

  /** Áudio só com quadros inteiros, pronto para enviar. */
  bytes() {
    const out = new Uint8Array(this.byteLength);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

/**
 * Relógio da borda ao vivo. Ao conectar, o servidor manda de uma vez o que tinha em buffer (rajada);
 * depois o áudio chega em tempo real. O início real do áudio é min(chegada − posição): durante
 * a rajada esse valor cai, e na fase em tempo real ele estabiliza no início real + latência de rede.
 */
export class LiveClock {
  constructor() {
    this.offsetMs = Infinity;
    this.firstArrival = null;
    this.burstS = 0;
  }

  observe(arrivalMs, posEndS) {
    this.firstArrival ??= arrivalMs;
    // rajada = quanto áudio chegou adiantado em relação ao tempo real decorrido
    this.burstS = Math.max(this.burstS, posEndS - (arrivalMs - this.firstArrival) / 1000);
    this.offsetMs = Math.min(this.offsetMs, arrivalMs - posEndS * 1000);
  }

  startMs() {
    return Number.isFinite(this.offsetMs) ? Math.round(this.offsetMs) : null;
  }
}
