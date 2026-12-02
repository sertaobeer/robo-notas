// Robô do Zé (versão 1) – entra no portal do parceiro (seu.ze.delivery), lê o Histórico de pedidos do turno
// do dia anterior (06:00 até 05:59 do dia seguinte, o mesmo corte do site) e manda o texto para o site da
// conferência, que confere com a mesma leitura do favorito "Enviar ao caixa". Só LÊ: não mexe em nada no portal.
import fs from "node:fs";
import { chromium } from "playwright";
 
const env = process.env;
const BASE = (env.ZE_URL || "https://seu.ze.delivery").replace(/\/+$/, "");
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const DIAG = "diagnostico-ze";
fs.mkdirSync(DIAG, { recursive: true });
let nFoto = 0;
 
function diaDoTurno() {
  if (/^\d{4}-\d{2}-\d{2}$/.test((env.DIA_CAIXA || "").trim())) return env.DIA_CAIXA.trim();
  return new Date(Date.now() - 24 * 3600 * 1000).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}
const maisUmDia = (iso) => {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const br = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
 
async function enviarWhatsApp(texto) {
  const base = String(env.API_URL || "").trim().replace(/\/+$/, "");
  if (!base || !env.API_TOKEN || !env.LEMBRETE_ID) return;
  await fetch(`${base}/sendMessage/${env.API_TOKEN}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatId: env.LEMBRETE_ID, message: texto }),
  }).catch((e) => console.error("WhatsApp:", e.message));
}
 
// avisa o site como foi esta etapa (a tela do botão "Puxar do Linx" acompanha por aqui)
async function enviarStatus(ok, mensagem) {
  const url = (env.SITE_URL || "").replace(/\/+$/, "");
  if (!url || !env.ROBO_TOKEN) return;
  await fetch(url + "/api/robo/status", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-robo-token": env.ROBO_TOKEN },
    body: JSON.stringify({ dia: diaDoTurno(), etapa: "ze", ok, mensagem }),
  }).catch((e) => console.error("status:", e.message));
}

async function main() {
  if (!env.ZE_USUARIO || !env.ZE_SENHA) throw new Error("faltam os segredos ZE_USUARIO e ZE_SENHA no GitHub");
  const dia = diaDoTurno();
  const fim = maisUmDia(dia);
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
  const page = await ctx.newPage();
  const foto = async (nome) => {
    nFoto++;
    await page.screenshot({ path: `${DIAG}/${String(nFoto).padStart(2, "0")}-${nome}.png`, fullPage: true }).catch(() => {});
  };
  try {
    // 1) login
    await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForSelector("input[type=password]", { timeout: 60000 });
    const email = page.locator("input[type=email], input[name*=mail i], input[id*=mail i]").first();
    const campoEmail = (await email.count()) ? email : page.locator("input:not([type=password]):not([type=checkbox]):not([type=hidden])").first();
    await campoEmail.fill(env.ZE_USUARIO);
    await page.locator("input[type=password]").first().fill(env.ZE_SENHA);
    await foto("login");
    await page.getByRole("button", { name: /entrar/i }).first().click();
    for (let i = 0; i < 40 && /\/login/.test(page.url()); i++) await esperar(1000);
    if (/\/login/.test(page.url())) {
      const erro = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
      await foto("login-falhou");
      throw new Error("não consegui entrar no portal do Zé (confira ZE_USUARIO/ZE_SENHA). Tela: " + erro);
    }
    await esperar(2500);
    await foto("depois-do-login");
 
    // 2) histórico do turno, página por página
    const periodo = encodeURIComponent(`${dia}--06-00,${fim}--05-59`);
    const vistos = new Set();
    const textos = [];
    for (let p = 1; p <= 25; p++) {
      await page.goto(`${BASE}/history?period=${periodo}&page=${p}&pageSize=100`, { waitUntil: "domcontentloaded", timeout: 60000 });
      let txt = "";
      for (let i = 0; i < 30; i++) {
        await esperar(1000);
        txt = await page.locator("body").innerText().catch(() => "");
        if (/\d{3} \d{3} \d{3}/.test(txt) || /nenhum pedido|n[ãa]o encontr|sem pedidos/i.test(txt)) break;
      }
      await esperar(1500);
      txt = await page.locator("body").innerText().catch(() => txt);
      await foto(`historico-p${p}`);
      const nums = [...txt.matchAll(/\b(\d{3} \d{3} \d{3})\b/g)].map((m) => m[1]);
      const novos = nums.filter((n) => !vistos.has(n));
      if (!novos.length) break;
      novos.forEach((n) => vistos.add(n));
      textos.push(txt);
    }
    fs.writeFileSync(`${DIAG}/historico.txt`, textos.join("\n\n"));
    const texto = textos.join("\n\n");
    const cancelados = (texto.match(/cancelad/gi) || []).length;
 
    // 3) manda para o site
    let resumo;
    if (!vistos.size) resumo = `🛵 *Robô do Zé · turno de ${br(dia)}*\nNenhum pedido no portal nesse turno.`;
    else {
      const url = (env.SITE_URL || "").replace(/\/+$/, "");
      if (!url || !env.ROBO_TOKEN) throw new Error("faltam SITE_URL e/ou ROBO_TOKEN");
      const r = await fetch(url + "/api/robo/ze", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-robo-token": env.ROBO_TOKEN },
        body: JSON.stringify({ dia, texto, pedidos: vistos.size }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`o site respondeu ${r.status}: ${j.erro || ""}`);
      resumo = `🛵 *Robô do Zé · turno de ${br(dia)}*\nLi ${vistos.size} pedidos no portal${cancelados ? ` (${cancelados} cancelado(s))` : ""}.\n✅ Estão esperando no site: ao abrir a conferência, confira e clique em *Importar*.`;
    }
    console.log(resumo);
    await enviarWhatsApp(resumo);
    await enviarStatus(true, vistos.size ? `${vistos.size} pedidos` : "nenhum pedido no portal");
  } catch (e) {
    await foto("erro");
    const t = `🛵 *Robô do Zé*\n❌ ${String(e.message || e).slice(0, 300)}`;
    console.error(t);
    await enviarWhatsApp(t);
    await enviarStatus(false, String(e.message || e).slice(0, 250));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
main();
 
