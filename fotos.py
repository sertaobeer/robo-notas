# Robô de notas · Etapa 1: leitura das fotos de nota (DANFE) no grupo da equipe.  (versão 15)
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
SITE = (E.get("SITE_URL") or "").strip().rstrip("/")
ROBO_TOKEN = (E.get("ROBO_TOKEN") or "").strip()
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


def api(metodo, corpo=None, tentativas=3, query=""):
    if not BASE or not TOKEN:
        raise SystemExit("ERRO: faltam os segredos API_URL e/ou API_TOKEN")
    url = f"{BASE}/{metodo}/{TOKEN}" + (f"?{query}" if query else "")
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


def baixar_midia(m):
    """Baixa a mídia da mensagem; se o downloadUrl antigo expirar ou vier vazio/HTML, pede um link novo."""
    url = m.get("downloadUrl")
    conteudo = None
    if url:
        try:
            c = baixar(url)
            if len(c) >= 400 and not c[:200].lstrip().lower().startswith((b"<!doctype", b"<html")):
                conteudo = c
        except Exception:
            conteudo = None
    if conteudo is None and m.get("idMessage"):
        resp = api("downloadFile", {"chatId": GRUPO, "idMessage": m.get("idMessage")}) or {}
        url2 = resp.get("downloadUrl")
        if url2:
            conteudo = baixar(url2)
    return conteudo


# ---------- chave de acesso ----------
def dv_ok(chave):
    if not re.fullmatch(r"\d{44}", chave):
        return False
    pesos, soma = [2, 3, 4, 5, 6, 7, 8, 9], 0
    for i, d in enumerate(reversed(chave[:43])):
        soma += int(d) * pesos[i % 8]
    resto = soma % 11
    return (0 if resto < 2 else 11 - resto) == int(chave[43])


# v14: o dígito verificador sozinho não basta. O OCR às vezes inventa uma chave de 44 dígitos que, por azar,
# tem modelo "55" e dígito verificador certo, mas com estado inexistente (ex.: 68) ou data absurda (ex.: 2009).
# Esta conferência extra pega essas chaves falsas (a leitura pelo código de barras, que é confiável, passa sempre).
UFS_VALIDAS = {"11","12","13","14","15","16","17","21","22","23","24","25","26","27","28","29",
               "31","32","33","35","41","42","43","50","51","52","53"}
