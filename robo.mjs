// Robô de notas fiscais · Sertão Beer (Linx Empório) — Fase 1: só AVISA quando chega nota nova. (versão 48: modo "estoque" lê Estoque → Posição em valor · 47: notas com XML primeiro, o site mostra cada nota na hora, tempo de cada nota no log · 46k: motivo da sangria lendo o quadro certo do Linx, um clique por vez · 46i: associa produto pelo NOME quando o código de barras não existe no Linx · 46h: chama fntMostraDetalhes de qualquer elemento · 46g: abre o + das sangrias pelo comando do próprio Linx e lê o motivo · 46f: sangrias não somem quando a grade do Linx recarrega · manda ao site os itens das notas gravadas, para o aviso de gelar no grupo CAIXA · 46e: caixa mais rápido — manda Movimentação/Sangrias ao site logo, menos fotos e esperas menores)
// Roda no GitHub Actions (arquivo .github/workflows/robo.yml), de segunda a sábado às 10h, 14h e 18h.
//
// O que ele faz: entra no Linx Empório com o seu usuário, abre NF-e → Manifestação → Manifestação dest. NF-e,
// lê as notas dos últimos DIAS dias e manda no grupo do WhatsApp (Green API) as que ainda não tinha visto.
// Ele NÃO lança, NÃO manifesta, NÃO baixa XML e NÃO altera nada no Linx: só lê a tela.
//
// Segredos (Settings → Secrets and variables → Actions): LINX_USUARIO, LINX_SENHA, API_URL, API_TOKEN, DESTINO_ID, LEMBRETE_ID
// Modo (variável MODO): diagnostico (não envia nada, só gera os prints) · testar (envia só para o LEMBRETE_ID) · valer (envia no grupo e grava)
 
import { ligarCache } from "./linx_cache.mjs";
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
 
const env = process.env;
// O Linx só aceita ser aberto pela página de entrada (index.htm). Abrir direto o Default.aspx manda para index_erro.htm.
const LINX_URL = (env.LINX_URL || "http://sertaobeer.linxemporio.com.br/index.htm").replace(/Default\.aspx.*$/i, "index.htm");
const LINX_BASE = LINX_URL.replace(/[^/]*$/, "");
// v49: ENSAIO=sim lê o Linx de verdade, mas não manda nada para o site nem para o WhatsApp, e o log só mostra tempos e contagens
const ENSAIO = (env.ENSAIO || "").trim() === "sim";
const T_INICIO = Date.now();
const ARQ_VISTAS = "vistas.json";
const PASTA = "diagnostico";
 
function hojeFortaleza(deslocDias = 0) {
  const d = new Date(Date.now() - 3 * 3600 * 1000 + deslocDias * 86400000);
  return d.toISOString().slice(0, 10);
}
const br = (iso) => iso.split("-").reverse().join("/");
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
 
