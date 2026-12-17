#!/usr/bin/env python3
"""Register štandardných sád vlastností a veličín (Pset_, Qto_) pre nástroj ids.

    python3 vendor/build-pset-registry.py              # stiahne šablóny a zapíše js/ifc-psets.js
    python3 vendor/build-pset-registry.py --src DIR    # použije už stiahnuté súbory z DIR

Zdroj: oficiálne šablóny sád vlastností buildingSMART (IfcPropertySetTemplate,
IfcSimplePropertyTemplate, IfcPropertyEnumeration) pre IFC2X3, IFC4 ADD2 TC1 a
IFC4X3 ADD2 tak, ako ich distribuuje IfcOpenShell (ifcopenshell/util/schema/Pset_*.ifc).

Prečo nie bSDD: API bSDD posiela hlavičky CORS len vybraným doménam a dovolí
približne tri dopyty za minútu; väzba sada → trieda je v ňom len pri triedach
(1 418 dopytov, ~8 hodín) a pokrýva iba IFC 4.3. Šablóny dajú to isté pre všetky
tri verzie z troch súborov. URI vlastností v tvare bSDD sa pre IFC 4.3 odvodia.

Výstup na každú sadu: názov, triedy z ApplicableEntity (aj s preddefinovaným typom,
napr. IfcDoor/TURNSTILE) a vlastnosti s dátovým typom IFC, druhom hodnoty a
odkazom na povolené hodnoty (PEnum_). Rovnaké záznamy vo viacerých verziách sa
ukladajú raz. Len štandardná knižnica Pythonu.
"""
import argparse
import json
import os
import re
import sys
import tempfile
import urllib.request
from datetime import date

TAG = "v0.8.0"
BASE = "https://raw.githubusercontent.com/IfcOpenShell/IfcOpenShell/%s/src/ifcopenshell-python/ifcopenshell/util/schema/" % TAG
FILES = {"IFC2X3": "Pset_IFC2X3.ifc", "IFC4": "Pset_IFC4_ADD2.ifc", "IFC4X3_ADD2": "Pset_IFC4X3.ifc"}
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "js", "ifc-psets.js")

# druh šablóny → (kód druhu, dátový typ pre veličiny)
KIND = {
    "P_SINGLEVALUE": ("s", None), "P_ENUMERATEDVALUE": ("e", None), "P_BOUNDEDVALUE": ("b", None),
    "P_LISTVALUE": ("l", None), "P_TABLEVALUE": ("t", None), "P_REFERENCEVALUE": ("r", None),
    "Q_LENGTH": ("q", "IFCLENGTHMEASURE"), "Q_AREA": ("q", "IFCAREAMEASURE"),
    "Q_VOLUME": ("q", "IFCVOLUMEMEASURE"), "Q_COUNT": ("q", "IFCCOUNTMEASURE"),
    "Q_WEIGHT": ("q", "IFCMASSMEASURE"), "Q_TIME": ("q", "IFCTIMEMEASURE"),
    "Q_NUMBER": ("q", "IFCNUMERICMEASURE"),
}


# ---- minimálne čítanie STEP --------------------------------------------------
def statements(text):
    """#id → (TRIEDA, telo v zátvorke) pre každý príkaz dátovej časti."""
    data = text.split("DATA;", 1)[1]
    out, buf, in_str, i, n = {}, [], False, 0, len(data)
    start = 0
    while i < n:
        c = data[i]
        if in_str:
            if c == "'":
                if i + 1 < n and data[i + 1] == "'":
                    i += 1
                else:
                    in_str = False
        elif c == "'":
            in_str = True
        elif c == ";":
            stmt = data[start:i].strip()
            start = i + 1
            m = re.match(r"#(\d+)\s*=\s*([A-Z0-9_]+)\s*\((.*)\)\s*$", stmt, re.S)
            if m:
                out[int(m.group(1))] = (m.group(2), m.group(3))
        i += 1
    return out


