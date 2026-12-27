// TEMPORÁRIO: descobre por que o "+" às vezes não chega ao BEES. O log é público: só sai nome técnico de botão e contagem.
import { encherCarrinho, contagem } from "./bees_carrinho.mjs";
const nomes = ["sukita 1l", "spaten 350ml", "lata smirnoff ice green apple 269ml", "vinho tinto suave quinta do morgado 750ml", "guarana antarctica 2l"];
try {
  let envios = 0;
  const r = await encherCarrinho(process.env, nomes.map((produto) => ({ produto, un: 1, cx: 1, estoque: 0 })), (p) => {
    p.on("request", (q) => { if (q.method() !== "GET" && /cart-service/.test(q.url())) envios++; });
    p.on("pageerror", (e) => console.log("erro da página:", e.name));
  });
  console.log("buscas:", contagem(r.linhas), "· conferido no carrinho:", r.conferido, "· envios:", envios);
  process.exit(0);
} catch (e) { console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 100)); process.exit(1); }
