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
export async function abrirRealizadas(nav, foto, aj) {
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
// nomes dos campos da tela (sem valores digitados), para saber o que preencher
export const mapearCampos = (fr) =>
  fr.evaluate(() => [...document.querySelectorAll("input,select,button,a[id]")].filter((e) => (e.type || "") !== "hidden").map((e) => {
    const r = e.getBoundingClientRect();
    const lab = (e.id && document.querySelector(`label[for="${e.id}"]`)) || e.closest("label");
    const perto = ((lab || e.parentElement || {}).innerText || "").replace(/\s+/g, " ").trim().slice(0, 40);
    return [e.tagName, e.type || "", e.id, r.width > 2 && r.height > 2 ? "visivel" : "oculto", e.checked ? "marcado" : "", e.tagName === "SELECT" ? [...e.options].slice(0, 12).map((o) => (o.selected ? "*" : "") + o.text.trim().slice(0, 25)).join("/") : "", perto].join(" | ");
  }));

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
export const lerTabela = (fr) =>
  fr.evaluate(() => [...document.querySelectorAll("tr")].filter((tr) => !tr.querySelector("tr")).map((tr) => [...tr.children].map((td) => (td.textContent || "").replace(/\s+/g, " ").trim()))).catch(() => []);

// pesquisa um período (datas AAAA-MM-DD, dias inteiros) agrupado por Produto
export async function pesquisar(nav, fr, foto, de, ate) {
  await fr.evaluate(() => {
    const s = document.getElementById("cmbAgruparPor");
    const o = [...s.options].find((x) => x.text.trim().toLowerCase() === "produto");
    s.value = o.value;
    s.dispatchEvent(new Event("change", { bubbles: true }));
    try { window.jQuery(s).multiselect("refresh"); } catch { /* combo comum */ }
  });
  const v = [await por(fr, "txtVeDoDtaIni", br(de)), await por(fr, "txtHoraIni", "00:00:00"), await por(fr, "txtVeDoDtaFim", br(ate)), await por(fr, "txtHoraFim", "23:59:59")];
  await nav.page.keyboard.press("Escape").catch(() => {});
  await fr.locator("#btnPesquisar").click({ timeout: 5000 });
  let linhas = [], antes = -1, iguais = 0;
  for (let i = 0; i < 100; i++) {
    await esperar(1000);
    linhas = await lerTabela(fr);
    const q = await fr.evaluate(() => (document.getElementById("totalQtd") || {}).value || "").catch(() => "");
    const n = linhas.length;
    iguais = q && n > 5 && n === antes ? iguais + 1 : 0;
    if (iguais >= 3) break;
    antes = n;
  }
  await foto(`V2. Realizadas ${br(de)} a ${br(ate)}`);
  const total = await fr.evaluate(() => (document.getElementById("totalQtd") || {}).value || "").catch(() => "");
  return { campos: v, linhas, total };
}
