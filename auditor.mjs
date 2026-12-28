// Robô auditor das compras: roda por último, não muda pedido nem sugestão.
// 1) refaz a conta da planilha por fora e compara; 2) compara vendas e estoque com o que o Linx mostrou;
// 3) abre o carrinho do BEES de novo e compara com a sugestão. O log é público: só contagens; o detalhe vai para a aba auditoria.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { planilha } from "./compras.mjs";
import { avisarSite } from "./site.mjs";

const limpo = (s) => String(s || "").normalize("NFD").replace(/[^\x00-\x7f]/g, "").replace(/'/g, "").replace(/\s+/g, " ").trim().toLowerCase();
const perto = (a, b) => Math.abs(a - b) < 0.011;
const lista = (v) => v.slice(0, 40).join("; ") + (v.length > 40 ? `; e mais ${v.length - 40}` : "");
const linha = (nome, ruins, bom) => [nome, ruins.length ? "CONFERIR" : "OK", ruins.length ? lista(ruins) : bom];

// d: o que está na planilha; lido: o que o robô leu no Linx nesta rodada
export function auditarPlanilha(d, lido, apelido = (x) => x) {
  const out = [linha("Fórmulas e células", d.erros.map((e) => `${e[0]} ${e[1]}: ${e[2]}`), "nenhuma célula com erro")];
  const somar = (linhas) => { const m = new Map(); for (const [p, q] of linhas) if (p) m.set(p, (m.get(p) || 0) + q); return m; };
  const semana = (r) => r[2] * 100 + r[3];
  const tipo = lido ? lido.atual.tipo : Number(((d.sugestao[0] || {}).tipo || "").replace(/\D/g, ""));
  const est = d.estoque.filter((r) => r[4] === tipo), ultima = Math.max(...est.map(semana));
  const saldo = somar(est.filter((r) => semana(r) === ultima));
  const comparar = (tem, linx) => {
    const ruins = [];
    for (const p of new Set([...tem.keys(), ...linx.keys()])) if (!perto(tem.get(p) || 0, linx.get(p) || 0)) ruins.push(`${p}: planilha ${tem.get(p) || 0}, Linx ${linx.get(p) || 0}`);
    return ruins;
  };
  if (lido) {
    const chave = lido.atual.ano * 100 + lido.atual.semana, nomes = (v) => somar(v.map((x) => [apelido(limpo(x.nome)), Math.round(x.q * 100) / 100]));
    const e = nomes(lido.estoque), v = nomes(lido.vendas);
    out.push(linha("Estoque igual ao Linx", ultima === chave ? comparar(saldo, e) : ["o estoque desta compra não está na planilha"], `${[...e.values()].filter(Boolean).length} produtos iguais`));
    out.push(linha("Vendas iguais ao Linx", comparar(somar(d.vendas.filter((r) => r[4] === tipo && semana(r) === chave)), v), `${v.size} produtos iguais`));
  } else out.push(["Estoque e vendas iguais ao Linx", "NÃO CONFERIDO", "não há leitura do Linx nesta rodada"]);

  // a conta: média das semanas com venda, dentro das 5 últimas, mais o %, menos o estoque
  const doTipo = d.vendas.filter((r) => r[4] === tipo && r[0] && r[0] !== "pedido"), fim = Math.max(...doTipo.map(semana));
  const cinco = new Set([...new Set(d.vendas.filter((r) => r[2]).map(semana))].filter((s) => s <= fim).sort((a, b) => b - a).slice(0, 5));
  const porProduto = new Map();
  for (const r of doTipo) if (cinco.has(semana(r))) { const m = porProduto.get(r[0]) || new Map(); m.set(semana(r), (m.get(semana(r)) || 0) + r[1]); porProduto.set(r[0], m); }
  const caixa = new Map(); for (const [p, n] of d.caixas) if (!caixa.has(p)) caixa.set(p, n);
  const certo = new Map();
  for (const p of new Set([...porProduto.keys(), ...saldo.keys()])) {
    const q = [...(porProduto.get(p) || new Map()).values()].filter((x) => x > 0);
    const falta = (q.length ? q.reduce((a, b) => a + b, 0) / q.length : 0) * (1 + d.pct / 100) - (saldo.get(p) || 0);
    if (falta > 1e-9) certo.set(p, { un: Math.ceil(falta - 1e-9), cx: Math.ceil(falta / (caixa.get(p) > 0 ? caixa.get(p) : 1) - 1e-9) });
  }
  const ruins = [], vistos = new Set();
  for (const s of d.sugestao) {
    if (vistos.has(s.produto)) ruins.push(`${s.produto}: repetido`);
    vistos.add(s.produto);
    const c = certo.get(s.produto);
    if (!c) ruins.push(`${s.produto}: não devia estar na sugestão`);
    else if (c.un !== s.un || c.cx !== s.cx) ruins.push(`${s.produto}: sugestão ${s.un} un / ${s.cx} cx, conta ${c.un} un / ${c.cx} cx`);
  }
  for (const p of certo.keys()) if (!vistos.has(p)) ruins.push(`${p}: faltou na sugestão`);
  out.push(linha(`Conta da sugestão (+${d.pct}%)`, ruins, `${d.sugestao.length} produtos conferidos`));
  const sem = d.sugestao.filter((s) => /de_para/.test(s.aviso)).map((s) => s.produto), neg = d.sugestao.filter((s) => s.estoque < 0).map((s) => `${s.produto} (${s.cx} cx)`);
  out.push(["Sem UNIDADES/CX no de_para", sem.length ? "AVISO" : "OK", sem.length ? lista(sem) : "nenhum"]);
  out.push(["Estoque negativo no Linx", neg.length ? "AVISO" : "OK", neg.length ? lista(neg) : "nenhum"]);
  return out;
}

// feito: o que o robô do carrinho disse; real: o carrinho lido de novo agora ({id: quantidade}) ou null
export function auditarCarrinho(sugestao, feito, real) {
  const porNome = new Map(feito.linhas.map((l) => [l.produto, l])), out = [];
  const sumiu = sugestao.filter((s) => !porNome.has(s.produto)).map((s) => s.produto);
  out.push(linha("Todo produto da sugestão foi procurado", sumiu, `${sugestao.length} produtos`));
  const noBees = feito.linhas.filter((l) => l.id), soma = {};
  for (const l of noBees) soma[l.id] = (soma[l.id] || 0) + l.pediu;
  if (!real) out.push(["Carrinho igual à sugestão", "NÃO CONFERIDO", "o carrinho não abriu para conferir"]);
  else {
    const ruins = [], mais = [];
    for (const l of noBees) {
      const tem = real[l.id] || 0;
      if (tem < soma[l.id]) ruins.push(`${l.produto}: pediu ${soma[l.id]}, tem ${tem}`);
      else if (tem > soma[l.id]) (l.situacao === "minimo" ? mais : ruins).push(`${l.produto}: pediu ${soma[l.id]}, tem ${tem}`);
    }
    out.push(linha("Carrinho igual à sugestão", ruins, `${noBees.length} produtos conferidos`));
    if (mais.length) out.push(["Entrou mais porque só vende em múltiplos", "AVISO", lista(mais)]);
    const outros = Object.keys(real).filter((id) => !soma[id]).length;
    out.push(["Produtos no carrinho fora da sugestão", outros ? "CONFERIR" : "OK", outros ? `${outros} produto(s)` : "nenhum"]);
  }
  const caixas = noBees.filter((l) => l.porCaixa && l.pediu !== Math.ceil(l.un / l.porCaixa - 1e-9)).map((l) => `${l.produto}: ${l.un} un em caixa de ${l.porCaixa} = ${l.pediu} cx`);
  out.push(linha("Unidades viraram caixas do BEES certas", caixas, `${noBees.length} produtos conferidos`));
  const fora = feito.linhas.filter((l) => !l.id);
  out.push(["Fora do BEES: têm de estar no link de fornecedores", fora.length ? "LINK" : "OK", fora.map((l) => l.produto).join("; ") || "nenhum"]);
  return out;
}

async function abrirCarrinho(sessao) {
  const { chromium } = await import("playwright");
  const { lerCarrinho, travarFechamento } = await import("./bees.mjs");
  const b = await chromium.launch();
  try {
    // usa a mesma entrada do robô do carrinho: não digita a senha de novo
    const ctx = await b.newContext({ storageState: sessao, locale: "pt-BR", timezoneId: "America/Fortaleza", viewport: { width: 1366, height: 850 } });
    await travarFechamento(ctx);
    return await lerCarrinho(await ctx.newPage());
  } finally { await b.close(); }
}

async function main() {
  await avisarSite(process.env, { etapa: "auditor" });
  const abrir = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null);
  const d = await planilha(process.env, { acao: "auditar" }), lido = abrir("compras-lidas.json"), feito = abrir("carrinho-feito.json");
  const apelidos = Object.fromEntries((d.apelidos || []));
  const linhas = auditarPlanilha(d, lido, (x) => apelidos[x] || x);
  if (feito) linhas.push(...auditarCarrinho(d.sugestao, feito, await abrirCarrinho(feito.sessao).catch(() => null)));
  else if (process.env.COM_CARRINHO === "sim") linhas.push(["Carrinho do BEES", "CONFERIR", "o robô do carrinho não terminou"]);
  const quando = new Date().toLocaleString("pt-BR", { timeZone: "America/Fortaleza", dateStyle: "short", timeStyle: "short" });
  fs.writeFileSync("auditoria-feita.json", JSON.stringify(linhas)); // vai junto no resultado para o site
  await planilha(process.env, { acao: "auditoria", quando, linhas });
  for (const l of linhas) console.log(`  ${{ OK: "✅", AVISO: "ℹ️", LINK: "🔗" }[l[1]] || "⚠️"} ${l[0].replace(/ \(.*\)$/, "")}: ${l[1]}`);
  const ruins = linhas.filter((l) => /CONFER/.test(l[1])).length;
  console.log(ruins ? `⚠️ Auditoria: ${ruins} ponto(s) para conferir, na aba auditoria.` : "✅ Auditoria: tudo certo.");
}
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) main().catch((e) => { console.log("⛔ A auditoria não terminou: " + String((e && e.message) || e).split("\n")[0].slice(0, 200)); process.exit(1); });
