// Bebidas gelando: acha, para cada item da nota fiscal, qual produto do Zé e do iFood ele é.
// Ordem: 1) escolha feita no site (vínculo)  2) mesmo EAN no iFood (+ os pares do Zé desse produto)  3) nome parecido.
// Não liga nada: só devolve os alvos e a certeza. Quem liga é o robo_produtos.mjs (Zé) e a extensão (iFood).
import { analisarNome, conflita, eanLimpo, GENERICAS } from "./produtos_comparar.mjs";

// abreviações comuns nas notas dos fornecedores
const ABREV = {
  beb: "bebida", bebs: "bebida", guar: "guarana", gua: "guarana", ant: "antarctica", antarc: "antarctica", antartica: "antarctica",
  ref: "refrigerante", refr: "refrigerante", ag: "agua", agu: "agua", min: "mineral", hein: "heineken", heinek: "heineken",
  ret: "retornavel", orig: "original", choc: "chocolate", vh: "vinho", vho: "vinho", esp: "espumante", cerv: "cerveja", cer: "cerveja",
  energ: "energetico", ener: "energetico", isot: "isotonico", sch: "schweppes", bud: "budweiser", stel: "stella", spat: "spaten",
  sh: "", fd: "", fdo: "", un: "", und: "", emb: "", np: "", ow: "", tp: "", pt: "", "1x": "",
};
// 29/12: palavras que o fornecedor põe na nota e não dizem qual é o produto (embalagem, caixa, palete).
// Das 49 linhas das notas da Disfrota de 28/12, só 6 eram reconhecidas por causa delas.
const EMBALAGEM = /\b(?:six[\s-]*pack|fridge\s*pack|sp\s+basket|npal|shrink|sleek|cartao|cart|caixa|cx|sh|np|arte|envelope|novo|vd|vidro|one\s*way|ow|n)\b/g;
// o mesmo produto com dois jeitos de escrever: vale para a nota e para as listas do Zé e do iFood
function mesmoNome(nome) {
  return String(nome || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\bpuro\s+malte\b/g, " ")
    .replace(/\bcorona\s+extra\b/g, "corona").replace(/\bbrahma\s+chopp\b/g, "brahma").replace(/\bskol\s+beats\b/g, "beats")
    .replace(/\bpepsi\s+cola\b|\bcola\s+pepsi\b/g, "pepsi").replace(/\bguarana\s+chp\b/g, "guarana").replace(/\bsmirnoff\s+original\b/g, "smirnoff").replace(/\boriginal\s+pilsen\b/g, "original")
    .replace(/\bmichelob\s+sleek\b/g, "michelob").replace(/\blimonade\b/g, "lemonade").replace(/\bnachos?\b/g, "nacho")
    .replace(/\bapenas\s+o\s+liquido\b|\bcom\s+vasilhame(?:\s+incluso)?\b|\bone\s*way\b|\bsleek\b/g, " ");
}
// lata e long neck do mesmo tamanho (Beats 269 ml) são produtos diferentes
const recipiente = (nome) => { const t = " " + String(nome || "").toLowerCase() + " "; return /\blong\s*neck\b|\bln\b/.test(t) ? "ln" : /\blatas?\b|\blt\b(?!\s*$)/.test(t) ? "lata" : ""; };
function limparNota(nome) {
  let t = mesmoNome(nome)
    .replace(/\b(s|c)\s*\/\s*g[aá]s\b/g, (m, a) => (a === "s" ? " sem gas " : " com gas "))
    .replace(/\b(c|cx|sh|fd|pack|pct|pc)\s*\/?\s*\d{1,3}\s*(un|und|x)?\b/g, " ") // quantidade da caixa: não importa
    .replace(/\b\d{1,3}\s*x\s*(?=\d)/g, " ") // "12x350ml"
    .replace(EMBALAGEM, " ")
    .replace(/\bc\s*\/?\s*\d{0,3}\b/g, " ") // sobrou "c 8", "c12"
    .replace(/(\d)(ml|l|lt|g|kg)\b/g, "$1 $2");
  t = t.split(/\s+/).map((p) => (p in ABREV ? ABREV[p] : p)).join(" ");
  return t;
}

