// v50: a tela de login do Linx (front.linxemporio.com.br) baixa 3 arquivos grandes que às vezes levam 30–40 s.
// O nome deles tem um código que só muda quando o Linx troca de versão: guardados uma vez, abrem na hora nas próximas.
// Só arquivos públicos da tela (js/css/fontes/imagens de /static/ com o código no nome). Nunca guarda página, login ou dado da loja.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const PASTA = process.env.LINX_CACHE || ".linx-front";
const HOST = "front.linxemporio.com.br";
export const guardavel = (u) => { try { const x = new URL(u); return x.hostname === HOST && /^\/static\/.+\.[0-9a-f]{8}\.(?:chunk\.)?(?:js|css|woff2?|ttf|png|svg|jpe?g)$/i.test(x.pathname); } catch { return false; } };
const arq = (u) => path.join(PASTA, crypto.createHash("sha256").update(new URL(u).pathname).digest("hex").slice(0, 32));

async function umaVez(u, sinal) {
  const r = await fetch(u, { signal: sinal });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const corpo = Buffer.from(await r.arrayBuffer());
  const tipo = r.headers.get("content-type") || "";
  if (!corpo.length || /text\/html/i.test(tipo)) throw new Error("resposta inesperada");
  return { corpo, tipo, cors: r.headers.get("access-control-allow-origin") || "" };
}
// download que empaca: começa outro em paralelo depois de 4 s e de 10 s e fica com o que terminar primeiro
async function baixar(u) {
  const ctl = new AbortController();
  const limite = setTimeout(() => ctl.abort(), 60000);
  const relogios = [];
  try {
    return await Promise.any([0, 4000, 10000].map((ms) => new Promise((ok, ruim) => relogios.push(setTimeout(() => umaVez(u, ctl.signal).then(ok, ruim), ms)))));
  } finally { clearTimeout(limite); relogios.forEach(clearTimeout); ctl.abort(); }
}
export async function ligarCache(context) {
  const s = { doDisco: 0, baixados: 0, falhas: 0, baixando: 0 };
  await context.route((u) => guardavel(u.href), async (route) => {
    const u = route.request().url();
    const f = arq(u);
    const responder = (o) => route.fulfill({ status: 200, body: o.corpo, headers: { "content-type": o.tipo, "cache-control": "max-age=31536000", ...(o.cors ? { "access-control-allow-origin": o.cors } : {}) } }).catch(() => {});
    try {
      const m = JSON.parse(fs.readFileSync(f + ".json", "utf8"));
      const corpo = fs.readFileSync(f + ".bin");
      if (corpo.length === m.tam) { s.doDisco++; return await responder({ ...m, corpo }); }
    } catch {}
    s.baixando++;
    try {
      const o = await baixar(u);
      try {
        fs.mkdirSync(PASTA, { recursive: true });
        fs.writeFileSync(f + ".bin", o.corpo);
        fs.writeFileSync(f + ".json", JSON.stringify({ url: u, tipo: o.tipo, cors: o.cors, tam: o.corpo.length }));
      } catch {}
      s.baixados++;
      await responder(o);
    } catch { s.falhas++; await route.continue().catch(() => {}); }
    finally { s.baixando--; }
  });
  return s;
}