def split_args(body):
    parts, depth, in_str, cur, i = [], 0, False, [], 0
    while i < len(body):
        c = body[i]
        if in_str:
            cur.append(c)
            if c == "'":
                if i + 1 < len(body) and body[i + 1] == "'":
                    cur.append("'")
                    i += 1
                else:
                    in_str = False
        elif c == "'":
            in_str = True
            cur.append(c)
        elif c == "(":
            depth += 1
            cur.append(c)
        elif c == ")":
            depth -= 1
            cur.append(c)
        elif c == "," and depth == 0:
            parts.append("".join(cur).strip())
            cur = []
        else:
            cur.append(c)
        i += 1
    parts.append("".join(cur).strip())
    return parts


def text(raw):
    raw = (raw or "").strip()
    if raw in ("$", "*", ""):
        return ""
    m = re.match(r"^[A-Z0-9_]+\((.*)\)$", raw, re.S)     # IFCLABEL('x')
    if m:
        raw = m.group(1).strip()
    if raw.startswith("'") and raw.endswith("'"):
        raw = raw[1:-1].replace("''", "'")
    raw = re.sub(r"\\X2\\([0-9A-F]+)\\X0\\",
                 lambda mm: "".join(chr(int(mm.group(1)[k:k + 4], 16)) for k in range(0, len(mm.group(1)), 4)), raw)
    return raw


def refs(raw):
    return [int(x) for x in re.findall(r"#(\d+)", raw or "")]


def enum_items(raw):
    raw = (raw or "").strip()
    if not raw.startswith("("):
        return []
    return [text(x) for x in split_args(raw[1:-1]) if x]