async function enviarWhatsApp(texto, destino) {
  const base = String(env.API_URL || "").trim().replace(/\/+$/, "");
  const token = String(env.API_TOKEN || "").trim();
  const para = String(destino || env.DESTINO_ID || "").trim();
  if (!base || !token || !para) throw new Error("faltam API_URL, API_TOKEN ou DESTINO_ID");
  const r = await fetch(`${base}/sendMessage/${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatId: para, message: texto }),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`Green API ${r.status}: ${t.slice(0, 200)}`);
  return t;
}
 
// funções que rodam dentro da página do Linx
const LIB = `
const D=()=>{const o=[document];const w=d=>{for(const f of d.querySelectorAll('iframe,frame')){try{const c=f.contentDocument;if(c){o.push(c);w(c);}}catch(e){}}};w(document);return o;};
const N=s=>String(s||'').replace(/\\s+/g,' ').trim().toUpperCase();
const V=el=>{const r=el.getBoundingClientRect();if(r.width<2||r.height<2)return false;const st=el.ownerDocument.defaultView.getComputedStyle(el);return st.visibility!=='hidden'&&st.display!=='none';};
const ACHAR=(texto,exato,sel)=>{const a=N(texto);let m=null;for(const d of D())for(const el of d.querySelectorAll(sel||'a,button,span,div,li,td,label,input,b')){if(!V(el))continue;const t=N(el.tagName==='INPUT'?el.value:el.innerText);if(!(exato?t===a:t.includes(a)))continue;if(!m||(el.innerText||'').length<=(m.innerText||'').length)m=el;}return m;};
const CLICAR=el=>{if(!el)return false;el.scrollIntoView({block:'center'});for(const t of ['mouseover','mousedown','mouseup'])el.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,view:el.ownerDocument.defaultView}));el.click();return true;};
const TXT=d=>d.body?N(d.body.innerText+' '+[...d.querySelectorAll('input[type=submit],input[type=button],button,input[value]')].map(e=>e.value||'').join(' ')):'';
const TEM=t=>D().some(d=>TXT(d).includes(N(t)));
const DOC=t=>D().find(d=>TXT(d).includes(N(t)));
const MAN=()=>{const ds=D();return ds.find(d=>d.body&&/\\b\\d{44}\\b/.test(d.body.innerText))||ds.find(d=>TXT(d).includes('CHAVE DE ACESSO'))||ds.find(d=>/\\/nf-e\\/manifestacao/i.test(d.location.href))||DOC('Manifestação do Destinatário');};
const NA_MAN=()=>{const d=MAN();return !!d&&/MANIFESTA/.test(TXT(d))&&!/\\/dashboard/i.test(d.location.href);};
const POR=(el,v)=>{el.focus();el.value=v;for(const t of ['input','change','keyup','blur'])el.dispatchEvent(new Event(t,{bubbles:true}));};
`;
 
 
class Navegador {
  constructor(context, page) {
    this.context = context;
    this.page = page;
    this.alertas = [];
    this.janelas = [];
    this.erros = [];
    this.rede = [];
    context.on("requestfailed", (r) => {
      if (this.rede.length < 40) this.rede.push(`${(r.failure() || {}).errorText || "falhou"} · ${r.url().slice(0, 140)}`);
    });
    this.prender(page);
    // o Linx abre o sistema numa janela nova: o robô passa a trabalhar sempre na janela mais nova
    context.on("page", (p) => {
      this.prender(p);
      this.page = p;
      this.janelas.push("nova janela aberta");
    });
  }
  prender(p) {
    p.on("console", (m) => {
      if (m.type() === "error" && this.erros.length < 40) this.erros.push(m.text().slice(0, 200));
    });
    p.on("dialog", (d) => {
      this.alertas.push(d.message() + (this.passo ? ` [no passo: ${this.passo}]` : ""));
      d.accept().catch(() => {});
    });
    p.on("close", () => {
      if (this.page === p) {
        const abertas = this.context.pages().filter((x) => !x.isClosed());
        if (abertas.length) this.page = abertas[abertas.length - 1];
      }
    });
  }
  // procura em todas as janelas abertas a que tem o campo de senha
  async janelaComSenha() {
    for (const p of [...this.context.pages()].reverse()) {
      if (p.isClosed()) continue;
      for (const fr of p.frames()) {
        const tem = await fr.evaluate(() => !!document.querySelector("input[type=password]")).catch(() => false);
        if (tem) {
          this.page = p;
          return true;
        }
      }
    }
    return false;
  }
  async ir(url) {
    try {
      await this.page.goto(url, { waitUntil: "load", timeout: 60000 });
      await esperar(1500);
      return { erro: "" };
    } catch (e) {
      return { erro: String(e.message || e).split("\n")[0] };
    }
  }
  // roda o script em TODAS as janelas da página (inclusive iframes de outro endereço) e devolve o primeiro resultado útil
  async js(expr) {
    const code = `(()=>{${LIB_JS};return (${expr});})()`;
    let ultimo, erro;
    for (const fr of this.page.frames()) {
      try {
        const v = await fr.evaluate(code);
        if (v) return v;
        if (ultimo === undefined) ultimo = v;
      } catch (e) {
        erro = e;
      }
    }
    if (ultimo === undefined && erro) throw erro;
    return ultimo;
  }
  async salvarPaginas(nome) {
    // v46e: no modo caixa só guarda as páginas quando deu erro (ou no login), para ganhar tempo
    if (CAIXA_RAPIDO && !/erro|login|sangria/i.test(String(nome))) return []; // v46f: a tela das sangrias sempre fica guardada
    fs.mkdirSync(`${PASTA}/paginas`, { recursive: true });
    const lista = [];
    let i = 0;
    for (const fr of this.page.frames()) {
      i++;
      const html = await fr.content().catch((e) => `erro ao ler: ${e}`);
      fs.writeFileSync(`${PASTA}/paginas/${nome}-janela${i}.html.txt`, html);
      lista.push({ janela: i, url: fr.url(), tamanho: html.length, temSenha: /type=["']?password/i.test(html) });
    }
    return lista;
  }
  estado() {
    return this.js(`({url:location.href,titulo:document.title,texto:(document.body?document.body.innerText:'').replace(/\\s+/g,' ').slice(0,300)})`).catch((e) => ({ erro: String(e) }));
  }
  async foto() {
    return (await this.page.screenshot({ type: "jpeg", quality: 50 })).toString("base64");
  }
}
const LIB_JS = LIB;
// v46e: no modo caixa o robô não tira foto de cada passo (só de erro). Para voltar a tirar todas: segredo/variável FOTOS=sim
const CAIXA_RAPIDO = (env.MODO || "").trim() === "caixa" && (env.FOTOS || "").trim() !== "sim";
 
// clica como uma pessoa (mouse de verdade) no texto pedido, procurando em todas as janelas e quadros
async function clicarReal(nav, texto, exato) {
  for (const fr of nav.page.frames()) {
    const loc = fr.getByText(texto, { exact: exato });
    const n = await loc.count().catch(() => 0);
    for (let k = 0; k < n; k++) {
      const el = loc.nth(k);
      if (!(await el.isVisible().catch(() => false))) continue;
      try {
        await el.click({ timeout: 2500 });
        return true;
      } catch {}
    }
  }
  return false;
}
async function clicarTexto(nav, texto, { exato = true, sel = "", tentativas = 20 } = {}) {
  for (let i = 0; i < tentativas; i++) {
    if (await clicarReal(nav, texto, exato)) return true;
    const ok = await nav.js(`CLICAR(ACHAR(${JSON.stringify(texto)},${exato},${JSON.stringify(sel)}))`).catch(() => false);
    if (ok) return true;
    await esperar(500);
  }
  throw new Error(`não achei na tela: "${texto}"`);
}
// digita como uma pessoa: clica no campo, apaga o que tiver e digita tecla por tecla
async function digitar(loc, valor) {
  await loc.click({ timeout: 5000 });
  await loc.fill("");
  await loc.pressSequentially(String(valor), { delay: 50 });
  return (await loc.inputValue().catch(() => "")) === String(valor);
}
async function senhaNaTela(nav) {
  for (const fr of nav.page.frames()) {
    const p = fr.locator("input[type=password]").first();
    if ((await p.count().catch(() => 0)) && (await p.isVisible().catch(() => false))) return fr;
  }
  return null;
}
async function esperarTexto(nav, texto, tentativas = 30) {
  for (let i = 0; i < tentativas; i++) {
    if (await nav.js(`TEM(${JSON.stringify(texto)})`).catch(() => false)) return true;
    await esperar(500);
  }
  return false;
}
 
// Lê a lista de notas de ENTRADA já lançadas (Operações → Fiscal → Notas Fiscais → lupa "Pesquisar Nota Fiscal").
// Só pesquisa: não abre, não altera e não grava nenhuma nota.
// abre o menu ☰ da esquerda; o Linx às vezes demora a responder logo depois do login, então tenta por até ~60 s
// fecha comunicados/avisos que o Linx abre por cima da tela (ex.: "Comunicado importante" com "Ler mais tarde...").
// Só clica em botões de adiar/fechar – nunca em "OK"/"Confirmar".
async function fecharAvisos(nav) {
  let fechou = 0;
  for (const f of nav.page.frames()) {
    const n = await f.evaluate(() => {
      const vis = (e) => !!e && e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden";
      let c = 0;
      for (const b of document.querySelectorAll("button,a,input[type=button],span,div")) {
        if (!vis(b)) continue;
        const t = ((b.innerText || b.value || "") + "").trim();
        if (t.length > 25 || b.children.length > 2) continue;
        if (/^(Ler mais tarde\.*|Lembrar mais tarde|Agora n[aã]o)$/i.test(t)) { b.click(); c++; }
      }
      return c;
    }).catch(() => 0);
    fechou += n;
  }
  if (fechou) await esperar(1200);
  return fechou;
}
 
async function abrirMenu(nav, itemEsperado, forcarClique = false) {
  for (let t = 0; t < 15; t++) {
    await fecharAvisos(nav);
    if (!(forcarClique && t === 0) && (await nav.js(`!!ACHAR(${JSON.stringify(itemEsperado)},true,'')`).catch(() => false))) return true;
    await nav.page.mouse.click(34, 92).catch(() => {});
    await esperar(1500);
    if (await nav.js(`!!ACHAR(${JSON.stringify(itemEsperado)},true,'')`).catch(() => false)) return true;
    await nav.js(`(()=>{const e=document.elementFromPoint(34,92);if(!e||/^(IFRAME|FRAME|HTML|BODY)$/.test(e.tagName))return false;return CLICAR(e);})()`).catch(() => {});
    await esperar(1500);
    if (await nav.js(`!!ACHAR(${JSON.stringify(itemEsperado)},true,'')`).catch(() => false)) return true;
    await nav.page.keyboard.press("Escape").catch(() => {});
    await esperar(1000);
  }
  return false;
}
 
async function abrirNotasFiscais(nav, foto) {
  // abrir o menu ☰ e ir em Operações → Fiscal → Notas Fiscais
  await abrirMenu(nav, "Operações", true);
  await clicarTexto(nav, "Operações");
  await esperar(800);
  await clicarTexto(nav, "Fiscal");
  await esperar(800);
  await foto("L1. Menu Operações → Fiscal");
  await clicarTexto(nav, "Notas Fiscais");
  if (!(await esperarTexto(nav, "Modelo de documento fiscal", 40))) throw new Error("a tela Notas Fiscais não abriu");
  await esperar(1500);
  await foto("L2. Tela Notas Fiscais");
}
 
// MAPEAR (só para eu construir o lançamento automático): abre uma nota de entrada pelo caminho normal até a tela
// "Ajustes Importação Dados NF-e", salva o código e as fotos de cada tela e CANCELA. Não grava nada.
async function escolherOpcao(nav, textoOpcao) {
  for (const fr of nav.page.frames()) {
    const ok = await fr.evaluate((t) => {
      const N = (s) => String(s || "").replace(/\s+/g, " ").trim().toUpperCase();
      for (const sel of document.querySelectorAll("select")) {
        const op = [...sel.options].find((o) => N(o.text).includes(N(t)));
        if (op) return { id: sel.id || sel.name, valor: op.value, texto: op.text };
      }
      return null;
    }, textoOpcao).catch(() => null);
    if (!ok) continue;
    const loc = fr.locator(ok.id ? `select[id="${ok.id}"], select[name="${ok.id}"]` : "select").first();
    await loc.selectOption(ok.valor, { force: true }).catch(async () => {
      await fr.evaluate(({ id, valor }) => {
        const sel = document.getElementById(id) || document.getElementsByName(id)[0];
        sel.value = valor;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }, ok).catch(() => {});
    });
    await esperar(3500);
    return ok.texto;
  }
  return null;
}
 
// quadro (frame) da tela Notas Fiscais (ManterNotaFiscal.aspx), onde ficam a barra Incluir/Salvar/Cancelar e os campos
async function frameNF(nav) {
  for (let i = 0; i < 40; i++) {
    for (const fr of nav.page.frames()) {
      if (await fr.evaluate(() => !!document.getElementById("dToolbar_lnkInclui")).catch(() => false)) return fr;
    }
    await esperar(500);
  }
  return null;
}
// escolhe uma opção num combo do Linx (select escondido + jQuery multiselect) pelo texto
async function comboLinx(fr, idOuPadrao, texto, espera = 30) {
  for (let i = 0; i < espera; i++) {
    const r = await fr.evaluate(({ idOuPadrao, texto }) => {
      const N = (s) => String(s || "").replace(/\s+/g, " ").trim().toUpperCase();
      let sels = [];
      if (idOuPadrao.startsWith("#")) { const e = document.getElementById(idOuPadrao.slice(1)); if (e) sels = [e]; }
      else { const re = new RegExp(idOuPadrao); sels = [...document.querySelectorAll("select")].filter((s) => [...s.options].some((o) => re.test(o.text.trim()))); }
      for (const sel of sels) {
        if (sel.disabled) continue;
        const op = [...sel.options].find((o) => (texto instanceof Object ? false : N(o.text).includes(N(texto))));
        if (!op) continue;
        sel.value = op.value;
        if (window.jQuery) { try { window.jQuery(sel).val(op.value).trigger("change"); window.jQuery(sel).multiselect && window.jQuery(sel).multiselect("refresh"); } catch (e) { sel.dispatchEvent(new Event("change", { bubbles: true })); } }
        else sel.dispatchEvent(new Event("change", { bubbles: true }));
        return { id: sel.id, texto: op.text.trim() };
      }
      return null;
    }, { idOuPadrao, texto }).catch(() => null);
    if (r) { await esperar(3000); return r; }
    await esperar(500);
  }
  return null;
}
 
// MAPEAMENTO (só leitura): guarda as telas usadas para baixar o XML e colocar a nota no Linx sem ninguém.
// Não manifesta, não baixa, não importa e não grava nada.
async function mapearXml(nav, foto) {
  const res = { passos: [] };
  await abrirNotasFiscais(nav, foto);
  const fr = await frameNF(nav);
  if (!fr) throw new Error("não achei a tela Notas Fiscais");
  await abrirFormularioEntrada(nav, foto, fr);
  await esperar(2000);
  // botão laranja "BUSCAR ARQUIVO"
  const clicou = await fr.evaluate(() => {
    const b = [...document.querySelectorAll("input,button,a,span,div")].find((e) => /^\s*BUSCAR ARQUIVO\s*$/i.test(e.value || e.innerText || "") && e.offsetParent !== null);
    if (!b) return false; b.click(); return true;
  }).catch(() => false);
  res.clicouBuscar = clicou;
  await esperar(6000);
  await foto("X1. Janela Buscar Arquivo NF-e");
  await nav.salvarPaginas("x1-buscar-arquivo").catch(() => {});
  // descreve os campos da janela (sem mexer)
  for (const f of nav.page.frames()) {
    const d = await f.evaluate(() => {
      const arq = [...document.querySelectorAll("input[type=file]")].map((e) => ({ id: e.id, name: e.name, accept: e.accept, onchange: (e.getAttribute("onchange") || "").slice(0, 200) }));
      const grade = [...document.querySelectorAll("table")].filter((t) => /Último Manifesto|Ultimo Manifesto/i.test(t.innerText || "")).map((t) => ({ id: t.id, linhas: t.rows.length, html: t.outerHTML.slice(0, 4000) }));
      const botoes = [...document.querySelectorAll("input[type=button],button,a")].filter((e) => e.offsetParent !== null).map((e) => ({ id: e.id, txt: (e.value || e.innerText || "").trim().slice(0, 40), onclick: (e.getAttribute("onclick") || "").slice(0, 150) })).filter((b) => b.txt || b.onclick).slice(0, 60);
      return arq.length || grade.length ? { url: location.href, arq, grade, botoes } : null;
    }).catch(() => null);
    if (d) res.passos.push(d);
  }
  await foto("X2. Campos da janela Buscar Arquivo", JSON.stringify(res.passos).slice(0, 6000));
  // sai sem fazer nada
  await fr.evaluate(() => document.getElementById("dToolbar_lnkCancela").click()).catch(() => {});
  await esperar(1500);
  return res;
}
 
async function mapearLancamento(nav, foto) {
  await abrirNotasFiscais(nav, foto);
  const fr = await frameNF(nav);
  if (!fr) throw new Error("não achei a barra de botões da tela Notas Fiscais");
  // 1) Incluir (nova nota) – só abre o formulário, não grava
  await fr.evaluate(() => document.getElementById("dToolbar_lnkInclui").click());
  await esperar(3500);
  // 2) Tipo de Nota: Entrada
  for (let i = 0; i < 20; i++) {
    const ok = await fr.evaluate(() => { const r = document.getElementById("rdbVeDoIndOpe0"); if (!r || r.disabled) return false; r.click(); return true; }).catch(() => false);
    if (ok) break;
    await esperar(500);
  }
  await esperar(3000);
  const op = await comboLinx(fr, "#cmbOperCodRet", "Compras para Industrialização");
  const mod = await comboLinx(fr, "#cmbTDFICod", "Nota Fiscal Eletrônica");
  await foto("M1. Incluir + Entrada + Compras + NF-e", JSON.stringify({ operacao: op, modelo: mod }));
  await nav.salvarPaginas("m2-cabecalho").catch(() => {});
  // 3) notas disponíveis em "NF-e importar"
  let opcoes = null;
  for (let i = 0; i < 20 && !opcoes; i++) {
    opcoes = await fr.evaluate(() => { for (const s of document.querySelectorAll("select")) { const t = [...s.options].map((o) => o.text.trim()); if (t.some((x) => /^\d+ - \d+ - \d{2}\/\d{2}\/\d{4}/.test(x))) return { id: s.id, t }; } return null; }).catch(() => null);
    if (!opcoes) await esperar(500);
  }
  await foto("M2. Notas em 'NF-e importar'", JSON.stringify(opcoes));
  const alvo = opcoes && opcoes.t.find((t) => /^\d+ - \d+ - /.test(t));
  let abriu = false;
  if (alvo) {
    await comboLinx(fr, "#" + opcoes.id, alvo);
    await esperar(1500);
    // botão "Importar Arquivo Selecionado" da NF-e (id btnImportarNFe) – existe outro igual para CT-e, por isso pelo id
    await fr.evaluate(() => document.getElementById("btnImportarNFe").click());
    // esperar o Linx terminar de "Buscar dados XML" e montar a lista de produtos da janela de Ajustes
    for (let i = 0; i < 180 && !abriu; i++) {
      await esperar(500);
      abriu = await fr.evaluate(() => {
        const d = document.getElementById("divDadosImportar");
        const b = document.getElementById("btn_FinalizarImportacao");
        return !!d && d.innerText.trim().length > 50 && !!b && !b.disabled;
      }).catch(() => false);
    }
    await esperar(1500);
    await foto("M3. Tela Ajustes Importação Dados NF-e (" + alvo + ")" + (abriu ? "" : " – NÃO carregou em 90 s"));
    await nav.salvarPaginas("m3-ajustes").catch(() => {});
    if (abriu) {
      // rolar a lista de produtos até o fim e fotografar de novo
      await fr.evaluate(() => { const d = document.getElementById("divDadosImportar"); d.scrollIntoView(); let p = d; while (p) { if (p.scrollHeight > p.clientHeight + 5) p.scrollTop = p.scrollHeight; p = p.parentElement; } }).catch(() => {});
      await esperar(800);
      await foto("M3b. Ajustes (rolado até o fim)");
      // CANCELAR a janela de Ajustes: não salva associação e não importa
      await fr.evaluate(() => document.getElementById("btn_CancelarImportacao").click()).catch(() => {});
      await esperar(2000);
      await foto("M4. Depois de Cancelar os Ajustes");
    }
  }
  // 4) Cancelar a nota (botão ⊘ da barra) – descarta tudo, nada é gravado
  await fr.evaluate(() => document.getElementById("dToolbar_lnkCancela").click()).catch(() => {});
  await esperar(2500);
  await foto("M5. Nota cancelada (nada gravado)");
  return { opcoes: opcoes && opcoes.t, alvo, ajustes: abriu };
}
 
// ===================== LANÇAR NOTA (modo "lancar") =====================
// Faz a entrada da nota no Linx: Incluir → Entrada → Compras → NF-e → NF-e importar → Ajustes → Importar →
// Data/Hora de Entrada → Pagamento À vista / Conta Compras a Vista → Salvar.
// TRAVAS: não grava se algum produto não estiver associado, se faltar unidade, se o CST não for 60/00
// ou se o total da nota no formulário não bater com o total do XML. Com GRAVAR=nao faz tudo e CANCELA no fim.
const CFOP_POR_CST = { "60": "1403", "00": "1403", "90": "1403", "10": "1403" }; // igual à Maria: tudo entra com 1403 (CST 90 = Donizete, venda com ST, CFOP 5403 → entrada 1403)
 
async function abrirFormularioEntrada(nav, foto, fr) {
  await fr.evaluate(() => document.getElementById("dToolbar_lnkInclui").click());
  await esperar(3500);
  for (let i = 0; i < 20; i++) {
    const ok = await fr.evaluate(() => { const r = document.getElementById("rdbVeDoIndOpe0"); if (!r || r.disabled) return false; r.click(); return true; }).catch(() => false);
    if (ok) break;
    await esperar(500);
  }
  await esperar(3000);
  const op = await comboLinx(fr, "#cmbOperCodRet", "Compras para Industrialização");
  const mod = await comboLinx(fr, "#cmbTDFICod", "Nota Fiscal Eletrônica");
  if (!op || !mod) throw new Error("não consegui escolher Operação/Modelo da nota");
}
 
// lista "NF-e importar": notas que já estão no Linx e AINDA NÃO foram lançadas (é a fila oficial do próprio Linx)
async function lerPendentesImportar(nav, foto) {
  await abrirNotasFiscais(nav, foto);
  const fr = await frameNF(nav);
  if (!fr) throw new Error("não achei a tela Notas Fiscais");
  await abrirFormularioEntrada(nav, foto, fr);
  let lista = null;
  for (let i = 0; i < 20 && !lista; i++) {
    lista = await fr.evaluate(() => { const s = document.getElementById("cmbHiGACod"); return s ? [...s.options].map((o) => o.text.trim()).filter((t) => /^\d+ - /.test(t)) : null; }).catch(() => null);
    if (!lista) await esperar(500);
  }
  const out = (lista || []).map((t) => { const [numero, serie, data] = t.split(" - "); return { numero: String(parseInt(numero, 10)), serie, data }; });
  // notas que o Linx já baixou da SEFAZ mas ainda não estão na lista (janela "BUSCAR ARQUIVO")
  try {
    const frB = await abrirBuscarArquivo(nav, fr);
    if (frB) {
      const grade = await lerGradeBuscar(frB);
      for (const g of grade) if (!out.some((o) => o.numero === g.numero && String(parseInt(o.serie, 10)) === String(parseInt(g.serie, 10)))) out.push({ numero: g.numero, serie: g.serie.trim(), data: g.data, origem: "buscar", manifesto: g.ultimoManifesto });
      await fecharBuscarArquivo(nav);
    }
  } catch (eB) { /* a lista principal já serve */ }
  await fr.evaluate(() => document.getElementById("dToolbar_lnkCancela").click()).catch(() => {});
  await esperar(1500);
  await foto("P1. Notas pendentes em 'NF-e importar' + 'Buscar Arquivo'", JSON.stringify(out));
  return out;
}
 
// Ciência da Operação + pedido do XML à SEFAZ, pela tela de Manifestação (só com CIENCIA_AUTO=sim)
async function cienciaPelaManifestacao(nav, foto, chave) {
  if (!(await abrirMenu(nav, "NF-e"))) throw new Error("menu não abriu");
  await clicarTexto(nav, "NF-e");
  await esperar(900);
  await fecharAvisos(nav);
  if (!(await clicarReal(nav, "Manifestação dest. NF-e", false))) await nav.js(`CLICAR(ACHAR('Manifestação dest',false,''))`).catch(() => {});
  let frM = null;
  for (let i = 0; i < 60 && !frM; i++) {
    await esperar(500);
    for (const f of nav.page.frames()) if (await f.evaluate(() => !!document.getElementById("txtHiGaChvAce")).catch(() => false)) { frM = f; break; }
  }
  if (!frM) throw new Error("a tela de Manifestação não abriu");
  await frM.evaluate((c) => { const e = document.getElementById("txtHiGaChvAce"); e.value = c; document.getElementById("btnPesquisar").click(); }, chave);
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) {
    await esperar(500);
    ok = await frM.evaluate((c) => {
      const tr = [...document.querySelectorAll("tr")].find((t) => (t.innerText || "").includes(c));
      const chk = tr && tr.querySelector("input[id^='chkNFe_']");
      if (!chk) return false;
      document.querySelectorAll("input[id^='chkNFe_']").forEach((x) => { x.checked = false; });
      chk.checked = true;
      return true;
    }, chave).catch(() => false);
  }
  if (!ok) throw new Error("não achei a nota na Manifestação");
  const jaTemCiencia = await frM.evaluate((c) => {
    const tr = [...document.querySelectorAll("tr")].find((t) => (t.innerText || "").includes(c));
    const chk = tr && tr.querySelector("input[id^='chkNFe_']");
    try { if (chk && typeof CheckOnClick === "function") CheckOnClick(chk); } catch (e) {}
    return /Ci[êe]ncia da Opera/i.test(tr ? tr.innerText : "");
  }, chave).catch(() => false);
  if (!jaTemCiencia) {
    await foto("M1. Manifestação: nota marcada para Ciência da Operação");
    await frM.evaluate(() => EnviaManifesto("210210", ""));   // as 2 perguntas (manifestar / pedir XML) são confirmadas automaticamente
    await esperar(15000);
    await foto("M2. Depois da Ciência da Operação");
  } else {
    // a Ciência já foi feita antes e o XML não chegou: pede de novo o XML à SEFAZ e ressincroniza só esta nota
    await foto("M1. Manifestação: Ciência já feita – pedindo o XML de novo (Download XML + Resync)");
    await frM.evaluate(() => EnviaManifesto("999999", "")).catch(() => {});
    await esperar(12000);
    await frM.evaluate(() => { try { Ressincronizar(); } catch (e) {} }).catch(() => {});
    await esperar(12000);
    await foto("M2. Depois do pedido de XML");
  }
  return jaTemCiencia ? "download" : "ciencia";
}
 
// ===== Janela "BUSCAR ARQUIVO" (ImpXMLNFe.aspx): lista as NF-e que o Linx já baixou da SEFAZ e ainda não foram importadas.
// Clicar numa linha (ClicaLinha) carrega a nota direto na tela de Ajustes – sem precisar baixar XML no Portal.
async function abrirBuscarArquivo(nav, fr) {
  const clicou = await fr.evaluate(() => {
    const b = [...document.querySelectorAll("input,button,a,span,div")].find((e) => /^\s*BUSCAR ARQUIVO\s*$/i.test(e.value || e.innerText || "") && e.offsetParent !== null);
    if (!b) return false; b.click(); return true;
  }).catch(() => false);
  if (!clicou) return null;
  for (let i = 0; i < 60; i++) {
    await esperar(500);
    for (const f of nav.page.frames()) {
      if (!/ImpXMLNFe\.aspx/i.test(f.url())) continue;
      const pronto = await f.evaluate(() => !!document.getElementById("divNFePendente") || !!document.getElementById("dtgNFePendente")).catch(() => false);
      if (pronto) { await esperar(1500); return f; }
    }
  }
  return null;
}
async function lerGradeBuscar(frB) {
  return frB.evaluate(() => {
    const out = [];
    for (const tr of document.querySelectorAll("#dtgNFePendente tbody tr")) {
      const chk = tr.querySelector("input[id^='chk_']");
      const td = [...tr.querySelectorAll("td")].map((t) => (t.innerText || "").trim());
      if (!chk || td.length < 6 || !/^\d+$/.test(td[1])) continue;
      out.push({ numero: String(parseInt(td[1], 10)), serie: td[2], data: td[3], ultimoManifesto: td[5],
        higa: chk.getAttribute("higacod"), esta: chk.getAttribute("estacod"), empr: chk.getAttribute("emprcod"), ultevento: chk.getAttribute("ultevento") || "" });
    }
    return out;
  }).catch(() => []);
}
async function fecharBuscarArquivo(nav) {
  for (const f of nav.page.frames()) {
    await f.evaluate(() => {
      for (const img of document.querySelectorAll("img#close_control, img[id='close_control']")) {
        let p = img; for (let i = 0; i < 6 && p; i++) p = p.parentElement;
        if (p && /BUSCA ARQUIVO/i.test(p.innerText || "") && img.offsetParent !== null) img.click();
      }
    }).catch(() => {});
  }
  await esperar(800);
}
 
// v47: conta no log e no site o resultado de cada nota assim que ela termina (antes só no fim da rodada, e o site
// ficava em "na fila" o tempo todo). Se o aviso falhar, a rodada segue: o passo "Contar ao site" do fim repete tudo.
function contarNota(auto, inicio) {
  const r = auto.resultados[auto.resultados.length - 1];
  const seg = Math.round((Date.now() - inicio) / 1000);
  console.log(`  nota ${r.nota}: ${r.erro ? "ERRO – " + r.erro : r.etapa}${(r.travas || []).length ? " – " + r.travas.join("; ") : ""} (${seg} s)`);
  try {
    const parcial = auto.resultados.map((x) => ({ nota: x.nota, chave: x.chave || "", etapa: x.etapa, gravada: false, travas: x.travas || [], erro: x.erro || "" }));
    fs.writeFileSync("auto-parcial.json", JSON.stringify(parcial));
    execFileSync("python3", ["fotos.py"], { env: { ...env, MODO: "parcial" }, timeout: 30000, stdio: "ignore" });
  } catch (e) { console.log("  (não consegui atualizar o site agora; ele é atualizado no fim da rodada)"); }
}
async function lancarNota(nav, foto, numeroAlvo, gravar, dataEntrada, chave = "", jaTentouCiencia = false) {
  const res = { nota: numeroAlvo, etapa: "inicio", gravada: false, travas: [], avisos: [], itens: [], tentouCiencia: jaTentouCiencia };
  chave = String(chave || "").replace(/\D/g, "");
  if (chave.length !== 44) chave = "";
  await abrirNotasFiscais(nav, foto);
  const fr = await frameNF(nav);
  if (!fr) throw new Error("não achei a tela Notas Fiscais");
  await abrirFormularioEntrada(nav, foto, fr);
  // escolher a nota em "NF-e importar"
  let lista = null;
  for (let i = 0; i < 20 && !lista; i++) {
    lista = await fr.evaluate(() => { const s = document.getElementById("cmbHiGACod"); return s ? [...s.options].map((o) => o.text.trim()) : null; }).catch(() => null);
    if (!lista) await esperar(500);
  }
  res.disponiveis = lista;
  // mesma numeração pode existir em fornecedores diferentes: com a chave, confere também a série e o mês/ano de emissão
  let candidatas = (lista || []).filter((t) => t.split(" - ")[0] === String(parseInt(numeroAlvo, 10)));
  if (chave && candidatas.length) {
    const serieCh = String(parseInt(chave.slice(22, 25), 10)), aamm = chave.slice(2, 6);
    const certas = candidatas.filter((t) => {
      const [, se, dt] = t.split(" - ");
      const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(dt || "");
      return String(parseInt(se, 10)) === serieCh && (!m || m[3].slice(2) + m[2] === aamm);
    });
    candidatas = certas;
  }
  if (candidatas.length > 1) res.avisos.push(`Há ${candidatas.length} notas nº ${numeroAlvo} em "NF-e importar"; conferi pela chave.`);
  const alvo = candidatas[0];
  if (alvo) {
    await comboLinx(fr, "#cmbHiGACod", alvo);
    await esperar(1500);
    // botão "Importar Arquivo Selecionado" da NF-e (id btnImportarNFe) – existe outro igual para CT-e, por isso pelo id
    await fr.evaluate(() => document.getElementById("btnImportarNFe").click());
  } else {
    // não está na lista: procura na janela "BUSCAR ARQUIVO" (notas que o Linx já baixou da SEFAZ)
    const frB = await abrirBuscarArquivo(nav, fr);
    const grade = frB ? await lerGradeBuscar(frB) : [];
    res.gradeBuscar = grade;
    let linha = grade.filter((g) => g.numero === String(parseInt(numeroAlvo, 10)));
    if (chave && linha.length) linha = linha.filter((g) => String(parseInt(g.serie, 10)) === String(parseInt(chave.slice(22, 25), 10)));
    linha = linha[0];
    await foto("N0. Janela Buscar Arquivo (notas baixadas pelo Linx)", JSON.stringify(grade));
    if (!linha && frB && chave && fs.existsSync(path.join("xml_grupo", chave + ".xml"))) {
      // o XML foi mandado no grupo: sobe pelo "Buscar Arquivo"
      await frB.locator("#edtArquivo").setInputFiles(path.join("xml_grupo", chave + ".xml")).catch(() => {});
      res.importadoPor = "XML do grupo";
      res.avisos.push("Usei o XML da nota guardado pelo robô (baixado do consultadanfe.com ou da SEFAZ, mandado no grupo ou recebido por e-mail).");
      // depois de escolher o arquivo, é preciso clicar em "Importar" (barra da janela Buscar Arquivo)
      await frB.evaluate(() => { try { jQ("#edtArquivo").trigger("focus"); } catch (e) {} try { Importar(); } catch (e) {} }).catch(() => {});
      await foto("N0x. XML do grupo enviado pelo 'Importar' do Buscar Arquivo");
      let abriuAjustes = false;
      for (let i = 0; i < 30 && !abriuAjustes; i++) {
        await esperar(1000);
        abriuAjustes = await fr.evaluate(() => { const d = document.getElementById("divDadosImportar"); return !!(d && d.offsetParent !== null); }).catch(() => false);
      }
      if (abriuAjustes) {
        await fecharBuscarArquivo(nav);
        linha = { veioDoXml: true };
      } else {
        // o XML entrou na grade de notas pendentes: abre pela linha, como as outras
        const g3 = await lerGradeBuscar(frB);
        linha = g3.find((g) => g.numero === String(parseInt(numeroAlvo, 10)) && String(parseInt(g.serie, 10)) === String(parseInt(chave.slice(22, 25), 10))) || null;
        if (!linha) res.avisos.push("Mandei o XML ao Linx, mas a nota não apareceu para importar.");
      }
    }
    if (!linha && chave && (env.CIENCIA_AUTO || "").trim() === "sim" && !res.tentouCiencia) {
      // o Linx só tem o resumo da nota: faz a Ciência da Operação, pede o XML e procura de novo
      await fecharBuscarArquivo(nav);
      await fr.evaluate(() => document.getElementById("dToolbar_lnkCancela").click()).catch(() => {});
      let feito;
      try {
        feito = await cienciaPelaManifestacao(nav, foto, chave);
      } catch (eM) {
        // a nota ainda não chegou na Manifestação do Linx (o Linx leva de horas a dias): não é erro, é espera
        await fecharAvisos(nav).catch(() => {});
        res.etapa = "nota não está no Linx";
        const temXml = fs.existsSync(path.join("xml_grupo", chave + ".xml"));
        res.travas.push(temXml
          ? `Tenho o XML da nota ${numeroAlvo} (SEFAZ), mas o Linx não aceitou pelo "Buscar Arquivo" e a nota ainda não está na Manifestação. Tento de novo na próxima rodada.`
          : `O XML da nota ${numeroAlvo} ainda não chegou (nem pela SEFAZ nem pelo Linx). Tento de novo na próxima rodada.`);
        res.avisos.push("Manifestação do Linx: " + String(eM && eM.message ? eM.message : eM));
        return res;
      }
      res.avisos.push(feito === "download" ? `A Ciência da nota ${numeroAlvo} já estava feita: pedi de novo o XML à SEFAZ pelo Linx (Download XML + Resync).` : `Fiz a Ciência da Operação da nota ${numeroAlvo} para o Linx baixar o XML.`);
      const r2 = await lancarNota(nav, foto, numeroAlvo, gravar, dataEntrada, chave, true);
      r2.avisos = [...res.avisos, ...(r2.avisos || [])];
      return r2;
    }
    if (!linha) {
      await fecharBuscarArquivo(nav);
      res.etapa = "nota não está no Linx";
      res.travas.push((env.CIENCIA_AUTO || "").trim() === "sim"
        ? `O Linx ainda não tem o XML da nota ${numeroAlvo} (fiz a Ciência da Operação; a SEFAZ pode levar algumas horas para liberar). Tento de novo na próxima rodada.`
        : `O Linx só tem o resumo da nota ${numeroAlvo}: falta a Ciência da Operação para baixar o XML. Crie a variável CIENCIA_AUTO = sim para o robô fazer sozinho.`);
      await fr.evaluate(() => document.getElementById("dToolbar_lnkCancela").click()).catch(() => {});
      return res;
    }
    if (linha.ultevento === "210240" || linha.ultevento === "210220") {
      await fecharBuscarArquivo(nav);
      res.etapa = "manifesto impede";
      res.travas.push(`A nota ${numeroAlvo} tem manifesto "${linha.ultimoManifesto}" no Linx – precisa de Confirmação da Operação antes de importar (faça à mão).`);
      await fr.evaluate(() => document.getElementById("dToolbar_lnkCancela").click()).catch(() => {});
      return res;
    }
    if (!linha.ultevento && (env.CIENCIA_AUTO || "").trim() === "sim") {
      // Ciência da Operação + download do XML (autorizado pela variável CIENCIA_AUTO=sim)
      await frB.evaluate((h) => { jQ("input[id^='chk_']").prop("checked", false); const c = document.getElementById("chk_" + h); if (c) c.checked = true; EnviaManifesto("210210", ""); }, linha.higa).catch(() => {});
      res.avisos.push(`Fiz a Ciência da Operação da nota ${numeroAlvo} para liberar o XML.`);
      for (let i = 0; i < 60; i++) {
        await esperar(1000);
        const g2 = await lerGradeBuscar(frB);
        const l2 = g2.find((g) => g.higa === linha.higa);
        if (l2 && l2.ultevento) { linha = l2; break; }
      }
    }
    if (!linha.veioDoXml) {
      res.importadoPor = "Buscar Arquivo";
      await frB.evaluate((l) => ClicaLinha(Number(l.esta), Number(l.empr), Number(l.higa)), linha);
      await esperar(2000);
      await fecharBuscarArquivo(nav);
    }
  }
  let abriu = false;
  for (let i = 0; i < 180 && !abriu; i++) {
    await esperar(500);
    abriu = await fr.evaluate(() => { const d = document.getElementById("divDadosImportar"); const b = document.getElementById("btn_FinalizarImportacao"); return !!d && d.innerText.trim().length > 50 && !!b && !b.disabled; }).catch(() => false);
  }
  if (!abriu) throw new Error("a tela de Ajustes não carregou em 90 s" + (res.importadoPor ? " (pelo Buscar Arquivo: talvez o Linx ainda não tenha o XML completo – precisa de Ciência da Operação)" : ""));
  await esperar(1500);
  res.etapa = "ajustes";
 
  // conferir e completar cada item
  const lerItens = () => fr.evaluate((CFOP) => {
    const v = (id) => { const e = document.getElementById(id); return e ? String(e.value || "").trim() : ""; };
    const n = parseInt(v("txtNumeroTotalItens") || "0", 10);
    const out = [];
    for (let k = 1; k <= n; k++) {
      const tip = document.getElementById("spnToolTip_" + k);
      out.push({
        k, desc: tip ? tip.getAttribute("title") : "", prodCod: v("hidImpNFeProdCod_" + k), codigo: v("txtImpNFeProdCodEan_" + k),
        prodDsc: v("hidImpNFeProdDsc_" + k), unid: v("cmbImpNFeUnidCodCompra_" + k), fator: v("txtImpNFeFtrCon_" + k),
        unidNome: (() => { const e = document.getElementById("cmbImpNFeUnidCodCompra_" + k); return e && e.selectedIndex >= 0 ? e.options[e.selectedIndex].text.trim() : ""; })(),
        vlrUnit: v("hidImpNFeVlrUnit_" + k),
        cst: v("hidImpNFeImpoCod_" + k), cfop: v("cmbImpNFeCfopCod_" + k), qtd: v("hidImpNFeQtdEncom_" + k), total: v("hidImpNFeVlrTotal_" + k),
        desconto: v("hidImpNFeVlrDesc_" + k), st: v("hidImpNFeValorICMSSubs_" + k), fcpst: v("hidImpNFeVlrFCPST_" + k), ipi: v("hidImpNFeVlrIPI_" + k),
        frete: v("hidImpNFeVeItValFrtRat_" + k), seguro: v("hidImpNFeVeItValSgoRat_" + k), outros: v("hidImpNFeVeItValOtrRat_" + k),
      });
    }
    return { n, out, totalXml: (document.getElementById("spnImpNFeVeDoValLiq") || {}).innerText || "" };
  }, CFOP_POR_CST);
  let itens = await lerItens();
  // AUTOCORREÇÃO da associação: item sem produto, ou 2 itens diferentes da nota no MESMO produto do Linx →
  // procura no Linx o produto pelo código de barras (EAN) que está na própria nota e associa sozinho.
  {
    const eanXml = {}, medidas = {};
    // associações ensinadas pela loja: código da caixa na nota → código da unidade no Linx, com o fator (associacoes.json)
    let ensinadas = {};
    try { ensinadas = JSON.parse(fs.readFileSync("associacoes.json", "utf8")); } catch (eA) { /* sem o arquivo: segue como antes */ }
    try {
      if (chave && fs.existsSync(path.join("xml_grupo", chave + ".xml"))) {
        const x = fs.readFileSync(path.join("xml_grupo", chave + ".xml"), "utf8");
        for (const m of x.matchAll(/<det nItem="(\d+)">([\s\S]*?)<\/det>/g)) {
          const e = codigosDoItem(m[2]);
          if (e.length) eanXml[m[1]] = e;
          medidas[m[1]] = medidasDoItem(m[2]);
        }
      }
    } catch (eX) { /* segue sem o XML */ }
    const porProd = {};
    for (const it of itens.out) if (it.prodCod) (porProd[it.prodCod] = porProd[it.prodCod] || []).push(it);
    const suspeitos = itens.out.filter((it) => !it.prodCod || (porProd[it.prodCod] && new Set(porProd[it.prodCod].map((g) => g.desc)).size > 1));
    let mudou = false;
    for (const it of suspeitos) {
      // EAN da nota: do XML, ou o número no começo da linha da tela ("7891991308915 - BEATS PINK...")
      const codigos = eanXml[String(it.k)] || [];
      let ean = codigos[0] || "";
      if (!ean) ean = await fr.evaluate((k) => { const e = document.getElementById("txtImpNFeProdCodEan_" + k); const tr = e && e.closest("tr"); const m = tr && /\b(\d{8,14})\s*-/.exec(tr.innerText || ""); return m ? m[1] : ""; }, it.k).catch(() => "");
      if (!ean || ean === it.codigo) continue;
      const campo = fr.locator("#txtImpNFeProdCodEan_" + it.k);
      // a nota da Ambev traz 2 códigos: o da caixa (cEAN) e o da unidade (cEANTrib); no Linx costuma estar o da unidade
      const ensinada = it.prodCod ? null : ensinadas[ean] || null;
      const tentar = it.prodCod ? [ean] : [...new Set([...(ensinada ? [ensinada.produto] : []), ean, ...codigos])];
      let novo = {};
      for (const c of tentar) {
        await campo.click({ clickCount: 3 }).catch(() => {});
        await campo.press("Control+A").catch(() => {});
        await campo.pressSequentially(c, { delay: 30 }).catch(() => {});
        await campo.press("Tab").catch(() => {});
        await esperar(2500);
        await fecharAvisos(nav).catch(() => {});
        novo = await fr.evaluate((k) => ({ cod: (document.getElementById("hidImpNFeProdCod_" + k) || {}).value || "", dsc: (document.getElementById("hidImpNFeProdDsc_" + k) || {}).value || "" }), it.k).catch(() => ({}));
        if (novo.cod && novo.cod !== it.prodCod) { ean = c; break; }
      }
      if (novo.cod && novo.cod !== it.prodCod) {
        mudou = true;
        res.avisos.push(`Associação corrigida sozinho: "${it.desc}" → ${novo.dsc} (pelo código de barras ${ean}).`);
        if (ensinada && ean === ensinada.produto) {
          const motivo = await preencherEmbalagem(fr, it.k, ensinada, medidas[String(it.k)]);
          if (motivo) { res.travas.push(`Não preenchi a caixa com ${ensinada.fator} em "${it.desc}": ${motivo}`); mudou = false; break; }
        }
      } else {
        // v46j: o código de barras da nota não existe no Linx → procura pelo NOME na lista de produtos do Linx
        // (planilha Posição de Estoque enviada no site) e digita o código do produto achado. Só associa se for 1 produto só,
        // com o mesmo tamanho (ml/L) e todas as palavras do nome do Linx dentro do nome da nota.
        const achadoNome = await acharProdutoPorNome(it.desc).catch((eN) => ({ erro: String(eN.message || eN) }));
        let ok = false;
        if (achadoNome && achadoNome.cod) {
          await campo.click({ clickCount: 3 }).catch(() => {});
          await campo.press("Control+A").catch(() => {});
          await campo.pressSequentially(achadoNome.cod, { delay: 30 }).catch(() => {});
          await campo.press("Tab").catch(() => {});
          await esperar(2500);
          await fecharAvisos(nav).catch(() => {});
          const n2 = await fr.evaluate((k) => ({ cod: (document.getElementById("hidImpNFeProdCod_" + k) || {}).value || "", dsc: (document.getElementById("hidImpNFeProdDsc_" + k) || {}).value || "" }), it.k).catch(() => ({}));
          if (n2.cod && n2.cod !== it.prodCod) {
            ok = mudou = true;
            res.avisos.push(`Associação feita sozinho PELO NOME: "${it.desc}" → ${n2.dsc} (código ${achadoNome.cod}). Confira no Linx.`);
          }
        }
        if (!ok) res.avisos.push(`Não achei no Linx produto com o código de barras ${tentar.join(" nem ")} ("${it.desc}")${achadoNome && achadoNome.motivo ? " nem pelo nome (" + achadoNome.motivo + ")" : ""}: cadastre ou associe à mão.`);
      }
    }
    if (mudou) {
      // grava a associação nova no Linx (botão "Salvar Associação"), para valer nas próximas notas também
      await fr.evaluate(() => { const b = [...document.querySelectorAll("input,button,a")].find((x) => /Salvar Associa/i.test(x.value || x.innerText || "")); if (b) b.click(); }).catch(() => {});
      await esperar(3000);
      await fecharAvisos(nav).catch(() => {});
      itens = await lerItens();
      for (const it of itens.out) {
        const ens = ensinadas[(eanXml[String(it.k)] || [])[0]];
        if (!ens) continue;
        console.log(`  associação ensinada depois de salvar: ${it.prodDsc} · ${it.unidNome} · fator ${it.fator}`);
        if ((parseFloat(String(it.fator || "0").replace(",", ".")) || 0) !== ens.fator) res.travas.push(`Fator ${it.fator} em "${it.desc}", mas a caixa tem ${ens.fator}`);
      }
    }
  }
  res.itens = itens.out;
  res.totalXml = itens.totalXml.trim();
  try { res.estimativa = estimarPrecos(res); } catch (e) { res.estimativa = []; }
  for (const it of itens.out) {
    if (!it.prodCod || !it.codigo) res.travas.push(`Produto sem associação: ${it.desc}`);
    else if (!it.unid || it.unid === "0") res.travas.push(`Produto sem unidade de compra: ${it.desc}`);
    // embalagem (caixa, fardo, pack...) com fator 1 = o estoque entraria em caixas e não em unidades
    const fat = parseFloat(String(it.fator || "0").replace(",", ".")) || 0;
    if (it.prodCod && /CAIXA|FARDO|PACK|PACOTE|DISPLAY|BANDEJA|DUZIA|DÚZIA|ENGRADADO|CX|FD/i.test(it.unidNome) && fat <= 1)
      res.travas.push(`Fator suspeito: ${it.desc} → ${it.prodDsc} está como ${it.unidNome} com fator ${it.fator} (o estoque entraria 1 por caixa)`);
    const cst = String(it.cst).padStart(2, "0").slice(-2);
    if (!CFOP_POR_CST[cst]) res.travas.push(`CST ${it.cst} sem regra de CFOP: ${it.desc}`);
  }
  const porProduto = {};
  for (const it of itens.out) if (it.prodCod) (porProduto[it.prodCod] = porProduto[it.prodCod] || []).push(it);
  for (const grupo of Object.values(porProduto)) {
    // dois itens da nota no mesmo produto do Linx: normal se forem o mesmo produto em linhas separadas; suspeito se as descrições da nota forem diferentes
    const descs = [...new Set(grupo.map((g) => g.desc))];
    if (descs.length > 1) res.travas.push(`Itens diferentes da nota associados ao MESMO produto do Linx (${grupo[0].prodDsc}): ${descs.join(" / ")} – confira a associação`);
  }
  await foto("N1. Ajustes da nota " + alvo, JSON.stringify(itens.out.map((i) => ({ item: i.k, nota: i.desc, linx: i.prodDsc, cod: i.codigo, unid: i.unidNome, fator: i.fator, qtd: i.qtd, vlrUnit: i.vlrUnit, cst: i.cst, cfop: i.cfop })), null, 1));
  if (res.travas.length) {
    await fr.evaluate(() => document.getElementById("btn_CancelarImportacao").click()).catch(() => {});
    await esperar(1500);
    await fr.evaluate(() => document.getElementById("dToolbar_lnkCancela").click()).catch(() => {});
    await esperar(1500);
    res.etapa = "parado nas travas (nada gravado)";
    return res;
  }
  // CFOP de entrada conforme o CST (60 e 00 → 1403, como a Maria lança), só onde estiver vazio
  for (const it of itens.out) {
    if (it.cfop && it.cfop !== "0") continue;
    const alvoCfop = CFOP_POR_CST[String(it.cst).padStart(2, "0").slice(-2)];
    const r = await comboLinx(fr, "#cmbImpNFeCfopCod_" + it.k, alvoCfop, 6);
    if (!r) res.travas.push(`Não consegui escolher o CFOP ${alvoCfop} no item ${it.desc}`);
  }
  if (res.travas.length) {
    await fr.evaluate(() => document.getElementById("btn_CancelarImportacao").click()).catch(() => {});
    await fr.evaluate(() => document.getElementById("dToolbar_lnkCancela").click()).catch(() => {});
    res.etapa = "parado no CFOP (nada gravado)";
    return res;
  }
  await foto("N2. CFOP preenchido");
  // Importar os dados para o formulário
  await fr.evaluate(() => document.getElementById("btn_FinalizarImportacao").click());
  let carregou = false;
  for (let i = 0; i < 120 && !carregou; i++) {
    await esperar(500);
    carregou = await fr.evaluate(() => { const d = document.getElementById("divImportarModeloNFe"); const t = document.getElementById("txtVeDoValLiq"); return (!d || d.offsetParent === null) && !!t && t.value.trim() !== ""; }).catch(() => false);
  }
  await foto("N3. Depois de Importar" + (carregou ? "" : " (formulário não preencheu em 60 s)"));
  if (!carregou) throw new Error("depois de Importar o formulário não foi preenchido");
  res.etapa = "formulario";
  const ident = await fr.evaluate(() => {
    const s = document.getElementById("cmbGeneCodFor");
    const o = s && s.selectedIndex >= 0 ? s.options[s.selectedIndex] : null;
    const p = document.getElementById("cmbVeDoIndTipPgt");
    return {
      chave: String((document.getElementById("txtVeDoChv") || {}).value || "").replace(/\D/g, ""),
      fornecedor: o ? o.text.trim() : "", cnpj: o ? String(o.getAttribute("genecnpjcpf") || "") : "",
      pagamentoProposto: p && p.selectedIndex >= 0 ? p.options[p.selectedIndex].text.trim() : "",
    };
  }).catch(() => ({}));
  res.identificacao = ident;
  if (chave && ident.chave && ident.chave !== chave) res.travas.push(`A nota aberta no Linx tem outra chave (${ident.chave}) – não é a da foto (${chave})`);
  if (chave && ident.cnpj && ident.cnpj !== chave.slice(6, 20)) res.travas.push(`Fornecedor no Linx (${ident.fornecedor}) não bate com o CNPJ da chave da foto`);
  if (!ident.cnpj) res.travas.push("O Linx não preencheu o fornecedor da nota");
  if (/prazo/i.test(ident.pagamentoProposto || "")) res.avisos.push(`O Linx sugeriu Pagamento "${ident.pagamentoProposto}" (a nota tem boleto/duplicata); o robô usa À vista / Compras a Vista, o padrão da loja`);
 
  // Data e hora de entrada (dia/hora em que a mercadoria chegou)
  const [dia, hora] = dataEntrada.split(" ");
  for (const [id, val] of [["txtDataEntradaSaida", dia], ["txtHoraEntradaSaida", hora]]) {
    const campo = fr.locator("#" + id);
    await campo.fill(val).catch(() => {});
    if ((await campo.inputValue().catch(() => "")) !== val) {
      await campo.click({ clickCount: 3 }).catch(() => {});
      await campo.press("Control+A").catch(() => {});
      await campo.press("Backspace").catch(() => {});
      await campo.pressSequentially(val.replace(/\D/g, ""), { delay: 40 }).catch(() => {});
    }
    await campo.press("Tab").catch(() => {});
    await esperar(800);
  }
  // Pagamento À vista / Conta Compras a Vista
  const pg = await comboLinx(fr, "#cmbVeDoIndTipPgt", "vista", 10);
  const ct = await comboLinx(fr, "#cmbPlCoCod", "Compras a Vista", 10);
  if (!pg) res.travas.push("Não consegui escolher Pagamento = À vista");
  if (!ct) res.travas.push("Não consegui escolher Conta = Compras a Vista");
  const conf = await fr.evaluate(() => ({
    total: (document.getElementById("txtVeDoValLiq") || {}).value, entrada: (document.getElementById("txtDataEntradaSaida") || {}).value,
    hora: (document.getElementById("txtHoraEntradaSaida") || {}).value, emissao: (document.getElementById("txtVeDoDtaEms") || {}).value,
  }));
  res.formulario = conf;
  const num = (x) => parseFloat(String(x || "").replace(/\./g, "").replace(",", ".")) || 0;
  if (Math.abs(num(conf.total) - num(res.totalXml)) > 0.05) res.travas.push(`Total no formulário (${conf.total}) diferente do XML (${res.totalXml})`);
  if (conf.entrada !== dia) res.travas.push(`Data de entrada não ficou certa (${conf.entrada})`);
  await nav.salvarPaginas("n-formulario").catch(() => {});
  await foto("N4. Formulário pronto para salvar", JSON.stringify({ ...conf, pagamento: pg, conta: ct, travas: res.travas }, null, 1));
  if (res.travas.length || !gravar) {
    await fr.evaluate(() => document.getElementById("dToolbar_lnkCancela").click()).catch(() => {});
    await esperar(2000);
    res.etapa = res.travas.length ? "parado nas travas do formulário (nada gravado)" : "ensaio completo (nada gravado)";
    await foto("N5. Cancelado – nada gravado");
    return res;
  }
  // SALVAR
  const antes = nav.alertas.length;
  await fr.evaluate(() => document.getElementById("dToolbar_lnkSalva").click());
  // espera a gravação terminar: some o "Validações Finais" e aparece o botão Excluir (só existe em nota já gravada), ou o Linx mostra um aviso
  let fim = "";
  for (let i = 0; i < 180 && !fim; i++) {
    await esperar(500);
    // avisos do Linx (ex.: "variação do custo médio") são confirmados e a espera continua até a gravação terminar
    fim = await fr.evaluate(() => {
      const vis = (e) => !!e && e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden";
      const proc = /Valida[cç][oõ]es Finais|Processando|Aguarde/i.test(document.body.innerText) && [...document.querySelectorAll("div,span")].some((e) => vis(e) && /Valida[cç][oõ]es Finais/i.test(e.innerText || "") && (e.innerText || "").length < 200);
      if (proc) return "";
      return [...document.querySelectorAll("#dToolbar_lnkExclui")].some(vis) ? "gravou" : "";
    }).catch(() => "");
  }
  res.fimSalvar = fim || "tempo esgotado (90 s)";
  await esperar(4000);
  res.alertasSalvar = nav.alertas.slice(antes);
  // depois de gravar, o Linx pode abrir uma janela sugerindo atualizar preços de venda (quando o custo subiu).
  // O robô NÃO altera preços: só lê o que o Linx sugeriu e avisa (quem decide é a Maria).
  const sug = [];
  for (const f of nav.page.frames()) {
    const t = await f.evaluate(() => {
      const vis = (e) => !!e && e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden";
      const out = [];
      for (const e of document.querySelectorAll("div,table,fieldset")) {
        if (!vis(e)) continue;
        const tx = (e.innerText || "").trim();
        if (tx.length < 20 || tx.length > 6000) continue;
        if (!/sugest|pre[çc]o de venda|reajust|atualizar pre[çc]o|margem/i.test(tx)) continue;
        out.push(e);
      }
      // fica só com os blocos mais internos (evita repetir a página inteira)
      const inner = out.filter((e) => !out.some((o) => o !== e && e.contains(o)));
      return inner.map((e) => (e.innerText || "").trim().replace(/\s+\n/g, "\n").slice(0, 1500)).slice(0, 3);
    }).catch(() => []);
    for (const x of t) if (!/Detalhamento do Pre[çc]o/.test(x)) sug.push(x);
  }
  for (const f of nav.page.frames()) {
    const linhas = await f.evaluate(() => {
      const t = document.getElementById("dtgModificaDadosPrecoVenda");
      if (!t || t.offsetParent === null) return null;
      const v = (id) => { const e = document.getElementById(id); return e ? String(e.value || e.innerText || "").trim() : ""; };
      const out = [];
      for (let k = 1; k < 200; k++) {
        const nome = document.getElementById("spnProdDsc_" + k);
        if (!nome) break;
        const tds = nome.closest("tr") ? [...nome.closest("tr").children] : [];
        out.push({ produto: nome.getAttribute("title") || nome.innerText.trim(), atual: tds[1] ? tds[1].innerText.trim() : "", mkAtual: v("spnPrEsMarBruMark_" + k),
          custo: v("txtPrEsCustoMed_" + k) || v("txtPrEsCustoIcm_" + k), sugerido: v("txtAtualizarPVPreco_" + k), mkSugerido: v("txtAtualizarMBruMark_" + k) });
      }
      return out;
    }).catch(() => null);
    if (linhas && linhas.length) { res.precos = linhas; break; }
  }
  if (sug.length || (res.precos || []).length) {
    res.sugestaoPreco = sug;
    await foto("N6. Linx sugeriu atualizar preços (o robô não altera)", JSON.stringify(res.precos || sug));
  }
  await foto("N5. Depois de Salvar", JSON.stringify(res.alertasSalvar));
  await nav.salvarPaginas("n-depois-salvar").catch(() => {});
  res.etapa = "salvar clicado";
  return res;
}
 
// compara nome de fornecedor (ignora acento/maiúscula/pontuação); sem nome de um dos lados, não bloqueia
// (mantém o comportamento antigo pra não travar quando a foto não leu o fornecedor)
function normNomeFornecedor(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
function mesmoFornecedor(a, b) {
  const na = normNomeFornecedor(a), nb = normNomeFornecedor(b);
  if (!na || !nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  const wa = new Set(na.split(" ").filter((w) => w.length >= 4));
  return nb.split(" ").filter((w) => w.length >= 4).some((w) => wa.has(w));
}

// v45: diz se a nota do item já está na lista de lançadas do Linx. Casa por NÚMERO + SÉRIE (quando os dois têm série).
// O nome do fornecedor só é exigido quando o item tem nome de verdade. Quando vem só "CNPJ ..." (fornecedor que o robô
// não tem na lista), número + série bastam — era esse o caso que fazia o robô insistir numa nota já lançada à mão.
function fornecedorSoCnpj(f) {
  return !String(f || "").trim() || /^\s*CNPJ[\s:]/i.test(String(f || ""));
}
function jaFoiLancada(ja, item) {
  if (!ja || !ja.lista || !item) return null;
  const num = String(parseInt(item.numero, 10));
  const temSerieItem = item.serie != null && String(item.serie).trim() !== "";
  return ja.lista.find((y) => {
    if (String(parseInt(y.numero, 10)) !== num) return false;
    const temSerieY = y.serie != null && String(y.serie).trim() !== "";
    if (temSerieItem && temSerieY && String(parseInt(y.serie, 10)) !== String(parseInt(item.serie, 10))) return false;
    return mesmoFornecedor(y.remetente, item.fornecedor) || fornecedorSoCnpj(item.fornecedor);
  }) || null;
}

// v49: trava contra lançar a mesma nota duas vezes. Compara o item com o que o Linx devolveu na pesquisa pelo número.
//   { situacao: "lancada", linha, vezes } → já está no Linx (vezes > 1 = já entrou repetida)
//   { situacao: "duvida", linha }         → mesmo número, série e mês, mas o nome do fornecedor não confere: não lança, pede conferência
//   { situacao: "livre" }                 → pode lançar
function situacaoNoLinx(ja, item) {
  const linha = jaFoiLancada(ja, item);
  const n = (v) => String(parseInt(v, 10));
  if (linha) {
    const vezes = ja.lista.filter((y) => n(y.numero) === n(linha.numero) && n(y.serie) === n(linha.serie) && mesmoFornecedor(y.remetente, linha.remetente)).length;
    return { situacao: "lancada", linha, vezes };
  }
  const chave = String(item.chave || "").replace(/\D/g, "");
  const parecida = ((ja && ja.lista) || []).find((y) => {
    if (n(y.numero) !== n(item.numero)) return false;
    if (/\d/.test(String(item.serie ?? "")) && /\d/.test(String(y.serie ?? "")) && n(y.serie) !== n(item.serie)) return false;
    const m = /^\d{2}\/(\d{2})\/\d{2}(\d{2})/.exec(y.emissao || "");
    return !(chave.length === 44 && m && m[2] + m[1] !== chave.slice(2, 6)); // emitida em outro mês = é outra nota
  });
  return parecida ? { situacao: "duvida", linha: parecida } : { situacao: "livre" };
}
// quantos dias para trás pesquisar: cobre desde o começo do mês em que a nota foi emitida (o padrão são 45 dias)
function diasDaPesquisa(chave, agora = Date.now()) {
  const c = String(chave || "").replace(/\D/g, "");
  if (c.length !== 44) return 0;
  const inicio = Date.UTC(2000 + Number(c.slice(2, 4)), Number(c.slice(4, 6)) - 1, 1);
  return Math.ceil((agora - inicio) / 86400000) + 1;
}
// Chamada logo antes de lançar. Só libera depois de DUAS pesquisas sem achar nada (a lista do Linx às vezes demora e parece
// vazia). Se a pesquisa falhar, NÃO lança (antes a falha era tratada como "não está lançada").
async function conferirAntesDeLancar(nav, foto, item) {
  const dias = diasDaPesquisa(item.chave);
  if (dias > 90) return { pode: false, etapa: "nota antiga, não lancei", trava: `A nota nº ${item.numero} é de mais de 60 dias atrás e não consigo garantir que ela já não foi lançada. Confira no Linx.` };
  let livres = 0;
  for (let t = 0; t < 3 && livres < 2; t++) {
    const ja = await lerLancadas(nav, foto, item.numero, dias).catch((e) => { console.log("  conferência de nota repetida: a pesquisa falhou –", String(e && e.message ? e.message : e).slice(0, 120)); return null; });
    if (!ja) continue;
    const s = situacaoNoLinx(ja, item);
    if (s.situacao === "lancada") return { pode: false, etapa: "já lançada", trava: `Já existe nota nº ${item.numero} lançada no Linx (${s.linha.remetente}, entrada ${s.linha.entrada}) – não lancei de novo` + (s.vezes > 1 ? `. ATENÇÃO: ela aparece ${s.vezes} vezes no Linx, confira se entrou repetida.` : "") };
    if (s.situacao === "duvida") return { pode: false, etapa: "pode ser repetida, não lancei", trava: `Já existe no Linx uma nota com o mesmo número ${item.numero} (${s.linha.remetente}, entrada ${s.linha.entrada}), mas o nome do fornecedor está diferente. Não lancei: confira se é a mesma.` };
    livres++;
  }
  if (livres < 2) return { pode: false, etapa: "não consegui conferir se já foi lançada", trava: `Não consegui conferir no Linx se a nota nº ${item.numero} já foi lançada, então não lancei. Tento de novo na próxima rodada.` };
  return { pode: true };
}

async function lerLancadas(nav, foto, numeroNota = "", diasMinimo = 0) {
  await abrirNotasFiscais(nav, foto);
 
  // clicar na lupa (Pesquisar) – botão dToolbar_lnkPesquisa
  const frL = await frameNF(nav);
  let achouLupa = frL ? await frL.evaluate(() => { const e = document.getElementById("dToolbar_lnkPesquisa"); if (!e) return false; e.click(); return true; }).catch(() => false) : false;
  if (!achouLupa) achouLupa = await nav.js(`(()=>{const re=/pesquis|busca|lupa|search|localiz|consult|procur/i;let m=null,mx=-1;
    for(const d of D())for(const el of d.querySelectorAll('img,a,input,button,span,div,i')){if(!V(el))continue;
      const at=[el.getAttribute('title'),el.getAttribute('alt'),el.getAttribute('src'),el.className&&el.className.baseVal===undefined?el.className:'',el.id,el.getAttribute('onclick'),el.getAttribute('value')].join(' ');
      if(!re.test(at))continue;if(/PESQUISAR NOTA FISCAL/.test(N(el.innerText||'')))continue;
      const r=el.getBoundingClientRect();if(r.width>80||r.height>80)continue;if(r.left>mx){mx=r.left;m=el;}}
    return m?CLICAR(m):false;})()`).catch(() => false);
  if (!achouLupa) await nav.page.mouse.click(1565, 172).catch(() => {});
  if (!(await esperarTexto(nav, "PESQUISAR NOTA FISCAL", 30))) {
    await nav.salvarPaginas("notasfiscais").catch(() => {});
    throw new Error("não consegui abrir a janela Pesquisar Nota Fiscal (lupa)");
  }
  await esperar(1000);
 
  // período: últimos DIAS dias (padrão 30) – campos da janela de pesquisa: txtDataPeriodoIni / txtDataPeriodoFim
  const dias = Math.max(1, Math.min(90, Math.max(diasMinimo, parseInt(env.DIAS || "45", 10) || 45)));
  const de = br(hojeFortaleza(-dias));
  const ate = br(hojeFortaleza(0));
  let frP = null;
  for (let i = 0; i < 20 && !frP; i++) {
    for (const fr of nav.page.frames()) {
      if (await fr.evaluate(() => !!document.getElementById("txtDataPeriodoIni")).catch(() => false)) { frP = fr; break; }
    }
    if (!frP) await esperar(500);
  }
  if (!frP) throw new Error("não achei os campos de data da janela Pesquisar Nota Fiscal");
  {
    // número da nota: digitado de verdade (o Linx ignora o valor colocado só por código)
    const num = numeroNota ? String(parseInt(numeroNota, 10)) : "";
    const campoN = frP.locator("#txtNumeroNota");
    await campoN.click({ clickCount: 3 }).catch(() => {});
    await campoN.press("Control+A").catch(() => {});
    await campoN.press("Backspace").catch(() => {});
    if (num) await campoN.pressSequentially(num, { delay: 40 }).catch(() => {});
    await campoN.press("Tab").catch(() => {});
  }
  for (const [id, valor] of [["txtDataPeriodoIni", de], ["txtDataPeriodoFim", ate]]) {
    const campo = frP.locator("#" + id);
    await campo.fill(valor).catch(() => {});
    if ((await campo.inputValue().catch(() => "")) !== valor) {
      await campo.click({ clickCount: 3 }).catch(() => {});
      await campo.press("Control+A").catch(() => {});
      await campo.press("Backspace").catch(() => {});
      await campo.pressSequentially(valor.replace(/\D/g, ""), { delay: 40 }).catch(() => {});
    }
    await campo.press("Tab").catch(() => {});
  }
  const clicouOk = await frP.evaluate(() => { const b = document.getElementById("btnPesquisar"); if (!b) return false; b.click(); return true; }).catch(() => false);
  if (!clicouOk) await clicarTexto(nav, "OK", { tentativas: 6 });
  // esperar a lista (a tabela dtgLista fica no MESMO quadro dos campos de pesquisa)
  const lerGrade = () => frP.evaluate(() => {
    const out = [];
    const tab = document.getElementById("dtgLista");
    if (!tab) return out;
    for (const tr of tab.querySelectorAll("tr")) {
      const tds = [...tr.children].filter((e) => e.tagName === "TD");
      if (tds.length < 8) continue;
      const t = tds.map((td) => ((td.querySelector("span[title]") || {}).title || td.innerText || "").replace(/\s+/g, " ").trim());
      if (!/^\d+$/.test(t[0])) continue;
      const dts = t.map((x, k) => (/^\d{2}\/\d{2}\/\d{4}/.test(x) ? k : -1)).filter((k) => k >= 0);
      if (dts.length < 2) continue;
      out.push({ numero: t[0], serie: t[1] || "", operacao: t[3] || "", remetente: t[dts[0] - 1] || "", emissao: t[dts[0]].slice(0, 10), entrada: t[dts[1]].slice(0, 16), valor: t[t.length - 1] });
    }
    return out;
  }).catch(() => []);
  let lista = [];
  for (let i = 0; i < 30; i++) {
    await esperar(750);
    lista = await lerGrade();
    if (lista.length) break;
  }
  await esperar(800);
  if (!lista.length) lista = await lerGrade();
  if (numeroNota) {
    const alvo = String(parseInt(numeroNota, 10));
    const so = lista.filter((x) => String(parseInt(x.numero, 10)) === alvo);
    if (so.length || lista.length < 15) lista = so;
  }
  await foto(`L3. Notas lançadas de ${de} a ${ate}` + (numeroNota ? ` (nº ${numeroNota})` : ""), JSON.stringify(lista.slice(0, 20)));
  if ((env.MODO || "").trim() === "diagnostico") await nav.salvarPaginas("lancadas").catch(() => {});
  const paginas = await frP.evaluate(() => { const e = document.getElementById("dtgLista_IdPages"); return e ? String(e.value || e.innerText || "") : ""; }).catch(() => "");
  return { de, ate, lista, numeroNota, paginas };
}
 
// confirma a gravação de uma nota: saiu da fila "NF-e importar" e/ou aparece na pesquisa pelo número
async function confirmarGravacao(nav, foto, numero) {
  const n = String(parseInt(numero, 10));
  const out = { saiuDaFila: null, naPesquisa: null };
  try { const p = await lerPendentesImportar(nav, foto); out.saiuDaFila = !p.some((x) => x.numero === n); } catch (e) { out.erroFila = String(e.message || e); }
  try { const l = await lerLancadas(nav, foto, n); out.naPesquisa = (l.lista || []).some((x) => String(parseInt(x.numero, 10)) === n); out.linha = (l.lista || []).find((x) => String(parseInt(x.numero, 10)) === n) || null; } catch (e) { out.erroPesquisa = String(e.message || e); }
  out.gravada = out.naPesquisa === true || out.saiuDaFila === true;
  return out;
}
 
 
// ===================== CAIXA: lê no Linx o fechamento do turno e as sangrias e manda para o site =====================
const brNum = (t) => {
  const m = String(t || "").replace(/\s/g, "").replace(/R\$/g, "").match(/-?[\d.]+,\d+|-?\d+/);
  return m ? parseFloat(m[0].replace(/\./g, "").replace(",", ".")) : null;
};
const ddmmaaaa = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
function diaDoCaixa() {
  if (/^\d{4}-\d{2}-\d{2}$/.test((env.DIA_CAIXA || "").trim())) return env.DIA_CAIXA.trim();
  const ontem = new Date(Date.now() - 24 * 3600 * 1000);
  return ontem.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}
async function abrirRelatorio(nav, foto, grupo, nome, textoDaTela) {
  for (let t = 0; t < 3; t++) {
    await abrirMenu(nav, "Relatórios", true);
    await clicarTexto(nav, "Relatórios");
    await esperar(900);
    await clicarTexto(nav, grupo);
    await esperar(900);
    if (!(await clicarReal(nav, nome, false))) await clicarTexto(nav, nome, { exato: false });
    if (await esperarTexto(nav, textoDaTela, 40)) {
      await esperar(CAIXA_RAPIDO ? 600 : 1500);
      await foto(`C. Relatório ${grupo} → ${nome}`);
      for (const fr of nav.page.frames()) if (await fr.evaluate((t) => (document.body ? document.body.innerText : "").includes(t), textoDaTela).catch(() => false)) return fr;
    }
    await fecharAvisos(nav);
  }
  throw new Error(`o relatório ${grupo} → ${nome} não abriu`);
}
// preenche o campo de texto que vem logo depois do rótulo (ex.: "Data Inicial") e devolve se conseguiu
async function preencherDepoisDe(fr, rotulo, valor, ordem = 0) {
  const alvo = await fr.evaluate(({ rotulo, ordem }) => {
    const N = (x) => String(x || "").replace(/\s+/g, " ").trim().toUpperCase();
    const labs = [...document.querySelectorAll("label,span,td,div,b")].filter((e) => N(e.textContent) === N(rotulo) && e.children.length === 0);
    const lab = labs[ordem];
    if (!lab) return null;
    const ins = [...document.querySelectorAll("input")].filter((i) => !["hidden", "checkbox", "radio", "button", "submit", "image"].includes((i.type || "").toLowerCase()));
    const inp = ins.find((i) => lab.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (!inp) return null;
    if (!inp.id) inp.id = "robo_" + Math.random().toString(36).slice(2);
    return inp.id;
  }, { rotulo, ordem }).catch(() => null);
  if (!alvo) return false;
  const loc = fr.locator("#" + alvo);
  await loc.click({ clickCount: 3 }).catch(() => {});
  await loc.fill("").catch(() => {});
  await loc.type(valor, { delay: 40 }).catch(() => {});
  await fr.evaluate(({ id, v }) => {
    const i = document.getElementById(id);
    if (i && i.value !== v) i.value = v;
    for (const ev of ["input", "change", "blur"]) i && i.dispatchEvent(new Event(ev, { bubbles: true }));
  }, { id: alvo, v: valor }).catch(() => {});
  return true;
}
async function clicarOK(fr) {
  return fr.evaluate(() => {
    const vis = (e) => !!e && e.offsetParent !== null;
    const cands = [...document.querySelectorAll("input[type=button],input[type=submit],button,a,span,div")].filter((e) => vis(e) && /^OK$/i.test(String(e.value || e.innerText || "").trim()));
    const b = cands.find((e) => e.children.length === 0) || cands[0];
    if (!b) return false;
    b.click();
    return true;
  }).catch(() => false);
}
// lê uma grade: acha a linha de cabeçalho que tem todas as colunas pedidas e junta com as linhas de dados que têm o mesmo nº de células
async function lerGrade(fr, colunasObrig, linhaOk) {
  return fr.evaluate(({ colunasObrig, linhaOkSrc }) => {
    const ok = new Function("r", "return (" + linhaOkSrc + ")(r)");
    const rows = [...document.querySelectorAll("tr")].map((tr) => [...tr.children].map((td) => (td.innerText || "").replace(/\s+/g, " ").trim()));
    const cab = rows.find((r) => colunasObrig.every((c) => r.includes(c)));
    if (!cab) return { erro: "cabeçalho não encontrado", amostra: rows.slice(0, 12) };
    const dados = rows.filter((r) => r.length === cab.length && r !== cab && ok(r));
    return { cab, dados };
  }, { colunasObrig, linhaOkSrc: linhaOk.toString() }).catch((e) => ({ erro: String(e) }));
}
// Lê o "RESUMO DE VENDAS" da tela Início do Linx: por dia (00h–24h), venda bruta, descontos, acréscimos,
// cancelamentos, venda líquida, quantidade de documentos e ticket médio (últimos 8 dias com movimento).
async function lerResumoInicio(nav) {
  for (const fr of nav.page.frames()) {
    const txt = await fr.evaluate(() => (document.body ? document.body.innerText : "")).catch(() => "");
    if (!/RESUMO DE VENDAS/i.test(txt)) continue;
    const dinheiro = (x) => (x == null ? null : Number(String(x).replace(/[^\d,]/g, "").replace(",", ".")));
    const dias = {};
    for (const l of txt.split(/\n/)) {
      const c = l.split("\t").map((x) => x.trim()).filter(Boolean);
      if (c.length >= 7 && /^\d{2}\/\d{2}$/.test(c[0]) && /^R\$/.test(c[1])) {
        dias[c[0]] = { bruta: dinheiro(c[1]), descontos: dinheiro(c[2]), acrescimos: dinheiro(c[3]), cancelamentos: dinheiro(c[4]), liquida: dinheiro(c[5]), documentos: Number(c[6]), ticket: dinheiro(c[7]) };
      }
    }
    if (Object.keys(dias).length) return dias;
  }
  return null;
}

async function lerCaixaLinx(nav, foto) {
  const dia = diaDoCaixa();
  const diaBR = ddmmaaaa(dia);
  const amanha = new Date(dia + "T12:00:00Z");
  amanha.setUTCDate(amanha.getUTCDate() + 1);
  const amanhaISO = amanha.toISOString().slice(0, 10);
  const out = { dia, avisos: [], tempos: {} };
  const t0 = Date.now();
  const marca = (nome) => { out.tempos[nome] = Math.round((Date.now() - t0) / 1000); console.log(`  ⏱️ ${nome}: ${out.tempos[nome]} s`); };
  // o resumo do Início só aparece antes de abrir os relatórios
  const resumoInicio = await lerResumoInicio(nav).catch(() => null);
 
  // 1) Relatórios → Tesouraria → Movimentação do Turno (o fechamento do turno, por forma de pagamento)
  const frM = await abrirRelatorio(nav, foto, "Tesouraria", "Movimentação do Turno", "Turnos com diferença");
  await preencherDepoisDe(frM, "Data Inicial", diaBR);
  await preencherDepoisDe(frM, "Data Final", diaBR);
  await foto("C1. Movimentação do Turno: datas " + diaBR);
  await clicarOK(frM);
  let sint = null;
  for (let i = 0; i < 30; i++) {
    await esperar(1000);
    sint = await lerGrade(frM, ["Dia", "Suprimento", "Recebido", "Sangria"], (r) => /^\d{2}\/\d{2}\/\d{4}$/.test(r[0]));
    if (sint && sint.dados && sint.dados.length) break;
  }
  await foto("C2. Movimentação do Turno: resultado", JSON.stringify(sint).slice(0, 3000));
  await nav.salvarPaginas("caixa-movimentacao").catch(() => {});
  const linha = sint && sint.dados ? sint.dados.find((r) => r[0] === diaBR) : null;
  if (!linha) {
    out.avisos.push(`O Linx não mostrou movimento do turno de ${diaBR} (caixa não fechado ou sem vendas).`);
    // v46k: o caixa do dia não existe no Linx. Olha os dias vizinhos (ontem a amanhã) para o site avisar que o Linx juntou 2 dias.
    out.semTurno = true;
    try {
      const ontem = new Date(Date.UTC(+dia.slice(0, 4), +dia.slice(5, 7) - 1, +dia.slice(8, 10) - 1)).toISOString().slice(0, 10);
      await preencherDepoisDe(frM, "Data Inicial", ddmmaaaa(ontem));
      await preencherDepoisDe(frM, "Data Final", ddmmaaaa(amanhaISO));
      await clicarOK(frM);
      let viz = null;
      for (let i = 0; i < 20; i++) {
        await esperar(1000);
        viz = await lerGrade(frM, ["Dia", "Suprimento", "Recebido", "Sangria"], (r) => /^\d{2}\/\d{2}\/\d{4}$/.test(r[0]));
        if (viz && viz.dados && viz.dados.length) break;
      }
      out.turnosLinx = viz && viz.dados ? viz.dados.map((r) => r[0].slice(0, 5)) : [];
      console.log("  caixas do Linx entre ontem e amanhã:", out.turnosLinx.join(", ") || "nenhum");
    } catch (e) {
      console.log("  não consegui ver os caixas vizinhos: " + String(e.message || e).slice(0, 120));
    }
  } else {
    const cab = sint.cab;
    const pares = cab.map((c, i) => [c, brNum(linha[i])]);
    const val = (nome) => { const p = pares.find(([c]) => c === nome); return p ? p[1] : null; };
    // as formas aparecem 3 vezes (Recebido, Sangrias, Tesouraria): o 1º bloco começa no 1º "Dinheiro"
    const ini = cab.indexOf("Dinheiro");
    const fim = cab.indexOf("Dinheiro", ini + 1) > 0 ? cab.indexOf("Dinheiro", ini + 1) : cab.length;
    const bloco = pares.slice(ini, fim);
    const MAPA = { Dinheiro: "din", "Crédito": "cre", "Débito": "deb", Delivery: "ze", Vale: "vale", Ticket: "vale", "A Faturar": "fiado" };
    const formas = {}, outras = {};
    let somaBloco = 0;
    for (const [nome, v] of bloco) {
      if (v == null || nome === "Troco") continue;
      somaBloco += v;
      const k = MAPA[nome];
      if (k && k !== "ze" && (v !== 0 || ["din", "deb", "cre"].includes(k))) formas[k] = Math.round(((formas[k] || 0) + v) * 100) / 100;
      else if (!k && v) outras[nome] = v;
    }
    const ze = bloco.find(([n]) => n === "Delivery");
    const recebido = val("Recebido");
    // o Pix não tem coluna própria no relatório: é o recebido menos todas as outras formas
    const pix = recebido != null ? Math.round((recebido - somaBloco) * 100) / 100 : null;
    if (pix != null && pix > 0.009) formas.pix = pix;
    if (pix != null && pix < -0.009) out.avisos.push(`A soma das formas passou do recebido em ${(-pix).toFixed(2)} – confira o Pix no Linx.`);
    const troco = bloco.find(([n]) => n === "Troco");
    if (troco && troco[1]) out.avisos.push(`O Linx mostra troco de ${troco[1].toFixed(2)} no recebido – confira o Pix.`);
    // turnos (operador, entrada e saída) do relatório analítico
    const anal = await lerGrade(frM, ["Operador", "Entrada", "Saída", "Recebido"], (r) => /\d{2}\/\d{2}\/\d{4}/.test(r.join(" ")) && !/^Total$/i.test(r[1] || ""));
    const ci = anal && anal.cab ? { op: anal.cab.indexOf("Operador"), en: anal.cab.indexOf("Entrada"), sa: anal.cab.indexOf("Saída") } : null;
    // guarda TODAS as colunas da linha do dia (nome → texto), para o site mostrar e para descobrirmos o que mais aproveitar
    const vistosNome = {};
    const colunas = cab.map((c, i) => {
      vistosNome[c] = (vistosNome[c] || 0) + 1;
      return { nome: vistosNome[c] > 1 ? `${c} (${vistosNome[c]})` : c, valor: linha[i] };
    });
    const colDesc = pares.find(([c]) => /^descontos?$/i.test(c));
    out.extras = { analitico: anal && anal.cab ? { cab: anal.cab, dados: (anal.dados || []).slice(0, 20) } : null };
    out.movimento = {
      colunas, descontos: colDesc && colDesc[1] != null ? colDesc[1] : null,
      recebido, suprimento: val("Suprimento"), sangria: val("Sangria"), formas, ze: ze ? ze[1] : null, outras, pixCalculado: true,
      operadores: ci && anal.dados ? anal.dados.filter((r) => r[ci.op]).map((r) => ({ operador: r[ci.op], entrada: r[ci.en], saida: r[ci.sa] })) : [],
    };
  }
 
  // descontos e documentos do dia (calendário 00h–24h; o turno pode passar da meia-noite, então é aproximado)
  if (resumoInicio) {
    const r = resumoInicio[diaBR.slice(0, 5)];
    out.extras = Object.assign(out.extras || {}, { resumoInicio, resumoDia: r || null });
    if (r && out.movimento && out.movimento.descontos == null) {
      out.movimento.descontos = r.descontos;
      out.movimento.descontosFonte = "Resumo de vendas do Início (dia 00h–24h)";
    }
  } else out.avisos.push("Não achei o 'Resumo de vendas' na tela Início do Linx.");

  // 2) Relatórios → Tesouraria → Sangrias/Suprimentos (cada sangria, com hora e nº)
  try {
    const frS = await abrirRelatorio(nav, foto, "Tesouraria", "Sangrias/Suprimentos", "Apresentar formas de pagamento zeradas");
    await preencherDepoisDe(frS, "Data Inicial", diaBR);
    await preencherDepoisDe(frS, "Data Final", ddmmaaaa(amanhaISO));
    await clicarOK(frS);
    let lista = [];
    for (let i = 0; i < 25; i++) {
      await esperar(1000);
      lista = await frS.evaluate(() => {
        const out = [];
        const secao = (el) => {
          for (let e = el; e; e = e.parentElement) {
            for (let p = e.previousElementSibling; p; p = p.previousElementSibling) {
              const t = (p.innerText || "").trim();
              if (/^Sangrias\b/i.test(t)) return "sangria";
              if (/^Suprimentos\b/i.test(t)) return "suprimento";
            }
          }
          return "";
        };
        for (const tr of document.querySelectorAll("tr")) {
          const c = [...tr.children].map((td) => (td.innerText || "").replace(/\s+/g, " ").trim());
          const i = c.findIndex((x) => /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}(:\d{2})?$/.test(x));
          if (i < 0 || c.length < i + 5) continue;
          out.push({ tipo: secao(tr), quando: c[i], operador: c[i + 1], doc: c[i + 2], maquina: c[i + 3], valorTxt: c[i + 4], obs: "" });
        }
        return out;
      }).catch(() => []);
      if (lista.length) break;
    }
    // v46k: o clique no "+" faz o Linx RECARREGAR a grade (às vezes noutro quadro da página). Antes o robô clicava todos
    // e depois lia o quadro antigo, que já estava vazio: via 7 sangrias e 0 motivos. Agora: (1) acha sempre o quadro que
    // TEM as sangrias, (2) primeiro tenta abrir os detalhes sem clicar (fntMostraDetalhes), (3) se não der, clica UM "+"
    // por vez com o mouse, espera, acha o quadro de novo e lê o motivo daquela sangria.
    const RX_DT = /\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/;
    const acharFrSang = async () => {
      let melhor = null, nMelhor = 0;
      for (const fr of nav.page.frames()) {
        const n = await fr.evaluate(() => [...document.querySelectorAll("tr")].filter((tr) => /\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/.test(tr.innerText || "") && tr.children.length >= 5 && !tr.querySelector("tr")).length).catch(() => 0);
        if (n > nMelhor) { nMelhor = n; melhor = fr; }
      }
      return { fr: melhor, n: nMelhor };
    };
    // lê os detalhes abertos (linhas tr id="det_linha_..." ou qualquer linha com cabeçalho "Observações" abaixo da sangria)
    const lerDetalhes = (fr) => fr.evaluate(() => {
      const N = (x) => String(x || "").replace(/\s+/g, " ").trim();
      const RX = /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/;
      const res = [];
      let atual = null, io = -1;
      for (const tr of document.querySelectorAll("tr")) {
        if (tr.querySelector("tr")) continue; // só linhas "folha"
        const c = [...tr.children].map((td) => N(td.innerText));
        const iData = c.findIndex((x) => RX.test(x));
        if (iData >= 0 && c.length >= iData + 5) { atual = { quando: c[iData], doc: c[iData + 2], obs: [] }; res.push(atual); io = -1; continue; }
        const j = c.findIndex((x) => /^Observa/i.test(x));
        if (j >= 0) { io = j; continue; }
        if (atual && io >= 0 && c.length > io && c[io] && !/^Observa/i.test(c[io])) atual.obs.push(c[io]);
      }
      return res.map((x) => ({ ...x, obs: [...new Set(x.obs)].join(" · ") }));
    }).catch(() => []);
    const juntar = (res) => {
      for (const m of res || []) {
        const alvo = lista.find((x) => x.quando === m.quando && (!m.doc || x.doc === m.doc));
        if (alvo && m.obs && !alvo.obs) alvo.obs = m.obs;
      }
    };
    if (lista.length) {
      // (1) e (2): jeito direto, sem clique
      let q = await acharFrSang();
      console.log(`  sangrias: ${lista.length} lida(s); quadros na página: ${nav.page.frames().length}; quadro com as sangrias tem ${q.n} linha(s)`);
      if (q.fr) {
        const dir = await q.fr.evaluate(() => {
          const abr = [...document.querySelectorAll("[onclick],[href]")].filter((e) => /fntMostraDetalhes/.test((e.getAttribute("onclick") || "") + (e.getAttribute("href") || "")));
          let chamadas = 0, erro = "";
          for (const el of abr) {
            const cod = ((el.getAttribute("onclick") || "") + " " + (el.getAttribute("href") || "")).match(/fntMostraDetalhes\s*\(([^)]*)\)/);
            if (!cod) continue;
            try { (0, eval)("fntMostraDetalhes(" + cod[1] + ")"); chamadas++; } catch (e) { erro = String(e).slice(0, 120); }
          }
          const tr = [...document.querySelectorAll("tr")].find((t) => /\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/.test(t.innerText || "") && t.children.length >= 5 && !t.querySelector("tr"));
          return { abridores: abr.length, chamadas, erro, linhaHtml: tr ? tr.outerHTML.replace(/\s+/g, " ").slice(0, 900) : "" };
        }).catch((e) => ({ erro: String(e).slice(0, 150) }));
        console.log("  sangrias (jeito direto):", dir && dir.abridores, "botões ·", dir && dir.chamadas, "abertos", (dir && dir.erro) || "");
        if (dir && dir.chamadas) {
          await esperar(2500);
          q = await acharFrSang();
          if (q.fr) juntar(await lerDetalhes(q.fr));
        }
      }
      // (3) um clique de mouse por sangria, achando o quadro de novo a cada vez
      if (!lista.some((x) => x.obs)) {
        for (let k = 0; k < lista.length && k < 15; k++) {
          q = await acharFrSang();
          if (!q.fr) { await esperar(1500); continue; }
          const ok = await q.fr.evaluate((k) => {
            const trs = [...document.querySelectorAll("tr")].filter((tr) => /\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/.test(tr.innerText || "") && tr.children.length >= 5 && !tr.querySelector("tr"));
            const tr = trs[k];
            if (!tr) return false;
            for (const x of document.querySelectorAll("[data-rb-mais]")) x.removeAttribute("data-rb-mais");
            const td = tr.children[0];
            const cands = [td, ...td.querySelectorAll("*")].map((e) => ({ e, r: e.getBoundingClientRect() })).filter((x) => x.r.width >= 4 && x.r.height >= 4);
            cands.sort((a, b) => a.r.width * a.r.height - b.r.width * b.r.height);
            if (!cands[0]) return false;
            cands[0].e.setAttribute("data-rb-mais", "1");
            return true;
          }, k).catch(() => false);
          if (!ok) continue;
          const el = q.fr.locator('[data-rb-mais="1"]').first();
          await el.scrollIntoViewIfNeeded().catch(() => {});
          const box = await el.boundingBox().catch(() => null);
          if (box) await nav.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2).catch(() => {});
          else await el.click({ timeout: 3000 }).catch(() => {});
          // espera a grade voltar (até 15 s) e lê
          for (let w = 0; w < 15; w++) {
            await esperar(1000);
            const q2 = await acharFrSang();
            if (q2.fr && q2.n >= lista.length) { juntar(await lerDetalhes(q2.fr)); break; }
          }
        }
        console.log(`  sangrias (um clique por vez): com motivo ${lista.filter((x) => x.obs).length} de ${lista.length}`);
      }
      if (!lista.some((x) => x.obs)) {
        out.avisos.push(`Sangrias: li ${lista.length} mas não consegui ler o motivo.`);
        await nav.salvarPaginas("caixa-sangrias-sem-motivo").catch(() => {});
      }
    }
    console.log(`  sangrias/suprimentos lidos: ${lista.length} · com motivo: ${lista.filter((x) => x.obs).length}`);
    await foto("C3. Sangrias/Suprimentos", JSON.stringify(lista).slice(0, 3000));
    await nav.salvarPaginas("caixa-sangrias").catch(() => {});
    // o turno do dia D vai das 06:00 de D até as 05:59 de D+1 (mesmo corte do site)
    const ts = (q) => { const m = q.match(/(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})/); return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}` : ""; };
    const de = `${dia}T06:00`, ate = `${amanhaISO}T06:00`;
    const noTurno = lista.filter((x) => { const t = ts(x.quando); return t >= de && t < ate; }).map((x) => ({ ...x, valor: Math.abs(brNum(x.valorTxt) || 0) }));
    out.sangrias = noTurno.filter((x) => x.tipo !== "suprimento");
    out.suprimentos = noTurno.filter((x) => x.tipo === "suprimento");
  } catch (e) {
    out.avisos.push("Não consegui ler as sangrias: " + String(e.message || e).slice(0, 120));
  }
 
  marca("movimentacao_e_sangrias");
  // v46e: manda JÁ ao site o que é mais importante (Movimentação do Turno + sangrias), sem esperar os relatórios lentos.
  // O Pix fica de fora neste 1º envio: ele vem no envio final, pelo relatório Formas de Pagamento (mais preciso).
  if (env.SITE_URL && env.ROBO_TOKEN && (out.movimento || (out.sangrias || []).length)) {
    try {
      const mov = out.movimento ? { ...out.movimento, formas: { ...out.movimento.formas } } : undefined;
      if (mov) delete mov.formas.pix;
      const r1 = await enviarCaixaAoSite({ ...out, movimento: mov, parcial: true });
      out.parcial = { preenchidos: (r1 && r1.preenchidos) || [], fechado: !!(r1 && r1.fechado) };
      marca("primeiro_envio_ao_site");
    } catch (e) {
      console.log("  envio antecipado falhou (vai no final): " + String(e.message || e).slice(0, 150));
    }
  }

  // 2b) v44: Relatórios → Vendas → Relatório Vendas Dinâmico: cada item vendido com origem (Local / Zé Delivery) e hora.
  // Agrupando por hora + origem dá cada venda do Linx; o site cruza venda a venda com os pedidos do Zé e diz o motivo da diferença.
  // v46l: o Vendas Dinâmico nunca abriu na loja e gastava ~2,5 min. O relatório Formas de Pagamento (abaixo) já traz venda a venda.
  // Para voltar a tentar: variável VENDAS_DINAMICO=sim.
  if (process.env.VENDAS_DINAMICO === "sim") try {
    out.vendas = await lerVendasDinamico(nav, foto, dia, amanhaISO);
    if (!out.vendas.length) out.avisos.push("O Relatório Vendas Dinâmico não trouxe vendas.");
  } catch (e) {
    out.avisos.push("Não consegui ler as vendas uma a uma (Relatório Vendas Dinâmico): " + String(e.message || e).slice(0, 150));
    await nav.salvarPaginas("caixa-vendas-erro").catch(() => {});
  }

  marca("vendas_dinamico");
  // 2c) v45: Relatórios → Financeiro → Formas de Pagamento (Analítico + Expandido): cada venda com a forma de pagamento,
  // o nº da nota, o cliente e o valor. O site cruza com os pedidos do Zé/iFood e acha o motivo da sobra/falta.
  try {
    out.pagamentos = await lerFormasPagamento(nav, foto, dia, amanhaISO);
    if (!out.pagamentos.vendas.length) out.avisos.push("O relatório Formas de Pagamento não trouxe vendas.");
  } catch (e) {
    out.avisos.push("Não consegui ler o relatório Formas de Pagamento: " + String(e.message || e).slice(0, 150));
    await nav.salvarPaginas("caixa-formas-erro").catch(() => {});
  }

  marca("formas_pagamento");
  // v46: Pix direto — soma o Pix das vendas do relatório Formas de Pagamento (mais preciso que o cálculo por resto)
  if (out.pagamentos && out.pagamentos.vendas && out.pagamentos.vendas.length && out.movimento) {
    const pixDireto = out.pagamentos.vendas.filter((x) => x.f === "pix").reduce((s, x) => s + (x.v || 0), 0);
    out.movimento.pixDireto = Math.round(pixDireto * 100) / 100;
    // se temos o valor direto e é diferente do calculado, corrige o formas.pix
    if (out.movimento.pixDireto > 0.009) {
      out.movimento.formas.pix = out.movimento.pixDireto;
      out.movimento.pixCalculado = false;
    }
  }

  // 3) Alterações de Formas de Pagamento (só avisa quando houver)
  try {
    const frA = await abrirRelatorio(nav, foto, "Tesouraria", "Alterações de Formas de Pagamento", "Selecionar por");
    await preencherDepoisDe(frA, "Data Inicial", diaBR);
    await preencherDepoisDe(frA, "Data Final", diaBR);
    const antes = nav.alertas.length;
    await clicarOK(frA);
    // v46e: antes esperava 6 s fixos; agora sai assim que aparece o aviso ou a grade
    for (let i = 0; i < 12; i++) {
      await esperar(500);
      if (nav.alertas.length > antes) break;
      const temLinha = await frA.evaluate(() => [...document.querySelectorAll("tr")].some((tr) => /\d{2}\/\d{2}\/\d{4}/.test(tr.innerText || ""))).catch(() => false);
      if (temLinha && i >= 3) break;
    }
    const semNada = nav.alertas.slice(antes).some((a) => /N[ãa]o existem altera/i.test(a));
    if (!semNada) {
      const linhas = await frA.evaluate(() => [...document.querySelectorAll("tr")].map((tr) => (tr.innerText || "").replace(/\s+/g, " ").trim()).filter((t) => /\d{2}\/\d{2}\/\d{4}/.test(t)).slice(0, 30)).catch(() => []);
      out.alteracoes = linhas;
      await nav.salvarPaginas("caixa-alteracoes").catch(() => {});
    } else out.alteracoes = [];
  } catch (e) {
    out.avisos.push("Não consegui ler as alterações de forma de pagamento.");
  }
  marca("total");
  return out;
}
// v44: lê o "Relatório Vendas Dinâmico" (Relatórios → Vendas) de D a D+1 e devolve as vendas do turno (06h de D às 06h de D+1),
// agrupadas por data/hora + origem: { dt, o: "ze"|"local"|outra, v (líquido + frete), n (itens), br (bruto), ca (cancelado), de (desconto), mg (margem R$), it: [[produto, qtd, código, margem%], ...] }
async function lerVendasDinamico(nav, foto, dia, amanhaISO) {
  const nome = "Relatório Vendas Dinâmico";
  let fr = null;
  for (let t = 0; t < 3 && !fr; t++) {
    await abrirMenu(nav, "Relatórios", true);
    await clicarTexto(nav, "Relatórios");
    await esperar(900);
    await clicarTexto(nav, "Vendas");
    await esperar(900);
    if (!(await clicarReal(nav, nome, false))) await clicarTexto(nav, nome, { exato: false }).catch(() => {});
    for (let i = 0; i < 40 && !fr; i++) {
      await esperar(1000);
      for (const f of nav.page.frames()) {
        const ok = await f.evaluate(() => {
          const t = document.body ? document.body.innerText : "";
          return /Produtos/i.test(t) && /PESQUISAR/i.test(t) && /\bDe\b/.test(t) && /At[ée]/.test(t);
        }).catch(() => false);
        if (ok) { fr = f; break; }
      }
    }
    if (!fr) await fecharAvisos(nav);
  }
  if (!fr) throw new Error("o Relatório Vendas Dinâmico não abriu");
  await foto("C4. Relatório Vendas Dinâmico aberto");
  await preencherDepoisDe(fr, "De", ddmmaaaa(dia));
  await preencherDepoisDe(fr, "Até", ddmmaaaa(amanhaISO));
  await fr.evaluate(() => {
    const vis = (e) => !!e && e.offsetParent !== null;
    const b = [...document.querySelectorAll("button,a,input[type=button],input[type=submit],span,div")].filter((e) => vis(e) && /^PESQUISAR$/i.test(String(e.value || e.innerText || "").trim()));
    const alvo = b.find((e) => e.children.length === 0) || b[0];
    if (alvo) alvo.click();
  }).catch(() => {});
  // lê a página atual da grade: cabeçalho com "Origem venda" e "Hora"; linhas com hora hh:mm:ss
  const lerPagina = () =>
    fr.evaluate(() => {
      const rows = [...document.querySelectorAll("tr")].map((tr) => [...tr.children].map((td) => (td.innerText || "").replace(/\s+/g, " ").trim()));
      const cab = rows.find((r) => r.some((c) => /^Origem venda$/i.test(c)) && r.includes("Hora"));
      if (!cab) return null;
      const dados = rows.filter((r) => r.length === cab.length && r !== cab && /^\d{2}:\d{2}:\d{2}$/.test(r[cab.indexOf("Hora")] || ""));
      return { cab, dados };
    }).catch(() => null);
  let pg = null;
  for (let i = 0; i < 60; i++) {
    await esperar(1000);
    pg = await lerPagina();
    if (pg && pg.dados.length) break;
  }
  if (!pg) throw new Error("a grade do Relatório Vendas Dinâmico não apareceu (esperou 60s)");
  // 50 linhas por página (o máximo da grade) para ler menos páginas
  await fr.evaluate(() => {
    const vis = (e) => !!e && e.offsetParent !== null;
    const c = [...document.querySelectorAll("div,span,a")].filter((e) => vis(e) && e.children.length === 0 && (e.innerText || "").trim() === "50" && /page|pag/i.test((e.className || "") + " " + ((e.parentElement && e.parentElement.className) || "")));
    if (c.length) { c[c.length - 1].click(); return true; }
    return false;
  }).then(async (clicou) => {
    // v46e: antes 2,5 s fixos; agora espera a grade crescer (até 5 s)
    const n0 = pg.dados.length;
    for (let i = 0; i < (clicou ? 10 : 0); i++) {
      await esperar(500);
      const p2 = await lerPagina();
      if (p2 && p2.dados.length > n0) { pg = p2; return; }
    }
  }).catch(() => {});
  pg = (await lerPagina()) || pg;
  const cab = pg.cab;
  const col = (re) => cab.findIndex((c) => re.test(c));
  const iO = col(/^Origem venda$/i), iE = col(/^Emiss[ãa]o$/i), iDp = col(/^Data do Pedido$/i), iH = col(/^Hora$/i), iP = col(/^Produto$/i), iQ = col(/^Quantidade$/i);
  const iLF = col(/^L[íi]quido \+ Frete/i), iL = col(/^L[íi]quido R\$/i), iF = col(/^Frete R\$/i);
  // v46: colunas extras do Vendas Dinâmico
  const iCod = col(/^C[óo]digo$/i), iBr = col(/^Bruto R\$/i), iCa = col(/^Cancelado R\$/i), iDe = col(/^Desconto R\$/i), iMg = col(/^Margem R\$/i), iMp = col(/^Margem %$/i);
  const linhas = [];
  const assinatura = (d) => (d.dados[0] || []).join("|") + "#" + d.dados.length;
  const vistas = new Set();
  for (let pag = 1; pag <= 40; pag++) {
    if (pag > 1) {
      const clicou = await fr.evaluate((n) => {
        const vis = (e) => !!e && e.offsetParent !== null;
        const c = [...document.querySelectorAll("div,span,a,li")].filter((e) => vis(e) && e.children.length === 0 && (e.innerText || "").trim() === String(n));
        // o número da página fica no rodapé da grade: pega o que está mais embaixo
        c.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
        if (!c.length) return false;
        c[0].click();
        return true;
      }, pag).catch(() => false);
      if (!clicou) break;
      let novo = null;
      for (let i = 0; i < 30; i++) {
        await esperar(400);
        novo = await lerPagina();
        if (novo && !vistas.has(assinatura(novo))) break;
      }
      if (!novo || vistas.has(assinatura(novo))) break;
      pg = novo;
    }
    vistas.add(assinatura(pg));
    linhas.push(...pg.dados);
  }
  await foto("C5. Relatório Vendas Dinâmico lido", `${linhas.length} linhas`);
  await nav.salvarPaginas("caixa-vendas").catch(() => {});
  const iso = (d) => { const m = String(d || "").match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
  const de = `${dia}T06:00:00`, ate = `${amanhaISO}T06:00:00`;
  const vendas = new Map();
  for (const r of linhas) {
    const dt = `${iso(r[iE >= 0 ? iE : iDp])}T${r[iH]}`;
    if (!(dt >= de && dt < ate)) continue;
    const oTxt = String(r[iO] || "");
    const o = /z[ée]/i.test(oTxt) ? "ze" : /local/i.test(oTxt) ? "local" : oTxt.toLowerCase().slice(0, 20);
    const v = iLF >= 0 ? brNum(r[iLF]) : (brNum(r[iL]) || 0) + (brNum(r[iF]) || 0);
    const k = dt + "|" + o;
    const x = vendas.get(k) || { dt, o, v: 0, n: 0, br: 0, ca: 0, de: 0, mg: 0, it: [] };
    x.v = Math.round((x.v + (v || 0)) * 100) / 100;
    // v46: acumula bruto, cancelado, desconto e margem do grupo
    if (iBr >= 0) x.br = Math.round((x.br + (brNum(r[iBr]) || 0)) * 100) / 100;
    if (iCa >= 0) x.ca = Math.round((x.ca + (brNum(r[iCa]) || 0)) * 100) / 100;
    if (iDe >= 0) x.de = Math.round((x.de + (brNum(r[iDe]) || 0)) * 100) / 100;
    if (iMg >= 0) x.mg = Math.round((x.mg + (brNum(r[iMg]) || 0)) * 100) / 100;
    x.n++;
    // v46: inclui código do produto e margem % no item
    if (x.it.length < 12) x.it.push([String(r[iP] || "").slice(0, 40), brNum(r[iQ]), iCod >= 0 ? String(r[iCod] || "").slice(0, 20) : "", iMp >= 0 ? brNum(r[iMp]) : null]);
    vendas.set(k, x);
  }
  return [...vendas.values()].sort((a, b) => (a.dt < b.dt ? -1 : 1));
}
// v45: Relatórios → Financeiro → Formas de Pagamento. Período "Por Data Emissão" de D 06:00:00 a D+1 05:59:59,
// Relatório Analítico, Exibição Expandido, Agrupar por Forma de Pagamento → OK. A grade da tela lista cada venda:
// Doc. Fiscal | Vale-troco | Valor | Emissão | Vencimento | Cliente | CPF/CNPJ | ... (o Vencimento é o dia do turno).
async function lerFormasPagamento(nav, foto, dia, amanhaISO) {
  // no menu há dois "Financeiro" (o do menu principal e o de dentro de Relatórios): clica no que está mais embaixo
  const clicarUltimo = async (texto) => {
    let alvo = null, y = -1;
    for (const f of nav.page.frames()) {
      const loc = f.getByText(texto, { exact: true });
      const n = await loc.count().catch(() => 0);
      for (let k = 0; k < n; k++) {
        const el = loc.nth(k);
        if (!(await el.isVisible().catch(() => false))) continue;
        const bb = await el.boundingBox().catch(() => null);
        if (bb && bb.y > y) { y = bb.y; alvo = el; }
      }
    }
    if (!alvo) return false;
    await alvo.click({ timeout: 3000 }).catch(() => {});
    return true;
  };
  let fr = null;
  for (let t = 0; t < 3 && !fr; t++) {
    await abrirMenu(nav, "Relatórios", true);
    await clicarTexto(nav, "Relatórios");
    await esperar(900);
    await clicarUltimo("Financeiro");
    await esperar(900);
    await clicarUltimo("Formas de Pagamento");
    if (await esperarTexto(nav, "Agrupar por", 40)) {
      await esperar(1500);
      for (const f of nav.page.frames()) if (await f.evaluate(() => /Agrupar por/.test(document.body ? document.body.innerText : "")).catch(() => false)) { fr = f; break; }
    }
    if (!fr) await fecharAvisos(nav);
  }
  if (!fr) throw new Error("o relatório Financeiro → Formas de Pagamento não abriu");
  await foto("C5b. Financeiro → Formas de Pagamento aberto");
  // data e hora: o campo da hora vem logo depois do campo da data
  const dataHora = async (rotulo, data, hora) => {
    await preencherDepoisDe(fr, rotulo, data);
    const id = await fr.evaluate((rotulo) => {
      const N = (x) => String(x || "").replace(/\s+/g, " ").trim().toUpperCase();
      const lab = [...document.querySelectorAll("label,span,td,div,b")].find((e) => N(e.textContent) === N(rotulo) && e.children.length === 0);
      if (!lab) return null;
      const ins = [...document.querySelectorAll("input")].filter((i) => !["hidden", "checkbox", "radio", "button", "submit", "image"].includes((i.type || "").toLowerCase()) && i.offsetParent !== null);
      const depois = ins.filter((i) => lab.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING);
      const h = depois[1];
      if (!h) return null;
      if (!h.id) h.id = "robo_" + Math.random().toString(36).slice(2);
      return h.id;
    }, rotulo).catch(() => null);
    if (!id) return false;
    const loc = fr.locator("#" + id);
    await loc.click({ clickCount: 3 }).catch(() => {});
    await loc.type(hora.replace(/:/g, ""), { delay: 40 }).catch(() => {});
    await fr.evaluate(({ id, v }) => {
      const i = document.getElementById(id);
      if (i && i.value.replace(/\D/g, "") !== v.replace(/\D/g, "")) i.value = v;
      for (const ev of ["input", "change", "blur"]) i && i.dispatchEvent(new Event(ev, { bubbles: true }));
    }, { id, v: hora }).catch(() => {});
    return true;
  };
  // "Por Data Emissão", "Analítico", "Expandido" (v45b: pelos ids dos botões; o texto fica num <span> ao lado)
  const marcar = async () => {
    for (const id of ["rdbFiltroDataEmissao", "rdbTipoRelAnalitico", "rdbModoExibExp"]) {
      const loc = fr.locator("#" + id);
      if (await loc.count().catch(() => 0)) await loc.check({ force: true, timeout: 3000 }).catch(() => loc.click({ force: true, timeout: 3000 }).catch(() => {}));
      await fr.evaluate((id) => {
        const r = document.getElementById(id);
        if (r && !r.checked) { r.checked = true; r.dispatchEvent(new Event("click", { bubbles: true })); r.dispatchEvent(new Event("change", { bubbles: true })); }
      }, id).catch(() => {});
    }
    return fr.evaluate(() => ["rdbTipoRelAnalitico", "rdbModoExibExp"].every((id) => document.getElementById(id) && document.getElementById(id).checked)).catch(() => false);
  };
  await marcar();
  await dataHora("Data Inicial", ddmmaaaa(dia), "06:00:00");
  await dataHora("Data Final", ddmmaaaa(amanhaISO), "05:59:59");
  await nav.page.keyboard.press("Escape").catch(() => {});
  await fr.evaluate(() => { const b = [...document.querySelectorAll("button")].find((x) => /^Aplicar$/i.test((x.textContent || "").trim()) && x.offsetParent !== null); if (b) b.click(); }).catch(() => {});
  const marcado = await marcar();
  await foto("C6. Formas de Pagamento: filtros", `${ddmmaaaa(dia)} 06:00:00 a ${ddmmaaaa(amanhaISO)} 05:59:59 · analítico/expandido: ${marcado ? "sim" : "NÃO"}`);
  const okId = await fr.evaluate(() => { const b = document.getElementById("btnPesquisar"); if (b) { b.click(); return true; } return false; }).catch(() => false);
  if (!okId) await clicarOK(fr);
  // lê a grade: cada linha (sem tabela dentro) vira "célula\tcélula..."; espera ter vendas e parar de crescer
  const ler = () =>
    fr.evaluate(() => [...document.querySelectorAll("tr")].filter((tr) => !tr.querySelector("tr")).map((tr) => [...tr.children].map((td) => (td.textContent || "").replace(/\s+/g, " ").trim()).join("\t"))).catch(() => []);
  const ehVenda = (l) => /^\t*\d{3,}\t-?[\d.]+,\d{2}\t-?[\d.]+,\d{2}\t\d{2}\/\d{2}\/\d{4}/.test(l);
  let linhas = [], antes = -1, iguais = 0;
  for (let i = 0; i < 150; i++) {
    await esperar(800);
    linhas = await ler();
    const n = linhas.filter(ehVenda).length;
    // v46e: lê a cada 0,8 s e para quando a grade fica 2 leituras seguidas sem crescer (antes: 1,5 s)
    iguais = n && n === antes ? iguais + 1 : 0;
    if (iguais >= 2) break;
    antes = n;
  }
  await foto("C7. Formas de Pagamento: resultado", `${linhas.filter(ehVenda).length} vendas`);
  await nav.salvarPaginas("caixa-formas").catch(() => {});
  // forma de cada bloco: a linha de cima com o nome da forma (Crédito, Débito, Delivery, Dinheiro, PIX...) e valores
  const FORMAS = /^(cr[ée]dito|d[ée]bito|delivery|dinheiro|pix|cheque|ticket|vale|a faturar|crach[áa]|ctf|linx|boleto)$/i;
  const FK = (n) => {
    const s = n.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    return /deliv/.test(s) ? "ze" : /dinheiro/.test(s) ? "din" : /credito/.test(s) ? "cre" : /debito/.test(s) ? "deb" : /pix/.test(s) ? "pix" : s.replace(/\W+/g, "").slice(0, 20);
  };
  const num = (s) => Number(String(s).replace(/\./g, "").replace(",", "."));
  const iso = (d) => d.slice(6, 10) + "-" + d.slice(3, 5) + "-" + d.slice(0, 2);
  const vendas = [], vistas = new Set();
  let f = null;
  for (const l of linhas) {
    const c = l.split("\t").map((x) => x.trim()).filter(Boolean);
    if (!c.length) continue;
    if (FORMAS.test(c[0])) { f = FK(c[0]); continue; } // "CRÉDITO"/"PIX" (subtítulos) dão a mesma forma
    const m = c.join(" ").match(/^(\d{3,})\s+(-?[\d.]+,\d{2})\s+(-?[\d.]+,\d{2})\s+(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})\s*(.*)$/);
    if (!m || !f) continue;
    const resto = m[6] || "";
    const mc = resto.match(/(\d{3}\.\d{3}\.\d{3}-\d{2}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})/);
    const k = f + "|" + m[1] + "|" + m[3];
    if (vistas.has(k)) continue; // a grade pode repetir a mesma linha (cabeçalho fixo)
    vistas.add(k);
    vendas.push({ d: m[1], f, v: num(m[3]), em: iso(m[4]), ve: iso(m[5]), cl: (mc ? resto.slice(0, mc.index) : resto.replace(/N[ÃA]O INFORMADO.*$/i, "")).trim().slice(0, 50), cpf: mc ? mc[1] : "" });
  }
  if (!vendas.length && linhas.some((l) => /^\t?(CR[ÉE]DITO|DELIVERY|DINHEIRO)\t/i.test(l))) throw new Error("o relatório veio resumido (Sintético), sem as vendas uma a uma");
  const doTurno = vendas.filter((x) => x.ve === dia);
  return { filtro: `Emissão entre ${ddmmaaaa(dia)} 06:00:00 e ${ddmmaaaa(amanhaISO)} 05:59:59`, vendas: doTurno.length ? doTurno : vendas.filter((x) => x.em === dia) };
}
// v46j: lista de produtos do Linx (código + nome) que o site guarda da planilha "Posição de Estoque"; acha 1 produto pelo nome da nota
let _produtosLinx = null;
// v46j: lista de produtos (código + nome) para associar pelo NOME. Vem do site (planilha enviada) ou, se o site
// não tiver, o robô abre sozinho Relatórios → Estoque → Posição (Sintético) no Linx e lê a tabela.
const ARQ_PROD_LINX = "dados/produtos_linx.json";
function lerProdutosTabela() {
  const out = new Map();
  const N = (x) => String(x || "").replace(/\s+/g, " ").trim();
  for (const tr of document.querySelectorAll("tr")) {
    const cs = [...tr.children].map((c) => N(c.innerText || c.textContent));
    if (cs.length < 2 || cs.length > 40) continue;
    for (let i = 0; i < cs.length; i++) {
      const m = /^(\d{4,14})\s*-\s*(.{3,})$/.exec(cs[i]);
      if (m && /[A-Za-z]{2}/.test(m[2])) { if (!out.has(m[1])) out.set(m[1], m[2]); break; }
      if (/^\d{4,14}$/.test(cs[i]) && i + 1 < cs.length && /[A-Za-z]{3}/.test(cs[i + 1]) && cs[i + 1].length < 120) {
        if (!out.has(cs[i])) out.set(cs[i], cs[i + 1]);
        break;
      }
    }
  }
  return [...out.entries()];
}
async function carregarProdutosLinx(nav, foto) {
  if (_produtosLinx && _produtosLinx.length) return;
  // 1º) site
  try {
    const url = (env.SITE_URL || "").replace(/\/+$/, "");
    if (url && env.ROBO_TOKEN) {
      const r = await fetch(url + "/api/robo/linx-produtos", { headers: { "x-robo-token": env.ROBO_TOKEN } });
      const j = await r.json().catch(() => ({}));
      if (r.ok && Array.isArray(j.itens) && j.itens.length >= 20) { _produtosLinx = j.itens; console.log(`  produtos do Linx: ${j.itens.length} (planilha do site)`); return; }
    }
  } catch { /* segue para o Linx */ }
  // 2º) cópia de menos de 12 h guardada pelo próprio robô
  try {
    const c = JSON.parse(fs.readFileSync(ARQ_PROD_LINX, "utf8"));
    if (c && Array.isArray(c.itens) && c.itens.length >= 20 && Date.now() - Date.parse(c.quando) < 12 * 3600e3) { _produtosLinx = c.itens; console.log(`  produtos do Linx: ${c.itens.length} (cópia de ${c.quando})`); return; }
  } catch { /* sem cópia */ }
  // 3º) Linx: Relatórios → Estoque → Posição
  const t0 = Date.now();
  const fr = await abrirRelatorio(nav, foto, "Estoque", "Posição", "Curva ABC");
  await fr.evaluate(() => {
    for (const s of document.querySelectorAll("select")) {
      const ops = [...s.options];
      const sint = ops.find((o) => /sint[eé]tico/i.test(o.text));
      if (sint && ops.some((o) => /anal[ií]tico/i.test(o.text)) && s.value !== sint.value) { s.value = sint.value; s.dispatchEvent(new Event("change", { bubbles: true })); }
    }
  }).catch(() => {});
  await esperar(800);
  await clicarOK(fr);
  let itens = [];
  for (let t = 0; t < 60 && itens.length < 20; t++) {
    await esperar(2000);
    await fecharAvisos(nav).catch(() => {});
    const pags = nav.page.context().pages();
    for (const pg of pags) for (const f of pg.frames()) {
      const l = await f.evaluate(lerProdutosTabela).catch(() => []);
      if (l.length > itens.length) itens = l;
    }
  }
  await foto(`C. Posição de estoque: ${itens.length} produtos`).catch(() => {});
  // fecha janela extra que o relatório tenha aberto
  for (const pg of nav.page.context().pages()) if (pg !== nav.page) await pg.close().catch(() => {});
  console.log(`  produtos do Linx: ${itens.length} (relatório Posição, ${Math.round((Date.now() - t0) / 1000)} s)`);
  if (itens.length) console.log("  exemplo:", JSON.stringify(itens.slice(0, 3)));
  if (itens.length < 20) { _produtosLinx = []; return; }
  _produtosLinx = itens;
  try { fs.mkdirSync("dados", { recursive: true }); fs.writeFileSync(ARQ_PROD_LINX, JSON.stringify({ quando: new Date().toISOString(), itens })); } catch { /* ok */ }
}
// códigos de barras de um item do XML, sem repetir: o da embalagem comprada (cEAN) e o da unidade (cEANTrib)
function codigosDoItem(det) {
  const cods = [/<cEAN>(\d{8,14})<\/cEAN>/, /<cEANTrib>(\d{8,14})<\/cEANTrib>/].map((r) => (r.exec(det) || [])[1]).filter(Boolean);
  return [...new Set(cods)];
}
// quantidade e unidade do item no XML: compra (qCom/uCom) e unidade (qTrib/uTrib)
function medidasDoItem(det) {
  const v = (t) => (new RegExp(`<${t}>([^<]*)</${t}>`).exec(det) || [])[1] || "";
  return { uCom: v("uCom").trim(), qCom: parseFloat(v("qCom")) || 0, uTrib: v("uTrib").trim(), qTrib: parseFloat(v("qTrib")) || 0 };
}
// escolhe a unidade de compra (caixa) e o fator de uma associação ensinada. Devolve "" se ficou certo, ou o motivo de não ter ficado.
async function preencherEmbalagem(fr, k, ens, med) {
  const m = med || {};
  console.log(`  embalagem do item ${k}: nota ${m.qCom} ${m.uCom} = ${m.qTrib} ${m.uTrib}`);
  // só confia no fator se a nota cobra por caixa; se ela diz quantas unidades são, a conta tem de bater
  if (!/^(CX|CAIXA|FD|FARDO|PC|PCT|PACOTE|PACK)/i.test(m.uCom || "")) return `a nota não cobra por caixa (unidade "${m.uCom || "?"}")`;
  const razao = m.qCom && m.qTrib ? m.qTrib / m.qCom : 0;
  if (razao > 1 && Math.abs(razao - ens.fator) > 0.001) return `pela nota são ${razao} unidades por caixa, não ${ens.fator}`;
  const ler = () => fr.evaluate((k) => {
    const e = document.getElementById("cmbImpNFeUnidCodCompra_" + k), f = document.getElementById("txtImpNFeFtrCon_" + k);
    return { ops: e ? [...e.options].map((o) => o.text.trim()) : [], unid: e && e.selectedIndex >= 0 ? e.options[e.selectedIndex].text.trim() : "", fator: f ? f.value : "", travado: !f || f.disabled || f.readOnly };
  }, k).catch(() => ({ ops: [], unid: "", fator: "", travado: true }));
  const ehCaixa = (t) => /^(CX|CAIXA)\b/i.test(t) || /-\s*(CX|CAIXA)\b/i.test(t);
  const num = (x) => parseFloat(String(x || "").replace(",", ".")) || 0;
  let a = await ler();
  console.log(`  no Linx: unidade "${a.unid}" fator ${a.fator} · opções: ${a.ops.slice(0, 40).join(" | ")}`);
  if (!ehCaixa(a.unid)) {
    const op = a.ops.find(ehCaixa);
    if (!op) return "o Linx não tem a unidade caixa na lista";
    await comboLinx(fr, "#cmbImpNFeUnidCodCompra_" + k, op, 6);
    a = await ler();
  }
  if (num(a.fator) !== ens.fator && !a.travado) {
    const c = fr.locator("#txtImpNFeFtrCon_" + k);
    await c.click({ clickCount: 3 }).catch(() => {});
    await c.press("Control+A").catch(() => {});
    await c.pressSequentially(String(ens.fator), { delay: 30 }).catch(() => {});
    await c.press("Tab").catch(() => {});
    await esperar(1500);
    a = await ler();
  }
  console.log(`  ficou: unidade "${a.unid}" fator ${a.fator}`);
  if (!ehCaixa(a.unid) || num(a.fator) !== ens.fator) return `ficou unidade "${a.unid}" com fator ${a.fator}`;
  return "";
}
function nomeChave(s) {
  let t = String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  t = t.replace(/^\s*\d{4,}\s*-\s*/, " "); // "0001000130 - SCHWEPPES..." → tira o código do fornecedor
  let vol = null;
  const mv = t.match(/(\d+(?:[.,]\d+)?)\s*(ml|m|l|lt|litro|litros)\b/);
  if (mv) { const n = parseFloat(mv[1].replace(",", ".")); vol = /^(l|lt|litro|litros)$/.test(mv[2]) && n < 20 ? Math.round(n * 1000) : Math.round(n); }
  t = t.replace(/\(.*?\)/g, " ").replace(/(\d+(?:[.,]\d+)?)\s*(ml|m|l|lt|litro|litros)\b/g, " ").replace(/\bc\/\s*\d+\b/g, " ");
  const fora = new Set(["lt", "lata", "latas", "cx", "caixa", "un", "und", "pet", "pct", "pack", "fardo", "fd", "gf", "garrafa", "long", "neck", "ln", "color", "c", "s", "g", "com", "sem", "de", "da", "do", "cerv", "cerveja", "refrig", "refrigerante", "ref", "des", "desc", "sleek", "pbr", "br", "ex", "one", "way"]);
  const pal = new Set(t.split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !fora.has(w) && !/^\d+$/.test(w)));
  // "sem acucar"/"zero"/"diet" mudam o produto: entram como palavra
  if (/\bsem\s+acucar\b/.test(t)) pal.add("semacucar");
  return { vol, pal };
}
async function acharProdutoPorNome(descNota) {
  const url = (env.SITE_URL || "").replace(/\/+$/, "");
  if (!_produtosLinx && (!url || !env.ROBO_TOKEN)) return { motivo: "sem SITE_URL/ROBO_TOKEN no passo do robô" };
  if (!_produtosLinx) {
    const r = await fetch(url + "/api/robo/linx-produtos", { headers: { "x-robo-token": env.ROBO_TOKEN } }).catch(() => ({ ok: false, json: async () => ({}) }));
    const j = await r.json().catch(() => ({}));
    _produtosLinx = r.ok && Array.isArray(j.itens) ? j.itens : [];
  }
  if (!_produtosLinx.length) return { motivo: "não consegui ler a lista de produtos do Linx (relatório Estoque → Posição)" };
  const a = nomeChave(descNota);
  if (!a.vol || !a.pal.size) return { motivo: "nome da nota sem tamanho (ml/L)" };
  const cands = [];
  for (const [cod, nome] of _produtosLinx) {
    if (!/^\d{4,14}$/.test(String(cod || ""))) continue;
    const b = nomeChave(nome);
    if (b.vol !== a.vol || !b.pal.size) continue;
    // todas as palavras do Linx estão na nota, e o que SOBRA na nota é só "enfeite" (orig, tradicional...): "zero", "limão" etc. mudam o produto
    const ENFEITE = new Set(["orig", "original", "trad", "tradicional", "pil", "classic", "classica"]);
    const sobra = [...a.pal].filter((w) => !b.pal.has(w) && !ENFEITE.has(w));
    if ([...b.pal].every((w) => a.pal.has(w)) && !sobra.length) cands.push({ cod: String(cod), nome, n: b.pal.size });
  }
  if (!cands.length) return { motivo: "nenhum produto parecido no Linx" };
  cands.sort((x, y) => y.n - x.n);
  if (cands.length > 1 && cands[0].n === cands[1].n) return { motivo: `mais de um parecido: ${cands.slice(0, 3).map((c) => c.nome).join(" / ")}` };
  return cands[0];
}
async function enviarCaixaAoSite(dados) {
  const url = (env.SITE_URL || "").replace(/\/+$/, "");
  if (!url || !env.ROBO_TOKEN) throw new Error("faltam SITE_URL e/ou ROBO_TOKEN nos segredos do GitHub");
  const r = await fetch(url + "/api/robo/linx", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-robo-token": env.ROBO_TOKEN },
    body: JSON.stringify(dados),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`o site respondeu ${r.status}: ${j.erro || ""}`);
  return j;
}
 
