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
 
// POST em JSON com tempo limite e novas tentativas (erros 4xx, menos 429, não são repetidos)
async function postarJson(url, corpo, cabecalhos = {}, tentativas = 4) {
  let ultimo = null;
  for (let t = 1; t <= tentativas; t++) {
    let definitivo = false;
    try {
      const ctl = new AbortController();
      const tm = setTimeout(() => ctl.abort(), 60000);
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...cabecalhos }, body: JSON.stringify(corpo), signal: ctl.signal }).finally(() => clearTimeout(tm));
      const j = await r.json().catch(() => ({}));
      if (r.ok) return j;
      ultimo = new Error(`o site respondeu ${r.status}: ${j.erro || ""}`);
      definitivo = r.status < 500 && r.status !== 429;
    } catch (e) {
      ultimo = e;
    }
    if (definitivo) throw ultimo;
    if (t < tentativas) await esperar(3000 * t);
  }
  throw ultimo || new Error("falha ao falar com o site");
}
const ultimaTentativa = () => !env.TENTATIVA || env.TENTATIVA === env.TENTATIVAS;

// avisa o site como foi esta etapa (a tela do botão "Puxar do Linx" acompanha por aqui)
async function enviarStatus(ok, mensagem) {
  const url = (env.SITE_URL || "").replace(/\/+$/, "");
  if (!url || !env.ROBO_TOKEN) return;
  await postarJson(url + "/api/robo/status", { dia: diaDoTurno(), etapa: "ze", ok, mensagem }, { "x-robo-token": env.ROBO_TOKEN }, 3).catch((e) => console.error("status:", e.message));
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
    const urlPag = (p) => `${BASE}/history?period=${periodo}&page=${p}&pageSize=100`;
    // o portal às vezes escreve o número do pedido com espaço "especial" (não-quebrável): troca por espaço comum
    const limpa = (t) => String(t || "").replace(/[\u00a0\u202f\u2007\u2009\u200b]/g, " ");
    // o texto da página vem com as linhas coladas ("Valor146 347 280", "R$ 44,85891 429 985"): por isso não dá para usar \b.
    // O número do pedido é o que vem logo antes da data e hora ("22/11/2026 - 01:12")
    const REGEX_PEDIDO = /(\d{3} \d{3} \d{3})(?=\s*\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}:\d{2})/g;
    const lerTexto = async () => {
      let txt = "";
      for (let i = 0; i < 30; i++) {
        await esperar(1000);
        txt = limpa(await page.locator("body").innerText().catch(() => ""));
        if (/\d{3} \d{3} \d{3}/.test(txt) || /nenhum pedido|n[ãa]o encontr|sem pedidos/i.test(txt)) break;
      }
      await esperar(1500);
      return limpa(await page.locator("body").innerText().catch(() => txt));
    };
    // a tela só mostra 30 por página (o pageSize da URL é ignorado): tenta escolher o maior valor em "Itens por página"
    const maiorPagina = async () => {
      try {
        const caixa = page.getByText(/Itens por p[áa]gina/i).first();
        if (!(await caixa.count())) return null;
        await caixa.click({ timeout: 3000 });
        await esperar(700);
        const ops = (await page.locator("[role=option], [role=menuitem], li").allInnerTexts().catch(() => [])).map((t) => t.trim()).filter((t) => /^\d{2,3}$/.test(t)).map(Number);
        const maior = ops.length ? Math.max(...ops) : 0;
        if (maior > 30) {
          await page.getByText(String(maior), { exact: true }).first().click({ timeout: 3000 });
          await esperar(3000);
          return maior;
        }
        await page.keyboard.press("Escape").catch(() => {});
      } catch (_) {}
      return null;
    };
    // vai para a página p: clica na seta ao lado do número da página atual; se não achar, tenta pela URL
    const irParaPagina = async (p) => {
      const seta = page.locator(`xpath=//button[normalize-space(.)='${p - 1}']/following-sibling::button[1]`).first();
      if ((await seta.count().catch(() => 0)) && (await seta.isEnabled().catch(() => false))) {
        await seta.click({ timeout: 4000 }).catch(() => {});
        await esperar(2500);
        return;
      }
      await page.goto(urlPag(p), { waitUntil: "domcontentloaded", timeout: 60000 });
    };
    await page.goto(urlPag(1), { waitUntil: "domcontentloaded", timeout: 60000 });
    // O texto da tela (innerText) NÃO traz a coluna Status: o portal desenha a etiqueta num componente próprio
    // (<hexa-v2-badge-status id="status-NNNNNNNNN">), cujo texto fica dentro de um "shadow root" e cuja cor vem do
    // atributo data-status ("success" = entregue). Aqui lê o texto da etiqueta (inclusive do shadow root) e,
    // se não houver texto, traduz o data-status.
    const lerStatus = async () =>
      page
        .evaluate(() => {
          const textoDeep = (el) => {
            let t = "";
            const raiz = el.shadowRoot || null;
            if (raiz) t += " " + (raiz.textContent || "");
            t += " " + (el.textContent || "");
            for (const f of el.querySelectorAll("*")) if (f.shadowRoot) t += " " + (f.shadowRoot.textContent || "");
            return t.replace(/\s+/g, " ").trim();
          };
          const out = [];
          const amostras = [];
          for (const b of document.querySelectorAll('[id^="status-"]')) {
            const dig = b.id.replace(/\D/g, "");
            if (dig.length !== 9) continue;
            const num = dig.replace(/(\d{3})(\d{3})(\d{3})/, "$1 $2 $3");
            const ico = b.querySelector("[data-status],[status]");
            const ds = ((ico && (ico.getAttribute("data-status") || ico.getAttribute("status"))) || b.getAttribute("data-status") || "").toLowerCase();
            let st = textoDeep(b);
            let via = "texto";
            if (!st) {
              via = "cor";
              if (ds === "success") st = "Entregue";
              else if (ds) st = /error|danger|critical|negative|fail/.test(ds) ? "Cancelado (situação: " + ds + ")" : "Situação: " + ds;
            }
            out.push({ num, st, via, ds });
            if (amostras.length < 4 && ds !== "success") amostras.push(b.closest("hexa-v2-custom-table-row")?.outerHTML.slice(0, 2500) || b.outerHTML);
          }
          return { out, amostras };
        })
        .catch(() => ({ out: [], amostras: [] }));
    const statusPorPedido = new Map();
    const amostrasHtml = [];
    const contaDs = {};

    let txt1 = await lerTexto();
    const tam = await maiorPagina();
    if (tam) txt1 = await lerTexto();
    console.log(`Itens por página: ${tam || "30 (não consegui mudar)"}`);
    const vistos = new Set();
    const textos = [];
    for (let p = 1; p <= 40; p++) {
      let txt;
      if (p === 1) txt = txt1;
      else {
        await irParaPagina(p);
        txt = await lerTexto();
      }
      await foto(`historico-p${p}`);
      if (p === 1) {
        // diagnóstico: guarda o texto cru da tela e o código dos caracteres do 1º pedido, para conferir a leitura
        fs.writeFileSync(`${DIAG}/historico-bruto-p1.txt`, txt.slice(0, 6000));
        const m = (await page.locator("body").innerText().catch(() => "")).match(/\d{3}.{1,3}\d{3}.{1,3}\d{3}/);
        if (m) fs.writeFileSync(`${DIAG}/primeiro-pedido-codigos.txt`, JSON.stringify([...m[0]].map((c) => c.charCodeAt(0).toString(16))));
      }
      const nums = [...txt.matchAll(REGEX_PEDIDO)].map((m) => m[1]);
      const novos = nums.filter((n) => !vistos.has(n));
      if (!novos.length) break;
      novos.forEach((n) => vistos.add(n));
      const ls = await lerStatus();
      for (const x of ls.out) if (x.st && !statusPorPedido.has(x.num)) statusPorPedido.set(x.num, x.st);
      if (p <= 40) amostrasHtml.push(...ls.amostras.slice(0, 2));
      for (const x of ls.out) contaDs[x.ds || "?"] = (contaDs[x.ds || "?"] || 0) + 1;
      // põe a situação logo depois do nome do cliente (cada pedido), onde o site (parseColado) a espera
      for (const [num, st] of statusPorPedido) {
        const re = new RegExp("(" + num + "\\s*\\d{2}/\\d{2}/\\d{4}\\s*-\\s*\\d{2}:\\d{2}\\s*)([^\\n]+)");
        txt = txt.replace(re, (_, a, cli) => a + cli + "\n" + st);
      }
      textos.push(txt);
    }
    fs.writeFileSync(`${DIAG}/historico.txt`, textos.join("\n\n"));
    const texto = textos.join("\n\n");
    const cancelados = [...statusPorPedido.values()].filter((v) => /cancelad|expirad/i.test(v)).length;
    const semStatus = vistos.size - statusPorPedido.size;
    fs.writeFileSync(`${DIAG}/status-lido.json`, JSON.stringify({ contaDs, lidos: statusPorPedido.size, vistos: vistos.size, semStatus, cancelados, porPedido: Object.fromEntries(statusPorPedido), amostrasHtml }, null, 1));
 
    // 3) manda para o site
    let resumo;
    if (!vistos.size) resumo = `🛵 *Robô do Zé · turno de ${br(dia)}*\nNenhum pedido no portal nesse turno.`;
    else {
      const url = (env.SITE_URL || "").replace(/\/+$/, "");
      if (!url || !env.ROBO_TOKEN) throw new Error("faltam SITE_URL e/ou ROBO_TOKEN");
      await postarJson(url + "/api/robo/ze", { dia, texto, pedidos: vistos.size }, { "x-robo-token": env.ROBO_TOKEN });
      resumo = `🛵 *Robô do Zé · turno de ${br(dia)}*\nLi ${vistos.size} pedidos no portal${cancelados ? ` (${cancelados} cancelado(s) ou expirado(s), fora da conta)` : ""}.${semStatus > 0 ? `\n⚠️ Não consegui ler a situação de ${semStatus} pedido(s): confira no site.` : ""}${vistos.size % 30 === 0 || vistos.size % 100 === 0 ? `\n⚠️ ${vistos.size} é um número "redondo": confira se não faltou página (compare com o total do portal).` : ""}\n✅ Estão esperando no site: ao abrir a conferência, confira e clique em *Importar*.`;
    }
    console.log(resumo);
    await enviarWhatsApp(resumo);
    await enviarStatus(true, vistos.size ? `${vistos.size} pedidos` : "nenhum pedido no portal");
  } catch (e) {
    await foto("erro");
    const t = `🛵 *Robô do Zé*\n❌ ${String(e.message || e).slice(0, 300)}`;
    console.error(t);
    // só na última tentativa: avisar a cada tentativa confundiria a tela do botão e o WhatsApp
    if (ultimaTentativa()) {
      await enviarWhatsApp(t);
      await enviarStatus(false, String(e.message || e).slice(0, 250));
    }
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
main();
 
