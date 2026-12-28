// Sugestão da planilha → carrinho do BEES. NUNCA fecha o pedido: quem revisa e finaliza é o Tálisson.
// O log é público: só contagens. O detalhe vai para a aba carrinho_bees da planilha.
import { chromium } from "playwright";
import { entrarNoBees, digitarCodigo, semCookies, buscar, porNoCarrinho, lerCarrinho, travarFechamento } from "./bees.mjs";
import { buscas, escolher, foraDoBees } from "./bees_produtos.mjs";

// nada pode travar a rodada: cada produto tem um tempo máximo
const comLimite = (p, ms, oque) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error("demorou demais: " + oque)), ms); })]).finally(() => clearTimeout(t)); };

// itens: [{produto, un, cx, estoque}] → linhas [{produto, cx, pediu, ficou, bees, situacao, negativo}]
// andamento(etapa, n, de): avisa em que ponto está; pedirCodigo(): devolve o código que o Tálisson digitou no site
export async function encherCarrinho(env, itens, { espiar, andamento = async () => {}, pedirCodigo } = {}) {
  const b = await chromium.launch();
  try {
    const ctx = await b.newContext({ locale: "pt-BR", timezoneId: "America/Fortaleza", viewport: { width: 1366, height: 850 } });
    await travarFechamento(ctx);
    const page = await ctx.newPage();
    if (espiar) espiar(page);
    await andamento("entrando");
    let r = await entrarNoBees(page, (env.BEES_USUARIO || "").trim(), env.BEES_SENHA || "");
    if (r === "codigo" && pedirCodigo) {
      const codigo = await pedirCodigo();
      if (!codigo) throw new Error("o BEES pediu código e ele não chegou a tempo");
      await andamento("entrando");
      r = await digitarCodigo(page, codigo);
      if (r === "codigo") throw new Error("o BEES não aceitou o código");
    }
    if (r !== "entrou") throw new Error({ codigo: "o BEES pediu código de verificação", captcha: "o BEES pediu captcha", recusado: "o BEES recusou o usuário ou a senha", "sem-segredo": "faltam os segredos BEES_USUARIO e BEES_SENHA" }[r] || "a tela depois da senha do BEES não é conhecida");
    await page.waitForTimeout(3000);
    await semCookies(page);

    await andamento("procurando", 0, itens.length);

    // 1) acha cada produto (4 abas de cada vez; só leitura)
    const t0 = Date.now(), minutos = () => ((Date.now() - t0) / 60000).toFixed(1);
    const linhas = itens.map((it) => ({ produto: it.produto, un: it.un, cx: it.cx, negativo: it.estoque < 0, pediu: 0, ficou: 0, bees: "", situacao: "" }));
    const fila = linhas.filter((l) => { if (foraDoBees(l.produto)) l.situacao = "nao-tem"; return !l.situacao; });
    let vistos = 0;
    await Promise.all([1, 2, 3, 4].map(async () => {
      const p = await ctx.newPage();
      for (let l; (l = fila.shift());) {
        let e = { motivo: "nao-tem" };
        try {
          for (const q of buscas(l.produto)) {
            e = escolher(l, await comLimite(buscar(p, q), 45000, "busca"));
            if (e.motivo !== "nao-tem") { l.busca = q; break; }
          }
        } catch { e = { motivo: "erro" }; }
        if (e.motivo) { l.situacao = e.motivo; l.bees = e.achado ? e.achado.nome : (e.opcoes || []).join(" / "); } else { l.id = e.achado.id; l.bees = e.achado.nome; l.pediu = e.caixas; l.porCaixa = e.porCaixa; }
        if (++vistos % 10 === 0) await andamento("procurando", itens.length - fila.length, itens.length);
      }
      await p.close();
    }));

    console.log(`  procurados: ${linhas.length} produtos em ${minutos()} min; ${linhas.filter((l) => l.id).length} para pôr no carrinho`);

    // 2) põe um por um; dois nomes da planilha podem ser o mesmo produto no BEES
    const soma = {};
    for (const l of linhas) if (l.id) soma[l.id] = (soma[l.id] || 0) + l.pediu;
    const feito = {}, total = Object.keys(soma).length;
    await andamento("carrinho", 0, total);
    for (const l of linhas) {
      if (!l.id || feito[l.id]) continue;
      for (let t = 1; t <= 2 && !feito[l.id]; t++) feito[l.id] = await comLimite(porNoCarrinho(page, l.busca, l.id, soma[l.id]), 60000, "pôr no carrinho").catch((e) => { l.erro = String(e.message || e).split("\n")[0]; return t === 2 ? { ficou: 0 } : null; });
      const n = Object.keys(feito).length;
      if (n % 4 === 0) await andamento("carrinho", n, total);
      if (n % 10 === 0) console.log(`  ${n} produtos já tentados, ${minutos()} min`);
    }

    // 3) confere no próprio carrinho; vale o que estiver lá
    await andamento("conferindo", total, total);
    let real = await lerCarrinho(page);
    // o que não está lá ganha mais uma chance, e confere de novo
    const faltou = real ? linhas.filter((l) => l.id && (real[l.id] || 0) < Math.min(soma[l.id], feito[l.id].max || soma[l.id])) : [];
    if (faltou.length) {
      console.log(`  ${faltou.length} não apareceram no carrinho; tentando de novo`);
      for (const l of faltou) await comLimite(porNoCarrinho(page, l.busca, l.id, soma[l.id]), 60000, "pôr no carrinho").then((r) => { feito[l.id] = r; l.erro = ""; }).catch((e) => { l.erro = String(e.message || e).split("\n")[0]; });
      real = (await lerCarrinho(page)) || real;
    }
    for (const l of linhas) {
      if (!l.id) continue;
      const tem = real ? real[l.id] || 0 : feito[l.id].ficou;
      l.ficou = soma[l.id] === l.pediu ? tem : Math.min(l.pediu, tem);
      l.situacao = !tem ? "erro" : tem < soma[l.id] ? "parcial" : tem > soma[l.id] ? "minimo" : "ok";
    }
    const erros = {};
    for (const l of linhas) if (l.situacao === "erro") erros[(l.erro || "sem motivo").slice(0, 80)] = (erros[(l.erro || "sem motivo").slice(0, 80)] || 0) + 1;
    for (const [k, v] of Object.entries(erros)) console.log(`  ${v} de fora: ${k}`);
    return { linhas, sessao: await ctx.storageState(), conferido: !!real, outros: Object.keys(real || {}).filter((id) => !soma[id]).length };
  } finally {
    await b.close();
  }
}

export const DIZER = {
  ok: "no carrinho", parcial: "entrou menos: o BEES limitou a quantidade", minimo: "entrou mais: o fornecedor só vende em múltiplos", falta: "em falta no BEES", "nao-tem": "não tem no BEES",
  duvida: "conferir: há mais de um parecido no BEES", erro: "não consegui pôr: conferir",
};
export const linhaPlanilha = (l) => [l.produto, l.pediu || l.cx, l.ficou, l.bees, (DIZER[l.situacao] || l.situacao) + (l.negativo ? "; estoque negativo no Linx" : "")];
export function contagem(linhas) {
  const n = {};
  for (const l of linhas) n[l.situacao] = (n[l.situacao] || 0) + 1;
  return Object.entries(n).map(([k, v]) => `${v} ${DIZER[k] || k}`).join(" · ");
}