// avisa o site como foi cada etapa do robô (a tela do botão "Puxar do Linx" acompanha por aqui)
async function enviarStatusSite(etapa, ok, mensagem) {
  const url = (env.SITE_URL || "").replace(/\/+$/, "");
  if (!url || !env.ROBO_TOKEN) return;
  const dia = diaDoCaixa();
  await fetch(url + "/api/robo/status", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-robo-token": env.ROBO_TOKEN },
    body: JSON.stringify({ dia, etapa, ok, mensagem }),
  }).catch((e) => console.error("status:", e.message));
}

// MAPEAMENTO (só leitura) dos relatórios do Linx: abre o menu Relatórios, anota cada grupo e cada relatório que existe
// e guarda o código das telas. Não abre nenhum relatório, não gera nada e não altera nada no Linx.
async function textosDoMenu(nav) {
  const out = new Set();
  for (const fr of nav.page.frames()) {
    const t = await fr.evaluate(() => {
      const vis = (e) => e.offsetParent !== null;
      return [...document.querySelectorAll("a,li,span,div,td")].filter((e) => vis(e) && e.children.length === 0).map((e) => (e.innerText || "").trim()).filter((x) => x && x.length <= 50);
    }).catch(() => []);
    t.forEach((x) => out.add(x));
  }
  return out;
}
async function mapearRelatorios(nav, foto) {
  const res = { grupos: {}, avisos: [] };
  await abrirMenu(nav, "Relatórios", true);
  const antes = await textosDoMenu(nav);
  await clicarTexto(nav, "Relatórios");
  await esperar(1200);
  await foto("R1. Menu Relatórios aberto");
  await nav.salvarPaginas("r1-relatorios").catch(() => {});
  const depois = await textosDoMenu(nav);
  const novos = [...depois].filter((x) => !antes.has(x)).slice(0, 25);
  // o menu Relatórios tem: Auditoria, Comandas, Estoque, Financeiro, Fiscal, Raio-X, Tesouraria, Vendas.
  // Abre os que interessam ao caixa (Raio-X só abre propaganda, fica de fora).
  const grupos = ["Vendas", "Tesouraria", "Auditoria", "Comandas"];
  res.novosNoMenu = novos;
  res.gruposEncontrados = grupos;
  const vistos = new Set(depois);
  let n = 1;
  for (const g of grupos) {
    n++;
    try {
      await clicarTexto(nav, g, { tentativas: 4 });
      await esperar(1000);
      const t = await textosDoMenu(nav);
      res.grupos[g] = [...t].filter((x) => !vistos.has(x)).slice(0, 40);
      t.forEach((x) => vistos.add(x));
      await foto(`R${n}. Grupo ${g}`, JSON.stringify(res.grupos[g]));
      await nav.salvarPaginas("r" + n + "-" + g.replace(/\W+/g, "_").slice(0, 20)).catch(() => {});
    } catch (e) {
      res.avisos.push(`${g}: ${String(e.message || e).slice(0, 80)}`);
    }
  }
  // 2ª parte: abre cada relatório que pode listar as vendas uma a uma (por forma de pagamento) e guarda a tela
  // com os filtros (só abre; não preenche nem pesquisa nada)
  res.telas = {};
  const alvos = [
    ["Auditoria", "Documentos Dinâmico - Pagamento"],
    ["Auditoria", "Vendas por Documento Fiscal"],
    ["Auditoria", "Auditoria de Operações"],
    ["Tesouraria", "Movimentação de Turno de Pedidos - Dinâmico"],
    ["Vendas", "Realizadas"],
    ["Vendas", "por Operador"],
  ];
  for (const [g, nome] of alvos) {
    try {
      // o menu pode já estar aberto (clicar de novo em "Relatórios" ou no grupo fecharia): só clica no que não está à vista
      await abrirMenu(nav, "Relatórios", true);
      const nomeVisivel = async () => {
        for (const fr of nav.page.frames()) {
          const loc = fr.getByText(nome, { exact: false });
          const n = await loc.count().catch(() => 0);
          for (let k = 0; k < n; k++) if (await loc.nth(k).isVisible().catch(() => false)) return true;
        }
        return false;
      };
      if (!(await nomeVisivel())) {
        if (!(await clicarReal(nav, g, true))) {
          await clicarTexto(nav, "Relatórios", { tentativas: 4 });
          await esperar(900);
          await clicarTexto(nav, g, { tentativas: 6 });
        }
        await esperar(900);
      }
      if (!(await clicarReal(nav, nome, false))) await clicarTexto(nav, nome, { exato: false, tentativas: 6 });
      await esperar(5000);
      await fecharAvisos(nav).catch(() => {});
      const textos = [];
      for (const fr of nav.page.frames()) {
        const t = await fr.evaluate(() => (document.body ? document.body.innerText : "")).catch(() => "");
        if (t && t.length > 40) textos.push(t.replace(/[ \t]+/g, " ").slice(0, 2500));
      }
      res.telas[`${g} → ${nome}`] = textos;
      await foto(`R. ${g} → ${nome}`);
      await nav.salvarPaginas("t-" + nome.replace(/\W+/g, "_").slice(0, 25)).catch(() => {});
    } catch (e) {
      res.avisos.push(`${g} → ${nome}: ${String(e.message || e).slice(0, 80)}`);
    }
  }
  return res;
}

