# Robô de notas · Etapa 1: leitura das fotos de nota (DANFE) no grupo da equipe.  (versão 8)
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
    cinza = ImageOps.grayscale(im)
    tentativas.append(cinza)
    tentativas.append(ImageOps.autocontrast(cinza, cutoff=2))
    # foto torta/de lado: gira
    for ang in (90, 180, 270):
        tentativas.append(cinza.rotate(ang, expand=True))
    # código pequeno na foto: recorta faixas e amplia
    for (a, b) in ((0, 0.5), (0.25, 0.75), (0.5, 1.0)):
        faixa = cinza.crop((0, int(h * a), w, int(h * b)))
        tentativas.append(faixa.resize((faixa.width * 2, faixa.height * 2)))
        faixa = cinza.crop((int(w * a), 0, int(w * b), h))
        tentativas.append(faixa.resize((faixa.width * 2, faixa.height * 2)).rotate(90, expand=True))
    for img in tentativas:
        try:
            lidos = zxingcpp.read_barcodes(img)
        except Exception:
            continue
        for r in lidos:
            t = re.sub(r"\D", "", r.text or "")
            if len(t) == 44 and dv_ok(t):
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
        achados += [c for c in chaves_no_texto(pg.get_text()) if dv_ok(c)]
        if not achados:
            pix = pg.get_pixmap(dpi=200)
            achados += ler_codigos(pix.tobytes("png"))
        if achados:
            break
    return list(dict.fromkeys(achados))
 
 
def chaves_no_texto(texto):
    t = re.sub(r"[\s.\-]", "", texto or "")
    return re.findall(r"(?<!\d)\d{44}(?!\d)", t)
 
PALAVRAS_NOTA = ("DANFE", "NF-E", "NFE", "NOTA FISCAL", "CHAVE DE ACESSO", "DOCUMENTO AUXILIAR", "PROTOCOLO DE AUTORIZ",
                 "DESTINATARIO", "DESTINATÁRIO", "EMITENTE", "DADOS DOS PRODUTOS", "CALCULO DO IMPOSTO", "CÁLCULO DO IMPOSTO",
                 "TRANSPORTADOR", "NATUREZA DA OPERA", "INSCRIÇÃO ESTADUAL", "INSCRICAO ESTADUAL", "VALOR TOTAL DA NOTA")
 
 
