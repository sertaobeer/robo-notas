// Compras na nuvem · Sertão Beer (MODO=compras): Linx (vendas + estoque) → planilha de compras no Google.
// Compra 1 = toda segunda, vendas de terça a quinta da semana anterior. Compra 2 = toda quinta, vendas de sexta a segunda.
// Não compra nada. O log é público: só contagens. O endereço da planilha (segredo) nunca aparece em mensagem de erro.
const DIA = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const T = (d) => Date.parse(d + "T00:00:00Z");
export const hojeBR = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });

// a semana da planilha vai de terça a segunda; a 1 é a que termina na primeira segunda do ano.
// Em 2026 a planilha está um número à frente (8 a 14/12 = semana 51), então mantém assim até o fim do ano.
export function semanaDaPlanilha(dia) {
  const desde = (new Date(T(dia)).getUTCDay() + 5) % 7; // terça = 0
  const segunda = T(dia) + (6 - desde) * DIA;
  const ano = new Date(segunda).getUTCFullYear();
  const semana = Math.ceil((segunda - Date.UTC(ano, 0, 1) + DIA) / (7 * DIA));
  return { ano, semana: semana + (ano === 2026 ? 1 : 0), terca: segunda - 6 * DIA };
}
function periodo(terca, tipo) {
  const de = tipo === 1 ? terca : terca + 3 * DIA, ate = tipo === 1 ? terca + 2 * DIA : terca + 6 * DIA;
  const { ano, semana } = semanaDaPlanilha(iso(terca));
  return { de: iso(de), ate: iso(ate), ini: new Date(de).getUTCDate(), fim: new Date(ate).getUTCDate(), mes: new Date(ate).getUTCMonth() + 1, semana, tipo, ano };
}
// os períodos já terminados antes de hoje, do mais novo para o mais velho
export function periodosFechados(hoje, quantos) {
  const out = [];
  for (let t = semanaDaPlanilha(hoje).terca; out.length < quantos; t -= 7 * DIA)
    for (const tipo of [2, 1]) { const p = periodo(t, tipo); if (p.ate < hoje && out.length < quantos) out.push(p); }
  return out;
}
export const idPeriodo = (p) => [p.ano, p.semana, p.tipo].join("-");

export async function planilha(env, corpo) {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec\?chave=\w+$/.test((env.PLANILHA_COMPRAS_URL || "").trim())) throw new Error("falta o segredo PLANILHA_COMPRAS_URL no GitHub, ou ele foi colado incompleto");
  let r, t;
  try {
    r = await fetch(env.PLANILHA_COMPRAS_URL.trim(), { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(180000) });
    t = await r.text();
  } catch { throw new Error("a planilha não respondeu"); }
  let j;
  try { j = JSON.parse(t); } catch { throw new Error(`a planilha respondeu ${r.status} sem os dados; confira se o script foi implantado para "Qualquer pessoa"`); }
  if (j.erro) throw new Error("a planilha recusou: " + String(j.erro).slice(0, 200));
  return j;
}