# ---- spracovanie jednej verzie ------------------------------------------------
def read_version(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        st = statements(f.read())
    enums = {}
    for sid, (t, body) in st.items():
        if t == "IFCPROPERTYENUMERATION":
            a = split_args(body)
            enums[sid] = (text(a[0]), enum_items(a[1]))
    sets = []
    for sid, (t, body) in st.items():
        if t != "IFCPROPERTYSETTEMPLATE":
            continue
        a = split_args(body)
        name, applicable = text(a[2]), text(a[5])
        props = []
        for pid in refs(a[6]):
            pt = st.get(pid)
            if not pt or pt[0] != "IFCSIMPLEPROPERTYTEMPLATE":
                continue                       # IfcComplexPropertyTemplate IDS nepodporuje
            p = split_args(pt[1])
            pname = text(p[2])
            ttype = p[4].strip(".")
            kind, qtype = KIND.get(ttype, ("s", None))
            dtype = (qtype or text(p[5]) or "").upper()
            if kind == "r":
                dtype = ""                     # referenčná hodnota (IfcPerson…) — nie je dátový typ
            en = None
            for eid in refs(p[7]):
                if eid in enums:
                    en = enums[eid]
            props.append((pname, dtype, kind, en))
        props.sort(key=lambda x: x[0].lower())
        sets.append((name, applicable, props))
    sets.sort(key=lambda x: x[0].lower())
    return sets


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", help="priečinok so súbormi Pset_*.ifc (inak sa stiahnu)")
    ap.add_argument("--out", default=OUT)
    args = ap.parse_args()

    tmp = args.src or os.path.join(tempfile.gettempdir(), "ifc-psd-templates-" + TAG)
    os.makedirs(tmp, exist_ok=True)
    data = {}
    for ver, fn in FILES.items():
        path = os.path.join(tmp, fn)
        if not os.path.exists(path):
            print("sťahujem", BASE + fn)
            req = urllib.request.Request(BASE + fn, headers={"User-Agent": "mini-ifc-tools"})
            with urllib.request.urlopen(req, timeout=120) as r, open(path, "wb") as f:
                f.write(r.read())
        data[ver] = read_version(path)
        print("%-12s %4d sád, %5d vlastností" % (ver, len(data[ver]), sum(len(s[2]) for s in data[ver])))

    # spoločné slovníky: dátové typy, výčty a celé záznamy sád
    types, enums, recs = [], [], []
    tix, eix, rix = {}, {}, {}

    def t_id(t):
        if t not in tix:
            tix[t] = len(types)
            types.append(t)
        return tix[t]

    def e_id(en):
        key = json.dumps(en, ensure_ascii=False)
        if key not in eix:
            eix[key] = len(enums)
            enums.append(en[0] + "=" + "|".join(en[1]))
        return eix[key]

    vers = {}
    for ver, sets in data.items():
        ids = []
        for name, applicable, props in sets:
            enc = []
            for pname, dtype, kind, en in props:
                item = pname + "~" + (format(t_id(dtype), "x") if dtype else "") + "~" + (kind if kind != "s" else "")
                if en:
                    item += "~" + format(e_id(en), "x")
                enc.append(item.rstrip("~"))
            rec = name + "|" + applicable.replace(" ", "") + "|" + ",".join(enc)
            if rec not in rix:
                rix[rec] = len(recs)
                recs.append(rec)
            ids.append(format(rix[rec], "x"))
        vers[ver] = " ".join(ids)

    def js_strings(items):
        return ",\n".join("    " + json.dumps(s, ensure_ascii=False) for s in items)

    counts = {v: len(s) for v, s in data.items()}
    js = HEAD % {
        "tag": TAG, "today": date.today().isoformat(),
        "c2": counts["IFC2X3"], "c4": counts["IFC4"], "c43": counts["IFC4X3_ADD2"],
    } + """
  var TYPES = %(types)s;
  var ENUMS = [
%(enums)s
  ];
  var RECS = [
%(recs)s
  ];
  var VERS = %(vers)s;
""" % {
        "types": json.dumps(types), "enums": js_strings(enums), "recs": js_strings(recs),
        "vers": json.dumps(vers, indent=4).replace("\n}", "\n  }").replace('\n    "', '\n    "'),
    } + TAIL
    with open(args.out, "w", encoding="utf-8") as f:
        f.write(js)
    print("zapísané:", os.path.relpath(args.out), "— %d záznamov, %d kB" % (len(recs), len(js.encode("utf-8")) // 1024))


HEAD = """/* ifc-psets.js — štandardné sady vlastností a veličín IFC (Pset_, Qto_) pre nástroj ids.
 *
 * GENEROVANÝ SÚBOR — neupravujte ručne. Zostavuje ho vendor/build-pset-registry.py
 * Zdroj: šablóny sád vlastností buildingSMART (IfcPropertySetTemplate) z IfcOpenShell
 *   %(tag)s, ifcopenshell/util/schema/Pset_IFC2X3.ifc, Pset_IFC4_ADD2.ifc, Pset_IFC4X3.ifc
 *   (stiahnuté %(today)s)
 * IFC2X3: %(c2)d sád · IFC4: %(c4)d sád · IFC4X3_ADD2: %(c43)d sád
 *
 * Formát:
 *   TYPES — slovník dátových typov (index šestnástkovo)
 *   ENUMS — PEnum_Nazov=HODNOTA|HODNOTA
 *   RECS  — Sada|ApplicableEntity|Vlastnost~typ~druh~vycet,…
 *           druh: (prázdny) jedna hodnota · e výčet · b rozsah · l zoznam · t tabuľka
 *                 · r odkaz (IDS ho nekontroluje) · q veličina
 *   VERS  — pre každú verziu IFC indexy záznamov RECS
 * Trieda v ApplicableEntity môže niesť preddefinovaný typ: IfcDoor/TURNSTILE.
 */
(function (root) {
  "use strict";
"""

TAIL = """
  var VER_KEY = { IFC2X3: "2x3", IFC4: "4", IFC4X3_ADD2: "4x3" };
  var cache = {};

  function build(ver) {
    if (cache[ver]) return cache[ver];
    var out = { sets: [], byName: new Map(), byLower: new Map(), byCls: new Map(), props: [] };
    (VERS[ver] || "").split(" ").forEach(function (ix) {
      if (!ix) return;
      var r = RECS[parseInt(ix, 16)], p = r.split("|");
      var set = { name: p[0], applicable: p[1], cls: [], props: [], ver: ver, qto: /^Qto_/.test(p[0]) };
      p[1].split(",").forEach(function (a) {
        if (!a) return;
        var k = a.split("/");
        var c = { cls: k[0].toUpperCase(), pt: (k[1] || "").toUpperCase() };
        set.cls.push(c);
        if (!out.byCls.has(c.cls)) out.byCls.set(c.cls, []);
        out.byCls.get(c.cls).push({ set: set, pt: c.pt });
      });
      (p[2] ? p[2].split(",") : []).forEach(function (q) {
        var f = q.split("~");
        var e = f[3] ? ENUMS[parseInt(f[3], 16)] : null;
        var prop = {
          name: f[0], pset: set.name, dataType: f[1] ? TYPES[parseInt(f[1], 16)] : "",
          kind: f[2] || "s", values: e ? e.slice(e.indexOf("=") + 1).split("|") : null
        };
        set.props.push(prop);
        out.props.push(prop);
      });
      out.sets.push(set);
      out.byName.set(set.name, set);
      out.byLower.set(set.name.toLowerCase(), set);
    });
    cache[ver] = out;
    return out;
  }

  // predkovia triedy vrátane nej samej podľa schémy (IFCAttrs), veľkými písmenami
  function lineage(cls, ver) {
    var out = [], cur = String(cls || "").toUpperCase(), seen = {}, A = root.IFCAttrs;
    while (cur && !seen[cur]) {
      seen[cur] = 1;
      out.push(cur);
      cur = A ? A.parentOf(VER_KEY[ver], cur) : null;
    }
    // IFC2X3: IfcAirTerminal a pod. sú v schéme len ako typ (IfcAirTerminalType)
    if (out.length === 1 && ver === "IFC2X3" && A && A.hasClass("2x3", out[0] + "TYPE")) out.push(out[0] + "TYPE");
    return out;
  }

  /* Sady, ktoré platia pre triedu v danej verzii. Sady viazané na preddefinovaný typ
     sa vrátia, len ak sa typ zhoduje — s loose:true vždy (pri kontrole, keď typ nie je známy). */
  function psetsFor(cls, predef, ver, loose) {
    var d = build(ver), pt = String(predef || "").toUpperCase(), out = [], seen = new Set();
    lineage(cls, ver).forEach(function (c) {
      (d.byCls.get(c) || []).forEach(function (e) {
        if (seen.has(e.set.name)) return;
        if (e.pt && e.pt !== pt && !loose) return;
        seen.add(e.set.name);
        out.push(e.set);
      });
    });
    return out;
  }

  function pset(name, ver) {
    var d = build(ver);
    return d.byName.get(name) || d.byLower.get(String(name || "").toLowerCase()) || null;
  }

  function prop(psetName, propName, ver) {
    var s = pset(psetName, ver);
    if (!s) return null;
    for (var i = 0; i < s.props.length; i++) if (s.props[i].name === propName) return s.props[i];
    return null;
  }

  root.IFCPsets = {
    VERSIONS: Object.keys(VERS),
    psetsFor: psetsFor,
    pset: pset,
    prop: prop,
    lineage: lineage,
    allPsets: function (ver) { return build(ver).sets; },
    allProps: function (ver) { return build(ver).props; },
    // URI v tvare bSDD (identifier.buildingsmart.org) — bSDD vedie IFC 4.3
    propUri: function (name, ver) {
      return ver === "IFC4X3_ADD2" ? "https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/prop/" + name : "";
    },
    docUrl: function (psetName, ver) {
      if (ver === "IFC4X3_ADD2" || !ver)
        return "https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/" + psetName + ".htm";
      if (ver === "IFC4")
        return "https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/link/" + psetName.toLowerCase() + ".htm";
      return "https://standards.buildingsmart.org/IFC/RELEASE/IFC2x3/TC1/HTML/psd/psd_index.htm";
    }
  };
})(typeof self !== "undefined" ? self : this);
"""

if __name__ == "__main__":
    main()
