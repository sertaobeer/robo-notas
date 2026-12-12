// Robô da conciliação da Stone (roda no GitHub, todo dia às 6h30).
// Baixa o arquivo oficial da Stone (vendas no cartão, taxas, o que caiu na conta) e manda para o site.
// Precisa dos segredos do GitHub: STONE_CHAVE_CONCILIACAO e ROBO_TOKEN (segredos) + SITE_URL (variável).
// O site (Cloudflare) não consegue baixar direto: a Stone bloqueia pedidos vindos do Cloudflare.
import { gunzipSync } from "node:zlib";

const CHAVE = String(process.env.STONE_CHAVE_CONCILIACAO || "").trim();
const SITE = String(process.env.SITE_URL || "").trim().replace(/\/+$/, "");
const TOKEN = String(process.env.ROBO_TOKEN || "").trim();
const CODES = String(process.env.STONE_CODES || "780818408,159638513,232411462,180571238").split(",").map((s) => s.trim()).filter(Boolean);
if (!CHAVE) throw new Error("falta o segredo STONE_CHAVE_CONCILIACAO no GitHub");
if (!SITE || !TOKEN) throw new Error("faltam os segredos SITE_URL e/ou ROBO_TOKEN no GitHub");

// dias: os informados (AAAA-MM-DD separados por vírgula) ou os últimos 3 dias completos
const hojeBr = new Date(Date.now() - 3 * 3600000);
const diaIso = (n) => new Date(hojeBr.getTime() - n * 86400000).toISOString().slice(0, 10);
const dias = String(process.env.DIAS || "").trim()
  ? String(process.env.DIAS).split(",").map((s) => s.trim()).filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
  : [diaIso(1), diaIso(2), diaIso(3)];

// Diagnóstico seguro (não mostra a chave): começo, tamanho e se tem espaço/aspas.
console.log(`chave: começa com "${CHAVE.slice(0, 3)}", termina com "${CHAVE.slice(-4)}", ${CHAVE.length} caracteres, espaço/aspas: ${/[\s"']/.test(CHAVE) ? "SIM" : "não"}`);
const AUTHS = {
  basic: "Basic " + Buffer.from(CHAVE + ":").toString("base64"),
  basicSemDoisPontos: "Basic " + Buffer.from(CHAVE).toString("base64"),
  bearer: "Bearer " + CHAVE,
};
let authOk = null;

async function pedir(url, auth) {
  return fetch(url, {
    headers: { Authorization: auth, "x-user-type": "client", accept: "application/xml", "Accept-Encoding": "gzip" },
    redirect: "follow",
  });
}

async function baixar(code, dia) {
  const url = `https://conciliation.stone.com.br/v2/merchant/${code}/conciliation-file/${dia.replace(/-/g, "")}`;
  let r;
  for (const nome of authOk ? [authOk] : Object.keys(AUTHS)) {
    r = await pedir(url, AUTHS[nome]);
    if (r.status !== 401) { if (!authOk) console.log(`   formato da chave que a Stone aceitou: ${nome} (${r.status})`); authOk = nome; break; }
    if (!authOk) console.log(`   ${nome}: 401`);
  }
  let buf = Buffer.from(await r.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  const txt = buf.toString("utf8");
  return { status: r.status, txt };
}

async function enviar(code, dia, xml) {
  const r = await fetch(SITE + "/api/robo/stone-conc", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-robo-token": TOKEN },
    body: JSON.stringify({ code, dia, xml }),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`o site respondeu ${r.status}: ${t.slice(0, 200)}`);
  return t;
}

let codeOk = null;
let falhou = false;
for (const dia of dias) {
  const tentar = codeOk ? [codeOk] : CODES;
  let feito = false;
  for (const code of tentar) {
    const { status, txt } = await baixar(code, dia);
    if (status === 200 && /<Conciliation|<FinancialTransactions/i.test(txt)) {
      console.log(`${dia} · Stonecode ${code}: arquivo com ${(txt.match(/<CaptureLocalDateTime>/g) || []).length} vendas`);
      console.log("   site: " + (await enviar(code, dia, txt)).slice(0, 200));
      codeOk = code;
      feito = true;
      break;
    }
    console.log(`${dia} · Stonecode ${code}: ${status} ${txt.replace(/\s+/g, " ").slice(0, 160)}`);
    if (status === 404) {
      feito = true; // ainda não existe
      break;
    }
  }
  if (!feito) falhou = true;
}
if (falhou) {
  console.error("Não consegui baixar algum dia (veja acima).");
  process.exit(1);
}
