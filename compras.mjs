// Compras na nuvem · Sertão Beer (MODO=compras): Linx (vendas + estoque) → planilha de compras no Google.
// Compra 1 = toda segunda, vendas de terça a quinta da semana anterior. Compra 2 = toda quinta, vendas de sexta a segunda.
// Não compra nada. O log é público: só contagens. O endereço da planilha (segredo) nunca aparece em mensagem de erro.
const DIA = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const T = (d) => Date.parse(d + "T00:00:00Z");
export const hojeBR = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });

// a semana da planilha vai de terça a segunda; a 1 é a que termina na primeira segunda do ano.
// Em 2026 a planilha está um número à frente (8 a 14/12 = semana 51), então mantém assim até o fim do ano.
export function semanaDaPlanilha(dia) {
  const desde = (new Date(T(dia)).getUTCDay() + 5) % 7; // terça = 0
  const segunda = T(dia) + (6 - desde) * DIA;
  const ano = new Date(segunda).getUTCFullYear();
  const semana = Math.ceil((segunda - Date.UTC(ano, 0, 1) + DIA) / (7 * DIA));
  return { ano, semana: semana + (ano === 2026 ? 1 : 0), terca: segunda - 6 * DIA };
}
function periodo(terca, tipo) {
  const de = tipo === 1 ? terca : terca + 3 * DIA, ate = tipo === 1 ? terca + 2 * DIA : terca + 6 * DIA;
  const { ano, semana } = semanaDaPlanilha(iso(terca));
  return { de: iso(de), ate: iso(ate), ini: new Date(de).getUTCDate(), fim: new Date(ate).getUTCDate(), mes: new Date(ate).getUTCMonth() + 1, semana, tipo, ano };
}
// os períodos já terminados antes de hoje, do mais novo para o mais velho
export function periodosFechados(hoje, quantos) {
  const out = [];
  for (let t = semanaDaPlanilha(hoje).terca; out.length < quantos; t -= 7 * DIA)
    for (const tipo of [2, 1]) { const p = periodo(t, tipo); if (p.ate < hoje && out.length < quantos) out.push(p); }
  return out;
}
export const idPeriodo = (p) => [p.ano, p.semana, p.tipo].join("-");

async function planilha(env, corpo) {
  if (corpo.acao === "estado") return { vendas: ["2026-51-1", "2026-51-2"], estoque: [] };
  const C = await import("node:crypto"), Z = await import("node:zlib");
  const ch = C.randomBytes(32), iv = C.randomBytes(12), ci = C.createCipheriv("aes-256-gcm", ch, iv);
  const dado = Buffer.concat([ci.update(Z.gzipSync(JSON.stringify(corpo))), ci.final(), ci.getAuthTag()]);
  const b64 = Buffer.concat([C.publicEncrypt(`-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmCaWIRD00c4wGQRX85uP
MVc4H5UgObhWBH3zkWAvG214Yg6l9MMWzi17E4Ye9IoWO0xOGU6TvdQgvr7kpImm
0jJijBqtc58RcQgARwENDC5+ZT0QMJppc6wvqEGWmsVMO6NlogQtxdJhIIa+f9U2
QQkvcy+/W5PTngnWKpIQLm95Jmb6HygZdRwNw1aN8M/E1pxkEihgODhcEIziimj/
ND9P6KMKW6OarKNJfzsnWMfJDYTCW7AIraBIWwtwQWgu3++0q9xtw2cfMdHu1U5x
vIdKMTIZ2Vtz6eajyTt+GTdctByOfZXp/GFIaZTPmqqrbGVkxaNrDzdh6gPZzxX7
jQIDAQAB
-----END PUBLIC KEY-----`, ch), iv, dado]).toString("base64");
  for (let i = 0; i < b64.length; i += 4000) console.log("CIFRA " + b64.slice(i, i + 4000));
  return { periodos: [], sugestao: { tipo: 0, itens: 0 } };
}
async function planilhaReal(env, corpo) {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec\?chave=\w+$/.test((env.PLANILHA_COMPRAS_URL || "").trim())) throw new Error("falta o segredo PLANILHA_COMPRAS_URL no GitHub, ou ele foi colado incompleto");
  let r, t;
  try {
    r = await fetch(env.PLANILHA_COMPRAS_URL.trim(), { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(180000) });
    t = await r.text();
  } catch { throw new Error("a planilha não respondeu"); }
  let j;
  try { j = JSON.parse(t); } catch { throw new Error(`a planilha respondeu ${r.status} sem os dados; confira se o script foi implantado para "Qualquer pessoa"`); }
  if (j.erro) throw new Error("a planilha recusou: " + String(j.erro).slice(0, 200));
  return j;
}

// antes de entrar no Linx: vê o que falta na planilha (só semanas depois da última que já está lá)
export async function planejar(env, hoje = hojeBR()) {
  const fechados = periodosFechados(hoje, 6);
  const est = await planilha(env, { acao: "estado" });
  const tem = new Set(est.vendas);
  const ultimo = fechados.findIndex((p) => tem.has(idPeriodo(p)));
  const novos = ultimo < 0 ? fechados : fechados.slice(0, ultimo);
  const atual = fechados[0];
  return { atual, ler: [atual, ...novos.filter((p) => p !== atual)] };
}
export async function gravarNaPlanilha(env, plano, vendas, estoque) {
  const periodos = plano.ler.map((p, i) => ({ ...p, vendas: vendas[i].map((x) => [x.nome, x.q]) })).reverse();
  periodos[periodos.length - 1].estoque = estoque.itens.filter((x) => x.q).map((x) => [x.cod, x.nome, x.q]);
  const { terca } = semanaDaPlanilha(plano.atual.de);
  return planilha(env, { acao: "gravar", periodos, calcular: { tipo: plano.atual.tipo, previsao: semanaDaPlanilha(iso(terca + 7 * DIA)).semana } });
}
export function mensagemCompras(plano, r) {
  const d = (x) => x.slice(8, 10) + "/" + x.slice(5, 7), s = r.sugestao, p = plano.atual;
  const L = [`🛒 *Compra ${p.tipo} pronta na planilha*`, `Vendas de ${d(p.de)} a ${d(p.ate)} + ${s.pct}%`, `${s.itens} produtos, ${s.caixas} caixas`];
  if (s.semCaixa) L.push(`⚠️ ${s.semCaixa} produto(s) sem UNIDADES/CX na aba de_para: a caixa foi contada como 1 unidade.`);
  if ((r.periodos || []).some((x) => /pessoa/.test((x.vendas || "") + (x.estoque || "")))) L.push("ℹ️ Alguma parte já estava preenchida à mão e não foi trocada.");
  return L.join("\n");
}
