// Liga cada produto do Zé ao mesmo produto do iFood e acha os que estão ligados num app e desligados no outro.
// Ordem da ligação: 1) vínculo escrito à mão em produtos-vinculos.json  2) mesmo EAN  3) nome parecido
// (mesmas palavras, mesmo tamanho – 350ml, 1l, 2kg – e mesma quantidade no pacote).
// Na dúvida, NÃO avisa: é melhor deixar passar um do que encher o WhatsApp de aviso errado.
// Não acessa nada: só recebe as listas e devolve o resultado.

const semAcento = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
// 18/12: só vale EAN com dígito verificador certo (ex.: o vinho do Zé com 78044113000922, um "1" a mais, ligava com outro vinho)
export const eanValido = (d) => {
  if (!/^\d{8,14}$/.test(d)) return false;
  let soma = 0;
  for (let i = d.length - 2, p = 3; i >= 0; i--, p = p === 3 ? 1 : 3) soma += Number(d[i]) * p;
  return (10 - (soma % 10)) % 10 === Number(d[d.length - 1]);
};
export const eanLimpo = (e) => { const d = String(e || "").replace(/\D/g, "").replace(/^0+/, ""); return d.length >= 7 && eanValido(d) ? d : ""; };

const PARADAS = new Set("de da do das dos com e em para p c s sem o a un und unid unidade unidades descartavel".split(" "));
const SINONIMOS = { lt: "lata", latas: "lata", ln: "longneck", long: "longneck", neck: "", gfa: "garrafa", gf: "garrafa", cerv: "cerveja", refri: "refrigerante", refrig: "refrigerante", pct: "pacote", pc: "pacote", cx: "caixa", fardo: "pacote", pack: "pacote", s: "", aguardente: "cachaca", rose: "rose", lays: "lays", lay: "lays" };
// palavras que só dizem o TIPO ou a embalagem (o iFood costuma pôr, o Zé não): valem pouco na comparação
export const GENERICAS = new Set(("cerveja cervejas nacional importado importada lata sleek garrafa pet vidro longneck refrigerante salgadinho bebida mista isotonico energetico " +
  "energy drink vinho chileno chilena argentino argentina portugues portuguesa bras chi arg mex por embalagem pacote caixa sabor drops bala goma mascar chiclete " +
  "mineral pronto beber uht lactea envelhecido aperitivo composto tradicional frito frita vegetal filtrado " +
  "saco elma chips puro malte economico unidade litro barra tablete destilado escoces blended edition mestre premium").split(" "));
// palavras que, se um nome tem uma e o outro tem OUTRA do mesmo grupo, são produtos diferentes
const CONFLITOS = [
  ["vodka", "gin", "whisky", "rum", "cachaca", "licor", "conhaque", "tequila", "vinho", "espumante", "cerveja", "refrigerante", "suco", "agua", "energetico", "isotonico", "chocolate", "salgadinho", "batata", "biscoito", "cookie", "bombom", "bala", "sorvete", "picole", "iogurte", "queijo"],
  ["tinto", "branco", "rose"],
  ["comgaz", "semgaz"],
];
const TIPOS = new Set(CONFLITOS[0]);
// palavras que mudam o produto mesmo sozinhas: se só um dos nomes tem, são produtos diferentes
const VARIANTES = ["zero", "semalcool", "malzbier", "frisante", "suave", "seco", "brut", "demi", "ipa", "weiss", "stout", "light", "black", "twist", "ultra", "duplo", "chopp", "extra", "pink", "puro", "blue", "purple", "fire", "honey", "apple", "sweet", "gold", "prata", "ouro", "verde", "ice", "mini",
  // sabores
  "limao", "laranja", "uva", "morango", "melancia", "cereja", "menta", "mentol", "hortela", "churrasco", "cebola", "queijo", "maca", "maracuja", "melao", "amora", "pitaya", "coco", "mel", "cream",
  "pessego", "abacaxi", "manga", "framboesa", "raspberry", "tropical", "frutas", "fruit", "baunilha", "caramelo", "bacon", "pimenta", "requeijao", "tangerina", "mix", "citrus", "acai", "kiwi", "pera", "tutti"];
