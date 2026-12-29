// Faturamento do Zé por dia, para o "crescimento sugerido" do medidor da tela "Fazer compras".
// Lê três períodos: o mesmo mês do ano passado, as 4 últimas semanas e as mesmas 4 semanas do ano passado.
// Só lê o histórico de pedidos (a mesma consulta do portal). O log é público: aqui não se escreve valor nem quantidade de pedidos.
import { pathToFileURL } from "node:url";

const LOGIN = "mutation sellerLogin($username: String!, $password: String!) { login(username: $username, password: $password) { accessToken } }";
const HIST = "query sellerOrderHistory($pagination: PaginationInput! $period: PeriodInput!) { orderHistory(pagination: $pagination period: $period) { id status charging { total } } }";
const mais = (dia, n) => new Date(Date.parse(dia + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const faixa = (de, ate) => { const l = []; for (let d = de; d <= ate; d = mais(d, 1)) l.push(d); return l; };

// segunda = começo da semana de compras. O mês é o do domingo, porque a compra é para os dias que vêm.
export function diasQuePrecisa(segunda) {
  const dom = mais(segunda, 6), mes = Number(dom.slice(0, 4)) - 1 + dom.slice(4, 7);
  const fimMes = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5)), 0)).toISOString().slice(0, 10);
  // 364 dias = 52 semanas certas: compara segunda com segunda
  return [...new Set([...faixa(mes + "-01", fimMes), ...faixa(mais(segunda, -28), mais(segunda, -1)), ...faixa(mais(segunda, -392), mais(segunda, -365))])];
}
export function segundaDeHoje(agora = Date.now()) {
  const hoje = new Date(agora - 3 * 36e5).toISOString().slice(0, 10);
  return mais(hoje, -((new Date(hoje + "T12:00:00Z").getUTCDay() + 6) % 7));
}
async function ze(env, query, variables, token) {
  const h = { "Content-Type": "application/json", Accept: "application/json", Origin: "https://seu.ze.delivery", Referer: "https://seu.ze.delivery/" };
  if (token) { h.Authorization = "Bearer " + token; h.Cookie = "seu_ze_access_token=" + token; }
  const r = await fetch(env.ZE_API_URL || "https://seller-api.ze.delivery/graphql", { method: "POST", headers: h, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => null);
  if (!j) throw new Error("o Zé respondeu " + r.status + " sem dados");
  if (j.errors && j.errors.length) throw new Error("o Zé recusou: " + j.errors.map((e) => e.message || "?").join("; ").slice(0, 120));
  return j.data || {};
}
async function lerDia(env, token, dia) {
  const vistos = new Map(), period = { start: dia + "T00:00:00-03:00", end: dia + "T23:59:59.999000-03:00" };
  for (let page = 1; ; page++) {
    if (page > 40) throw new Error("o Zé mandou páginas demais em um dia");
    const pedir = () => ze(env, HIST, { pagination: { page, perPage: 50 }, period }, token);
    const lote = (await pedir().catch(pedir)).orderHistory;
    if (!Array.isArray(lote)) throw new Error("o Zé não mandou a lista de pedidos");
    const antes = vistos.size;
    for (const o of lote) vistos.set(o.id, o.status === "DELIVERED" ? Number(o.charging && o.charging.total) || 0 : 0);
    if (vistos.size === antes) break; // página vazia ou repetida
  }
  return Math.round([...vistos.values()].reduce((a, b) => a + b, 0) * 100) / 100;
}
export async function lerFaturamento(env, segunda) {
  if (!env.ZE_USUARIO || !env.ZE_SENHA) throw new Error("faltam os segredos ZE_USUARIO e ZE_SENHA");
  const token = ((await ze(env, LOGIN, { username: env.ZE_USUARIO, password: env.ZE_SENHA })).login || {}).accessToken;
  if (!token) throw new Error("o Zé não aceitou o login");
  const fila = diasQuePrecisa(segunda), dias = {};
  await Promise.all(Array.from({ length: 5 }, async () => { for (let d; (d = fila.shift()); ) dias[d] = await lerDia(env, token, d); }));
  return dias;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env, segunda = segundaDeHoje();
  const dias = await lerFaturamento(env, segunda), n = Object.values(dias);
  console.log(`  ${n.length} dias lidos no Zé, ${n.filter((v) => v > 0).length} com venda`);
  if (env.SO_LER !== "sim") {
    const r = await fetch(env.SITE_URL.replace(/\/+$/, "") + "/api/robo/compras/faturamento", { method: "POST", headers: { "Content-Type": "application/json", "x-robo-token": env.ROBO_TOKEN }, body: JSON.stringify({ segunda, dias }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("o site respondeu " + r.status);
    console.log("  faturamento mandado ao site");
  }
}
