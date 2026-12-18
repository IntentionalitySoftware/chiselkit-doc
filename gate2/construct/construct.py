"""Builds the six constructed Phase 2 fixtures (K1-K6). Original constructions by CHIS-180,
dedicated to the public domain (CC0-1.0). Deterministic: fixed ZIP timestamps and order.
   python3 gate2/construct/construct.py gate2/corpus   (the frozen bytes in gate2/corpus are authoritative)"""
import sys, zipfile, os
from xml.sax.saxutils import escape

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
DATE = "2026-11-02T09:30:00Z"

def t(s):
    sp = ' xml:space="preserve"' if s != s.strip() or "  " in s else ""
    return "<w:t%s>%s</w:t>" % (sp, escape(s))
def r(s, rpr=""):
    return "<w:r>%s%s</w:r>" % ("<w:rPr>%s</w:rPr>" % rpr if rpr else "", t(s))
def dr(s, rpr=""):
    return "<w:r>%s<w:delText%s>%s</w:delText></w:r>" % ("<w:rPr>%s</w:rPr>" % rpr if rpr else "", ' xml:space="preserve"' if s != s.strip() else "", escape(s))
def ins(i, author, body, date=DATE): return '<w:ins w:id="%d" w:author="%s" w:date="%s">%s</w:ins>' % (i, escape(author), date, body)
def dele(i, author, body, date=DATE): return '<w:del w:id="%d" w:author="%s" w:date="%s">%s</w:del>' % (i, escape(author), date, body)
def p(body, style=None, num=None, extra_ppr="", rpr_mark=""):
    ppr = ""
    if style: ppr += '<w:pStyle w:val="%s"/>' % style
    if num: ppr += '<w:numPr><w:ilvl w:val="%d"/><w:numId w:val="%d"/></w:numPr>' % num
    ppr += extra_ppr
    if rpr_mark: ppr += "<w:rPr>%s</w:rPr>" % rpr_mark
    return "<w:p>%s%s</w:p>" % ("<w:pPr>%s</w:pPr>" % ppr if ppr else "", body)
def fld(instr, result, rpr=""):
    rp = "<w:rPr>%s</w:rPr>" % rpr if rpr else ""
    return ('<w:r>%s<w:fldChar w:fldCharType="begin"/></w:r><w:r>%s<w:instrText xml:space="preserve"> %s </w:instrText></w:r>'
            '<w:r>%s<w:fldChar w:fldCharType="separate"/></w:r><w:r>%s%s</w:r><w:r>%s<w:fldChar w:fldCharType="end"/></w:r>') % (rp, rp, escape(instr), rp, rp, t(result), rp)
def fnref(i): return '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="%d"/></w:r>' % i
def enref(i): return '<w:r><w:rPr><w:rStyle w:val="EndnoteReference"/></w:rPr><w:endnoteReference w:id="%d"/></w:r>' % i
def cstart(i): return '<w:commentRangeStart w:id="%d"/>' % i
def cend(i): return '<w:commentRangeEnd w:id="%d"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="%d"/></w:r>' % (i, i)
def link(rid, s): return '<w:hyperlink r:id="%s" w:history="1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr>%s</w:r></w:hyperlink>' % (rid, t(s))
def bm(i, name, body): return '<w:bookmarkStart w:id="%d" w:name="%s"/>%s<w:bookmarkEnd w:id="%d"/>' % (i, name, body, i)
def cell(body, w=4680): return '<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/></w:tcPr>%s</w:tc>' % (w, body)
def table(rows, widths):
    grid = "".join('<w:gridCol w:w="%d"/>' % w for w in widths)
    body = "".join("<w:tr>%s</w:tr>" % "".join(cell(c, widths[i]) for i, c in enumerate(row)) for row in rows)
    return '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>%s</w:tblGrid>%s</w:tbl>' % (grid, body)
def sect(hdr=None, ftr=None, landscape=False, first=None, type_=None):
    refs = ""
    if hdr: refs += '<w:headerReference w:type="default" r:id="%s"/>' % hdr
    if first: refs += '<w:headerReference w:type="first" r:id="%s"/>' % first
    if ftr: refs += '<w:footerReference w:type="default" r:id="%s"/>' % ftr
    pg = '<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>' if landscape else '<w:pgSz w:w="12240" w:h="15840"/>'
    return '<w:sectPr>%s%s%s<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/>%s<w:docGrid w:linePitch="360"/></w:sectPr>' % (refs, '<w:type w:val="%s"/>' % type_ if type_ else "", pg, "<w:titlePg/>" if first else "")