export async function lerManifestacao() {
  const passos = [];
  if (!env.LINX_USUARIO || !env.LINX_SENHA) throw new Error("faltam os segredos LINX_USUARIO e/ou LINX_SENHA");
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    locale: "pt-BR",
    timezoneId: "America/Fortaleza",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    ignoreHTTPSErrors: true,
  });
  const guardados = await ligarCache(context); // v50: tela de login do Linx guardada em disco
  const page = await context.newPage();
  const nav = new Navegador(context, page);
  const foto = async (nome, info) => {
    nav.passo = nome;
    if (ENSAIO) console.log(`  [${((Date.now() - T_INICIO) / 1000).toFixed(1)} s] ${String(nome).slice(0, 90)}`);
    const pular = CAIXA_RAPIDO && !/^0|erro|n[ãa]o |login/i.test(String(nome));
    passos.push({ nome, info, img: pular ? "" : await nav.foto().catch(() => "") });
  };
  let notas = [];
  let lancadas = null, erroLancadas = "", mapa = null, lanc = null, auto = null, pendentes = null, caixa = null, estoque = null, compras = null;
  try {
    // 1) login
    const r0 = await nav.ir(LINX_URL);
    await foto(`0. Abrindo ${LINX_URL}`, JSON.stringify({ erroNavegador: r0.erro, ...(await nav.estado()) }, null, 1));
    if (r0.erro) throw new Error("não consegui abrir o Linx: " + r0.erro);
    let temLogin = false, voltas = 0, cliques = 0;
    for (let i = 0; i < 180 && !temLogin; i++) {
      temLogin = await nav.janelaComSenha();
      if (temLogin) break;
      // às vezes a tela de login (que vem de front.linxemporio.com.br) não carrega: recomeça pela entrada do Linx
      // v50: com arquivo ainda baixando NÃO recomeça (recomeçar jogava o download fora e dobrava a espera)
      if ((i === 60 && !guardados.baixando) || i === 120) {
        await foto(`0a. Login não carregou em ${i / 2} s – tentando de novo`);
        for (const p of context.pages().slice(1)) await p.close().catch(() => {});
        nav.page = context.pages()[0];
        await nav.ir(LINX_BASE + "index.htm");
        await esperar(2000);
        continue;
      }
      const url = nav.page.isClosed() ? "" : nav.page.url();
      if (/index_erro/i.test(url) && voltas < 3) {
        // "Este site não foi aberto da maneira correta" → faz o que o botão "Clique aqui para iniciar" faz
        voltas++;
        await foto(`0a. Linx pediu "Clique aqui para iniciar" (tentativa ${voltas})`, url);
        const clicou = await nav.js(`(()=>{const e=document.getElementById('divImage')||ACHAR('Clique aqui para iniciar',false,'');return e?CLICAR(e):false})()`).catch(() => false);
        if (!clicou) await nav.ir(LINX_BASE + "index.htm");
        await esperar(2000);
        continue;
      }
      // página de entrada que pede um clique para abrir o sistema
      if (i === 16 && cliques < 1) {
        cliques++;
        await nav.js(`(()=>{const e=ACHAR('Clique aqui',false,'a,div,span,button,input,td')||ACHAR('Acessar',false,'a,div,span,button,input')||ACHAR('Entrar',false,'a,div,span,button,input');return e?CLICAR(e):false})()`).catch(() => false);
      }
      await esperar(500);
    }
    console.log(`  tela de login: ${temLogin ? "abriu" : "não abriu"} em ${((Date.now() - T_INICIO) / 1000).toFixed(1)} s · guardados ${guardados.doDisco} · baixados ${guardados.baixados} · falhas ${guardados.falhas}`);
    if (!temLogin) {
      const janelas = await nav.salvarPaginas("login");
      await foto("0b. Tela depois de esperar 90 s", JSON.stringify({ ...(await nav.estado()), janelas, abertas: context.pages().map((p) => (p.isClosed() ? "fechada" : p.url())) }, null, 1));
      passos.push({ nome: "Rede e console na hora do erro", info: JSON.stringify({ requisicoesQueFalharam: nav.rede, errosDoConsole: nav.erros }, null, 1), img: "" });
      // v47: o repositório é público e não guarda mais o diagnóstico: o essencial vai para o log (só o site e o erro, sem dados)
      const est = await nav.estado();
      const semQuery = (u) => String(u || "").split("?")[0].slice(0, 120);
      console.log("Login do Linx – página:", semQuery(est.url), "· título:", est.titulo || "(sem)");
      console.log("Login do Linx – quadros:", nav.page.isClosed() ? "(janela fechada)" : nav.page.frames().map((f) => semQuery(f.url())).join(" | "));
      console.log("Login do Linx – não carregou:", nav.rede.slice(0, 8).map(semQuery).join(" | ") || "(nenhuma falha de rede)");
      throw new Error("a tela de login do Linx não abriu");
    }
    await foto("0c. Tela de login do Linx", JSON.stringify(await nav.estado(), null, 1));
    // a tela de login do Linx é um aplicativo moderno (React) dentro de um quadro: só aceita digitação de verdade
    const frLogin = await senhaNaTela(nav);
    if (!frLogin) throw new Error("não achei os campos Usuário e Senha");
    const campoUsu = frLogin.locator("input#email, input[name=email], input[type=text], input[type=email], input:not([type])").first();
    const campoSenha = frLogin.locator("input[type=password]").first();
    const okU = await digitar(campoUsu, env.LINX_USUARIO);
    const okS = await digitar(campoSenha, env.LINX_SENHA);
    await foto("1. Tela de login preenchida", JSON.stringify({ usuarioDigitado: okU, senhaDigitada: okS }));
    if (!okU || !okS) throw new Error("não consegui digitar usuário/senha no Linx (veja o passo 1)");
    const botao = frLogin.locator("button[type=submit], button, input[type=submit]").filter({ hasText: /conectar/i }).first();
    if (await botao.count().catch(() => 0)) await botao.click({ timeout: 5000 });
    else await clicarTexto(nav, "CONECTAR", { tentativas: 4 }).catch(() => campoSenha.press("Enter"));
    // espera sair da tela de login (ou aparecer a escolha da empresa)
    let saiu = false;
    for (let i = 0; i < 60 && !saiu; i++) {
      await esperar(500);
      saiu = !(await senhaNaTela(nav)) || (await nav.js(`TEM('Selecione a empresa')`).catch(() => false));
    }
    if (!saiu) {
      const msg = await frLogin.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 300)).catch(() => "");
      await foto("1b. Continuou na tela de login", msg);
      throw new Error("o Linx não aceitou o login. Mensagem na tela: " + (nav.alertas.join(" | ") || msg));
    }
    // 2) escolher a empresa
    if (await esperarTexto(nav, "Selecione a empresa", 30)) {
      await foto("2. Escolha da empresa");
      await clicarTexto(nav, env.LINX_EMPRESA || "GO BEER", { exato: false, sel: "td,div,span" });
      await esperar(600);
      await clicarTexto(nav, "CONFIRMAR");
    } else if (nav.alertas.some((a) => /senha|usu[aá]rio|inv[aá]lid/i.test(a)) || (await nav.js(`TEM('USUÁRIO OU SENHA')||TEM('INVÁLID')`).catch(() => false))) {
      throw new Error("o Linx recusou o usuário/senha: " + nav.alertas.join(" | "));
    }
    await esperar(4000);
    await foto("3. Depois do login");
    if (await fecharAvisos(nav)) await foto("3b. Fechei um comunicado do Linx");
 
    // nos modos de lançamento a Manifestação não é necessária (a fila vem das fotos e da lista "NF-e importar");
    // pular economiza tempo e evita parar quando a tela de Manifestação está lenta
    const pularManifestacao = ["lancar", "auto", "mapear", "caixa", "mapear_caixa", "estoque", "compras"].includes((env.MODO || "").trim());
    if (pularManifestacao) await foto("4. Modo de lançamento: pulo a Manifestação e vou direto às Notas Fiscais");
    else {
    // 3) abrir NF-e → Manifestação → Manifestação dest. NF-e
    if (!(await nav.js(`NA_MAN()`).catch(() => false))) {
      if (!(await abrirMenu(nav, "NF-e"))) await foto("4. Menu não abriu");
      await foto("4. Menu aberto");
      await clicarTexto(nav, "NF-e");
      await esperar(900);
      await foto("4b. Menu NF-e aberto");
      // o item do menu é "Manifestação dest. NF-e" (link /nf-e/manifestacao/)
      await fecharAvisos(nav);
      let abriu = await clicarReal(nav, "Manifestação dest. NF-e", false);
      if (!abriu) {
        for (const fr of nav.page.frames()) {
          const a = fr.locator('a[href*="manifestacao"]').first();
          if ((await a.count().catch(() => 0)) && (await a.isVisible().catch(() => false))) {
            await a.click({ timeout: 4000 }).catch(() => {});
            abriu = true;
            break;
          }
        }
      }
      if (!abriu) abriu = await nav.js(`CLICAR(ACHAR('Manifestação dest',false,''))`).catch(() => false);
      if (!abriu) throw new Error('não achei no menu o item "Manifestação dest. NF-e"');
    }
    let naTela = false;
    for (let i = 0; i < 60 && !naTela; i++) {
      await esperar(500);
      naTela = await nav.js(`NA_MAN()`).catch(() => false);
    }
    await esperar(2500);
    if (!naTela && (await fecharAvisos(nav))) {
      await clicarReal(nav, "Manifestação dest. NF-e", false).catch(() => {});
      for (let i = 0; i < 60 && !naTela; i++) { await esperar(500); naTela = await nav.js(`NA_MAN()`).catch(() => false); }
    }
    if (!naTela) throw new Error("cliquei em Manifestação dest. NF-e mas a tela não abriu");
    await foto("5. Tela de Manifestação aberta");
 
    // 4) período
    const dias = Math.max(1, Math.min(90, parseInt(env.DIAS || "30", 10) || 30));
    const de = br(hojeFortaleza(-dias));
    const ate = br(hojeFortaleza(0));
    let n = 0;
    for (const fr of nav.page.frames()) {
      const idx = await fr.evaluate(() => {
        if (!document.body || !(/\/nf-e\/manifestacao/i.test(location.href) || /Manifesta[çc][ãa]o do Destinat[áa]rio|Chave de acesso/i.test(document.body.innerText))) return null;
        return [...document.querySelectorAll("input")].map((i, k) => (i.offsetParent && /^\d{2}\/\d{2}\/\d{4}$/.test(i.value) ? k : -1)).filter((k) => k >= 0);
      }).catch(() => null);
      if (!idx || idx.length < 2) continue;
      n = idx.length;
      for (const [k, valor] of [[idx[0], de], [idx[1], ate]]) {
        const campo = fr.locator("input").nth(k);
        await campo.fill(valor).catch(() => {});
        if ((await campo.inputValue().catch(() => "")) !== valor) {
          // campo com máscara: apaga e digita só os números
          await campo.click({ clickCount: 3 }).catch(() => {});
          await campo.press("Control+A").catch(() => {});
          await campo.press("Backspace").catch(() => {});
          await campo.pressSequentially(valor.replace(/\D/g, ""), { delay: 40 }).catch(() => {});
        }
        await campo.press("Tab").catch(() => {});
      }
      break;
    }
    await foto(`6. Período ${de} a ${ate} (${n} campos de data)`);
 
    // 5) OK e esperar a lista
    let pesquisou = false;
    for (const b of ["OK", "PESQUISAR", "BUSCAR", "FILTRAR", "CONSULTAR"]) {
      if (await clicarTexto(nav, b, { tentativas: b === "OK" ? 6 : 2 }).then(() => true, () => false)) {
        pesquisou = true;
        break;
      }
    }
    if (!pesquisou) await foto("6b. Não achei o botão de pesquisar; vou ler o que já está na tela");
    for (let i = 0; i < 40; i++) {
      await esperar(750);
      const q = await nav.js(`((MAN()||document).body.innerText.match(/\\b\\d{44}\\b/g)||[]).length`).catch(() => 0);
      if (q > 0) break;
    }
    await esperar(800);
    await foto("7. Lista de notas");
 
    // 6) ler a tabela
    notas = await nav.js(`(()=>{const d=MAN();if(!d)return null;const out=[];
      const linhas=new Set([...d.querySelectorAll('tr,[role=row]')]);
      // telas novas podem usar grade de <div>: acha a linha a partir de cada chave de 44 dígitos
      for(const el of d.querySelectorAll('td,div,span,a')){if(el.children.length)continue;if(!/^\\d{44}$/.test((el.innerText||'').trim()))continue;
        let r=el;for(let k=0;k<8&&r.parentElement;k++){r=r.parentElement;if(/\\d{2}\\/\\d{2}\\/\\d{4}/.test(r.innerText)&&r.children.length>=5)break;} linhas.add(r);}
      for(const tr of linhas){const tds=[...tr.children].filter(e=>e.tagName!=='SCRIPT'); if(tds.length<5)continue;
        const txt=tds.map(td=>(td.innerText||'').replace(/\\s+/g,' ').trim());
        const ic=txt.findIndex(t=>/^\\d{44}$/.test(t)); if(ic<0)continue;
        const idt=txt.findIndex((t,k)=>k>ic&&/^\\d{2}\\/\\d{2}\\/\\d{4}/.test(t));
        const ult=tds[tds.length-1];
        const tit=[...tr.querySelectorAll('[title],img[alt]')].map(e=>e.getAttribute('title')||e.getAttribute('alt')).filter(t=>/produto/i.test(t)).join(' ');
        out.push({chave:txt[ic],cnpj:txt[ic+1]||'',fornecedor:txt[ic+2]||'',emissao:idt>=0?txt[idt].slice(0,10):'',sefaz:idt>=0?(txt[idt+1]||''):'',
          manifesto:txt.find(t=>/Manifesta|Ciência|Confirmada|Desconhecida|Não Realizada/i.test(t))||'',produto:tit});}
      const vistos=new Set();const r=out.filter(n=>!vistos.has(n.chave)&&vistos.add(n.chave));return r.length?r:null;})()`) || [];
    // trava de segurança: se a tela tem chaves de nota mas a leitura deu zero, para com erro (nunca grava lista vazia)
    if (!notas.length) {
      const q = await nav.js(`(()=>{let m=0;for(const d of D()){const k=(d.body?d.body.innerText:'').match(/\\b\\d{44}\\b/g);if(k)m+=k.length;}return m;})()`).catch(() => 0);
      if (q > 0) throw new Error(`a lista mostra ${q} chave(s) de nota, mas não consegui ler as linhas`);
    }
    }
    // no diagnóstico, guarda o código da tela de Manifestação para conferência
    if ((env.MODO || "").trim() === "diagnostico") await nav.salvarPaginas("manifestacao").catch(() => {});
 
    if ((env.MODO || "").trim() === "auto") {
      // lançamento automático das notas da fila.json (chegaram pela foto do grupo, estão no Linx e não foram lançadas)
      auto = { resultados: [], esperando: [] };
      let fila = [];
      let verificar = [];
      try {
        const f = JSON.parse(fs.readFileSync("fila.json", "utf8"));
        fila = f.fila || [];
        verificar = f.verificar || [];
        auto.esperando = f.esperando_linx || [];
        auto.fotos = f.fotos || null;
      } catch (e) {
        auto.erro = "não achei a fila.json (a leitura das fotos do grupo falhou)";
      }
      // diagnóstico: o que a fila.json tem ANTES de qualquer filtro (pra ver o que as fotos do grupo realmente acharam)
      await foto("A0. fila.json bruta (antes de filtrar)", JSON.stringify({ fila, verificar, esperando: auto.esperando }).slice(0, 8000)).catch(() => {});
      const gravar = (env.GRAVAR || "").trim() === "sim";
      // v46j: antes de abrir as notas, garante a lista de produtos do Linx (para associar pelo nome)
      if (fila.length) await carregarProdutosLinx(nav, foto).catch((eP) => console.log("  produtos do Linx: falhou –", String(eP && eP.message ? eP.message : eP)));
      let pend = null;
      try {
        pend = await lerPendentesImportar(nav, foto);
      } catch (e7) {
        auto.erro = "não consegui ler a lista NF-e importar: " + String(e7 && e7.message ? e7.message : e7);
      }
      if (pend) {
        const naFoto = new Set([...fila, ...(auto.esperando || [])].map((x) => String(parseInt(x.numero, 10))));
        auto.semFoto = pend.filter((p) => !naFoto.has(p.numero));
        const nums = new Set(pend.map((p) => p.numero));
        // nota que não aparece em "NF-e importar" pode só estar atrasada pra manifestar: confere de
        // verdade se já foi lançada antes de descartar da fila (antes assumia "já lançada" sem checar,
        // e sumia com notas pendentes de verdade sempre que a tela demorava a mostrar a nota)
        auto.jaLancadas = 0;
        const filaChecada = [];
        for (const x of fila) {
          const numX = String(parseInt(x.numero, 10));
          if (nums.has(numX) || x.xml) { filaChecada.push(x); continue; }
          const ja = await lerLancadas(nav, foto, x.numero).catch(() => null);
          const achou = jaFoiLancada(ja, x);
          if (achou) { auto.jaLancadas++; (auto.conferidasLista = auto.conferidasLista || []).push({ numero: x.numero, fornecedor: x.fornecedor, entrada: achou.entrada, chave: x.chave || "" }); continue; }
          filaChecada.push(x); // não achou em "NF-e importar" nem lançada: mantém na fila
        }
        fila = filaChecada;
      } else fila = [];
      // notas com foto que estão na Manifestação, mas fora da fila do Linx: já lançadas, ou o Linx só tem o resumo
      auto.conferidas = 0;
      // a fila.json traz "verificar" da mais antiga pra mais nova; conferir sempre as 15 mais antigas faz uma
      // nota antiga "zumbi" (presa há semanas, sem nunca ganhar XML) tomar o lugar de nota nova de verdade –
      // por isso aqui a ordem é invertida: as mais recentes primeiro, dentro do limite de 15 por rodada.
      for (const v of [...verificar].reverse().slice(0, 15)) {
        const ja = await lerLancadas(nav, foto, v.numero).catch(() => null);
        const achou = jaFoiLancada(ja, v);
        if (achou) { auto.conferidas++; (auto.conferidasLista = auto.conferidasLista || []).push({ numero: v.numero, fornecedor: v.fornecedor, entrada: achou.entrada, chave: v.chave || "" }); continue; }
        if (!fila.some((x) => x.numero === v.numero)) fila.push(v);
      }
      // notas que chegaram pela foto mas ainda não têm Ciência da Operação feita (fila.json: esperando_linx):
      // sem isso elas ficavam paradas pra sempre, nunca viravam fila nem tentavam lançar. Com CIENCIA_AUTO=sim,
      // o lancarNota mais abaixo faz a Ciência, pede o XML à SEFAZ e lança sozinho (ver cienciaPelaManifestacao).
      // v47: chaves que o passo "Ler o Linx" desta mesma rodada viu na Manifestação
      let naManifestacao = null;
      try { naManifestacao = new Set((JSON.parse(fs.readFileSync("linx.json", "utf8")).manifesto || []).map((n) => n.chave)); } catch (eL) { /* sem o arquivo: procura uma a uma, como antes */ }
      const naFilaLinx = new Set((pend || []).map((p) => p.numero));
      for (const v of [...(auto.esperando || [])].reverse().slice(0, 8)) {
        if (fila.some((x) => x.numero === v.numero)) continue;
        const ja = await lerLancadas(nav, foto, v.numero).catch(() => null);
        const achou = jaFoiLancada(ja, v);
        if (achou) { auto.conferidas++; (auto.conferidasLista = auto.conferidasLista || []).push({ numero: v.numero, fornecedor: v.fornecedor, entrada: achou.entrada, chave: v.chave || "" }); continue; }
        // v47: sem XML, fora da Manifestação e fora da "NF-e importar", não há o que abrir no Linx: responde na hora
        // (antes o robô abria as telas mesmo assim, ~2 min por nota)
        const semXml = !v.xml && !fs.existsSync(path.join("xml_grupo", String(v.chave || "") + ".xml"));
        if (pend && naManifestacao && naManifestacao.size && v.chave && semXml && !naManifestacao.has(v.chave) && !naFilaLinx.has(String(parseInt(v.numero, 10)))) {
          auto.resultados.push({ nota: v.numero, chave: v.chave, fornecedor: v.fornecedor, chegou: v.data, etapa: "nota não está no Linx", avisos: [], itens: [],
            travas: [`O XML da nota ${v.numero} ainda não chegou (nem pela SEFAZ nem pelo Linx). Tento de novo na próxima rodada.`] });
          contarNota(auto, Date.now());
          continue;
        }
        fila.push(v);
      }
      let lancadasAgora = 0;
      // v47: primeiro as notas que já têm o XML (dão para lançar agora); as que dependem da SEFAZ ficam para o fim
      const prontas = new Set((pend || []).map((p) => p.numero));
      const temXml = (x) => !!x.xml || prontas.has(String(parseInt(x.numero, 10))) || fs.existsSync(path.join("xml_grupo", String(x.chave || "") + ".xml"));
      fila = [...fila.filter(temXml), ...fila.filter((x) => !temXml(x))];
      console.log(`Notas para lançar: ${fila.length} (${fila.filter(temXml).length} com XML, ${fila.filter((x) => !temXml(x)).length} sem XML)`);
      for (const item of fila) {
        if (lancadasAgora >= 8) break;
        let r1;
        const iniNota = Date.now();
        try {
          // proteção contra lançar duas vezes: se já existe nota lançada com esse número, não lança
          const conf = await conferirAntesDeLancar(nav, foto, item);
          if (!conf.pode) {
            auto.resultados.push({ nota: item.numero, chave: item.chave || "", fornecedor: item.fornecedor, chegou: item.data, etapa: conf.etapa, travas: [conf.trava] });
            contarNota(auto, iniNota);
            continue;
          }
          r1 = await lancarNota(nav, foto, item.numero, gravar, item.data, item.chave);
        } catch (e5) {
          r1 = { nota: item.numero, erro: String(e5 && e5.message ? e5.message : e5) };
          await nav.salvarPaginas("auto-erro-" + item.numero).catch(() => {});
          await foto("ERRO na nota " + item.numero + ": " + r1.erro).catch(() => {});
          // tenta sair de qualquer janela aberta sem gravar
          const frx = await frameNF(nav);
          if (frx) {
            await frx.evaluate(() => { const b = document.getElementById("btn_CancelarImportacao"); if (b && b.offsetParent) b.click(); }).catch(() => {});
            await frx.evaluate(() => { const b = document.getElementById("dToolbar_lnkCancela"); if (b) b.click(); }).catch(() => {});
          }
        }
        r1.fornecedor = item.fornecedor;
        r1.chegou = item.data;
        r1.chave = item.chave || "";
        if (item.por_texto) (r1.avisos = r1.avisos || []).push("A chegada desta nota foi avisada por mensagem de texto no grupo (sem foto) – confira.");
        if (item.por_ocr) (r1.avisos = r1.avisos || []).push("Achei esta nota por uma foto sem código de barras legível (li o número da nota no texto da foto) – confira se é a nota certa.");
        if ((r1.precos || []).length) aprenderPrecos(r1.precos);
        auto.resultados.push(r1);
        contarNota(auto, iniNota);
        if (r1.etapa === "salvar clicado" || /ensaio/.test(r1.etapa || "")) lancadasAgora++;
      }
      // conferência das gravadas: uma leitura da fila "NF-e importar" para todas; quem não saiu da fila é procurado pelo número
      const salvas = auto.resultados.filter((x) => x.etapa === "salvar clicado");
      if (salvas.length) {
        let filaDepois = null;
        try { filaDepois = new Set((await lerPendentesImportar(nav, foto)).map((p) => p.numero)); } catch (e8) { /* procura pelo número */ }
        for (const x of salvas) {
          const n = String(parseInt(x.nota, 10));
          if (filaDepois && !filaDepois.has(n)) { x.conferencia = { saiuDaFila: true }; x.gravada = true; continue; }
          x.conferencia = await confirmarGravacao(nav, foto, x.nota).catch((e) => ({ erro: String(e.message || e) }));
          x.gravada = !!x.conferencia.gravada;
        }
      }
    }
    // resultado de cada nota desta rodada, para o fotos.py contar ao site ("Lançar nota fiscal") o que aconteceu
    // auto.json: resultado de cada nota + as que o robô conferiu que JÁ estavam lançadas (o fotos.py guarda essas
    // na memória dados/ja_lancadas.json e elas não voltam mais para a fila nem para a conferência)
    if (auto) { try { fs.writeFileSync("auto.json", JSON.stringify([...(auto.resultados || []).map((x) => ({ nota: x.nota, chave: x.chave || "", etapa: x.etapa, gravada: !!x.gravada, travas: x.travas || [], erro: x.erro || "", chegou: x.chegou || "", fornecedor: x.fornecedor || "", itens: x.gravada ? (x.itens || []).map((i) => ({ n: i.k, nome: String(i.prodDsc || i.desc || "").slice(0, 160), nota: String(i.desc || "").slice(0, 160), ean: /^\d{8,14}$/.test(String(i.codigo || "")) ? String(i.codigo) : "", qtd: [i.qtd, i.unidNome].filter(Boolean).join(" ") })) : [] })), ...(auto.conferidasLista || []).map((x) => ({ nota: x.numero, chave: x.chave || "", etapa: "já lançada", gravada: false, travas: [], erro: "" }))])); } catch (eA) { console.error("auto.json:", eA.message); } }
    if ((env.MODO || "").trim() === "lancar") {
      const agora = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
      const dataEnt = (env.DATA_ENTRADA || "").trim() || `${agora.slice(8, 10)}/${agora.slice(5, 7)}/${agora.slice(0, 4)} ${agora.slice(11, 16)}`;
      try {
        // v49: o lançamento de uma nota só, à mão no GitHub, também passa pela trava de nota repetida
        const chaveL = (env.CHAVE || "").replace(/\D/g, "");
        const confL = await conferirAntesDeLancar(nav, foto, { numero: (env.NOTA || "").trim(), chave: chaveL, serie: chaveL.length === 44 ? chaveL.slice(22, 25) : "", fornecedor: "" });
        lanc = confL.pode
          ? await lancarNota(nav, foto, (env.NOTA || "").trim(), (env.GRAVAR || "").trim() === "sim", dataEnt, chaveL)
          : { nota: (env.NOTA || "").trim(), etapa: confL.etapa, gravada: false, travas: [confL.trava], avisos: [], itens: [] };
        if (lanc.etapa === "salvar clicado") {
          lanc.conferencia = await confirmarGravacao(nav, foto, lanc.nota).catch((e) => ({ erro: String(e.message || e) }));
          lanc.gravada = !!lanc.conferencia.gravada;
        }
      } catch (e4) {
        lanc = { nota: env.NOTA, erro: String(e4 && e4.message ? e4.message : e4) };
        await nav.salvarPaginas("lancar-erro").catch(() => {});
        await foto("ERRO ao lançar: " + lanc.erro).catch(() => {});
      }
    }
    if ((env.MODO || "").trim() === "caixa") {
      caixa = await lerCaixaLinx(nav, foto);
    }
    if ((env.MODO || "").trim() === "estoque") {
      const { lerEstoqueLinx } = await import("./estoque.mjs");
      estoque = await lerEstoqueLinx(nav, foto, { abrirMenu, clicarTexto, fecharAvisos });
    }
    if ((env.MODO || "").trim() === "compras") {
      const { lerEstoqueLinx } = await import("./estoque.mjs");
      const { lerVendasLinx } = await import("./vendas.mjs");
      const aj = { abrirMenu, clicarTexto, fecharAvisos };
      const vendas = await lerVendasLinx(nav, foto, aj, planoCompras.ler);
      compras = { vendas, estoque: await lerEstoqueLinx(nav, foto, aj) };
    }
    if ((env.MODO || "").trim() === "mapear_caixa") {
      try {
        mapa = await mapearRelatorios(nav, foto);
      } catch (e3) {
        mapa = { erro: String(e3 && e3.message ? e3.message : e3) };
        await nav.salvarPaginas("mapear-caixa-erro").catch(() => {});
        await foto("ERRO ao mapear relatórios: " + mapa.erro).catch(() => {});
      }
    }
    if ((env.MODO || "").trim() === "mapear_xml") {
      await nav.salvarPaginas("manifestacao").catch(() => {});
      try {
        mapa = await mapearXml(nav, foto);
      } catch (e3) {
        mapa = { erro: String(e3 && e3.message ? e3.message : e3) };
        await nav.salvarPaginas("mapear-xml-erro").catch(() => {});
        await foto("ERRO ao mapear XML: " + mapa.erro).catch(() => {});
      }
    }
    if ((env.MODO || "").trim() === "mapear") {
      try {
        mapa = await mapearLancamento(nav, foto);
      } catch (e3) {
        mapa = { erro: String(e3 && e3.message ? e3.message : e3) };
        await nav.salvarPaginas("mapear-erro").catch(() => {});
        await foto("ERRO ao mapear: " + mapa.erro).catch(() => {});
      }
    }
 
    // 7) (modos status e diagnostico) ler as notas de entrada já lançadas em Operações → Fiscal → Notas Fiscais
    if ((env.MODO || "").trim() === "status") {
      try {
        pendentes = await lerPendentesImportar(nav, foto);
      } catch (e6) {
        erroLancadas = "não consegui ler a lista NF-e importar: " + String(e6 && e6.message ? e6.message : e6);
      }
    }
    if (["status", "diagnostico"].includes((env.MODO || "").trim())) {
      try {
        lancadas = await lerLancadas(nav, foto);
      } catch (e2) {
        erroLancadas = String(e2 && e2.message ? e2.message : e2);
        await nav.salvarPaginas("lancadas-erro").catch(() => {});
        await foto("ERRO ao ler as notas lançadas: " + erroLancadas).catch(() => {});
      }
    }
  } catch (e) {
    const janelas = await nav.salvarPaginas("erro").catch(() => []);
    passos.push({ nome: "Janelas abertas no momento do erro", info: JSON.stringify(janelas, null, 1), img: "" });
    await foto("ERRO: " + (e && e.message ? e.message : e)).catch(() => {});
    e.passos = passos;
    throw e;
  } finally {
    if (nav.alertas.length) passos.push({ nome: "Alertas do Linx: " + nav.alertas.join(" | "), img: "" });
    await browser.close().catch(() => {});
  }
  return { notas, passos, lancadas, erroLancadas, mapa, lanc, auto, pendentes, caixa, estoque, compras };
}
 
