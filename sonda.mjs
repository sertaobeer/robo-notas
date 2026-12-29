// TEMPORÁRIO: até que mês o histórico do Zé responde. Só lê; no log, só o mês e "tem"/"vazio".
const API = "https://seller-api.ze.delivery/graphql", ck = [];
async function g(query, variables, token) {
  const h = { "Content-Type": "application/json", Accept: "application/json", Origin: "https://seu.ze.delivery", Referer: "https://seu.ze.delivery/" };
  if (token) { h.Authorization = "Bearer " + token; h.Cookie = "seu_ze_access_token=" + token; }
  const r = await fetch(API, { method: "POST", headers: h, body: JSON.stringify({ query, variables }) });
  const j = await r.json().catch(() => null);
  if (!j) throw new Error("resposta " + r.status + " sem dados");
  if (j.errors?.length) throw new Error(j.errors.map((e) => e.message).join("; ").slice(0, 120));
  return j.data || {};
}
const t = (await g("mutation sellerLogin($username: String!, $password: String!) { login(username: $username, password: $password) { accessToken } }", { username: process.env.ZE_USUARIO, password: process.env.ZE_SENHA })).login?.accessToken;
if (!t) throw new Error("login não aceito");
const Q = "query sellerOrderHistory($pagination: PaginationInput! $period: PeriodInput!) { orderHistory(pagination: $pagination period: $period) { id date status charging { total } } }";
const p = (n) => String(n).padStart(2, "0");
for (let k = 0; k <= 26; k++) {
  const d = new Date(Date.UTC(2026, 11 - k, 1)), m = d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1);
  try {
    const l = (await g(Q, { pagination: { page: 1, perPage: 50 }, period: { start: m + "-10T00:00:00-03:00", end: m + "-16T23:59:59.999000-03:00" } }, t)).orderHistory || [];
    console.log("SONDA", m, l.length ? "tem" : "vazio", l.every((x) => String(x.date).includes(m) || typeof x.date === "number") ? "datas ok" : "datas de outro mês", l.some((x) => x.status === "DELIVERED" && x.charging?.total > 0) ? "com valor" : "sem valor");
  } catch (e) { console.log("SONDA", m, "erro:", String(e.message).slice(0, 120)); }
}
