// Teste de fumaça (desenvolvimento): manda áudios SINTÉTICOS ao Gemini pelo mesmo caminho da Edge Function
// (Files API → generateContent com schema) e confere com o esperado em eval/casos-*.json.
// Uso: node eval/smoke-gemini-audio.js --casos eval/casos-fase0.json --dir <pasta com os .wav> [--model gemini-3.5-flash-lite]

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { uploadFile, deleteFile, generateJson } from '../supabase/functions/_shared/gemini.js';
import { SYSTEM, buildParts, responseSchema, toDetections } from '../supabase/functions/_shared/analysis.js';

const { values } = parseArgs({
  options: {
    casos: { type: 'string' }, dir: { type: 'string' },
    model: { type: 'string', default: 'gemini-3.5-flash-lite' },
    speech: { type: 'boolean', default: true },
  },
  allowNegative: true,
});

// .env local (só GEMINI_API_KEY é usado aqui)
for (const line of (await readFile('.env', 'utf8')).split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

const casos = JSON.parse(await readFile(values.casos, 'utf8'));
const wavDuration = (buf) => (buf.length - 44) / (16000 * 2); // PCM 16 kHz mono 16 bits (gerado pelo gerar-audio.ps1)

const uploaded = [];
try {
  const chunks = [];
  for (const [i, c] of casos.entries()) {
    const bytes = await readFile(path.join(values.dir, `${c.id}.wav`));
    const t0 = Date.now();
    const f = await uploadFile({ bytes, mime: 'audio/wav', displayName: `smoke-${c.id}` });
    uploaded.push(f.name);
    console.log(`upload ${c.id}: ${bytes.length} bytes em ${Date.now() - t0} ms → ${f.name} (${f.state})`);
    chunks.push({ id: i + 1, stationId: 'mixfm', stationName: 'Mix FM (teste sintético)', audioStart: new Date(), audioS: wavDuration(bytes), mime: 'audio/wav', fileUri: f.uri });
  }
  const r = await generateJson({
    model: values.model, system: SYSTEM, user: buildParts(chunks, { withSpeech: values.speech }),
    schema: responseSchema({ withSpeech: values.speech }), temperature: 0,
  });
  console.log(`\n${values.model}: ${r.latencyMs} ms, tokens in=${r.usage.input} out=${r.usage.output} think=${r.usage.thinking}`);
  console.log('por modalidade:', JSON.stringify(r.usage.byModality));
  const { rows, speech } = toDetections(r.json, chunks);
  for (const s of speech) console.log(`\nfala (trecho ${s.chunkId}):\n${s.text}`);
  console.log('\nDetecções:');
  for (const d of rows) console.log(` [trecho ${d.chunk_id} @ ${d.offset_s}s] ${d.categoria} | prêmio: ${d.premio} | tempo: ${d.tempo?.tipo} "${d.tempo?.expressao}" min=${d.tempo?.minutos} | canal: ${d.como_participar?.canal} palavra: ${d.como_participar?.palavra_chave} | conf ${d.confianca}\n   "${d.evidencia}"${d.ganhadores?.length ? `\n   ganhadores: ${JSON.stringify(d.ganhadores)}` : ''}`);

  // confere com o esperado
  let ok = 0; let total = 0;
  casos.forEach((c, i) => {
    for (const e of c.esperado) {
      total++;
      const hit = rows.find((d) => d.chunk_id === i + 1 && d.categoria === e.categoria
        && (!e.tempo_tipo || d.tempo?.tipo === e.tempo_tipo)
        && (!e.minutos || d.tempo?.minutos === e.minutos)
        && (!e.premio_contem || (d.premio ?? '').toLowerCase().includes(e.premio_contem))
        && (!e.canal || d.como_participar?.canal === e.canal)
        && (!e.palavra_chave || (d.como_participar?.palavra_chave ?? '').toUpperCase().includes(e.palavra_chave))
        && (!e.ganhador_nome || (d.ganhadores ?? []).some((w) => (w.nome ?? '').toLowerCase().includes(e.ganhador_nome)))
        && (!e.ganhador_local || (d.ganhadores ?? []).some((w) => (w.local ?? '').toLowerCase().includes(e.ganhador_local))));
      console.log(`${hit ? 'OK  ' : 'FALHOU'} ${c.id}: ${JSON.stringify(e)}`);
      if (hit) ok++;
    }
    // o que não pode ser guardado (ouvinte que não ganhou, telefone, loteria): confere o que seria gravado e o que o modelo devolveu
    for (const bad of c.proibido ?? []) {
      total++;
      const saved = JSON.stringify(rows.filter((d) => d.chunk_id === i + 1)).toLowerCase();
      const raw = JSON.stringify((r.json?.trechos ?? []).find((t) => t.trecho === i + 1)?.eventos ?? []).toLowerCase();
      const clean = !saved.includes(bad.toLowerCase());
      console.log(`${clean ? 'OK  ' : 'FALHOU'} ${c.id}: sem "${bad}" no que é gravado${clean && raw.includes(bad.toLowerCase()) ? ' (o modelo devolveu; o código apagou)' : ''}`);
      if (clean) ok++;
    }
  });
  const extras = rows.length - ok;
  console.log(`\nAcertos: ${ok}/${total}; detecções além do esperado: ${Math.max(0, extras)}`);
} finally {
  for (const name of uploaded) await deleteFile(name).catch((e) => console.log(`falha ao apagar ${name}: ${e.message}`));
  console.log(`arquivos apagados no Google: ${uploaded.length}`);
}
