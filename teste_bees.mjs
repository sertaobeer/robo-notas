// TEMPORÁRIO: poucos itens, para conferir quantidade, limite e o que falta. Não fecha pedido.
import { encherCarrinho, contagem, linhaPlanilha } from "./bees_carrinho.mjs";
import { cifrar, tela } from "./bees.mjs";
const it = (produto, un, cx) => ({ produto, un, cx, estoque: 0 });
try {
  const fotos = [];
  const r = await encherCarrinho(process.env, [it("sukita uva 2l", 1, 1), it("energ night power 473ml lt", 2, 1), it("refrigerante pepsi twist pet 2 litros", 4, 1), it("pepsi 2,5l", 6, 1)], async (p, l) => { fotos.push({ ...(await tela(p, l.produto + " | " + l.erro)), html: await p.evaluate(() => (document.querySelector("#plp_table_scroll_region") || document.body).outerHTML.slice(0, 15000)) }); });
  console.log("buscas:", contagem(r.linhas), "· conferido no carrinho:", r.conferido);
  cifrar({ fotos, r, t: r.linhas.map(linhaPlanilha) });
} catch (e) {
  console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 160));
  process.exit(1);
}