def chaves_por_ocr(texto):
    # a chave vem impressa embaixo do código de barras (ex.: 2325 1100 1556 ...): junta os dígitos de cada linha
    achados = []
    linhas = [re.sub(r"\D", "", l) for l in (texto or "").splitlines()]
    blocos = linhas + [a + b for a, b in zip(linhas, linhas[1:])]
    for d in blocos:
        for i in range(0, max(0, len(d) - 43)):
            c = d[i:i + 44]
            if c[20:22] == "55" and dv_ok(c):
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
    """Lê o texto da foto. Devolve (chaves, parece_nota, números). Sem tesseract: ([], None, set())."""
    import shutil
    import subprocess
    import tempfile
    from PIL import Image, ImageOps
    if not shutil.which("tesseract"):
        return [], None, set()
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(imagem_bytes))).convert("L")
    if max(im.size) > 2000:
        f = 2000 / max(im.size)
        im = im.resize((int(im.width * f), int(im.height * f)))
 
    def ocr(img, psm):
        with tempfile.TemporaryDirectory() as tmp:
            arq = os.path.join(tmp, "o.png")
            img.save(arq)
            try:
                return subprocess.run(["tesseract", arq, "stdout", "--psm", str(psm)], capture_output=True, text=True, timeout=40).stdout
            except Exception:
                return ""
 
    pontos = lambda t: sum(1 for w in PALAVRAS_NOTA if w in (t or "").upper())
    melhor, melhor_ang, chaves = "", 0, []
    for ang in (0, 90, 270, 180):
        t = ocr(im.rotate(ang, expand=True) if ang else im, 3)
        if pontos(t) > pontos(melhor):
            melhor, melhor_ang = t, ang
        chaves = chaves_por_ocr(t)
        if chaves or pontos(t) >= 3:
            break
    parece = pontos(melhor) >= 2
    textos = melhor
    if parece and not chaves:
        # parece nota: lê de novo, ampliada e com mais contraste, para pegar a chave/número impressos
        g = ImageOps.autocontrast(im.rotate(melhor_ang, expand=True) if melhor_ang else im, cutoff=2)
        g = g.resize((g.width * 2, g.height * 2))
        for psm in (6, 11):
            t = ocr(g, psm)
            textos += "\n" + t
            chaves = chaves_por_ocr(t)
            if chaves:
                break
    return chaves, parece, (numeros_por_ocr(textos) if parece else set())
 
 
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
    limite = time.time() - DIAS * 86400
    # o grupo recebe muitas outras mensagens: busca cada vez mais histórico até cobrir os DIAS pedidos
    hist = []
    for qtd in (500, 1500, 4000, 10000):
        hist = api("getChatHistory", {"chatId": GRUPO, "count": qtd}) or []
        mais_velha = min((m.get("timestamp", 0) for m in hist), default=0)
        if len(hist) < qtd or mais_velha <= limite:
            break
    # a Green API às vezes não grava no histórico as fotos que OUTRAS pessoas mandam no grupo
    # (bug conhecido e documentado pela própria Green API: "Incoming and non-API media messages
    # are not correctly written to the GetChatHistory method" – o jeito certo de pegar essas fotos
    # é por esses dois "diários"). MAS os diários (lastIncomingMessages/lastOutgoingMessages) são
    # da CONTA INTEIRA (todos os grupos/conversas que esse número do WhatsApp usa), e a própria
    # Green API devolve no máximo as últimas 10 mil mensagens de TODA a conta nesse período – pedir
    # os DIAS inteiros (15 dias) deixa esse limite fácil de estourar com o movimento de outros
    # grupos/avisos automáticos, derrubando pro fora justo a foto nova que a gente precisa. Como o
    # robô roda 3x por dia, uma janela bem menor (3 dias) já cobre folgado qualquer rodada perdida,
    # e sobra muito mais espaço desse limite de 10 mil pras mensagens do grupo de notas de verdade.
    ids = {m.get("idMessage") for m in hist}
    for metodo in ("lastIncomingMessages", "lastOutgoingMessages"):
        try:
            extra = api(f"{metodo}", None, tentativas=2, query=f"minutes={min(DIAS, 3) * 1440}") or []
        except BaseException as e:  # o diário é complemento: se falhar, segue só com o histórico
            print(f"Aviso: não consegui ler {metodo}: {e}")
            continue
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
    ler_fotos.recebidas_img = sum(v for (t, tm), v in tipos.items() if t == "incoming" and tm in ("imageMessage", "documentMessage"))
    ler_fotos.enviadas_img = sum(v for (t, tm), v in tipos.items() if t == "outgoing" and tm in ("imageMessage", "documentMessage"))
    print(f"Mensagens lidas do grupo: {len(hist)} (desde {datetime.fromtimestamp(min((m.get('timestamp', 0) for m in hist), default=0), FUSO):%d/%m %H:%M})")
    os.makedirs("xml_grupo", exist_ok=True)
    textos_chegada = []  # mensagens de texto do tipo "chegou a nota 412326"
    ler_fotos.textos_chegada = textos_chegada
    candidatas = []  # (timestamp, texto) das fotos de nota sem chave legível
    lidas_ts = []    # horários das fotos em que a chave foi lida
    fotos = outras = 0
    notas = {}  # chave -> info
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
        if tipo in ("imageMessage", "documentMessage", "stickerMessage") or nome_arq.endswith((".pdf", ".xml", ".jpg", ".jpeg", ".png")):
            fotos += 1
            url = m.get("downloadUrl")
            try:
                if not url:
                    url = (api("downloadFile", {"chatId": GRUPO, "idMessage": m.get("idMessage")}) or {}).get("downloadUrl")
                if url:
                    conteudo = baixar(url)
                    if nome_arq.endswith(".xml") or conteudo[:200].lstrip().startswith(b"<"):
                        # XML da nota mandado no grupo: pega a chave e guarda o arquivo para o robô usar no "Buscar Arquivo"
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
                            # sem código de barras: lê o texto da foto (chave impressa + se é mesmo uma nota)
                            ch_ocr, parece, nums_ocr = ler_ocr(conteudo)
                            chaves += ch_ocr
                            if not chaves and parece is False:
                                outras += 1  # foto de outra coisa (produto, conversa, comprovante...) – ignora
                                continue
            except Exception as e:  # imagem que não abre não para o robô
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
    # foto sem chave tirada perto (até 2 h) de outra em que a chave foi lida = outra página/parte da mesma nota: não avisa
    sobram = [c for c in candidatas if not any(abs(c[0] - u) <= 7200 for u in lidas_ts)]
    ilegiveis = [c[1] for c in sobram]
    sem_codigo = len(ilegiveis)
    # para o modo fila: números lidos no texto dessas fotos (o robô procura na lista do Linx)
    ler_fotos.sem_chave = [{"quando": c[1], "numeros": c[2], "dt": c[3], "quem": c[4]} for c in sobram]
    print(f"Fotos/arquivos: {fotos} · com chave: {len(lidas_ts)} · outras fotos (não são nota): {outras} · "
          f"nota sem chave perto de outra lida: {len(candidatas) - len(ilegiveis)} · nota ilegível: {sem_codigo}")
    ler_fotos.ilegiveis = ilegiveis
    ler_fotos.outras = outras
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
    email_info = ler_email_xml()
    hoje = datetime.now(FUSO)
    # XMLs guardados (grupo ou e-mail), por número da nota: servem para lançar mesmo quando o Linx ainda não tem a nota
    xml_por_num = {}
    if os.path.isdir("xml_grupo"):
        for arq in os.listdir("xml_grupo"):
            c = arq[:-4]
            if len(c) == 44 and c.isdigit():
                xml_por_num.setdefault(str(int(c[25:34])), []).append(c)
 
    pend = linx.get("pendentes")
    pend_nums = {str(int(p["numero"])) for p in pend} if pend is not None else None
 
    # fotos de nota SEM código legível: procura o número lido no texto da foto nas notas do Linx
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
            resgatadas += 1  # outra foto da mesma nota já foi lida pelo código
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
            resgatadas += 1  # nota já lançada: não precisa avisar
            continue
        ainda_ilegiveis.append(sc["quando"])
    # avisos de chegada por texto ("chegou a nota 412326"): mesma busca, mas sem avisar quando não achar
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
    # nota achada só pelo número: se houver XML guardado com esse número, usa a chave dele
    for x in extra_fila:
        cs = xml_por_num.get(x["numero"], [])
        if len(cs) == 1:
            x["chave"], x["xml"] = cs[0], True
    if hasattr(ler_fotos, "sem_chave"):
        ler_fotos.ilegiveis = ainda_ilegiveis
        sem_codigo = len(ainda_ilegiveis)
    print(f"Fotos sem código resolvidas pelo número no texto: {resgatadas} · continuam ilegíveis: {sem_codigo}")
 
    def lancada(info):
        # fonte principal: está na Manifestação do Linx e NÃO está mais em "NF-e importar" = já foi lançada
        num = str(int(info["chave"][25:34]))
        if pend_nums is not None and num in pend_nums:
            return None  # está na fila "NF-e importar": ainda não foi lançada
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
        def item(n):
            return {"numero": str(int(n["chave"][25:34])), "serie": n["serie"], "fornecedor": _nome_curto(n["fornecedor"]),
                    "chave": n["chave"], "data": f"{n['dt']:%d/%m/%Y %H:%M}", "quem": n["quem"],
                    "xml": os.path.exists(os.path.join("xml_grupo", n["chave"] + ".xml"))}
        na_fila_linx = lambda n: pend_nums is not None and str(int(n["chave"][25:34])) in pend_nums
        ordem = sorted(pendentes, key=lambda x: x["dt"])
        marca = lambda n: ({"por_ocr": True} if n.get("por_ocr") else {}) | ({"por_texto": True} if n.get("por_texto") else {})
        fila = [item(n) | marca(n) for n in ordem if na_fila_linx(n) or item(n)["xml"]]
        fila += [x for x in extra_fila if not any(f["numero"] == x["numero"] for f in fila)]
        # está na Manifestação mas não na fila do Linx: ou já foi lançada, ou o Linx só tem o resumo (falta Ciência/XML)
        verificar = [item(n) for n in ordem if not na_fila_linx(n) and not item(n)["xml"] and n["chave"] in manifesto]
        esperando = [{"numero": n["numero"], "fornecedor": _nome_curto(n["fornecedor"]), "data": f"{n['dt']:%d/%m}", "chave": n["chave"]}
                     for n in ordem if not na_fila_linx(n) and not item(n)["xml"] and n["chave"] not in manifesto]
        with open("fila.json", "w", encoding="utf-8") as f:
            json.dump({"fila": fila, "verificar": verificar, "esperando_linx": esperando,
                       "fotos": {"lidas": fotos, "sem_codigo": sem_codigo,
                                 "recebidas": getattr(ler_fotos, "recebidas_img", None), "enviadas": getattr(ler_fotos, "enviadas_img", None),
                                 "email": email_info, "ilegiveis": getattr(ler_fotos, "ilegiveis", [])[-10:]}},
                      f, ensure_ascii=False, indent=1)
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
    else:
        raise SystemExit(f"ERRO: modo desconhecido: {MODO}")
 
