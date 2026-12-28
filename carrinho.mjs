// "Faça as compras", parte 2: sugestão da planilha → carrinho do BEES. NUNCA fecha o pedido: o Tálisson revisa e finaliza.
// Roda uma vez só (sem repetir a senha se o BEES recusar). O log é público: só contagens; o detalhe vai para a aba carrinho_bees.
import fs from "node:fs";
import { planilha } from "./compras.mjs";
import { encherCarrinho, contagem, linhaPlanilha } from "./bees_carrinho.mjs";
import { avisarSite, codigoDoSite } from "./site.mjs";
try {
  const { itens = [] } = await planilha(process.env, { acao: "sugestao" });
  if (!itens.length) throw new Error("a sugestão da planilha está vazia");
  const r = await encherCarrinho(process.env, itens, {
    andamento: (etapa, n, de) => avisarSite(process.env, { etapa, n, de }),
    pedirCodigo: () => codigoDoSite(process.env),
  });
  fs.writeFileSync("carrinho-feito.json", JSON.stringify(r)); // para o robô auditor; fica só na máquina desta rodada
  const quando = new Date().toLocaleString("pt-BR", { timeZone: "America/Fortaleza", dateStyle: "short", timeStyle: "short" });
  await planilha(process.env, { acao: "carrinho", quando, linhas: r.linhas.map(linhaPlanilha) });
  console.log(`✅ Carrinho do BEES montado, pedido NÃO fechado. ${contagem(r.linhas)}.`);
  if (r.outros) console.log(`ℹ️ ${r.outros} produto(s) que não são da sugestão já estavam no carrinho.`);
  if (!r.conferido) console.log("⚠️ Não consegui abrir o carrinho no fim para conferir.");
} catch (e) {
  const erro = String((e && e.message) || e).split("\n")[0].slice(0, 200);
  console.log("⛔ O carrinho não foi terminado: " + erro);
  fs.writeFileSync("carrinho-erro.json", JSON.stringify({ erro }));
  process.exit(1);
}
