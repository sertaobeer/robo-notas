// Avisa o site da loja (tela "Fazer compras") em que passo as compras estão e, no fim, manda o resultado.
// Só fala com o site quando a rodada é a completa, com carrinho (SITE_COMPRAS=sim). Site fora do ar nunca para o robô.
// O log é público: aqui não se escreve produto, quantidade nem endereço.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { planilha } from "./compras.mjs";

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const ligado = (env) => env.SITE_COMPRAS === "sim" && !!env.SITE_URL && !!env.ROBO_TOKEN;
async function chamar(env, metodo, caminho, corpo) {
  const r = await fetch(env.SITE_URL.replace(/\/+$/, "") + caminho, {
    method: metodo,
    headers: { "Content-Type": "application/json", "x-robo-token": env.ROBO_TOKEN },
    body: corpo && JSON.stringify(corpo),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error("o site respondeu " + r.status);
  return r.json();
}
export async function avisarSite(env, corpo, vezes = 1) {
  if (!ligado(env)) return false;
  for (let i = 1; i <= vezes; i++) {
    try {
      await chamar(env, "POST", "/api/robo/compras", { ...corpo, rodada: Number(env.GITHUB_RUN_ID) || 0 });
      return true;
    } catch (e) {
      if (i === vezes) console.log("  o site não recebeu o aviso: " + String(e.message || e).slice(0, 80));
      else await esperar(5000);
    }
  }
  return false;
}
// O BEES pediu código: o Tálisson recebe no celular e digita na tela do site. Espera até 8 minutos.
export async function codigoDoSite(env, espera = 8 * 60000, passo = 5000) {
  if (!(await avisarSite(env, { etapa: "codigo" }, 3))) return "";
  for (const fim = Date.now() + espera; Date.now() < fim; await esperar(passo)) {
    const r = await chamar(env, "GET", "/api/robo/compras/codigo").catch(() => null);
    if (r && r.codigo) return String(r.codigo);
  }
  return "";
}

// O % da aba "crescimento" da planilha, para o medidor da tela "Fazer compras" (só lê; o número não vai para o log)
export async function mandarCrescimento(env) {
  const { pct } = await planilha(env, { acao: "auditar" });
  if (typeof pct !== "number" || !(pct >= -90 && pct <= 300)) throw new Error("o % da aba crescimento não é um número de -90 a 300");
  await chamar(env, "POST", "/api/robo/compras/crescimento", { cresc: pct });
  console.log("  crescimento da planilha mandado ao site");
}

// ---------- nomes e lista dos fornecedores
const grupo = (n) =>
  /agua|gelo/.test(n) && !/coco/.test(n) ? "Água e gelo"
  : /coca|fanta|sprite|soda|pepsi|guarana|h2oh|todynho|coco|suco|gatorade|sukita|schweppes/.test(n) ? "Refrigerantes e sucos"
  : /vinho|^vh|whisky|vodka kriskof|gin |aperol|campari|casillero|chivas|mansio|buchanan|tanqueray/.test(n) ? "Vinhos e destilados"
  : /51 ice|ice |beats|red bull|night|energ|monster/.test(n) ? "Energéticos e ices"
  : /batata|ruffles|chocolate|bis|pipoca|salg|cebolitos|doritos|torcida/.test(n) ? "Salgadinhos e doces"
  : /cerveja|brahma|heineken|original|skol|petra|amstel|coronita|spaten|stella|devassa|michelob|antarctica pilsen/.test(n) ? "Cervejas" : "Outros";
export const bonito = (s) => s
  .replace(/\b(refrigerante|refrig|cerveja|energ|9626|c6 un)\b/g, " ").replace(/\s+/g, " ").trim()
  .replace(/(^|\s)([a-zà-ú])/g, (_, a, b) => a + b.toUpperCase())
  .replace(/\b(Com|De|Do|Da|Sem|O|Ao|E|Em|Para)\b(?!$)/g, (x) => x.toLowerCase())
  .replace(/(\d)\s*(ml|l|g|kg)\b/gi, (_, a, b) => a + (b.toLowerCase() === "l" ? "L" : b.toLowerCase()))
  .replace(/^./, (x) => x.toUpperCase())
  .replace(/Acucar/g, "Açúcar").replace(/Agua/g, "Água").replace(/Limao/g, "Limão").replace(/Gas\b/g, "Gás").replace(/Suico/g, "Suíço")
  .replace(/Maracuja/g, "Maracujá").replace(/Melao/g, "Melão").replace(/H2oh/g, "H2OH").replace(/^Salg /, "").replace(/^Lata (.*?) (\d)/, "$1 Lata $2")
  .replace(/^Vh /, "Vinho ").replace(/\bRose\b/, "Rosé").replace("Gaucho", "Gaúcho").replace("Na Sacooler", "na Sacooler").replace("Cafeina", "Cafeína");

const MOTIVO = { falta: "Em falta no BEES", duvida: "Tem mais de um tamanho no BEES" };
export function montarResultado(feito, auditoria, lidas) {
  const a = (lidas && lidas.atual) || {};
  return {
    compra: a.ano ? `${a.ano}-${a.semana}-${a.tipo}` : "",
    tipo: a.tipo || 0,
    de: a.de || "",
    ate: a.ate || "",
    conferido: !!feito.conferido,
    outros: feito.outros || 0,
    itens: feito.linhas.map((l) => ({ nome: bonito(l.produto), un: l.un, cx: l.cx, pediu: l.pediu, ficou: l.ficou, unid: l.un === l.cx ? "un" : "cx", bees: l.bees, situacao: l.situacao, negativo: !!l.negativo })),
    auditoria: auditoria || [["Robô auditor", "CONFERIR", "não terminou de conferir"]],
    // vasilhame não se pede a fornecedor por mensagem
    lista: feito.linhas.filter((l) => /^(nao-tem|falta|duvida)$/.test(l.situacao) && !/^vasilhame/.test(l.produto)).map((l) => ({
      id: l.produto, nome: bonito(l.produto), qtd: l.cx, unid: l.un === l.cx ? "un" : "cx", grupo: grupo(l.produto), motivo: MOTIVO[l.situacao] || "", negativo: !!l.negativo,
    })),
  };
}

const ler = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null);
async function main([oque, etapa]) {
  const env = process.env;
  if (oque === "etapa") return avisarSite(env, { etapa });
  if (oque === "auto") {
    // sem resposta do site, não roda: melhor ficar sem a compra do que encher o carrinho duas vezes
    let r;
    for (let i = 1; !r; i++) r = await chamar(env, "POST", "/api/robo/compras/auto", { rodada: Number(env.GITHUB_RUN_ID) || 0 }).catch(async (e) => { if (i >= 5) throw e; await esperar(5000); });
    console.log(r.pode ? "  compra automática liberada" : "  compra automática não roda agora: " + String(r.motivo || "já terminou").slice(0, 40));
    fs.appendFileSync(env.GITHUB_OUTPUT, "pode=" + (r.pode ? "sim" : "nao") + "\n");
    return;
  }
  if (oque === "crescimento") return mandarCrescimento(env);
  const feito = ler("carrinho-feito.json");
  if (feito) return avisarSite(env, { etapa: "pronto", resultado: montarResultado(feito, ler("auditoria-feita.json"), ler("compras-lidas.json")) }, 5);
  const erro = ler("compras-erro.json") || ler("carrinho-erro.json");
  const texto = erro ? erro.erro
    : env.PASSO_LINX === "failure" ? "outro robô ficou usando o Linx por mais de 15 minutos"
    : env.PASSO_PLANILHA === "failure" ? "não consegui ler o Linx ou preencher a planilha"
    : env.PASSO_PLANILHA === "success" ? "o robô parou enquanto montava o carrinho" : "o robô parou antes de começar";
  return avisarSite(env, { etapa: "erro", erro: texto, planilha: env.PASSO_PLANILHA === "success" }, 5);
}
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) await main(process.argv.slice(2)).catch((e) => { console.log("  aviso ao site não saiu: " + String(e.message || e).slice(0, 80)); if (["crescimento", "auto"].includes(process.argv[2])) process.exitCode = 1; });
