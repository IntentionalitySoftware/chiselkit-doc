"""Builds the two Phase 3 workload fixtures. Original constructions by CHIS-186, dedicated to the
public domain (CC0-1.0); every word and every picture is generated here, nothing is copied.
Deterministic for a given Python and Pillow. The frozen bytes in gate3/corpus are authoritative.

  L1-licence-agreement.docx    a 10-page software licence and services agreement under negotiation
  L2-illustrated-report.docx   a 30-page illustrated annual report (JPEG figures, tables, notes)

   python3 gate3/construct/construct3.py gate3/corpus
"""
import io, os, random, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "gate2", "construct"))
import construct as K  # noqa: E402  (gate2's locked helpers, used read-only)

CT = K.CT


def rsid(rng):
    return "00%06X" % rng.randrange(0x100000, 0xFFFFFF)


def wp(rng, body, style=None, num=None, extra=""):
    """A Word-like paragraph with rsid attributes, as Word writes them."""
    ppr = ""
    if style: ppr += '<w:pStyle w:val="%s"/>' % style
    if num: ppr += '<w:numPr><w:ilvl w:val="%d"/><w:numId w:val="%d"/></w:numPr>' % num
    ppr += extra
    a = rsid(rng)
    return '<w:p w:rsidR="%s" w:rsidRDefault="%s" w:rsidP="%s">%s%s</w:p>' % (a, a, rsid(rng), "<w:pPr>%s</w:pPr>" % ppr if ppr else "", body)


def wr(rng, s, rpr=""):
    """Text as Word stores it after a few editing sessions: split into runs at word boundaries."""
    out, words = [], s.split(" ")
    i = 0
    while i < len(words):
        n = rng.randint(4, 14)
        chunk = " ".join(words[i:i + n]) + (" " if i + n < len(words) else "")
        out.append('<w:r w:rsidR="%s">%s%s</w:r>' % (rsid(rng), "<w:rPr>%s</w:rPr>" % rpr if rpr else "", K.t(chunk)))
        i += n
    return "".join(out)


def term(rng, s):
    return wr(rng, s, "<w:b/>")


# ---------------------------------------------------------------- L1 · licence agreement

SUPPLIER, CLIENT = "Fenwick Cloud Systems Ltd", "Marlowe & Pike Logistics plc"

