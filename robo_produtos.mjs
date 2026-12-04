// Coletor de produtos (SÓ LÊ): lista os produtos do Zé e do iFood e salva em diagnostico-produtos/.
// Não liga nem desliga nada.
import { chromium } from "playwright";
import fs from "node:fs";
import zlib from "node:zlib";
const env = process.env;
const BASE = (env.ZE_URL || "https://seu.ze.delivery").replace(/\/+$/, "");
const DIR = "diagnostico-produtos";
fs.mkdirSync(DIR, { recursive: true });
const esp = (ms) => new Promise((r) => setTimeout(r, ms));
const limpa = (t) => String(t || "").replace(/[    ​]/g, " ").replace(/[ \t]+/g, " ").trim();

// acha cada interruptor (ligado/desligado) e sobe até a linha do produto
const lerLinhas = (page) =>
  page.evaluate(() => {
    const sw = [...document.querySelectorAll('input[type=checkbox], [role=switch], [aria-checked]')];
    const out = [];
    const vistos = new Set();
    for (const s of sw) {
      let el = s, linha = null;
      for (let i = 0; i < 8 && el && el.parentElement; i++) {
        el = el.parentElement;
        const t = (el.innerText || "").trim();
        if (t.length > 15 && /R\$/.test(t)) { linha = el; break; }
      }
      if (!linha) continue;
      const texto = linha.innerText.trim();
      if (vistos.has(texto)) continue;
      vistos.add(texto);
      const ativo = s.checked === true || s.getAttribute("aria-checked") === "true" || s.getAttribute("data-state") === "checked";
      out.push({ texto, ativo, html: out.length < 3 ? linha.outerHTML.slice(0, 3000) : undefined });
    }
    return out;
  });

async function foto(page, nome) { await page.screenshot({ path: `${DIR}/${nome}.png`, fullPage: true }).catch(() => {}); }

async function zeColeta(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: "pt-BR" });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector("input[type=password]", { timeout: 60000 });
  const email = page.locator("input[type=email], input[name*=mail i], input[id*=mail i]").first();
  const campo = (await email.count()) ? email : page.locator("input:not([type=password]):not([type=checkbox]):not([type=hidden])").first();
  await campo.fill(env.ZE_USUARIO);
  await page.locator("input[type=password]").first().fill(env.ZE_SENHA);
  await page.getByRole("button", { name: /entrar/i }).first().click();
  for (let i = 0; i < 40 && /\/login/.test(page.url()); i++) await esp(1000);
  if (/\/login/.test(page.url())) throw new Error("Zé: não consegui entrar (ZE_USUARIO/ZE_SENHA)");
  await esp(2500);
  const todos = [];
  const vistos = new Set();
  for (let p = 1; p <= 10; p++) {
    await page.goto(`${BASE}/inventory?page=${p}&perPage=50`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await esp(4000);
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 2500); await esp(500); }
    await foto(page, `ze-pagina-${p}`);
    if (p === 1) fs.writeFileSync(`${DIR}/ze-pagina-1.html`, await page.content());
    const linhas = await lerLinhas(page);
    const novas = linhas.filter((l) => !vistos.has(l.texto));
    novas.forEach((l) => vistos.add(l.texto));
    console.log(`Zé página ${p}: ${linhas.length} linhas, ${novas.length} novas`);
    todos.push(...novas);
    if (!novas.length) break;
  }
  await ctx.close();
  return todos;
}

async function ifoodColeta(browser) {
  if (!env.IFOOD_SESSAO) throw new Error("falta o segredo IFOOD_SESSAO");
  let bruto = Buffer.from(env.IFOOD_SESSAO.trim(), "base64");
  if (bruto[0] === 0x1f && bruto[1] === 0x8b) bruto = zlib.gunzipSync(bruto); // formato reduzido (gzip)
  const estado = JSON.parse(bruto.toString("utf8"));
  const ctx = await browser.newContext({ storageState: estado, viewport: { width: 1400, height: 1000 }, locale: "pt-BR" });
  const page = await ctx.newPage();
  await page.goto("https://portal.ifood.com.br/catalog/items/active", { waitUntil: "domcontentloaded", timeout: 60000 });
  await esp(6000);
  if (/login|signin|auth/i.test(page.url())) { await foto(page, "ifood-sessao-expirada"); throw new Error("iFood: sessão expirou. Rode salvar_sessao_ifood.mjs de novo e atualize o segredo IFOOD_SESSAO."); }
  // fecha avisos/novidades do portal (ex.: "Conheça iFood IA") que cobrem a lista
  for (let i = 0; i < 4; i++) {
    const fechar = page.getByText(/^(Pular|Fechar|Agora não|Entendi)$/i).first();
    if (!(await fechar.count())) break;
    await fechar.click({ timeout: 3000 }).catch(() => {});
    await esp(1500);
  }
  await page.getByText(/^Todos$/).first().click({ timeout: 8000 }).catch(() => {});
  await esp(3000);
  await foto(page, "ifood-inicio");
  fs.writeFileSync(`${DIR}/ifood-pagina.html`, await page.content());
  const todos = [];
  const vistos = new Set();
  let semNovas = 0;
  for (let i = 0; i < 60 && semNovas < 3; i++) {
    const linhas = await lerLinhas(page);
    const novas = linhas.filter((l) => !vistos.has(l.texto));
    novas.forEach((l) => vistos.add(l.texto));
    todos.push(...novas);
    semNovas = novas.length ? 0 : semNovas + 1;
    // rola a lista (a rolagem pode ser de um painel interno) e tenta "próxima página"
    await page.evaluate(() => {
      document.querySelectorAll("*").forEach((e) => { if (e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop += 1500; });
      window.scrollBy(0, 1500);
    });
    const prox = page.locator('button[aria-label*="róxima" i], button:has-text("Próxima"), [aria-label*="next" i]').first();
    if (await prox.count() && (await prox.isEnabled().catch(() => false))) { await prox.click().catch(() => {}); await esp(2500); } else await esp(1200);
  }
  console.log(`iFood: ${todos.length} produtos lidos`);
  await foto(page, "ifood-fim");
  await ctx.close();
  return todos;
}

const browser = await chromium.launch({ headless: true });
const res = { quando: new Date().toISOString(), ze: null, ifood: null, erros: [] };
for (const [nome, fn] of [["ze", zeColeta], ["ifood", ifoodColeta]]) {
  try { res[nome] = (await fn(browser)).map((l) => ({ ...l, texto: limpa(l.texto) })); }
  catch (e) { console.error(nome + ":", e.message); res.erros.push(`${nome}: ${e.message}`); }
}
await browser.close();
fs.writeFileSync(`${DIR}/produtos.json`, JSON.stringify(res, null, 1));
const n = (a) => (a ? `${a.length} (${a.filter((x) => x.ativo).length} ativos)` : "falhou");
console.log(`Zé: ${n(res.ze)} · iFood: ${n(res.ifood)}`);
if (res.erros.length) process.exit(1);
