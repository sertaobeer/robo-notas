/**
 * @OnlyCurrentDoc
 * Compras na nuvem · Sertão Beer. Este script fica dentro da planilha de compras.
 * O robô (GitHub) manda as vendas e o estoque do Linx; aqui eles entram nas abas e a sugestão é refeita.
 * A conta é a mesma do Colab "Compras_ SERTÃO": média das 5 últimas semanas com venda × (1 + %) − estoque.
 */
var SEMANAS = 5;
var ULTIMAS_LINHAS = 20000; // o suficiente para uns 4 meses de vendas
var CAB_SUGESTAO = ["produto", "Tipo de Compra", "Média Vendas (UN)", "Estoque Atual (UN)", "Estoque Atual (CX)", "Necessidade Compra (UN)", "Necessidade Compra (CX)", "Semana da Previsão", "Aviso"];
// o mesmo produto que mudou de nome no Linx (lista do Colab)
var MESMO_PRODUTO = {
  "brahma 473ml": "brahma lata 473 ml",
  "brahma chopp 300ml": "brahma 300ml",
  "cerveja stella artois pure gold 600ml retor": "cerveja stella pure gold 600ml retor",
  "cigarro lucky strike double fres 20un": "cigarro lucky strike double fres ice",
  "cigarro lucky strike fresh wild 20un": "cigarro lucky strike fresh wild",
  "cig rothmans az global": "cigarro rothmans az global",
};

// ---------- conta (não mexe na planilha) ----------
function numero_(v) {
  if (typeof v === "number") return v;
  var s = String(v == null ? "" : v).replace(/sum\s*:\s*/i, "").trim();
  if (!s) return 0;
  if (s.indexOf(",") >= 0) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  var n = Number(s);
  return isFinite(n) ? n : 0;
}
function nome_(v) {
  var s = String(v == null ? "" : v).normalize("NFD").replace(/[^\x00-\x7f]/g, "").replace(/'/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MESMO_PRODUTO, s) ? MESMO_PRODUTO[s] : s;
}
function ordem_(ano, semana) { return ano * 100 + semana; }

// vendas e estoque: linhas {produto, q, ano, semana, tipo}; caixas: {produto: unidades por caixa}
function calcular_(vendas, estoque, caixas, pct, tipo) {
  var v = vendas.filter(function (x) { return x.tipo === tipo && x.produto && x.produto !== "pedido"; });
  var e = estoque.filter(function (x) { return x.tipo === tipo && x.produto; });
  if (!v.length || !e.length) return { linhas: [], semanas: [] };
  // janela = as 5 últimas semanas que existem na planilha (contando as duas compras, como no Colab)
  var todas = {};
  vendas.forEach(function (x) { if (x.ano) todas[ordem_(x.ano, x.semana)] = true; });
  var ultimaV = Math.max.apply(null, v.map(function (x) { return ordem_(x.ano, x.semana); }));
  var janela = Object.keys(todas).map(Number).filter(function (s) { return s <= ultimaV; }).sort(function (a, b) { return b - a; }).slice(0, SEMANAS);
  var porSemana = {};
  v.forEach(function (x) {
    var s = ordem_(x.ano, x.semana);
    if (janela.indexOf(s) < 0) return;
    if (!porSemana[x.produto]) porSemana[x.produto] = {};
    porSemana[x.produto][s] = (porSemana[x.produto][s] || 0) + x.q;
  });
  var ultimaE = Math.max.apply(null, e.map(function (x) { return ordem_(x.ano, x.semana); }));
  var saldo = {};
  e.forEach(function (x) { if (ordem_(x.ano, x.semana) === ultimaE) saldo[x.produto] = (saldo[x.produto] || 0) + x.q; });
  var produtos = {};
  Object.keys(porSemana).concat(Object.keys(saldo)).forEach(function (p) { produtos[p] = true; });
  var linhas = [];
  Object.keys(produtos).sort().forEach(function (p) {
    var qs = Object.keys(porSemana[p] || {}).map(function (s) { return porSemana[p][s]; }).filter(function (q) { return q > 0; });
    var media = qs.length ? qs.reduce(function (a, b) { return a + b; }, 0) / qs.length : 0;
    var previsto = media * (1 + pct / 100), est = saldo[p] || 0, falta = previsto - est;
    if (falta <= 1e-9) return;
    var un = caixas[p], cx = un > 0 ? un : 1, aviso = [];
    if (!(un > 0)) aviso.push("sem UNIDADES/CX no de_para");
    if (est < 0) aviso.push("estoque negativo no Linx");
    linhas.push([p, "Compra " + tipo, Math.round(previsto * 100) / 100, est < 0 ? Math.ceil(est) : Math.floor(est), Math.floor(est / cx), Math.ceil(falta - 1e-9), Math.ceil(falta / cx - 1e-9), "", aviso.join("; ")]);
  });
  return { linhas: linhas, semanas: janela };
}

// ---------- planilha ----------
function aba_(n) {
  var a = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(n);
  if (!a) throw new Error("não achei a aba " + n);
  return a;
}
// última linha preenchida olhando uma coluna que nunca fica vazia
function fim_(aba, col) {
  var v = aba.getRange(1, col, aba.getLastRow() || 1, 1).getValues(), i = v.length;
  while (i > 0 && v[i - 1][0] === "") i--;
  return i;
}
function coluna_(aba, nome) {
  var h = aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0].map(function (x) { return String(x).trim().toLowerCase(); });
  var i = h.indexOf(nome.toLowerCase());
  if (i < 0) throw new Error("a aba " + aba.getName() + " não tem a coluna " + nome);
  return i;
}
function ler_(nomeAba, colQtd, colSemana, soProduto) {
  var aba = aba_(nomeAba), c = { p: coluna_(aba, "produto"), q: coluna_(aba, colQtd), s: coluna_(aba, colSemana), t: coluna_(aba, "COMPRA 1 e 2"), a: coluna_(aba, "ANO") };
  var fim = fim_(aba, c.a + 1);
  if (fim < 2) return [];
  var ini = Math.max(2, fim - ULTIMAS_LINHAS + 1), out = [];
  aba.getRange(ini, 1, fim - ini + 1, aba.getLastColumn()).getValues().forEach(function (r, i) {
    if (soProduto && !/^\s*produto\s*:/i.test(String(r[0]))) return;
    out.push({ linha: ini + i, produto: nome_(r[c.p]), q: numero_(r[c.q]), semana: numero_(r[c.s]), tipo: numero_(r[c.t]), ano: numero_(r[c.a]) });
  });
  return out;
}
var lerVendas_ = function () { return ler_("base_vendas", "Quantidade Vendida", "SEMANA", true); };
var lerEstoque_ = function () { return ler_("base_estoque", "Quant. Estoque", "Semana", false); };

