// Liga cada produto do Zé ao mesmo produto do iFood e acha os que estão ligados num app e desligados no outro.
// Ordem da ligação: 1) vínculo escrito à mão em produtos-vinculos.json  2) mesmo EAN  3) nome parecido
// (mesmas palavras, mesmo tamanho – 350ml, 1l, 2kg – e mesma quantidade no pacote).
// Não acessa nada: só recebe as listas e devolve o resultado.

const semAcento = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
export const eanLimpo = (e) => { const d = String(e || "").replace(/\D/g, "").replace(/^0+/, ""); return d.length >= 7 ? d : ""; };

const PARADAS = new Set("de da do das dos com e em para p c s sem un und unid unidade unidades garrafa descartavel".split(" "));
const SINONIMOS = { lt: "lata", latas: "lata", ln: "longneck", long: "longneck", neck: "", gfa: "garrafa", gf: "garrafa", cerv: "cerveja", refri: "refrigerante", refrig: "refrigerante", pct: "pacote", pc: "pacote", cx: "caixa", fardo: "pacote", pack: "pacote", zero: "zero", s: "" };

// separa o nome em: palavras, tamanho (em ml ou g) e quantidade no pacote
export function analisarNome(nome) {
  let t = semAcento(nome).replace(/(\d),(\d)/g, "$1.$2").replace(/[^a-z0-9. ]+/g, " ");
  let tamanho = null, qtd = 1;
  // tamanhos: 350ml, 1l, 1.5 l, 2 litros, 600 g, 1kg
  t = t.replace(/(\d+(?:\.\d+)?)\s*(ml|l|lt|lts|litro|litros|g|gr|grs|kg)\b/g, (_, n, u) => {
    const v = Number(n);
    const val = /^(l|lt|lts|litro|litros)$/.test(u) ? v * 1000 : u === "kg" ? v * 1000 : v;
    const tipo = /^(g|gr|grs|kg)$/.test(u) ? "g" : "ml";
    if (!tamanho) tamanho = Math.round(val) + tipo;
    return " ";
  });
  // quantidade: "c/12", "com 12", "12 unidades", "pack 6", "12x", "x12", "cx 12", "12 latas"
  const pq = t.match(/\b(?:c|com|pack|pacote|cx|caixa|fardo|kit|x)\s*\/?\s*(\d{1,3})\b/) || t.match(/\b(\d{1,3})\s*(?:x|un|und|unid|unidades|latas|garrafas|long ?necks?)\b/);
  if (pq && Number(pq[1]) > 1 && Number(pq[1]) <= 48) { qtd = Number(pq[1]); t = t.replace(pq[0], " "); }
  // "com gás" × "sem gás", "sem álcool", "sem açúcar" mudam o produto: viram uma palavra só
  t = t.replace(/\b(com|sem)\s+(gas|alcool|acucar|lactose|gluten)\b/g, "$1$2");
  t = t.replace(/\bsemacucar\b|\bdiet\b/g, "zero");
  const palavras = t.split(/\s+/).map((p) => (p in SINONIMOS ? SINONIMOS[p] : p)).filter((p) => p && !PARADAS.has(p) && !/^\d+(\.\d+)?$/.test(p) && p.length > 1);
  return { palavras: [...new Set(palavras)], tamanho, qtd };
}

function nota(a, b, peso) {
  if (a.tamanho && b.tamanho && a.tamanho !== b.tamanho) return 0;
  if (a.qtd !== b.qtd) return 0;
  const B = new Set(b.palavras);
  let comum = 0, total = 0;
  const todas = new Set([...a.palavras, ...b.palavras]);
  for (const p of todas) {
    const w = peso(p);
    total += w;
    if (B.has(p) && a.palavras.includes(p)) comum += w;
  }
  let s = total ? comum / total : 0;
  if (!a.tamanho !== !b.tamanho) s *= 0.85; // um tem tamanho e o outro não
  return s;
}