def hdrftr(tag, body): return DECL + '<w:%s %s>%s</w:%s>' % (tag, W, body, tag)

STYLES = DECL + '''<w:styles %s><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Calibri" w:hAnsi="Calibri" w:cs="Times New Roman"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:color w:val="1F3864"/><w:sz w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="1F3864"/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:rPr><w:i/><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="EndnoteText"><w:name w:val="endnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="annotation text"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>
<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>
<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="EndnoteReference"><w:name w:val="endnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:sz w:val="16"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPr></w:style>
</w:styles>''' % W

NUMBERING = DECL + '''<w:numbering %s><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading1"/><w:lvlText w:val="%%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="432" w:hanging="432"/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%%1.%%2"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="576" w:hanging="576"/></w:pPr></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="&#8226;"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%%1)"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1080" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num></w:numbering>''' % W

SETTINGS = DECL + '<w:settings %s><w:zoom w:percent="100"/><w:trackRevisions/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/>%s<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>' % (W, "%s")

def notes(tag, items):
    sep = '<w:%s w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:%s><w:%s w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:%s>' % (tag, tag, tag, tag)
    style, ref = ("FootnoteText", "FootnoteReference") if tag == "footnote" else ("EndnoteText", "EndnoteReference")
    mark = "footnoteRef" if tag == "footnote" else "endnoteRef"
    body = "".join('<w:%s w:id="%d"><w:p><w:pPr><w:pStyle w:val="%s"/></w:pPr><w:r><w:rPr><w:rStyle w:val="%s"/></w:rPr><w:%s/></w:r>%s</w:p></w:%s>' % (tag, i, style, ref, mark, r(" " + s), tag) for i, s in items)
    return DECL + "<w:%ss %s>%s%s</w:%ss>" % (tag, W, sep, body, tag)

def comments(items):
    body = "".join('<w:comment w:id="%d" w:author="%s" w:date="%s" w:initials="%s"><w:p><w:pPr><w:pStyle w:val="CommentText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>%s</w:p></w:comment>' % (i, escape(a), DATE, "".join(x[0] for x in a.split()), r(s)) for i, a, s in items)
    return DECL + "<w:comments %s>%s</w:comments>" % (W, body)

