// Robô dos produtos Zé × iFood. Compara (só lê) e, desde a versão "bebidas gelando", LIGA no Zé o produto que chegou
// na nota fiscal há 8 h e ainda está desligado (e pede à extensão do iFood, no notebook, para ligar lá também).
// O modo (teste = só avisa / ligar = liga de verdade) é escolhido no site, tela "Bebidas gelando".
// 1) Entra no portal do Zé (seu.ze.delivery) e lê todos os produtos com o interruptor ligado/desligado.
// 2) Busca no site da conferência a lista do iFood, que a extensão "Sertão Beer - Ler produtos do iFood"
//    lê sozinha no navegador da loja (já logado) e manda para lá. Assim o robô nunca precisa entrar no iFood
//    (o login do iFood pede código no e-mail e tem teste anti-robô).
// 3) Liga cada produto do Zé ao do iFood (vínculo manual → EAN → nome parecido) e avisa no WhatsApp os que
//    estão ligados num app e desligados no outro.
// Segredos: ZE_USUARIO, ZE_SENHA, ROBO_TOKEN, API_URL, API_TOKEN, LEMBRETE_ID (opcional: PRODUTOS_DESTINO_ID)
// 17/12: a lista dos produtos diferentes vai para o grupo do WhatsApp cujo nome tem "CAIXA" (acho sozinho pela Green API),
// a cada rodada (de hora em hora), SÓ se houver diferença e SÓ se as duas leituras forem recentes.
// Os outros avisos (extensão parada, erro, bebidas gelando) continuam no PRODUTOS_DESTINO_ID / LEMBRETE_ID.
// Opcional: segredo CAIXA_GRUPO_ID (id do grupo, ...@g.us) para não precisar procurar pelo nome.
// Variável: SITE_URL · Modo (variável MODO): valer = avisa no WhatsApp · teste = só gera o relatório
import { chromium } from "playwright";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { ligarProdutos, divergencias, montarIfood } from "./produtos_comparar.mjs";
import { prepararListas, acharPar } from "./gelar_par.mjs";
import { enviarCatalogo } from "./catalogo_disp.mjs";
import { enviarZeStatus } from "./ze_status.mjs"; // desligados com estoque (site 14g)
const env = process.env;
const BASE = (env.ZE_URL || "https://seu.ze.delivery").replace(/\/+$/, "");
const DIR = "diagnostico-produtos";
const MEM = "dados-produtos"; // memória entre as rodadas (guardada pelo GitHub em cache)
const MODO = (env.MODO || "valer").trim();
const IFOOD_VELHO_MIN = Number(env.IFOOD_VELHO_MIN || 100); // (a extensão 3.3 lê de hora em hora) lista "Em venda" mais velha que isso não serve para comparar
// janela do grupo CAIXA (hora de Brasília): 9h30 às 22h (+10 min de folga, porque o GitHub às vezes atrasa a rodada)
const CAIXA_INI = env.CAIXA_INICIO || "09:30", CAIXA_FIM = env.CAIXA_FIM || "22:10";
const horaBr = () => new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hour12: false });
const naJanelaCaixa = () => { const h = horaBr(); return h >= CAIXA_INI && h <= CAIXA_FIM; };
const REPETIR_H = Number(env.REPETIR_HORAS || 3); // de quanto em quanto tempo lembrar de novo as diferenças que continuam
fs.mkdirSync(DIR, { recursive: true });
fs.mkdirSync(MEM, { recursive: true });
const esp = (ms) => new Promise((r) => setTimeout(r, ms));
const limpa = (t) => String(t || "").replace(/[\u00a0\u2007\u202f\u200b]/g, " ").replace(/[ \t]+/g, " ").trim();
const hora = (iso) => new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

async function enviarWhatsApp(texto) {
  const base = String(env.API_URL || "").trim().replace(/\/+$/, "");
  const para = env.PRODUTOS_DESTINO_ID || env.LEMBRETE_ID;
  if (MODO !== "valer" && MODO !== "gelar") { console.log("(modo teste: não mando no WhatsApp)\n" + texto); return; }
  if (!base || !env.API_TOKEN || !para) { console.log("WhatsApp não configurado (API_URL/API_TOKEN/LEMBRETE_ID)\n" + texto); return; }
  const r = await fetch(`${base}/sendMessage/${env.API_TOKEN}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: para, message: texto }) }).catch((e) => ({ ok: false, status: e.message }));
  if (!r.ok) console.error("WhatsApp falhou:", r.status);
}

// grupo CAIXA: segredo CAIXA_GRUPO_ID ou o grupo do WhatsApp cujo nome começa com / tem "CAIXA"
async function grupoCaixa() {
  if (env.CAIXA_GRUPO_ID) return String(env.CAIXA_GRUPO_ID).trim();
  const base = String(env.API_URL || "").trim().replace(/\/+$/, "");
  if (!base || !env.API_TOKEN) throw new Error("WhatsApp não configurado (API_URL/API_TOKEN)");
  const r = await fetch(`${base}/getContacts/${env.API_TOKEN}`);
  if (!r.ok) throw new Error("a Green API respondeu " + r.status + " ao procurar o grupo CAIXA");
  const l = await r.json().catch(() => []);
  const grupos = (Array.isArray(l) ? l : []).filter((c) => c && String(c.id || "").endsWith("@g.us")).map((c) => ({ id: String(c.id), nome: String(c.name || c.contactName || "") }));
  const sem = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();
  const achado = grupos.find((g) => sem(g.nome).startsWith("CAIXA")) || grupos.find((g) => /\bCAIXA\b/.test(sem(g.nome)));
  if (!achado) throw new Error(`não achei grupo com "CAIXA" no nome (o número do robô está no grupo?). Grupos vistos: ${grupos.map((g) => g.nome).slice(0, 15).join(", ")}`);
  console.log(`Grupo CAIXA: ${achado.nome}`);
  return achado.id;
}

async function enviarCaixa(texto) {
  if (MODO !== "valer") { console.log("(modo teste: não mando no grupo CAIXA)\n" + texto); return; }
  const base = String(env.API_URL || "").trim().replace(/\/+$/, "");
  const para = await grupoCaixa();
  const r = await fetch(`${base}/sendMessage/${env.API_TOKEN}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: para, message: texto }) }).catch((e) => ({ ok: false, status: e.message }));
  if (!r.ok) throw new Error("não consegui mandar no grupo CAIXA (WhatsApp respondeu " + r.status + ")");
  console.log("Mandei a lista no grupo CAIXA.");
}

// mensagem dos produtos diferentes (a mesma vai para o grupo CAIXA e para o site, botão "Status dos produtos")
function textoProdutos(ligadoZe, ligadoIfood, ms, susp = []) {
  const n = ligadoZe.length + ligadoIfood.length;
  const blocoSusp = susp.length ? `\n⚠️ *Conferir código de barras* (${susp.length}): o Zé e o iFood estão com o MESMO código, mas são produtos diferentes. Leia o código no pacote e corrija no app errado.\n${susp.map((x, i) => `${i + 1}. Zé: ${x.ze.nome} × iFood: ${x.ifood.nome} (código ${x.ean})`).join("\n")}\n` : "";
  if (!n && susp.length) return `🍺 *Produtos Zé e iFood*\n${hora(new Date(ms).toISOString()).slice(0, 5)} · ${hora(new Date(ms).toISOString()).slice(-5)}\n${blocoSusp}`;
  const t = hora(new Date(ms).toISOString());
  const quando = `${t.slice(0, 5)} · ${t.slice(-5)}`;
  if (!n) return `✅ *Tudo igual no Zé e no iFood*\n${quando}\nTodos os produtos estão com o mesmo status nos dois apps.`;
  const porNome = (a, b) => a.ze.nome.localeCompare(b.ze.nome, "pt-BR");
  const bloco = (titulo, lista) => (lista.length ? `\n${titulo} (${lista.length})\n${[...lista].sort(porNome).map((p, i) => `${i + 1}. ${p.ze.nome}`).join("\n")}\n` : "");
  return `🍺 *Produtos diferentes no Zé e no iFood*\n${quando} · ${n} produto${n > 1 ? "s" : ""}\n` +
    bloco("🟢 *Ligado no Zé* · 🔴 *desligado no iFood*", ligadoZe) +
    bloco("🔴 *Desligado no Zé* · 🟢 *ligado no iFood*", ligadoIfood) +
    `\n👉 Tem no estoque? Ligue nos dois. Acabou? Desligue nos dois.\n` + blocoSusp;
}