CLAUSES = [
    ("Definitions and interpretation", [
        "In this Agreement the following words have the meanings given below unless the context requires otherwise.",
        "DEF:Affiliate|any entity that directly or indirectly controls, is controlled by, or is under common control with a party, where control means the ownership of more than half of the voting rights.",
        "DEF:Business Day|a day other than a Saturday, Sunday or public holiday in England when banks in London are open for business.",
        "DEF:Charges|the licence fees, subscription fees and service charges set out in Schedule 2, as varied from time to time in accordance with clause 7.",
        "DEF:Client Data|all data, documents and records of any kind that the Client or its Users upload to or create in the Platform, including personal data.",
        "DEF:Commencement Date|the date on which this Agreement is signed by both parties.",
        "DEF:Documentation|the user guides, release notes and technical specifications for the Platform that the Supplier makes available to the Client from time to time.",
        "DEF:Platform|the hosted logistics planning software known as RouteLedger, together with any updates, fixes and new versions that the Supplier makes generally available.",
        "DEF:Service Levels|the availability and support response commitments set out in Schedule 3.",
        "DEF:Users|the employees, agents and independent contractors of the Client and its Affiliates who are authorised by the Client to use the Platform.",
        "Clause, schedule and paragraph headings do not affect the interpretation of this Agreement. Words in the singular include the plural and the other way round. A reference to a statute is a reference to it as amended, extended or re-enacted from time to time.",
    ]),
    ("Licence", [
        "SUB:Subject to the Client paying the Charges and complying with this Agreement, the Supplier grants the Client a non-exclusive, non-transferable right, without the right to grant sublicences, to permit the Users to use the Platform and the Documentation during the Term solely for the Client's internal business operations.",
        "SUB:The Client may permit up to the number of Users stated in Schedule 2. The Client may add Users at any time by notice, and the Charges for additional Users are payable from the first day of the month in which they are added.",
        "SUB:The Client shall not, except as permitted by law or expressly by this Agreement:",
        "LIST:copy, modify, translate or create derivative works of the Platform or the Documentation;",
        "LIST:attempt to reverse compile, disassemble or reverse engineer any part of the Platform;",
        "LIST:access the Platform in order to build a product or service that competes with it; or",
        "LIST:use the Platform to provide services to third parties other than its Affiliates.",
        "SUB:The Client shall use all reasonable endeavours to prevent any unauthorised access to the Platform and shall notify the Supplier promptly if it becomes aware of any such access.",
    ]),
    ("Supplier obligations", [
        "SUB:The Supplier shall provide the Platform and make the Documentation available to the Client on and subject to the terms of this Agreement.",
        "SUB:The Supplier shall use commercially reasonable endeavours to make the Platform available in accordance with the Service Levels, except for planned maintenance carried out during the maintenance window of 22:00 to 02:00 UK time, and unscheduled maintenance for which the Supplier gives at least six hours' notice.",
        "SUB:The Supplier shall provide the support services described in Schedule 3 during normal business hours, and an emergency line for priority one incidents at all times.",
        "SUB:The Supplier shall perform the implementation services set out in the statement of work with reasonable skill and care, using appropriately experienced personnel.",
    ]),
    ("Client obligations", [
        "SUB:The Client shall provide the Supplier with all necessary co-operation in relation to this Agreement and all necessary access to such information as the Supplier may reasonably require in order to provide the services.",
        "SUB:The Client shall comply with all applicable laws with respect to its activities under this Agreement and ensure that the Users use the Platform in accordance with the Documentation.",
        "SUB:The Client shall be solely responsible for procuring and maintaining its network connections and telecommunications links from its systems to the Supplier's data centres.",
        "SUB:Where the Client's delay or failure prevents the Supplier from meeting a milestone in the statement of work, the milestone date shall be extended by a reasonable period and the Supplier may charge for any additional work at the rates in Schedule 2.",
    ]),
    ("Client Data", [
        "SUB:The Client shall own all rights, title and interest in and to all of the Client Data and shall have sole responsibility for its legality, reliability, integrity and accuracy.",
        "SUB:The Supplier shall follow its archiving procedures for Client Data as set out in its security policy. In the event of any loss or damage to Client Data, the Client's sole remedy shall be for the Supplier to use reasonable endeavours to restore the lost or damaged Client Data from the latest back-up.",
        "SUB:Each party shall comply with its obligations under the data protection legislation. The parties record their intention that the Client is the controller and the Supplier is a processor, and the terms of Schedule 4 apply to that processing.",
        "SUB:On termination the Supplier shall make the Client Data available for export in a commonly used format for thirty days, after which it shall delete the Client Data unless the law requires it to keep a copy.",
    ]),
    ("Charges and payment", [
        "SUB:The Client shall pay the Charges to the Supplier in accordance with this clause and Schedule 2.",
        "PAYMENT",
        "SUB:The Supplier shall invoice the subscription fees annually in advance and the implementation fees monthly in arrears. All amounts are exclusive of value added tax, which the Client shall pay at the applicable rate.",
        "SUB:If the Client fails to pay any undisputed amount by its due date, the Supplier may, without liability to the Client, suspend access to the Platform on fourteen days' written notice until the amount is paid, and interest shall accrue on the overdue amount at four per cent a year above the Bank of England base rate.",
        "SUB:The Client may dispute an invoice in good faith by notice given within ten Business Days of receipt, setting out the reasons, and shall pay the undisputed part on time.",
    ]),
    ("Price changes", [
        "SUB:The Supplier may increase the subscription fees once in each contract year with effect from the anniversary of the Commencement Date, by giving the Client at least ninety days' written notice.",
        "SUB:No increase shall exceed the percentage increase in the Consumer Prices Index over the preceding twelve months plus two per cent.",
    ]),
    ("Proprietary rights", [
        "SUB:The Client acknowledges that the Supplier and its licensors own all intellectual property rights in the Platform and the Documentation. Except as expressly stated, this Agreement does not grant the Client any rights in them.",
        "SUB:The Supplier may use any feedback or suggestions given by the Client or the Users to improve the Platform, without any obligation to the Client, provided that the feedback does not identify the Client.",
    ]),
    ("Confidentiality", [
        "SUB:Each party may be given access to confidential information from the other party in order to perform its obligations under this Agreement. A party's confidential information shall not include information that is or becomes publicly known other than through any act or omission of the receiving party.",
        "SUB:Each party shall hold the other's confidential information in confidence and, unless required by law, not make it available to any third party or use it for any purpose other than the implementation of this Agreement.",
        "SUB:This clause shall survive termination of this Agreement for a period of five years.",
    ]),
    ("Warranties", [
        "SUB:The Supplier warrants that the Platform will perform substantially in accordance with the Documentation. If it does not, the Supplier shall, at its expense, use all reasonable endeavours to correct the non-conformance promptly, or provide the Client with an alternative means of accomplishing the desired performance.",
        "SUB:The warranty in clause 10.1 shall not apply to the extent of any non-conformance caused by use of the Platform contrary to the Supplier's instructions, or modification or alteration of the Platform by any party other than the Supplier.",
        "SUB:Each party warrants that it has full capacity and authority to enter into and to perform this Agreement.",
    ]),
    ("Indemnity", [
        "SUB:The Supplier shall defend the Client against any claim that the Platform infringes any United Kingdom patent, copyright, trade mark or database right, and shall indemnify the Client for any amounts awarded against it in judgment or settlement of such claims.",
        "SUB:The indemnity is conditional on the Client giving prompt notice of the claim, giving the Supplier reasonable co-operation in the defence and settlement of it, and giving the Supplier sole authority to defend or settle it.",
        "SUB:If the Platform becomes, or in the Supplier's opinion is likely to become, the subject of such a claim, the Supplier may procure the right for the Client to continue using it, replace or modify it so that it becomes non-infringing, or terminate this Agreement and refund any prepaid fees for the remainder of the Term.",
    ]),
    ("Limitation of liability", [
        "SUB:Nothing in this Agreement excludes the liability of either party for death or personal injury caused by negligence, for fraud or fraudulent misrepresentation, or for any other liability that cannot be excluded by law.",
        "SUB:Neither party shall be liable, whether in tort, contract, misrepresentation or otherwise, for any loss of profits, loss of business, depletion of goodwill or similar losses, or for any special, indirect or consequential loss.",
        "SUB:Each party's total aggregate liability in each contract year shall be limited to one hundred and twenty-five per cent of the Charges paid during the twelve months immediately preceding the date on which the claim arose.",
    ]),
    ("Term and termination", [
        "SUB:This Agreement shall commence on the Commencement Date and shall continue for an initial term of thirty-six months. It shall then renew automatically for successive periods of twelve months unless either party gives written notice to terminate at least ninety days before the end of the initial term or any renewal period.",
        "SUB:Without affecting any other right or remedy available to it, either party may terminate this Agreement with immediate effect by giving written notice to the other party if:",
        "LIST:the other party commits a material breach of any term of this Agreement which is irremediable or, if remediable, is not remedied within thirty days of being notified in writing to do so;",
        "LIST:the other party suspends, or threatens to suspend, payment of its debts or is unable to pay its debts as they fall due; or",
        "LIST:the other party ceases, or threatens to cease, to carry on all or a substantial part of its business.",
        "SUB:On termination all licences granted under this Agreement shall immediately terminate and the Client shall stop using the Platform. Termination shall not affect any rights, remedies or obligations of the parties that have accrued as at termination.",
    ]),
    ("Force majeure", [
        "SUB:Neither party shall be in breach of this Agreement nor liable for delay in performing its obligations if the delay or failure results from events, circumstances or causes beyond its reasonable control. If the period of delay continues for twelve weeks, the party not affected may terminate this Agreement by giving thirty days' written notice.",
    ]),
    ("Assignment and subcontracting", [
        "SUB:The Client shall not assign, transfer or deal in any other manner with any of its rights or obligations under this Agreement without the prior written consent of the Supplier, which shall not be unreasonably withheld.",
        "SUB:The Supplier may subcontract any of its obligations, provided that it remains responsible for the acts and omissions of its subcontractors as if they were its own.",
    ]),
    ("Notices", [
        "SUB:Any notice given under this Agreement shall be in writing and delivered by hand, sent by pre-paid first-class post or recorded delivery to the other party's registered office, or sent by email to the address stated in Schedule 1.",
        "SUB:A notice shall be deemed received if delivered by hand, at the time it is left at the address; if sent by post, at 9.00 am on the second Business Day after posting; and if sent by email, at the time of transmission, or if this is outside business hours, when business hours resume.",
    ]),
    ("General", [
        "SUB:This Agreement constitutes the entire agreement between the parties and supersedes all previous agreements, promises, assurances and understandings between them relating to its subject matter.",
        "SUB:No variation of this Agreement shall be effective unless it is in writing and signed by the parties or their authorised representatives.",
        "SUB:If any provision of this Agreement is or becomes invalid, illegal or unenforceable, it shall be deemed modified to the minimum extent necessary to make it valid, legal and enforceable.",
        "SUB:This Agreement may be executed in any number of counterparts, each of which when executed shall constitute a duplicate original, but all the counterparts together shall constitute one agreement.",
    ]),
    ("Governing law and jurisdiction", [
        "SUB:This Agreement and any dispute or claim arising out of or in connection with it or its subject matter or formation shall be governed by and construed in accordance with the law of England and Wales.",
        "SUB:Each party irrevocably agrees that the courts of England and Wales shall have exclusive jurisdiction to settle any such dispute or claim.",
    ]),
]