// peso de cada palavra: rara na lista = vale mais; palavra que só diz o tipo vale pouco
function preparar(lista) {
  const an = lista.map((x) => ({ ...analisarNome(mesmoNome(x.nome)), rec: recipiente(x.nome) }));
  const freq = new Map();
  an.forEach((a) => a.palavras.forEach((p) => freq.set(p, (freq.get(p) || 0) + 1)));
  const N = lista.length || 1;
  const peso = (p) => Math.log(1 + N / (1 + (freq.get(p) || 0))) * (GENERICAS.has(p) ? 0.15 : 1);
  const indice = new Map();
  an.forEach((a, i) => a.palavras.forEach((p) => { if (!GENERICAS.has(p)) { if (!indice.has(p)) indice.set(p, []); indice.get(p).push(i); } }));
  const porEan = new Map();
  lista.forEach((x) => { const e = eanLimpo(x.ean); if (e) (porEan.get(e) || porEan.set(e, []).get(e)).push(x); });
  return { lista, an, peso, indice, porEan };
}
const TIPO = new Set("vodka gin whisky rum cachaca licor conhaque tequila vinho espumante agua chocolate salgadinho batata biscoito".split(" "));
// nota de 0 a 1 (a quantidade do pacote NÃO conta: chegou a caixa, liga a unidade e o pacote)
function nota(a, b, peso) {
  if (a.tamanho && b.tamanho && a.tamanho !== b.tamanho) return 0;
  if (a.rec && b.rec && a.rec !== b.rec) return 0;
  const A = new Set(a.palavras), B = new Set(b.palavras);
  if (conflita(A, B)) return 0;
  let comum = 0, soA = 0, soB = 0;
  for (const p of A) { const w = peso(p); if (B.has(p)) comum += w; else soA += w; }
  for (const p of B) if (!A.has(p)) soB += peso(p) * (TIPO.has(p) ? 0.15 : 1); // a nota não diz "vodka", só "Smirnoff"
  if (!comum) return 0;
  let s = comum / (comum + 0.8 * soA + 0.8 * soB);
  if (!a.tamanho !== !b.tamanho) s *= 0.85;
  return s;
}
function parecidos(nomeNota, P) {
  const a = { ...analisarNome(limparNota(nomeNota)), rec: recipiente(nomeNota) };
  const cand = new Set();
  a.palavras.forEach((p) => (P.indice.get(p) || []).forEach((i) => cand.add(i)));
  return [...cand].map((i) => ({ x: P.lista[i], s: nota(a, P.an[i], P.peso) })).filter((c) => c.s > 0.3).sort((m, n) => n.s - m.s);
}
const ALTA = 0.75, FOLGA = 0.06;
const alvo = (x, certeza) => ({ id: String(x.id), nome: x.nome, certeza });
const pct = (s) => Math.round(s * 100) + "%";

// ze/ifood: listas [{id, nome, ean, ativo}] · pares: saída de ligarProdutos (Zé↔iFood) · vinculos: do site
// nomes: o que a loja ensinou na tela "Ativar/desativar produtos", por código do Linx: { cod: { ze: {ids} | {nao}, ifood: … } }
export function prepararListas(ze, ifood) { return { Z: preparar(ze), F: preparar(ifood) }; }
export function acharPar(item, { Z, F }, pares, vinculos, nomes = {}) {
  const v = vinculos[item.vkey];
  if (v) return { ze: v.ze || [], ifood: v.ifood || [], como: "escolha do site" };
  const e = eanLimpo(item.ean);
  const ens = (e && (nomes[e] || nomes["0" + e] || nomes[String(item.ean)])) || {};
  const ensinado = (app, P) => {
    const x = ens[app];
    if (!x) return null;
    if (x.nao) return [];
    const l = (x.ids || []).map((id) => P.lista.find((y) => String(y.id) === String(id))).filter(Boolean).map((y) => alvo(y, "ensinado"));
    return l.length ? l : null;
  };
  const pz = parecidos(item.nome, Z), pf = parecidos(item.nome, F);
  const rec = recipiente(item.nome);
  const grupo = (l) => {
    if (!l[0] || l[0].s < ALTA) return [];
    let g = l.filter((c) => c.s >= ALTA && c.s >= l[0].s - FOLGA);
    if (rec && g.some((c) => recipiente(c.x.nome) === rec)) g = g.filter((c) => recipiente(c.x.nome) === rec);
    return g.slice(0, 4).map((c) => alvo(c.x, pct(c.s)));
  };
  // par já conhecido Zé ↔ iFood; o fraco (nome com menos de 70%) não vale
  const bons = pares.filter((p) => p.como !== "nome" || p.nota >= 0.7);
  const ids = (l) => new Set(l.map((x) => String(x.id)));
  const serve = (x) => { const r = recipiente(x.nome); return !rec || !r || r === rec; };
  const zeDoIfood = (l) => { const s = ids(l); return [...new Map(bons.filter((p) => (p.grupo || [p.ifood]).some((f) => s.has(String(f.id))) && serve(p.ze)).map((p) => [String(p.ze.id), alvo(p.ze, "par")])).values()].slice(0, 4); };
  const ifoodDoZe = (l) => { const s = ids(l); return [...new Map(bons.filter((p) => s.has(String(p.ze.id))).flatMap((p) => p.grupo || [p.ifood]).filter(serve).map((f) => [String(f.id), alvo(f, "par")])).values()].slice(0, 4); };
  const como = [];
  // 1) o que a loja ensinou  2) mesmo EAN no iFood  3) nome parecido  4) o par do que já foi achado no outro app
  let ze = ensinado("ze", Z), ifood = ensinado("ifood", F);
  if (ze || ifood) como.push("ensinado na loja");
  if (!ifood && e && F.porEan.get(e)) { ifood = F.porEan.get(e).map((x) => alvo(x, "EAN")); como.push("EAN"); }
  if (!ze && ifood && ifood.length) { const l = zeDoIfood(ifood); if (l.length) ze = l; }
  if (!ze) { const l = grupo(pz); if (l.length) { ze = l; como.push("nome"); } }
  if (!ifood) { const l = grupo(pf); if (l.length) { ifood = l; if (!como.includes("nome")) como.push("nome"); } }
  if (!ifood && ze && ze.length) { const l = ifoodDoZe(ze); if (l.length) ifood = l; }
  if (!ze && ifood && ifood.length) { const l = zeDoIfood(ifood); if (l.length) ze = l; }
  const cand = { ze: pz.slice(0, 6).map((c) => alvo(c.x, pct(c.s))), ifood: pf.slice(0, 6).map((c) => alvo(c.x, pct(c.s))) };
  // achou em um app: vale. No outro ou não tem, ou fica para a loja escolher na tela
  if ((ze && ze.length) || (ifood && ifood.length) || (ze && ifood)) return { ze: ze || [], ifood: ifood || [], como: como.join(" e "), cand };
  return { semPar: true, cand };
}