async function buscarIfood() {
  const url = String(env.SITE_URL || "").replace(/\/+$/, "");
  if (!url || !env.ROBO_TOKEN) throw new Error("faltam SITE_URL (variável) ou ROBO_TOKEN (segredo)");
  const r = await fetch(url + "/api/robo/ifood", { headers: { "x-robo-token": env.ROBO_TOKEN } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`o site respondeu ${r.status} ao pedir a lista do iFood: ${j.erro || ""}`);
  return j;
}

const lerJson = (f, padrao) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return padrao; } };
const csv = (linhas) => "\ufeff" + linhas.map((l) => l.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
const simNao = (v) => (v === true ? "Ligado" : v === false ? "Desligado" : "?");
const certeza = (p) => (p.como !== "nome" ? (p.como === "EAN" ? "Certa (EAN)" : "Certa (manual)") : p.nota >= 0.85 ? "Alta" : p.nota >= 0.7 ? "Média" : "Baixa");
const ordemCerteza = (p) => (p.como !== "nome" ? 9 : p.nota);
const porNome = (a, b) => String(a.ze.nome).localeCompare(String(b.ze.nome), "pt-BR");

// um arquivo só: relatorio-produtos.xlsx, com abas (se faltar o leitor de Excel, gera os .csv que o Excel abre)
// Excel com cores: verde = Ligado, vermelho = Desligado; cabeçalho fixo e filtro ligado
async function escreverXlsx(arquivo, abas) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const cor = (argb) => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
  const VERDE = { fill: cor("FFC6EFCE"), font: { color: { argb: "FF006100" }, bold: true } };
  const VERMELHO = { fill: cor("FFFFC7CE"), font: { color: { argb: "FF9C0006" }, bold: true } };
  for (const { nome, titulo, linhas } of abas) {
    const topo = titulo ? 2 : 0; // linha do título + linha em branco
    const lcab = topo + 1;
    const ws = wb.addWorksheet(nome, { views: [{ state: "frozen", ySplit: lcab }], pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    if (titulo) { ws.addRow([titulo]); ws.addRow([]); ws.getRow(1).font = { bold: true, size: 13 }; }
    linhas.forEach((l) => ws.addRow(l));
    ws.columns.forEach((col, c) => { col.width = Math.min(60, Math.max(12, ...linhas.map((l) => String(l[c] ?? "").length + 2))); });
    const cab = ws.getRow(lcab);
    cab.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cab.eachCell((c) => { c.fill = cor("FF305496"); c.alignment = { vertical: "middle", wrapText: true }; });
    cab.height = 22;
    if (linhas.length > 1) ws.autoFilter = { from: { row: lcab, column: 1 }, to: { row: lcab + linhas.length - 1, column: linhas[0].length } };
    ws.eachRow((row, n) => {
      if (n <= lcab) return;
      row.eachCell((c) => {
        if (c.value === "Ligado") { c.fill = VERDE.fill; c.font = VERDE.font; c.alignment = { horizontal: "center" }; }
        else if (c.value === "Desligado") { c.fill = VERMELHO.fill; c.font = VERMELHO.font; c.alignment = { horizontal: "center" }; }
      });
    });
  }
  await wb.xlsx.writeFile(arquivo);
}

// Planilha PRINCIPAL (vai para o site, botão "Status dos produtos"): só a comparação lado a lado dos produtos
// com status diferente. As listas completas ficam num arquivo separado, só para diagnóstico no GitHub.
async function salvarRelatorio({ ligadoZe, ligadoIfood, pares, semPar, quandoIfoodIso, mensagem, itens }) {
  const quando = new Date().toISOString();
  const difs = [...ligadoZe, ...ligadoIfood].sort(porNome);
  const statusIfood = (p) => (p.grupo || [p.ifood]).some((f) => f.ativo);
  const comparacao = [
    ["Produto no Zé", "Status no Zé", "Produto no iFood", "Status no iFood", "O que fazer", "Certeza do par"],
    ...difs.map((p) => {
      const noZe = p.ze.ativo === true;
      return [p.ze.nome, simNao(p.ze.ativo), p.ifood.nome, simNao(statusIfood(p)), noZe ? "Ligar no iFood (ou desligar no Zé, se acabou)" : "Desligar no iFood (ou ligar no Zé, se tem)", certeza(p)];
    }),
  ];
  if (!difs.length) comparacao.push(["Tudo igual nos dois apps ✅", "", "", "", "", ""]);
  const titulo = `Produtos com status diferente no Zé e no iFood — ${difs.length} produto(s) · conferido em ${hora(quando)}` + (quandoIfoodIso ? ` (iFood lido às ${hora(quandoIfoodIso).slice(-5)})` : "");
  const principal = `${DIR}/status-produtos-ze-ifood.xlsx`;
  const vigiados = pares.filter((p) => p.ze.ativo || statusIfood(p));
  const linhaPar = (p) => [p.ze.nome, simNao(p.ze.ativo), p.ifood.nome + ((p.grupo || []).length > 1 ? ` (+${p.grupo.length - 1} parecido no iFood)` : ""), simNao(statusIfood(p)), certeza(p), p.ze.id, p.ifood.ean];
  const cabPar = ["Produto no Zé", "Status no Zé", "Produto no iFood", "Status no iFood", "Certeza do par", "Código no Zé", "EAN no iFood"];
  try {
    await escreverXlsx(principal, [{ nome: "Comparação Zé × iFood", titulo, linhas: comparacao }]);
    await escreverXlsx(`${DIR}/diagnostico-pares.xlsx`, [
      { nome: "Conferir pares", linhas: [cabPar, ...[...vigiados].sort((a, b) => ordemCerteza(a) - ordemCerteza(b) || porNome(a, b)).map(linhaPar)] },
      { nome: "Zé ligado sem par", linhas: [["Produto no Zé (ligado)", "Mais parecido no iFood", "EAN do parecido", "Código no Zé"], ...semPar.filter((s) => s.ze.ativo).sort(porNome).map((s) => [s.ze.nome, s.palpite?.nome || "—", s.palpite?.ean || "", s.ze.id])] },
      { nome: "Todos os pares", linhas: [cabPar, ...[...pares].sort(porNome).map(linhaPar)] },
    ]);
    console.log(`Planilha: ${principal} (e diagnostico-pares.xlsx para conferir a ligação)`);
  } catch (e) {
    console.log("Sem o leitor de Excel (" + e.message + "); salvei em .csv");
    fs.writeFileSync(`${DIR}/status-produtos-ze-ifood.csv`, csv(comparacao));
    return;
  }
  // manda a planilha para o site da conferência (botão "Status dos produtos")
  try {
    const url = String(env.SITE_URL || "").replace(/\/+$/, "");
    const r = await fetch(url + "/api/robo/produtos", {
      method: "POST", headers: { "Content-Type": "application/json", "x-robo-token": env.ROBO_TOKEN },
      body: JSON.stringify({ quando, quandoIfood: quandoIfoodIso, diferencas: difs.length, ligadoZe: ligadoZe.length, ligadoIfood: ligadoIfood.length, mensagem, itens, base64: fs.readFileSync(principal).toString("base64") }),
    });
    const j = await r.json().catch(() => ({}));
    console.log(r.ok ? "Planilha enviada ao site (botão Status dos produtos)." : `O site não aceitou a planilha (${r.status}: ${j.erro || ""}). O site já foi atualizado no Cloudflare?`);
  } catch (e) { console.log("Não consegui mandar a planilha ao site:", e.message); }
}

// Zé: cada linha é [data-testid=inventory-table-row]; o interruptor é <hexa-v2-toggle data-testid="product-availability-toggle-ID">
const lerLinhasZe = (page) =>
  page.evaluate(() => {
    const estadoToggle = (t) => {
      const raiz = t.shadowRoot;
      const cand = [t, ...(raiz ? raiz.querySelectorAll("input,[role=switch],[aria-checked],button,div,span") : [])];
      for (const c of cand) {
        if (c.checked === true) return true;
        const ac = c.getAttribute && c.getAttribute("aria-checked");
        if (ac === "true") return true;
        if (ac === "false") return false;
      }
      for (const a of ["checked", "value", "active", "selected"]) {
        const v = t.getAttribute(a);
        if (v !== null) return v !== "false" && v !== "0";
      }
      if (typeof t.checked === "boolean") return t.checked;
      if (typeof t.value !== "undefined" && t.value !== "") return t.value === true || t.value === "true";
      const cls = (raiz ? raiz.innerHTML : "") + " " + t.className;
      return /checked|\bon\b|active/i.test(cls) ? true : null;
    };
    const out = [];
    document.querySelectorAll('[data-testid="inventory-table-row"]').forEach((row, i) => {
      const t = row.querySelector('[data-testid^="product-availability-toggle-"]');
      if (!t) return;
      const id = t.getAttribute("data-testid").replace("product-availability-toggle-", "");
      const nome = row.querySelector("img")?.alt || "";
      out.push({
        id, nome, ativo: estadoToggle(t), texto: (row.innerText || "").trim() || nome,
        // EAN, se o Zé mostrar na linha (número de 8, 12, 13 ou 14 dígitos)
        ean: (((row.innerText || "").match(/\b(\d{13}|\d{14}|\d{12}|\d{8})\b/) || [])[1] || ""),
        debug: i < 3 ? { toggleHtml: t.outerHTML, shadow: t.shadowRoot ? t.shadowRoot.innerHTML.slice(0, 1500) : null, props: { checked: t.checked, value: t.value } } : undefined,
      });
    });
    return out;
  });


async function foto(page, nome) { await page.screenshot({ path: `${DIR}/${nome}.png`, fullPage: true }).catch(() => {}); }

// o navegador (Chromium) só é instalado quando precisa: se a API do Zé falhar ou se houver bebida para ligar.
// Assim a rodada normal fica em ~1–2 min (menos minutos gastos no GitHub).
let navegadorPronto = false;
async function abrirNavegador() {
  if (!navegadorPronto) {
    console.log("Instalando o navegador (só nesta rodada, porque precisa)…");
    execSync("npx playwright install --with-deps chromium", { stdio: "inherit" });
    navegadorPronto = true;
  }
  return chromium.launch({ headless: true });
}

// ---- Zé pela API (17/12): a mesma consulta que a página do estoque usa (seller-api.ze.delivery/graphql).
// Lê os ~3.600 produtos em segundos, em vez de abrir 73 páginas (≈10 min). Se falhar, o robô volta a ler pelas páginas.
const ZE_API = env.ZE_API_URL || "https://seller-api.ze.delivery/graphql";
const ZE_LOGIN_Q = "mutation sellerLogin($username: String!, $password: String!) { login(username: $username, password: $password) { accessToken } }";
const ZE_INV_Q = `query sellerProductInventory($filters: ProductInventoryFiltersInput! $pagination: PaginationInput!) {
  productInventory(filters: $filters, pagination: $pagination) { items { productVariantId name externalCode isAvailable pricing { consumerPrice } } paginationInfo { page perPage total } unavailableService { type } } }`;
async function zeGql(query, variables, token) {
  const cab = { "Content-Type": "application/json", Accept: "application/json", Origin: "https://seu.ze.delivery", Referer: "https://seu.ze.delivery/" };
  if (token) { cab.Authorization = "Bearer " + token; cab.Cookie = "seu_ze_access_token=" + token; }
  const r = await fetch(ZE_API, { method: "POST", headers: cab, body: JSON.stringify({ query, variables }) });
  const j = await r.json().catch(() => null);
  if (!j) throw new Error(`a API do Zé respondeu ${r.status} sem dados`);
  if (j.errors && j.errors.length) throw new Error("a API do Zé recusou: " + j.errors.map((e) => e.message || "?").join("; ").slice(0, 200));
  return j.data || {};
}
// 18/12: produto que existe na lista do Zé mas NÃO dá para ligar (ex.: Lay's 30g/62g, Soda Antarctica 350ml).
// O robô pergunta à API do Zé quais campos o produto tem e procura um que diga isso (ex.: canBeEnabled, isBlocked).
const ZE_CAMPO_PODE = /^(can|is)?(be)?(enabl|activ|toggl|edit|chang|sell|allow|select)/i;   // false = não dá para ligar
const ZE_CAMPO_TRAVA = /(block|lock|disabl|restrict|suspend|banned|forbid|readonly)/i;      // true = não dá para ligar
let zeCamposExtra = [];
async function zeDescobrirCampos(token) {
  // a API do Zé não responde à pergunta "quais campos existem" (introspecção desligada). Então o robô testa nomes
  // prováveis um a um (pedindo 1 produto só) e aproveita as sugestões do próprio Zé ("Did you mean ...?").
  const testar = async (campo) => {
    try {
      // o Zé não dá erro para campo que não existe: devolve a lista VAZIA. Então só vale se vier produto.
      const d = await zeGql(`query($f: ProductInventoryFiltersInput! $p: PaginationInput!) { productInventory(filters: $f, pagination: $p) { items { productVariantId ${campo} } } }`, { f: {}, p: { page: 1, perPage: 1 } }, token);
      const it = d.productInventory && d.productInventory.items;
      return { ok: Array.isArray(it) && it.length > 0 && Object.prototype.hasOwnProperty.call(it[0], campo) };
    } catch (e) {
      const m = String(e.message || "");
      const sug = [...m.matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"/g)].map((x) => x[1]).filter((n) => n !== campo);
      return { ok: false, sug, msg: m };
    }
  };
  const cands = ["isActive", "active", "enabled", "isEnabled", "status", "productStatus", "availabilityStatus", "inventoryStatus", "canBeEnabled", "canEnable", "canBeActivated",
    "canActivate", "canToggle", "isToggleable", "toggleable", "isEditable", "editable", "canEdit", "isBlocked", "blocked", "isLocked", "locked", "disabled", "isDisabled",
    "blockedReason", "unavailableReason", "reason", "isSellable", "sellable", "isListed", "listed", "type", "productType", "origin", "source", "isMarketplace", "marketplace",
    "channel", "assortment", "isAssortment", "inAssortment", "isPortfolio", "portfolio", "stock", "hasStock", "quantity", "isRestricted", "restricted", "allowed", "isAllowed"];
  const achados = new Set(), vistos = new Set();
  let i = 0, tipoErro = "";
  while (i < cands.length && vistos.size < 80) {
    const c = cands[i++];
    if (vistos.has(c)) continue;
    vistos.add(c);
    const t = await testar(c);
    if (t.ok) achados.add(c);
    else {
      if (!tipoErro) { const mt = /on type "([^"]+)"/.exec(t.msg || ""); if (mt) tipoErro = mt[1]; }
      for (const s of t.sug || []) if (!vistos.has(s) && s !== tipoErro && !cands.includes(s)) cands.push(s);
    }
  }
  // campo que é objeto (ex.: status { ... }) dá erro "must have a selection": não serve aqui
  zeCamposExtra = [...achados].filter((n) => !/^(name|externalCode|productVariantId|isAvailable|pricing)$/.test(n)).map((nome) => ({ nome }));
  console.log(`Campos do produto na API do Zé (${tipoErro || "tipo ?"}): testei ${vistos.size} nomes, existem: ${zeCamposExtra.map((c) => c.nome).join(", ") || "nenhum"}`);
}
function zeNaoLiga(x) {
  for (const c of zeCamposExtra) {
    const v = x[c.nome];
    if (v === false && ZE_CAMPO_PODE.test(c.nome) && !ZE_CAMPO_TRAVA.test(c.nome)) return c.nome + "=false";
    if (v === true && ZE_CAMPO_TRAVA.test(c.nome)) return c.nome + "=true";
    if (typeof v === "string" && /^(blocked|locked|disabled|restricted|suspended|not_allowed|unavailable_for_activation)$/i.test(v)) return `${c.nome}=${v}`;
  }
  return "";
}
async function zeColetaApi() {
  if (!env.ZE_USUARIO || !env.ZE_SENHA) throw new Error("faltam os segredos ZE_USUARIO/ZE_SENHA");
  const token = (await zeGql(ZE_LOGIN_Q, { username: env.ZE_USUARIO, password: env.ZE_SENHA })).login?.accessToken;
  if (!token) throw new Error("a API do Zé não aceitou o login");
  await zeDescobrirCampos(token);
  const extraQ = zeCamposExtra.map((c) => c.nome).join(" ");
  let invQ = extraQ ? ZE_INV_Q.replace("isAvailable pricing", `isAvailable ${extraQ} pricing`) : ZE_INV_Q;
  const vistos = new Map();
  let total = null;
  const POR = 50; // igual à página do estoque (com 200 o Zé devolveu lista vazia)
  for (let pagina = 1; pagina <= 200; pagina++) {
    let inv;
    try { inv = (await zeGql(invQ, { filters: {}, pagination: { page: pagina, perPage: POR } }, token)).productInventory || {}; }
    catch (eQ) {
      if (invQ === ZE_INV_Q) throw eQ;
      console.log("A API do Zé recusou os campos extras: sigo só com os de sempre."); zeCamposExtra = [];
      inv = (await zeGql(ZE_INV_Q, { filters: {}, pagination: { page: pagina, perPage: POR } }, token)).productInventory || {};
    }
    const itens = inv.items || [];
    if (total == null && inv.paginationInfo) total = inv.paginationInfo.total;
    if (pagina === 1 && !itens.length && invQ !== ZE_INV_Q) {
      console.log("Com os campos extras a API do Zé devolveu lista vazia: sigo só com os de sempre.");
      zeCamposExtra = []; invQ = ZE_INV_Q; pagina = 0; continue;
    }
    if (pagina === 1 && !itens.length) throw new Error("a API do Zé mandou a 1ª página vazia: " + JSON.stringify({ paginationInfo: inv.paginationInfo || null, unavailableService: inv.unavailableService || null }).slice(0, 200));
    const antes = vistos.size;
    for (const x of itens) {
      const id = String(x.productVariantId || "");
      if (!id || vistos.has(id)) continue;
      const preco = x.pricing && x.pricing.consumerPrice != null ? `R$ ${Number(x.pricing.consumerPrice).toFixed(2).replace(".", ",")}` : "";
      const naoLiga = zeNaoLiga(x);
      const extra = {}; for (const c of zeCamposExtra) extra[c.nome] = x[c.nome];
      vistos.set(id, { id, nome: String(x.name || ""), ativo: x.isAvailable === true ? true : x.isAvailable === false ? false : null, preco, texto: `${x.name || ""} ${preco}`.trim(), ean: /^\d{8,14}$/.test(String(x.externalCode || "")) ? String(x.externalCode) : "", pagina, ...(naoLiga ? { naoLiga } : {}), ...(zeCamposExtra.length ? { extra } : {}) });
    }
    if (!itens.length || vistos.size === antes || (total && vistos.size >= total)) break;
  }
  const lista = [...vistos.values()];
  if (zeCamposExtra.length) {
    // resumo dos campos extras: quantos produtos com cada valor, e o valor nos exemplos que não dá para ligar
    for (const c of zeCamposExtra) {
      const cont = {}; for (const z of lista) { const v = JSON.stringify(z.extra ? z.extra[c.nome] : null); cont[v] = (cont[v] || 0) + 1; }
      console.log(`  campo ${c.nome}: ${Object.entries(cont).slice(0, 6).map(([v, n]) => v + "×" + n).join(" · ")}`);
    }
    for (const z of lista.filter((z) => /^(106287|106279|8855|8854|12739)$/.test(z.id))) console.log(`  exemplo ${z.id} ${z.nome}: ${JSON.stringify(z.extra)}`);
    const nl = lista.filter((z) => z.naoLiga);
    console.log(`Produtos do Zé que NÃO dá para ligar (pela API): ${nl.length}${nl.length ? " – ex.: " + nl.slice(0, 5).map((z) => z.nome + " (" + z.naoLiga + ")").join(" | ") : ""}`);
    // trava: se o campo escolhido marcar quase tudo, ele não quer dizer isso → não usa
    if (nl.length > lista.length * 0.6) { console.log("  (marcou produtos demais: não uso esse campo)"); for (const z of nl) delete z.naoLiga; }
  }
  if (lista.length < 100) throw new Error(`a API do Zé mandou só ${lista.length} produtos`);
  if (total && lista.length < total * 0.95) throw new Error(`a API do Zé mandou só ${lista.length} de ${total} produtos`);
  console.log(`Zé pela API: ${lista.length} produtos${total ? ` (o Zé diz ${total})` : ""}`);
  return lista;
}

async function zeColeta(browser) {
  if (!env.ZE_USUARIO || !env.ZE_SENHA) throw new Error("faltam os segredos ZE_USUARIO/ZE_SENHA");
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: "pt-BR" });
  const page = await ctx.newPage();
  await zeEntrar(page);
  const todos = [];
  const vistos = new Set();
  for (let p = 1; p <= 200; p++) {
    await abrirPaginaZe(page, p);
    if (p === 1 && MODO === "teste") await foto(page, `ze-pagina-${p}`);
    const linhas = await lerLinhasZe(page);
    const novas = linhas.filter((l) => !vistos.has(l.id));
    novas.forEach((l) => { vistos.add(l.id); l.pagina = p; delete l.debug; });
    console.log(`Zé página ${p}: ${linhas.length} linhas, ${novas.length} novas`);
    todos.push(...novas);
    if (!novas.length) break;
  }
  await ctx.close();
  return todos;
}
async function abrirPaginaZe(page, p) {
  await page.goto(`${BASE}/inventory?page=${p}&perPage=50`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await esp(2000);
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 2500); await esp(300); }
}
async function zeEntrar(page) {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector("input[type=password]", { timeout: 60000 });
  const email = page.locator("input[type=email], input[name*=mail i], input[id*=mail i]").first();
  const campo = (await email.count()) ? email : page.locator("input:not([type=password]):not([type=checkbox]):not([type=hidden])").first();
  await campo.fill(env.ZE_USUARIO);
  await page.locator("input[type=password]").first().fill(env.ZE_SENHA);
  await page.getByRole("button", { name: /entrar/i }).first().click();
  for (let i = 0; i < 40 && /\/login/.test(page.url()); i++) await esp(1000);
  if (/\/login/.test(page.url())) throw new Error("Zé: não consegui entrar (ZE_USUARIO/ZE_SENHA)");
  await esp(2500);
}