def logo_png():
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (360, 120), (255, 255, 255))
    d = ImageDraw.Draw(im)
    d.rectangle([8, 20, 88, 100], fill=(18, 72, 120))
    d.polygon([(20, 88), (48, 32), (76, 88)], fill=(240, 180, 40))
    for i, w in enumerate([200, 150, 180]):
        d.rectangle([110, 30 + i * 26, 110 + w, 44 + i * 26], fill=(18, 72, 120) if i == 0 else (120, 140, 160))
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def l1(out, rng):
    body = [wp(rng, K.image_run("rIdLogo", 1, "Logo", cx=1371600, cy=457200, descr="Fenwick Cloud Systems logo"))]
    body.append(wp(rng, wr(rng, "Software Licence and Services Agreement"), "Title"))
    body.append(wp(rng, wr(rng, "THIS AGREEMENT is dated the date of the last signature below and is made between:")))
    body.append(wp(rng, term(rng, SUPPLIER) + wr(rng, ", a company incorporated in England and Wales with company number 08812341 whose registered office is at 41 Canal Wharf, Leeds LS11 5PS (the Supplier); and"), "ListParagraph", (0, 3)))
    body.append(wp(rng, term(rng, CLIENT) + wr(rng, ", a company incorporated in England and Wales with company number 03317720 whose registered office is at Unit 7, Kingsway Distribution Park, Gateshead NE11 0JQ (the Client)."), "ListParagraph", (0, 3)))
    body.append(wp(rng, wr(rng, "Background"), "Heading2"))
    for s in ["The Supplier has developed a hosted logistics planning platform which it makes available to subscribers over the internet on a pay-per-use basis for the purpose of planning routes, managing depots and tracking deliveries.",
              "The Client wishes to use the platform across its depots in the north of England and Scotland, and the Supplier has agreed to provide it, together with implementation and support services, on the terms of this Agreement.",
              "The parties have agreed the commercial terms set out in the schedules, following a tender process run by the Client between June and September 2026."]:
        body.append(wp(rng, wr(rng, s), "ListParagraph", (0, 3)))
    body.append(wp(rng, wr(rng, "Agreed terms"), "Heading2"))
    rev = 500
    for n, (title, paras) in enumerate(CLAUSES, 1):
        body.append(wp(rng, wr(rng, title), "Heading1", (0, 1)))
        for s in paras:
            if s == "PAYMENT":
                # The acceptance-test sentence: "30" split across two runs, as Word leaves it.
                body.append(wp(rng, wr(rng, "Payment is due in ") + '<w:r w:rsidR="%s">%s</w:r><w:r w:rsidR="%s">%s</w:r>' % (rsid(rng), K.t("3"), rsid(rng), K.t("0")) +
                               wr(rng, " days from the date of each valid invoice, by bank transfer to the account the Supplier notifies in writing."), num=(1, 1)))
            elif s.startswith("DEF:"):
                name, text = s[4:].split("|")
                body.append(wp(rng, term(rng, name) + wr(rng, ": " + text), extra='<w:ind w:left="720"/>'))
            elif s.startswith("SUB:"):
                text = s[4:]
                if n == 12 and text.startswith("Each party's total"):
                    # Another reviewer's pending change (a realistic negotiation state).
                    a, b = text.split("one hundred and twenty-five per cent")
                    body.append(wp(rng, wr(rng, a) + K.dele(rev, "Alex Okafor", K.dr("one hundred and twenty-five per cent")) + K.ins(rev + 1, "Alex Okafor", K.r("one hundred per cent")) + wr(rng, b), num=(1, 1)))
                    rev += 2
                elif n == 13 and text.startswith("This Agreement shall commence"):
                    a, b = text.split("thirty-six")
                    body.append(wp(rng, wr(rng, a) + K.cstart(1) + K.r("thirty-six") + K.cend(1) + wr(rng, b), num=(1, 1)))
                elif n == 9 and text.startswith("This clause shall survive"):
                    body.append(wp(rng, wr(rng, "This clause shall survive termination of this Agreement for a period of ") + K.ins(rev, "Alex Okafor", K.r("not less than ")) + wr(rng, "five years.") + K.fnref(1), num=(1, 1)))
                    rev += 1
                else:
                    body.append(wp(rng, wr(rng, text), num=(1, 1)))
            elif s.startswith("LIST:"):
                body.append(wp(rng, wr(rng, s[5:]), "ListParagraph", (0, 3)))
            else:
                body.append(wp(rng, wr(rng, s)))
    body.append(wp(rng, '<w:r><w:br w:type="page"/></w:r>' + wr(rng, "Schedule 1 · Contact details"), "Heading2"))
    rows = [[K.p(K.r("Item", K.B)), K.p(K.r("Supplier", K.B)), K.p(K.r("Client", K.B))],
            [K.p(K.r("Contract manager")), K.p(K.r("Hannah Brierley")), K.p(K.r("Tom Ashworth"))],
            [K.p(K.r("Email for notices")), K.p(K.r("contracts@fenwick.example")), K.p(K.r("legal@marlowepike.example"))],
            [K.p(K.r("Escalation contact")), K.p(K.r("Chief Operating Officer")), K.p(K.r("Head of IT Operations"))]]
    body.append(K.table(rows, [2800, 3280, 3280]))
    body.append(wp(rng, wr(rng, "Schedule 2 · Charges"), "Heading2"))
    rows = [[K.p(K.r("Charge", K.B)), K.p(K.r("Basis", K.B)), K.p(K.r("Amount (GBP)", K.B))]]
    for name, basis, amount in [("Platform subscription", "per year, up to 250 Users", "148,500"), ("Additional Users", "per User per year", "540"), ("Implementation services", "fixed fee, five milestones", "62,000"),
                                ("Data migration", "per depot", "3,250"), ("Training", "per day, up to 12 attendees", "1,150"), ("Premium support", "per year (optional)", "18,000"), ("Change requests", "per consultant day", "1,050")]:
        rows.append([K.p(K.r(name)), K.p(K.r(basis)), K.p(K.r(amount))])
    body.append(K.table(rows, [3400, 3560, 2400]))
    body.append(wp(rng, wr(rng, "Implementation milestones are invoiced on acceptance. Travel outside the M62 corridor is charged at cost with prior approval.")))
    body.append(wp(rng, wr(rng, "Schedule 3 · Service Levels"), "Heading2"))
    rows = [[K.p(K.r("Priority", K.B)), K.p(K.r("Example", K.B)), K.p(K.r("Response", K.B)), K.p(K.r("Target fix", K.B))]]
    for pr, ex, resp, fix in [("P1", "Platform unavailable to all Users", "30 minutes", "4 hours"), ("P2", "A depot cannot publish routes", "2 hours", "1 Business Day"), ("P3", "A report shows incorrect totals", "1 Business Day", "5 Business Days"), ("P4", "Cosmetic issue or question", "2 Business Days", "Next release")]:
        rows.append([K.p(K.r(pr)), K.p(K.r(ex)), K.p(K.r(resp)), K.p(K.r(fix))])
    body.append(K.table(rows, [1200, 4160, 2000, 2000]))
    body.append(wp(rng, wr(rng, "The Platform shall be available 99.7% of the time in each calendar month, measured at the Supplier's network boundary and excluding planned maintenance. If availability falls below that level, the Client shall receive a service credit of 5% of the monthly subscription fee for each 0.5% shortfall, up to 25% in any month.")))
    body.append(wp(rng, wr(rng, "Schedule 4 · Data processing"), "Heading2"))
    for s in ["The Supplier processes the names, work email addresses, telephone numbers and depot assignments of the Client's employees and drivers, and the delivery addresses of the Client's customers, for the duration of this Agreement.",
              "The Supplier shall process the personal data only on the documented instructions of the Client, ensure that persons authorised to process it are under a duty of confidence, and implement appropriate technical and organisational measures to protect it.",
              "The Supplier shall not engage another processor without the prior written authorisation of the Client. The Client authorises the sub-processors listed on the Supplier's trust page as at the Commencement Date."]:
        body.append(wp(rng, wr(rng, s), "ListParagraph", (0, 2)))
    body.append(wp(rng, wr(rng, "Signatures"), "Heading2"))
    sig = [[K.p(K.r("Signed for and on behalf of " + SUPPLIER)), K.p(K.r("Signed for and on behalf of " + CLIENT))],
           [K.p(K.r("Name: ______________________")), K.p(K.r("Name: ______________________"))],
           [K.p(K.r("Title: ______________________")), K.p(K.r("Title: ______________________"))],
           [K.p(K.r("Date: ______________________")), K.p(K.r("Date: ______________________"))]]
    body.append(K.table(sig, [4680, 4680]))
    body.append(K.sect("rIdHh1", "rIdHf1"))
    parts = dict([K.hf("header", 1, K.p(K.r("Fenwick Cloud Systems · Software Licence and Services Agreement · DRAFT 3"), "Header")),
                  K.hf("footer", 1, K.p(K.r("Page ") + K.fld("PAGE", "1") + K.r(" · Subject to contract"), "Footer")),
                  ("numbering.xml", (K.NUMBERING, "rIdN", "numbering", CT + "numbering+xml", False)),
                  ("footnotes.xml", (K.notes("footnote", [(1, "The survival period was agreed in the tender clarifications of 14 September 2026.")]), "rIdF", "footnotes", CT + "footnotes+xml", False)),
                  ("comments.xml", (K.comments([(1, "Alex Okafor", "Can we live with 36 months if the renewal notice drops to 60 days?")]), "rIdC", "comments", CT + "comments+xml", False)),
                  ("media/image1.png", (logo_png(), "rIdLogo", "image", None, False))])
    K.package(out, "Software Licence and Services Agreement", "".join(body), parts)


