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
function limparNota(nome) {
  let t = String(nome || "").toLowerCase()
    .replace(/\b(s|c)\s*\/\s*g[aá]s\b/g, (m, a) => (a === "s" ? " sem gas " : " com gas "))
    .replace(/\b(c|cx|sh|fd|pack|pct|pc)\s*\/?\s*\d{1,3}\s*(un|und|x)?\b/g, " ") // quantidade da caixa: não importa
    .replace(/\b\d{1,3}\s*x\s*(?=\d)/g, " ") // "12x350ml"
    .replace(/\bpuro\s+malte\b/g, " ")
    .replace(/(\d)(ml|l|lt|g|kg)\b/g, "$1 $2");
  t = t.split(/\s+/).map((p) => (p in ABREV ? ABREV[p] : p)).join(" ");
  return t;
}

// peso de cada palavra: rara na lista = vale mais; palavra que só diz o tipo vale pouco
function preparar(lista) {
  const an = lista.map((x) => analisarNome(String(x.nome || "").replace(/\bpuro\s+malte\b/gi, " ")));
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
// nota de 0 a 1 (a quantidade do pacote NÃO conta: chegou a caixa, liga a unidade e o pacote)
function nota(a, b, peso) {
  if (a.tamanho && b.tamanho && a.tamanho !== b.tamanho) return 0;
  const A = new Set(a.palavras), B = new Set(b.palavras);
  if (conflita(A, B)) return 0;
  let comum = 0, soA = 0, soB = 0;
  for (const p of A) { const w = peso(p); if (B.has(p)) comum += w; else soA += w; }
  for (const p of B) if (!A.has(p)) soB += peso(p);
  if (!comum) return 0;
  let s = comum / (comum + 0.8 * soA + 0.8 * soB);
  if (!a.tamanho !== !b.tamanho) s *= 0.85;
  return s;
}
function parecidos(nomeNota, P) {
  const a = analisarNome(limparNota(nomeNota));
  const cand = new Set();
  a.palavras.forEach((p) => (P.indice.get(p) || []).forEach((i) => cand.add(i)));
  return [...cand].map((i) => ({ x: P.lista[i], s: nota(a, P.an[i], P.peso) })).filter((c) => c.s > 0.3).sort((m, n) => n.s - m.s);
}
const ALTA = 0.75, FOLGA = 0.06;
const alvo = (x, certeza) => ({ id: String(x.id), nome: x.nome, certeza });
const pct = (s) => Math.round(s * 100) + "%";

// ze/ifood: listas [{id, nome, ean, ativo}] · pares: saída de ligarProdutos (Zé↔iFood) · vinculos: do site
export function prepararListas(ze, ifood) { return { Z: preparar(ze), F: preparar(ifood) }; }
export function acharPar(item, { Z, F }, pares, vinculos) {
  const v = vinculos[item.vkey];
  if (v) return { ze: v.ze || [], ifood: v.ifood || [], como: "escolha do site" };
  // 1) EAN no iFood → e os produtos do Zé ligados a ele
  const e = eanLimpo(item.ean);
  const doIfood = e ? F.porEan.get(e) || [] : [];
  if (doIfood.length) {
    const ids = new Set(doIfood.map((x) => String(x.id)));
    const zes = pares.filter((p) => (p.grupo || [p.ifood]).some((f) => ids.has(String(f.id)))).map((p) => p.ze);
    let zeAlvos = [...new Map(zes.map((z) => [String(z.id), alvo(z, "EAN")])).values()];
    if (!zeAlvos.length) {
      const pz = parecidos(doIfood[0].nome, Z);
      if (pz[0] && pz[0].s >= ALTA) zeAlvos = pz.filter((c) => c.s >= ALTA && c.s >= pz[0].s - FOLGA).slice(0, 4).map((c) => alvo(c.x, pct(c.s)));
    }
    return { ze: zeAlvos, ifood: doIfood.map((x) => alvo(x, "EAN")), como: "EAN" };
  }
  // 2) nome parecido (no Zé e no iFood, separado)
  const pz = parecidos(item.nome, Z), pf = parecidos(item.nome, F);
  const grupo = (l) => (l[0] && l[0].s >= ALTA ? l.filter((c) => c.s >= ALTA && c.s >= l[0].s - FOLGA).slice(0, 4).map((c) => alvo(c.x, pct(c.s))) : []);
  const ze = grupo(pz), ifood = grupo(pf);
  const cand = { ze: pz.slice(0, 6).map((c) => alvo(c.x, pct(c.s))), ifood: pf.slice(0, 6).map((c) => alvo(c.x, pct(c.s))) };
  // certo o bastante: achou nos dois apps (ou num só, e no outro não tem nada parecido)
  if ((ze.length || ifood.length) && (ze.length || !pz.length) && (ifood.length || !pf.length)) return { ze, ifood, como: "nome", cand };
  return { semPar: true, cand };
}
