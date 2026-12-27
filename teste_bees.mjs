// TEMPORÁRIO: descobre por que o "+" às vezes não chega ao BEES. O log é público: só sai nome técnico de botão e contagem.
import { encherCarrinho, contagem } from "./bees_carrinho.mjs";
const nomes = ["skol 473ml", "pepsi 1l", "guarana antarctica 1l", "brahma 350ml"];
try {
  let envios = 0;
  const r = await encherCarrinho(process.env, nomes.map((produto) => ({ produto, un: 1, cx: 1, estoque: 0 })), (p) => {
    p.on("request", (q) => { if (q.method() !== "GET" && /cart-service/.test(q.url())) envios++; });
    p.on("pageerror", (e) => console.log("erro da página:", e.name));
    const olhar = async () => {
      const x = await p.evaluate(() => ({
        janelas: [...document.querySelectorAll("[role=dialog],[aria-modal=true]")].map((d) => d.getAttribute("data-testid") || d.id || "sem nome"),
        botoes: [...document.querySelectorAll("[data-testid=add-button]")].slice(0, 2).map((b) => [b.tagName, b.disabled, b.getAttribute("aria-disabled")].join("/")),
        campos: document.querySelectorAll("[data-testid=input-quantity]").length,
      })).catch(() => null);
      if (x) console.log("tela", JSON.stringify(x), "envios", envios);
    };
    const id = setInterval(olhar, 4000); p.on("close", () => clearInterval(id)); setTimeout(() => clearInterval(id), 240000).unref();
  });
  console.log("buscas:", contagem(r.linhas), "· conferido no carrinho:", r.conferido, "· envios:", envios);
  process.exit(0);
} catch (e) { console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 100)); process.exit(1); }