# ---------------------------------------------------------------- L2 · illustrated report

REGIONS = ["Ashdale", "Brenmoor", "Carrow Vale", "Dunmere", "Eastfield", "Fallowby"]
TOPICS = [
    ("Executive summary", ["Highlights of the year", "What we will do next"]),
    ("Water supply and demand", ["Demand by region", "Leakage and losses", "Drought resilience"]),
    ("Catchment and environment", ["River flows", "Habitat restoration", "Water quality"]),
    ("Infrastructure investment", ["Treatment works", "Network renewal", "Storage and transfers"]),
    ("Customers and communities", ["Customer service", "Affordability support", "Education programme"]),
    ("People and safety", ["Workforce", "Health and safety"]),
    ("Financial performance", ["Revenue and costs", "Capital programme"]),
    ("Outlook and risks", ["Climate scenarios", "Principal risks"]),
]
SUBJECTS = ["the programme", "the resilience board", "our operations teams", "the regional partnership", "the catchment trust", "our engineering group", "the customer panel", "the finance committee"]
VERBS = ["completed", "extended", "reviewed", "accelerated", "piloted", "funded", "monitored", "consolidated"]
OBJECTS = ["the leakage detection rollout", "twelve new pressure management zones", "the reservoir safety inspections", "the smart meter trial", "the wetland restoration at Holm Fen", "the main replacement in the old town",
           "the drought permit applications", "the river gauging network", "the schools outreach programme", "the hardship fund", "the pumping station upgrades", "the sludge treatment contract"]
