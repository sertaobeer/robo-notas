# Robô de notas · Etapa 1: leitura das fotos de nota (DANFE) no grupo da equipe.  (versão 4)
#
# Roda no GitHub Actions (arquivo .github/workflows/fotos.yml).
# Modos (variável MODO):
#   grupos  -> lista os grupos do WhatsApp da loja (nome + código) e manda a lista para o seu WhatsApp (LEMBRETE_ID)
#   testar  -> lê as fotos recentes do grupo da equipe (GRUPO_FOTOS_ID), acha a chave da nota pelo código de barras
#              e manda um resumo SÓ para o seu WhatsApp. Não lança nada, não responde no grupo, não grava nada.
#   status  -> junta 3 informações de cada nota: chegou (foto no grupo) · aparece no Linx (Manifestação) ·
#              já foi lançada (Notas Fiscais). Usa o arquivo linx.json gerado antes pelo robo.mjs (MODO=status).
#              Manda o relatório SÓ para o seu WhatsApp.
#
# Segredos usados: API_URL, API_TOKEN, LEMBRETE_ID, GRUPO_FOTOS_ID (este só no modo testar)
 
import io
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
 
E = os.environ
MODO = (E.get("MODO") or "testar").strip()
BASE = (E.get("API_URL") or "").strip().rstrip("/")
TOKEN = (E.get("API_TOKEN") or "").strip()
LEMBRETE = (E.get("LEMBRETE_ID") or "").strip()
GRUPO = (E.get("GRUPO_FOTOS_ID") or "").strip()
DIAS = int(E.get("DIAS_FOTOS") or "15")
FUSO = timezone(timedelta(hours=-3))
 
# CNPJ do emitente (dentro da chave) -> nome curto do fornecedor
FORNECEDORES = {
    "00155678000143": "DISFROTA (Ambev)",
    "29143392000200": "FORTE DISTRIBUIDORA",
    "02599014000107": "NEVES DISTRIBUIDORA",
    "16622166002042": "CERVEJARIA PETRÓPOLIS",
    "23577851000369": "DONIZETE DISTRIBUIDORA",
    "23577851000601": "DONIZETE DISTRIBUIDORA S/A",
    "08978365000288": "GD7 DISTRIBUIDOR",
    "05931942000107": "EMPÓRIO CEARENSE",
}
CNPJ_LOJA_RAIZ = "37464507"
 
 
def api(metodo, corpo=None, tentativas=3):
    if not BASE or not TOKEN:
        raise SystemExit("ERRO: faltam os segredos API_URL e/ou API_TOKEN")
    url = f"{BASE}/{metodo}/{TOKEN}"
    dados = json.dumps(corpo).encode() if corpo is not None else None
    for i in range(tentativas):
        try:
            req = urllib.request.Request(url, data=dados, method="POST" if dados else "GET",
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode() or "null")
        except urllib.error.HTTPError as e:
            msg = e.read().decode(errors="ignore")[:300]
            if e.code in (429, 500, 502, 503) and i < tentativas - 1:
                time.sleep(3)
                continue
            raise SystemExit(f"ERRO: Green API respondeu {e.code} em {metodo}: {msg}")
        except Exception as e:
            if i < tentativas - 1:
                time.sleep(3)
                continue
            raise SystemExit(f"ERRO ao chamar a Green API ({metodo}): {e}")
 
 
def enviar(texto, destino):
    api("sendMessage", {"chatId": destino, "message": texto})
 
 
def baixar(url):
    with urllib.request.urlopen(url, timeout=90) as r:
        return r.read()
 
 
# ---------- chave de acesso ----------
def dv_ok(chave):
    if not re.fullmatch(r"\d{44}", chave):
        return False
    pesos, soma = [2, 3, 4, 5, 6, 7, 8, 9], 0
    for i, d in enumerate(reversed(chave[:43])):
        soma += int(d) * pesos[i % 8]
    resto = soma % 11
    return (0 if resto < 2 else 11 - resto) == int(chave[43])
 
 
