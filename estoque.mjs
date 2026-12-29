// Robô do estoque · Sertão Beer (Linx Empório): Relatórios → Estoque → Posição (Sintético) → OK → DOWNLOAD.
// Só lê: não ajusta, não grava e não altera nada no Linx. O login é o mesmo do robo.mjs (MODO=estoque).
// ATENÇÃO: o repositório é público e o log também. Nunca escrever valores em R$ no log, só contagens.
import fs from "node:fs";
import XLSX from "xlsx";

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const semAcento = (x) => String(x ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
// número vindo do Excel (já é número) ou da tela ("1.234,560")
function numero(x) {
  if (typeof x === "number") return x;
  const t = String(x ?? "").replace(/[^\d,.-]/g, "");
  if (!/\d/.test(t)) return null;
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) ? n : null;
}

// Linhas da planilha (ou da grade da tela) → produtos e totais.
// Os títulos das últimas colunas do Linx vêm TROCADOS: "Estoque R$" traz o custo médio de 1 unidade,
// "Estoque Preço de Compra" traz quantidade × custo médio, "Estoque Preço de Venda" traz quantidade × preço de compra
// e só "TotalVlrVenda" é quantidade × preço de venda (conferido produto a produto na planilha de 09/12/2026).
// Por isso o robô refaz a conta e só aceita se ela bater; se o Linx mudar o formato, ele para em vez de mandar valor errado.
export function lerPosicao(linhas) {
  let hi = -1;
  for (let i = 0; i < linhas.length; i++) {
    const h = (linhas[i] || []).map(semAcento);
    if (h.includes("codigo") && h.some((c) => c.startsWith("quant") && c.includes("estoque"))) { hi = i; break; }
  }
  if (hi < 0) throw new Error("não achei as colunas Código e Quant. Estoque no relatório de Posição");
  const h = linhas[hi].map(semAcento);
  const acha = (f, nome) => { const i = h.findIndex(f); if (i < 0) throw new Error(`o relatório de Posição veio sem a coluna "${nome}"`); return i; };
  const cCod = acha((c) => c === "codigo", "Código"), cNome = acha((c) => c.startsWith("descri"), "Descrição");
  const cQ = acha((c) => c.startsWith("quant") && c.includes("estoque"), "Quant. Estoque");
  const cArt = h.indexOf("artigo"); // categoria do cadastro; se um dia faltar, segue sem ela
  const cV = acha((c) => /^preco (de )?venda$/.test(c), "Preço Venda"), cC = acha((c) => /^preco (de )?compra$/.test(c), "Preço Compra");
  const cM = cC + 1, cTotM = cC + 2, cTotC = cC + 3, cTotV = cC + 4;
  const itens = [];
  let erros = 0, conferidos = 0;
  for (const r of linhas.slice(hi + 1)) {
    const cod = String((r && r[cCod]) ?? "").trim();
    if (!/^\d+$/.test(cod)) continue;
    const q = numero(r[cQ]), v = numero(r[cV]) || 0, c = numero(r[cC]) || 0, m = numero(r[cM]) || 0;
    if (q == null) continue;
    if (q) {
      conferidos++;
      // folga: a tela arredonda o custo médio, e o erro cresce com a quantidade
      const folga = 0.02 + Math.abs(q) * 0.006;
      if ([[m, cTotM], [c, cTotC], [v, cTotV]].some(([u, t]) => { const tot = numero(r[t]); return tot == null || Math.abs(q * u - tot) > folga; })) erros++;
    }
    itens.push({ cod, nome: String(r[cNome] ?? "").replace(/\s+/g, " ").trim(), q, custo: m, compra: c, venda: v, artigo: cArt < 0 ? "" : String(r[cArt] ?? "").replace(/\s+/g, " ").trim() });
  }
  if (itens.length < 20) throw new Error(`o relatório de Posição veio com só ${itens.length} produto(s)`);
  if (!conferidos) throw new Error("o relatório de Posição veio com todos os estoques zerados");
  if (erros > conferidos * 0.01) throw new Error(`o relatório de Posição mudou de formato: a conta não bate em ${erros} de ${conferidos} produtos`);
  const soma = (l, k) => r2(l.reduce((a, x) => a + x.q * x[k], 0));
  const tem = itens.filter((x) => x.q > 0), neg = itens.filter((x) => x.q < 0);
  const rodape = linhas.slice(hi + 1).map((r) => String((r || []).find((c) => c != null && c !== "") ?? ""));
  const filtro = (re) => { const l = rodape.find((x) => re.test(x)); return l ? l.replace(re, "").trim() : ""; };
  let quando = "";
  for (const r of linhas.slice(0, hi)) {
    const k = (r || []).findIndex((c) => semAcento(c) === "data emissao");
    const d = k >= 0 && String(r.slice(k + 1).find((c) => c) || "").match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}(?::\d{2})?)/);
    if (d) quando = `${d[3]}-${d[2]}-${d[1]}T${d[4].length === 5 ? d[4] + ":00" : d[4]}`;
  }
  return {
    quando,
    status: filtro(/^Status do produto:\s*/i),
    totais: {
      custo: soma(itens, "custo"), compra: soma(itens, "compra"), venda: soma(itens, "venda"),
      produtos: tem.length, negativos: neg.length, negCusto: soma(neg, "custo"), negVenda: soma(neg, "venda"),
      semCusto: tem.filter((x) => !(x.custo > 0)).length, custoMaior: tem.filter((x) => x.venda > 0 && x.custo > x.venda).length,
    },
    itens,
  };
}
export function lerPosicaoXlsx(buf) {
  const wb = XLSX.read(buf, { type: "buffer" });
  let erro = null;
  for (const n of wb.SheetNames) {
    try { return lerPosicao(XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null })); } catch (e) { erro = erro || e; }
  }
  throw erro || new Error("a planilha do Linx veio vazia");
}

