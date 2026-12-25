// Vendas por produto · Sertão Beer (Linx Empório): Relatórios → Vendas → Realizadas (Sintético).
// Só lê: não altera nada no Linx. O login é o mesmo do robo.mjs (MODO=compras).
// ATENÇÃO: o repositório é público e o log também. No log só contagens e nomes de campos, nunca valores.
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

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
async function quadroRealizadas(nav) {
  for (const f of nav.page.frames()) {
    const ok = await f.evaluate(() => { const t = document.body ? document.body.innerText : ""; return /Mostrar Compras/i.test(t) && /Dia Fiscal/i.test(t); }).catch(() => false);
    if (ok) return f;
  }
  return null;
}
async function abrirRealizadas(nav, foto, aj) {
  for (let t = 0; t < 4; t++) {
    await aj.abrirMenu(nav, "Relatórios", true);
    await aj.clicarTexto(nav, "Relatórios");
    await esperar(900);
    await clicarNoMenu(nav, "Vendas", t % 2 === 0);
    await esperar(900);
    await clicarNoMenu(nav, "Realizadas", t % 2 === 0);
    for (let i = 0; i < 40; i++) {
      const fr = await quadroRealizadas(nav);
      if (fr) { await esperar(1500); await foto("V1. Vendas → Realizadas aberto"); return fr; }
      await esperar(500);
    }
    await aj.fecharAvisos(nav);
  }
  throw new Error("o relatório Vendas → Realizadas não abriu");
}
const br = (iso) => iso.split("-").reverse().join("/");
// preenche um campo pelo id digitando como pessoa e confere
async function por(fr, id, valor) {
  const l = fr.locator("#" + id);
  await l.click({ clickCount: 3, timeout: 5000 }).catch(() => {});
  await l.pressSequentially(valor.replace(/\D/g, ""), { delay: 40 }).catch(() => {});
  return fr.evaluate(({ id, v }) => {
    const i = document.getElementById(id);
    if (!i) return "";
    if (i.value !== v) i.value = v;
    for (const ev of ["input", "change", "blur"]) i.dispatchEvent(new Event(ev, { bubbles: true }));
    return i.value;
  }, { id, v: valor });
}
const numero = (x) => { const t = String(x ?? "").replace(/[^\d,.-]/g, ""); return /\d/.test(t) ? Number(t.replace(/\./g, "").replace(",", ".")) : null; };
// só as linhas novas: as da pesquisa anterior ficam marcadas e não contam
const lerTabela = (fr) =>
  fr.evaluate(() => [...document.querySelectorAll("tr:not([data-velha])")].filter((tr) => !tr.querySelector("tr")).map((tr) => [...tr.children].map((td) => (td.textContent || "").replace(/\s+/g, " ").trim()))).catch(() => []);

// A tabela vem em grupos de 3 linhas: nome do produto, títulos ("Quantidade", ...) e valores (a quantidade é a 1ª coluna)
export function lerProdutosVendidos(linhas) {
  const soma = new Map();
  let titulos = 0;
  for (let i = 1; i < linhas.length - 1; i++) {
    if (linhas[i][0] !== "Quantidade") continue;
    titulos++;
    const nome = (linhas[i - 1] || []).join(" ").trim(), q = numero(linhas[i + 1][0]);
    if (!nome || linhas[i - 1].length !== 1 || q == null) throw new Error("o relatório Vendas → Realizadas mudou de formato");
    soma.set(nome, (soma.get(nome) || 0) + q);
  }
  if (!titulos) throw new Error("o relatório Vendas → Realizadas não mostrou produtos");
  return [...soma].map(([nome, q]) => ({ nome, q }));
}

// pesquisa um período (datas AAAA-MM-DD, dias inteiros) agrupado por Produto
async function pesquisar(nav, fr, foto, de, ate) {
  const agrupou = await fr.evaluate(() => {
    document.querySelectorAll("tr").forEach((tr) => tr.setAttribute("data-velha", "1"));
    const s = document.getElementById("cmbAgruparPor");
    const o = s && [...s.options].find((x) => x.text.trim().toLowerCase() === "produto");
    if (!o) return false;
    s.value = o.value;
    s.dispatchEvent(new Event("change", { bubbles: true }));
    try { window.jQuery(s).multiselect("refresh"); } catch { /* combo comum */ }
    return true;
  });
  if (!agrupou) throw new Error('não achei "Agrupar por: Produto" no relatório de vendas');
  const quero = [["txtVeDoDtaIni", br(de)], ["txtHoraIni", "00:00:00"], ["txtVeDoDtaFim", br(ate)], ["txtHoraFim", "23:59:59"]];
  for (const [id, v] of quero) await por(fr, id, v);
  await nav.page.keyboard.press("Escape").catch(() => {});
  const ficou = await fr.evaluate((ids) => ids.map((id) => (document.getElementById(id) || {}).value || ""), quero.map((x) => x[0]));
  if (quero.some(([, v], i) => ficou[i] !== v)) throw new Error(`o Linx não aceitou o período: ficou ${ficou.join(" ")}`);
  const alertas0 = nav.alertas.length;
  await fr.locator("#btnPesquisar").click({ timeout: 5000 });
  let linhas = [], antes = -1, iguais = 0;
  for (let i = 0; i < 90; i++) {
    await esperar(1000);
    linhas = await lerTabela(fr);
    const n = linhas.filter((l) => l[0] === "Quantidade").length;
    iguais = n && n === antes ? iguais + 1 : 0;
    if (iguais >= 3) break;
    antes = n;
  }
  await foto(`V2. Realizadas ${br(de)} a ${br(ate)}`);
  if (nav.alertas.length > alertas0) console.log("  aviso do Linx: " + nav.alertas.slice(alertas0).join(" | ").slice(0, 150));
  return lerProdutosVendidos(linhas);
}
export async function lerVendasLinx(nav, foto, aj, periodos) {
  const fr = await abrirRealizadas(nav, foto, aj);
  const out = [];
  for (const p of periodos) {
    const itens = await pesquisar(nav, fr, foto, p.de, p.ate);
    console.log(`  vendas de ${br(p.de)} a ${br(p.ate)}: ${itens.length} produtos`);
    out.push(itens);
  }
  return out;
}
