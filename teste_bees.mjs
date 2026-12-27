// TEMPORÁRIO: poucos itens, para conferir quantidade, limite e o que falta. Não fecha pedido.
import { encherCarrinho, contagem, linhaPlanilha } from "./bees_carrinho.mjs";
import { cifrar } from "./bees.mjs";
const it = (produto, un, cx) => ({ produto, un, cx, estoque: 0 });
try {
  const r = await encherCarrinho(process.env, [it("brahma duplo malte 300ml", 16, 1), it("h2oh limoneto 500ml", 31, 3), it("sukita uva 2l", 1, 1), it("energ night power 473ml lt", 2, 1), it("budweiser zero 330ml", 26, 2), it("original pilsen 300ml", 20, 1), it("brahma 300ml", 23, 1), it("refrigerante pepsi twist pet 2 litros", 4, 1), it("coca cola 2l", 18, 3)]);
  console.log("buscas:", contagem(r.linhas), "· conferido no carrinho:", r.conferido);
  cifrar({ r, t: r.linhas.map(linhaPlanilha) });
} catch (e) {
  console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 160));
  process.exit(1);
}