// 18/12: confere na PÁGINA do Zé se o produto tem o botão de ligar. Sem botão (ou botão travado) = o produto não existe
// para a loja no Zé (ex.: Lay's 30g/62g, Soda 350ml) → não é diferença. Só abre o navegador quando há produto a conferir,
// e guarda a resposta por 7 dias (memoria.zeBotao) para não abrir toda rodada.
async function zeConferirBotao(lista) {
  const browser = await abrirNavegador();
  const res = {};
  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: "pt-BR" });
    const page = await ctx.newPage();
    await zeEntrar(page);
    const porPag = new Map();
    for (const z of lista) { const p = z.pagina || 1; if (!porPag.has(p)) porPag.set(p, []); porPag.get(p).push(z); }
    for (const [p, zs] of porPag) {
      await abrirPaginaZe(page, p);
      const info = await page.evaluate((ids) => {
        const out = {};
        const rows = [...document.querySelectorAll('[data-testid="inventory-table-row"]')];
        for (const id of ids) {
          const t = document.querySelector(`[data-testid="product-availability-toggle-${id}"]`);
          if (!t) { out[id] = rows.length ? "sem botão" : "?"; continue; }
          const els = [t, ...(t.shadowRoot ? t.shadowRoot.querySelectorAll("input,button,[role=switch]") : [])];
          const travado = els.some((e) => e.disabled === true || e.getAttribute("disabled") !== null || e.getAttribute("aria-disabled") === "true");
          const vis = t.getBoundingClientRect(); const escondido = vis.width === 0 || vis.height === 0 || getComputedStyle(t).visibility === "hidden" || getComputedStyle(t).display === "none";
          out[id] = travado ? "botão travado" : escondido ? "sem botão" : "tem botão";
        }
        return out;
      }, zs.map((z) => z.id));
      Object.assign(res, info);
    }
    await ctx.close();
  } finally { await browser.close().catch(() => {}); }
  return res;
}