function recalcular(tipoPedido, previsao) {
  var vendas = lerVendas_(), estoque = lerEstoque_();
  if (!estoque.length) throw new Error("a aba base_estoque está vazia");
  var ult = estoque[estoque.length - 1];
  var tipo = tipoPedido === 1 || tipoPedido === 2 ? tipoPedido : ult.tipo;
  var pct = numero_(String(aba_("crescimento").getRange("A2").getValue()).replace("%", ""));
  var dp = aba_("de_para"), cP = coluna_(dp, "produto"), cU = coluna_(dp, "UNIDADES/CX"), caixas = {};
  dp.getRange(2, 1, Math.max(1, dp.getLastRow() - 1), dp.getLastColumn()).getValues().forEach(function (r) {
    var p = nome_(r[cP]);
    if (p && !(p in caixas)) caixas[p] = numero_(r[cU]);
  });
  var r = calcular_(vendas, estoque, caixas, pct, tipo);
  if (!r.linhas.length) throw new Error("a conta não deu nenhum item; não mexi na sugestão");
  var sem = previsao || (ult.semana >= 53 ? 1 : ult.semana + 1);
  r.linhas.forEach(function (l) { l[7] = sem; });
  var aba = aba_("sugestao_compras"), n = r.linhas.length + 1, largura = CAB_SUGESTAO.length;
  if (aba.getFilter()) aba.getFilter().remove();
  if (aba.getMaxRows() < n) aba.insertRowsAfter(aba.getMaxRows(), n - aba.getMaxRows());
  aba.getRange(1, 1, aba.getMaxRows(), largura).clearContent();
  aba.getRange(1, 1, n, largura).setValues([CAB_SUGESTAO].concat(r.linhas));
  aba.getRange(1, 1, n, largura).createFilter();
  return { tipo: tipo, pct: pct, itens: r.linhas.length, caixas: r.linhas.reduce(function (a, l) { return a + l[6]; }, 0), semCaixa: r.linhas.filter(function (l) { return /de_para/.test(l[8]); }).length };
}

// põe as linhas de um período no fim da aba. Período já preenchido por uma pessoa não é mexido;
// período que o próprio robô gravou é trocado pelo novo.
function gravar_(nomeAba, lidas, p, linhas, colFim, colQtd) {
  var aba = aba_(nomeAba), props = PropertiesService.getDocumentProperties();
  var chave = [nomeAba, p.ano, p.semana, p.tipo].join("|");
  var minhas = lidas.filter(function (x) { return x.ano === p.ano && x.semana === p.semana && x.tipo === p.tipo; }).map(function (x) { return x.linha; });
  if (minhas.length) {
    var seguidas = minhas[minhas.length - 1] - minhas[0] + 1 === minhas.length;
    if (Number(props.getProperty(chave)) !== minhas.length || !seguidas) return "já estava preenchido por uma pessoa";
    aba.deleteRows(minhas[0], minhas.length);
  }
  var ini = fim_(aba, colFim) + 1, falta = ini + linhas.length - 1 - aba.getMaxRows();
  if (falta > 0) aba.insertRowsAfter(aba.getMaxRows(), falta);
  aba.getRange(ini, colQtd, linhas.length, 1).setNumberFormat("0.##");
  aba.getRange(ini, 1, linhas.length, linhas[0].length).setValues(linhas);
  props.setProperty(chave, String(linhas.length));
  return "gravado";
}
var r2_ = function (n) { return Math.round(Number(n) * 100) / 100; };

