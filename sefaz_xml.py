# Robô de notas · baixa o XML das notas direto da SEFAZ com o certificado A1 da loja.  (versão 1)
#
# Roda no fotos.yml logo depois de "Ler as fotos" (que gera fila.json) e antes de "Lançar as notas da fila".
# Para cada nota que chegou (foto no site ou no grupo) e ainda não tem XML:
#   1) manda à SEFAZ o evento "Ciência da Operação" (210210), assinado com o certificado;
#   2) pede o XML completo pela chave (Distribuição DF-e, consChNFe);
#   3) guarda em xml_grupo/<chave>.xml e marca a nota na fila.json com xml=true.
# O robo.mjs já sabe subir esse XML no Linx pelo "Buscar Arquivo" e lançar.
#
# Regras da SEFAZ respeitadas: no máximo 20 consultas por hora por CNPJ (aqui: 18, contadas entre rodadas no
# arquivo dados/sefaz.json, que o cache do GitHub guarda); se a SEFAZ responder 656 (consumo indevido), para
# e espera 1 hora. O certificado da matriz (0001) serve para a filial (0003): mesma raiz de CNPJ.
#
# Segredos: CERT_A1_BASE64 (o arquivo .pfx em base64) e CERT_A1_SENHA. Sem eles, o script não faz nada.

import base64
import datetime as dt
import gzip
import hashlib
import json
import os
import re
import sys
import tempfile
import time

E = os.environ
CNPJ = re.sub(r"\D", "", E.get("CNPJ_LOJA") or "37464507000378")
UF_AUTOR = (E.get("UF_LOJA") or "23").strip()  # 23 = Ceará
LIMITE_HORA = 18
MAX_RODADA = int(E.get("SEFAZ_MAX_RODADA") or "8")
ARQ_CONTROLE = os.path.join("dados", "sefaz.json")
FUSO = dt.timezone(dt.timedelta(hours=-3))

