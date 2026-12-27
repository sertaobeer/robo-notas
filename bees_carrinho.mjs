// Sugestão da planilha → carrinho do BEES. NUNCA fecha o pedido: quem revisa e finaliza é o Tálisson.
// O log é público: só contagens. O detalhe vai para a aba carrinho_bees da planilha.
import { chromium } from "playwright";
import { entrarNoBees, semCookies, buscar, porNoCarrinho, lerCarrinho, travarFechamento } from "./bees.mjs";
import { buscas, escolher, foraDoBees } from "./bees_produtos.mjs";

// itens: [{produto, un, cx, estoque}] → linhas [{produto, cx, pediu, ficou, bees, situacao, negativo}]
export async function encherCarrinho(env, itens, aoFalhar) {
  const b = await chromium.launch();
  try {
    const ctx = await b.newContext({ locale: "pt-BR", timezoneId: "America/Fortaleza", viewport: { width: 1366, height: 850 } });
    await travarFechamento(ctx);
    const page = await ctx.newPage();
    if (aoFalhar && aoFalhar.pagina) aoFalhar.pagina(page);
    const r = await entrarNoBees(page, (env.BEES_USUARIO || "").trim(), env.BEES_SENHA || "");
    if (r !== "entrou") throw new Error({ codigo: "o BEES pediu código de verificação", captcha: "o BEES pediu captcha", recusado: "o BEES recusou o usuário ou a senha", "sem-segredo": "faltam os segredos BEES_USUARIO e BEES_SENHA" }[r] || "a tela depois da senha do BEES não é conhecida");
    await page.waitForTimeout(3000);
    await semCookies(page);

    // 1) acha cada produto (4 abas de cada vez; só leitura)
    const linhas = itens.map((it) => ({ produto: it.produto, un: it.un, cx: it.cx, negativo: it.estoque < 0, pediu: 0, ficou: 0, bees: "", situacao: "" }));
    const fila = linhas.filter((l) => { if (foraDoBees(l.produto)) l.situacao = "nao-tem"; return !l.situacao; });
    await Promise.all([1, 2, 3, 4].map(async () => {
      const p = await ctx.newPage();
      for (let l; (l = fila.shift());) {
        let e = { motivo: "nao-tem" };
        try {
          for (const q of buscas(l.produto)) {
            e = escolher(l, await buscar(p, q));
            if (e.motivo !== "nao-tem") { l.busca = q; break; }
          }
        } catch { e = { motivo: "erro" }; }
        if (e.motivo) { l.situacao = e.motivo; l.bees = e.achado ? e.achado.nome : (e.opcoes || []).join(" / "); } else { l.id = e.achado.id; l.bees = e.achado.nome; l.pediu = e.caixas; }
      }
      await p.close();
    }));

    // 2) põe um por um; dois nomes da planilha podem ser o mesmo produto no BEES
    const soma = {};
    for (const l of linhas) if (l.id) soma[l.id] = (soma[l.id] || 0) + l.pediu;
    const feito = {};
    for (const l of linhas) {
      if (!l.id || feito[l.id]) continue;
      for (let t = 1; t <= 2 && !feito[l.id]; t++) feito[l.id] = await porNoCarrinho(page, l.busca, l.id, soma[l.id]).catch(async (e) => { l.erro = String(e.message || e).split("\n")[0]; if (aoFalhar) await aoFalhar(page, l); return t === 2 ? { ficou: 0 } : null; });
    }

    // 3) confere no próprio carrinho; vale o que estiver lá
    const real = await lerCarrinho(page);
    if (aoFalhar) await aoFalhar(page, { produto: "carrinho", erro: JSON.stringify(real) });
    for (const l of linhas) if (l.id) l.tela = feito[l.id].ficou;
    for (const l of linhas) {
      if (!l.id) continue;
      const tem = real ? real[l.id] || 0 : feito[l.id].ficou;
      l.ficou = soma[l.id] === l.pediu ? tem : Math.min(l.pediu, tem);
      l.situacao = !tem ? "erro" : tem < soma[l.id] ? "parcial" : tem > soma[l.id] ? "minimo" : "ok";
    }
    return { linhas, conferido: !!real, outros: Object.keys(real || {}).filter((id) => !soma[id]).length };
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