// ---------- mensagens ----------
function numeroDaNota(chave) {
  // chave: cUF(2) AAMM(4) CNPJ(14) mod(2) série(3) nNF(9) ...
  const serie = String(parseInt(chave.slice(22, 25), 10));
  const n = String(parseInt(chave.slice(25, 34), 10));
  return { numero: n.replace(/\B(?=(\d{3})+(?!\d))/g, "."), serie };
}
 
function montarMensagem(novas) {
  const l = [novas.length === 1 ? "📦 *Nota fiscal nova no Linx*" : `📦 *${novas.length} notas fiscais novas no Linx*`, ""];
  for (const n of novas) {
    const { numero, serie } = numeroDaNota(n.chave);
    l.push(`• *${n.fornecedor}*`);
    const em = n.emissao || `${n.chave.slice(4, 6)}/20${n.chave.slice(2, 4)}`;
    l.push(`  Nota nº ${numero} (série ${serie}) · emitida em ${em}`);
  }
  l.push("");
  l.push("⏳ Lançar no Linx só depois que a mercadoria chegar e for conferida.");
  return l.join("\n");
}
 
// ---------- página de diagnóstico ----------
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function paginaDiagnostico(r, erro) {
  const linhas = (r?.notas || [])
    .map((n) => {
      const { numero } = numeroDaNota(n.chave);
      return `<tr><td>${esc(n.emissao)}</td><td>${esc(n.fornecedor)}</td><td>${esc(numero)}</td><td>${esc(n.sefaz)}</td><td>${esc(n.manifesto)}</td><td>${esc(n.produto)}</td></tr>`;
    })
    .join("");
  const fotos = (r?.passos || [])
    .map((p) => `<h3>${esc(p.nome)}</h3>${p.info ? `<pre>${esc(p.info)}</pre>` : ""}${p.img ? `<img src="data:image/jpeg;base64,${p.img}">` : ""}`)
    .join("");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Robô de notas · diagnóstico</title>
<style>body{font:15px system-ui;margin:16px;max-width:1100px}img{max-width:100%;border:1px solid #ccc}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:4px 6px;text-align:left}pre{white-space:pre-wrap;background:#f4f4f4;padding:10px}.erro{color:#b00;font-weight:600}</style>
<h1>Robô de notas · diagnóstico</h1>
${erro ? `<p class="erro">Erro: ${esc(erro)}</p>` : `<p>Li <b>${r.notas.length}</b> nota(s). Novas desde a última rodada: <b>${r.novas.length}</b>${r.primeiraVez ? " (o robô ainda não rodou valendo)" : ""}.</p>`}
${r?.texto ? `<h2>Mensagem que iria para o grupo</h2><pre>${esc(r.texto)}</pre>` : ""}
${linhas ? `<h2>Notas lidas</h2><table><tr><th>Emissão</th><th>Fornecedor</th><th>Nº</th><th>SEFAZ</th><th>Manifesto</th><th>Produto</th></tr>${linhas}</table>` : ""}
${r?.lancadas ? `<h2>Notas de entrada já lançadas (${esc(r.lancadas.de)} a ${esc(r.lancadas.ate)}): ${r.lancadas.lista.length}</h2><table><tr><th>Nº</th><th>Série</th><th>Fornecedor</th><th>Emissão</th><th>Entrada</th><th>Valor</th></tr>${r.lancadas.lista.map((l) => `<tr><td>${esc(l.numero)}</td><td>${esc(l.serie)}</td><td>${esc(l.remetente)}</td><td>${esc(l.emissao)}</td><td>${esc(l.entrada)}</td><td>${esc(l.valor)}</td></tr>`).join("")}</table>` : ""}
${r?.erroLancadas ? `<p class="erro">Notas lançadas: ${esc(r.erroLancadas)}</p>` : ""}
<h2>Passo a passo</h2>${fotos}`;
}
 
 
function salvarDiagnostico(r, erro) {
  fs.mkdirSync(PASTA, { recursive: true });
  // nunca grava a senha: a tela de login mostra só bolinhas
  fs.writeFileSync(`${PASTA}/diagnostico.html`, paginaDiagnostico(r, erro));
}
 
// ===== tabela de preço e mark-up de cada produto (aprendida da janela "Atualizar informações dos produtos" do Linx) =====
const ARQ_PRECOS = path.join("dados", "precos.json");
const chaveProd = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
function lerTabelaPrecos() { try { return JSON.parse(fs.readFileSync(ARQ_PRECOS, "utf8")); } catch { return {}; } }
function salvarTabelaPrecos(t) { try { fs.mkdirSync("dados", { recursive: true }); fs.writeFileSync(ARQ_PRECOS, JSON.stringify(t, null, 1)); } catch (e) { console.error("precos.json:", e.message); } }
// ponto de partida: preços e mark-ups vistos no Linx em 30/11/2026 (a cada nota gravada o robô atualiza sozinho)
const SEMENTE_PRECOS = {
  "BEATS RED MIX LONG NECK 269ML": [9.84, 35], "BEATS RED MIX 269ML": [7.41, 35], "BUDWEISER 350ML": [4.91, 25],
  "CERV MICHELOB ULTRA 330ML": [7.32, 25], "PEPSI 350ML": [3.58, 30], "GUARANA ANTARCTICA 2L": [10.87, 30], "PEPSI BLACK 2L": [10.0, 30],
  "REFRIGERANTE FYS LIMAO LATA 350ML": [2.89, 50], "HEINEKEN 350ML": [6.41, 25],
};
const TAB_PRECOS = (() => {
  const t = lerTabelaPrecos();
  for (const [k, [preco, mk]] of Object.entries(SEMENTE_PRECOS)) if (!t[k]) t[k] = { preco, mk, data: "30/11/2026" };
  return t;
})();
function aprenderPrecos(precos) {
  const hoje = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  for (const p of precos || []) {
    const k = chaveProd(p.produto);
    const preco = num(p.atual), mk = num(p.mkAtual);
    if (k && preco > 0) TAB_PRECOS[k] = { preco, mk: mk > 0 ? mk : (TAB_PRECOS[k] || {}).mk, data: hoje };
  }
}
// custo de cada unidade (com desconto, ST e frete rateados pelo total da nota) e preço pelo mark-up do Linx: custo × (1 + MK)
function estimarPrecos(res) {
  const itens = res.itens || [];
  // valor de cada item como o Linx calcula: total − desconto + ICMS-ST + FCP-ST + IPI + frete/seguro/outros rateados
  const valorItem = (it) => num(it.total) - num(it.desconto) + num(it.st) + num(it.fcpst) + num(it.ipi) + num(it.frete) + num(it.seguro) + num(it.outros);
  const soma = itens.reduce((a, it) => a + valorItem(it), 0);
  const totNota = num(res.totalXml) || soma;
  // se sobrar diferença para o total da nota (algo que não veio por item), rateia proporcionalmente
  const ajuste = soma > 0 && Math.abs(totNota - soma) > 0.05 ? totNota / soma : 1;
  const out = [];
  for (const it of itens) {
    const unid = num(it.qtd) * (num(it.fator) || 1);
    if (!(unid > 0)) continue;
    const custo = (valorItem(it) * ajuste) / unid;
    const t = TAB_PRECOS[chaveProd(it.prodDsc)] || null;
    const mk = t && t.mk > 0 ? t.mk : null;
    out.push({ produto: it.prodDsc || it.desc, custo, atual: t ? t.preco : null, mk, sugerido: mk ? custo * (1 + mk / 100) : null });
  }
  return out;
}
 
// ===== mensagens do WhatsApp: formato limpo =====
const num = (x) => parseFloat(String(x || "").replace(/\./g, "").replace(",", ".")) || 0;
const nn = (x) => (typeof x === "number" ? x : num(x));
const reais = (x) => "R$ " + (typeof x === "number" ? x : num(x)).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const milhar = (n) => String(parseInt(String(n).replace(/\D/g, ""), 10) || n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const curto = (t) => String(t || "").split("(")[0].replace(/\s+(LTDA|EIRELI|S\/A|S\.A\.|ME|EPP)\b.*$/i, "").trim();
function produtosCustoSubiu(alertas) {
  const nomes = [];
  for (const a of alertas || []) {
    if (!/custo/i.test(a)) continue;
    for (const m of String(a).matchAll(/([^\n:]+?)\s*\((\d{6,14})\)/g)) nomes.push(m[1].trim());
  }
  return [...new Set(nomes)];
}
// avalia se o preço de hoje compensa, comparando com o preço pelo mark-up do Linx (custo × (1 + MK))
function avaliarPreco(custo, atual, sug, mk) {
  const pct = (v) => v.toLocaleString("pt-BR", { maximumFractionDigits: 0 }) + "%";
  if (!atual || !custo) return { tipo: "sem", txt: "❔ sem preço de venda conhecido para comparar" };
  const mkReal = (atual / custo - 1) * 100;
  const lucro = atual - custo;
  if (atual < custo - 0.004) return { tipo: "prejuizo", txt: `❌ *PREJUÍZO*: vende ${reais(atual)}, custa ${reais(custo)} (perde ${reais(-lucro)} por unidade). Pelo mark-up seria ${reais(sug)}` };
  if (!sug || !nn(mk)) return { tipo: "info", txt: `ℹ️ lucro ${reais(lucro)} por unidade (mark-up real ${pct(mkReal)}); mark-up do Linx não informado` };
  if (atual < sug * 0.98) return { tipo: "baixo", txt: `⚠️ *abaixo do mark-up*: lucro ${reais(lucro)} por unidade (mark-up real ${pct(mkReal)}, o Linx pede ${pct(nn(mk))}). Sugestão: ${reais(sug)}` };
  if (atual > sug * 1.25) return { tipo: "alto", txt: `🔎 bem *acima* do mark-up (real ${pct(mkReal)}, Linx ${pct(nn(mk))}): está ok, mas confira se não ficou caro frente à concorrência` };
  return { tipo: "ok", txt: `✅ preço ok (mark-up real ${pct(mkReal)}, Linx ${pct(nn(mk))}; lucro ${reais(lucro)} por unidade)` };
}
// versão curta: só lista o que precisa de ajuste; o que está ok vira uma contagem
function blocoPrecos(x) {
  const P = x.precos || [];
  const L = [];
  const MAX = 10;
  const cents = (v) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let arr = [];
  if (P.length) arr = P.map((p) => ({ nome: p.produto, custo: num(p.custo), atual: num(p.atual), sug: num(p.sugerido), mk: p.mkSugerido || p.mkAtual }));
  else if ((x.estimativa || []).length) arr = x.estimativa.map((e) => ({ nome: e.produto, custo: e.custo, atual: e.atual, sug: e.sugerido, mk: e.mk }));
  if (!arr.length) {
    if ((x.sugestaoPreco || []).length) L.push("💲 O Linx mostrou sugestão de preço (veja o diagnóstico).");
    return L;
  }
  const av = arr.map((a) => ({ ...a, av: avaliarPreco(a.custo, a.atual, a.sug, a.mk) }));
  const prej = av.filter((a) => a.av.tipo === "prejuizo");
  const baixo = av.filter((a) => a.av.tipo === "baixo");
  const ok = av.filter((a) => a.av.tipo === "ok" || a.av.tipo === "alto");
  const sem = av.filter((a) => a.av.tipo === "sem" || a.av.tipo === "info");
  const partes = [];
  if (ok.length) partes.push(`${ok.length} ok ✅`);
  if (baixo.length) partes.push(`${baixo.length} abaixo do mark-up ⚠️`);
  if (prej.length) partes.push(`${prej.length} no prejuízo ❌`);
  if (sem.length) partes.push(`${sem.length} sem preço para comparar`);
  L.push(`💲 Preços: ${partes.join(" · ")}`);
  const ajustar = [...prej, ...baixo];
  for (const a of ajustar.slice(0, MAX)) {
    const ic = a.av.tipo === "prejuizo" ? "❌" : "⚠️";
    L.push(`${ic} ${a.nome}: compra ${cents(a.custo)} · vende ${cents(a.atual)} · mark-up pede *${cents(a.sug)}*`);
  }
  if (ajustar.length > MAX) L.push(`   … e mais ${ajustar.length - MAX} para ajustar`);
  return L;
}
function blocoNota(x, tipo) {
  const forn = curto(x.fornecedor || x.identificacao?.fornecedor || "").replace(/\s+(DISTRIBUIDORA|DISTRIBUICAO|DISTRIBUIÇÃO|COMERCIO|COMÉRCIO|INDUSTRIA|INDÚSTRIA)\b.*$/i, "");
  const cab = `${forn ? forn + " · " : ""}nota ${milhar(x.nota)}`;
  const L = [];
  const f = x.formulario || {};
  if (tipo === "ok") {
    L.push(`✅ *${cab} lançada* · 📅 ${String(f.entrada || "").slice(0, 5)} · 💰 ${reais(f.total)} · 📦 ${(x.itens || []).length} itens`);
    L.push(...blocoPrecos(x));
  } else if (tipo === "ensaio") {
    L.push(`🧪 *${cab} pronta para lançar* · 💰 ${reais(f.total || x.totalXml)} · 📦 ${(x.itens || []).length} itens`);
    L.push(...blocoPrecos(x));
  } else if (tipo === "duvida") {
    L.push(`⚠️ *${cab}*: cliquei em Salvar, mas não consegui confirmar. Confira no Linx antes de lançar de novo.`);
  } else if (tipo === "trava") {
    L.push(`⛔ *${cab} não lançada*`);
    for (const t of x.travas || []) L.push(`• ${t}`);
  } else if (tipo === "erro") {
    L.push(`❌ *${cab}*: erro – ${x.erro}`);
  }
  for (const a of x.avisos || []) L.push(`ℹ️ ${a}`);
  return L;
}
 
async function contarFalha(e) {
  if ((env.MODO || "").trim() === "auto") {
    // v47: o fotos.py conta ao site que nada foi lançado (antes as notas ficavam em "na fila" sem explicação)
    try { fs.writeFileSync("falha-linx.txt", String(e.message || e).slice(0, 200)); } catch (e2) { /* segue */ }
    // Linx fora do ar: espera mais antes da última tentativa (5 min no total, em vez de 90 s)
    if (env.TENTATIVA === "2" && /login do Linx|abrir o Linx/i.test(String(e.message || e))) await esperar(210000);
  }
}
async function avisarFalhaCompras(e) {
  if ((env.AVISAR || "").trim() !== "sim" || !env.LEMBRETE_ID || (env.TENTATIVA && env.TENTATIVA !== env.TENTATIVAS)) return;
  await enviarWhatsApp(`🛒 *Compras na nuvem*\n❌ A planilha não foi preenchida: ${String((e && e.message) || e).slice(0, 250)}`, env.LEMBRETE_ID).catch(() => {});
}
// compra ou datas escolhidas no site que não servem: o motivo vai para o site, e tentar de novo não adianta (sai com 3)
function escolhaErrada(e) {
  if (!e || e.constructor.name !== "ErroEscolha") return false;
  console.error("ERRO:", e.message);
  fs.writeFileSync("compras-erro.json", JSON.stringify({ erro: e.message }));
  return true;
}
let planoCompras = null; // MODO=compras: quais semanas ler no Linx
async function main() {
  const modo = (env.MODO || "valer").trim();
  // v46k: o horário automático (6h) só lê o Linx se ninguém já puxou aquele dia pelo site
  if (modo === "caixa" && env.GITHUB_EVENT_NAME === "schedule" && env.SITE_URL && env.ROBO_TOKEN) {
    try {
      const dia = diaDoCaixa();
      const r = await fetch(env.SITE_URL.replace(/\/+$/, "") + "/api/robo/linx-lido?dia=" + dia, { headers: { "x-robo-token": env.ROBO_TOKEN } });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.lido) {
        console.log(`O Linx de ${dia} já foi puxado pelo site (${j.lidoEm}). Nada a fazer.`);
        return;
      }
    } catch (e) {
      console.log("não consegui perguntar ao site se o Linx já foi puxado; vou ler: " + String(e.message || e).slice(0, 100));
    }
  }
  if (modo === "teste_precos") {
    // dados reais das janelas "Atualizar informações dos produtos" das notas lançadas à mão em 30/11/2026
    const linha = (produto, custo, atual, sugerido, mk) => ({ produto, custo, atual, sugerido, mkAtual: mk });
    const exemplos = [
      { nota: "412326", fornecedor: "DISFROTA DISTRIBUIDORA DE BEBIDAS EIRELI", formulario: { entrada: "27/11/2026", hora: "", total: "14.687,31" }, itens: new Array(41).fill({}),
        precos: [linha("BEATS RED MIX LONG NECK 269ML", "6,63", "9,84", "8,95", "35,00"), linha("BEATS RED MIX 269ML", "5,19", "7,41", "7,01", "35,00"),
          linha("BUDWEISER 350ML", "3,82", "4,91", "4,78", "25,00"), linha("CERV MICHELOB ULTRA 330ML", "5,66", "7,32", "7,07", "25,00"),
          linha("PEPSI 350ML", "2,50", "3,58", "3,25", "30,00"), linha("GUARANA ANTARCTICA 2L", "8,16", "10,87", "10,61", "30,00"),
          linha("PEPSI BLACK 2L", "7,49", "10,00", "9,74", "30,00")] },
      { nota: "249928", fornecedor: "FORTE DISTRIBUIDORA DE BEBIDAS LTDA", formulario: { entrada: "24/11/2026", hora: "", total: "570,15" }, itens: new Array(2).fill({}),
        precos: [linha("REFRIGERANTE FYS LIMAO LATA 350ML", "2,65", "2,89", "3,98", "50,00"), linha("HEINEKEN 350ML", "4,73", "6,41", "5,91", "25,00")] },
    ];
    const L = ["🧪 *Robô de notas – teste dos preços* (notas de hoje)", ""];
    exemplos.forEach((x, k) => { if (k) L.push(""); L.push(...blocoNota(x, "ok")); });
    const texto = L.join("\n");
    console.log(texto);
    if (env.LEMBRETE_ID) await enviarWhatsApp(texto, env.LEMBRETE_ID);
    return;
  }
  let r;
  try {
    if (modo === "compras") {
      const { planejar } = await import("./compras.mjs");
      planoCompras = await planejar(env);
      console.log(`Compra ${planoCompras.atual.tipo}, semana ${planoCompras.atual.semana}: ${planoCompras.ler.length} período(s) de vendas para ler.`);
    }
    r = await lerManifestacao();
  } catch (e) {
    salvarDiagnostico(e && e.passos ? { passos: e.passos } : null, String(e && e.message ? e.message : e));
    console.error("ERRO:", e.message || e);
    await contarFalha(e);
    const ultima = !env.TENTATIVA || env.TENTATIVA === env.TENTATIVAS;
    if (modo === "caixa" && ultima) {
      await enviarStatusSite("linx", false, String(e.message || e).slice(0, 250));
      if (env.LEMBRETE_ID) await enviarWhatsApp(`🧾 *Robô do caixa*\n❌ Não consegui ler o Linx: ${String(e.message || e).slice(0, 250)}`, env.LEMBRETE_ID).catch(() => {});
    }
    if (modo === "compras") {
      await avisarFalhaCompras(e);
      if (escolhaErrada(e)) process.exit(3);
    }
    if (modo === "valer" && env.LEMBRETE_ID && ultima) {
      await enviarWhatsApp(`⚠️ O robô de notas não conseguiu ler o Linx.\nErro: ${String(e.message || e).slice(0, 300)}`, env.LEMBRETE_ID).catch(() => {});
    }
    process.exit(1);
  }
 
  if (modo === "auto") {
    salvarTabelaPrecos(TAB_PRECOS);
    const A = r.auto || { resultados: [], esperando: [] };
    const gravar = (env.GRAVAR || "").trim() === "sim";
    const L = [gravar ? "🤖 *Robô de notas*" : "🧪 *Robô de notas – ensaio (nada gravado)*", ""];
    if (!gravar && (env.GITHUB_EVENT_NAME || "") === "schedule")
      L.push("⚠️ Esta foi uma rodada *automática* e não gravou nada: a variável *GRAVAR_AUTO* do GitHub não está como *sim* (Settings → Secrets and variables → Actions → aba Variables).", "");
    const ok = A.resultados.filter((x) => x.gravada);
    const ens = A.resultados.filter((x) => !x.erro && !x.gravada && /ensaio completo/.test(x.etapa || ""));
    const trav = A.resultados.filter((x) => !x.erro && !x.gravada && !/ensaio completo/.test(x.etapa || ""));
    const err = A.resultados.filter((x) => x.erro);
    if (A.erro) L.push("⚠️ " + A.erro);
    const qConf = A.conferidas === 1 ? "A nota que chegou pelo grupo já está lançada" : `As ${A.conferidas} notas que chegaram pelo grupo já estão lançadas`;
    if (!A.resultados.length && !A.erro) L.push(A.conferidas ? `Nenhuma nota nova para lançar.\n✅ ${qConf} no Linx.` : "Nenhuma nota para lançar agora.");
    else if (A.conferidas) L.push(`✅ Além destas: ${qConf.charAt(0).toLowerCase() + qConf.slice(1)} no Linx.`);
    const blocos = [];
    for (const x of ok) blocos.push(blocoNota(x, "ok"));
    for (const x of ens) blocos.push(blocoNota(x, "ensaio"));
    for (const x of trav) blocos.push(blocoNota(x, x.etapa === "salvar clicado" ? "duvida" : "trava"));
    for (const x of err) blocos.push(blocoNota(x, "erro"));
    blocos.forEach((b, k) => { if (k) L.push("", "———"); L.push(...b); });
    // tira da lista "ainda não tem a nota" quem já foi tentado/lançado/conferido nesta rodada (entrou pela
    // fila via o loop de esperando_linx acima) – senão a nota aparecia duas vezes na mensagem.
    const jaTratadosAgora = new Set([...A.resultados.map((x) => String(parseInt(x.nota, 10))), ...((A.conferidasLista || []).map((x) => String(parseInt(x.numero, 10))))]);
    const esperandoRestante = (A.esperando || []).filter((e) => !jaTratadosAgora.has(String(parseInt(e.numero, 10))));
    if (esperandoRestante.length) {
      L.push("", "⏳ *Chegaram, mas o Linx ainda não tem a nota*");
      for (const e of esperandoRestante) L.push(`• ${curto(e.fornecedor)} · nota ${milhar(e.numero)} (foto de ${e.data})`);
    }
    if (A.fotos && A.fotos.email && A.fotos.email.erro) L.push("", `⚠️ Não consegui ler o e-mail das notas: ${A.fotos.email.erro}`);
    if (A.fotos && A.fotos.recebidas === 0) {
      L.push("", "⚠️ *O robô não está recebendo as fotos que a equipe manda no grupo* (só as enviadas pelo número conectado). Confira na Green API a opção de receber mensagens recebidas (incoming).");
    }
    if (A.fotos && (A.fotos.ilegiveis || []).length) {
      L.push("", `📷 *Fotos de nota que não consegui ler: ${A.fotos.sem_codigo}* (mande de novo, com o código de barras inteiro e nítido)`);
      for (const q of A.fotos.ilegiveis.slice(-5)) L.push(`• ${q}`);
    }
    if ((A.semFoto || []).length) {
      L.push("", "📄 *No Linx, mas sem foto de chegada no grupo* (não lanço sem foto)");
      for (const e of A.semFoto) L.push(`• nota ${milhar(e.numero)} (emitida ${e.data})`);
    }
    const texto = L.join("\n");
    salvarDiagnostico({ ...r, novas: [], texto }, "");
    console.log(texto);
    const destinos = [env.LEMBRETE_ID];
    if (gravar && (env.AVISAR_GRUPO || "").trim() === "sim" && env.DESTINO_ID && (ok.length || trav.length || err.length)) destinos.push(env.DESTINO_ID);
    for (const d of destinos) if (d) await enviarWhatsApp(texto, d).catch((e) => console.error("WhatsApp:", e.message));
    return;
  }
  if (modo === "lancar") {
    const L = r.lanc || {};
    const linhas = [];
    const tipo = L.erro ? "erro" : L.gravada ? "ok" : L.etapa === "salvar clicado" ? "duvida" : /ensaio completo/.test(L.etapa || "") ? "ensaio" : "trava";
    linhas.push("🤖 *Robô de notas*", "");
    linhas.push(...blocoNota(L, tipo));
    if (tipo === "trava" && !(L.travas || []).length) linhas.push(`• ${L.etapa}`);
    const texto = linhas.join("\n");
    salvarDiagnostico({ ...r, novas: [], texto }, L.erro ? "lançar: " + L.erro : "");
    console.log(texto);
    if (env.LEMBRETE_ID) await enviarWhatsApp(texto, env.LEMBRETE_ID).catch((e) => console.error("WhatsApp:", e.message));
    return;
  }
  if (modo === "caixa") {
    const cx = r.caixa || { avisos: ["não li nada"] };
    if (ENSAIO) {
      console.log(`ENSAIO ${cx.dia}: movimento ${cx.movimento ? "sim" : "não"} · formas ${Object.keys((cx.movimento || {}).formas || {}).length} · sangrias ${(cx.sangrias || []).length} · vendas ${((cx.pagamentos || {}).vendas || []).length} · avisos ${(cx.avisos || []).length} · total ${((Date.now() - T_INICIO) / 1000).toFixed(1)} s`);
      // confere sem mostrar valor: a soma venda a venda bate com o fechamento, forma por forma?
      const m = cx.movimento || {}, soma = {};
      for (const v of (cx.pagamentos || {}).vendas || []) if (!v.ve || v.ve === cx.dia) soma[v.f] = (soma[v.f] || 0) + v.v;
      const f2 = { ...(m.formas || {}), ze: m.ze };
      console.log("  venda a venda × fechamento:", Object.keys({ ...f2, ...soma }).map((k) => `${k}: ${Math.abs((f2[k] || 0) - (soma[k] || 0)) < 0.05 ? "bate" : "NÃO bate"}`).join(" · "));
      return;
    }
    const L = [`🧾 *Robô do caixa · turno de ${ddmmaaaa(cx.dia || diaDoCaixa())}*`];
    let ok = false;
    try {
      if (cx.movimento || (cx.sangrias || []).length || cx.semTurno) {
        const parcial = cx.parcial;
        delete cx.parcial;
        const resp = await enviarCaixaAoSite(cx);
        // v46e: junta o que foi preenchido no 1º envio (Movimentação/Sangrias) com o envio final
        if (parcial) {
          resp.preenchidos = [...new Set([...(parcial.preenchidos || []), ...((resp && resp.preenchidos) || [])])];
          resp.fechado = resp.fechado || parcial.fechado;
        }
        ok = true;
        const m = cx.movimento || {};
        const f = m.formas || {};
        const v = (x) => (x == null ? "—" : reais(x));
        L.push("", `Linx: recebido ${v(m.recebido)}`, `💵 Dinheiro ${v(f.din)} · 💳 Débito ${v(f.deb)} · Crédito ${v(f.cre)} · Pix ${v(f.pix)}`, `🛵 Zé (pago no app) ${v(m.ze)}`, `Troco inicial ${v(m.suprimento)} · Sangrias ${v(m.sangria != null ? Math.abs(m.sangria) : null)} (${(cx.sangrias || []).length})`);
        L.push("", resp.fechado ? "ℹ️ O turno já estava fechado no site: guardei os números do Linx, mas não mexi nos campos." : resp.preenchidos && resp.preenchidos.length ? `✅ Site atualizado: preenchi ${resp.preenchidos.length} campo(s) que estavam vazios.` : "✅ Site atualizado (os campos já estavam preenchidos; só guardei os números do Linx para comparar).");
        if ((cx.alteracoes || []).length) L.push("", `⚠️ ${cx.alteracoes.length} troca(s) de forma de pagamento no Linx – veja no site.`);
        if ((cx.vendas || []).length) L.push(`🔎 Vendas lidas uma a uma: ${cx.vendas.length} (${cx.vendas.filter((x) => x.o === "ze").length} do Zé)`);
        if (cx.pagamentos && cx.pagamentos.vendas.length) L.push(`🧮 Formas de pagamento lidas venda a venda: ${cx.pagamentos.vendas.length} (${cx.pagamentos.vendas.filter((x) => x.f === "ze").length} no Zé)`);
      } else L.push("", "Nada para mandar ao site.");
    } catch (e) {
      L.push("", "❌ Não consegui mandar para o site: " + String(e.message || e).slice(0, 200));
    }
    for (const a of cx.avisos || []) L.push("ℹ️ " + a);
    const texto = L.join("\n");
    salvarDiagnostico({ ...r, novas: [], texto }, ok ? "" : "caixa: não enviado");
    // o log do GitHub é público: só contagens, nunca valor (a mensagem com os valores vai pelo WhatsApp)
    console.log(`Caixa de ${cx.dia}: ${ok ? "enviado ao site" : "NÃO enviado"} · formas ${Object.keys((cx.movimento || {}).formas || {}).length} · sangrias ${(cx.sangrias || []).length} · vendas ${((cx.pagamentos || {}).vendas || []).length} · avisos ${(cx.avisos || []).length} · ${((Date.now() - T_INICIO) / 1000).toFixed(0)} s`);
    if (env.LEMBRETE_ID) await enviarWhatsApp(texto, env.LEMBRETE_ID).catch((e) => console.error("WhatsApp:", e.message));
    const ultimaTent = !env.TENTATIVA || env.TENTATIVA === env.TENTATIVAS;
    if (ok) await enviarStatusSite("linx", true, (cx.avisos || []).join(" · ").slice(0, 250));
    else if (ultimaTent || cx.movimento) await enviarStatusSite("linx", false, (cx.avisos || []).join(" · ").slice(0, 250) || "não consegui mandar para o site");
    if (!ok && !cx.movimento) process.exit(1);
    return;
  }
  // estoque em valor (v48): manda ao site e, se pedido, ao WhatsApp do LEMBRETE_ID. O log é público: nada de R$ aqui
  if (modo === "estoque") {
    const { enviarEstoqueAoSite, mensagemEstoque } = await import("./estoque.mjs");
    const site = await enviarEstoqueAoSite(r.estoque, env);
    console.log(site.ok ? "✅ Estoque enviado ao site." : "ℹ️ O site no ar ainda não tem a tela do estoque em valor; nada foi guardado lá.");
    if ((env.AVISAR || "").trim() === "sim") {
      await enviarWhatsApp(mensagemEstoque(r.estoque), env.LEMBRETE_ID);
      console.log("✅ Valor enviado no WhatsApp (LEMBRETE_ID).");
    }
    return;
  }
  // compras na nuvem: vendas + estoque do Linx na planilha do Google, com a sugestão refeita. Não compra nada
  if (modo === "compras") {
    const { gravarNaPlanilha, mensagemCompras } = await import("./compras.mjs");
    const g = await gravarNaPlanilha(env, planoCompras, r.compras.vendas, r.compras.estoque).catch(async (e) => { await avisarFalhaCompras(e); if (escolhaErrada(e)) process.exit(3); throw e; });
    for (const p of g.periodos) console.log(`  semana ${p.semana}, Compra ${p.tipo}: vendas ${p.vendas || "-"} · estoque ${p.estoque || "-"}`);
    console.log(`✅ Sugestão da Compra ${g.sugestao.tipo} refeita: ${g.sugestao.itens} produtos.`);
    // para o robô auditor comparar com a planilha; fica só na máquina desta rodada
    fs.writeFileSync("compras-lidas.json", JSON.stringify({ atual: planoCompras.atual, vendas: r.compras.vendas[0], estoque: r.compras.estoque.itens }));
    if ((env.AVISAR || "").trim() === "sim" && env.LEMBRETE_ID) await enviarWhatsApp(mensagemCompras(planoCompras, g), env.LEMBRETE_ID).catch(() => console.log("  o aviso no WhatsApp não saiu"));
    return;
  }
  if (modo === "mapear_caixa") {
    salvarDiagnostico({ ...r, novas: [], texto: "" }, r.mapa && r.mapa.erro ? "mapear_caixa: " + r.mapa.erro : "");
    fs.mkdirSync(PASTA, { recursive: true });
    fs.writeFileSync(`${PASTA}/mapa-relatorios.json`, JSON.stringify(r.mapa, null, 1));
    console.log("Relatórios do Linx:", JSON.stringify(r.mapa, null, 1));
    return;
  }
  if (modo === "mapear" || modo === "mapear_xml") {
    salvarDiagnostico({ ...r, novas: [], texto: "" }, r.mapa && r.mapa.erro ? "mapear: " + r.mapa.erro : "");
    console.log("Mapeamento:", JSON.stringify(r.mapa));
    return;
  }
  if (modo === "status") {
    // só junta as informações do Linx para o relatório de situação das notas (fotos.py); não envia nada
    if (r.erroLancadas) {
      salvarDiagnostico(r, "li a Manifestação, mas não consegui ler as notas lançadas: " + r.erroLancadas);
      console.error("ERRO:", r.erroLancadas);
      process.exit(1);
    }
    fs.writeFileSync("linx.json", JSON.stringify({ lidoEm: new Date().toISOString(), manifesto: r.notas, lancadas: r.lancadas, pendentes: r.pendentes }, null, 1));
    salvarDiagnostico({ ...r, novas: [], texto: "" });
    console.log(`Manifestação: ${r.notas.length} nota(s) · lançadas no período: ${r.lancadas ? r.lancadas.lista.length : 0}`);
    return;
  }
 
  let vistas = {};
  if (fs.existsSync(ARQ_VISTAS)) vistas = JSON.parse(fs.readFileSync(ARQ_VISTAS, "utf8") || "{}");
  // sem nenhuma nota guardada ainda = primeira vez (não manda as notas antigas no grupo)
  const primeiraVez = Object.keys(vistas).length === 0;
  const novas = r.notas.filter((n) => !vistas[n.chave]);
  const texto = novas.length ? montarMensagem(novas) : "";
  Object.assign(r, { novas, texto, primeiraVez });
  salvarDiagnostico(r);
  console.log(`Notas lidas: ${r.notas.length} · novas: ${novas.length} · modo: ${modo}`);
 
  if (modo === "testar") {
    if (!env.LEMBRETE_ID) throw new Error("para testar, cadastre o segredo LEMBRETE_ID");
    await enviarWhatsApp(novas.length ? texto : `✅ Teste do robô de notas: li ${r.notas.length} nota(s) no Linx.`, env.LEMBRETE_ID);
    console.log("Teste enviado para o LEMBRETE_ID.");
  } else if (modo === "valer") {
    if (primeiraVez) console.log(`Primeira rodada: ${r.notas.length} nota(s) registradas sem aviso.`);
    else if (novas.length) {
      await enviarWhatsApp(texto);
      console.log(`Enviado ao grupo: ${novas.length} nota(s) nova(s).`);
    }
    const agora = new Date().toISOString();
    for (const n of r.notas) if (!vistas[n.chave]) vistas[n.chave] = agora;
    const limite = Date.now() - 120 * 86400000;
    for (const [k, v] of Object.entries(vistas)) if (Date.parse(v) < limite) delete vistas[k];
    fs.writeFileSync(ARQ_VISTAS, JSON.stringify(vistas, null, 1));
  } else {
    console.log("Modo diagnóstico: nada foi enviado. Baixe o arquivo 'diagnostico' no fim da página da execução.");
  }
}
 
if (process.argv[1] && process.argv[1].endsWith("robo.mjs")) main().catch(async (e) => {
  console.error("ERRO:", e.message || e);
  await contarFalha(e);
  process.exit(1);
});