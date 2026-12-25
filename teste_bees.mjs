// Só abre a página de entrada do BEES, sem digitar nada, para ver se a nuvem do GitHub é bloqueada.
import { chromium } from "playwright";
const b = await chromium.launch();
const p = await (await b.newContext({ locale: "pt-BR" })).newPage();
const r = await p.goto("https://mybees.com.br/", { waitUntil: "domcontentloaded", timeout: 60000 });
console.log("inicio:", r.status(), await p.title());
await p.waitForTimeout(6000);
const e = p.getByText("Entrar", { exact: true }).first();
console.log("botao Entrar:", await e.isVisible().catch(() => false));
await e.click({ timeout: 10000 }).catch((x) => console.log("clique:", String(x).slice(0, 120)));
await p.waitForTimeout(12000);
console.log("tela:", new URL(p.url()).host, await p.title());
console.log("campo senha:", await p.locator("input[type=password]").first().isVisible().catch(() => false));
console.log("captcha na tela:", await p.evaluate(() => typeof window.grecaptcha !== "undefined" || !!document.querySelector("iframe[src*=captcha]")));
console.log("texto:", (await p.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").slice(0, 300));
await b.close();