def descrever(chave):
    cnpj = chave[6:20]
    return {
        "chave": chave,
        "uf": chave[0:2],
        "aamm": f"{chave[4:6]}/20{chave[2:4]}",
        "cnpj": cnpj,
        "fornecedor": FORNECEDORES.get(cnpj, f"CNPJ {cnpj[:2]}.{cnpj[2:5]}.{cnpj[5:8]}/{cnpj[8:12]}-{cnpj[12:]}"),
        "modelo": chave[20:22],
        "serie": str(int(chave[22:25])),
        "numero": f"{int(chave[25:34]):,}".replace(",", "."),
    }
 
 
def ler_codigos(imagem_bytes):
    import zxingcpp
    from PIL import Image, ImageOps
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(imagem_bytes))).convert("RGB")
    achados = []
    tentativas = [im]
    # fotos grandes às vezes leem melhor reduzidas; fotos pequenas, ampliadas
    w, h = im.size
    if max(w, h) > 2200:
        tentativas.append(im.resize((w // 2, h // 2)))
    if max(w, h) < 1200:
        tentativas.append(im.resize((w * 2, h * 2)))
    tentativas.append(ImageOps.grayscale(im))
    for img in tentativas:
        for r in zxingcpp.read_barcodes(img):
            t = re.sub(r"\D", "", r.text or "")
            if len(t) == 44:
                achados.append(t)
        if achados:
            break
    return achados
 
 
def chaves_no_texto(texto):
    t = re.sub(r"[\s.\-]", "", texto or "")
    return re.findall(r"(?<!\d)\d{44}(?!\d)", t)
 
 
# ---------- modos ----------
def modo_grupos():
    contatos = api("getContacts") or []
    grupos = [c for c in contatos if c.get("type") == "group" or str(c.get("id", "")).endswith("@g.us")]
    if not grupos:
        # plano grátis às vezes não devolve contatos: tenta pelas últimas mensagens recebidas
        vistos = {}
        for m in api("lastIncomingMessages", None) or []:
            cid = m.get("chatId", "")
            if cid.endswith("@g.us"):
                vistos[cid] = m.get("chatName") or m.get("senderName") or "(sem nome)"
        grupos = [{"id": k, "name": v} for k, v in vistos.items()]
    linhas = [f"• {g.get('name') or g.get('contactName') or '(sem nome)'}\n  {g.get('id')}" for g in grupos]
    texto = "📋 *Grupos do WhatsApp da loja*\n\n" + ("\n".join(linhas) if linhas else "Nenhum grupo encontrado.")
    texto += "\n\nCopie o código (termina em @g.us) do grupo onde a equipe manda as fotos das notas."
    print(texto)
    if LEMBRETE:
        enviar(texto, LEMBRETE)
        print("Lista enviada para o LEMBRETE_ID.")
 
 
def ler_fotos(vistas):
    hist = api("getChatHistory", {"chatId": GRUPO, "count": 400}) or []
    limite = time.time() - DIAS * 86400
    fotos = sem_codigo = 0
    notas = {}  # chave -> info
    erros = []
    for m in sorted(hist, key=lambda x: x.get("timestamp", 0)):
        ts = m.get("timestamp", 0)
        if ts < limite:
            continue
        quem = m.get("senderName") or m.get("senderContactName") or ("loja" if m.get("type") == "outgoing" else "?")
        quando = datetime.fromtimestamp(ts, FUSO)
        tipo = m.get("typeMessage", "")
        chaves = chaves_no_texto(m.get("textMessage") or m.get("caption") or "")
        if tipo in ("imageMessage", "documentMessage"):
            fotos += 1
            url = m.get("downloadUrl")
            try:
                if not url:
                    url = (api("downloadFile", {"chatId": GRUPO, "idMessage": m.get("idMessage")}) or {}).get("downloadUrl")
                if url:
                    chaves += ler_codigos(baixar(url))
            except Exception as e:  # imagem que não abre não para o robô
                erros.append(f"{quando:%d/%m %H:%M} {quem}: {e}")
            if not chaves:
                sem_codigo += 1
        for c in chaves:
            if c in notas:
                continue
            info = descrever(c)
            info["valida"] = dv_ok(c) and info["modelo"] == "55"
            info["quem"], info["dt"], info["quando"] = quem, quando, f"{quando:%d/%m %H:%M}"
            info["no_linx"] = vistas.get(c)
            notas[c] = info
    return notas, fotos, sem_codigo, erros
 
 
def exigir_grupo():
    if not GRUPO.endswith("@g.us"):
        raise SystemExit("ERRO: cadastre o segredo GRUPO_FOTOS_ID com o código do grupo (termina em @g.us). Rode antes o modo 'grupos'.")
 
 
def carregar_vistas():
    if os.path.exists("vistas.json"):
        with open("vistas.json", encoding="utf-8") as f:
            return json.loads(f.read() or "{}")
    return {}
 
 
def modo_testar():
    exigir_grupo()
    notas, fotos, sem_codigo, erros = ler_fotos(carregar_vistas())
    linhas = [f"🧪 *Teste · leitura das fotos de nota* (últimos {DIAS} dias)", ""]
    if not notas:
        linhas.append("Nenhuma nota encontrada nas fotos do grupo.")
    for n in notas.values():
        if not n["valida"]:
            linhas.append(f"⚠️ Código lido mas inválido (foto de {n['quem']}, {n['quando']}) – ignorado.")
            continue
        linhas.append(f"• *{n['fornecedor']}* – nota nº {n['numero']} (série {n['serie']}), emitida em {n['aamm']}")
        linhas.append(f"  Foto: {n['quando']} por {n['quem']}")
        if n["no_linx"]:
            dia = n["no_linx"][:10].split("-")
            linhas.append(f"  ✅ Já aparece na Manifestação do Linx (desde {dia[2]}/{dia[1]})")
        else:
            linhas.append("  ⏳ Ainda NÃO aparece na Manifestação do Linx")
    linhas.append("")
    linhas.append(f"Fotos/arquivos no período: {fotos} · sem código de nota legível: {sem_codigo}")
    if erros:
        linhas.append(f"Fotos que não consegui abrir: {len(erros)}")
    texto = "\n".join(linhas)
    print(texto)
    for e in erros:
        print("  erro:", e)
    if not LEMBRETE:
        raise SystemExit("ERRO: falta o segredo LEMBRETE_ID")
    enviar(texto, LEMBRETE)
    print("Resumo enviado para o LEMBRETE_ID (só para você).")
 
 
def _nome_curto(nome):
    return (nome or "").split("(")[0].strip()
 
 
def _mesmo_fornecedor(info, remetente):
    # confere pela 1ª palavra do nome conhecido (DISFROTA, FORTE, NEVES...); se o fornecedor não for conhecido, aceita
    if info["cnpj"] not in FORNECEDORES:
        return True
    palavra = re.sub(r"[^A-Z]", "", info["fornecedor"].split()[0].upper().replace("Ó", "O"))
    rem = (remetente or "").upper().replace("Ó", "O")
    return palavra[:5] in re.sub(r"[^A-Z]", "", rem) or palavra == "CERVEJARIA" and "PETROPOLIS" in rem
 
 
def modo_status(so_fila=False):
    exigir_grupo()
    if not os.path.exists("linx.json"):
        raise SystemExit("ERRO: não achei o linx.json (o passo do Linx não rodou)")
    with open("linx.json", encoding="utf-8") as f:
        linx = json.load(f)
    manifesto = {n["chave"]: n for n in (linx.get("manifesto") or [])}
    lanc = (linx.get("lancadas") or {}).get("lista") or []
    notas, fotos, sem_codigo, erros = ler_fotos(carregar_vistas())
    hoje = datetime.now(FUSO)
 
    pend = linx.get("pendentes")
    pend_nums = {str(int(p["numero"])) for p in pend} if pend is not None else None
 
    def lancada(info):
        # fonte principal: está na Manifestação do Linx e NÃO está mais em "NF-e importar" = já foi lançada
        num = str(int(info["chave"][25:34]))
        if pend_nums is not None and num in pend_nums:
            return None  # está na fila "NF-e importar": ainda não foi lançada
        if pend_nums is not None and info["chave"] in manifesto:
            return {"entrada": "", "numero": info["numero"]}
        for l in lanc:
            try:
                if int(l["numero"]) == int(info["chave"][25:34]) and str(int(l["serie"] or 0)) == info["serie"] and _mesmo_fornecedor(info, l["remetente"]):
                    return l
            except ValueError:
                continue
        return None
 
    pendentes, lancadas_ok = [], []
    for n in notas.values():
        if not n["valida"]:
            continue
        l = lancada(n)
        if l:
            lancadas_ok.append((n, l))
        else:
            pendentes.append(n)
 
    # notas que aparecem no Linx, ainda não lançadas e sem foto de chegada
    fotografadas = set(notas)
    sem_foto = []
    for c, m in manifesto.items():
        if c in fotografadas:
            continue
        info = descrever(c)
        if lancada(info):
            continue
        sem_foto.append((info, m))
 
    if so_fila:
        # fila para o lançamento automático: chegou (foto) + já está no Linx + ainda não lançada
        fila = [{"numero": str(int(n["chave"][25:34])), "serie": n["serie"], "fornecedor": _nome_curto(n["fornecedor"]),
                 "chave": n["chave"], "data": f"{n['dt']:%d/%m/%Y %H:%M}", "quem": n["quem"]}
                for n in sorted(pendentes, key=lambda x: x["dt"])
                if n["chave"] in manifesto or (pend_nums is not None and str(int(n["chave"][25:34])) in pend_nums)]
        esperando = [{"numero": n["numero"], "fornecedor": _nome_curto(n["fornecedor"]), "data": f"{n['dt']:%d/%m}", "chave": n["chave"]}
                     for n in pendentes if n["chave"] not in manifesto and not (pend_nums is not None and str(int(n["chave"][25:34])) in pend_nums)]
        with open("fila.json", "w", encoding="utf-8") as f:
            json.dump({"fila": fila, "esperando_linx": esperando}, f, ensure_ascii=False, indent=1)
        print(f"Fila de lançamento: {len(fila)} nota(s) · chegaram mas ainda não estão no Linx: {len(esperando)}")
        for x in fila:
            print("  ", x["fornecedor"], x["numero"], x["data"])
        return
    L = [f"📋 *Situação das notas* · {hoje:%d/%m %H:%M}", "_(teste – só para você)_", ""]
    if pendentes:
        L.append(f"⚠️ *Chegaram e NÃO foram lançadas: {len(pendentes)}*")
        for n in sorted(pendentes, key=lambda x: x["dt"]):
            dias = (hoje.date() - n["dt"].date()).days
            ha = "hoje" if dias == 0 else ("ontem" if dias == 1 else f"há {dias} dias")
            L.append(f"• *{_nome_curto(n['fornecedor'])}* nº {n['numero']} – chegou {n['dt']:%d/%m} ({ha})")
            if n["chave"] in manifesto:
                L.append("  📄 Já está no Linx: pode lançar")
            else:
                L.append("  ⏳ Ainda não aparece no Linx (dá para subir o XML do portal)")
        L.append("")
    else:
        L.append("✅ Todas as notas que chegaram (pelas fotos) já foram lançadas.")
        L.append("")
    if sem_foto:
        L.append(f"📄 *No Linx, sem foto de chegada e não lançadas: {len(sem_foto)}*")
        for info, m in sorted(sem_foto, key=lambda x: x[1].get("emissao", "")):
            L.append(f"• {_nome_curto(m.get('fornecedor') or info['fornecedor'])} nº {info['numero']} – emitida {m.get('emissao', '')}")
        L.append("_(a mercadoria já chegou? se sim, falta a foto no grupo)_")
        L.append("")
    if lancadas_ok:
        L.append(f"✅ *Chegaram e já foram lançadas: {len(lancadas_ok)}*")
        for n, l in sorted(lancadas_ok, key=lambda x: x[0]["dt"]):
            L.append(f"• {_nome_curto(n['fornecedor'])} nº {n['numero']} – chegou {n['dt']:%d/%m}" + (f", entrada no Linx {l['entrada'][:5]}" if l.get('entrada') else ""))
        L.append("")
    L.append(f"Fotos lidas: {fotos} (últimos {DIAS} dias) · sem código de nota: {sem_codigo}")
    texto = "\n".join(L)
    print(texto)
    if not LEMBRETE:
        raise SystemExit("ERRO: falta o segredo LEMBRETE_ID")
    enviar(texto, LEMBRETE)
    print("Relatório enviado para o LEMBRETE_ID (só para você).")
 
 
if __name__ == "__main__":
    if MODO == "grupos":
        modo_grupos()
    elif MODO == "testar":
        modo_testar()
    elif MODO == "status":
        modo_status()
    elif MODO == "fila":
        modo_status(so_fila=True)
    else:
        raise SystemExit(f"ERRO: modo desconhecido: {MODO}")
 