// erro de escolha: tentar de novo não resolve
export class ErroEscolha extends Error {}
const DATA = /^\d{4}-\d{2}-\d{2}$/;
// o que foi escolhido no site: COMPRA (1 ou 2) e, se as datas da rotina não servem, VENDAS_DE e VENDAS_ATE
export function escolha(env, hoje = hojeBR()) {
  const t = String(env.COMPRA || "").trim(), de = String(env.VENDAS_DE || "").trim(), ate = String(env.VENDAS_ATE || "").trim();
  const tipo = t === "1" || t === "2" ? Number(t) : 0;
  if (!de && !ate) return { tipo };
  if (!tipo) throw new ErroEscolha("para usar datas próprias, escolha Compra 1 ou Compra 2");
  if (![de, ate].every((d) => DATA.test(d) && !isNaN(T(d)) && iso(T(d)) === d)) throw new ErroEscolha("as datas das vendas não são válidas");
  if (de > ate || ate > hoje) throw new ErroEscolha("confira as datas das vendas: o começo vem antes do fim, e o fim não passa de hoje");
  if ((T(ate) - T(de)) / DIA > 6) throw new ErroEscolha("o período das vendas pode ter no máximo 7 dias");
  return { tipo, de, ate };
}
// Datas próprias entram na planilha no lugar da compra mais nova daquele tipo, porque a sugestão sai sempre da última.
export function periodoEscolhido({ tipo, de, ate }, naPlanilha) {
  const n = (ano, semana) => ano * 100 + semana;
  const s = semanaDaPlanilha(iso(T(de) + Math.floor((T(ate) - T(de)) / DIA / 2) * DIA)); // a semana do dia do meio
  const ultima = Math.max(0, ...naPlanilha.map((x) => x.split("-").map(Number)).filter((x) => x[2] === tipo).map((x) => n(x[0], x[1])));
  let vaga = s;
  for (let i = 0; i < 60 && n(vaga.ano, vaga.semana) < ultima; i++) vaga = semanaDaPlanilha(iso(vaga.terca + 7 * DIA));
  return { de, ate, ini: new Date(T(de)).getUTCDate(), fim: new Date(T(ate)).getUTCDate(), mes: new Date(T(ate)).getUTCMonth() + 1, semana: vaga.semana, tipo, ano: vaga.ano, terca: vaga.terca, escolhido: true };
}

// antes de entrar no Linx: vê o que falta na planilha (só semanas depois da última que já está lá)
export async function planejar(env, hoje = hojeBR()) {
  const quer = escolha(env, hoje);
  const fechados = periodosFechados(hoje, 6);
  const est = await planilha(env, { acao: "estado" });
  const tem = new Set(est.vendas);
  const ultimo = fechados.findIndex((p) => tem.has(idPeriodo(p)));
  const novos = ultimo < 0 ? fechados : fechados.slice(0, ultimo);
  const atual = quer.de ? periodoEscolhido(quer, est.vendas) : quer.tipo ? { ...fechados.find((p) => p.tipo === quer.tipo), escolhido: true } : fechados[0];
  return { atual, ler: [atual, ...novos.filter((p) => idPeriodo(p) !== idPeriodo(atual))] };
}
export async function gravarNaPlanilha(env, plano, vendas, estoque) {
  const periodos = plano.ler.map((p, i) => ({ ...p, vendas: vendas[i].map((x) => [x.nome, x.q]) })).reverse();
  periodos[periodos.length - 1].estoque = estoque.itens.filter((x) => x.q).map((x) => [x.cod, x.nome, x.q]);
  const terca = plano.atual.terca || semanaDaPlanilha(plano.atual.de).terca;
  const r = await planilha(env, { acao: "gravar", periodos, calcular: { tipo: plano.atual.tipo, previsao: semanaDaPlanilha(iso(terca + 7 * DIA)).semana } });
  // se a pessoa escolheu a compra e a planilha não aceitou os números novos, o carrinho sairia com os velhos
  const meu = (r.periodos || []).find((p) => p.semana === plano.atual.semana && p.tipo === plano.atual.tipo) || {};
  if (plano.atual.escolhido && /pessoa/.test((meu.vendas || "") + (meu.estoque || ""))) throw new ErroEscolha("a planilha desta compra já estava preenchida à mão, e eu não troquei os números");
  return r;
}
export function mensagemCompras(plano, r) {
  const d = (x) => x.slice(8, 10) + "/" + x.slice(5, 7), s = r.sugestao, p = plano.atual;
  const L = [`🛒 *Compra ${p.tipo} pronta na planilha*`, `Vendas de ${d(p.de)} a ${d(p.ate)} + ${s.pct}%`, `${s.itens} produtos, ${s.caixas} caixas`];
  if (s.semCaixa) L.push(`⚠️ ${s.semCaixa} produto(s) sem UNIDADES/CX na aba de_para: a caixa foi contada como 1 unidade.`);
  if ((r.periodos || []).some((x) => /pessoa/.test((x.vendas || "") + (x.estoque || "")))) L.push("ℹ️ Alguma parte já estava preenchida à mão e não foi trocada.");
  return L.join("\n");
}
