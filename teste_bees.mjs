// TEMPORÁRIO: descobre como cada produto se chama no BEES e como é o botão de quantidade.
import { chromium } from "playwright";
import { entrarNoBees, cifrar, tela, semCookies, buscar } from "./bees.mjs";
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const BUSCAS = {"51 ice fruit mix 275ml": "51 ice fruit mix 275ml", "51 ice limao 275ml": "51 ice limao 275ml", "agua com gas minalba 1,5l": "agua com gas minalba 1,5l", "agua de coco kero coco 200ml": "agua de coco kero coco 200ml", "agua mineral crystal gas com 500 ml": "agua mineral crystal gas com 500 ml", "agua mineral minalba sem gas 15l": "agua mineral minalba sem gas 15l", "agua sem gas crystal garrafa 500ml": "agua sem gas crystal 500ml", "antarctica pilsen 350ml": "antarctica pilsen 350ml", "aperitivo aperol 750ml": "aperitivo aperol 750ml", "batata yokitos ondulada cebola e salsa 90g": "batata yokitos ondulada cebola e salsa 90g", "beats red mix long neck 269ml": "beats red mix 269ml", "beats senses 269ml long neck": "beats senses 269ml", "beats tropical 269ml long neck": "beats tropical 269ml", "brahma 269ml": "brahma 269ml", "brahma 300ml": "brahma 300ml", "brahma 350ml": "brahma 350ml", "brahma 600ml apenas o liquido": "brahma 600ml", "brahma duplo malte 300ml": "brahma duplo malte 300ml", "brahma duplo malte 600ml apenas o liquido": "brahma duplo malte 600ml", "budweiser zero 330ml": "budweiser zero 330ml", "budweiser zero 350ml": "budweiser zero 350ml", "campari garrafa 998ml": "campari 998ml", "casillero del diablo rose summer edition": "casillero del diablo rose summer edition", "cebolitos 36g": "cebolitos 36g", "cerveja amstel lata 350ml": "amstel 350ml", "cerveja coronita 210ml": "coronita 210ml", "cerveja devassa tropical 350 ml": "devassa tropical 350 ml", "cerveja michelob ultra 350ml": "michelob ultra 350ml", "cerveja petra 330ml c6 un long neck": "petra 330ml", "cerveja stella pure gold 600ml retor": "stella pure gold 600ml", "chivas regal whisky": "chivas regal whisky", "chocolate bis ao leite 100,8g": "chocolate bis ao leite 100,8g", "chocolate bis xtra black 45g": "chocolate bis xtra black 45g", "chocolate lacta caixa de variedades favoritos 250g": "chocolate lacta caixa de variedades favoritos 250g", "coca cola 1l": "coca cola 1l", "coca cola 2l": "coca cola 2l", "coca cola sem acucar 1l": "coca cola sem acucar 1l", "coca cola triplo zero lata 350ml": "coca cola triplo zero 350ml", "coca cola zero 2l": "coca cola zero 2l", "corona cero sunbrew 350ml": "corona cero sunbrew 350ml", "energ night power 473ml lt": "night power 473ml", "gatorade laranja 500ml": "gatorade laranja 500ml", "gin tanqueray london dry 750ml": "gin tanqueray london dry 750ml", "guarana antarctica 1l": "guarana antarctica 1l", "guarana antarctica 200ml": "guarana antarctica 200ml", "guarana antarctica 2l": "guarana antarctica 2l", "h2oh limoneto 1,5l": "h2oh limoneto 1,5l", "h2oh limoneto 500ml": "h2oh limoneto 500ml", "heineken 330ml": "heineken 330ml", "heineken 350ml": "heineken 350ml", "ice smirnoff 269ml lt tropical": "ice smirnoff 269ml tropical", "lata smirnoff ice green apple 269ml": "smirnoff ice green apple 269ml", "mansio maromba vodka cafeina 1l": "mansio maromba vodka cafeina 1l", "original pilsen 300ml": "original pilsen 300ml", "pepsi 1l": "pepsi 1l", "pepsi 2,5l": "pepsi 2,5l", "pepsi 2l": "pepsi 2l", "pepsi black 2l": "pepsi black 2l", "pipoca para microondas manteiga yoki 100g": "pipoca para microondas manteiga yoki 100g", "red bull amora sugarfree 250ml": "red bull amora sugarfree 250ml", "red bull maracuja e melao 250ml": "red bull maracuja e melao 250ml", "red bull tropical edition 250ml": "red bull tropical edition 250ml", "refrig sprite 2l 9626": "sprite 2l", "refrigerante antarctica soda limonada garrafa 2l": "antarctica soda limonada 2l", "refrigerante coca cola sem acucar lata 350 ml": "coca cola sem acucar 350 ml", "refrigerante coca cola sem acucar pet 250 ml": "coca cola sem acucar 250 ml", "refrigerante fanta laranja 2l": "fanta laranja 2l", "refrigerante fanta uva pet 2l": "fanta uva 2l", "refrigerante lata fanta uva 350ml": "fanta uva 350ml", "refrigerante pepsi twist pet 2 litros": "pepsi twist 2 litros", "refrigerante soda lata 350ml antarctica": "soda 350ml antarctica", "refrigerante sprite limao sem acucar lata 350ml": "sprite limao sem acucar 350ml", "refrigerante sprite tradicional lata 350ml": "sprite tradicional 350ml", "ruffles original 115g": "ruffles original 115g", "salg cheetos 37g queijo suico": "salg cheetos 37g queijo suico", "salgadinho de milho sabor queijo nacho 120g doritos": "milho sabor queijo nacho 120g doritos", "salgadinho torcida costela 60g": "salgadinho torcida costela 60g", "skol 300ml": "skol 300ml", "skol 473ml": "skol 473ml", "skol beats green mix 269ml": "skol beats green mix 269ml", "soda limonada 1l": "soda limonada 1l", "spaten 269ml": "spaten 269ml", "spaten 350ml": "spaten 350ml", "spaten 355ml": "spaten 355ml", "stella artois 600ml apenas o liquido": "stella artois 600ml", "stella artois 600ml vasilhame incluso": "stella artois 600ml", "stella pure gold 330ml": "stella pure gold 330ml", "suco de uva integral o gaucho 1l": "suco de uva integral o gaucho 1l", "sukita 1l": "sukita 1l", "sukita uva 2l": "sukita uva 2l", "todynho chocolate 200ml": "todynho chocolate 200ml", "vinho chac chac 2018 malbec 750ml": "vinho chac chac 2018 malbec 750ml", "vinho gato negro merlot tinto 750ml": "vinho gato negro merlot tinto 750ml", "vinho rose gaucho 1l": "vinho rose gaucho 1l", "vinho rose suave reservado sweet concha y toro 750ml": "vinho rose suave reservado sweet concha y toro 750ml", "vinho tinto seco quinta do morgado 750ml": "vinho tinto seco quinta do morgado 750ml", "vinho tinto suave quinta do morgado 750ml": "vinho tinto suave quinta do morgado 750ml", "vodka kriskof red fruits garrafa 960 ml": "vodka kriskof red fruits 960 ml", "vodka smirnoff ice 269ml": "vodka smirnoff ice 269ml", "whisky buchanans 12 anos": "whisky buchanans 12 anos", "whisky jack daniels 1l": "whisky jack daniels 1l"};
const b = await chromium.launch();
const ctx = await b.newContext({ locale: "pt-BR", timezoneId: "America/Fortaleza", viewport: { width: 1366, height: 850 } });
const page = await ctx.newPage();
const out = { fotos: [], mapa: {}, rede: [] };
let r = "";
try {
  r = await entrarNoBees(page, (process.env.BEES_USUARIO || "").trim(), process.env.BEES_SENHA || "");
  console.log("entrada:", r);
  if (r !== "entrou") throw new Error("não entrou");
  await esperar(3000);
  await semCookies(page);
  // 1 caixa de um item da sugestão, só para conhecer o botão
  page.on("request", (q) => { if (q.method() !== "GET" && /cart|truck|order/i.test(q.url())) out.rede.push({ m: q.method(), u: q.url().slice(0, 200), d: (q.postData() || "").slice(0, 1500) }); });
  await buscar(page, "brahma duplo malte 300ml");
  const c = page.locator("#plp_table_scroll_region > div").filter({ hasText: "Duplo Malte Retornável 300ml" }).first();
  await c.locator("[data-testid=add-button]").click({ timeout: 10000 });
  await esperar(5000);
  out.cartao = await c.evaluate((e) => e.outerHTML.slice(0, 9000));
  out.fotos.push(await tela(page, "clicou"));
  await page.goto("https://mybees.com.br/truck", { waitUntil: "domcontentloaded" });
  await esperar(9000);
  out.fotos.push(await tela(page, "caminhao", true));
  // nomes no BEES, 4 abas de cada vez
  const fila = Object.entries(BUSCAS);
  await Promise.all([1, 2, 3, 4].map(async () => {
    const p = await ctx.newPage();
    for (let it; (it = fila.shift());) out.mapa[it[0]] = await buscar(p, it[1]).catch((e) => String(e).slice(0, 80));
  }));
  console.log("buscas:", Object.keys(out.mapa).length);
} catch (e) {
  console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 160));
  out.fotos.push(await tela(page, "erro", true));
}
cifrar(out);
await b.close();
process.exit(r === "entrou" ? 0 : 1);
