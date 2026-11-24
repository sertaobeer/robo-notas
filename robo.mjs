// Robô de notas fiscais · Sertão Beer (Linx Empório) — Fase 1: só AVISA quando chega nota nova. (versão 6)
// Roda no GitHub Actions (arquivo .github/workflows/robo.yml), de segunda a sábado às 10h, 14h e 18h.
//
// O que ele faz: entra no Linx Empório com o seu usuário, abre NF-e → Manifestação → Manifestação dest. NF-e,
// lê as notas dos últimos DIAS dias e manda no grupo do WhatsApp (Green API) as que ainda não tinha visto.
// Ele NÃO lança, NÃO manifesta, NÃO baixa XML e NÃO altera nada no Linx: só lê a tela.
//
// Segredos (Settings → Secrets and variables → Actions): LINX_USUARIO, LINX_SENHA, API_URL, API_TOKEN, DESTINO_ID, LEMBRETE_ID
// Modo (variável MODO): diagnostico (não envia nada, só gera os prints) · testar (envia só para o LEMBRETE_ID) · valer (envia no grupo e grava)
 
import { chromium } from "playwright";
import fs from "node:fs";
 
const env = process.env;
// O Linx só aceita ser aberto pela página de entrada (index.htm). Abrir direto o Default.aspx manda para index_erro.htm.
const LINX_URL = (env.LINX_URL || "http://sertaobeer.linxemporio.com.br/index.htm").replace(/Default\.aspx.*$/i, "index.htm");
const LINX_BASE = LINX_URL.replace(/[^/]*$/, "");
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
    this.prender(page);
    // o Linx abre o sistema numa janela nova: o robô passa a trabalhar sempre na janela mais nova
    context.on("page", (p) => {
      this.prender(p);
      this.page = p;
      this.janelas.push("nova janela aberta");
    });
  }
  prender(p) {
    p.on("dialog", (d) => {
      this.alertas.push(d.message());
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
  const page = await context.newPage();
  const nav = new Navegador(context, page);
  const foto = async (nome, info) => passos.push({ nome, info, img: await nav.foto().catch(() => "") });
  let notas = [];
  try {
    // 1) login
    const r0 = await nav.ir(LINX_URL);
    await foto(`0. Abrindo ${LINX_URL}`, JSON.stringify({ erroNavegador: r0.erro, ...(await nav.estado()) }, null, 1));
    if (r0.erro) throw new Error("não consegui abrir o Linx: " + r0.erro);
    let temLogin = false, voltas = 0, cliques = 0;
    for (let i = 0; i < 120 && !temLogin; i++) {
      temLogin = await nav.janelaComSenha();
      if (temLogin) break;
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
    if (!temLogin) {
      const janelas = await nav.salvarPaginas("login");
      await foto("0b. Tela depois de esperar 60 s", JSON.stringify({ ...(await nav.estado()), janelas, abertas: context.pages().map((p) => (p.isClosed() ? "fechada" : p.url())) }, null, 1));
      throw new Error("a tela de login do Linx não abriu (veja o passo 0b)");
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
 
    // 3) abrir NF-e → Manifestação → Manifestação dest. NF-e
    if (!(await nav.js(`NA_MAN()`).catch(() => false))) {
      if (!(await nav.js(`!!ACHAR('NF-e',true,'')`).catch(() => false))) {
        // ícone ☰ (Menu) na barra roxa da esquerda
        await nav.page.mouse.click(34, 92).catch(() => {});
        await esperar(1200);
        if (!(await nav.js(`!!ACHAR('NF-e',true,'')`).catch(() => false))) {
          await nav.js(`(()=>{const e=document.elementFromPoint(34,92);if(!e||/^(IFRAME|FRAME|HTML|BODY)$/.test(e.tagName))return false;return CLICAR(e);})()`).catch(() => {});
          await esperar(1200);
        }
      }
      await foto("4. Menu aberto");
      await clicarTexto(nav, "NF-e");
      await esperar(900);
      await foto("4b. Menu NF-e aberto");
      // o item do menu é "Manifestação dest. NF-e" (link /nf-e/manifestacao/)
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
    // no diagnóstico, guarda o código da tela de Manifestação para conferência
    if ((env.MODO || "").trim() === "diagnostico") await nav.salvarPaginas("manifestacao").catch(() => {});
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
  return { notas, passos };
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
<h2>Passo a passo</h2>${fotos}`;
}
 
 
function salvarDiagnostico(r, erro) {
  fs.mkdirSync(PASTA, { recursive: true });
  // nunca grava a senha: a tela de login mostra só bolinhas
  fs.writeFileSync(`${PASTA}/diagnostico.html`, paginaDiagnostico(r, erro));
}
 
async function main() {
  const modo = (env.MODO || "valer").trim();
  let r;
  try {
    r = await lerManifestacao();
  } catch (e) {
    salvarDiagnostico(e && e.passos ? { passos: e.passos } : null, String(e && e.message ? e.message : e));
    console.error("ERRO:", e.message || e);
    if (modo === "valer" && env.LEMBRETE_ID) {
      await enviarWhatsApp(`⚠️ O robô de notas não conseguiu ler o Linx.\nErro: ${String(e.message || e).slice(0, 300)}`, env.LEMBRETE_ID).catch(() => {});
    }
    process.exit(1);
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
 
if (process.argv[1] && process.argv[1].endsWith("robo.mjs")) main().catch((e) => {
  console.error("ERRO:", e.message || e);
  process.exit(1);
});
 