CLAUSES2 = ["despite a dry spring that reduced inflows by a fifth", "ahead of the schedule agreed with the regulator", "within the budget set in the 2025 business plan", "after a public consultation that drew over 3,000 responses",
            "with support from the regional development fund", "while keeping planned interruptions below four hours", "in partnership with two local universities", "using the revised hydraulic model"]
FACTS = ["Average household consumption fell to {a} litres per person per day, down from {b} the previous year.", "Leakage was {a} megalitres per day, {c} per cent below the three-year average.",
         "The network now has {a} kilometres of renewed main, of which {b} kilometres were laid this year.", "Customer satisfaction reached {a} out of 100 in the independent survey, up {c} points.",
         "We answered {c} per cent of calls within one minute and resolved {a} per cent of complaints at first contact.", "Capital expenditure was {a} million pounds against a plan of {b} million pounds.",
         "Storage across the six reservoirs stood at {c} per cent of capacity on 30 September.", "We recorded {c} reportable safety incidents, compared with {a} in the previous year."]
REFLECT = ["This matters because demand in the summer peak still exceeds the sustainable yield of the eastern sources.", "The result reflects the work of the field teams who repaired more than four hundred bursts in the winter months.",
           "We expect the benefit to grow as the new telemetry is connected to the control room.", "The regulator has asked us to report this measure quarterly from next year.", "Further detail by region is given in the tables that follow.",
           "We have shared the method with neighbouring companies so that the figures can be compared.", "The trend is encouraging, but one dry year can reverse it, as 2022 showed.", "Customers told us that clear notice of work in their street matters more than speed."]


