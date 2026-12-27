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
    const curto = (s) => { s = (s || "").trim(); return /^[\d\s\/›»>de-]{1,12}$/.test(s) ? s : "t" + s.length; };
    const desenho = (e, n) => n > 6 ? "" : e.tagName.toLowerCase() + (e.dataset.testid ? "#" + e.dataset.testid.replace(/[0-9a-f-]{8,}/gi, "") : "") + (e.getAttribute("role") ? "@" + e.getAttribute("role") : "") + "." + String(e.className.baseVal ?? e.className).slice(0, 40) + (e.children.length ? "(" + [...e.children].slice(0, 9).map((c) => desenho(c, n + 1)).join(",") + ")" : "=" + curto(e.textContent));
    return [...document.querySelectorAll("[class*=paginat i]")].slice(0, 2).map((e) => ["dentro do carrinho: " + !!e.closest("[id^=cart_]"), desenho(e, 0).slice(0, 1200)]);
  })));
  const campos = await p.evaluate(() => [...document.querySelectorAll("[id^=cart_product_]")].map((e) => e.id)); console.log("leitura ids", campos.length, new Set(campos).size);
} catch (e) { console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 100)); } finally { await b.close(); }
