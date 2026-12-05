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


// Zé: cada linha é [data-testid=inventory-table-row]; o interruptor é <hexa-v2-toggle data-testid="product-availability-toggle-ID">
const lerLinhasZe = (page) =>
  page.evaluate(() => {
    const estadoToggle = (t) => {
      const raiz = t.shadowRoot;
      const cand = [t, ...(raiz ? raiz.querySelectorAll("input,[role=switch],[aria-checked],button,div,span") : [])];
      for (const c of cand) {
        if (c.checked === true) return true;
        const ac = c.getAttribute && c.getAttribute("aria-checked");
        if (ac === "true") return true;
        if (ac === "false") return false;
      }
      for (const a of ["checked", "value", "active", "selected"]) {
        const v = t.getAttribute(a);
        if (v !== null) return v !== "false" && v !== "0";
      }
      if (typeof t.checked === "boolean") return t.checked;
      if (typeof t.value !== "undefined" && t.value !== "") return t.value === true || t.value === "true";
      const cls = (raiz ? raiz.innerHTML : "") + " " + t.className;
      return /checked|\bon\b|active/i.test(cls) ? true : null;
    };
    const out = [];
    document.querySelectorAll('[data-testid="inventory-table-row"]').forEach((row, i) => {
      const t = row.querySelector('[data-testid^="product-availability-toggle-"]');
      if (!t) return;
      const id = t.getAttribute("data-testid").replace("product-availability-toggle-", "");
      const nome = row.querySelector("img")?.alt || "";
      out.push({
        id, nome, ativo: estadoToggle(t), texto: (row.innerText || "").trim() || nome,
        debug: i < 3 ? { toggleHtml: t.outerHTML, shadow: t.shadowRoot ? t.shadowRoot.innerHTML.slice(0, 1500) : null, props: { checked: t.checked, value: t.value } } : undefined,
      });
    });
    return out;
  });


// iFood: cada produto é <tr data-testid="product-row-UUID">; o interruptor "Em venda" é o ÚLTIMO input checkbox da linha
// (o primeiro, name="select-products", é só a caixinha de seleção).
const lerLinhasIfood = (page) =>
  page.evaluate(() => {
    const out = [];
    document.querySelectorAll('tr[data-testid^="product-row-"]').forEach((tr, i) => {
      const id = tr.getAttribute("data-testid").replace("product-row-", "");
      const nome = (tr.querySelector("a")?.innerText || "").trim();
      const t = tr.innerText || "";
      const ean = (t.match(/EAN\s*([A-Za-z0-9]+)/) || [])[1] || "";
      const preco = (t.match(/R\$\s*([\d.,]+)/) || [])[1] || "";
      const sw = [...tr.querySelectorAll('input[type=checkbox]')].filter((x) => x.name !== "select-products").pop();
      out.push({ id, nome, ean, preco, ativo: sw ? sw.checked : null, texto: t.replace(/\s+/g, " ").trim(), debug: i < 2 ? { sw: sw ? sw.outerHTML : null } : undefined });
    });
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
  for (let p = 1; p <= 60; p++) {
    await page.goto(`${BASE}/inventory?page=${p}&perPage=50`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await esp(4000);
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 2500); await esp(500); }
    await foto(page, `ze-pagina-${p}`);
    if (p === 1) fs.writeFileSync(`${DIR}/ze-pagina-1.html`, await page.content());
    const linhas = await lerLinhasZe(page);
    const novas = linhas.filter((l) => !vistos.has(l.id));
    novas.forEach((l) => vistos.add(l.id));
    console.log(`Zé página ${p}: ${linhas.length} linhas, ${novas.length} novas`);
    todos.push(...novas);
    if (!novas.length) break;
  }
  await ctx.close();
  return todos;
}