function receber_(d) {
  var res = { periodos: [] };
  (d.periodos || []).forEach(function (p) {
    var fim = [p.ini, p.fim, p.mes, p.semana, p.tipo, p.ano];
    var o = { semana: p.semana, tipo: p.tipo };
    if (p.vendas && p.vendas.length) o.vendas = gravar_("base_vendas", lerVendas_(), p, p.vendas.map(function (x) { return ["Produto:  " + x[0], "", r2_(x[1]), " " + x[0]].concat(fim); }), 10, 3);
    if (p.estoque && p.estoque.length) o.estoque = gravar_("base_estoque", lerEstoque_(), p, p.estoque.map(function (x) { return [x[0], x[1], "", "", r2_(x[2])].concat(fim); }), 11, 5);
    res.periodos.push(o);
  });
  SpreadsheetApp.flush();
  if (d.calcular) res.sugestao = recalcular(d.calcular.tipo, d.calcular.previsao);
  return res;
}
// o que já está na planilha, para o robô saber quais semanas faltam
function estado_() {
  var v = {}, e = {};
  lerVendas_().forEach(function (x) { v[[x.ano, x.semana, x.tipo].join("-")] = true; });
  lerEstoque_().forEach(function (x) { e[[x.ano, x.semana, x.tipo].join("-")] = true; });
  return { vendas: Object.keys(v), estoque: Object.keys(e) };
}

// o que comprar, para o robô do BEES encher o carrinho
function sugestao_() {
  var aba = aba_("sugestao_compras"), fim = fim_(aba, 1);
  if (fim < 2) return { itens: [] };
  return { itens: aba.getRange(2, 1, fim - 1, CAB_SUGESTAO.length).getValues().map(function (r) {
    return { produto: String(r[0]), tipo: String(r[1]), estoque: numero_(r[3]), un: numero_(r[5]), cx: numero_(r[6]), aviso: String(r[8]) };
  }) };
}
// dados crus para o robô auditor refazer a conta por fora (só leitura)
function auditar_() {
  var ERRO = /^#(REF|N\/A|N\/D|NAME|NOME|VALUE|VALOR|DIV|NUM|NÚM|ERROR|ERRO|NULL|NULO)/i, erros = [];
  var tabela = function (nome, ultimas) {
    var aba = aba_(nome), fim = aba.getLastRow(), ini = Math.max(2, fim - ultimas + 1), larg = aba.getLastColumn();
    var v = fim < 2 ? [] : aba.getRange(ini, 1, fim - ini + 1, larg).getDisplayValues();
    v.forEach(function (r, i) { r.forEach(function (c, j) { if (ERRO.test(c) && erros.length < 50) erros.push([nome, aba.getRange(ini + i, j + 1).getA1Notation(), c]); }); });
  };
  var cru = function (nome, colQtd, colSem, soProduto) {
    tabela(nome, 6000);
    var l = ler_(nome, colQtd, colSem, soProduto);
    var semanas = Object.keys(l.reduce(function (o, x) { if (x.ano) o[ordem_(x.ano, x.semana)] = 1; return o; }, {})).map(Number).sort(function (a, b) { return b - a; }).slice(0, SEMANAS + 1);
    return l.filter(function (x) { return semanas.indexOf(ordem_(x.ano, x.semana)) >= 0; }).map(function (x) { return [x.produto, x.q, x.ano, x.semana, x.tipo]; });
  };
  var dp = aba_("de_para"), cP = coluna_(dp, "produto"), cU = coluna_(dp, "UNIDADES/CX");
  tabela("de_para", 5000); tabela("crescimento", 50); tabela("sugestao_compras", 2000);
  return {
    pct: numero_(String(aba_("crescimento").getRange("A2").getValue()).replace("%", "")),
    vendas: cru("base_vendas", "Quantidade Vendida", "SEMANA", true), estoque: cru("base_estoque", "Quant. Estoque", "Semana", false),
    caixas: dp.getRange(2, 1, Math.max(1, dp.getLastRow() - 1), dp.getLastColumn()).getValues().map(function (r) { return [nome_(r[cP]), numero_(r[cU])]; }).filter(function (r) { return r[0]; }),
    sugestao: sugestao_().itens, erros: erros,
    apelidos: Object.keys(MESMO_PRODUTO).map(function (k) { return [k, MESMO_PRODUTO[k]]; })
  };
}
// o resultado do robô auditor, na aba auditoria (só o robô escreve nela)
function auditoria_(d) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), aba = ss.getSheetByName("auditoria") || ss.insertSheet("auditoria", ss.getNumSheets());
  var linhas = [["Auditoria em " + d.quando, "", ""], ["conferência", "resultado", "detalhe"]].concat((d.linhas || []).map(function (l) { return [0, 1, 2].map(function (i) { return l[i] == null ? "" : String(l[i]); }); }));
  aba.clearContents();
  if (aba.getMaxRows() < linhas.length) aba.insertRowsAfter(aba.getMaxRows(), linhas.length - aba.getMaxRows());
  aba.getRange(1, 1, linhas.length, 3).setNumberFormat("@").setValues(linhas);
  aba.setFrozenRows(2);
  return { linhas: linhas.length - 2 };
}

