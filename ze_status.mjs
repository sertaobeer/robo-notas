// "Desligados com estoque" (site 2026.12.14g): manda ao site a lista do Zé (nome + ligado/desligado + EAN do par no iFood).
// O Zé não mostra EAN; o EAN vem do par achado com o iFood (só par com boa certeza). O site cruza com o estoque do Linx.
// Usado pelo robo_produtos.mjs logo depois de ligar Zé ↔ iFood. Se der erro aqui, só escreve no registro: o resto segue igual.
// Segredos usados (já existem): ROBO_TOKEN · variável SITE_URL.
export async function enviarZeStatus(ze, pares) {
  try {
    const url = String(process.env.SITE_URL || "").replace(/\/+$/, "");
    if (!url || !process.env.ROBO_TOKEN) return console.log("Desligados com estoque: falta SITE_URL/ROBO_TOKEN, não mandei o Zé.");
    const eanDoPar = new Map();
    const idsDoPar = new Map(); // códigos no iFood (1º = o par; os outros são parecidos, a pessoa confirma): a tela "Ativar/desativar produtos" muda os dois apps juntos
    for (const p of pares || []) {
      if (!p || !p.ze || !p.ifood) continue;
      if (p.como === "nome" && !(p.nota >= 0.7)) continue; // par fraco: deixa o site ligar pelo nome
      idsDoPar.set(p.ze, [...new Set([p.ifood, ...(p.grupo || [])].map((f) => String(f.id)))].slice(0, 8));
      const e = String(p.ifood.ean || "").replace(/\D/g, "");
      if (e.length >= 7) eanDoPar.set(p.ze, e);
    }
    const itens = ze.map((z) => [String(z.id ?? ""), String(z.nome || ""), z.ativo === true ? 1 : z.ativo === false ? 0 : null, eanDoPar.get(z) || String(z.ean || "").replace(/\D/g, ""), idsDoPar.get(z) || [], String(z.preco || "")]);
    const r = await fetch(url + "/api/robo/ze-status", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-robo-token": process.env.ROBO_TOKEN },
      body: JSON.stringify({ quando: new Date().toISOString(), itens }),
    });
    const j = await r.json().catch(() => ({}));
    console.log(r.ok ? `Desligados com estoque: Zé mandado ao site (${j.total} produtos, ${j.ligados} ligados).` : `Desligados com estoque: o site respondeu ${r.status} ${j.erro || ""} (site ainda sem a versão 14g?)`);
  } catch (e) {
    console.log("Desligados com estoque: não mandei o Zé ao site:", e.message);
  }
}
