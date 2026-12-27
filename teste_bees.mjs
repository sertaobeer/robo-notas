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
  await p.goto(SITE + "truck", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(9000);
  await p.locator("button:has([data-testid^=cart-header-])").nth(1).click(); await p.waitForTimeout(6000);
  console.log("leitura", JSON.stringify(await p.evaluate(() => {
    const limpo = (s) => (s || "").replace(/[0-9a-f-]{8,}/gi, "#").slice(0, 60);
    const itens = [...document.querySelectorAll("[id^=cart_product_]")], fim = itens[itens.length - 1].getBoundingClientRect().bottom;
    return {
      nav: [...document.querySelectorAll("nav,[role=navigation],[class*=paginat i],[data-testid*=pag i],[aria-label*='página' i],[aria-label*=page i],[aria-label*=next i],[aria-label*='próxim' i]")].slice(0, 12).map((e) => [e.tagName, limpo(e.dataset.testid), limpo(e.getAttribute("aria-label")), e.disabled || false].join("|")),
      depois: [...document.querySelectorAll("button,a[role=button],select")].filter((e) => { const r = e.getBoundingClientRect(); return r.top > fim - 40 && r.top < fim + 500; }).slice(0, 15).map((e) => [e.tagName, limpo(e.dataset.testid), limpo(e.getAttribute("aria-label")), /^\s*[\d›»>]{1,3}\s*$/.test(e.textContent) ? e.textContent.trim() : "texto " + e.textContent.length].join("|")),
      repetidos: itens.length - new Set(itens.map((e) => e.id)).size,
    };
  })));
} catch (e) { console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 100)); } finally { await b.close(); }