def chave_plausivel(chave):
    if not re.fullmatch(r"\d{44}", chave):
        return False
    if chave[0:2] not in UFS_VALIDAS:
        return False
    mes = int(chave[4:6])
    if not (1 <= mes <= 12):
        return False
    ano = 2000 + int(chave[2:4])
    atual = datetime.now(FUSO).year
    return atual - 2 <= ano <= atual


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
    from PIL import Image, ImageFilter, ImageOps
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(imagem_bytes))).convert("RGB")
    achados = []
    w, h = im.size
    cinza = ImageOps.grayscale(im)
    auto = ImageOps.autocontrast(cinza, cutoff=2)
    nitida = auto.filter(ImageFilter.UnsharpMask(radius=1.5, percent=180, threshold=3))

    tentativas = [im, cinza, auto, nitida]
    # fotos do WhatsApp costumam vir em 1280px ou 1600px: ampliar 2x recupera barras finas do Code 128
    if max(w, h) <= 2200:
        amp = nitida.resize((w * 2, h * 2), Image.Resampling.LANCZOS)
        tentativas.append(amp)
        tentativas.append(amp.rotate(90, expand=True))
        tentativas.append(amp.rotate(270, expand=True))
    elif max(w, h) > 2600:
        tentativas.append(nitida.resize((w // 2, h // 2), Image.Resampling.LANCZOS))

    # binarização em diferentes níveis para fotos com sombra ou pouco contraste
    for limiar in (115, 145, 175):
        tentativas.append(auto.point(lambda p, t=limiar: 255 if p > t else 0))

    # foto torta/de lado: gira
    for ang in (90, 180, 270):
        tentativas.append(nitida.rotate(ang, expand=True))

    # código pequeno na foto: recorta faixas, amplia e aplica nitidez
    for (a, b) in ((0, 0.5), (0.25, 0.75), (0.5, 1.0)):
        faixa = nitida.crop((0, int(h * a), w, int(h * b)))
        tentativas.append(faixa.resize((faixa.width * 2, faixa.height * 2), Image.Resampling.LANCZOS))
        faixa_v = nitida.crop((int(w * a), 0, int(w * b), h))
        tentativas.append(faixa_v.resize((faixa_v.width * 2, faixa_v.height * 2), Image.Resampling.LANCZOS).rotate(90, expand=True))

    for img in tentativas:
        try:
            lidos = zxingcpp.read_barcodes(img)
        except Exception:
            continue
        for r in lidos:
            t = re.sub(r"\D", "", r.text or "")
            if len(t) == 44 and dv_ok(t) and chave_plausivel(t):
                achados.append(t)
        if achados:
            break
    return list(dict.fromkeys(achados))


def ler_pdf(pdf_bytes):
    # DANFE em PDF: procura a chave no texto e, se não tiver, lê o código de barras da 1ª página
    try:
        import pymupdf as fitz  # PyMuPDF
    except Exception:
        try:
            import fitz
        except Exception:
            return []
    achados = []
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    for pg in list(doc)[:2]:
        achados += [c for c in chaves_no_texto(pg.get_text()) if dv_ok(c) and chave_plausivel(c)]
        if not achados:
            pix = pg.get_pixmap(dpi=250)
            achados += ler_codigos(pix.tobytes("png"))
        if achados:
            break
    return list(dict.fromkeys(achados))


def chaves_no_texto(texto):
    t = re.sub(r"[\s.\-]", "", texto or "")
    return re.findall(r"(?<!\d)\d{44}(?!\d)", t)


PALAVRAS_FORTES = (
    "DANFE", "CHAVE DE ACESSO", "DOCUMENTO AUXILIAR", "PROTOCOLO DE AUTORIZ",
    "CONSULTA DE AUTENTICIDADE", "RECEBEMOS DE", "PORTAL NACIONAL",
)
PALAVRAS_NOTA = PALAVRAS_FORTES + (
    "NF-E", "NFE", "NOTA FISCAL", "DESTINAT", "EMITENTE", "DADOS DOS PRODUTOS",
    "CALCULO DO IMPOSTO", "CÁLCULO DO IMPOSTO", "TRANSPORTADOR", "NATUREZA DA OPERA",
    "INSCRI", "VALOR TOTAL", "FOLHA 1", "SERIE", "SÉRIE", "SEFAZ", "CFOP", "NCM",
)


def chaves_por_ocr(texto):
    # a chave vem impressa embaixo do código de barras (ex.: 2325 1100 1556 ...): junta os dígitos de cada linha
    achados = []

    def fix_group(m):
        g = m.group(0)
        if sum(c.isdigit() for c in g) >= 2:
            return g.replace("O", "0").replace("o", "0").replace("I", "1").replace("l", "1").replace("|", "1")
        return g

    def norm_digits(s):
        s = re.sub(r"\b[0-9OoIl|]{4}\b", fix_group, s)
        return re.sub(r"\D", "", s)

    linhas = [norm_digits(l) for l in (texto or "").splitlines()]
    blocos = linhas + [a + b for a, b in zip(linhas, linhas[1:])]
    for d in blocos:
        for i in range(0, max(0, len(d) - 43)):
            c = d[i:i + 44]
            if c[20:22] == "55" and dv_ok(c) and chave_plausivel(c):
                achados.append(c)
    return list(dict.fromkeys(achados))


def numeros_por_ocr(texto):
    # números soltos de 4 a 9 dígitos (ex.: "Nº 410116", "000.410.116"): servem para achar a nota na lista do Linx
    nums = set()
    for m in re.finditer(r"(?<![\d./-])(\d{1,3}(?:\.\d{3}){1,2}|\d{4,9})(?![\d/-]|\.\d)", texto or ""):
        n = int(m.group(1).replace(".", ""))
        if 1000 <= n <= 999999999:
            nums.add(str(n))
    return nums


def ler_ocr(imagem_bytes):
    """Lê o texto da foto. Devolve (chaves, parece_nota, números, trecho_texto)."""
    import shutil
    import subprocess
    import tempfile
    from PIL import Image, ImageFilter, ImageOps
    if not shutil.which("tesseract"):
        return [], None, set(), ""
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(imagem_bytes))).convert("L")
    # amplia fotos comprimidas do WhatsApp (1280-1600px) para ~2400px antes do OCR
    if max(im.size) < 2200:
        f = min(2.0, 2400 / max(im.size))
        im = im.resize((int(im.width * f), int(im.height * f)), Image.Resampling.LANCZOS)
    elif max(im.size) > 2800:
        f = 2600 / max(im.size)
        im = im.resize((int(im.width * f), int(im.height * f)), Image.Resampling.LANCZOS)
    im = ImageOps.autocontrast(im, cutoff=2).filter(ImageFilter.SHARPEN)

    langs = subprocess.run(["tesseract", "--list-langs"], capture_output=True, text=True).stdout
    lang_arg = ["-l", "por+eng"] if "por" in langs else []

    def ocr(img, psm):
        with tempfile.TemporaryDirectory() as tmp:
            arq = os.path.join(tmp, "o.png")
            img.save(arq)
            try:
                return subprocess.run(
                    ["tesseract", arq, "stdout", *lang_arg, "--psm", str(psm)],
                    capture_output=True, text=True, timeout=45
                ).stdout
            except Exception:
                return ""

    def score(t):
        u = (t or "").upper()
        fortes = sum(1 for w in PALAVRAS_FORTES if w in u)
        gerais = sum(1 for w in PALAVRAS_NOTA if w in u)
        return fortes * 2 + gerais, fortes, gerais

    melhor, melhor_ang, melhor_sc, chaves = "", 0, (-1, 0, 0), []
    for ang in (0, 90, 270, 180):
        t = ocr(im.rotate(ang, expand=True) if ang else im, 3)
        sc = score(t)
        if sc > melhor_sc:
            melhor, melhor_ang, melhor_sc = t, ang, sc
        chaves = chaves_por_ocr(t)
        if chaves or sc[1] >= 1 or sc[2] >= 3:
            break

    _, fortes, gerais = melhor_sc
    parece = (fortes >= 1) or (gerais >= 2)
    textos = melhor
    if parece and not chaves:
        g = im.rotate(melhor_ang, expand=True) if melhor_ang else im
        for psm in (6, 11):
            t = ocr(g, psm)
            textos += "\n" + t
            chaves = chaves_por_ocr(t)
            if chaves:
                break
    trecho = re.sub(r"\s+", " ", melhor).strip()[:90]
    return chaves, parece, (numeros_por_ocr(textos) if parece else set()), trecho


def ler_email_xml():
    """Lê (sem apagar e sem marcar como lido) os e-mails dos últimos dias e guarda os XML de NF-e
    destinados ao CNPJ da loja em xml_grupo/<chave>.xml. Só roda se EMAIL_USUARIO e EMAIL_SENHA existirem."""
    import email
    import imaplib
    import zipfile
    usuario, senha = os.environ.get("EMAIL_USUARIO", "").strip(), os.environ.get("EMAIL_SENHA", "").strip()
    if not usuario or not senha:
        return None
    host = os.environ.get("EMAIL_IMAP", "").strip() or "imap.gmail.com"
    cnpj_loja = re.sub(r"\D", "", os.environ.get("CNPJ_LOJA", ""))
    os.makedirs("xml_grupo", exist_ok=True)
    achadas = []

    def guardar(conteudo):
        ch = re.findall(rb"<chNFe>(\d{44})</chNFe>", conteudo) or re.findall(rb'Id="NFe(\d{44})"', conteudo)
        dest = re.search(rb"<dest>.*?<CNPJ>(\d{14})</CNPJ>", conteudo, re.S)
        if not ch or (cnpj_loja and (not dest or dest.group(1).decode() != cnpj_loja)):
            return
        c = ch[0].decode()
        with open(os.path.join("xml_grupo", c + ".xml"), "wb") as fx:
            fx.write(conteudo)
        achadas.append(c)

    try:
        M = imaplib.IMAP4_SSL(host, timeout=60)
        M.login(usuario, senha)
        M.select("INBOX", readonly=True)
        desde = (datetime.now(FUSO) - timedelta(days=DIAS)).strftime("%d-%b-%Y")
        if "gmail" in host:
            st, dados = M.search(None, "X-GM-RAW", f'"has:attachment (filename:xml OR filename:zip) newer_than:{DIAS}d"')
        else:
            st, dados = M.search(None, "SINCE", desde)
        ids = (dados[0] or b"").split()[-300:]
        for i in ids:
            st, msg = M.fetch(i, "(BODY.PEEK[])")
            if st != "OK" or not msg or not msg[0]:
                continue
            em = email.message_from_bytes(msg[0][1])
            for parte in em.walk():
                nome = (parte.get_filename() or "").lower()
                if not nome.endswith((".xml", ".zip")):
                    continue
                corpo = parte.get_payload(decode=True) or b""
                if nome.endswith(".zip"):
                    try:
                        with zipfile.ZipFile(io.BytesIO(corpo)) as z:
                            for n in z.namelist():
                                if n.lower().endswith(".xml"):
                                    guardar(z.read(n))
                    except Exception:
                        pass
                else:
                    guardar(corpo)
        M.logout()
    except Exception as e:
        print(f"Aviso: não consegui ler o e-mail ({host}): {e}")
        return {"erro": str(e)[:150], "xml": []}
    achadas = list(dict.fromkeys(achadas))
    print(f"E-mail: {len(achadas)} XML de NF-e para a loja nos últimos {DIAS} dias")
    return {"xml": achadas}


# ---------- modos ----------
def modo_grupos():
    contatos = api("getContacts") or []
    grupos = [c for c in contatos if c.get("type") == "group" or str(c.get("id", "")).endswith("@g.us")]
    if not grupos:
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


ARQ_LIDAS = os.path.join("dados", "fotos_lidas.json")
LIDAS = {}
# notas que o robô JÁ CONFIRMOU lançadas no Linx (chave → data). Fica guardado entre as rodadas:
# assim uma nota antiga (ex.: de novembro) não volta para a fila nem é conferida de novo no Linx a cada rodada.
ARQ_JA = os.path.join("dados", "ja_lancadas.json")


def ja_carregar():
    try:
        with open(ARQ_JA, encoding="utf-8") as f:
            return json.load(f) or {}
    except (OSError, ValueError):
        return {}


def ja_salvar(ja):
    corte = (datetime.now(FUSO) - timedelta(days=180)).strftime("%Y-%m-%d")
    ja = {c: d for c, d in ja.items() if len(c) == 44 and c.isdigit() and str(d)[:10] >= corte}
    os.makedirs("dados", exist_ok=True)
    with open(ARQ_JA, "w", encoding="utf-8") as f:
        json.dump(ja, f)
    return ja


def ler_fotos(vistas):
    global LIDAS
    try:
        with open(ARQ_LIDAS, encoding="utf-8") as f:
            LIDAS = json.load(f) or {}
    except Exception:
        LIDAS = {}
    try:
        return _ler_fotos(vistas)
    finally:
        try:
            os.makedirs("dados", exist_ok=True)
            vivas = getattr(ler_fotos, "ids", None)
            if vivas:
                LIDAS = {k: v for k, v in LIDAS.items() if k in vivas}
            with open(ARQ_LIDAS, "w", encoding="utf-8") as f:
                json.dump(LIDAS, f, ensure_ascii=False)
        except Exception as e:
            print("Aviso: não consegui guardar as fotos já lidas:", e)


def _ler_fotos(vistas):
    limite = time.time() - DIAS * 86400
    hist = []
    for qtd in (500, 1500, 4000, 10000):
        hist = api("getChatHistory", {"chatId": GRUPO, "count": qtd}) or []
        mais_velha = min((m.get("timestamp", 0) for m in hist), default=0)
        if len(hist) < qtd or mais_velha <= limite:
            break
    ids = {m.get("idMessage") for m in hist}
    grupos_diario = {}
    for metodo in ("lastIncomingMessages", "lastOutgoingMessages"):
        try:
            extra = api(f"{metodo}", None, tentativas=2, query=f"minutes={min(DIAS, 7) * 1440}") or []
        except BaseException as e:
            print(f"Aviso: não consegui ler {metodo}: {e}")
            continue
        for m in extra:
            cid = str(m.get("chatId") or "")
            if cid.endswith("@g.us"):
                g = grupos_diario.setdefault(cid, {"n": 0, "ult": 0, "nome": ""})
                g["n"] += 1
                g["ult"] = max(g["ult"], m.get("timestamp", 0) or 0)
                g["nome"] = g["nome"] or m.get("chatName") or ""
        novos = [m for m in extra if m.get("chatId") == GRUPO and m.get("idMessage") not in ids]
        for m in novos:
            m.setdefault("type", "incoming" if metodo == "lastIncomingMessages" else "outgoing")
            ids.add(m.get("idMessage"))
        hist += novos
        print(f"{metodo}: {len(extra)} mensagens no diário, {len(novos)} do grupo que não estavam no histórico")
    tipos = {}
    for m in hist:
        if m.get("timestamp", 0) >= limite:
            k = (m.get("type", "?"), m.get("typeMessage", "?"))
            tipos[k] = tipos.get(k, 0) + 1
    print("Tipos de mensagem no período:", tipos)
    ler_fotos.ids = {str(m.get("idMessage")) for m in hist if m.get("idMessage")}
    ler_fotos.ultima = max((m.get("timestamp", 0) or 0 for m in hist), default=0)
    ler_fotos.grupos_diario = grupos_diario
    if ler_fotos.ultima:
        print(f"Última mensagem recebida do grupo configurado: {datetime.fromtimestamp(ler_fotos.ultima, FUSO):%d/%m %H:%M}")
    for cid, g in sorted(grupos_diario.items(), key=lambda x: -x[1]["ult"])[:10]:
        marca = "  <== GRUPO_FOTOS_ID" if cid == GRUPO else ""
        print(f"  grupo no diário: {g['nome'] or '(sem nome)'} · {g['n']} msg · última {datetime.fromtimestamp(g['ult'], FUSO):%d/%m %H:%M} · {cid[-12:]}{marca}")
    ler_fotos.recebidas_img = sum(v for (t, tm), v in tipos.items() if t == "incoming" and tm in ("imageMessage", "documentMessage"))
    ler_fotos.enviadas_img = sum(v for (t, tm), v in tipos.items() if t == "outgoing" and tm in ("imageMessage", "documentMessage"))
    print(f"Mensagens lidas do grupo: {len(hist)} (desde {datetime.fromtimestamp(min((m.get('timestamp', 0) for m in hist), default=0), FUSO):%d/%m %H:%M})")
    os.makedirs("xml_grupo", exist_ok=True)
    textos_chegada = []
    ler_fotos.textos_chegada = textos_chegada
    candidatas = []
    lidas_ts = []
    outras_detalhes = []
    fotos = outras = 0
    notas = {}
    erros = []
    for m in sorted(hist, key=lambda x: x.get("timestamp", 0)):
        ts = m.get("timestamp", 0)
        if ts < limite:
            continue
        quem = m.get("senderName") or m.get("senderContactName") or ("loja" if m.get("type") == "outgoing" else "?")
        quando = datetime.fromtimestamp(ts, FUSO)
        tipo = m.get("typeMessage", "")
        textos = [m.get("textMessage"), m.get("caption"), (m.get("extendedTextMessage") or {}).get("text"),
                  (m.get("quotedMessage") or {}).get("textMessage"), (m.get("quotedMessage") or {}).get("caption")]
        chaves = []
        for t in textos:
            chaves += chaves_no_texto(t or "")
        nome_arq = (m.get("fileName") or "").lower()
        nums_ocr = set()
        if not chaves and tipo in ("textMessage", "extendedTextMessage"):
            txt = " ".join(t for t in textos if t)
            if re.search(r"(?i)\b(chegou|chegaram|chegada|recebi|recebemos|nota|nf|nfe|danfe)\b", txt):
                nums_txt = numeros_por_ocr(txt)
                if nums_txt:
                    textos_chegada.append({"quando": f"{quando:%d/%m %H:%M} ({quem})", "numeros": sorted(nums_txt), "dt": quando, "quem": quem})
        eh_midia = (
            tipo in ("imageMessage", "documentMessage", "stickerMessage")
            or nome_arq.endswith((".pdf", ".xml", ".jpg", ".jpeg", ".png", ".webp"))
            or (bool(m.get("downloadUrl")) and tipo not in ("audioMessage", "pttMessage", "videoMessage"))
        )
        if eh_midia:
            fotos += 1
            mid = str(m.get("idMessage") or "")
            memo = LIDAS.get(mid) if mid and not nome_arq.endswith(".xml") else None
            if memo is not None and not memo.get("outra") and not memo.get("c") and memo.get("v", 0) < 15:
                memo = None  # v15: foto de nota sem chave lida por versão antiga – lê de novo uma vez
            if memo is not None:
                # foto já lida numa rodada anterior: usa o resultado guardado (não baixa nem lê de novo)
                chaves += memo.get("c", [])
                nums_ocr = set(memo.get("n", []))
                if memo.get("outra"):
                    outras += 1
                    outras_detalhes.append(memo.get("info", ""))
                    continue
                if not chaves:
                    candidatas.append((ts, f"{quando:%d/%m %H:%M} ({quem})", sorted(nums_ocr), quando, quem))
            else:
              try:
                conteudo = baixar_midia(m)
                if not conteudo:
                    erros.append(f"{quando:%d/%m %H:%M} {quem}: arquivo sem link de download")
                    continue
                eh_xml = nome_arq.endswith(".xml") or conteudo[:200].lstrip().startswith(b"<")
                if eh_xml:
                    ch = re.findall(rb"<chNFe>(\d{44})</chNFe>", conteudo) or re.findall(rb'Id="NFe(\d{44})"', conteudo)
                    for c in ch:
                        c = c.decode()
                        chaves.append(c)
                        with open(os.path.join("xml_grupo", c + ".xml"), "wb") as fx:
                            fx.write(conteudo)
                elif nome_arq.endswith(".pdf") or conteudo[:4] == b"%PDF":
                    chaves += ler_pdf(conteudo)
                else:
                    chaves += ler_codigos(conteudo)
                    if not chaves:
                        ch_ocr, parece, nums_ocr, trecho = ler_ocr(conteudo)
                        chaves += ch_ocr
                        if not chaves and parece is False:
                            outras += 1
                            info_img = f"{quando:%d/%m %H:%M} ({quem}) · {len(conteudo)//1024}KB" + (f' · "{trecho}"' if trecho else " · sem texto")
                            outras_detalhes.append(info_img)
                            print(f"  [ignorada - não parece nota] {info_img}")
                            if mid:
                                LIDAS[mid] = {"outra": 1, "info": info_img}
                            continue
                if mid and not eh_xml:
                    LIDAS[mid] = {"c": list(dict.fromkeys(chaves)), "n": sorted(nums_ocr), "v": 15}
              except Exception as e:
                erros.append(f"{quando:%d/%m %H:%M} {quem}: {e}")
              if not chaves:
                candidatas.append((ts, f"{quando:%d/%m %H:%M} ({quem})", sorted(nums_ocr), quando, quem))
        if chaves:
            lidas_ts.append(ts)
        for c in chaves:
            if c in notas:
                continue
            info = descrever(c)
            info["valida"] = dv_ok(c) and info["modelo"] == "55"
            info["quem"], info["dt"], info["quando"] = quem, quando, f"{quando:%d/%m %H:%M}"
            info["no_linx"] = vistas.get(c)
            notas[c] = info
    # v15: antes, foto sem chave a menos de 2 h de outra lida era descartada calada ("deve ser a 2ª foto da mesma nota").
    # Quando chegam várias notas juntas, isso jogava fora as outras notas. Agora todas vão para o resgate pelo número
    # lido na foto (Manifestação / NF-e importar do Linx); só não viram alarme de "ilegível" as que estão perto de outra lida.
    perto = lambda c: any(abs(c[0] - u) <= 7200 for u in lidas_ts)
    sobram = [c for c in candidatas if not perto(c)]
    ilegiveis = [c[1] for c in sobram]
    sem_codigo = len(ilegiveis)
    ler_fotos.sem_chave = [{"quando": c[1], "numeros": c[2], "dt": c[3], "quem": c[4], "perto": perto(c)} for c in candidatas]
    print(f"Fotos/arquivos: {fotos} · com chave: {len(lidas_ts)} · outras fotos (não são nota): {outras} · "
          f"nota sem chave perto de outra lida: {len(candidatas) - len(ilegiveis)} · nota ilegível: {sem_codigo}")
    ler_fotos.ilegiveis = ilegiveis
    ler_fotos.outras = outras
    ler_fotos.outras_detalhes = outras_detalhes
    return notas, fotos, sem_codigo, erros


def saude_grupo():
    """Confere se o robô ainda recebe as mensagens do grupo: estado da Green API, nome do grupo configurado,
    se o número da loja ainda participa dele e a data da última mensagem recebida. Devolve avisos (texto)."""
    avisos = []
    nome = "?"
    try:
        estado = (api("getStateInstance", tentativas=2) or {}).get("stateInstance") or "?"
    except BaseException as e:
        estado = f"? ({e})"
    print("Estado da Green API:", estado)
    if estado not in ("authorized", "?") and not str(estado).startswith("?"):
        avisos.append(f"⚠️ A Green API está \"{estado}\": o WhatsApp da loja desconectou. Abra o console da Green API e conecte de novo (QR code).")
    try:
        cfg = api("getSettings", tentativas=2) or {}
        nomes = {"incomingWebhook": "Receber notificações de mensagens e arquivos recebidos",
                 "outgoingMessageWebhook": "Receber notificações de mensagens enviadas pelo telefone",
                 "outgoingAPIMessageWebhook": "Receber notificações de mensagens enviadas pela API"}
        print("Configurações da Green API:", {k: cfg.get(k) for k in nomes})
        desl = [v for k, v in nomes.items() if k in cfg and str(cfg.get(k)).lower() != "yes"]
        if desl:
            avisos.append("⚠️ Na Green API estão DESLIGADAS: " + "; ".join(f'"{x}"' for x in desl) +
                          ". Sem isso o robô não vê as fotos mandadas pelo celular da loja. Ligue no console da Green API (Settings) e salve.")
    except BaseException as e:
        print("Aviso: não consegui ler as configurações da Green API:", e)
    meu = ""
    try:
        meu = re.sub(r"\D", "", str((api("getWaSettings", tentativas=2) or {}).get("phone") or ""))
    except BaseException as e:
        print("Aviso: não consegui ler o número da Green API:", e)
    try:
        g = api("getGroupData", {"groupId": GRUPO}, tentativas=2) or {}
        nome = g.get("subject") or "?"
        parts = [re.sub(r"\D", "", str(p.get("id", "")).split("@")[0]) for p in (g.get("participants") or [])]
        esta = "?" if not (meu and parts) else ("sim" if meu in parts else "NÃO")
        print(f"Grupo configurado (GRUPO_FOTOS_ID): \"{nome}\" · {len(parts)} participantes · número da Green API no grupo: {esta}")
        if esta == "NÃO":
            avisos.append(f"⚠️ O número do robô (Green API) NÃO está mais no grupo \"{nome}\". Adicione esse número de volta ao grupo.")
    except BaseException as e:
        print("Aviso: não consegui ler os dados do grupo configurado:", e)
    saude_grupo.nome = nome
    ult = getattr(ler_fotos, "ultima", 0)
    if ult and time.time() - ult > 2 * 86400:
        outros = [g for cid, g in getattr(ler_fotos, "grupos_diario", {}).items() if cid != GRUPO and g["ult"] > ult]
        txt = (f"⚠️ A última mensagem que o robô recebeu do grupo \"{nome}\" é de {datetime.fromtimestamp(ult, FUSO):%d/%m %H:%M}. "
               "Se mandaram fotos depois disso, o robô não está recebendo o grupo.")
        if outros:
            txt += " Grupos com mensagens mais novas: " + ", ".join(sorted({g["nome"] or "(sem nome)" for g in outros})[:6]) + \
                   ". Se o grupo das notas mudou, rode o modo \"grupos\" e atualize o segredo GRUPO_FOTOS_ID."
        avisos.append(txt)
    for a in avisos:
        print(a)
    return avisos


# ---------- fotos tiradas pelo site ("Lançar nota fiscal") ----------
def site(metodo, caminho, corpo=None):
    """Chama o site de conferência (mesmo ROBO_TOKEN do robô do caixa). Devolve None se não estiver configurado."""
    if not SITE or not ROBO_TOKEN:
        return None
    dados = json.dumps(corpo).encode() if corpo is not None else None
    req = urllib.request.Request(SITE + caminho, data=dados, method=metodo,
                                 headers={"Content-Type": "application/json", "x-robo-token": ROBO_TOKEN,
                                          "User-Agent": "robo-notas"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read().decode() or "null")


def site_avisar(itens):
    if not itens:
        return
    try:
        site("POST", "/api/robo/notas-fotos", {"itens": itens})
    except Exception as e:
        print("Aviso: não consegui avisar o site:", e)


def ler_fotos_site(notas, gravar_status=True):
    """Lê as fotos de nota enviadas pelo botão "Lançar nota fiscal" do site e junta em `notas`
    (como se tivessem chegado pelo grupo). Guarda em site_notas.json qual foto virou qual chave."""
    import base64
    try:
        resp = site("GET", "/api/robo/notas-fotos")
    except Exception as e:
        print("Aviso: não consegui ler as fotos do site:", e)
        return []
    if resp is None:
        print("Fotos do site: SITE_URL/ROBO_TOKEN não configurados neste passo – pulei")
        return []
    itens = resp.get("itens") or []
    ler_fotos_site.marcadas = [c for c in (resp.get("marcadas") or []) if len(str(c)) == 44]
    avisos, mapa = [], []
    for it in itens:
        ch = it.get("chave") or ""
        try:
            dt = datetime.fromisoformat(str(it.get("criadoEm")).replace("Z", "+00:00"))
            dt = (dt if dt.tzinfo else dt.replace(tzinfo=FUSO)).astimezone(FUSO)  # o site grava a hora local (Fortaleza)
        except Exception:
            dt = datetime.now(FUSO)
        quem = str(it.get("por") or "?")
        if not quem.endswith("(grupo)"):
            quem += " (site)"
        if not ch and it.get("dados"):
            try:
                b = base64.b64decode(str(it["dados"]).split(",", 1)[-1])
                achadas = ler_codigos(b)
                if not achadas:
                    achadas = ler_ocr(b)[0]
                achadas = [c for c in achadas if dv_ok(c) and c[20:22] == "55" and chave_plausivel(c)]
            except Exception as e:
                achadas = []
                print(f"  foto do site {it.get('id')}: erro ao ler: {e}")
            if achadas:
                ch = achadas[0]
                info = descrever(ch)
                avisos.append({"id": it["id"], "status": "lida", "chave": ch,
                               "detalhe": f"{info['fornecedor']} – nota nº {info['numero']}. Lançando no Linx…"})
            else:
                avisos.append({"id": it["id"], "status": "ilegivel",
                               "detalhe": "Não consegui ler o código de barras. Tire outra foto mais de perto, com o código nítido e sem reflexo (ou digite a chave)."})
                print(f"  foto do site {it.get('id')} ({quem}): ilegível")
                continue
        elif not ch:
            continue
        print(f"  foto do site {it.get('id')} ({quem}): chave {ch}")
        mapa.append({"id": it["id"], "chave": ch, "status": it.get("status")})
        if ch not in notas:
            info = descrever(ch)
            info.update(valida=dv_ok(ch) and info["modelo"] == "55", quem=quem, dt=dt,
                        quando=f"{dt:%d/%m %H:%M}", no_linx=None, site_id=it["id"])
            notas[ch] = info
    print(f"Fotos do site: {len(itens)} na fila · com chave: {len(mapa)}")
    with open("site_notas.json", "w", encoding="utf-8") as f:
        json.dump(mapa, f, ensure_ascii=False)
    if gravar_status:
        site_avisar(avisos)
    return mapa


# ---------------------------------------------------------------- bebidas gelando (v15)
# Quando o robô GRAVA uma nota no Linx (auto.json), manda os itens ao site. O site avisa no grupo CAIXA
# quais bebidas geladas ativar no Zé/iFood 8 h depois da chegada (hora da foto) e agenda o "ligar sozinho".
# Itens: do XML (xml_grupo/<chave>.xml) quando houver; senão, os itens que o robô leu na tela do Linx.
# Memória: dados/gelar_enviadas.json (cada nota vai uma vez só).
ARQ_GELAR = os.path.join("dados", "gelar_enviadas.json")


def _qtd(v):
    try:
        return ("%g" % float(v)) if v else ""
    except ValueError:
        return str(v)


def gelar_itens_xml(caminho):
    import xml.etree.ElementTree as ET
    raiz = ET.parse(caminho).getroot()
    ns = lambda t: "{http://www.portalfiscal.inf.br/nfe}" + t
    emit = raiz.find(".//" + ns("emit"))
    forn = ""
    if emit is not None:
        forn = (emit.findtext(ns("xFant")) or emit.findtext(ns("xNome")) or "").strip()
    itens = []
    for det in raiz.iter(ns("det")):
        prod = det.find(ns("prod"))
        if prod is None:
            continue
        ean = ""
        for campo in ("cEANTrib", "cEAN"):  # unidade primeiro (é o que o iFood costuma ter)
            v = (prod.findtext(ns(campo)) or "").strip()
            if v.isdigit() and len(v) >= 8:
                ean = v
                break
        itens.append({"n": int(det.get("nItem") or len(itens) + 1), "nome": (prod.findtext(ns("xProd")) or "").strip()[:160],
                      "ean": ean, "qtd": (_qtd(prod.findtext(ns("qCom"))) + " " + (prod.findtext(ns("uCom")) or "")).strip()})
    return forn, itens


def _chegou_iso(s):
    # "16/12/2026 20:16" -> "2026-12-16T20:16:00"
    m = re.match(r"(\d{2})/(\d{2})/(\d{4})(?:\s+(\d{2}):(\d{2}))?", str(s or ""))
    if not m:
        return ""
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}T{m.group(4) or '12'}:{m.group(5) or '00'}:00"


def gelar_enviar():
    if not SITE or not ROBO_TOKEN or not os.path.exists("auto.json"):
        return
    try:
        with open("auto.json", encoding="utf-8") as f:
            res = json.load(f) or []
    except (OSError, ValueError):
        return
    try:
        with open(ARQ_GELAR, encoding="utf-8") as f:
            enviadas = json.load(f) or {}
    except (OSError, ValueError):
        enviadas = {}
    notas = []
    for x in res:
        ch = str(x.get("chave") or "")
        if not x.get("gravada") or len(ch) != 44 or ch in enviadas or ch[20:22] == "65":
            continue
        forn, itens = str(x.get("fornecedor") or ""), []
        arq = os.path.join("xml_grupo", ch + ".xml")
        if os.path.exists(arq):
            try:
                forn_x, itens = gelar_itens_xml(arq)
                forn = forn_x or forn
            except Exception as e:  # XML quebrado: usa os itens da tela do Linx
                print("Bebidas gelando: não li o XML", ch, e)
        if not itens:
            itens = [{"n": i.get("n"), "nome": i.get("nome") or i.get("nota") or "", "ean": i.get("ean") or "", "qtd": i.get("qtd") or ""}
                     for i in (x.get("itens") or []) if (i.get("nome") or i.get("nota"))]
        if itens:
            notas.append({"chave": ch, "fornecedor": forn, "quando": _chegou_iso(x.get("chegou")), "itens": itens})
    if not notas:
        print("Bebidas gelando: nenhuma nota gravada nesta rodada.")
        return
    try:
        r = site("POST", "/api/robo/gelar/chegadas", {"notas": notas[:30]}) or {}
        hoje = datetime.now(FUSO).strftime("%Y-%m-%d")
        for n in notas[:30]:
            enviadas[n["chave"]] = hoje
        corte = (datetime.now(FUSO) - timedelta(days=60)).strftime("%Y-%m-%d")
        enviadas = {c: d for c, d in enviadas.items() if d >= corte}
        os.makedirs("dados", exist_ok=True)
        with open(ARQ_GELAR, "w", encoding="utf-8") as f:
            json.dump(enviadas, f)
        for n in r.get("notas") or []:
            print(f"Bebidas gelando: nota {n.get('chave', '')[25:34]} – {n.get('itens')} itens" + (" (velha, não agendei)" if n.get("velha") else f", liga às {str(n.get('ligaEm', ''))[11:16]}"))
        print("Aviso no grupo CAIXA:", r.get("caixa"))
    except Exception as e:
        print("Bebidas gelando: o site não aceitou (já tem a versão 2026.12.17h?):", e)


def casa(x, ch, num):
    """O resultado x é desta nota? Pela chave (dois fornecedores podem ter o mesmo número); sem chave, pelo número."""
    c = str(x.get("chave") or "")
    return c == ch if len(c) == 44 else str(x.get("nota") or "").lstrip("0") == num


def avisos_das_notas(mapa, res, lancadas, ja, esperando, so_terminadas=False):
    gravar = (E.get("GRAVAR") or "").strip() == "sim"
    avisos = []
    for m in mapa:
        ch, num = m["chave"], str(int(m["chave"][25:34]))
        info = descrever(ch)
        nome = f"{info['fornecedor']} – nota nº {info['numero']}"
        if so_terminadas and not any(casa(x, ch, num) for x in res):
            continue
        if ch[20:22] == "65":
            avisos.append({"id": m["id"], "status": "manual", "chave": ch, "detalhe": "Nota de consumidor (NFC-e, compra em mercado): o robô não lança – lance à mão no Linx e aperte \"já foi lançada\"."})
            continue
        if ch in lancadas or ch in ja:
            avisos.append({"id": m["id"], "status": "lancada", "chave": ch, "detalhe": f"{nome}: já está lançada no Linx ✓"})
            continue
        r = next((x for x in res if casa(x, ch, num)), None)
        if r is None:
            if ch in esperando:
                avisos.append({"id": m["id"], "status": "esperando", "chave": ch,
                               "detalhe": f"{nome}: ainda não apareceu no Linx (a SEFAZ libera em algumas horas). O robô tenta de novo sozinho."})
            elif m.get("status") == "nova":
                avisos.append({"id": m["id"], "status": "lida", "chave": ch, "detalhe": f"{nome}: na fila do robô."})
            continue
        travas = "; ".join(r.get("travas") or [])[:300]
        if r.get("etapa") == "já lançada" and not r.get("gravada"):
            repetida = " ATENÇÃO: ela aparece mais de uma vez no Linx, confira." if "ATENÇÃO" in travas else ""
            avisos.append({"id": m["id"], "status": "lancada", "chave": ch, "detalhe": f"{nome}: já estava lançada no Linx, não lancei de novo ✓{repetida}"})
        elif r.get("gravada"):
            avisos.append({"id": m["id"], "status": "lancada", "chave": ch, "detalhe": f"{nome}: lançada no Linx ✓"})
        elif r.get("erro"):
            avisos.append({"id": m["id"], "status": "erro", "chave": ch, "detalhe": f"{nome}: erro – {str(r['erro'])[:250]}. O robô tenta de novo no próximo horário."})
        elif travas and re.search(r"(?i)xml|ci[eê]ncia|sefaz|resumo", travas):
            avisos.append({"id": m["id"], "status": "esperando", "chave": ch, "detalhe": f"{nome}: esperando a SEFAZ liberar o XML. O robô tenta de novo sozinho."})
        elif travas:
            avisos.append({"id": m["id"], "status": "erro", "chave": ch, "detalhe": f"{nome}: o robô não gravou – {travas}"})
        elif not gravar:
            avisos.append({"id": m["id"], "status": "ensaio", "chave": ch, "detalhe": f"{nome}: ensaio feito (nada gravado)."})
        elif r.get("etapa") == "salvar clicado" and so_terminadas:
            avisos.append({"id": m["id"], "status": "lida", "chave": ch, "detalhe": f"{nome}: gravada, conferindo no Linx."})
        else:
            avisos.append({"id": m["id"], "status": "lida", "chave": ch, "detalhe": f"{nome}: na fila do robô ({r.get('etapa') or 'em andamento'})."})
    return avisos


def modo_parcial():
    """v47: no meio do lançamento, conta ao site só as notas que já terminaram (não encerra a rodada)."""
    try:
        with open("site_notas.json", encoding="utf-8") as f:
            mapa = json.load(f) or []
        with open("auto-parcial.json", encoding="utf-8") as f:
            res = json.load(f) or []
    except (OSError, ValueError):
        return
    avisos = avisos_das_notas(mapa, res, set(), set(), set(), so_terminadas=True)
    if avisos:
        site("POST", "/api/robo/notas-fotos", {"itens": avisos})


def modo_retorno():
    """Depois do lançamento: conta ao site o que aconteceu com cada foto enviada por lá
    (e avisa que a rodada acabou: se chegou foto nova no meio, o site chama a próxima rodada na hora)."""
    try:
        gelar_enviar()
    except Exception as e:
        print("Bebidas gelando falhou (sigo):", e)
    mapa = []
    if os.path.exists("site_notas.json"):
        with open("site_notas.json", encoding="utf-8") as f:
            mapa = json.load(f) or []
    ja = ja_carregar()
    hoje_s = datetime.now(FUSO).strftime("%Y-%m-%d")
    try:
        with open("auto.json", encoding="utf-8") as f:
            res0 = json.load(f) or []
        novas = 0
        for x in res0:
            c = str(x.get("chave") or "")
            if len(c) == 44 and (x.get("gravada") or x.get("etapa") == "já lançada") and c not in ja:
                ja[c] = hoje_s
                novas += 1
        ja_salvar(ja)
        print(f"Memória de notas já lançadas: {len(ja)} (+{novas} nesta rodada)")
    except (OSError, ValueError):
        pass
    if not mapa:
        print("Sem fotos do site nesta rodada.")
        try:
            site("POST", "/api/robo/notas-fotos", {"itens": [], "fim": True})
        except Exception as e:
            print("Aviso: não consegui avisar o site:", e)
        return
    res = []
    if os.path.exists("auto.json"):
        with open("auto.json", encoding="utf-8") as f:
            res = json.load(f) or []
    fila = {}
    if os.path.exists("fila.json"):
        with open("fila.json", encoding="utf-8") as f:
            fila = json.load(f) or {}
    lancadas = set(fila.get("lancadas_site") or [])
    esperando = {x.get("chave") for x in (fila.get("esperando_linx") or [])}
    avisos = avisos_das_notas(mapa, res, lancadas, ja, esperando)
    # v47: o robô não chegou a lançar nada (ex.: o Linx não abriu): diz isso no site, em vez de deixar "na fila"
    if not os.path.exists("auto.json") and os.path.exists("falha-linx.txt"):
        with open("falha-linx.txt", encoding="utf-8") as f:
            motivo = f.read().strip()
        feitas = {a["chave"] for a in avisos if a["status"] in ("lancada", "manual")}
        avisos = [a for a in avisos if a["chave"] in feitas]
        # caiu no MEIO do lançamento: as notas que já tinham terminado mantêm o resultado delas
        if os.path.exists("auto-parcial.json"):
            with open("auto-parcial.json", encoding="utf-8") as f:
                parcial = avisos_das_notas([m for m in mapa if m["chave"] not in feitas], json.load(f) or [], set(), set(), set(), so_terminadas=True)
            avisos += parcial
            feitas |= {a["chave"] for a in parcial}
        for m in mapa:
            if m["chave"] not in feitas:
                info = descrever(m["chave"])
                avisos.append({"id": m["id"], "status": "lida", "chave": m["chave"],
                               "detalhe": f"{info['fornecedor']} – nota nº {info['numero']}: NÃO foi lançada, o robô não conseguiu trabalhar no Linx ({motivo}). Ele tenta de novo no próximo horário, ou aperte Lançar agora."})
    for a in avisos:
        print(" ", a["status"], "·", a["detalhe"])
    try:
        r = site("POST", "/api/robo/notas-fotos", {"itens": avisos, "fim": True}) or {}
        if r.get("redisparou"):
            print("Chegou foto nova durante a rodada: o site já chamou a próxima.")
    except Exception as e:
        print("Aviso: não consegui avisar o site:", e)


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
    ler_fotos_site(notas, gravar_status=False)
    avisos = saude_grupo()
    linhas = [f"🧪 *Teste · leitura das fotos de nota* (últimos {DIAS} dias)", ""]
    if not notas:
        linhas.append("Nenhuma nota encontrada nas fotos do grupo.")
    for n in notas.values():
        if not n["valida"]:
            linhas.append(f"⚠️ Código lido mas inválido (foto de {n['quem']}, {n['quando']}) – ignorado.")
            continue
        linhas.append(f"• *{n['fornecedor']}* – nota nº {n['numero']} (série {n['serie']}), emitida em {n['aamm']}")
        linhas.append(f"  Foto: {n['quando']} por {n['quem']}" + (" pelo site" if n.get("site_id") and "(site)" not in n["quem"] else ""))
        if n["no_linx"]:
            dia = n["no_linx"][:10].split("-")
            linhas.append(f"  ✅ Já aparece na Manifestação do Linx (desde {dia[2]}/{dia[1]})")
        else:
            linhas.append("  ⏳ Ainda NÃO aparece na Manifestação do Linx")
    linhas.append("")
    outras = getattr(ler_fotos, "outras", 0)
    linhas.append(f"Fotos/arquivos no período: {fotos} · outras fotos ignoradas: {outras} · sem código legível: {sem_codigo}")
    if getattr(ler_fotos, "ultima", 0):
        linhas.append(f"Grupo lido: \"{getattr(saude_grupo, 'nome', '?')}\" · última mensagem recebida: {datetime.fromtimestamp(ler_fotos.ultima, FUSO):%d/%m %H:%M}")
    if avisos:
        linhas.append("")
        linhas += avisos
    if not notas and getattr(ler_fotos, "outras_detalhes", []):
        linhas.append("")
        linhas.append("Últimas fotos ignoradas (não pareceram DANFE):")
        for d in ler_fotos.outras_detalhes[-5:]:
            linhas.append(f"• {d}")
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
    try:
        notas, fotos, sem_codigo, erros = ler_fotos(carregar_vistas())
    except BaseException as e:
        # WhatsApp (Green API) fora do ar não pode travar as fotos enviadas pelo site
        print("Aviso: não consegui ler o grupo do WhatsApp:", e)
        notas, fotos, sem_codigo, erros = {}, 0, 0, [str(e)[:200]]
    site_mapa = ler_fotos_site(notas)
    avisos_grupo = saude_grupo()
    if avisos_grupo and LEMBRETE:
        try:
            enviar("🤖 *Robô de notas – problema na leitura do grupo*\n\n" + "\n\n".join(avisos_grupo), LEMBRETE)
        except BaseException as e:
            print("Aviso: não consegui mandar o alerta do grupo:", e)
    email_info = ler_email_xml()
    hoje = datetime.now(FUSO)
    xml_por_num = {}
    if os.path.isdir("xml_grupo"):
        for arq in os.listdir("xml_grupo"):
            c = arq[:-4]
            if len(c) == 44 and c.isdigit():
                xml_por_num.setdefault(str(int(c[25:34])), []).append(c)

    pend = linx.get("pendentes")
    pend_nums = {str(int(p["numero"])) for p in pend} if pend is not None else None

    extra_fila, ainda_ilegiveis, resgatadas = [], [], 0
    lanc_nums = set()
    for l in lanc:
        try:
            lanc_nums.add(str(int(l["numero"])))
        except (ValueError, KeyError, TypeError):
            pass
    for sc in getattr(ler_fotos, "sem_chave", []):
        nums = set(sc["numeros"])
        if nums & {str(int(n["chave"][25:34])) for n in notas.values()}:
            resgatadas += 1
            continue
        cands = [c for c in manifesto if str(int(c[25:34])) in nums and c[20:22] == "55"]
        if len(cands) == 1:
            c = cands[0]
            if c not in notas:
                info = descrever(c)
                info.update(valida=True, quem=sc["quem"], dt=sc["dt"], quando=f"{sc['dt']:%d/%m %H:%M}",
                            no_linx=None, por_ocr=True)
                notas[c] = info
            resgatadas += 1
            continue
        pn = [p for p in (pend or []) if str(int(p["numero"])) in nums]
        if len(pn) == 1:
            p = pn[0]
            if not any(x["numero"] == str(int(p["numero"])) for x in extra_fila):
                extra_fila.append({"numero": str(int(p["numero"])), "serie": str(p.get("serie") or "").strip(),
                                   "fornecedor": "(foto sem código)", "chave": "", "data": f"{sc['dt']:%d/%m/%Y %H:%M}",
                                   "quem": sc["quem"], "xml": False, "por_ocr": True})
            resgatadas += 1
            continue
        if nums & lanc_nums:
            resgatadas += 1
            continue
        if not sc.get("perto"):
            ainda_ilegiveis.append(sc["quando"])
    por_texto = 0
    for sc in getattr(ler_fotos, "textos_chegada", []):
        nums = set(sc["numeros"])
        if nums & {str(int(n["chave"][25:34])) for n in notas.values()}:
            continue
        cands = [c for c in manifesto if str(int(c[25:34])) in nums and c[20:22] == "55"]
        cands += [c for n in nums for c in xml_por_num.get(n, []) if c not in cands]
        if len(cands) == 1:
            c = cands[0]
            info = descrever(c)
            info.update(valida=True, quem=sc["quem"], dt=sc["dt"], quando=f"{sc['dt']:%d/%m %H:%M}", no_linx=None, por_texto=True)
            notas[c] = info
            por_texto += 1
            continue
        pn = [p for p in (pend or []) if str(int(p["numero"])) in nums]
        if len(pn) == 1 and not any(x["numero"] == str(int(pn[0]["numero"])) for x in extra_fila):
            p = pn[0]
            extra_fila.append({"numero": str(int(p["numero"])), "serie": str(p.get("serie") or "").strip(),
                               "fornecedor": "(aviso de chegada por mensagem)", "chave": "", "data": f"{sc['dt']:%d/%m/%Y %H:%M}",
                               "quem": sc["quem"], "xml": False, "por_texto": True})
            por_texto += 1
    if por_texto:
        print(f"Notas com chegada avisada por mensagem de texto: {por_texto}")
    for x in extra_fila:
        cs = xml_por_num.get(x["numero"], [])
        if len(cs) == 1:
            x["chave"], x["xml"] = cs[0], True
    if hasattr(ler_fotos, "sem_chave"):
        ler_fotos.ilegiveis = ainda_ilegiveis
        sem_codigo = len(ainda_ilegiveis)
    print(f"Fotos sem código resolvidas pelo número no texto: {resgatadas} · continuam ilegíveis: {sem_codigo}")

    ja = ja_carregar()
    hoje_s = hoje.strftime("%Y-%m-%d")
    # marcadas no site como "já foi lançada" / tiradas da lista / nota de consumidor: o robô não tenta mais
    for c in getattr(ler_fotos_site, "marcadas", []):
        ja.setdefault(c, hoje_s)
    nfce = lambda c: c[20:22] == "65"  # NFC-e (cupom de consumidor, mercado): não entra pela Manifestação
    for c in list(notas):
        if nfce(c):
            ja.setdefault(c, hoje_s)

    def lancada(info):
        if info["chave"] in ja:
            return {"numero": info["chave"][25:34], "entrada": "", "memoria": True}
        num = str(int(info["chave"][25:34]))
        if pend_nums is not None and num in pend_nums:
            return None
        for l in lanc:
            try:
                if int(l["numero"]) == int(info["chave"][25:34]) and str(int(l["serie"] or 0)) == info["serie"] and _mesmo_fornecedor(info, l["remetente"]):
                    ja[info["chave"]] = hoje_s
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

    try:
        ja_salvar(ja)
        print(f"Notas já lançadas guardadas na memória: {len(ja)} (não voltam para a fila)")
    except OSError as e:
        print("Aviso: não consegui guardar a memória de notas lançadas:", e)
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
        def item(n):
            return {"numero": str(int(n["chave"][25:34])), "serie": n["serie"], "fornecedor": _nome_curto(n["fornecedor"]),
                    "chave": n["chave"], "data": f"{n['dt']:%d/%m/%Y %H:%M}", "quem": n["quem"],
                    "xml": os.path.exists(os.path.join("xml_grupo", n["chave"] + ".xml"))}
        na_fila_linx = lambda n: pend_nums is not None and str(int(n["chave"][25:34])) in pend_nums
        ordem = sorted(pendentes, key=lambda x: x["dt"])
        marca = lambda n: ({"por_ocr": True} if n.get("por_ocr") else {}) | ({"por_texto": True} if n.get("por_texto") else {})
        fila = [item(n) | marca(n) for n in ordem if na_fila_linx(n) or item(n)["xml"]]
        fila += [x for x in extra_fila if not any(f["numero"] == x["numero"] for f in fila)]
        verificar = [item(n) for n in ordem if not na_fila_linx(n) and not item(n)["xml"] and n["chave"] in manifesto]
        # número sem ponto ("18004", não "18.004": o robô lia como nota 18) e data completa (vira a data de entrada no Linx)
        esperando = [{"numero": str(int(n["chave"][25:34])), "serie": n["serie"], "fornecedor": _nome_curto(n["fornecedor"]),
                      "data": f"{n['dt']:%d/%m/%Y %H:%M}", "chave": n["chave"], "quem": n["quem"]}
                     for n in ordem if not na_fila_linx(n) and not item(n)["xml"] and n["chave"] not in manifesto]
        with open("fila.json", "w", encoding="utf-8") as f:
            lancadas_site = [m["chave"] for m in site_mapa if m["chave"] in notas and lancada(notas[m["chave"]])]
            # notas que chegaram pelo GRUPO também aparecem no site (mesma lista), e o site mostra se o grupo parou
            ja_site = {m["chave"] for m in site_mapa}
            do_grupo = []
            for n in notas.values():
                if n["chave"][20:22] == "65" and n["chave"] not in ja_site and n.get("valida", True):
                    do_grupo.append({"chave": n["chave"], "status": "manual", "quem": re.sub(r"\s*\((site|grupo)\)$", "", n.get("quem") or "grupo"),
                                     "quando": n["dt"].strftime("%Y-%m-%dT%H:%M:%S"), "detalhe": "Nota de consumidor (NFC-e): lance à mão no Linx."})
            for n in ordem:
                if n["chave"] in ja_site or not n.get("valida", True):
                    continue
                do_grupo.append({"chave": n["chave"], "status": "lida", "quem": re.sub(r"\s*\((site|grupo)\)$", "", n.get("quem") or "grupo"),
                                 "quando": n["dt"].strftime("%Y-%m-%dT%H:%M:%S"),
                                 "detalhe": f"{_nome_curto(n['fornecedor'])} – nota nº {n['numero']}: na fila do robô."})
                site_mapa.append({"id": None, "chave": n["chave"], "status": "lida"})
            ult = getattr(ler_fotos, "ultima", 0)
            try:
                site("POST", "/api/robo/notas-fotos", {"itens": do_grupo[-40:], "grupo": {
                    "ultima": datetime.fromtimestamp(ult, FUSO).strftime("%Y-%m-%dT%H:%M:%S") if ult else None,
                    "avisos": avisos_grupo}})
            except Exception as e:
                print("Aviso: não consegui mandar as notas do grupo ao site:", e)
            with open("site_notas.json", "w", encoding="utf-8") as fsn:
                json.dump(site_mapa, fsn, ensure_ascii=False)
            json.dump({"fila": fila, "verificar": verificar, "esperando_linx": esperando, "lancadas_site": lancadas_site,
                       "fotos": {"lidas": fotos, "sem_codigo": sem_codigo,
                                 "recebidas": getattr(ler_fotos, "recebidas_img", None), "enviadas": getattr(ler_fotos, "enviadas_img", None),
                                 "email": email_info, "ilegiveis": getattr(ler_fotos, "ilegiveis", [])[-10:]}},
                      f, ensure_ascii=False, indent=1)
        # v15: diz no log o que aconteceu com CADA nota lida nas fotos (para achar por que uma nota não entrou na fila)
        for n in sorted(notas.values(), key=lambda x: x["dt"]):
            if n["dt"] < hoje - timedelta(days=4):
                continue
            l = lancada(n) if n.get("valida") else None
            if not n.get("valida"):
                motivo = "chave inválida/não é NF-e"
            elif l:
                motivo = "já lançada (" + ("memória do robô" if l.get("memoria") else f"Linx: {l.get('remetente', '')} entrada {l.get('entrada', '')}") + ")"
            elif na_fila_linx(n) or item(n)["xml"]:
                motivo = "NA FILA"
            elif n["chave"] in manifesto:
                motivo = "a verificar (na Manifestação, fora da NF-e importar)"
            else:
                motivo = "esperando aparecer no Linx"
            print(f"  nota {n['numero']} {_nome_curto(n['fornecedor'])} · foto {n['quando']} ({n['quem']}) → {motivo}")
        print(f"A verificar (na Manifestação, fora da fila do Linx): {len(verificar)}")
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
    elif MODO == "parcial":
        modo_parcial()
    elif MODO == "retorno":
        modo_retorno()
    else:
        raise SystemExit(f"ERRO: modo desconhecido: {MODO}")
