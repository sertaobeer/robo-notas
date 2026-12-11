// Catálogo da loja (sertaobeer-catalogo.pages.dev): manda para o catálogo quais produtos estão ligados ou desligados no Zé.
// Usado pelo robo_produtos.mjs logo depois de ler o Zé. Se der erro aqui, só escreve no registro: o resto do robô segue igual.
// O catálogo junta isso com a lista do iFood (que a extensão já manda) e mostra "Indisponível" quando o produto
// está desligado no Zé e no iFood.
// Segredo usado: CATALOGO_TOKEN (se não existir, usa o ROBO_TOKEN). Variável opcional: CATALOGO_URL.
const env = process.env;
const URL_CAT = String(env.CATALOGO_URL || "https://sertaobeer-catalogo.pages.dev").replace(/\/+$/, "");

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/antartica/g, "antarctica").replace(/daniel'?s/g, "daniels").replace(/coca-cola/g, "coca cola").replace(/toddynho/g, "todynho")
  .replace(/amendoin\b/g, "amendoim").replace(/limonade/g, "lemonade").replace(/demi-?sec/g, "demisec").replace(/sem gas/g, "semgas")
  .replace(/com gas|gas com/g, "comgas").replace(/zero zero/g, "zero").replace(/puro malte/g, "puromalte").replace(/duplo malte/g, "duplomalte")
  .replace(/red label/g, "redlabel").replace(/black label/g, "blacklabel").replace(/gold label/g, "goldlabel").replace(/double black/g, "doubleblack");
const chaveNome = (s) => norm(s).replace(/[^a-z0-9]+/g, "");
function tam(s) {
  s = norm(s).replace(/(\d),(\d)/g, "$1.$2");
  const out = [], re = /(\d+(?:\.\d+)?)\s*(ml|l|lt|litros?|g|gr|gramas|kg)\b/g;
  let m;
  while ((m = re.exec(s))) {
    let v = parseFloat(m[1]), u = m[2];
    if (/^l/.test(u)) { v *= 1000; u = "ml"; }
    if (u === "kg") { v *= 1000; u = "g"; }
    if (u === "gr" || u === "gramas") u = "g";
    out.push(u + Math.round(v));
  }
  return out;
}
// palavras que mudam o produto (sabor, tipo, uva...): se aparece num nome e não no outro, não é o mesmo produto
const VAR = new Set(("zero semgas comgas limao uva morango maracuja kiwi tangerina melancia pessego citrus balada acai guarana mix fruit vermelhas amarelas caipirinha gt pink lemonade sense tropical " +
  "tinto branco rose suave seco demisec brut moscatel merlot cabernet carmenere malbec chardonnay sauvignon blanc pinot noir viognier franc syrah moscato spritz sweet red " +
  "ouro prata mel gold reserva redlabel blacklabel goldlabel blonde doubleblack apple honey fire vanilia citron " +
  "puromalte duplomalte chopp ultra extra cero subzero pilsen lager ipa amber stout " +
  "queijo churrasco cebola salsa sal requeijao nacho bacon costela pimenta mexicana natural manteiga bola onda " +
  "menta hortela cereja mentol extraforte amaro chocolate cafeina pomelo twist black lactose cola laranja tonica soda limonada").split(" "));
const GEN = new Set("de da do com e em sem the a o lata garrafa long neck ln lt pet cerveja cerv refrigerante bebida beb mista ml l g gr kg un unidade unidades pack c cx caixa x original vinho vn vh whisky cachaca aguardente vodka gin espumante licor salgadinho batata frita ondulada pacote sacooler apenas liquido agua mineral isotonico energetico suco ice coquetel chiclete bala gf one way retor nacional brasileiro chileno argentino portugues escoces anos blended reservado".split(" "));
const toks = (s) => norm(s).replace(/(\d+(?:[.,]\d+)?)\s*(ml|l|lt|litros?|g|gr|gramas|kg)\b/g, " ").replace(/[^a-z0-9]+/g, " ").split(" ").filter((t) => t && !/^\d+$/.test(t));

// acha o produto do Zé de um produto do catálogo: 1º pelo nome do Zé guardado no catálogo (campo "ze"), 2º por nome parecido (regras rígidas)
export function acharNoZe(p, zeLista, zePorNome) {
  if (p.ze) {
    const z = zePorNome.get(chaveNome(p.ze));
    if (z) return z;
  }
  const all = new Set(toks(p.nome)), ps = tam(p.nome);
  const marca = toks(p.marca || "").filter((t) => !GEN.has(t));
  let melhor = null, nota = 0;
  for (const x of zeLista) {
    if (marca.length && !marca.every((t) => x._t.has(t))) continue;
    if (ps.length && (!x._s.length || !ps.some((a) => x._s.includes(a)))) continue;
    let conflito = false;
    for (const t of VAR) if (all.has(t) !== x._t.has(t)) { conflito = true; break; }
    if (conflito) continue;
    const core = [...all].filter((t) => !GEN.has(t)), cx = [...x._t].filter((t) => !GEN.has(t));
    const inter = core.filter((t) => x._t.has(t)).length;
    if (!inter) continue;
    const n = inter / Math.sqrt(Math.max(1, core.length) * Math.max(1, cx.length)) + (ps.length ? 0.2 : 0);
    if (n > nota) { nota = n; melhor = x; }
  }
  return nota >= 0.9 ? melhor : null; // só nome bem parecido; na dúvida fica "não achado" (= disponível no catálogo)
}

export function montarStatus(produtos, ze) {
  const zeLista = ze.filter((z) => z.ativo === true || z.ativo === false).map((z) => ({ ...z, _t: new Set(toks(z.nome)), _s: tam(z.nome) }));
  const zePorNome = new Map();
  for (const z of zeLista) {
    const k = chaveNome(z.nome);
    const ant = zePorNome.get(k);
    if (!ant || (z.ativo && !ant.ativo)) zePorNome.set(k, z); // nome repetido: vale o ligado
  }
  const itens = {};
  for (const p of produtos) {
    if (!p.cod) continue;
    const z = acharNoZe(p, zeLista, zePorNome);
    if (z) itens[p.cod] = itens[p.cod] === true ? true : z.ativo;
  }
  return itens;
}

export async function enviarCatalogo(ze) {
  try {
    const token = env.CATALOGO_TOKEN || env.ROBO_TOKEN;
    if (!token) { console.log("Catálogo: falta o segredo CATALOGO_TOKEN (ou ROBO_TOKEN); não mandei."); return; }
    const r = await fetch(URL_CAT + "/produtos.js", { headers: { "Cache-Control": "no-cache" } });
    if (!r.ok) throw new Error(`não consegui ler ${URL_CAT}/produtos.js (${r.status})`);
    const janela = {};
    new Function("window", await r.text())(janela);
    const produtos = janela.PRODUTOS || [];
    const itens = montarStatus(produtos, ze);
    const n = Object.keys(itens).length;
    const resp = await fetch(URL_CAT + "/api/robo/catalogo-ze", {
      method: "POST", headers: { "Content-Type": "application/json", "x-robo-token": token }, body: JSON.stringify({ itens }),
    });
    const j = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(`o catálogo respondeu ${resp.status}: ${j.erro || ""}`);
    console.log(`Catálogo: ${n} de ${produtos.length} produtos achados no Zé (${Object.values(itens).filter((v) => !v).length} desligados). Enviado.`);
  } catch (e) {
    console.log("Catálogo: não consegui mandar o ligado/desligado do Zé:", e.message);
  }
}