URL_DIST = "https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx"
URL_EVENTO = "https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx"
NS_NFE = "http://www.portalfiscal.inf.br/nfe"
NS_DS = "http://www.w3.org/2000/09/xmldsig#"


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------- certificado
def carregar_certificado():
    b64 = re.sub(r"\s", "", E.get("CERT_A1_BASE64") or "")
    senha = E.get("CERT_A1_SENHA") or ""
    if not b64:
        return None
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.serialization import pkcs12
    chave, cert, _ = pkcs12.load_key_and_certificates(base64.b64decode(b64), senha.encode() if senha else None)
    venc = cert.not_valid_after_utc if hasattr(cert, "not_valid_after_utc") else cert.not_valid_after.replace(tzinfo=dt.timezone.utc)
    nome = cert.subject.rfc4514_string()
    raiz = re.search(r"(\d{14})", nome)
    log(f"Certificado: {nome[:90]}… · vence em {venc:%d/%m/%Y}")
    if venc < dt.datetime.now(dt.timezone.utc):
        raise SystemExit("ERRO: o certificado A1 venceu. Renove com o contador e troque o segredo CERT_A1_BASE64.")
    if raiz and raiz.group(1)[:8] != CNPJ[:8]:
        log(f"Aviso: a raiz do CNPJ do certificado ({raiz.group(1)[:8]}) é diferente da loja ({CNPJ[:8]}): a SEFAZ vai recusar (593).")
    pasta = tempfile.mkdtemp()
    pem_cert = os.path.join(pasta, "c.pem")
    pem_chave = os.path.join(pasta, "k.pem")
    with open(pem_cert, "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.PEM))
    with open(pem_chave, "wb") as f:
        f.write(chave.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    os.chmod(pem_chave, 0o600)
    der = cert.public_bytes(serialization.Encoding.DER)
    return {"chave": chave, "cert_b64": base64.b64encode(der).decode(), "arquivos": (pem_cert, pem_chave)}


# ---------------------------------------------------------------- assinatura (evento)
def assinar_evento(evento_el, inf_el, cert):
    """Assinatura XML padrão da NF-e: enveloped, C14N 1.0, RSA-SHA1, digest SHA1, Reference = Id do infEvento."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding
    from lxml import etree

    c14n = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315"
    digest = base64.b64encode(hashlib.sha1(etree.tostring(inf_el, method="c14n")).digest()).decode()
    S = lambda tag: "{%s}%s" % (NS_DS, tag)
    sig = etree.SubElement(evento_el, S("Signature"), nsmap={None: NS_DS})
    si = etree.SubElement(sig, S("SignedInfo"))
    etree.SubElement(si, S("CanonicalizationMethod"), Algorithm=c14n)
    etree.SubElement(si, S("SignatureMethod"), Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1")
    ref = etree.SubElement(si, S("Reference"), URI="#" + inf_el.get("Id"))
    tr = etree.SubElement(ref, S("Transforms"))
    etree.SubElement(tr, S("Transform"), Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature")
    etree.SubElement(tr, S("Transform"), Algorithm=c14n)
    etree.SubElement(ref, S("DigestMethod"), Algorithm="http://www.w3.org/2000/09/xmldsig#sha1")
    etree.SubElement(ref, S("DigestValue")).text = digest
    assinatura = cert["chave"].sign(etree.tostring(si, method="c14n"), padding.PKCS1v15(), hashes.SHA1())
    etree.SubElement(sig, S("SignatureValue")).text = base64.b64encode(assinatura).decode()
    ki = etree.SubElement(sig, S("KeyInfo"))
    x5 = etree.SubElement(ki, S("X509Data"))
    etree.SubElement(x5, S("X509Certificate")).text = cert["cert_b64"]
    return sig


def montar_ciencia(chave_nfe, cert):
    from lxml import etree

    N = lambda tag: "{%s}%s" % (NS_NFE, tag)
    env = etree.Element(N("envEvento"), nsmap={None: NS_NFE}, versao="1.00")
    etree.SubElement(env, N("idLote")).text = str(int(time.time()))[-15:]
    ev = etree.SubElement(env, N("evento"), versao="1.00")
    inf = etree.SubElement(ev, N("infEvento"), Id=f"ID210210{chave_nfe}01")
    for tag, val in (("cOrgao", "91"), ("tpAmb", "1"), ("CNPJ", CNPJ), ("chNFe", chave_nfe),
                     ("dhEvento", dt.datetime.now(FUSO).replace(microsecond=0).isoformat()),
                     ("tpEvento", "210210"), ("nSeqEvento", "1"), ("verEvento", "1.00")):
        etree.SubElement(inf, N(tag)).text = val
    det = etree.SubElement(inf, N("detEvento"), versao="1.00")
    etree.SubElement(det, N("descEvento")).text = "Ciencia da Operacao"
    assinar_evento(ev, inf, cert)
    return etree.tostring(env, encoding="unicode")


# ---------------------------------------------------------------- SOAP
_verify = None


def _bundle_icp():
    """Cadeia ICP-Brasil (os servidores da SEFAZ usam certificados dela) + as autoridades comuns."""
    import io
    import zipfile
    import certifi
    import requests
    try:
        r = requests.get("http://acraiz.icpbrasil.gov.br/credenciadas/CertificadosAC-ICP-Brasil/ACcompactado.zip", timeout=60)
        z = zipfile.ZipFile(io.BytesIO(r.content))
        from cryptography import x509
        from cryptography.hazmat.primitives import serialization
        pems = []
        for n in z.namelist():
            dados = z.read(n)
            try:
                c = x509.load_pem_x509_certificate(dados) if b"BEGIN" in dados else x509.load_der_x509_certificate(dados)
                pems.append(c.public_bytes(serialization.Encoding.PEM))
            except Exception:
                continue
        if not pems:
            return None
        caminho = os.path.join(tempfile.mkdtemp(), "icp.pem")
        with open(caminho, "wb") as f:
            f.write(open(certifi.where(), "rb").read() + b"\n" + b"\n".join(pems))
        log(f"Cadeia ICP-Brasil carregada ({len(pems)} certificados)")
        return caminho
    except Exception as e:
        log("Aviso: não consegui baixar a cadeia ICP-Brasil:", e)
        return None


def soap(url, acao, corpo_xml, cert):
    import requests
    global _verify
    env = ('<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
           'xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">'
           f"<soap12:Body>{corpo_xml}</soap12:Body></soap12:Envelope>")
    cab = {"Content-Type": f'application/soap+xml; charset=utf-8; action="{acao}"'}
    tentativas = [_verify] if _verify is not None else [True, "icp"]
    ultimo = None
    for v in tentativas:
        verify = _bundle_icp() if v == "icp" else v
        if verify is None:
            continue
        try:
            r = requests.post(url, data=env.encode("utf-8"), headers=cab, cert=cert["arquivos"], verify=verify, timeout=60)
            _verify = verify
            if r.status_code >= 500 and not r.text:
                raise RuntimeError(f"SEFAZ respondeu {r.status_code}")
            return r.text
        except requests.exceptions.SSLError as e:
            ultimo = e
            continue
    raise RuntimeError(f"não consegui conexão segura com a SEFAZ: {ultimo}")


def tag(xml, nome):
    m = re.search(rf"<(?:\w+:)?{nome}[^>]*>(.*?)</(?:\w+:)?{nome}>", xml, re.S)
    return m.group(1).strip() if m else ""


def ciencia(chave_nfe, cert):
    corpo = (f'<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">{montar_ciencia(chave_nfe, cert)}</nfeDadosMsg>')
    resp = soap(URL_EVENTO, "http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento", corpo, cert)
    ret = tag(resp, "retEvento") or resp
    cs, mot = tag(ret, "cStat"), tag(ret, "xMotivo")
    # 135/136 = registrado · 573 = já existia (Ciência feita antes, pelo Linx ou pelo robô) · 655/650 = já confirmada
    ok = cs in ("135", "136", "573", "650", "655")
    return ok, cs, mot


def consultar(chave_nfe, cert):
    msg = (f'<distDFeInt xmlns="{NS_NFE}" versao="1.01"><tpAmb>1</tpAmb><cUFAutor>{UF_AUTOR}</cUFAutor>'
           f"<CNPJ>{CNPJ}</CNPJ><consChNFe><chNFe>{chave_nfe}</chNFe></consChNFe></distDFeInt>")
    corpo = (f'<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">'
             f"<nfeDadosMsg>{msg}</nfeDadosMsg></nfeDistDFeInteresse>")
    resp = soap(URL_DIST, "http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse", corpo, cert)
    cs, mot = tag(resp, "cStat"), tag(resp, "xMotivo")
    completo = None
    resumo = False
    for m in re.finditer(r'<(?:\w+:)?docZip[^>]*schema="([^"]+)"[^>]*>([^<]+)<', resp):
        xml = gzip.decompress(base64.b64decode(m.group(2))).decode("utf-8")
        if m.group(1).startswith("procNFe") or "<nfeProc" in xml:
            completo = xml
        elif m.group(1).startswith("resNFe"):
            resumo = True
    return cs, mot, completo, resumo


# ---------------------------------------------------------------- controle do limite (entre rodadas)
def ler_controle():
    try:
        with open(ARQ_CONTROLE, encoding="utf-8") as f:
            c = json.load(f)
    except Exception:
        c = {}
    agora = time.time()
    c["consultas"] = [t for t in c.get("consultas", []) if agora - t < 3600]
    c.setdefault("ciencia", {})
    return c


def salvar_controle(c):
    os.makedirs("dados", exist_ok=True)
    with open(ARQ_CONTROLE, "w", encoding="utf-8") as f:
        json.dump(c, f)


# ---------------------------------------------------------------- principal
def main():
    if (E.get("MODO") or "").strip() == "certificado":
        # teste: só abre o certificado e mostra de quem é e quando vence (não consulta nada na SEFAZ)
        if not carregar_certificado():
            raise SystemExit("ERRO: não achei os segredos CERT_A1_BASE64 / CERT_A1_SENHA")
        log("Certificado OK ✓")
        return
    if not os.path.exists("fila.json"):
        log("Sem fila.json (a leitura das fotos não rodou): nada a fazer.")
        return
    try:
        cert = carregar_certificado()
    except SystemExit:
        raise
    except Exception as e:
        log(f"ERRO ao abrir o certificado (senha errada ou arquivo inválido?): {e}")
        return
    if not cert:
        log("Sem certificado A1 (segredos CERT_A1_BASE64/CERT_A1_SENHA): o XML continua vindo só pela Manifestação do Linx.")
        return
    with open("fila.json", encoding="utf-8") as f:
        F = json.load(f)
    os.makedirs("xml_grupo", exist_ok=True)
    tem_xml = lambda c: os.path.exists(os.path.join("xml_grupo", c + ".xml"))
    # mais recentes primeiro: quem acabou de chegar é quem a loja quer ver lançado
    alvos = []
    for lista in ("esperando_linx", "fila", "verificar"):
        for x in reversed(F.get(lista) or []):
            c = str(x.get("chave") or "")
            if len(c) == 44 and c[6:20] != CNPJ and not tem_xml(c) and c not in alvos:
                alvos.append(c)
    log(f"Notas sem XML: {len(alvos)}")
    if not alvos:
        return
    C = ler_controle()
    if C.get("bloqueado_ate", 0) > time.time():
        log(f"A SEFAZ bloqueou consultas até {dt.datetime.fromtimestamp(C['bloqueado_ate'], FUSO):%H:%M} (limite por hora): tento na próxima rodada.")
        return
    obtidas, feitas = [], 0
    for c in alvos[:MAX_RODADA]:
        if len(C["consultas"]) >= LIMITE_HORA:
            log("Cheguei a 18 consultas na última hora: o resto fica para a próxima rodada.")
            break
        num = int(c[25:34])
        try:
            if not C["ciencia"].get(c):
                ok, cs, mot = ciencia(c, cert)
                log(f"  nota {num}: Ciência da Operação → {cs} {mot}")
                if ok:
                    C["ciencia"][c] = time.time()
                    time.sleep(3)
            cs, mot, xml, resumo = consultar(c, cert)
            C["consultas"].append(time.time())
            feitas += 1
            if cs == "656":
                C["bloqueado_ate"] = time.time() + 3700
                log(f"  nota {num}: SEFAZ pediu para esperar 1 hora (656 – {mot})")
                break
            if xml:
                with open(os.path.join("xml_grupo", c + ".xml"), "w", encoding="utf-8") as fx:
                    fx.write(xml)
                obtidas.append(c)
                log(f"  nota {num}: XML baixado da SEFAZ ✓")
            elif resumo:
                log(f"  nota {num}: a SEFAZ só mandou o resumo (a Ciência ainda está sendo processada): tento de novo na próxima rodada")
            else:
                log(f"  nota {num}: {cs} {mot}")
        except Exception as e:
            log(f"  nota {num}: erro falando com a SEFAZ: {e}")
        time.sleep(2)
    # limpa a memória de Ciências com mais de 90 dias
    C["ciencia"] = {k: v for k, v in C["ciencia"].items() if time.time() - v < 90 * 86400}
    salvar_controle(C)
    if obtidas:
        # nota com XML vai para a fila de lançamento (o robo.mjs sobe o XML pelo "Buscar Arquivo")
        fila = F.get("fila") or []
        for lista in ("fila", "verificar", "esperando_linx"):
            for x in F.get(lista) or []:
                if x.get("chave") in obtidas:
                    x["xml"] = True
        for lista in ("esperando_linx", "verificar"):
            resto = []
            for x in F.get(lista) or []:
                if x.get("chave") in obtidas and not any(y.get("chave") == x.get("chave") for y in fila):
                    fila.append(x)
                elif x.get("chave") not in obtidas:
                    resto.append(x)
            F[lista] = resto
        F["fila"] = fila
        F["xml_sefaz"] = obtidas
        with open("fila.json", "w", encoding="utf-8") as f:
            json.dump(F, f, ensure_ascii=False, indent=1)
    log(f"SEFAZ: {len(obtidas)} XML baixado(s) · {feitas} consulta(s) nesta rodada · {len(C['consultas'])} na última hora")


if __name__ == "__main__":
    main()
