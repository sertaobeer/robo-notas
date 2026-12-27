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
  const r = await lerCarrinho(p); console.log("leitura do robô:", r ? Object.keys(r).length : "nada", "com quantidade:", r ? Object.values(r).filter((x) => x > 0).length : 0);
} catch (e) { console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 100)); } finally { await b.close(); }
