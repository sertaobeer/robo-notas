// TEMPORÁRIO: poucos itens, para conferir quantidade, limite e os dois fornecedores. Não fecha pedido.
import { encherCarrinho, contagem, linhaPlanilha } from "./bees_carrinho.mjs";
import { cifrar, tela } from "./bees.mjs";
const it = (produto, un, cx) => ({ produto, un, cx, estoque: 0 });
try {
  const fotos = [], chamadas = [];
  const olhar = async (p, l) => { fotos.push({ ...(await tela(p, l.produto + " | " + l.erro)), html: await p.evaluate(() => document.body.outerHTML.replace(/<(svg|script|style)[\s\S]*?<\/\1>/g, "").replace(/ (class|style|src|srcset)="[^"]*"/g, "").slice(0, 60000)) }); };
  const t0 = Date.now(), marca = (q, k, x) => { if (q.method() !== "GET" && /mybees\.com\.br\/api/.test(q.url())) chamadas.push([Date.now() - t0, k, q.method(), q.url().slice(20, 130), x || "", (q.postData() || "").slice(0, 300)]); };
  olhar.pagina = (p) => { p.on("request", (q) => marca(q, "saiu")); p.on("requestfailed", (q) => marca(q, "falhou", q.failure() && q.failure().errorText)); p.on("response", (r) => marca(r.request(), "voltou", r.status())); p.on("framenavigated", (f) => f === p.mainFrame() && chamadas.push([Date.now() - t0, "página", f.url().slice(20, 120)])); };
  const r = await encherCarrinho(process.env, [it("brahma duplo malte 300ml", 1, 1), it("h2oh limoneto 500ml", 36, 3), it("energ night power 473ml lt", 2, 1), it("pepsi 2,5l", 6, 1), it("sukita uva 2l", 6, 1)], olhar);
  console.log("buscas:", contagem(r.linhas), "· conferido no carrinho:", r.conferido);
  cifrar({ chamadas, fotos, r, t: r.linhas.map(linhaPlanilha) });
} catch (e) {
  console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 160));
  process.exit(1);
}