// ------------------------------------------------------------------ bebidas gelando
async function siteJson(metodo, caminho, corpo) {
  const url = String(env.SITE_URL || "").replace(/\/+$/, "");
  const r = await fetch(url + caminho, { method: metodo, headers: { "Content-Type": "application/json", "x-robo-token": env.ROBO_TOKEN }, body: corpo ? JSON.stringify(corpo) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`o site respondeu ${r.status} em ${caminho}: ${j.erro || ""}`);
  return j;
}
async function gelarBuscar() {
  try { return await siteJson("GET", "/api/robo/gelar"); }
  catch (e) { console.log("Bebidas gelando: não consegui ler a lista do site (o site já tem a versão 2026.12.10c?):", e.message); return null; }
}
const brMs = (s) => Date.parse(String(s).slice(0, 19) + "-03:00");
// tem algo para fazer? (item sem par ainda, ou na hora de ligar)
const gelarTemTrabalho = (gel) => !!gel && gel.itens.some((x) => !x.ze && !x.ifood || brMs(x.liga_em) <= Date.now());

// liga no Zé (entra de novo, vai na página onde o produto está e clica no interruptor se estiver desligado).
// alvo com quer = false: DESLIGA (só quando alguém pediu na tela "Ativar/desativar produtos" do site).
async function zeLigar(browser, alvos) {
  const res = {};
  const palavra = (a) => (a.quer === false ? "desligado" : "ligado");
  let cliques = 0;
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: "pt-BR" });
  const page = await ctx.newPage();
  try {
    await zeEntrar(page);
    const estado = (id) => page.evaluate((id) => {
      const t = document.querySelector(`[data-testid="product-availability-toggle-${id}"]`);
      if (!t) return "sumiu";
      const raiz = t.shadowRoot;
      for (const c of [t, ...(raiz ? raiz.querySelectorAll("input,[role=switch],[aria-checked],button") : [])]) {
        if (c.checked === true) return true;
        const ac = c.getAttribute && c.getAttribute("aria-checked");
        if (ac === "true") return true;
        if (ac === "false") return false;
      }
      if (typeof t.checked === "boolean") return t.checked;
      return null;
    }, id);
    const porPagina = new Map();
    for (const a of alvos) { if (!porPagina.has(a.pagina)) porPagina.set(a.pagina, []); porPagina.get(a.pagina).push(a); }
    for (const [pg, lista] of porPagina) {
      await abrirPaginaZe(page, pg);
      const mudei = [];
      for (const a of lista) {
        const quer = a.quer !== false;
        try {
          let st = await estado(a.id);
          if (st === "sumiu") {
            // o produto mudou de página: procura nas vizinhas
            for (const outra of [pg - 1, pg + 1].filter((n) => n >= 1)) { await abrirPaginaZe(page, outra); st = await estado(a.id); if (st !== "sumiu") break; }
          }
          if (st === "sumiu") { res[a.id] = "erro: não achei o produto na lista do Zé"; continue; }
          if (st === quer) { res[a.id] = "já estava " + palavra(a); continue; }
          if (st !== !quer) { res[a.id] = "erro: não consegui ler se está ligado (não cliquei)"; continue; } // nunca clica no escuro: poderia fazer o contrário
          const t = page.locator(`[data-testid="product-availability-toggle-${a.id}"]`);
          await t.scrollIntoViewIfNeeded().catch(() => {});
          if (cliques++) await esp(2000); // vários de uma vez ("Ativar todos"): um por vez, com pausa entre eles
          await t.click();
          await esp(2000);
          // se o Zé pedir confirmação, confirma
          const conf = page.locator("[role=dialog] button, hexa-v2-dialog button, [data-testid*=modal] button").filter({ hasText: quer ? /confirmar|ativar|ligar|sim|ok/i : /confirmar|desativar|desligar|pausar|continuar|\bsim\b|\bok\b/i }).filter({ hasNotText: /cancelar|não|voltar/i }).first();
          if (await conf.count().catch(() => 0)) { await conf.click().catch(() => {}); await esp(2500); }
          st = await estado(a.id);
          if (st === quer) mudei.push(a);
          if (st === quer) res[a.id] = palavra(a) + " " + new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
          else { res[a.id] = "erro: cliquei mas o Zé não mostrou " + palavra(a); await foto(page, `ze-ligar-erro-${a.id}`); }
        } catch (e) { res[a.id] = "erro: " + String(e.message).slice(0, 120); await foto(page, `ze-ligar-erro-${a.id}`); }
      }
      // abre a página de novo: só vale o que ficou gravado no Zé (o botão pode mudar na tela e o Zé recusar depois)
      if (mudei.length) {
        await abrirPaginaZe(page, pg);
        for (const a of mudei) if ((await estado(a.id).catch(() => null)) === (a.quer === false)) res[a.id] = "erro: cliquei, mas ao abrir de novo o Zé não mostrou " + palavra(a);
      }
    }
  } finally { await ctx.close(); }
  return res;
}

