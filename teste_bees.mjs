// TEMPORÁRIO: descobre por que o clique às vezes não chega ao BEES. Não fecha pedido.
import { encherCarrinho, contagem } from "./bees_carrinho.mjs";
import { cifrar } from "./bees.mjs";
const nomes = ["skol 473ml", "pepsi 1l", "sukita 1l", "guarana antarctica 1l", "spaten 350ml", "brahma 350ml", "lata smirnoff ice green apple 269ml", "vinho tinto suave quinta do morgado 750ml"];
try {
  const t0 = Date.now(), log = [], anota = (...x) => log.push([Date.now() - t0, ...x]);
  const r = await encherCarrinho(process.env, nomes.map((produto) => ({ produto, un: 1, cx: 1, estoque: 0 })), (p) => {
    p.on("framenavigated", (f) => f === p.mainFrame() && anota("PAGINA", f.url().slice(24, 110)));
    p.on("request", (q) => /mybees\.com\.br\/(api|_next\/data)/.test(q.url()) && anota(">", q.method(), q.url().slice(24, 130)));
    p.on("requestfailed", (q) => /mybees\.com\.br\/api/.test(q.url()) && anota("x", q.method(), q.url().slice(24, 130), (q.failure() || {}).errorText));
    p.on("response", (x) => /mybees\.com\.br\/api/.test(x.url()) && anota("<", x.status(), x.url().slice(24, 130)));
    p.on("console", (m) => m.type() === "error" && anota("erro", m.text().slice(0, 160)));
    p.on("pageerror", (e) => anota("ERRO", String(e).slice(0, 160)));
  });
  console.log("buscas:", contagem(r.linhas), "· conferido no carrinho:", r.conferido);
  delete r.sessao;
  cifrar({ log, r });
} catch (e) { console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 160)); process.exit(1); }
