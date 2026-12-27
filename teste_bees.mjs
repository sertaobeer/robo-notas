// TEMPORÁRIO: só abre o carrinho e conta (não muda nada). O log é público: só contagens e nomes técnicos.
import { chromium } from "playwright";
import { entrarNoBees, semCookies, travarFechamento, lerCarrinho } from "./bees.mjs";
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
  for (const s of [3, 5, 8]) { await p.waitForTimeout(s * 1000); await olhar("espera " + s); }
  const cab = p.locator("button:has([data-testid^=cart-header-])");
  for (let i = 0, n = await cab.count(); i < n; i++) { await cab.nth(i).click({ timeout: 5000 }).catch(() => console.log("clique falhou", i)); await p.waitForTimeout(5000); await olhar("abre " + i); await p.mouse.wheel(0, 6000); await p.waitForTimeout(2500); await olhar("rola " + i); }
  const r = await lerCarrinho(p); console.log("leitura do robô:", r ? Object.keys(r).length : "nada");
} catch (e) { console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 100)); } finally { await b.close(); }
