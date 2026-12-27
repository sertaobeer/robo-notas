// TEMPORÁRIO: só abre o carrinho e conta (não muda nada). O log é público: só contagens e nomes técnicos.
import { chromium } from "playwright";
import { entrarNoBees, semCookies, travarFechamento } from "./bees.mjs";
const SITE = "https://mybees.com.br/";
const b = await chromium.launch();
try {
  const ctx = await b.newContext({ locale: "pt-BR", timezoneId: "America/Fortaleza", viewport: { width: 1366, height: 900 } });
  await travarFechamento(ctx);
  const p = await ctx.newPage();
  await entrarNoBees(p, process.env.BEES_USUARIO, process.env.BEES_SENHA);
  await p.waitForTimeout(3000); await semCookies(p);
  await p.goto(SITE + "truck", { waitUntil: "domcontentloaded" });
  const olhar = (q) => p.evaluate(() => ({
    lojas: [...document.querySelectorAll("[id^=cart_]")].filter((e) => !/^cart_product_/.test(e.id)).length,
    cabecas: document.querySelectorAll("[data-testid^=cart-header-]").length,
    botoesCabeca: [...document.querySelectorAll("[id^=cart_] button")].filter((x) => x.querySelector("[data-testid^=cart-header-]")).map((x) => x.getAttribute("aria-expanded")),
    produtos: document.querySelectorAll("[id^=cart_product_]").length,
    ids: [...new Set([...document.querySelectorAll("[data-testid]")].map((e) => e.dataset.testid.replace(/[0-9a-f-]{8,}|\d+/gi, "#")))].slice(0, 60).join(" "),
    mais: [...document.querySelectorAll("button")].filter((x) => /ver (mais|todos)|mostrar|carregar/i.test(x.textContent)).length,
  })).then((x) => console.log(q, JSON.stringify(x)));
  p.on("pageerror", (e) => console.log("erro da página", e.name));
  p.on("response", (r) => { if (r.status() >= 400 && /mybees/.test(r.url())) console.log("falhou", r.status(), new URL(r.url()).pathname.replace(/[0-9a-f-]{8,}|\d+/gi, "#")); });
  const conta = (q) => p.evaluate(() => { const n = {}; for (const e of document.querySelectorAll("[id^=cart_]")) { const k = e.id.replace(/^(cart_[a-z]*_?).*/i, "$1").slice(0, 20); n[k] = (n[k] || 0) + 1; } return { n, altura: document.body.scrollHeight, esqueleto: document.querySelectorAll("[data-testid^=skeleton],[class*=skeleton i],[aria-busy=true]").length, linhas: document.querySelectorAll("[data-testid=cart-item-quantity]").length }; }).then((x) => console.log(q, JSON.stringify(x)));
  await p.waitForTimeout(9000);
  const cab = p.locator("button:has([data-testid^=cart-header-])");
  await conta("espera");
  // direto no segundo, com a página recém-aberta e tempo de sobra
  for (const i of [1, 0]) {
    if (i === 0) { await p.reload({ waitUntil: "domcontentloaded" }); await p.waitForTimeout(9000); }
    await cab.nth(i).click({ timeout: 5000 }).catch(() => console.log("clique falhou", i));
    for (const s of [2, 5, 8, 12]) { await p.waitForTimeout(s * 1000); await conta("abre " + i + " +" + s); }
  }
} catch (e) { console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 100)); } finally { await b.close(); }