// o que entrou no carrinho e o que faltou, na aba carrinho_bees (só o robô escreve nela)
function carrinho_(d) {
  var cab = ["produto", "caixas pedidas", "caixas no carrinho", "produto no BEES", "situação"];
  var ss = SpreadsheetApp.getActiveSpreadsheet(), aba = ss.getSheetByName("carrinho_bees") || ss.insertSheet("carrinho_bees", ss.getNumSheets());
  var linhas = [["Carrinho do BEES em " + d.quando, "", "", "", "Pedido NÃO foi fechado"], cab].concat((d.linhas || []).map(function (l) { return cab.map(function (_, i) { return l[i] == null ? "" : l[i]; }); }));
  aba.clearContents();
  if (aba.getMaxRows() < linhas.length) aba.insertRowsAfter(aba.getMaxRows(), linhas.length - aba.getMaxRows());
  aba.getRange(1, 1, linhas.length, cab.length).setValues(linhas);
  aba.setFrozenRows(2);
  return { linhas: linhas.length - 2 };
}

function doPost(e) {
  var saida, trava = LockService.getScriptLock();
  try {
    var certa = PropertiesService.getDocumentProperties().getProperty("chave");
    if (!certa || !e || !e.parameter || e.parameter.chave !== certa) throw new Error("chave errada");
    trava.waitLock(30000);
    var d = JSON.parse(e.postData.contents);
    saida = d.acao === "estado" ? estado_() : d.acao === "gravar" ? receber_(d) : d.acao === "sugestao" ? sugestao_() : d.acao === "carrinho" ? carrinho_(d) : d.acao === "auditar" ? auditar_() : d.acao === "auditoria" ? auditoria_(d) : { erro: "ação desconhecida" };
    if (!saida.erro) saida.ok = true;
  } catch (x) {
    saida = { erro: String(x && x.message ? x.message : x) };
  } finally {
    trava.releaseLock();
  }
  return ContentService.createTextOutput(JSON.stringify(saida)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- menu e celular ----------
function onOpen() {
  SpreadsheetApp.getUi().createMenu("Compras").addItem("Refazer a sugestão", "menuRefazer").addItem("Endereço para o robô", "mostrarEndereco").addToUi();
}
function menuRefazer() {
  var r = recalcular();
  SpreadsheetApp.getActiveSpreadsheet().toast("Compra " + r.tipo + " com " + r.pct + "%: " + r.itens + " itens, " + r.caixas + " caixas.", "Sugestão refeita", 8);
}
// trocar o % na aba "crescimento" (até pelo celular) refaz a sugestão sozinho
function onEdit(e) {
  if (!e || !e.range || e.range.getSheet().getName() !== "crescimento" || e.range.getA1Notation() !== "A2") return;
  menuRefazer();
}
function mostrarEndereco() {
  var ui = SpreadsheetApp.getUi(), props = PropertiesService.getDocumentProperties();
  var r = ui.prompt("Endereço para o robô", "Cole aqui o endereço do App da Web (termina em /exec) e clique em OK:", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var url = r.getResponseText().trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) { ui.alert("Esse não é o endereço do App da Web. Ele começa com https://script.google.com/macros/s/ e termina em /exec."); return; }
  if (!props.getProperty("chave")) props.setProperty("chave", (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ""));
  var html = '<p style="font:14px sans-serif">Copie tudo (Ctrl+A, Ctrl+C) e cole no cofre do GitHub. Não mande para ninguém.</p><textarea readonly style="width:100%;height:110px">' + url + "?chave=" + props.getProperty("chave") + "</textarea>";
  ui.showModalDialog(HtmlService.createHtmlOutput(html).setWidth(520).setHeight(230), "Endereço para o robô");
}