// acha os pares que faltam e, na hora, liga (ou só avisa, no modo teste)
async function gelarRodar(gel, ze, ifood, pares) {
  const ligar = gel.modo === "ligar";
  const L = prepararListas(ze, ifood);
  const zePorId = new Map(ze.map((z) => [String(z.id), z]));
  const ifPorId = new Map(ifood.map((f) => [String(f.id), f]));
  const mudancas = [];
  const agoraMs = Date.now();
  // 1) par de cada item (só calcula de novo se ainda não tem)
  for (const x of gel.itens) {
    if (x.ze || x.ifood) continue;
    const r = acharPar({ nome: x.nome, ean: x.ean, vkey: x.vkey }, L, pares, gel.vinculos || {}, gel.nomes || {});
    if (r.semPar) { x.status = "sem_par"; if (JSON.stringify(r.cand) !== JSON.stringify(x.cand)) mudancas.push({ id: x.id, status: "sem_par", cand: r.cand }); continue; }
    x.ze = r.ze; x.ifood = r.ifood;
    if (!r.ze.length && !r.ifood.length) { mudancas.push({ id: x.id, status: "feito", ze: [], ifood: [], detalhe: "Não vende no Zé/iFood" }); x.status = "feito"; continue; }
    mudancas.push({ id: x.id, status: x.status === "sem_par" ? "gelando" : undefined, ze: r.ze, ifood: r.ifood, cand: r.cand, detalhe: `Par achado por ${r.como}` });
    if (x.status === "sem_par") x.status = "gelando";
  }
  // 2) os que chegaram na hora
  // passou de 12 h da hora marcada (ex.: só reconheceu o produto dias depois): pode já ter acabado na loja, não ativa sozinho
  for (const x of gel.itens) if (x.status === "gelando" && agoraMs - brMs(x.liga_em) > 12 * 3600000) { x.status = "vencido"; mudancas.push({ id: x.id, status: "vencido", detalhe: "Reconheci o produto tarde demais: confira o estoque e ative na tela Ativar/desativar produtos" }); }
  const prontos = gel.itens.filter((x) => x.status === "gelando" && brMs(x.liga_em) <= agoraMs);
  for (const x of gel.itens) if (x.status === "sem_par" && agoraMs - brMs(x.liga_em) > 3 * 86400000) mudancas.push({ id: x.id, status: "vencido", detalhe: "Ninguém escolheu o produto em 3 dias" });
  if (!prontos.length) { if (mudancas.length) await siteJson("POST", "/api/robo/gelar", { itens: mudancas }); console.log(`Bebidas gelando: ${gel.itens.length} na lista, nenhuma na hora de ligar.`); return; }
  // Zé: quem está desligado agora
  // alguém desativou no site DEPOIS de a nota chegar: já sabia da nota, então não liga de novo (31/12)
  const desl = new Map((gel.desligados || []).map((d) => [d.app + d.id, d]));
  const naoLiga = (x, app, a) => { const d = desl.get(app + String(a.id)); return d && brMs(d.em) > brMs(x.chegou_em) ? `não ativei, desativado no site por ${d.por || "alguém"} em ${d.em.slice(8, 10)}/${d.em.slice(5, 7)} às ${d.em.slice(11, 16)}` : ""; };
  const zeLigarIds = new Map();
  for (const x of prontos) for (const a of x.ze || []) { const z = zePorId.get(String(a.id)); if (z && z.ativo !== true && !naoLiga(x, "ze", a)) zeLigarIds.set(String(a.id), z); }
  let zeRes = {};
  if (ligar && zeLigarIds.size) {
    const browser = await abrirNavegador();
    try { zeRes = await zeLigar(browser, [...zeLigarIds.values()]); } finally { await browser.close(); }
  }
  const linhasMsg = [];
  for (const x of prontos) {
    const zr = (x.ze || []).map((a) => {
      const z = zePorId.get(String(a.id));
      if (!z) return `${a.nome}: não achei no Zé`;
      if (z.ativo === true) return `${a.nome}: já estava ligado`;
      if (naoLiga(x, "ze", a) && !zeRes[String(a.id)]) return `${a.nome}: ${naoLiga(x, "ze", a)}`;
      return `${a.nome}: ${ligar ? zeRes[String(a.id)] || "erro" : "ligaria"}`;
    });
    const desligadosIf = (x.ifood || []).filter((a) => { const f = ifPorId.get(String(a.id)); return !f || f.ativo !== true; });
    const precisaIfood = desligadosIf.filter((a) => !naoLiga(x, "ifood", a)); // o site tira os outros antes de mandar para a extensão
    const ifr = (x.ifood || []).length ? (precisaIfood.length ? (ligar ? "ligar" : "ligaria: " + precisaIfood.map((a) => a.nome).join(", ")) : desligadosIf.length ? naoLiga(x, "ifood", desligadosIf[0]) : "já estava ligado") : null;
    const erro = zr.some((t) => /: erro/.test(t));
    mudancas.push({ id: x.id, status: !ligar ? "teste" : erro ? "erro" : "feito", zeRes: zr.join(" · ") || "não vende no Zé", ifoodRes: ifr || "não vende no iFood" });
    const fez = zr.filter((t) => !/já estava|não achei|: não ativei/.test(t));
    if (fez.length || (ifr && !/^(já estava|não ativei)/.test(ifr))) linhasMsg.push(`• ${x.nome}${fez.length ? `\n   Zé: ${fez.join("; ")}` : ""}${ifr && !/^(já estava|não ativei)/.test(ifr) ? `\n   iFood: ${ligar ? "pedi ao notebook para ligar" : ifr}` : ""}`);
  }
  await siteJson("POST", "/api/robo/gelar", { itens: mudancas, ze: { prontos: prontos.length, modo: gel.modo } });
  console.log(`Bebidas gelando: ${prontos.length} na hora de ligar (${ligar ? "ligando de verdade" : "modo teste"}).\n` + linhasMsg.join("\n"));
  const soQuente = prontos.every((x) => brMs(x.liga_em) <= brMs(x.chegou_em)); // destilado, chocolate…: ativa assim que a nota entra no Linx
  if (linhasMsg.length) await enviarWhatsApp(`${soQuente ? "📦 *Produtos da nota que não precisam gelar*" : "🧊 *Bebidas geladas (8 h depois da nota)*"}${ligar ? "" : " – TESTE, não liguei nada"}\n${linhasMsg.slice(0, 30).join("\n")}${linhasMsg.length > 30 ? `\n…e mais ${linhasMsg.length - 30}` : ""}\nDetalhes: site › menu › *Bebidas gelando*.`);
}

