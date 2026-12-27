// TEMPORÁRIO: poucos itens, para conferir quantidade, limite e o que falta. Não fecha pedido.
import { encherCarrinho, contagem, linhaPlanilha } from "./bees_carrinho.mjs";
import { cifrar, tela } from "./bees.mjs";
const it = (produto, un, cx) => ({ produto, un, cx, estoque: 0 });
try {
  const fotos = [], chamadas = [];
  const olhar = async (p, l) => { fotos.push({ ...(await tela(p, l.produto + " | " + l.erro)), html: "" }); };
  olhar.pagina = (p) => p.on("response", async (r) => { if (/cart-service/.test(r.url())) chamadas.push([r.request().method(), r.url().slice(0, 160), r.status(), (r.request().postData() || "").slice(0, 700), (await r.text().catch(() => "")).slice(0, 1800)]); });
  const r = await encherCarrinho(process.env, [it("energ night power 473ml lt", 2, 1), it("pepsi 2,5l", 6, 1)], olhar);
  console.log("buscas:", contagem(r.linhas), "· conferido no carrinho:", r.conferido);
  cifrar({ chamadas, fotos, r, t: r.linhas.map(linhaPlanilha) });
} catch (e) {
  console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 160));
  process.exit(1);
}