async function ifoodColeta(browser) {
  const b64 = env.IFOOD_SESSAO || (fs.existsSync("ifood-sessao.json") ? fs.readFileSync("ifood-sessao.json").toString("base64") : "");
  if (!b64) throw new Error("falta o segredo IFOOD_SESSAO");
  let bruto = Buffer.from(b64.trim(), "base64");
  if (bruto[0] === 0x1f && bruto[1] === 0x8b) bruto = zlib.gunzipSync(bruto); // formato reduzido (gzip)
  const estado = JSON.parse(bruto.toString("utf8"));
  const ctx = await browser.newContext({ storageState: estado, viewport: { width: 1400, height: 1000 }, locale: "pt-BR" });
  const page = await ctx.newPage();
  await page.goto("https://portal.ifood.com.br/catalog/items/active", { waitUntil: "domcontentloaded", timeout: 60000 });
  // espera até 45s: a página passa por "Carregando..." e redirecionamentos antes de mostrar a lista
  let logado = false, cliqueiAcessar = false;
  for (let i = 0; i < 45 && !logado; i++) {
    await esp(1000);
    logado = (await page.locator('tr[data-testid^="product-row-"], [data-testid="chip-ALL"]').count().catch(() => 0)) > 0;
    if (!logado && !cliqueiAcessar && /\/login/.test(page.url())) {
      const bt = page.getByRole("button", { name: /^Acessar$/ }).first();
      if (await bt.count().catch(() => 0)) { cliqueiAcessar = true; console.log("iFood: tela de entrada; clicando em Acessar (a sessão salva deve entrar sozinha)"); await bt.click({ timeout: 3000 }).catch(() => {}); }
    }
  }
  if (!logado) {
    await foto(page, "ifood-sessao-expirada");
    const texto = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
    fs.writeFileSync(`${DIR}/ifood-sessao-info.json`, JSON.stringify({ url: page.url(), texto, cookies: estado.cookies.map((c) => c.domain + " " + c.name) }, null, 1));
    throw new Error("iFood: não entrei no catálogo em 45s (endereço: " + page.url() + "). Tela: " + texto);
  }
  // fecha avisos/novidades do portal (ex.: "Conheça iFood IA") que cobrem a lista
  const tiraAvisos = async () => {
    for (const rot of ["Pular", "Fechar", "Agora não", "Entendi"]) {
      const bt = page.locator(`button:has-text("${rot}"), a:has-text("${rot}"), [role=button]:has-text("${rot}")`);
      for (let i = 0; i < (await bt.count()); i++) await bt.nth(i).click({ force: true, timeout: 2000 }).catch(() => {});
    }
    // plano B: remove da página qualquer camada de aviso do assistente de IA
    await page.evaluate(() => {
      document.querySelectorAll('[data-testid^="partners-ai-chat"]').forEach((e) => { if (/overlay|onboarding/i.test(e.getAttribute("data-testid"))) e.remove(); });
    }).catch(() => {});
  };
  await tiraAvisos();
  await esp(1500);
  // padrão: só os produtos "Em venda" (rápido). Com o argumento "completo": todos os produtos (1500+, demora).
  const completo = process.argv.includes("completo");
  if (completo) {
    await page.locator('[data-testid="chip-ALL"] label').first().click({ force: true, timeout: 8000 }).catch(() => {});
  } else {
    const soAtivos = async () => {
      await esp(3500);
      const l = await lerLinhasIfood(page);
      return l.length > 0 && l.every((x) => x.ativo === true);
    };
    const metodos = [
      ["clique no texto", () => page.locator('[data-testid="chip-active"] label').first().click({ force: true, timeout: 5000 })],
      ["clique na caixinha", () => page.locator('[data-testid="chip-active"] [role=checkbox]').first().click({ force: true, timeout: 5000 })],
      ["marcar o campo", () => page.locator('[data-testid="chip-active"] input').first().check({ force: true, timeout: 5000 })],
      ["clique pelo código", () => page.evaluate(() => document.querySelector('[data-testid="chip-active"] input')?.click())],
    ];
    let ok = false;
    for (const [nome, fazer] of metodos) {
      await tiraAvisos();
      await fazer().catch((e) => console.log("  (" + nome + " falhou: " + String(e.message).split("\n")[0] + ")"));
      const estados = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid^="chip-"] input')].map((i) => [i.value, i.checked]))).catch(() => ({}));
      console.log(`Filtro: tentei "${nome}" → chips ${JSON.stringify(estados)}`);
      // se "Todos" ficou marcado junto, desmarca
      if (estados.ALL) { await page.locator('[data-testid="chip-ALL"] label').first().click({ force: true, timeout: 3000 }).catch(() => {}); }
      await foto(page, "ifood-filtro-" + nome.replace(/\s/g, "-"));
      if (await soAtivos()) { ok = true; console.log(`Filtro "Em venda" funcionou com: ${nome}`); break; }
    }
    if (!ok) console.log("ATENÇÃO: nenhum jeito de filtrar 'Em venda' funcionou; vou ler a lista como está.");
  }
  await esp(3000);
  await foto(page, "ifood-inicio");
  fs.writeFileSync(`${DIR}/ifood-pagina.html`, await page.content());
  const todos = [];
  const vistos = new Set();
  const maxPag = process.argv.includes("completo") ? 800 : 60;
  for (let pag = 1; pag <= maxPag; pag++) {
    await page.waitForSelector('tr[data-testid^="product-row-"]', { timeout: 20000 }).catch(() => {});
    const linhas = await lerLinhasIfood(page);
    const novas = linhas.filter((l) => !vistos.has(l.id));
    novas.forEach((l) => vistos.add(l.id));
    todos.push(...novas);
    if (pag === 1 || pag % 5 === 0) console.log(`iFood página ${pag}: ${linhas.length} linhas, ${novas.length} novas (total ${todos.length})`);
    const prox = page.locator('[data-testid="page-next"]').first();
    if (!(await prox.count())) { console.log("iFood: fim (não há botão Próximo)"); break; }
    if (await prox.isDisabled().catch(() => true)) { console.log(`iFood: fim na página ${pag} (botão Próximo desligado)`); break; }
    const primeiro = linhas[0]?.id;
    await tiraAvisos();
    await prox.evaluate((el) => el.click()).catch(() => {});
    // espera a lista TROCAR de verdade (a primeira linha muda); se não mudar em 20s, tenta clicar de novo uma vez
    let mudou = false;
    for (let t = 0; t < 2 && !mudou; t++) {
      mudou = await page.waitForFunction((id) => { const r = document.querySelector('tr[data-testid^="product-row-"]'); return r && r.getAttribute("data-testid") !== "product-row-" + id; }, primeiro, { timeout: 20000 }).then(() => true).catch(() => false);
      if (!mudou) await prox.evaluate((el) => el.click()).catch(() => {});
    }
    if (!mudou) { console.log(`iFood: a lista não mudou depois do Próximo na página ${pag}; parei aqui (total ${todos.length}).`); break; }
    await esp(600);
  }
  console.log(`iFood: ${todos.length} produtos lidos, ${todos.filter((x) => x.ativo).length} ativos`);
  if (!process.argv.includes("completo") && todos.some((x) => !x.ativo)) console.log("ATENÇÃO: o filtro 'Em venda' não pegou: vieram produtos desligados.");
  await foto(page, "ifood-fim");
  await ctx.close();
  return todos;
}

const browser = await chromium.launch({ headless: true });
const res = { quando: new Date().toISOString(), ze: null, ifood: null, erros: [] };
const so = process.argv[2] === "completo" ? "" : process.argv[2];
for (const [nome, fn] of [["ze", zeColeta], ["ifood", ifoodColeta]]) {
  if (so && so !== nome) continue;
  try { res[nome] = (await fn(browser)).map((l) => ({ ...l, texto: limpa(l.texto) })); }
  catch (e) { console.error(nome + ":", e.message); res.erros.push(`${nome}: ${e.message}`); }
}
await browser.close();
fs.writeFileSync(`${DIR}/produtos.json`, JSON.stringify(res, null, 1));
const n = (a) => (a ? `${a.length} (${a.filter((x) => x.ativo).length} ativos)` : "falhou");
console.log(`Zé: ${n(res.ze)} · iFood: ${n(res.ifood)}`);
if (res.erros.length) process.exit(1);
