// BEES (parceiro Ambev) · Sertão Beer: entrada na conta pela nuvem (GitHub Actions).
// NUNCA finaliza pedido. Se o BEES pedir código ou captcha, para e avisa: não tenta contornar.
// ATENÇÃO: o repositório é público e o log também. No log só o resultado, nunca valores, telas ou dados da conta.
import crypto from "node:crypto";
import zlib from "node:zlib";
import { chromium } from "playwright";

const SITE = "https://mybees.com.br/";
const CHAVE_PUBLICA = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmCaWIRD00c4wGQRX85uPMVc4H5UgObhWBH3zkWAvG214Yg6l9MMWzi17E4Ye9IoWO0xOGU6TvdQgvr7kpImm0jJijBqtc58RcQgARwENDC5+ZT0QMJppc6wvqEGWmsVMO6NlogQtxdJhIIa+f9U2QQkvcy+/W5PTngnWKpIQLm95Jmb6HygZdRwNw1aN8M/E1pxkEihgODhcEIziimj/ND9P6KMKW6OarKNJfzsnWMfJDYTCW7AIraBIWwtwQWgu3++0q9xtw2cfMdHu1U5xvIdKMTIZ2Vtz6eajyTt+GTdctByOfZXp/GFIaZTPmqqrbGVkxaNrDzdh6gPZzxX7jQIDAQAB";
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// telas do teste saem cifradas: só quem tem a chave particular consegue abrir
function cifrar(obj) {
  const chave = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", chave, iv);
  const corpo = Buffer.concat([c.update(zlib.gzipSync(JSON.stringify(obj))), c.final()]);
  const pub = `-----BEGIN PUBLIC KEY-----\n${CHAVE_PUBLICA.match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----\n`;
  const b64 = Buffer.concat([crypto.publicEncrypt(pub, chave), iv, corpo, c.getAuthTag()]).toString("base64");
  for (let i = 0; i < b64.length; i += 4000) console.log("CIFRA " + b64.slice(i, i + 4000));
}

async function tela(page, nome, comHtml) {
  const foto = await page.screenshot({ type: "jpeg", quality: 45 }).then((b) => b.toString("base64")).catch(() => "");
  const texto = await page.evaluate(() => document.body.innerText.slice(0, 6000)).catch(() => "");
  const campos = await page.evaluate(() => [...document.querySelectorAll("input,button,[role=button],a[data-testid]")].slice(0, 250).map((e) => ({
    t: e.tagName, tipo: e.type, id: e.id, nome: e.name, dt: e.getAttribute("data-testid"), rot: e.getAttribute("aria-label"),
    txt: (e.innerText || e.placeholder || "").trim().slice(0, 60), ve: !!e.offsetParent,
  }))).catch(() => []);
  const html = comHtml ? await page.evaluate(() => (document.querySelector("main") || document.body).outerHTML.replace(/<(script|style|svg)[\s\S]*?<\/\1>/g, "").slice(0, 120000)).catch(() => "") : "";
  const u = new URL(page.url());
  return { nome, onde: u.host + u.pathname, foto, texto, campos, html };
}

async function situacao(page) {
  const host = new URL(page.url()).host;
  const captcha = await page.locator("iframe[src*='captcha/'][src*='bframe'], iframe[src*='hcaptcha'], iframe[src*='challenges.cloudflare']").first().isVisible().catch(() => false);
  if (captcha) return "captcha";
  const senha = await page.locator("input[type=password]").first().isVisible().catch(() => false);
  const texto = await page.evaluate(() => document.body.innerText).catch(() => "");
  if (/c[óo]digo de (verifica|seguran|confirma|acesso)|digite o c[óo]digo|enviamos um c[óo]digo|verification code/i.test(texto) && !senha) return "codigo";
  if (senha && /incorret|inv[áa]lid|n[ãa]o encontr|bloquead|tente novamente|n[ãa]o reconhec/i.test(texto)) return "recusado";
  if (/(^|\.)mybees\.com\.br$/.test(host) && !senha) {
    const entrar = await page.getByText("Entrar", { exact: true }).first().isVisible().catch(() => false);
    if (!entrar && texto.trim().length > 200) return "entrou";
  }
  return "";
}

// Uma tentativa só: repetir senha pode bloquear a conta.
export async function entrarNoBees(page, usuario, senha, fotos = []) {
  await page.goto(SITE, { waitUntil: "domcontentloaded", timeout: 60000 });
  const entrar = page.getByText("Entrar", { exact: true }).first();
  await entrar.waitFor({ state: "visible", timeout: 30000 });
  await entrar.click();
  const campoSenha = page.locator("input[type=password]:visible").first();
  await campoSenha.waitFor({ timeout: 45000 });
  await esperar(1500);
  fotos.push(await tela(page, "entrada"));
  if (!usuario || !senha) return "sem-segredo";
  await page.locator("input[type=text]:visible, input[type=email]:visible, input[type=tel]:visible").first().fill(usuario);
  await campoSenha.fill(senha);
  await campoSenha.press("Enter");
  for (let i = 0; i < 30; i++) {
    await esperar(2000);
    const s = await situacao(page);
    if (s) return s;
  }
  return "nao-sei";
}

const DIZER = {
  "entrou": "✅ Entrou no BEES pela nuvem, sem pedir código.",
  "codigo": "⛔ O BEES pediu código de verificação. O robô parou.",
  "captcha": "⛔ O BEES pediu captcha. O robô parou.",
  "recusado": "⛔ O BEES recusou o usuário ou a senha. O robô não tentou de novo.",
  "sem-segredo": "Os segredos BEES_USUARIO e BEES_SENHA ainda não estão no GitHub. Só olhei a tela de entrada.",
  "nao-sei": "⛔ A tela depois da senha não é nenhuma das que o robô conhece. Ele parou.",
};

if (process.env.MODO === "bees-teste") {
  const b = await chromium.launch();
  const page = await (await b.newContext({ locale: "pt-BR", timezoneId: "America/Fortaleza", viewport: { width: 1366, height: 850 } })).newPage();
  const fotos = [];
  let r = "nao-sei";
  try {
    r = await entrarNoBees(page, (process.env.BEES_USUARIO || "").trim(), process.env.BEES_SENHA || "", fotos);
    await esperar(4000);
    fotos.push(await tela(page, "depois"));
    if (r === "entrou") {
      // só olha as páginas que o robô do carrinho vai usar; não clica em nada
      for (const [nome, cam] of [["caminhao", "truck"], ["busca", "catalogsearch/result?q=brahma%20300ml"]]) {
        await page.goto(SITE + cam, { waitUntil: "domcontentloaded", timeout: 60000 });
        await esperar(9000);
        fotos.push(await tela(page, nome, true));
      }
    }
  } catch (e) {
    console.log("parou em:", String(e.message || e).split("\n")[0].slice(0, 160));
    fotos.push(await tela(page, "erro"));
  }
  console.log(DIZER[r]);
  cifrar({ r, fotos });
  await b.close();
  process.exit(r === "entrou" || r === "sem-segredo" ? 0 : 1);
}
