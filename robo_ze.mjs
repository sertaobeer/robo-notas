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
    // O texto da tela (innerText) NÃO traz a coluna Status ("Entregue", "Cancelado: usuário"): o portal desenha isso
    // como etiqueta. Aqui lê a situação direto da página, linha por linha: texto, conteúdo CSS (::before/::after),
    // title/aria-label e, como último recurso, a cor da etiqueta (vermelha = cancelado, verde = entregue).
    const lerStatus = async () =>
      page
        .evaluate(() => {
          const reN = /\d{3}\s\d{3}\s\d{3}/g;
          const reS = /(cancelad[^\n|]{0,40}|expirad\w*|desconsiderad\w*|n[ãa]o entregue|entregue|em rota[^\n|]{0,30}|aceito|pendente|em separa[çc][ãa]o[^\n|]{0,20})/i;
          const cont = (el) => (el.textContent || "").replace(/\u00a0/g, " ").match(reN) || [];
          const pseudo = (el) =>
            ["::before", "::after"]
              .map((p) => {
                const c = getComputedStyle(el, p).content;
                return c && c !== "none" && c !== "normal" ? c.replace(/^["']|["']$/g, "") : "";
              })
              .join(" ");
          const cor = (rgb) => {
            const m = (rgb || "").match(/\d+/g);
            return m ? m.slice(0, 3).map(Number) : null;
          };
          const todos = [...document.querySelectorAll("body *")];
          const linhas = todos.filter((el) => {
            if (!el.children.length) return false;
            const n = new Set(cont(el)).size;
            if (n !== 1) return false;
            const pai = el.parentElement;
            return !pai || new Set(cont(pai)).size > 1;
          });
          const out = [];
          let amostras = [];
          for (const li of linhas) {
            const num = cont(li)[0];
            const partes = [li.textContent || ""];
            const desc = [li, ...li.querySelectorAll("*")];
            for (const d of desc) {
              partes.push(pseudo(d), d.getAttribute("title") || "", d.getAttribute("aria-label") || "", d.getAttribute("alt") || "");
            }
            let st = "";
            const m = partes.join(" \n ").match(reS);
            if (m) st = m[1].trim();
            let via = st ? "texto" : "";
            if (!st) {
              for (const d of desc) {
                const r = d.getBoundingClientRect();
                const cs = getComputedStyle(d);
                const bg = cor(cs.backgroundColor);
                const alfa = (cs.backgroundColor.match(/[\d.]+/g) || [])[3];
                if (!bg || (alfa !== undefined && +alfa === 0)) continue;
                if (r.width < 20 || r.width > 260 || r.height < 10 || r.height > 40) continue;
                if (parseFloat(cs.borderRadius) < 6) continue;
                const [R, G, B] = bg;
                if (R > G + 25 && R > B + 25) { st = "Cancelado (lido pela cor)"; via = "cor"; break; }
                if (G > R + 10 && G >= B) { st = "Entregue"; via = "cor"; break; }
              }
            }
            out.push({ num: num.replace(/\s+/g, " "), st, via });
            if (amostras.length < 3 || (/cancel/i.test(st) && amostras.length < 5)) amostras.push(li.outerHTML.slice(0, 2500));
          }
          return { out, amostras };
        })
        .catch(() => ({ out: [], amostras: [] }));
    const statusPorPedido = new Map();
    const amostrasHtml = [];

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
      if (p <= 3) amostrasHtml.push(...ls.amostras);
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
    fs.writeFileSync(`${DIAG}/status-lido.json`, JSON.stringify({ lidos: statusPorPedido.size, vistos: vistos.size, semStatus, cancelados, porPedido: Object.fromEntries(statusPorPedido), amostrasHtml }, null, 1));
 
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
      resumo = `🛵 *Robô do Zé · turno de ${br(dia)}*\nLi ${vistos.size} pedidos no portal${cancelados ? ` (${cancelados} cancelado(s) ou expirado(s), fora da conta)` : ""}.${semStatus > 0 ? `\n⚠️ Não consegui ler a situação de ${semStatus} pedido(s): confira no site.` : ""}${vistos.size % 30 === 0 || vistos.size % 100 === 0 ? `\n⚠️ ${vistos.size} é um número "redondo": confira se não faltou página (compare com o total do portal).` : ""}\n✅ Estão esperando no site: ao abrir a conferência, confira e clique em *Importar*.`;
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
 
