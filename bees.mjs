// BEES (parceiro Ambev) · Sertão Beer: entrada na conta pela nuvem (GitHub Actions).
// NUNCA finaliza pedido. Se o BEES pedir código ou captcha, para e avisa: não tenta contornar.
// ATENÇÃO: o repositório é público e o log também. No log só o resultado, nunca valores, telas ou dados da conta.
import crypto from "node:crypto";
import zlib from "node:zlib";
import { chromium } from "playwright";

const SITE = "https://mybees.com.br/";
const CHAVE_PUBLICA = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmCaWIRD00c4wGQRX85uPMVc4H5UgObhWBH3zkWAvG214Yg6l9MMWzi17E4Ye9IoWO0xOGU6TvdQgvr7kpImm0jJijBqtc58RcQgARwENDC5+ZT0QMJppc6wvqEGWmsVMO6NlogQtxdJhIIa+f9U2QQkvcy+/W5PTngnWKpIQLm95Jmb6HygZdRwNw1aN8M/E1pxkEihgODhcEIziimj/ND9P6KMKW6OarKNJfzsnWMfJDYTCW7AIraBIWwtwQWgu3++0q9xtw2cfMdHu1U5xvIdKMTIZ2Vtz6eajyTt+GTdctByOfZXp/GFIaZTPmqqrbGVkxaNrDzdh6gPZzxX7jQIDAQAB";
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// telas do teste saem cifradas: só quem tem a chave particular consegue abrir
export function cifrar(obj) {
  const chave = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", chave, iv);
  const corpo = Buffer.concat([c.update(zlib.gzipSync(JSON.stringify(obj))), c.final()]);
  const pub = `-----BEGIN PUBLIC KEY-----\n${CHAVE_PUBLICA.match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----\n`;
  const b64 = Buffer.concat([crypto.publicEncrypt(pub, chave), iv, corpo, c.getAuthTag()]).toString("base64");
  for (let i = 0; i < b64.length; i += 4000) console.log("CIFRA " + b64.slice(i, i + 4000));
}

export async function tela(page, nome, comHtml) {
  const foto = await page.screenshot({ type: "jpeg", quality: 45 }).then((b) => b.toString("base64")).catch(() => "");
  const texto = await page.evaluate(() => document.body.innerText.slice(0, 6000)).catch(() => "");
  const campos = await page.evaluate(() => [...document.querySelectorAll("input,button,[role=button],a[data-testid]")].slice(0, 250).map((e) => ({
    t: e.tagName, tipo: e.type, id: e.id, nome: e.name, dt: e.getAttribute("data-testid"), rot: e.getAttribute("aria-label"),
    txt: (e.innerText || e.placeholder || "").trim().slice(0, 60), ve: !!e.offsetParent,
  }))).catch(() => []);
  const html = comHtml ? await page.evaluate(() => (document.querySelector("main") || document.body).outerHTML.replace(/<(script|style|svg)[\s\S]*?<\/\1>/g, "").slice(0, 120000)).catch(() => "") : "";
  const u = new URL(page.url());
  return { nome, onde: u.host + u.pathname, foto, texto, campos, html };
}

async function situacao(page) {
  const host = new URL(page.url()).host;
  const captcha = await page.locator("iframe[src*='captcha/'][src*='bframe'], iframe[src*='hcaptcha'], iframe[src*='challenges.cloudflare']").first().isVisible().catch(() => false);
  if (captcha) return "captcha";
  const senha = await page.locator("input[type=password]").first().isVisible().catch(() => false);
  const texto = await page.evaluate(() => document.body.innerText).catch(() => "");
  if (/c[óo]digo de (verifica|seguran|confirma|acesso)|digite o c[óo]digo|enviamos um c[óo]digo|verification code/i.test(texto) && !senha) return "codigo";
  if (senha && /incorret|inv[áa]lid|n[ãa]o encontr|bloquead|tente novamente|n[ãa]o reconhec/i.test(texto)) return "recusado";
  if (/(^|\.)mybees\.com\.br$/.test(host) && !senha) {
    const entrar = await page.getByText("Entrar", { exact: true }).first().isVisible().catch(() => false);
    if (!entrar && texto.trim().length > 200) return "entrou";
  }
  return "";
}

// Uma tentativa só: repetir senha pode bloquear a conta.
export async function entrarNoBees(page, usuario, senha, fotos = []) {
  await page.goto(SITE, { waitUntil: "domcontentloaded", timeout: 60000 });
  const entrar = page.getByText("Entrar", { exact: true }).first();
  await entrar.waitFor({ state: "visible", timeout: 30000 });
  await entrar.click();
  const campoSenha = page.locator("input[type=password]:visible").first();
  await campoSenha.waitFor({ timeout: 45000 });
  await esperar(1500);
  fotos.push(await tela(page, "entrada"));
  if (!usuario || !senha) return "sem-segredo";
  await page.locator("#signInName").fill(usuario);
  await campoSenha.fill(senha);
  await page.locator("#continueNew").click();
  for (let i = 0; i < 30; i++) {
    await esperar(2000);
    const s = await situacao(page);
    if (s) return s;
  }
  return "nao-sei";
}