// site 29m, botão "Ligar": o que está diferente, com os códigos de cada app ("em" = app onde está desligado)
const paraLigar = (p, em) => ({ em, ze: [{ id: p.ze.id, nome: p.ze.nome }], ifood: [p.ifood, ...(p.grupo || []).filter((f) => f.id !== p.ifood.id)].slice(0, 8).map((f) => ({ id: f.id, nome: f.nome })) });

// ------------------------------------------------------------------ MODO=ligar (ligar.yml)
// Alguém pediu no site: liga ou desliga no Zé só o que foi pedido e conta o resultado.
async function ligarPedidos() {
  const { pedidos = [] } = await siteJson("GET", "/api/robo/ligar?desliga=1");
  if (!pedidos.length) { console.log("Nenhum produto para ligar ou desligar no Zé."); return; }
  const quer = (p) => p.acao !== "desligar";
  console.log(`${pedidos.length} pedido(s) no Zé: ${pedidos.map((p) => `${quer(p) ? "ligar" : "desligar"} ${p.nome}`).join(" | ")}`);
  let res = {}, erro = "";
  try {
    const lista = await zeColetaApi();
    const porId = new Map(lista.map((z) => [String(z.id), z]));
    // o nome que a pessoa copiou do Zé e colou no site: vale o produto com o nome igualzinho, se for um só; o site guarda o código
    const igual = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
    for (const p of pedidos) for (const a of p.alvos) if (a.porNome && !a.id) {
      const l = lista.filter((z) => igual(z.nome) === igual(a.nome));
      if (l.length === 1) { a.id = String(l[0].id); p.achou = [{ id: a.id, nome: l[0].nome }]; }
      else { a.id = "nome:" + a.nome; if (l.length) res[a.id] = "erro: tem mais de um produto com esse nome no Zé"; }
    }
    const alvos = new Map();
    for (const a of pedidos.flatMap((p) => p.alvos.map((x) => ({ ...x, quer: quer(p) })))) {
      const z = porId.get(String(a.id));
      if (!z) res[a.id] = res[a.id] || "erro: não encontrei o produto no Zé";
      else if (z.ativo === a.quer) res[a.id] = "já estava " + (a.quer ? "ligado" : "desligado");
      else alvos.set(String(a.id), { ...z, quer: a.quer });
    }
    if (alvos.size) {
      const browser = await abrirNavegador();
      try { res = { ...res, ...(await zeLigar(browser, [...alvos.values()])) }; } finally { await browser.close(); }
    }
  } catch (e) { erro = "erro: " + String(e.message).slice(0, 200); }
  const itens = pedidos.map((p) => {
    const rs = p.alvos.map((a) => ({ nome: a.nome, r: res[a.id] || erro || "erro: não tentei" }));
    const ruins = rs.filter((x) => /^erro/.test(x.r));
    return { id: p.id, ...(p.achou ? { achou: p.achou } : {}), ok: !ruins.length, res: ruins.length ? (rs.length > 1 ? "erro: " + ruins.map((x) => `${x.nome}: ${x.r.replace(/^erro: /, "")}`).join("; ") : ruins[0].r) : (rs.find((x) => /^(des)?ligado/.test(x.r)) || rs[0]).r };
  });
  await siteJson("POST", "/api/robo/ligar", { itens });
  console.log(itens.map((x) => `${x.id}: ${x.res}`).join("\n"));
  if (itens.some((x) => !x.ok)) process.exitCode = 1;
}
// ------------------------------------------------------------------ MODO=gelar (produtos.yml, chamado pelo site)
// Uma nota acabou de entrar no Linx com produto que não precisa gelar: acha os pares e ativa agora.
// Não compara Zé × iFood nem manda lista no grupo CAIXA: isso continua só na rodada de hora em hora.
async function gelarAgora() {
  const gel = await gelarBuscar();
  if (!gelarTemTrabalho(gel)) { console.log("Nenhum produto de nota para ativar agora."); return; }
  const ifood = montarIfood(await buscarIfood());
  const ze = (await zeColetaApi()).map((l) => ({ ...l, nome: limpa(l.nome), texto: limpa(l.texto) }));
  if (!ze.length) throw new Error("Zé: não li nenhum produto");
  const { pares } = ligarProdutos(ze, ifood, lerJson("produtos-vinculos.json", {}));
  await gelarRodar(gel, ze, ifood, pares);
}
if (MODO === "gelar") {
  try { await gelarAgora(); } catch (e) { console.error("ERRO:", e.message); process.exitCode = 1; } // a rodada de 30 min tenta de novo
  process.exit();
}
if (MODO === "ligar") {
  try { await ligarPedidos(); } catch (e) { console.error("ERRO:", e.message); process.exitCode = 1; }
  process.exit();
}