def png(w=8, h=4, rgb=(10, 102, 95)):
    import zlib, struct
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    chunk = lambda k, d: struct.pack(">I", len(d)) + k + d + struct.pack(">I", zlib.crc32(k + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")

def image_run(rid, pid, name, cx=1828800, cy=914400, descr="Logo"):
    return ('<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="%d" cy="%d"/><wp:docPr id="%d" name="%s" descr="%s"/>'
            '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            '<pic:pic><pic:nvPicPr><pic:cNvPr id="%d" name="%s"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="%s"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
            '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>') % (cx, cy, pid, name, descr, pid, name, rid, cx, cy)

def package(path, title, body, parts):
    """parts: dict of extra word/* parts (name -> (xml, rel type or None, content type))."""
    ct = ['<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>', '<Default Extension="xml" ContentType="application/xml"/>', '<Default Extension="png" ContentType="image/png"/>',
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
          '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
          '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
          '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
          '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>']
    rels = [("rId1", REL + "styles", "styles.xml", None), ("rId2", REL + "settings", "settings.xml", None)]
    notepr = ('<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>' if "footnotes.xml" in parts else "") + ('<w:endnotePr><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr>' if "endnotes.xml" in parts else "")
    files = {"word/styles.xml": STYLES.encode(), "word/settings.xml": (SETTINGS % notepr).encode()}
    for name, (data, rid, rtype, ctype, external) in parts.items():
        if rtype: rels.append((rid, REL + rtype, name, external))
        if name.startswith("http"): continue
        files["word/" + name] = data if isinstance(data, bytes) else data.encode()
        if ctype: ct.append('<Override PartName="/word/%s" ContentType="%s"/>' % (name, ctype))
    doc = DECL + "<w:document %s><w:body>%s</w:body></w:document>" % (W, body)
    rel_xml = DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + "".join('<Relationship Id="%s" Type="%s" Target="%s"%s/>' % (i, ty, escape(tg), ' TargetMode="External"' if ex else "") for i, ty, tg, ex in rels) + "</Relationships>"
    core = DECL + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>%s</dc:title><dc:creator>ChiselKit fixtures</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">2026-11-01T09:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2026-11-02T09:30:00Z</dcterms:modified></cp:coreProperties>' % escape(title)
    app = DECL + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>ChiselKit fixture builder</Application></Properties>'
    root_rels = DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    entries = [("[Content_Types].xml", (DECL + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' + "".join(ct) + "</Types>").encode()), ("_rels/.rels", root_rels.encode()),
               ("word/document.xml", doc.encode()), ("word/_rels/document.xml.rels", rel_xml.encode())] + sorted(files.items()) + [("docProps/core.xml", core.encode()), ("docProps/app.xml", app.encode())]
    with zipfile.ZipFile(path, "w") as z:
        for name, data in entries:
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0)); info.compress_type = zipfile.ZIP_DEFLATED; info.create_system = 0
            z.writestr(info, data, compresslevel=6)

CT = "application/vnd.openxmlformats-officedocument.wordprocessingml."
def hf(kind, n, body):
    return ("%s%d.xml" % (kind, n), (hdrftr("hdr" if kind == "header" else "ftr", body), "rIdH%s%d" % (kind[0], n), kind, CT + kind + "+xml", False))
B = "<w:b/>"

def k1(out):  # services agreement: numbered clauses, two other authors, comment, footnote, PAGE field in footer
    body = "".join([
        p(r("Master Services Agreement"), "Title"),
        p(r("This agreement is made between Northbank Advisory Ltd (the Supplier) and Linden Studio LLC (the Client) on 2 November 2026.")),
        p(r("Definitions"), "Heading1", (0, 1)),
        p(r("In this agreement, Services means the advisory work described in Schedule 1") + fnref(1) + r(" and any agreed change requests.")),
        p(r("Fees and payment"), "Heading1", (0, 1)),
        p(r("The Client shall pay each invoice within ") + dele(101, "Morgan Lee", dr("thirty (30)")) + ins(102, "Morgan Lee", r("forty-five (45)")) + r(" days of receipt. Late amounts bear interest at 2% per month.")),
        p(r("The Supplier may increase its rates once per year with ninety days' written notice.")),
        p(r("Confidentiality"), "Heading1", (0, 1)),
        p(r("Each party shall keep the other party's ") + cstart(1) + r("confidential information") + cend(1) + r(" secret and use it only to perform this agreement.")),
        p(r("These obligations survive termination for five years.")),
        p(r("Liability"), "Heading1", (0, 1)),
        p(r("Neither party is liable for indirect or consequential loss") + dele(103, "Priya Shah", dr(", including loss of profit")) + r(". Total liability is capped at the fees paid in the preceding twelve months.")),
        p(r("Term and termination"), "Heading1", (0, 1)),
        p(r("Either party may terminate this agreement on sixty days' written notice.")),
        p(r("Signed for the Supplier: ________________    Signed for the Client: ________________")),
        sect("rIdHh1", "rIdHf1"),
    ])
    parts = dict([hf("header", 1, p(r("Northbank Advisory · Master Services Agreement"), "Header")), hf("footer", 1, p(r("Page ") + fld("PAGE", "1"), "Footer")),
                  ("numbering.xml", (NUMBERING, "rIdN", "numbering", CT + "numbering+xml", False)),
                  ("footnotes.xml", (notes("footnote", [(1, "Schedule 1 lists the advisory work packages and their milestones.")]), "rIdF", "footnotes", CT + "footnotes+xml", False)),
                  ("comments.xml", (comments([(1, "Priya Shah", "Should this include information received before signing?")]), "rIdC", "comments", CT + "comments+xml", False))])
    package(out, "Master Services Agreement", body, parts)

def k2(out):  # NDA: party table with a revision in a cell, bookmark + REF cross-reference, external hyperlink
    rows = [[p(r("Party", B)), p(r("Details", B))],
            [p(r("Discloser")), p(r("Harbor Analytics Inc., 18 Pier Road, Portland"))],
            [p(r("Recipient")), p(r("Copperleaf Partners LLP, ") + dele(201, "Jordan Diaz", dr("4 Market Street")) + ins(202, "Jordan Diaz", r("40 Market Street")) + r(", Boston"))]]
    body = "".join([
        p(r("Mutual Non-Disclosure Agreement"), "Title"),
        table(rows, [2340, 7020]),
        p(r("")),
        p(bm(10, "_RefPurpose", r("Purpose")), "Heading1"),
        p(r("The parties wish to evaluate a possible data partnership (the Purpose) and need to share confidential information for it.")),
        p(r("Obligations"), "Heading1"),
        p(r("The Recipient shall use confidential information only for the Purpose described in section ") + fld("REF _RefPurpose \\h", "Purpose") + r(" and shall protect it with reasonable care.")),
        p(r("Requests under data protection law may be sent through ") + link("rIdL1", "the Discloser's privacy portal") + r(".")),
        p(r("Term"), "Heading1"),
        p(r("This agreement lasts two years from the date of the last signature.")),
        p(r("Governing law"), "Heading1"),
        p(r("This agreement is governed by the laws of the State of Oregon.")),
        sect("rIdHh1", "rIdHf1"),
    ])
    parts = dict([hf("header", 1, p(r("CONFIDENTIAL"), "Header")), hf("footer", 1, p(r("NDA v3 · Page ") + fld("PAGE", "1") + r(" of ") + fld("NUMPAGES", "1"), "Footer")),
                  ("https://privacy.example.org/requests", (b"", "rIdL1", "hyperlink", None, True))])
    package(out, "Mutual Non-Disclosure Agreement", body, parts)

def k3(out):  # report: portrait + landscape sections, different headers, image, table, endnote, SEQ caption
    rows = [[p(r("Region", B)), p(r("Q3 revenue", B)), p(r("Change", B))], [p(r("North")), p(r("$1.24m")), p(r("+6%"))], [p(r("South")), p(r("$0.98m")), p(r("-2%"))], [p(r("West")), p(r("$1.51m")), p(r("+11%"))]]
    body = "".join([
        p(r("Quarterly Operations Report"), "Title"),
        p(image_run("rIdI1", 1, "Picture 1", descr="Brand mark")),
        p(r("Summary"), "Heading1"),
        p(r("Revenue grew 5% over the quarter, led by the West region.") + enref(1) + r(" Operating costs stayed flat.")),
        p(r("Customer churn fell to 3.1%, its lowest level this year.")),
        p(r("Regional results"), "Heading1", extra_ppr=sect("rIdHh1", "rIdHf1")),
        table(rows, [3120, 3120, 3120]),
        p(r("Table ") + fld("SEQ Table \\* ARABIC", "1") + r(": Q3 revenue by region"), "Caption"),
        p(r("The South region declined because two contracts ended in July.")),
        p(r("Next steps"), "Heading1"),
        p(r("Expand the West sales team"), "ListParagraph", (0, 2)),
        p(r("Renew the two South contracts"), "ListParagraph", (0, 2)),
        p(r("Review pricing for small accounts"), "ListParagraph", (0, 2)),
        sect("rIdHh2", "rIdHf1", landscape=True, type_="nextPage"),
    ])
    parts = dict([hf("header", 1, p(r("Operations · Q3 2026"), "Header")), hf("header", 2, p(r("Operations · Q3 2026 · Appendix tables"), "Header")), hf("footer", 1, p(fld("PAGE", "1"), "Footer")),
                  ("numbering.xml", (NUMBERING, "rIdN", "numbering", CT + "numbering+xml", False)),
                  ("endnotes.xml", (notes("endnote", [(1, "Revenue figures are unaudited.")]), "rIdE", "endnotes", CT + "endnotes+xml", False)),
                  ("media/image1.png", (png(), "rIdI1", "image", None, False))])
    package(out, "Quarterly Operations Report", body, parts)

def k4(out):  # contract with a comment spanning two paragraphs, a revision inside the commented range, a deleted paragraph mark
    body = "".join([
        p(r("Consulting Agreement"), "Title"),
        p(r("Scope"), "Heading1"),
        p(r("The Consultant will review the Client's billing process ") + cstart(3) + r("and recommend improvements.")),
        p(r("Deliverables are a written report and one workshop for up to ") + dele(301, "Alex Morgan", dr("ten")) + ins(302, "Alex Morgan", r("twelve")) + r(" staff.") + cend(3)),
        p(r("Fees"), "Heading1"),
        p(r("The fee is a fixed $18,000, payable in two equal instalments."), rpr_mark='<w:del w:id="303" w:author="Alex Morgan" w:date="%s"/>' % DATE),
        p(r("The first instalment is due on signature and the second on delivery of the report.")),
        p(r("Expenses"), "Heading1"),
        p(r("Pre-approved travel expenses are reimbursed at cost within thirty days of an invoice.")),
        sect(),
    ])
    parts = dict([("comments.xml", (comments([(3, "Sam Okafor", "Confirm the workshop size with the finance team.")]), "rIdC", "comments", CT + "comments+xml", False))])
    package(out, "Consulting Agreement", body, parts)

def k5(out):  # memo: hyperlinks, bookmarks, bullet list, page break, tab leader, PAGEREF
    body = "".join([
        p(r("MEMORANDUM"), "Title"),
        p(r("To:\tAll project leads")),
        p(r("From:\tProgramme office")),
        p(r("Date:\t2 November 2026")),
        p(bm(20, "_Actions", r("Actions this week")), "Heading1"),
        p(r("Submit timesheets by Friday 17:00."), "ListParagraph", (0, 2)),
        p(r("Update the risk register before the steering meeting."), "ListParagraph", (0, 2)),
        p(r("Read the new travel policy at ") + link("rIdL1", "the policy library") + r("."), "ListParagraph", (0, 2)),
        p(r("The steering meeting moves to Room 4B from next week.") + '<w:r><w:br w:type="page"/></w:r>'),
        p(r("Appendix"), "Heading1"),
        p(r("Actions are listed on page ") + fld("PAGEREF _Actions \\h", "1") + r(" of this memo.")),
        sect(),
    ])
    parts = dict([("numbering.xml", (NUMBERING, "rIdN", "numbering", CT + "numbering+xml", False)), ("https://intranet.example.org/policies/travel", (b"", "rIdL1", "hyperlink", None, True))])
    package(out, "Memorandum", body, parts)

def k6(out):  # amendment letter: tracked move and formatting change by another author (preserved, not editable)
    body = "".join([
        p(r("Amendment No. 2"), "Title"),
        p(r("This amendment changes the Master Services Agreement dated 2 November 2026.")),
        p('<w:moveFromRangeStart w:id="401" w:author="Dana Reyes" w:date="%s" w:name="move1"/><w:moveFrom w:id="402" w:author="Dana Reyes" w:date="%s">%s</w:moveFrom><w:moveFromRangeEnd w:id="401"/>' % (DATE, DATE, r("Clause 4 is replaced in full."))),
        p(r("The capped liability amount becomes $250,000.")),
        p('<w:moveToRangeStart w:id="403" w:author="Dana Reyes" w:date="%s" w:name="move1"/><w:moveTo w:id="404" w:author="Dana Reyes" w:date="%s">%s</w:moveTo><w:moveToRangeEnd w:id="403"/>' % (DATE, DATE, r("Clause 4 is replaced in full."))),
        p('<w:r><w:rPr><w:b/><w:rPrChange w:id="405" w:author="Dana Reyes" w:date="%s"><w:rPr/></w:rPrChange></w:rPr>%s</w:r>' % (DATE, t("All other terms remain in force."))),
        p(r("Please countersign and return one copy by 30 November 2026.")),
        p(r("Yours sincerely,")),
        p(r("Morgan Lee, Northbank Advisory")),
        sect(),
    ])
    package(out, "Amendment No. 2", body, {})

if __name__ == "__main__":
    d = sys.argv[1]
    for name, f in [("K1-services-agreement.docx", k1), ("K2-nda-table-revision.docx", k2), ("K3-quarterly-report.docx", k3), ("K4-consulting-comment-range.docx", k4), ("K5-memo-links-bookmarks.docx", k5), ("K6-amendment-moves-format.docx", k6)]:
        f(os.path.join(d, name)); print("built", name)