// clica no texto visível: "ultimo" pega o que está mais embaixo na tela (o de dentro do menu Relatórios)
async function clicarNoMenu(nav, texto, ultimo) {
  const achados = [];
  for (const f of nav.page.frames()) {
    const loc = f.getByText(texto, { exact: true });
    const n = await loc.count().catch(() => 0);
    for (let k = 0; k < n; k++) {
      const el = loc.nth(k);
      if (!(await el.isVisible().catch(() => false))) continue;
      const bb = await el.boundingBox().catch(() => null);
      if (bb) achados.push({ el, y: bb.y });
    }
  }
  if (!achados.length) return false;
  achados.sort((a, b) => a.y - b.y);
  await achados[ultimo ? achados.length - 1 : 0].el.click({ timeout: 3000 }).catch(() => {});
  return true;
}
async function quadroPosicao(nav) {
  for (const f of nav.page.frames()) {
    const ok = await f.evaluate(() => { const t = document.body ? document.body.innerText : ""; return /Tipo de gr[áa]fico/i.test(t) && /Almoxarifado/i.test(t) && /Status do produto/i.test(t); }).catch(() => false);
    if (ok) return f;
  }
  return null;
}
async function abrirPosicao(nav, foto, aj) {
  for (let t = 0; t < 4; t++) {
    await aj.abrirMenu(nav, "Relatórios", true);
    await aj.clicarTexto(nav, "Relatórios");
    await esperar(900);
    await clicarNoMenu(nav, "Estoque", t % 2 === 0);
    await esperar(900);
    await clicarNoMenu(nav, "Posição", t % 2 === 0);
    for (let i = 0; i < 40; i++) {
      const fr = await quadroPosicao(nav);
      if (fr) { await esperar(1000); await foto("E1. Estoque → Posição aberto"); return fr; }
      await esperar(500);
    }
    await aj.fecharAvisos(nav);
  }
  throw new Error("o relatório Estoque → Posição não abriu");
}
// botão da tela pelo nome (OK, DOWNLOAD). Devolve se existe e se está liberado
const estadoBotao = (fr, nome) =>
  fr.evaluate((nome) => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== "hidden"; };
    const lista = [...document.querySelectorAll("input[type=button],input[type=submit],button,a,span,div")].filter((e) => vis(e) && String(e.value || e.innerText || "").trim().toUpperCase() === nome);
    const b = lista.find((e) => /^(INPUT|BUTTON|A)$/.test(e.tagName)) || lista[lista.length - 1];
    if (!b) return null;
    if (!b.id) b.id = "robo_" + nome.toLowerCase();
    const trava = b.closest("[disabled],.disabled,.aspNetDisabled,[aria-disabled=true]");
    return { id: b.id, liberado: !b.disabled && !trava };
  }, nome).catch(() => null);
const clicarId = (fr, id) => fr.locator(`[id="${id}"]`).first().click({ timeout: 5000 });
// linhas da grade da tela (reserva, se o DOWNLOAD não vier)
const lerTela = (fr) =>
  fr.evaluate(() => [...document.querySelectorAll("tr")].filter((tr) => !tr.querySelector("tr")).map((tr) => [...tr.children].map((td) => (td.textContent || "").replace(/\s+/g, " ").trim()))).catch(() => []);

