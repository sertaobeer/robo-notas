// Reduz o arquivo ifood-sessao.json (que ficou grande demais para o GitHub, limite 48 KB)
// e gera ifood-sessao-pequena.txt para colar no segredo IFOOD_SESSAO.
// Uso (na pasta onde está o ifood-sessao.json):  node reduzir_sessao.mjs
import fs from "node:fs";
import zlib from "node:zlib";
const est = JSON.parse(fs.readFileSync("ifood-sessao.json", "utf8"));
const LIMITE = 45000;
const codifica = (o) => zlib.gzipSync(Buffer.from(JSON.stringify(o))).toString("base64");
const cookies = (est.cookies || []).filter((c) => /ifood/i.test(c.domain));
const tentativas = [
  ["cookies do iFood + dados pequenos da página", { cookies, origins: (est.origins || []).filter((o) => /ifood/i.test(o.origin)).map((o) => ({ origin: o.origin, localStorage: (o.localStorage || []).filter((i) => String(i.value).length < 3000) })) }],
  ["só os cookies do iFood", { cookies, origins: [] }],
  ["só os cookies do iFood que duram mais que a visita", { cookies: cookies.filter((c) => c.expires > 0), origins: [] }],
];
for (const [nome, o] of tentativas) {
  const txt = codifica(o);
  console.log(`${nome}: ${txt.length} caracteres`);
  if (txt.length <= LIMITE) {
    fs.writeFileSync("ifood-sessao-pequena.txt", txt);
    console.log("\nPronto. Copie TODO o conteúdo de ifood-sessao-pequena.txt para o segredo IFOOD_SESSAO no GitHub.");
    process.exit(0);
  }
}
console.log("\nNão consegui reduzir o bastante. Me avise.");
process.exit(1);
