// Liga o nome do produto na planilha (Linx) ao nome no BEES e acerta a quantidade pela caixa do BEES.
// Só casa quando não há dúvida: marca, volume, embalagem e versão (zero, duplo malte, black...) precisam bater.
const limpar = (s) => String(s || "").normalize("NFD").replace(/[^\x00-\x7f]/g, "").toLowerCase()
  .replace(/sugar\s*free/g, "sugarfree").replace(/long\s*neck/g, "longneck").replace(/duplo\s*malte/g, "duplomalte").replace(/pure\s*gold/g, "puregold")
  .replace(/['*]/g, "").replace(/(\d)\s*litros?\b/g, "$1l").replace(/(\d)\s+(ml|l|lt)\b/g, "$1$2");

export function volume(nome) {
  const m = limpar(nome).match(/(\d+(?:[.,]\d+)?)(ml|lt|l)\b/);
  if (!m) return 0;
  const n = Number(m[1].replace(",", "."));
  return Math.round(m[2] === "ml" ? n : n * 1000);
}
// palavras que não ajudam a reconhecer
const NADA = new Set(["cerveja", "refrigerante", "refrig", "garrafa", "lata", "lt", "pet", "sleek", "vidro", "caixa", "cx", "fardo", "pack", "un", "c", "c6", "com", "de", "do", "da", "o", "a", "e", "drink", "pronto", "energ", "energetico", "whisky", "vodka", "vinho", "vh", "gin", "aperitivo", "bitter", "isotonico", "mineral", "retornavel", "retor", "descartavel", "liquido", "apenas", "vasilhame", "incluso", "nacional", "9626", "regal", "cola", "pilsen", "chopp", "chileno", "deluxe", "2018", "sel", "sv", "beb"]);
// versões: se o BEES tem e a planilha não, é outro produto
const VERSAO = new Set(["zero", "cero", "duplomalte", "puregold", "black", "twist", "uva", "limao", "limoneto", "laranja", "diet", "multipack", "subzero", "green", "apple", "tropical", "senses", "red", "pink", "lemonade", "sugarfree", "suave", "seco", "ultra", "gas", "sem", "malzbier", "extra", "amora", "melancia", "maracuja", "melao", "morango", "integral", "branco", "tinto", "rose", "merlot", "malbec"]);
const palavras = (nome) => limpar(nome).replace(/\d+(?:[.,]\d+)?(ml|lt|l)\b/g, " ").replace(/caixa\s*c\/?\s*\d+\s*un.*$/, " ").split(/[^a-z0-9]+/).filter((p) => p && !NADA.has(p));

export function porCaixa(c) {
  const m = limpar(c.nome).match(/c\/?\s*(\d+)\s*un/) || [];
  if (m[1]) return Number(m[1]);
  const e = String(c.embalagem || "").match(/(\d+)\s*x\s*(\d+)/i);
  return e ? Math.max(Number(e[1]), Number(e[2])) : 1;
}
// "apenas o líquido" e garrafa de 300 são retornáveis; "vasilhame incluso" é descartável
function querRetornavel(nome) {
  const n = limpar(nome);
  if (/vasilhame incluso|descart/.test(n)) return false;
  return /apenas o liquido|retor/.test(n) || (volume(nome) === 300);
}
// não se compra no BEES
export const foraDoBees = (nome) => /^vasilhame|^gelo|saco de gelo|picanha|cigarro/.test(limpar(nome));

export function buscas(nome) {
  const v = limpar(nome).match(/\d+(?:[.,]\d+)?(?:ml|lt|l)\b/), vol = v ? " " + v[0] : "";
  const soltar = (p) => p.replace("longneck", "long neck").replace("duplomalte", "duplo malte").replace("puregold", "pure gold").replace("sugarfree", "sugar free");
  const p = palavras(nome);
  return [...new Set([p.map(soltar).join(" ") + vol, p.slice(0, 2).map(soltar).join(" ") + vol])].filter((x) => x.trim());
}

// devolve {achado, caixas, un} ou {motivo: "nao-tem" | "duvida" | "falta", opcoes}
export function escolher(item, cartoes) {
  const quer = palavras(item.produto), vol = volume(item.produto), ret = querRetornavel(item.produto);
  let bons = cartoes.filter((c) => {
    if (!c.nome) return false;
    const tem = palavras(c.nome);
    return quer.every((p) => tem.includes(p)) && tem.every((p) => !VERSAO.has(p) || quer.includes(p)) && (!vol || volume(c.nome) === vol) && !!c.retornavel === ret;
  });
  bons = bons.filter((c, i) => bons.findIndex((d) => d.id === c.id) === i);
  // long neck só quando a planilha pede, ou quando é a única desse volume
  if (!quer.includes("longneck") && bons.some((c) => !palavras(c.nome).includes("longneck"))) bons = bons.filter((c) => !palavras(c.nome).includes("longneck"));
  if (!bons.length) return { motivo: "nao-tem" };
  if (!vol && new Set(bons.map((c) => volume(c.nome))).size > 1) return { motivo: "duvida", opcoes: bons.map((c) => c.nome) };
  const emEstoque = bons.filter((c) => !c.semEstoque);
  if (!emEstoque.length) return { motivo: "falta", achado: bons[0] };
  const conta = (c) => { const n = porCaixa(c); return { achado: c, porCaixa: n, caixas: Math.ceil(item.un / n - 1e-9) }; };
  // mesma bebida em caixas de tamanhos diferentes: fica com a que dá o mesmo número de caixas da planilha; senão, a maior
  const ops = emEstoque.map(conta).sort((a, b) => (b.caixas === item.cx) - (a.caixas === item.cx) || b.porCaixa - a.porCaixa);
  return ops[0];
}