// ------------------------------------------------------------------ rodada
const memoria = lerJson(`${MEM}/estado.json`, { abertas: {}, avisos: {} });
const agoraMs = Date.now();
const podeAvisar = (chave) => agoraMs - (memoria.avisos[chave] || 0) > REPETIR_H * 3600 * 1000;
const marcouAviso = (chave) => { memoria.avisos[chave] = agoraMs; };
let falhou = false;
let gel = null, zeG = null, ifoodG = null, paresG = null, ifoodVelho = null;
try {
  // iFood primeiro (é rápido): se a lista estiver velha, nem vale a pena ler o Zé (a não ser que tenha bebida para ligar)
  gel = await gelarBuscar();
  const dados = await buscarIfood();
  // vale a leitura MAIS NOVA: a lista "Em venda" (de hora em hora) ou o catálogo inteiro (que também traz o ligado/desligado)
  const quandoAtivos = dados.ativos?.quando ? Date.parse(dados.ativos.quando) : 0;
  const quandoTodos = dados.todos?.quando ? Date.parse(dados.todos.quando) : 0;
  const quandoIfood = Math.max(quandoAtivos, quandoTodos);
  const idadeMin = quandoIfood ? Math.round((agoraMs - quandoIfood) / 60000) : Infinity;
  const quandoIfoodIso = quandoIfood ? new Date(quandoIfood).toISOString() : null;
  console.log(`iFood no site: Em venda ${dados.ativos ? dados.ativos.total + " (" + hora(dados.ativos.quando) + ")" : "nunca chegou"} · catálogo inteiro ${dados.todos ? dados.todos.total + " (" + hora(dados.todos.quando) + ")" : "nunca chegou"} · uso a leitura de ${quandoIfoodIso ? hora(quandoIfoodIso) + ", há " + idadeMin + " min (" + (quandoTodos >= quandoAtivos ? "catálogo inteiro" : "Em venda") + ")" : "—"}`);
  if (dados.erro) console.log("Último erro avisado pela extensão (hora de Brasília):", dados.erro.quando, dados.erro.texto);
  if (idadeMin > IFOOD_VELHO_MIN) {
    // erro da extensão só vale se for MAIS NOVO que a última leitura (o site guarda a hora de Brasília, sem fuso)
    const tErro = dados.erro?.quando ? Date.parse(String(dados.erro.quando).slice(0, 19) + "-03:00") : 0;
    const erroNovo = dados.erro && tErro > quandoIfood ? dados.erro : null;
    const motivo = erroNovo ? `A extensão avisou às ${hora(new Date(tErro).toISOString()).slice(-5)}: ${erroNovo.texto}` : !quandoIfood ? "A lista do iFood ainda não chegou ao site (a extensão foi instalada e configurada?)." : `A última lista do iFood é de ${hora(quandoIfoodIso)}. O computador da loja está ligado, com o navegador aberto e logado no iFood?`;
    if (podeAvisar("ifood-velho")) { await enviarWhatsApp(`🍺 *Produtos Zé × iFood*\n⚠️ Não consegui comparar agora: a lista do iFood está desatualizada.\n${motivo}`); marcouAviso("ifood-velho"); }
    if (!gelarTemTrabalho(gel)) throw new Error("lista do iFood desatualizada: " + motivo);
    ifoodVelho = motivo;
    console.log("Lista do iFood desatualizada: não comparo, mas sigo para as bebidas gelando (o Zé está em dia).");
  } else delete memoria.avisos["ifood-velho"];
  if (!dados.todos) console.log("ATENÇÃO: ainda não chegou o catálogo INTEIRO do iFood; por enquanto só sei quem está Em venda (produto desligado no iFood aparece como 'sem par').");
  const ifood = montarIfood(dados);
  ifoodG = ifood;

  let ze;
  try { ze = await zeColetaApi(); }
  catch (e) {
    console.log("Zé pela API falhou (" + e.message + "): leio pelas páginas, como antes.");
    const browser = await abrirNavegador();
    try { ze = await zeColeta(browser); }
    finally { await browser.close(); }
  }
  ze = ze.map((l) => ({ ...l, nome: limpa(l.nome), texto: limpa(l.texto) }));
  if (!ze.length) throw new Error("Zé: não li nenhum produto (a página do estoque mudou?)");
  zeG = ze;
  await enviarCatalogo(ze); // catálogo da loja: disponível/indisponível (se der erro, só avisa no registro)
  const zeSemEstado = ze.filter((x) => x.ativo == null).length;
  console.log(`Zé: ${ze.length} produtos, ${ze.filter((x) => x.ativo).length} ligados${zeSemEstado ? `, ${zeSemEstado} sem estado lido` : ""}`);

  const vinculos = lerJson("produtos-vinculos.json", {});
  const { pares, semPar, ignorados, eanSuspeitos = [] } = ligarProdutos(ze, ifood, vinculos);
  // só avisa o EAN suspeito de produto LIGADO em algum dos dois apps (desligado nos dois não atrapalha a venda)
  const susp = eanSuspeitos.filter((x) => x.ze.ativo === true || x.ifood.ativo === true);
  if (susp.length) console.log(`EAN igual com produto diferente: ${susp.length} → ${susp.map((x) => x.ze.nome + " × " + x.ifood.nome).join(" | ")}`);
  await enviarZeStatus(ze, pares); // site: "Desligados com estoque" (se falhar, só registra)
  paresG = pares;
  if (ifoodVelho) throw new Error("lista do iFood desatualizada: " + ifoodVelho);
  const { ligadoZe, ligadoIfood: ligadoIfood0 } = divergencias(pares);
  // 18/12: produto que NUNCA foi ligado no Zé (nos últimos 7 dias de rodadas) e está ligado no iFood = vendido só no iFood
  // (ex.: Lay's 30g/62g, Soda 350ml que nem dá para ligar no Zé). Não é erro: sai da lista. O robô aprende sozinho.
  const hojeMs = Date.now();
  memoria.zeLigou = memoria.zeLigou || {};
  memoria.zeDesde = memoria.zeDesde || new Date(hojeMs).toISOString();
  for (const z of ze) if (z.ativo === true) memoria.zeLigou[z.id] = new Date(hojeMs).toISOString().slice(0, 10);
  const historicoDias = (hojeMs - Date.parse(memoria.zeDesde)) / 864e5;
  const soIfood = historicoDias >= 7 ? ligadoIfood0.filter((p) => !memoria.zeLigou[p.ze.id]) : [];
  let ligadoIfood = ligadoIfood0.filter((p) => !soIfood.includes(p));
  memoria.zeBotao = memoria.zeBotao || {};
  const hojeStr = new Date(hojeMs).toISOString().slice(0, 10);
  for (const [k, v] of Object.entries(memoria.zeBotao)) if ((hojeMs - Date.parse(v.dia)) / 864e5 > 7) delete memoria.zeBotao[k];
  const conferir = ligadoIfood.map((p) => p.ze).filter((z) => !memoria.zeBotao[z.id]);
  if (conferir.length && conferir.length <= 30) {
    try {
      const r = await zeConferirBotao(conferir);
      for (const [id, v] of Object.entries(r)) if (v !== "?") memoria.zeBotao[id] = { dia: hojeStr, v };
      console.log(`Botão de ligar no Zé: ${conferir.map((z) => z.nome + " = " + (r[z.id] || "?")).join(" | ")}`);
    } catch (eB) { console.log("Não consegui conferir o botão de ligar no Zé: " + String(eB.message).slice(0, 150)); }
  }
  const semBotao = ligadoIfood.filter((p) => memoria.zeBotao[p.ze.id] && memoria.zeBotao[p.ze.id].v !== "tem botão");
  if (semBotao.length) console.log(`Sem botão de ligar no Zé (não existem no Zé, saem da lista): ${semBotao.map((p) => p.ze.nome).join(" | ")}`);
  ligadoIfood = ligadoIfood.filter((p) => !semBotao.includes(p));
  console.log(`Histórico do Zé: ${Math.floor(historicoDias)} dia(s)` + (soIfood.length ? ` · vendidos só no iFood (nunca ligados no Zé): ${soIfood.map((p) => p.ze.nome).join(" | ")}` : historicoDias < 7 ? " (aprendendo; a partir de 7 dias tira da lista quem nunca liga no Zé)" : ""));
  // na mensagem (grupo CAIXA e site) só entram pares com certeza Alta/Média/Certa: par "Baixa" pode ser produto errado
  // (ex.: Sukita 2L × Sukita Tubaína) e o aviso nunca pararia. Os de certeza baixa ficam só na planilha.
  const confiavel = (p) => certeza(p) !== "Baixa";
  const msgZe = ligadoZe.filter(confiavel), msgIfood = ligadoIfood.filter(confiavel);
  console.log(`Ligados Zé↔iFood: ${pares.length} (EAN ${pares.filter((p) => p.como === "EAN").length}, nome ${pares.filter((p) => p.como === "nome").length}, manual ${pares.filter((p) => p.como === "vínculo manual").length}) · sem par: ${semPar.length} · ignorados: ${ignorados.length}`);
  console.log(`Diferenças: ${ligadoZe.length} ligados só no Zé, ${ligadoIfood.length} ligados só no iFood`);

  // relatórios (ficam no "Artifacts" da rodada, no GitHub)
  await salvarRelatorio({ ligadoZe, ligadoIfood, pares, semPar, quandoIfoodIso, mensagem: textoProdutos(msgZe, msgIfood, agoraMs, susp), itens: [...msgZe.map((p) => paraLigar(p, "ifood")), ...msgIfood.map((p) => paraLigar(p, "ze"))] });
  fs.writeFileSync(`${DIR}/produtos.json`, JSON.stringify({ quando: new Date().toISOString(), ze, ifood: { quandoAtivos: dados.ativos?.quando, quandoTodos: dados.todos?.quando, total: ifood.length } }, null, 1));

  // aviso no grupo CAIXA: a cada rodada (de hora em hora), a lista INTEIRA, só se houver diferença.
  // Chegando aqui as duas leituras são recentes: Zé lido agora e iFood com no máximo IFOOD_VELHO_MIN minutos.
  const chave = (p) => `${p.ze.id}|${p.ifood.id}|${p.ze.ativo ? 1 : 0}`;
  const atuais = new Map([...msgZe, ...msgIfood].map((p) => [chave(p), p]));
  for (const x of susp) atuais.set(`ean|${x.ze.id}|${x.ifood.id}`, x);
  const resolvidas = Object.keys(memoria.abertas).filter((k) => !atuais.has(k));
  const abertas = {};
  for (const k of atuais.keys()) abertas[k] = memoria.abertas[k] || agoraMs;
  memoria.abertas = abertas;
  // trava de segurança: se a lista "Em venda" do iFood veio bem menor que de costume (leitura pela metade),
  // a comparação não é confiável → não manda no CAIXA e avisa no destino de sempre.
  const ifoodLigados = ifood.filter((x) => x.ativo === true).length;
  const ligadosAntes = memoria.ifoodLigados || 0;
  // 18/12: também é estranho quando quase tudo que está ligado no Zé aparece desligado no iFood (veio 168 de uma vez)
  const zeLigPar = pares.filter((p) => p.ze.ativo === true).length;
  const muitasDif = ligadoZe.length > Math.max(40, zeLigPar * 0.35);
  const leituraEstranha = (ligadosAntes >= 50 && ifoodLigados < ligadosAntes * 0.6) || muitasDif;
  if (muitasDif) console.log(`${ligadoZe.length} de ${zeLigPar} ligados no Zé aparecem desligados no iFood: leitura do iFood suspeita.`);
  if (!leituraEstranha) memoria.ifoodLigados = ifoodLigados;
  if (!naJanelaCaixa()) { memoria.caixaPendente = false; console.log(`Fora do horário do grupo CAIXA (${CAIXA_INI}–${CAIXA_FIM}, agora ${horaBr()}): não mando a lista.`); }
  else if (atuais.size && leituraEstranha) {
    console.log(`iFood com ${ifoodLigados} ligados (antes ${ligadosAntes}): leitura parece incompleta, não mando no CAIXA.`);
    if (podeAvisar("ifood-estranho")) { await enviarWhatsApp(`🍺 *Produtos Zé × iFood*\n⚠️ A leitura do iFood veio com só ${ifoodLigados} produtos ligados (antes eram ${ligadosAntes}). Não mandei a lista no grupo CAIXA para não avisar errado. Confira o computador da loja (iFood aberto e logado).`); marcouAviso("ifood-estranho"); }
  } else if (atuais.size) {
    const texto = textoProdutos(msgZe, msgIfood, agoraMs, susp) + `\nNovo aviso em 30 min, até ficar tudo igual.`;
    try { await enviarCaixa(texto); memoria.caixaPendente = true; delete memoria.avisos["caixa-erro"]; }
    catch (e) {
      console.error("ERRO no grupo CAIXA:", e.message);
      if (podeAvisar("caixa-erro")) { await enviarWhatsApp(`🍺 *Produtos Zé × iFood*\n❌ Não consegui mandar a lista no grupo CAIXA: ${String(e.message).slice(0, 250)}`); marcouAviso("caixa-erro"); }
    }
  } else if (memoria.caixaPendente) {
    // tinha mandado lista antes e agora zerou: avisa UMA vez que está tudo igual, depois fica em silêncio
    try {
      await enviarCaixa(textoProdutos([], [], agoraMs) + " Obrigado!");
      memoria.caixaPendente = false;
    } catch (e) { console.error("ERRO no grupo CAIXA (aviso de tudo igual):", e.message); }
  } else console.log("Tudo igual nos dois apps. ✅ (nada mandado no grupo CAIXA)");
  if (resolvidas.length) console.log(`${resolvidas.length} diferença(s) foram resolvidas desde a última rodada.`);
  delete memoria.avisos["erro"];
} catch (e) {
  falhou = true;
  console.error("ERRO:", e.message);
  if (!/desatualizada/.test(e.message) && podeAvisar("erro")) { await enviarWhatsApp(`🍺 *Produtos Zé × iFood*\n❌ O robô não conseguiu comparar: ${String(e.message).slice(0, 250)}`); marcouAviso("erro"); }
}
// bebidas gelando (depois da comparação; roda mesmo se a comparação falhou, desde que o Zé tenha sido lido)
if (gel && zeG && ifoodG && gelarTemTrabalho(gel)) {
  try { await gelarRodar(gel, zeG, ifoodG, paresG || []); }
  catch (e) {
    console.error("ERRO nas bebidas gelando:", e.message);
    if (podeAvisar("erro-gelar")) { await enviarWhatsApp(`🧊 *Bebidas gelando*\n❌ O robô não conseguiu ligar: ${String(e.message).slice(0, 250)}`); marcouAviso("erro-gelar"); }
  }
}
fs.writeFileSync(`${MEM}/estado.json`, JSON.stringify(memoria));
process.exit(falhou ? 1 : 0);