// zeLista: [{id, nome, ean, ativo}] · ifoodLista: [{id, nome, ean, ativo}] · vinculos: conteúdo de produtos-vinculos.json
export function ligarProdutos(zeLista, ifoodLista, vinculos = {}, opc = {}) {
  const LIMITE = opc.limite ?? 0.6, FOLGA = opc.folga ?? 0.08;
  const manual = vinculos.vinculos || {};
  const ignorar = new Set((vinculos.ignorar || []).map(String));
  const porEan = new Map(), porId = new Map();
  for (const f of ifoodLista) {
    const e = eanLimpo(f.ean); if (e && !porEan.has(e)) porEan.set(e, f);
    porId.set(String(f.id), f);
    if (f.ean) porId.set(String(f.ean), f); // aceita o EAN do iFood como está (ex.: SM00201072063)
  }
  // peso das palavras: as que aparecem em muitos produtos (cerveja, lata…) valem menos
  const freq = new Map();
  const anIfood = ifoodLista.map((f) => { const a = analisarNome(f.nome); a.palavras.forEach((p) => freq.set(p, (freq.get(p) || 0) + 1)); return a; });
  const N = ifoodLista.length || 1;
  const peso = (p) => Math.log(1 + N / (1 + (freq.get(p) || 0)));
  const indice = new Map();
  anIfood.forEach((a, i) => a.palavras.forEach((p) => { if (!indice.has(p)) indice.set(p, []); indice.get(p).push(i); }));

  const pares = [], semPar = [], ignorados = [];
  for (const z of zeLista) {
    if (ignorar.has(String(z.id)) || ignorar.has(String(z.nome))) { ignorados.push(z); continue; }
    const m = manual[String(z.id)] ?? manual[String(z.nome)];
    if (m === null || m === "") { ignorados.push(z); continue; }
    if (m) { const f = porId.get(String(m)) || porEan.get(eanLimpo(m)); if (f) { pares.push({ ze: z, ifood: f, como: "vínculo manual" }); continue; } }
    const e = eanLimpo(z.ean);
    if (e && porEan.has(e)) { pares.push({ ze: z, ifood: porEan.get(e), como: "EAN" }); continue; }
    const a = analisarNome(z.nome);
    const cand = new Set();
    a.palavras.forEach((p) => (indice.get(p) || []).forEach((i) => cand.add(i)));
    let melhor = null, seg = 0;
    for (const i of cand) {
      const s = nota(a, anIfood[i], peso);
      if (!melhor || s > melhor.s) { if (melhor) seg = Math.max(seg, melhor.s); melhor = { i, s }; } else seg = Math.max(seg, s);
    }
    if (melhor && melhor.s >= LIMITE && melhor.s - seg >= FOLGA) pares.push({ ze: z, ifood: ifoodLista[melhor.i], como: "nome", nota: Math.round(melhor.s * 100) / 100 });
    else semPar.push({ ze: z, palpite: melhor ? { nome: ifoodLista[melhor.i].nome, ean: ifoodLista[melhor.i].ean, nota: Math.round(melhor.s * 100) / 100 } : null });
  }
  // o mesmo produto do iFood ligado a dois do Zé: fica só o de ligação mais forte (EAN/manual vencem nome)
  const forca = (p) => (p.como === "nome" ? p.nota : 2);
  const dono = new Map();
  for (const p of pares) { const k = p.ifood.id; if (!dono.has(k) || forca(p) > forca(dono.get(k))) dono.set(k, p); }
  const final = [];
  for (const p of pares) { if (dono.get(p.ifood.id) === p) final.push(p); else semPar.push({ ze: p.ze, palpite: { nome: p.ifood.nome, ean: p.ifood.ean, nota: p.nota, obs: "outro produto do Zé ficou com este" } }); }
  return { pares: final, semPar, ignorados };
}

export function divergencias(pares) {
  const ligadoZe = [], ligadoIfood = [];
  for (const p of pares) {
    if (p.ze.ativo == null || p.ifood.ativo == null) continue;
    if (p.ze.ativo && !p.ifood.ativo) ligadoZe.push(p);
    else if (!p.ze.ativo && p.ifood.ativo) ligadoIfood.push(p);
  }
  return { ligadoZe, ligadoIfood };
}

// junta o catálogo inteiro (lido 1x por dia) com a lista "Em venda" (lida de 30 em 30 min):
// quem está na lista Em venda = ligado; quem está só no catálogo = desligado
// Se o catálogo inteiro for mais novo que a lista "Em venda", vale o ligado/desligado que veio nele.
export function montarIfood(dados) {
  const t = (x) => (x?.quando ? Date.parse(x.quando) || 0 : 0);
  const todos = dados.todos?.itens || [];
  if (todos.length && t(dados.todos) >= t(dados.ativos)) return todos.map((x) => ({ ...x }));
  const ativos = dados.ativos?.itens || [];
  const ligados = new Set(ativos.map((x) => x.id));
  const mapa = new Map();
  for (const x of todos) mapa.set(x.id, { ...x, ativo: ligados.has(x.id) });
  for (const x of ativos) mapa.set(x.id, { ...x, ativo: true });
  return [...mapa.values()];
}
