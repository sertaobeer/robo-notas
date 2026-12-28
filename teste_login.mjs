// TESTE (só no ramo): abre a tela de login do Linx várias vezes e mede. Não digita usuário/senha, não entra, não envia nada.
import { chromium } from "playwright";
const URL = process.env.ALVO;
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const curto = (u) => String(u).split("?")[0].slice(0, 90);
const temSenha = async (ctx) => { for (const p of ctx.pages()) for (const f of p.frames()) if (await f.evaluate(() => !!document.querySelector("input[type=password]")).catch(() => false)) return true; return false; };
async function uma(b, n, jeito) {
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 }, locale: "pt-BR", timezoneId: "America/Fortaleza", ignoreHTTPSErrors: true, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" });
  const p = await ctx.newPage();
  const t0 = Date.now(), s = () => ((Date.now() - t0) / 1000).toFixed(1);
  const lentos = [], erros = [], pend = new Map();
  ctx.on("request", (r) => pend.set(r, Date.now()));
  const fim = (r, st) => { const d = Date.now() - (pend.get(r) || Date.now()); pend.delete(r); if (d > 3000 || st >= 400 || st === 0) lentos.push(`${st} ${(d / 1000).toFixed(1)}s ${curto(r.url())}`); };
  ctx.on("requestfinished", async (r) => { const x = await r.response().catch(() => null); fim(r, x ? x.status() : -1); });
  ctx.on("requestfailed", (r) => fim(r, 0));
  p.on("console", (m) => { if (m.type() === "error" && erros.length < 6) erros.push(m.text().slice(0, 160)); });
  p.on("pageerror", (e) => erros.push("PAGEERROR " + String(e).slice(0, 160)));
  await p.goto(URL, { waitUntil: jeito === "rapido" ? "commit" : "load", timeout: 60000 }).catch((e) => console.log("goto", String(e).split("\n")[0]));
  const tLoad = s();
  let ok = false;
  while (Date.now() - t0 < 150000 && !(ok = await temSenha(ctx))) await esperar(250);
  console.log(`#${n} ${jeito} senha=${ok} em ${s()}s (load ${tLoad}s) quadros=${ctx.pages().map((x) => x.frames().map((f) => curto(f.url())).join(" | ")).join(" || ")}`);
  if (lentos.length) console.log("   lentos/falhas:", lentos.slice(0, 10).join(" ; "));
  if (pend.size) console.log("   pendentes:", [...pend].slice(0, 12).map(([r, t]) => ((Date.now() - t) / 1000).toFixed(1) + "s " + curto(r.url())).join(" ; "));
  if (erros.length) console.log("   erros:", erros.join(" ; "));
  if (!ok) for (const f of p.frames()) console.log("   texto:", curto(f.url()), JSON.stringify(await f.evaluate(() => [document.readyState, (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 150), (document.body?.innerHTML || "").length]).catch((e) => String(e).slice(0, 80))));
  await ctx.close();
}
const b = await chromium.launch();
for (let i = 1; i <= 2; i++) await uma(b, i, i % 2 ? "normal" : "rapido");
await b.close();