export async function lerEstoqueLinx(nav, foto, aj) {
  const fr = await abrirPosicao(nav, foto, aj);
  // Sintético e os 3 status (o Linx abre com 2 de 3 marcados e deixaria de fora produto inativo que ainda tem estoque)
  await fr.evaluate(() => {
    const avisa = (s) => {
      s.dispatchEvent(new Event("change", { bubbles: true }));
      try { const $ = window.jQuery; if ($ && $.fn.multiselect) $(s).multiselect("refresh"); } catch { /* combo comum */ }
    };
    for (const s of document.querySelectorAll("select")) {
      const ops = [...s.options];
      const sint = ops.find((o) => /sint[eé]tico/i.test(o.text));
      if (sint && ops.some((o) => /anal[ií]tico/i.test(o.text)) && s.value !== sint.value) { s.value = sint.value; avisa(s); }
      if (s.multiple && ops.length && ops.length <= 5 && ops.some((o) => /inativo/i.test(o.text)) && ops.some((o) => !o.selected)) { ops.forEach((o) => (o.selected = true)); avisa(s); }
    }
  }).catch(() => {});
  await esperar(1500);
  const alertas0 = nav.alertas.length;
  const ok = await estadoBotao(fr, "OK");
  if (!ok) throw new Error("não achei o botão OK do relatório de Posição");
  await clicarId(fr, ok.id);
  // pronto = apareceram produtos e a tabela parou de crescer
  let linhas = [], antes = -1, iguais = 0;
  const produtos = (l) => l.filter((r) => /^\d{4,14}$/.test(r[0] || "")).length;
  for (let i = 0; i < 120; i++) {
    await esperar(1000);
    linhas = await lerTela((await quadroPosicao(nav)) || fr);
    const n = produtos(linhas);
    iguais = n && n === antes ? iguais + 1 : 0;
    if (iguais >= 2) break;
    antes = n;
  }
  await foto("E2. Posição: resultado");
  if (!produtos(linhas)) throw new Error("o relatório de Posição não mostrou produtos" + (nav.alertas.length > alertas0 ? ": " + nav.alertas.slice(alertas0).join(" | ").slice(0, 150) : ""));
  const f2 = (await quadroPosicao(nav)) || fr;
  let res = null, relogio = null;
  try {
    let b = null;
    for (let i = 0; i < 20 && !(b && b.liberado); i++) { b = await estadoBotao(f2, "DOWNLOAD"); if (!(b && b.liberado)) await esperar(500); }
    if (!b) throw new Error("não achei o botão DOWNLOAD");
    // o arquivo pode sair pela própria janela ou por uma janela nova
    const cx = nav.page.context();
    const espera = new Promise((certo, errado) => {
      const pega = (p) => p.on("download", certo);
      cx.pages().forEach(pega);
      cx.on("page", pega);
      relogio = setTimeout(() => errado(new Error("o DOWNLOAD não começou em 90 s")), 90000);
    });
    espera.catch(() => {});
    await clicarId(f2, b.id);
    const d = await espera;
    res = lerPosicaoXlsx(fs.readFileSync(await d.path()));
    res.fonte = "planilha";
  } catch (e) {
    console.log("  estoque: a planilha não veio (" + String(e.message || e).split("\n")[0].slice(0, 200) + "); vou usar a tabela da tela");
    res = lerPosicao(linhas);
    res.fonte = "tela";
  } finally {
    clearTimeout(relogio); // senão o robô ficaria 90 s esperando à toa no fim
  }
  if (!res.quando) res.quando = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 19);
  // log público: só contagens
  console.log(`  estoque lido pela ${res.fonte}: ${res.itens.length} produtos, ${res.totais.produtos} com estoque, ${res.totais.negativos} negativos · status: ${res.status || "?"}`);
  return res;
}

const reais = (n) => "R$ " + Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function mensagemEstoque(e) {
  const t = e.totais, q = e.quando;
  const L = [`📦 *Estoque da loja em valor* · ${q.slice(8, 10)}/${q.slice(5, 7)} às ${q.slice(11, 16)}`, "", `A preço de custo: *${reais(t.custo)}*`, `A preço de venda: *${reais(t.venda)}*`, "", `${t.produtos} produtos com estoque.`];
  if (t.negativos) L.push(`⚠️ ${t.negativos} com estoque negativo no Linx, que tiram ${reais(-t.negCusto)} do custo.`);
  if (t.custoMaior) L.push(`⚠️ ${t.custoMaior} com custo maior que o preço de venda (conferir o cadastro).`);
  if (t.semCusto) L.push(`⚠️ ${t.semCusto} sem custo cadastrado.`);
  return L.join("\n");
}

// manda ao site; "semTela" = o site no ar ainda não tem a parte do estoque em valor
export async function enviarEstoqueAoSite(e, env) {
  const url = (env.SITE_URL || "").replace(/\/+$/, "");
  if (!url || !env.ROBO_TOKEN) throw new Error("faltam SITE_URL e/ou ROBO_TOKEN no GitHub");
  const r = await fetch(url + "/api/robo/estoque", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-robo-token": env.ROBO_TOKEN },
    body: JSON.stringify({ quando: e.quando, status: e.status, totais: e.totais, itens: e.itens.map((x) => [x.cod, x.nome, x.q, x.venda, x.artigo]) }),
  });
  const j = await r.json().catch(() => ({}));
  if (r.ok) return { ok: true };
  if (r.status === 404 || (r.status === 401 && !/rob[ôo]/i.test(j.erro || ""))) return { ok: false, semTela: true };
  throw new Error(`o site respondeu ${r.status}: ${j.erro || ""}`);
}