def sentence(rng):
    k = rng.random()
    if k < 0.35:
        return "%s %s %s %s." % (rng.choice(SUBJECTS).capitalize(), rng.choice(VERBS), rng.choice(OBJECTS), rng.choice(CLAUSES2))
    if k < 0.7:
        return rng.choice(FACTS).format(a=rng.randint(60, 180), b=rng.randint(40, 200), c=rng.randint(2, 40))
    return rng.choice(REFLECT)


def para(rng, n=None):
    return " ".join(sentence(rng) for _ in range(n or rng.randint(3, 6)))


def figure_jpeg(rng, kind, n):
    from PIL import Image, ImageDraw, ImageFilter
    w, h = (1800, 1100) if kind == "photo" else (1200, 720)
    im = Image.new("RGB", (w, h), (250, 250, 247))
    d = ImageDraw.Draw(im)
    if kind == "photo":
        for y in range(h):
            t = y / h
            d.line([(0, y), (w, y)], fill=(int(120 + 100 * t), int(170 + 50 * t), int(220 - 40 * t)))
        for layer in range(4):
            base = int(h * (0.45 + layer * 0.12))
            pts = [(0, h)] + [(x, base - int(60 * abs(((x * (layer + 3) + n * 97) % 400) / 200 - 1))) for x in range(0, w + 40, 40)] + [(w, h)]
            d.polygon(pts, fill=(40 + layer * 10, 90 + layer * 25, 50 + layer * 8))
        d.rectangle([0, int(h * 0.82), w, h], fill=(60, 110, 150))
        im = Image.blend(im, Image.effect_noise((w, h), 40).convert("RGB"), 0.22).filter(ImageFilter.GaussianBlur(0.4))
    else:
        d.line([(80, 40), (80, h - 80), (w - 40, h - 80)], fill=(60, 60, 60), width=3)
        for i in range(1, 6):
            y = h - 80 - i * (h - 140) // 6
            d.line([(80, y), (w - 40, y)], fill=(220, 220, 215), width=1)
        series = [[rng.randint(80, h - 160) for _ in range(12)] for _ in range(3)]
        colours = [(18, 72, 120), (230, 140, 40), (90, 160, 90)]
        if kind == "bars":
            bw = (w - 160) // 12
            for i in range(12):
                for s in range(3):
                    x = 90 + i * bw + s * (bw // 3)
                    d.rectangle([x, h - 80 - series[s][i] // 2, x + bw // 3 - 4, h - 80], fill=colours[s])
        else:
            for s in range(3):
                pts = [(90 + i * (w - 160) // 11, h - 80 - series[s][i] // 2 - s * 40) for i in range(12)]
                d.line(pts, fill=colours[s], width=5)
                for x, y in pts:
                    d.ellipse([x - 6, y - 6, x + 6, y + 6], fill=colours[s])
        for i in range(12):
            d.text((90 + i * (w - 160) // 12, h - 60), "M%02d" % (i + 1), fill=(60, 60, 60))
        im = Image.blend(im, Image.effect_noise((w, h), 6).convert("RGB"), 0.03)
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=88 if kind == "photo" else 84, optimize=True)
    return buf.getvalue()


def l2(out, rng, figures=16):
    parts, body, notes = {}, [], []
    fig, tab = [0], [0]

    def figure(kind, caption):
        fig[0] += 1
        n = fig[0]
        parts["media/figure%d.jpeg" % n] = (figure_jpeg(rng, kind, n), "rIdFig%d" % n, "image", "image/jpeg", False)
        body.append(wp(rng, K.image_run("rIdFig%d" % n, 10 + n, "Figure %d" % n, cx=5486400, cy=3291840, descr=caption), extra='<w:jc w:val="center"/>'))
        body.append(wp(rng, K.r("Figure ") + K.fld("SEQ Figure \\* ARABIC", str(n)) + K.r(": " + caption), "Caption"))

    def table(header, rows, widths):
        tab[0] += 1
        body.append(K.table([[K.p(K.r(h, K.B)) for h in header]] + [[K.p(K.r(c)) for c in row] for row in rows], widths))
        body.append(wp(rng, K.r("Table ") + K.fld("SEQ Table \\* ARABIC", str(tab[0])) + K.r(": " + header[0] + " by region"), "Caption"))

    body.append(wp(rng, wr(rng, "Regional Water Resilience Programme"), "Title"))
    body.append(wp(rng, wr(rng, "Annual report for the year to 30 September 2026")))
    figure("photo", "Holm Fen wetland after the second year of restoration")
    body.append(wp(rng, wr(rng, "Published by the Regional Water Resilience Partnership. This report covers the six supply regions and the shared transfer network.")))
    body.append(wp(rng, '<w:r><w:br w:type="page"/></w:r>'))
    note_id = 0
    kinds = ["bars", "line", "photo"]
    for c, (chapter, sections) in enumerate(TOPICS):
        body.append(wp(rng, wr(rng, chapter), "Heading1", (0, 1)))
        body.append(wp(rng, wr(rng, para(rng, 5))))
        for s, section in enumerate(sections):
            body.append(wp(rng, wr(rng, section), "Heading2"))
            for k in range(rng.randint(4, 6)):
                text = para(rng)
                if k == 1 and note_id < 8:
                    note_id += 1
                    notes.append((note_id, "Figures for %s are provisional until the regulator's annual review in March." % REGIONS[note_id % 6]))
                    body.append(wp(rng, wr(rng, text) + K.fnref(note_id)))
                else:
                    body.append(wp(rng, wr(rng, text)))
            if s == 0:
                for item in rng.sample(OBJECTS, 4):
                    body.append(wp(rng, wr(rng, item[0].upper() + item[1:] + " " + rng.choice(CLAUSES2) + "."), "ListParagraph", (0, 2)))
            if (c + s) % 2 == 0 and fig[0] < figures:
                figure(kinds[(c + s) % 3], "%s in %s, 2025-26" % (section, rng.choice(REGIONS)))
            if s == 1 and tab[0] < 8:
                header = [section, "2024-25", "2025-26", "Change"]
                rows = []
                for reg in REGIONS:
                    a, b = rng.randint(40, 400), rng.randint(40, 400)
                    rows.append([reg, str(a), str(b), "%+d%%" % round((b - a) * 100 / a)])
                table(header, rows, [3360, 2000, 2000, 2000])
        if c == 6:
            body.append(wp(rng, wr(rng, "The capital programme by scheme is shown on the following page."), extra=K.sect("rIdHh1", "rIdHf1")))
            header = ["Scheme"] + ["Q%d" % q for q in range(1, 5)] + ["Total", "Plan", "Variance"]
            rows = []
            for i in range(14):
                qs = [rng.randint(100, 900) for _ in range(4)]
                plan = sum(qs) + rng.randint(-300, 300)
                rows.append(["Scheme %s-%02d" % (REGIONS[i % 6][:3].upper(), i + 1)] + [str(q) for q in qs] + [str(sum(qs)), str(plan), "%+d" % (sum(qs) - plan)])
            table(header, rows, [2600] + [1300] * 7)
            body.append(wp(rng, wr(rng, "Amounts are in thousands of pounds and exclude capitalised interest."), extra=K.sect("rIdHh2", "rIdHf1", landscape=True, type_="nextPage")))
    while fig[0] < figures:
        figure(kinds[fig[0] % 3], "Supplementary view %d of the regional network" % fig[0])
    body.append(wp(rng, wr(rng, "Glossary"), "Heading1", (0, 1)))
    for t_, d_ in [("Megalitre", "one million litres"), ("Sustainable yield", "the volume a source can supply in a dry year without harming the environment"), ("Pressure management zone", "an area of the network where pressure is reduced at night to cut leakage"),
                   ("Service credit", "a payment to customers when a service standard is missed")]:
        body.append(wp(rng, term(rng, t_) + wr(rng, ": " + d_ + ".")))
    body.append(K.sect("rIdHh1", "rIdHf1"))
    parts.update(dict([K.hf("header", 1, K.p(K.r("Regional Water Resilience Programme · Annual report 2026"), "Header")),
                       K.hf("header", 2, K.p(K.r("Regional Water Resilience Programme · Capital programme appendix"), "Header")),
                       K.hf("footer", 1, K.p(K.fld("PAGE", "1"), "Footer")),
                       ("numbering.xml", (K.NUMBERING, "rIdN", "numbering", CT + "numbering+xml", False)),
                       ("footnotes.xml", (K.notes("footnote", notes), "rIdF", "footnotes", CT + "footnotes+xml", False))]))
    K.package(out, "Regional Water Resilience Programme · Annual report 2026", "".join(body), parts)


if __name__ == "__main__":
    d = sys.argv[1]
    l1(os.path.join(d, "L1-licence-agreement.docx"), random.Random(1031))
    l2(os.path.join(d, "L2-illustrated-report.docx"), random.Random(2047))
    print("built L1-licence-agreement.docx, L2-illustrated-report.docx")