// O código que o BEES mandou e o Tálisson digitou no site. Uma tentativa só.
export async function digitarCodigo(page, codigo) {
  const campo = page.locator("input:visible:not([type=password]):not([type=checkbox]):not([type=radio]):not([type=hidden])").first();
  await campo.click({ timeout: 15000 });
  await page.keyboard.type(codigo, { delay: 80 }); // serve para um campo só ou um por número
  const ir = page.getByRole("button", { name: /verificar|confirmar|continuar|enviar c[óo]digo$|entrar/i }).first();
  await ir.click({ timeout: 5000 }).catch(() => page.keyboard.press("Enter"));
  let s = "";
  for (let i = 0; i < 30; i++) {
    await esperar(2000);
    s = await situacao(page);
    if (s && s !== "codigo") return s;
  }
  return s || "nao-sei";
}

// Recusa os cookies opcionais; o aviso cobre os botões de baixo.
export async function semCookies(page) {
  await page.locator("#onetrust-reject-all-handler").click({ timeout: 4000 }).catch(() => {});
}

// Lê os produtos da busca: nome, medida, vendedor e se tem estoque.
export async function buscar(page, texto) {
  await page.goto(SITE + "catalogsearch/result?q=" + encodeURIComponent(texto), { waitUntil: "domcontentloaded", timeout: 60000 });
  const cartao = page.locator("#plp_table_scroll_region a[href^='/product/']");
  for (let i = 0; i < 24; i++) {
    if (await cartao.locator("span[title]").count().catch(() => 0)) break;
    if (/n[ãa]o encontramos|nenhum resultado|0 resultados/i.test(await page.evaluate(() => document.body.innerText).catch(() => ""))) return [];
    await esperar(500);
  }
  await esperar(700);
  return page.evaluate(() => [...document.querySelectorAll("#plp_table_scroll_region a[href^='/product/']")].map((a) => {
    const c = a.parentElement, spans = [...a.querySelectorAll("span")].map((s) => s.textContent.trim());
    return {
      nome: (a.querySelector("span[title]") || {}).title || "",
      embalagem: spans.filter((t) => /unidade/i.test(t))[0] || "",
      vendedor: ((c.innerText.match(/Vendido por:\s*(.+)/) || [])[1] || "").trim(),
      retornavel: !!a.querySelector("[title='Item retornável']"),
      semEstoque: !!a.querySelector("[data-testid=badge-out-of-stock]"),
      botao: !!c.querySelector("[data-testid=add-button]"),
      id: a.getAttribute("href").split("?")[0],
    };
  })).catch(() => []);
}

// Trava de segurança: o robô nunca clica em continuar/finalizar, e qualquer envio para a tela de fechamento é cortado aqui.
export async function travarFechamento(ctx) {
  await ctx.route(/checkout|place-?order|submit-?order|order-service/i, (rota) => (rota.request().method() === "GET" ? rota.continue() : rota.abort()));
}