// uvas do vinho: se cada nome tem uma uva que o outro não tem, são vinhos diferentes
const UVAS = ["cabernet", "sauvignon", "blanc", "merlot", "carmenere", "malbec", "chardonnay", "syrah", "shiraz", "viognier", "pinot", "noir", "grigio", "moscatel", "tannat", "tempranillo", "torrontes", "torronte", "riesling", "bonarda", "lambrusco", "pedro", "jimenez"];
export function conflita(A, B) {
  for (const g of CONFLITOS) {
    const a = g.filter((p) => A.has(p)), b = g.filter((p) => B.has(p));
    if (a.length && b.length && !a.some((p) => b.includes(p))) return true;
  }
  for (const v of VARIANTES) if (A.has(v) !== B.has(v)) return true;
  if (UVAS.some((u) => A.has(u) && !B.has(u)) && UVAS.some((u) => B.has(u) && !A.has(u))) return true;
  return false;
}

// separa o nome em: palavras, tamanho (em ml ou g) e quantidade no pacote
export function analisarNome(nome) {
  let t = semAcento(nome).replace(/['’`´]/g, "").replace(/(\d),(\d)/g, "$1.$2").replace(/[^a-z0-9. ]+/g, " ");
  let tamanho = null, qtd = 1;
  // tamanhos: 350ml, 1l, 1.5 l, 2 litros, 600 g, 1kg
  t = t.replace(/(\d+(?:\.\d+)?)\s*(ml|l|lt|lts|litro|litros|g|gr|grs|kg)\b/g, (_, n, u) => {
    const v = Number(n);
    const val = /^(l|lt|lts|litro|litros)$/.test(u) ? v * 1000 : u === "kg" ? v * 1000 : v;
    const tipo = /^(g|gr|grs|kg)$/.test(u) ? "g" : "ml";
    tamanho = Math.round(val) + tipo; // vale o ÚLTIMO tamanho do nome (ex.: "Iogurte 15g de proteína 250ml" = 250ml)
    return " ";
  });
  // quantidade: "c/12", "com 12", "12 unidades", "pack 6", "12x", "x12", "cx 12", "12 latas"
  const pq = t.match(/\b(?:c|com|pack|pacote|cx|caixa|fardo|kit|x)\s*\/?\s*(\d{1,3})\b/) || t.match(/\b(\d{1,3})\s*(?:x|un|und|unid|unidades|latas|garrafas|long ?necks?)\b/);
  if (pq && Number(pq[1]) > 1 && Number(pq[1]) <= 48) { qtd = Number(pq[1]); t = t.replace(pq[0], " "); }
  // "com gás" × "sem gás", "sem álcool", "sem açúcar" mudam o produto: viram uma palavra só
  t = t.replace(/\b(com|sem)\s+(gas|alcool|acucar|lactose|gluten)\b/g, "$1$2").replace(/\b(com|sem)gas\b/g, "$1gaz");
  t = t.replace(/\bsemacucar\b|\bdiet\b|\bsugarfree\b/g, "zero").replace(/\bsugar\s+free\b/g, "zero");
  // números que sobraram (ex.: "12 anos", "Beefeater 24", "51") fazem parte do nome e contam
  const palavras = t.split(/\s+/).map((p) => (p.length > 4 && /[^s]s$/.test(p) ? p.slice(0, -1) : p)).map((p) => (p in SINONIMOS ? SINONIMOS[p] : p)).filter((p) => p && !PARADAS.has(p) && p !== "." && (p.length > 1 || /\d/.test(p)));
  return { palavras: [...new Set(palavras)], tamanho, qtd };
}

// nota de 0 a 1: palavras em comum, com desconto forte para palavra que só o Zé tem (é outro sabor/versão)
// e desconto menor para palavra que só o iFood tem (o iFood descreve mais: "Cerveja", "Lata", "Elma Chips"…)
const PESO_SO_ZE = 1.5; // palavra que só o Zé tem pesa mais (costuma ser a marca ou o sabor)
function nota(a, b, peso) {
  if (a.tamanho && b.tamanho && a.tamanho !== b.tamanho) return 0;
  if (a.qtd !== b.qtd) return 0;
  const A = new Set(a.palavras), B = new Set(b.palavras);
  if (conflita(A, B)) return 0;
  let comum = 0, soA = 0, soB = 0;
  for (const p of A) { const w = peso(p); if (B.has(p)) comum += w; else soA += w; }
  for (const p of B) if (!A.has(p)) soB += peso(p);
  if (!comum) return 0;
  let s = comum / (comum + PESO_SO_ZE * soA + 0.5 * soB);
  if (!a.tamanho !== !b.tamanho) s *= 0.85; // um tem tamanho e o outro não
  return s;
}

// zeLista: [{id, nome, ean, ativo}] · ifoodLista: [{id, nome, ean, ativo}] · vinculos: conteúdo de produtos-vinculos.json
// Cada produto do Zé fica ligado a um GRUPO do iFood: o melhor parecido e os quase iguais a ele (o iFood às vezes tem
// o mesmo produto cadastrado 2 vezes). Para o iFood, o produto está ligado se QUALQUER um do grupo estiver ligado.
export function ligarProdutos(zeLista, ifoodLista, vinculos = {}, opc = {}) {
  const LIMITE = opc.limite ?? 0.6, FOLGA = opc.folga ?? 0.06;
  const manual = vinculos.vinculos || {};
  const ignorar = new Set((vinculos.ignorar || []).map(String));
  const porEan = new Map(), porId = new Map();
  for (const f of ifoodLista) {
    const e = eanLimpo(f.ean); if (e && !porEan.has(e)) porEan.set(e, f);
    porId.set(String(f.id), f);
    if (f.ean) porId.set(String(f.ean), f); // aceita o EAN do iFood como está (ex.: SM00201072063)
  }
  // peso das palavras: as que aparecem em muitos produtos valem menos; as que só dizem o tipo valem bem pouco
  const freq = new Map();
  const anIfood = ifoodLista.map((f) => { const a = analisarNome(f.nome); a.palavras.forEach((p) => freq.set(p, (freq.get(p) || 0) + 1)); return a; });
  const N = ifoodLista.length || 1;
  const peso = (p) => Math.log(1 + N / (1 + (freq.get(p) || 0))) * (GENERICAS.has(p) ? 0.15 : TIPOS.has(p) ? 0.3 : 1);
  const indice = new Map();
  anIfood.forEach((a, i) => a.palavras.forEach((p) => { if (!GENERICAS.has(p)) { if (!indice.has(p)) indice.set(p, []); indice.get(p).push(i); } }));

  const pares = [], semPar = [], ignorados = [], eanSuspeitos = [];
  for (const z of zeLista) {
    if (ignorar.has(String(z.id)) || ignorar.has(String(z.nome)) || z.naoLiga) { ignorados.push(z); continue; }
    const m = manual[String(z.id)] ?? manual[String(z.nome)];
    if (m === null || m === "") { ignorados.push(z); continue; }
    if (m) {
      const lista = (Array.isArray(m) ? m : [m]).map((v) => porId.get(String(v)) || porEan.get(eanLimpo(v))).filter(Boolean);
      if (lista.length) { pares.push({ ze: z, ifood: lista[0], grupo: lista, como: "vínculo manual" }); continue; }
    }
    const e = eanLimpo(z.ean);
    const a = analisarNome(z.nome);
    if (e && porEan.has(e)) {
      const f = porEan.get(e);
      // 18/12: mesmo EAN mas tamanho/sabor/quantidade diferentes = um dos dois apps tem o código de outro produto.
      // Não compara status por esse par (avisa "conferir código de barras") e tenta achar o par pelo nome.
      if (eanSuspeito(a, analisarNome(f.nome))) eanSuspeitos.push({ ze: z, ifood: f, ean: e });
      else {
        // 18/12: o iFood costuma ter o MESMO produto cadastrado 2x (ex.: Campari 900ml com o EAN, desligado, e
        // "Campari 998ml" ligado). Junta ao grupo os parecidos pelo nome: só é diferença se TODOS estiverem desligados.
        const cand = new Set();
        a.palavras.forEach((p) => (indice.get(p) || []).forEach((i) => cand.add(i)));
        const extra = [...cand].map((i) => ({ i, s: nota(a, anIfood[i], peso) })).filter((x) => ifoodLista[x.i] !== f && (x.s >= LIMITE || (x.s > 0 && a.tamanho && anIfood[x.i].tamanho === a.tamanho && anIfood[x.i].palavras.every((p) => GENERICAS.has(p) || a.palavras.includes(p)))))
          .sort((x, y) => y.s - x.s).slice(0, 3).map((x) => ifoodLista[x.i]);
        pares.push({ ze: z, ifood: f, grupo: [f, ...extra], como: "EAN" });
        continue;
      }
    }
    const cand = new Set();
    a.palavras.forEach((p) => (indice.get(p) || []).forEach((i) => cand.add(i)));
    const notas = [...cand].map((i) => ({ i, s: nota(a, anIfood[i], peso) })).filter((x) => x.s > 0).sort((x, y) => y.s - x.s);
    const melhor = notas[0];
    if (melhor && melhor.s >= LIMITE) {
      const grupo = notas.filter((x) => x.s >= LIMITE && x.s >= melhor.s - FOLGA).slice(0, 4).map((x) => ifoodLista[x.i]);
      pares.push({ ze: z, ifood: ifoodLista[melhor.i], grupo, como: "nome", nota: Math.round(melhor.s * 100) / 100 });
    } else semPar.push({ ze: z, palpite: melhor ? { nome: ifoodLista[melhor.i].nome, ean: ifoodLista[melhor.i].ean, nota: Math.round(melhor.s * 100) / 100 } : null });
  }
  return { pares, semPar, ignorados, eanSuspeitos };
}
// tamanho diferente (mais de 20%, ex.: 45g × 70g; 57g × 68g e 33g × 32g passam), quantidade diferente ou sabor/versão diferente
export function eanSuspeito(a, b) {
  const num = (t) => (t ? { v: parseInt(t, 10), u: t.replace(/\d+/g, "") } : null);
  const ta = num(a.tamanho), tb = num(b.tamanho);
  if (ta && tb && (ta.u !== tb.u || Math.abs(ta.v - tb.v) / Math.max(ta.v, tb.v) > 0.2)) return true;
  if (a.qtd !== b.qtd) return true;
  // sabor/uva: só quando CADA lado tem um que o outro não tem (ex.: Requeijão × Queijo Suíço, Cabernet × Merlot).
  // O iFood costuma escrever mais ("sem açúcar", "seco"), então palavra a mais só de um lado não conta.
  const A = new Set(a.palavras), B = new Set(b.palavras);
  const so = (X, Y) => SABORES_EAN.some((p) => X.has(p) && !Y.has(p));
  return so(A, B) && so(B, A);
}
const SABORES_EAN = ["requeijao", "queijo", "churrasco", "cebola", "morango", "limao", "laranja", "uva", "melancia", "maracuja", "abacaxi", "pessego", "manga", "baunilha", "chocolate", "leite", "black", "branco", "bacon", "pimenta", "menta", "hortela", "coco",
  "cabernet", "merlot", "malbec", "carmenere", "chardonnay", "syrah", "shiraz", "tannat", "pinot", "moscatel", "blanc", "rose", "tinto"];

// ligadoZe: ligado no Zé e nenhum do grupo ligado no iFood
// ligadoIfood: produto ligado no iFood cujos pares no Zé estão TODOS desligados
export function ifoodCentavo(f) {
  const v = parseFloat(String((f && f.preco) || "").replace(/[^\d.,]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  return Number.isFinite(v) && v > 0 && v <= 0.01;
}
export function divergencias(pares) {
  const ligadoZe = [], ligadoIfood = [];
  const zePorIfood = new Map();
  for (const p of pares) for (const f of p.grupo || [p.ifood]) { if (!zePorIfood.has(f.id)) zePorIfood.set(f.id, { f, ps: [] }); zePorIfood.get(f.id).ps.push(p); }
  for (const p of pares) {
    const g = p.grupo || [p.ifood];
    // iFood por R$ 0,01 = "Item bloqueado" pelo próprio iFood: fica desligado lá de propósito, não é erro (Tálisson 18/12).
    // Só conta como erro se houver no iFood um par com preço normal e todos desligados.
    const reais = g.filter((f) => !ifoodCentavo(f));
    if (p.ze.ativo === true && reais.length && reais.every((f) => f.ativo === false)) ligadoZe.push(p);
  }
  for (const { f, ps } of zePorIfood.values()) {
    if (f.ativo !== true) continue;
    if (ps.every((p) => p.ze.ativo === false)) {
      const p = ps.find((q) => q.ifood.id === f.id) || ps[0];
      ligadoIfood.push({ ...p, ifood: f });
    }
  }
  return { ligadoZe, ligadoIfood };
}

// junta o catálogo inteiro (lido 1x por dia) com a lista "Em venda" (lida de 30 em 30 min):
// quem está na lista Em venda = ligado; quem está só no catálogo = desligado
// Se o catálogo inteiro for mais novo que a lista "Em venda", vale o ligado/desligado que veio nele.
export function montarIfood(dados) {
  const t = (x) => (x?.quando ? Date.parse(x.quando) || 0 : 0);
  const todos = dados.todos?.itens || [];
  // 18/12: lista "Em venda" que parou no meio (completo=false) deixaria quase tudo "desligado" → não usa
  if (todos.length && (t(dados.todos) >= t(dados.ativos) || dados.ativos?.completo === false)) return todos.map((x) => ({ ...x }));
  const ativos = dados.ativos?.itens || [];
  const ligados = new Set(ativos.map((x) => x.id));
  const mapa = new Map();
  for (const x of todos) mapa.set(x.id, { ...x, ativo: ligados.has(x.id) });
  for (const x of ativos) mapa.set(x.id, { ...x, ativo: true });
  return [...mapa.values()];
}