// Deixa o produto com a quantidade pedida (não soma ao que já estava). Devolve quanto ficou e o máximo que o BEES deixa.
export async function porNoCarrinho(page, texto, id, quantidade) {
  if (!(await buscar(page, texto)).some((c) => c.id === id)) throw new Error("o produto não apareceu de novo na busca");
  // a tela aparece antes de estar pronta: clicar cedo muda o número na tela, mas o BEES não recebe nada
  await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
  await esperar(1500);
  const cartao = page.locator("#plp_table_scroll_region > div").filter({ has: page.locator(`a[href^="${id}"]`) }).first();
  const campo = cartao.locator("[data-testid=input-quantity]"), lista = cartao.locator("[data-testid=quantity-dropdown]");
  const espera = (ms = 8000) => page.waitForResponse((r) => /cart-service/.test(r.url()) && r.request().method() !== "GET", { timeout: ms }).then((r) => r.ok()).catch(() => false);
  const mais = cartao.locator("[data-testid=add-button]"), canto = cartao.locator("[data-testid=plp-vendor-manufacturer-stack] + div");
  // já escolhido numa lista: aparece só o número com um "certo"; tocar nele abre a lista de novo
  if (!(await campo.count()) && !(await lista.count()) && !(await mais.count())) {
    if (Number((await canto.innerText({ timeout: 5000 })).trim()) === quantidade) return { ficou: quantidade, max: 0 };
    await canto.locator("button, [role=button], [data-testid]").first().click({ timeout: 10000 });
    await lista.waitFor({ timeout: 10000 });
  } else if (!(await campo.count()) && !(await lista.count())) {
    const ok = espera(4000);
    await mais.click({ timeout: 10000 });
    const entrou = await ok;
    await campo.or(lista).first().waitFor({ timeout: 10000 });
    // às vezes o "+" só mostra o número na tela e não avisa o BEES: escrever outro número e voltar faz ele avisar
    if (!entrou && !(await lista.count())) {
      const denovo = espera();
      await campo.fill(String(quantidade + 1));
      await campo.press("Tab");
      if (!(await denovo)) throw new Error("o BEES não confirmou o produto no carrinho");
      await esperar(800);
    }
  }
  // alguns fornecedores (Donizete) usam uma lista de quantidades em vez do campo de digitar
  if (await lista.count()) {
    const atual = async () => Number(((await lista.innerText()).match(/\d+/) || [0])[0]);
    if ((await atual()) === quantidade) return { ficou: quantidade, max: 0 };
    await lista.locator("[aria-haspopup=menu]").or(lista).first().click({ timeout: 10000 });
    const opcoes = page.locator("[role=menu] [role^=menuitem]");
    await opcoes.first().waitFor({ timeout: 10000 });
    const textos = (await opcoes.allInnerTexts()).map((t) => t.trim());
    // só vende de tanto em tanto (ex.: de 6 em 6): pega o primeiro número que cobre a quantidade
    const n = textos.findIndex((t) => /^\d+$/.test(t) && Number(t) >= quantidade);
    if (n < 0) throw new Error("a lista de quantidades não chega ao número pedido");
    if ((await atual()) === Number(textos[n])) { await page.keyboard.press("Escape"); return { ficou: Number(textos[n]), max: 0 }; }
    const ok = espera();
    await opcoes.nth(n).click({ timeout: 10000 });
    if (!(await ok)) throw new Error("o BEES não confirmou a quantidade");
    await esperar(800);
    return { ficou: Number(textos[n]), max: 0 };
  }
  const max = Number(await campo.getAttribute("max")) || 0;
  const alvo = max ? Math.min(quantidade, max) : quantidade;
  if (Number(await campo.inputValue()) !== alvo) {
    const ok = espera();
    await campo.fill(String(alvo));
    await campo.press("Tab");
    if (!(await ok)) throw new Error("o BEES não confirmou a quantidade");
  }
  await esperar(800);
  return { ficou: Number(await campo.inputValue()) || 0, max };
}

// O que está mesmo no carrinho, por produto. Se a página não abrir ou um fornecedor não mostrar tudo, devolve null.
export async function lerCarrinho(page) {
  const lojas = page.locator("[id^=cart_] button:has([data-testid^=cart-header-])"), itens = page.locator("[id^=cart_product_]");
  const abrir = async () => {
    await page.goto(SITE + "truck", { waitUntil: "domcontentloaded", timeout: 60000 });
    await lojas.first().waitFor({ timeout: 20000 }).catch(() => {});
    await esperar(3000);
  };
  const ler = () => page.evaluate(() => [...document.querySelectorAll("[id^='cart_product_']")].map((e) => {
    const campo = e.querySelector("[data-testid=product-picker-quantity] input"), botao = e.querySelector("[data-testid=cart-item-quantity] button span");
    return ["/product/" + e.id.slice(13), Number(campo ? campo.value : botao ? botao.textContent : 0) || 0];
  }));
  await abrir();
  const tudo = {}, n = await lojas.count();
  // cada fornecedor é uma sanfona. Abrir uma depois da outra deixa a segunda vazia: recarrega a página para cada uma
  for (let i = 0; i < n; i++) {
    let linhas = [];
    for (let t = 0; t < 2 && !linhas.length; t++) {
      if (i || t) await abrir();
      if (!(await itens.count())) await lojas.nth(i).click({ timeout: 8000 }).catch(() => {});
      await itens.first().waitFor({ timeout: 10000 }).catch(() => {});
      await esperar(1500);
      linhas = await ler();
    }
    if (!linhas.length) return null;
    // mostra 30 por página
    for (let pg = 2; pg < 20; pg++) {
      const link = page.locator("[id^=cart_] .bees-pagination span.bees-pagination-link").filter({ hasText: new RegExp(`^\\s*${pg}\\s*$`) }).first();
      if (!(await link.count())) break;
      const antes = JSON.stringify(await ler());
      await link.click({ timeout: 8000 });
      let nova = antes;
      for (let k = 0; k < 20 && (nova === antes || nova === "[]"); k++) { await esperar(500); nova = JSON.stringify(await ler()); }
      if (nova === antes || nova === "[]") return null;
      await esperar(1000);
      linhas.push(...(await ler()));
    }
    // o mesmo produto pode vir em duas linhas: soma
    for (const [id, q] of linhas) tudo[id] = (tudo[id] || 0) + q;
  }
  return Object.keys(tudo).length ? tudo : null;
}
