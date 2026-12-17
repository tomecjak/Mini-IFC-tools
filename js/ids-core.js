/* ids-core.js — jadro nástroja ids: súbor IDS 1.0 (Information Delivery Specification).
 *
 * Nič nevykresľuje. Poskytuje:
 *   1. parse()     — XML súboru IDS → objekt dokumentu (info + špecifikácie s fazetami),
 *   2. toXml()     — objekt dokumentu → XML podľa ids.xsd (buildingSMART, IDS 1.0),
 *   3. check()     — kontroly obsahu, ktoré XSD nezachytí (triedy a dátové typy podľa
 *                    verzie IFC, pravidlá používateľskej príručky a testovacích prípadov IDS),
 *   4. describe*() — čitateľný slovenský popis špecifikácie a fazety.
 *
 * Zdroj pravidiel: https://github.com/buildingSMART/IDS (vetva development) —
 * Schema/ids.xsd, Documentation/UserManual/*.md, ImplementersDocumentation/TestCases.
 *
 * Hodnota parametra fazety (idsValue) je null (nezadaná), {t:"s", v} (simpleValue)
 * alebo {t:"r", base, enumeration[], pattern[], minInclusive…maxLength, doc}
 * (xs:restriction). Obmedzenia sa dajú kombinovať, rozhranie ich ponúka po druhoch.
 *
 * Voliteľne používa registre IFCAttrs (triedy, atribúty, výčty), IDSTypes (dátové
 * typy IDS) a IFCPsets (štandardné sady vlastností pre IFC2X3, IFC4 a IFC4X3) —
 * bez nich sa príslušné kontroly vynechajú.
 */
(function (root) {
  "use strict";

  var NS = "http://standards.buildingsmart.org/IDS";
  var XS = "http://www.w3.org/2001/XMLSchema";
  var XSI = "http://www.w3.org/2001/XMLSchema-instance";
  var SCHEMA_LOC = "http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd";

  var VERSIONS = ["IFC2X3", "IFC4", "IFC4X3_ADD2"];
  var VER_KEY = { IFC2X3: "2x3", IFC4: "4", IFC4X3_ADD2: "4x3" };
  var VER_LABEL = { IFC2X3: "IFC2x3", IFC4: "IFC4", IFC4X3_ADD2: "IFC4.3" };

  // poradie fazet podľa ids.xsd (applicabilityType a requirementsType)
  var KINDS = ["entity", "partOf", "classification", "attribute", "property", "material"];
  var KIND_LABEL = {
    entity: "trieda", partOf: "súčasť", classification: "klasifikácia",
    attribute: "atribút", property: "vlastnosť", material: "materiál"
  };
  // label — do výberu, short — do vety („… cez agregáciu“)
  var RELATIONS = [
    { v: "", label: "ktorákoľvek väzba", short: "" },
    { v: "IFCRELAGGREGATES", label: "agregácia — časť celku", short: "cez agregáciu" },
    { v: "IFCRELASSIGNSTOGROUP", label: "priradenie do skupiny / systému", short: "priradením do skupiny" },
    { v: "IFCRELCONTAINEDINSPATIALSTRUCTURE", label: "umiestnenie v priestorovej štruktúre", short: "umiestnením v priestorovej štruktúre" },
    { v: "IFCRELNESTS", label: "vnorenie", short: "vnorením" },
    { v: "IFCRELVOIDSELEMENT IFCRELFILLSELEMENT", label: "výplň otvoru", short: "ako výplň otvoru" }
  ];
  /* IFC2X3 nemá pre mnohé prvky vlastnú triedu výskytu (IfcAirTerminal je tam
     IfcFlowTerminal s typom IfcAirTerminalType). IDS preto aj pre IFC2X3 dovoľuje
     názvy z IFC4 — zoznam podľa ImplementersDocumentation/ifc2x3-occurrence-type-
     mapping-table.md; trieda typu je vždy názov + TYPE. */
  var IFC2X3_MAPPED = ("FURNITURE SYSTEMFURNITUREELEMENT ACTUATOR ALARM CONTROLLER FLOWINSTRUMENT SENSOR " +
    "AIRTOAIRHEATRECOVERY BOILER CHILLER COIL CONDENSER COOLEDBEAM COOLINGTOWER ELECTRICGENERATOR " +
    "ELECTRICMOTOR EVAPORATIVECOOLER EVAPORATOR HEATEXCHANGER HUMIDIFIER MOTORCONNECTION SPACEHEATER " +
    "TRANSFORMER TUBEBUNDLE UNITARYEQUIPMENT AIRTERMINALBOX DAMPER ELECTRICTIMECONTROL FLOWMETER " +
    "PROTECTIVEDEVICE SWITCHINGDEVICE VALVE CABLECARRIERFITTING DUCTFITTING JUNCTIONBOX PIPEFITTING " +
    "COMPRESSOR FAN PUMP CABLECARRIERSEGMENT CABLESEGMENT DUCTSEGMENT PIPESEGMENT ELECTRICFLOWSTORAGEDEVICE " +
    "TANK AIRTERMINAL ELECTRICAPPLIANCE FIRESUPPRESSIONTERMINAL LAMP LIGHTFIXTURE OUTLET SANITARYTERMINAL " +
    "STACKTERMINAL WASTETERMINAL DUCTSILENCER FILTER VIBRATIONISOLATOR").split(" ").map(function (n) { return "IFC" + n; });

  var CARD = ["required", "optional", "prohibited"];
  var CARD_LABEL = { required: "povinná", optional: "voliteľná", prohibited: "zakázaná" };
  var BOUNDS = ["minInclusive", "minExclusive", "maxInclusive", "maxExclusive"];
  var LENGTHS = ["length", "minLength", "maxLength"];
  var RESTR_KEYS = ["enumeration", "pattern"].concat(BOUNDS, LENGTHS);

  var nextUid = 1;
  function uid(p) { return (p || "u") + (nextUid++).toString(36); }

  function today() {
    var d = new Date(), z = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate());
  }

  // ---------------------------------------------------------------------------
  // Konštruktory
  // ---------------------------------------------------------------------------
  function simple(v) { return { t: "s", v: v == null ? "" : String(v) }; }

  function restriction(base) {
    var r = { t: "r", base: base || "xs:string", enumeration: [], pattern: [], doc: "" };
    BOUNDS.concat(LENGTHS).forEach(function (k) { r[k] = ""; });
    return r;
  }

  function newDoc() {
    return {
      info: { title: "", copyright: "", version: "", description: "", author: "",
              date: today(), purpose: "", milestone: "" },
      specs: []
    };
  }

  function newSpec(name, versions) {
    return {
      uid: uid("s"), name: name || "", identifier: "", description: "", instructions: "",
      ifcVersion: (versions || ["IFC4"]).slice(),
      app: { min: "1", max: "unbounded", facets: [] },
      req: { description: "", facets: [] }
    };
  }

  function newFacet(kind, inReq) {
    var f = { uid: uid("f"), kind: kind };
    if (kind === "entity") { f.name = simple(""); f.predefinedType = null; }
    else if (kind === "partOf") { f.entity = { name: simple(""), predefinedType: null }; f.relation = ""; }
    else if (kind === "classification") { f.system = simple(""); f.value = null; f.uri = ""; }
    else if (kind === "attribute") { f.name = simple(""); f.value = null; }
    else if (kind === "property") { f.propertySet = simple(""); f.baseName = simple(""); f.value = null; f.dataType = ""; f.uri = ""; }
    else if (kind === "material") { f.value = null; f.uri = ""; }
    if (inReq) { f.cardinality = "required"; f.instructions = ""; }
    return f;
  }

  function clone(x) {
    var c = JSON.parse(JSON.stringify(x));
    (function fix(o) {
      if (!o || typeof o !== "object") return;
      if (o.uid) o.uid = uid(o.uid[0]);
      Object.keys(o).forEach(function (k) { fix(o[k]); });
    })(c);
    return c;
  }

  // ---------------------------------------------------------------------------
  // Čítanie XML
  // ---------------------------------------------------------------------------
  // miestny názov prvku bez predpony (ids:entity → entity, xs:restriction → restriction)
  function ln(el) { return String(el.localName || el.nodeName || "").replace(/^.*:/, ""); }
  function kids(el, name) {
    var out = [];
    if (!el) return out;
    for (var c = el.firstElementChild; c; c = c.nextElementSibling)
      if (!name || ln(c) === name) out.push(c);
    return out;
  }
  function kid(el, name) { return kids(el, name)[0] || null; }
  function attr(el, name) { var v = el && el.getAttribute(name); return v == null ? "" : v; }
  function text(el) { return el ? el.textContent.trim() : ""; }

  function readValue(el, notes, where) {
    if (!el) return null;
    var s = kid(el, "simpleValue");
    if (s) return simple(text(s));
    var r = kid(el, "restriction");
    if (!r) { notes.push(where + ": parameter nemá simpleValue ani xs:restriction."); return null; }
    var out = restriction(attr(r, "base") || "");
    kids(r).forEach(function (c) {
      var n = ln(c);
      if (n === "annotation") {
        out.doc = kids(c, "documentation").map(text).filter(Boolean).join("\n");
      } else if (n === "enumeration" || n === "pattern") {
        out[n].push(attr(c, "value"));
      } else if (RESTR_KEYS.indexOf(n) >= 0) {
        out[n] = attr(c, "value");
      } else {
        notes.push(where + ": obmedzenie xs:" + n + " nástroj nepozná, pri uložení sa vynechá.");
      }
    });
    return out;
  }

  function readFacet(el, inReq, notes, where) {
    var kind = ln(el);
    if (KINDS.indexOf(kind) < 0) {
      notes.push(where + ": neznámy prvok <" + kind + "> sa vynechá.");
      return null;
    }
    var f = newFacet(kind, inReq);
    var w = where + " · " + KIND_LABEL[kind];
    if (kind === "entity") {
      f.name = readValue(kid(el, "name"), notes, w);
      f.predefinedType = readValue(kid(el, "predefinedType"), notes, w);
    } else if (kind === "partOf") {
      var e = kid(el, "entity");
      f.entity = { name: readValue(kid(e, "name"), notes, w), predefinedType: readValue(kid(e, "predefinedType"), notes, w) };
      f.relation = attr(el, "relation");
    } else if (kind === "classification") {
      f.value = readValue(kid(el, "value"), notes, w);
      f.system = readValue(kid(el, "system"), notes, w);
      f.uri = attr(el, "uri");
    } else if (kind === "attribute") {
      f.name = readValue(kid(el, "name"), notes, w);
      f.value = readValue(kid(el, "value"), notes, w);
    } else if (kind === "property") {
      f.propertySet = readValue(kid(el, "propertySet"), notes, w);
      f.baseName = readValue(kid(el, "baseName"), notes, w);
      f.value = readValue(kid(el, "value"), notes, w);
      f.dataType = attr(el, "dataType");
      f.uri = attr(el, "uri");
    } else if (kind === "material") {
      f.value = readValue(kid(el, "value"), notes, w);
      f.uri = attr(el, "uri");
    }
    if (inReq) {
      f.cardinality = attr(el, "cardinality") || "required";
      f.instructions = attr(el, "instructions");
    }
    return f;
  }

  /* Text súboru → { doc, notes }. Vyhodí Error so slovenskou správou, ak nejde o IDS. */
  function parse(xmlText) {
    var dom;
    try { dom = new DOMParser().parseFromString(String(xmlText || ""), "application/xml"); }
    catch (e) { throw new Error("Súbor nie je platné XML."); }
    var err = dom.getElementsByTagName("parsererror")[0];
    if (err) {
      var msg = (err.textContent || "").replace(/\s+/g, " ").trim();
      throw new Error("Súbor nie je platné XML" + (msg ? ": " + msg.slice(0, 200) : "."));
    }
    var rootEl = dom.documentElement;
    if (!rootEl || ln(rootEl) !== "ids")
      throw new Error("Toto nie je súbor IDS — koreňový prvok je <" + (rootEl ? ln(rootEl) : "?") + ">, očakáva sa <ids>.");

    var notes = [];
    var nsOk = rootEl.namespaceURI === NS || Array.prototype.some.call(rootEl.attributes || [], function (a) {
      return /^xmlns(:|$)/.test(a.name) && a.value === NS;
    });
    if (!nsOk)
      notes.push("Koreňový prvok nemá menný priestor " + NS + " — pri uložení sa doplní.");

    var doc = newDoc();
    doc.info.date = "";
    var info = kid(rootEl, "info");
    if (info) Object.keys(doc.info).forEach(function (k) { doc.info[k] = text(kid(info, k)); });
    else notes.push("Chýba časť <info>.");

    var specsEl = kid(rootEl, "specifications");
    kids(specsEl, "specification").forEach(function (sEl, i) {
      var s = newSpec(attr(sEl, "name"), []);
      var where = "Špecifikácia " + (i + 1) + (s.name ? " („" + s.name + "“)" : "");
      s.identifier = attr(sEl, "identifier");
      s.description = attr(sEl, "description");
      s.instructions = attr(sEl, "instructions");
      s.ifcVersion = attr(sEl, "ifcVersion").split(/\s+/).filter(Boolean);
      var a = kid(sEl, "applicability");
      if (a) {
        s.app.min = attr(a, "minOccurs") || "1";
        s.app.max = attr(a, "maxOccurs") || "1";
        kids(a).forEach(function (fEl) {
          var f = readFacet(fEl, false, notes, where + " · použiteľnosť");
          if (f) s.app.facets.push(f);
        });
      } else notes.push(where + ": chýba <applicability>.");
      var r = kid(sEl, "requirements");
      if (r) {
        s.req.description = attr(r, "description");
        kids(r).forEach(function (fEl) {
          var f = readFacet(fEl, true, notes, where + " · požiadavky");
          if (f) s.req.facets.push(f);
        });
      }
      doc.specs.push(s);
    });
    return { doc: doc, notes: notes };
  }

  // ---------------------------------------------------------------------------
  // Zápis XML
  // ---------------------------------------------------------------------------
  function xe(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c];
    }).replace(/\r?\n/g, "&#10;");
  }
  function xt(s) {
    return String(s == null ? "" : s).replace(/[&<>]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c];
    });
  }

  function attrs(list) {
    return list.filter(function (p) { return p[1] != null && p[1] !== ""; })
      .map(function (p) { return " " + p[0] + "=\"" + xe(p[1]) + "\""; }).join("");
  }

  function writeValue(out, ind, tag, v) {
    if (!v) return;
    if (v.t === "s") {
      out.push(ind + "<" + tag + ">");
      out.push(ind + "  <simpleValue>" + xt(v.v) + "</simpleValue>");
      out.push(ind + "</" + tag + ">");
      return;
    }
    out.push(ind + "<" + tag + ">");
    out.push(ind + "  <xs:restriction base=\"" + xe(v.base || "xs:string") + "\">");
    var i2 = ind + "    ";
    if (v.doc) out.push(i2 + "<xs:annotation><xs:documentation>" + xt(v.doc) + "</xs:documentation></xs:annotation>");
    (v.enumeration || []).forEach(function (x) { out.push(i2 + "<xs:enumeration value=\"" + xe(x) + "\"/>"); });
    (v.pattern || []).forEach(function (x) { out.push(i2 + "<xs:pattern value=\"" + xe(x) + "\"/>"); });
    BOUNDS.concat(LENGTHS).forEach(function (k) {
      if (v[k] !== "" && v[k] != null) out.push(i2 + "<xs:" + k + " value=\"" + xe(v[k]) + "\"/>");
    });
    out.push(ind + "  </xs:restriction>");
    out.push(ind + "</" + tag + ">");
  }

  function writeFacet(out, ind, f, inReq) {
    var at = [];
    if (f.kind === "partOf") at.push(["relation", f.relation]);
    if (f.kind === "property") at.push(["dataType", f.dataType]);
    if (inReq && (f.kind === "classification" || f.kind === "property" || f.kind === "material")) at.push(["uri", f.uri]);
    if (inReq && f.kind !== "entity") at.push(["cardinality", f.cardinality || "required"]);
    if (inReq) at.push(["instructions", f.instructions]);
    out.push(ind + "<" + f.kind + attrs(at) + ">");
    var i2 = ind + "  ";
    if (f.kind === "entity") {
      writeValue(out, i2, "name", f.name);
      writeValue(out, i2, "predefinedType", f.predefinedType);
    } else if (f.kind === "partOf") {
      out.push(i2 + "<entity>");
      writeValue(out, i2 + "  ", "name", f.entity.name);
      writeValue(out, i2 + "  ", "predefinedType", f.entity.predefinedType);
      out.push(i2 + "</entity>");
    } else if (f.kind === "classification") {
      writeValue(out, i2, "value", f.value);
      writeValue(out, i2, "system", f.system);
    } else if (f.kind === "attribute") {
      writeValue(out, i2, "name", f.name);
      writeValue(out, i2, "value", f.value);
    } else if (f.kind === "property") {
      writeValue(out, i2, "propertySet", f.propertySet);
      writeValue(out, i2, "baseName", f.baseName);
      writeValue(out, i2, "value", f.value);
    } else if (f.kind === "material") {
      writeValue(out, i2, "value", f.value);
    }
    if (out[out.length - 1] === ind + "<" + f.kind + attrs(at) + ">") {
      out[out.length - 1] = ind + "<" + f.kind + attrs(at) + "/>";
    } else out.push(ind + "</" + f.kind + ">");
  }

  /* Fazety použiteľnosti v poradí, ktoré predpisuje ids.xsd (entity, partOf, classification,
     attribute, property, material); v rámci druhu zostáva poradie používateľa.
     Požiadavky sú v XSD opakovaná postupnosť — smú ísť v ľubovoľnom poradí, ostávajú. */
  function ordered(facets) {
    return facets.slice().sort(function (a, b) {
      return KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || facets.indexOf(a) - facets.indexOf(b);
    });
  }

  function toXml(doc) {
    var out = ['<?xml version="1.0" encoding="UTF-8"?>'];
    out.push('<ids xmlns="' + NS + '" xmlns:xs="' + XS + '" xmlns:xsi="' + XSI + '" xsi:schemaLocation="' + SCHEMA_LOC + '">');
    out.push("  <info>");
    ["title", "copyright", "version", "description", "author", "date", "purpose", "milestone"].forEach(function (k) {
      var v = doc.info[k];
      if (k === "title" || (v != null && v !== "")) out.push("    <" + k + ">" + xt(v || "") + "</" + k + ">");
    });
    out.push("  </info>");
    out.push("  <specifications>");
    doc.specs.forEach(function (s) {
      out.push("    <specification" + attrs([
        ["name", s.name], ["ifcVersion", s.ifcVersion.join(" ")], ["identifier", s.identifier],
        ["description", s.description], ["instructions", s.instructions]
      ]) + ">");
      var appAt = attrs([["minOccurs", s.app.min], ["maxOccurs", s.app.max]]);
      if (!s.app.facets.length) out.push("      <applicability" + appAt + "/>");
      else {
        out.push("      <applicability" + appAt + ">");
        ordered(s.app.facets).forEach(function (f) { writeFacet(out, "        ", f, false); });
        out.push("      </applicability>");
      }
      if (s.req.facets.length || s.req.description) {
        var rAt = attrs([["description", s.req.description]]);
        if (!s.req.facets.length) out.push("      <requirements" + rAt + "/>");
        else {
          out.push("      <requirements" + rAt + ">");
          s.req.facets.forEach(function (f) { writeFacet(out, "        ", f, true); });
          out.push("      </requirements>");
        }
      }
      out.push("    </specification>");
    });
    out.push("  </specifications>");
    out.push("</ids>");
    return out.join("\n") + "\n";
  }

  // ---------------------------------------------------------------------------
  // Pomôcky k hodnotám
  // ---------------------------------------------------------------------------
  function isEmpty(v) {
    if (!v) return true;
    if (v.t === "s") return v.v === "";
    return !v.enumeration.length && !v.pattern.length &&
           BOUNDS.concat(LENGTHS).every(function (k) { return v[k] === "" || v[k] == null; });
  }

  /* Druh hodnoty pre rozhranie: none | simple | enum | pattern | bounds | length | mixed */
  function valueMode(v) {
    if (!v) return "none";
    if (v.t === "s") return "simple";
    var has = {
      enum: v.enumeration.length > 0, pattern: v.pattern.length > 0,
      bounds: BOUNDS.some(function (k) { return v[k] !== ""; }),
      length: LENGTHS.some(function (k) { return v[k] !== ""; })
    };
    var on = Object.keys(has).filter(function (k) { return has[k]; });
    if (on.length > 1) return "mixed";
    return on[0] || "enum";
  }

  // jednoduché hodnoty z parametra (simpleValue alebo zoznam enumeration)
  function plainValues(v) {
    if (!v) return [];
    if (v.t === "s") return v.v !== "" ? [v.v] : [];
    if (valueMode(v) === "enum") return v.enumeration.slice();
    return [];
  }

  function q(s) { return "„" + s + "“"; }
  function num(s) { return String(s).replace(".", ","); }

  function describeValue(v) {
    if (!v) return "";
    if (v.t === "s") return q(v.v);
    var parts = [];
    if (v.enumeration.length === 1) parts.push(q(v.enumeration[0]));
    else if (v.enumeration.length) parts.push("jedna z " + v.enumeration.map(q).join(", "));
    if (v.pattern.length) parts.push("podľa vzoru " + v.pattern.map(q).join(" alebo "));
    var b = [];
    if (v.minInclusive !== "") b.push("≥ " + num(v.minInclusive));
    if (v.minExclusive !== "") b.push("> " + num(v.minExclusive));
    if (v.maxInclusive !== "") b.push("≤ " + num(v.maxInclusive));
    if (v.maxExclusive !== "") b.push("< " + num(v.maxExclusive));
    if (b.length) parts.push(b.join(" a "));
    if (v.length !== "") parts.push("s dĺžkou presne " + v.length + " zn.");
    var l = [];
    if (v.minLength !== "") l.push("najmenej " + v.minLength);
    if (v.maxLength !== "") l.push("najviac " + v.maxLength);
    if (l.length) parts.push("s dĺžkou " + l.join(" a ") + " zn.");
    return parts.join(", ") || "(prázdne obmedzenie)";
  }

  function relLabel(r) {
    for (var i = 0; i < RELATIONS.length; i++) if (RELATIONS[i].v === r) return RELATIONS[i].short;
    return r;
  }

  // ---------------------------------------------------------------------------
  // Čitateľný popis
  // ---------------------------------------------------------------------------
  function entityText(name, pt) {
    var s = isEmpty(name) ? "(trieda nezadaná)" : (name.t === "s" ? name.v : describeValue(name));
    if (!isEmpty(pt)) s += " s preddefinovaným typom " + describeValue(pt);
    return s;
  }

  function facetText(f) {
    var v = f.value && !isEmpty(f.value) ? describeValue(f.value) : "";
    switch (f.kind) {
      case "entity": return "trieda " + entityText(f.name, f.predefinedType);
      case "partOf":
        return "súčasť " + entityText(f.entity.name, f.entity.predefinedType) +
               (f.relation ? " " + relLabel(f.relation) : "");
      case "classification":
        return "klasifikácia " + (isEmpty(f.system) ? "(systém nezadaný)" : describeValue(f.system)) +
               (v ? " s kódom " + v : "");
      case "attribute":
        return "atribút " + (isEmpty(f.name) ? "(nezadaný)" : describeValue(f.name)) + (v ? " = " + v : "");
      case "property":
        return "vlastnosť " + (isEmpty(f.propertySet) ? "?" : describeValue(f.propertySet)) + " / " +
               (isEmpty(f.baseName) ? "?" : describeValue(f.baseName)) +
               (f.dataType ? " (" + f.dataType + ")" : "") + (v ? " = " + v : "");
      case "material": return "materiál" + (v ? " " + v : "");
    }
    return f.kind;
  }

  // podmienka použiteľnosti — „objekty triedy IFCWALL, ktoré majú …“
  function appClause(f) {
    var v = f.value && !isEmpty(f.value) ? describeValue(f.value) : "";
    switch (f.kind) {
      case "entity": return null;
      case "partOf": return "sú súčasťou " + entityText(f.entity.name, f.entity.predefinedType) +
                            (f.relation ? " " + relLabel(f.relation) : "");
      case "classification":
        return "sú klasifikované v systéme " + (isEmpty(f.system) ? "?" : describeValue(f.system)) + (v ? " kódom " + v : "");
      case "attribute":
        return "majú atribút " + (isEmpty(f.name) ? "?" : describeValue(f.name)) + (v ? " = " + v : " vyplnený");
      case "property":
        return "majú vlastnosť " + (isEmpty(f.propertySet) ? "?" : describeValue(f.propertySet)) + " / " +
               (isEmpty(f.baseName) ? "?" : describeValue(f.baseName)) + (v ? " = " + v : " vyplnenú");
      case "material": return "majú materiál" + (v ? " " + v : "");
    }
    return "";
  }

  function describeApplicability(spec) {
    var ent = null, rest = [];
    spec.app.facets.forEach(function (f) {
      if (f.kind === "entity" && !ent) ent = f; else rest.push(appClause(f));
    });
    var head = ent ? "objekty triedy " + entityText(ent.name, ent.predefinedType) : "všetky objekty";
    if (!spec.app.facets.length) return "nič — použiteľnosť nemá žiadnu podmienku";
    return head + (rest.length ? ", ktoré " + rest.join(" a ") : "");
  }

  function describeRequirement(f) {
    var v = f.value && !isEmpty(f.value) ? describeValue(f.value) : "";
    var c = f.cardinality || "required";
    var what;
    switch (f.kind) {
      case "entity":
        return "musí byť triedy " + entityText(f.name, f.predefinedType);
      case "partOf":
        what = entityText(f.entity.name, f.entity.predefinedType) + (f.relation ? " " + relLabel(f.relation) : "");
        return c === "prohibited" ? "nesmie byť súčasťou " + what : "musí byť súčasťou " + what;
      case "classification":
        what = "klasifikáciu v systéme " + (isEmpty(f.system) ? "?" : describeValue(f.system));
        if (c === "prohibited") return "nesmie mať " + what + (v ? " s kódom " + v : "");
        if (c === "optional") return "ak má " + what + (v ? ", kód musí byť " + v : ", je v poriadku");
        return "musí mať " + what + (v ? " s kódom " + v : "");
      case "attribute":
        what = "atribút " + (isEmpty(f.name) ? "?" : describeValue(f.name));
        if (c === "prohibited") return v ? what + " nesmie mať hodnotu " + v : "nesmie mať vyplnený " + what;
        if (c === "optional") return "ak má vyplnený " + what + ", musí byť " + (v || "ľubovoľný");
        return "musí mať vyplnený " + what + (v ? " s hodnotou " + v : "");
      case "property":
        what = "vlastnosť " + (isEmpty(f.propertySet) ? "?" : describeValue(f.propertySet)) + " / " +
               (isEmpty(f.baseName) ? "?" : describeValue(f.baseName));
        var dt = f.dataType ? " typu " + f.dataType : "";
        if (c === "prohibited") return "nesmie mať " + what;
        if (c === "optional") return "ak má " + what + ", musí byť" + (dt || "") + (v ? " s hodnotou " + v : "");
        return "musí mať " + what + dt + (v ? " s hodnotou " + v : "");
      case "material":
        if (c === "prohibited") return "nesmie mať materiál" + (v ? " " + v : "");
        if (c === "optional") return "ak má materiál, musí to byť " + (v || "ľubovoľný");
        return "musí mať materiál" + (v ? " " + v : "");
    }
    return facetText(f);
  }

  function appCard(spec) {
    var a = spec.app;
    if (a.min === "1" && a.max === "unbounded") return "required";
    if (a.min === "0" && a.max === "unbounded") return "optional";
    if (a.min === "0" && a.max === "0") return "prohibited";
    return "custom";
  }
  function setAppCard(spec, c) {
    if (c === "required") { spec.app.min = "1"; spec.app.max = "unbounded"; }
    else if (c === "optional") { spec.app.min = "0"; spec.app.max = "unbounded"; }
    else if (c === "prohibited") { spec.app.min = "0"; spec.app.max = "0"; }
  }

  function describeSpec(spec) {
    var c = appCard(spec);
    var lead = {
      required: "V modeli musí byť aspoň jeden objekt, na ktorý sa špecifikácia vzťahuje.",
      optional: "Objekty, na ktoré sa vzťahuje, v modeli byť nemusia.",
      prohibited: "Takéto objekty sa v modeli nesmú vyskytovať.",
      custom: "Počet výskytov: " + spec.app.min + " až " + (spec.app.max === "unbounded" ? "∞" : spec.app.max) + "."
    }[c];
    return {
      applies: describeApplicability(spec),
      lead: lead,
      requires: spec.req.facets.map(describeRequirement)
    };
  }

  // ---------------------------------------------------------------------------
  // Kontroly
  // ---------------------------------------------------------------------------
  var A = function () { return root.IFCAttrs; };
  var T = function () { return root.IDSTypes; };
  var P = function () { return root.IFCPsets; };

  function xsdRegex(p) {
    // XSD vzor platí vždy pre celý text; ^ a $ sú v ňom obyčajné znaky
    try { return new RegExp("^(?:" + p.replace(/\\i/g, "[A-Za-z_:]").replace(/\\c/g, "[-.0-9A-Za-z_:]") + ")$", "u"); }
    catch (e) { return null; }
  }

  function classIn(ver, name) {
    var a = A();
    return !a || a.hasClass(VER_KEY[ver], name) || (ver === "IFC2X3" && IFC2X3_MAPPED.indexOf(name) >= 0);
  }

  // triedy, ktoré IDS pre danú verziu pozná (vrátane mapovaných názvov pri IFC2X3)
  function classesFor(ver) {
    var a = A();
    if (!a) return [];
    var list = a.classes(VER_KEY[ver]);
    if (ver === "IFC2X3") list = list.concat(IFC2X3_MAPPED.filter(function (c) { return list.indexOf(c) < 0; })).sort();
    return list;
  }

  // dátový typ atribútu triedy → základný typ xs: alebo null (odkaz, zoznam, výber)
  function attrInfo(cls, attrName, versions) {
    var a = A();
    if (!a || !cls) return null;
    var found = false, kind = null, enumName = null, missing = [];
    versions.forEach(function (v) {
      var key = VER_KEY[v];
      var info = a.hasClass(key, cls) ? a.attrsFor(cls, v) : null;
      if (!info) return;
      var i = info.names.indexOf(attrName);
      if (i < 0) { missing.push(v); return; }
      found = true;
      var k = a.kindInfo(info.kinds[i]);
      if (k) { kind = k.kind; if (k.enumName) enumName = k.enumName; }
    });
    return { found: found, missing: missing, kind: kind, enumName: enumName };
  }
  var KIND_BASE = { text: "xs:string", enum: "xs:string", number: "xs:double", int: "xs:integer",
                    bool: "xs:boolean", logical: "xs:boolean" };

  function predefValues(cls, versions) {
    var a = A();
    if (!a || !cls) return null;
    var out = null;
    versions.forEach(function (v) {
      var c = cls;
      // mapovaná trieda IFC2X3 berie preddefinovaný typ z triedy typu
      if (v === "IFC2X3" && !a.hasClass("2x3", c) && IFC2X3_MAPPED.indexOf(c) >= 0) c = c + "TYPE";
      var info = a.hasClass(VER_KEY[v], c) ? a.attrsFor(c, v) : null;
      if (!info) return;
      var i = info.names.indexOf("PredefinedType");
      if (i < 0) return;
      var k = a.kindInfo(info.kinds[i]);
      var vals = k && k.enumName ? a.enumValues(k.enumName, v) : null;
      if (vals) { out = out || []; vals.forEach(function (x) { if (out.indexOf(x) < 0) out.push(x); }); }
    });
    return out;
  }

  // trieda z fazety entity v použiteľnosti, ak je zadaná jednoznačne
  function appClass(spec) {
    for (var i = 0; i < spec.app.facets.length; i++) {
      var f = spec.app.facets[i];
      if (f.kind === "entity" && f.name && f.name.t === "s" && f.name.v) {
        return { cls: f.name.v.toUpperCase(),
                 pt: f.predefinedType && f.predefinedType.t === "s" ? f.predefinedType.v : "" };
      }
    }
    return null;
  }

  function check(doc) {
    var out = [];
    function add(lv, s, part, f, field, msg) { out.push({ lv: lv, s: s, part: part, f: f, field: field, msg: msg }); }

    // ---- info
    var inf = doc.info;
    if (!inf.title.trim()) add("warn", -1, "info", -1, "title", "IDS nemá názov (title) — prvok je povinný, prázdny je síce platný, ale nič nehovorí.");
    if (inf.author && !/^[^@]+@[^.]+\..+$/.test(inf.author))
      add("err", -1, "info", -1, "author", "Autor musí byť e-mailová adresa (napr. meno@firma.sk).");
    if (inf.date && (!/^\d{4}-\d{2}-\d{2}$/.test(inf.date) || isNaN(Date.parse(inf.date))))
      add("err", -1, "info", -1, "date", "Dátum musí byť v tvare RRRR-MM-DD.");
    if (!doc.specs.length) add("err", -1, "info", -1, "", "IDS musí mať aspoň jednu špecifikáciu.");

    var ids = {};
    doc.specs.forEach(function (s, si) {
      function sAdd(lv, part, fi, field, msg) { add(lv, si, part, fi, field, msg); }
      var vers = s.ifcVersion.filter(function (v) { return VERSIONS.indexOf(v) >= 0; });
      if (!s.name.trim()) sAdd("err", "spec", -1, "name", "Špecifikácia musí mať názov.");
      if (!s.ifcVersion.length) sAdd("err", "spec", -1, "ifcVersion", "Vyberte aspoň jednu verziu IFC.");
      s.ifcVersion.forEach(function (v) {
        if (VERSIONS.indexOf(v) < 0)
          sAdd("err", "spec", -1, "ifcVersion", "Verzia " + v + " nie je v IDS 1.0 povolená — len IFC2X3, IFC4 a IFC4X3_ADD2.");
      });
      if (s.identifier) {
        if (ids[s.identifier]) sAdd("warn", "spec", -1, "identifier", "Identifikátor „" + s.identifier + "“ má aj iná špecifikácia.");
        ids[s.identifier] = 1;
      }

      var card = appCard(s);
      if (!s.app.facets.length)
        sAdd("err", "app", -1, "", "Použiteľnosť nemá žiadnu podmienku — špecifikácia by sa nevzťahovala na žiadny objekt.");
      else if (!s.app.facets.some(function (f) { return f.kind === "entity"; }))
        sAdd("info", "app", -1, "", "Odporúča sa uviesť v použiteľnosti triedu (fazeta trieda) — kontrola je potom rýchlejšia a jednoznačnejšia.");
      if (s.app.facets.filter(function (f) { return f.kind === "entity"; }).length > 1)
        sAdd("err", "app", -1, "", "Použiteľnosť smie mať najviac jednu fazetu triedy.");
      if (card === "prohibited" && s.req.facets.length)
        sAdd("err", "req", -1, "", "Zakázaná špecifikácia nesmie mať požiadavky — pri kontrole by sa ignorovali a IDS je neplatné.");
      if (card === "optional" && !s.req.facets.length)
        sAdd("warn", "req", -1, "", "Voliteľná špecifikácia bez požiadaviek nič nekontroluje.");
      if (card === "custom")
        sAdd("info", "app", -1, "", "Neštandardný počet výskytov (minOccurs " + s.app.min + ", maxOccurs " + s.app.max + ").");

      var ac = appClass(s);
      ["app", "req"].forEach(function (part) {
        var list = part === "app" ? s.app.facets : s.req.facets;
        list.forEach(function (f, fi) {
          checkFacet(f, part === "req", vers, ac, function (lv, field, msg) { sAdd(lv, part, fi, field, msg); });
        });
      });
      // rovnaká požiadavka dvakrát
      var seen = {};
      s.req.facets.forEach(function (f, fi) {
        var key = facetText(f);
        if (seen[key]) sAdd("warn", "req", fi, "", "Rovnakú požiadavku obsahuje špecifikácia viackrát.");
        seen[key] = 1;
      });
    });
    return out;
  }

  function checkValue(v, base, label, add, field, opts) {
    opts = opts || {};
    if (!v) return;
    var Ty = T();
    if (v.t === "s") {
      if (v.v === "") { if (!opts.optional) add("err", field, label + ": hodnota je prázdna."); return; }
      lexical(v.v, base, label, add, field);
      return;
    }
    if (!v.base) { add("err", field, label + ": obmedzenie nemá uvedený základný typ (base)."); return; }
    if (Ty && Ty.BASES.indexOf(v.base) < 0) add("err", field, label + ": neznámy základný typ " + v.base + ".");
    if (base && v.base !== base)
      add("err", field, label + ": obmedzenie má base " + v.base + ", pre tento údaj musí byť " + base + ".");
    // povolené uzly vnútri xs:restriction podľa základného typu (DataTypes.md)
    var allowed = Ty ? Ty.facetsFor(v.base) : [];
    if (allowed.length) RESTR_KEYS.forEach(function (k) {
      var used = k === "enumeration" || k === "pattern" ? v[k].length > 0 : v[k] !== "";
      if (used && allowed.indexOf(k) < 0)
        add("err", field, label + ": xs:" + k + " nie je pri základnom type " + v.base + " povolené.");
    });
    if (isEmpty(v)) add("err", field, label + ": obmedzenie je prázdne — doplňte hodnoty alebo ho odstráňte.");
    v.enumeration.forEach(function (x) { lexical(x, v.base, label, add, field); });
    v.pattern.forEach(function (p) {
      if (!xsdRegex(p)) add("err", field, label + ": vzor „" + p + "“ nie je platný regulárny výraz.");
      else if (/^\^|[^\\]\$$/.test(p))
        add("warn", field, label + ": v XSD vzore sú ^ a $ obyčajné znaky — vzor sa aj bez nich porovnáva s celým textom.");
      if (v.base && v.base !== "xs:string")
        add("warn", field, label + ": vzor (pattern) sa uplatní len na text — pri číslach a iných typoch kontrola vždy zlyhá.");
    });
    BOUNDS.forEach(function (k) {
      if (v[k] !== "" && isNaN(+v[k]) && v.base !== "xs:date" && v.base !== "xs:dateTime" && v.base !== "xs:time" && v.base !== "xs:duration")
        add("err", field, label + ": hranica " + v[k] + " nie je číslo (desatinná bodka, bez medzier).");
    });
    var lo = v.minInclusive !== "" ? +v.minInclusive : v.minExclusive !== "" ? +v.minExclusive : null;
    var hi = v.maxInclusive !== "" ? +v.maxInclusive : v.maxExclusive !== "" ? +v.maxExclusive : null;
    if (lo != null && hi != null && !isNaN(lo) && !isNaN(hi) && lo > hi)
      add("err", field, label + ": dolná hranica je väčšia ako horná.");
    if (v.minInclusive !== "" && v.minExclusive !== "") add("warn", field, label + ": zadané sú obe dolné hranice (≥ aj >).");
    if (v.maxInclusive !== "" && v.maxExclusive !== "") add("warn", field, label + ": zadané sú obe horné hranice (≤ aj <).");
    LENGTHS.forEach(function (k) {
      if (v[k] !== "" && !/^\d+$/.test(v[k])) add("err", field, label + ": dĺžka musí byť celé nezáporné číslo.");
    });
  }

  function lexical(x, base, label, add, field) {
    if (!base || !T()) return;
    if (base === "xs:boolean" && /^(TRUE|FALSE|True|False)$/.test(x)) {
      add("err", field, label + ": logická hodnota sa v IDS píše malými písmenami — " + x.toLowerCase() + ".");
      return;
    }
    if (base === "xs:integer" && /^[-+]?\d+\.\d*$/.test(x)) {
      add("err", field, label + ": celé číslo nesmie mať desatinnú časť („" + x + "“).");
      return;
    }
    if ((base === "xs:double" || base === "xs:integer") && /,/.test(x)) {
      add("err", field, label + ": v čísle " + x + " použite desatinnú bodku, nie čiarku.");
      return;
    }
    if (!T().lexical(base, x)) add("err", field, label + ": „" + x + "“ nie je platná hodnota typu " + base + ".");
  }

  function upperCheck(v, label, add, field) {
    plainValues(v).forEach(function (x) {
      if (x !== x.toUpperCase())
        add("err", field, label + " sa v IDS píše veľkými písmenami — " + x.toUpperCase() + " (nie " + x + ").");
    });
  }

  function classCheck(v, vers, label, add, field) {
    if (!v || isEmpty(v) || !A()) return;
    var mode = valueMode(v);
    if (mode === "simple" || mode === "enum") {
      plainValues(v).forEach(function (x) {
        var X = x.toUpperCase();
        var bad = vers.filter(function (ver) { return !classIn(ver, X); });
        if (!bad.length) return;
        var good = VERSIONS.filter(function (ver) { return classIn(ver, X); });
        if (!good.length) add("err", field, label + ": trieda " + X + " v schéme IFC neexistuje.");
        else add("err", field, label + ": trieda " + X + " nie je v " + bad.map(function (b) { return VER_LABEL[b]; }).join(", ") +
                 " (je v " + good.map(function (g) { return VER_LABEL[g]; }).join(", ") + ").");
      });
    } else if (mode === "pattern") {
      v.pattern.forEach(function (p) {
        var re = xsdRegex(p);
        if (!re) return;
        var any = vers.some(function (ver) { return classesFor(ver).some(function (c) { return re.test(c); }); });
        if (!any) add("warn", field, label + ": vzoru „" + p + "“ nezodpovedá žiadna trieda IFC (triedy sú veľkými písmenami).");
      });
    }
  }

  function checkEntityPair(name, pt, vers, add, prefix, fieldName, fieldPt) {
    var label = prefix || "Trieda";
    if (isEmpty(name)) { add("err", fieldName, label + " nie je zadaná."); return; }
    upperCheck(name, label, add, fieldName);
    checkValue(name, "xs:string", label, add, fieldName);
    classCheck(name, vers, label, add, fieldName);
    if (!pt || isEmpty(pt)) return;
    checkValue(pt, "xs:string", "Preddefinovaný typ", add, fieldPt);
    if (name.t !== "s") return;
    var vals = predefValues(name.v.toUpperCase(), vers);
    plainValues(pt).forEach(function (x) {
      if (x === "USERDEFINED")
        add("info", fieldPt, "USERDEFINED vyhovie každému objektu s vlastným typom. Konkrétny vlastný typ sa zadáva priamo názvom — porovná sa s ObjectType / ElementType.");
      else if (x === "NOTDEFINED")
        add("info", fieldPt, "NOTDEFINED znamená, že typ nie je určený — nezvyčajná požiadavka.");
      else if (vals && vals.indexOf(x) < 0)
        add("info", fieldPt, "„" + x + "“ nie je v zozname preddefinovaných typov triedy " + name.v.toUpperCase() +
            " — porovná sa ako používateľský typ (ObjectType / ElementType pri USERDEFINED).");
      else if (!vals && vers.indexOf("IFC2X3") >= 0)
        add("info", fieldPt, "Trieda v IFC2x3 nemá atribút PredefinedType — typ sa hľadá v ObjectType alebo v type objektu.");
    });
  }

  function checkFacet(f, inReq, vers, ac, add) {
    var Ty = T(), Ps = P();
    if (inReq && f.cardinality && CARD.indexOf(f.cardinality) < 0)
      add("err", "cardinality", "Neznáma kardinalita „" + f.cardinality + "“.");

    if (f.kind === "entity") {
      checkEntityPair(f.name, f.predefinedType, vers, add, "Trieda", "name", "predefinedType");
      if (inReq && ac && f.name && !isEmpty(f.name)) {
        var ok, m = valueMode(f.name);
        if (m === "simple" || m === "enum") ok = plainValues(f.name).some(function (x) { return x.toUpperCase() === ac.cls; });
        else if (m === "pattern") ok = f.name.pattern.some(function (p) { var re = xsdRegex(p); return !re || re.test(ac.cls); });
        else ok = true;
        if (!ok) add("warn", "name", "Požadovaná trieda nezahŕňa triedu z použiteľnosti (" + ac.cls + ") — kontrola zlyhá pre každý objekt.");
      }
      return;
    }

    if (f.kind === "partOf") {
      checkEntityPair(f.entity.name, f.entity.predefinedType, vers, add, "Nadradená trieda", "entity", "entityPt");
      if (f.relation && RELATIONS.every(function (r) { return r.v !== f.relation; }))
        add("err", "relation", "Väzba „" + f.relation + "“ nie je v IDS 1.0 povolená.");
      if (inReq && f.cardinality === "optional")
        add("err", "cardinality", "Fazeta súčasti môže byť len povinná alebo zakázaná.");
      return;
    }

    if (f.kind === "classification") {
      if (isEmpty(f.system)) add("err", "system", "Systém klasifikácie je povinný (napr. Uniclass 2015, CCI).");
      else checkValue(f.system, "xs:string", "Systém", add, "system");
      checkValue(f.value, "xs:string", "Kód", add, "value", { optional: true });
      return;
    }

    if (f.kind === "material") {
      checkValue(f.value, "xs:string", "Materiál", add, "value", { optional: true });
      return;
    }

    if (f.kind === "attribute") {
      if (isEmpty(f.name)) { add("err", "name", "Názov atribútu nie je zadaný."); return; }
      checkValue(f.name, "xs:string", "Názov atribútu", add, "name");
      var base = null;
      if (f.name.t === "s") {
        var n = f.name.v;
        if (/^[a-z]/.test(n)) add("warn", "name", "Atribúty IFC začínajú veľkým písmenom (napr. Name, Description) — " + n + " sa nenájde.");
        if (ac && A()) {
          var ai = attrInfo(ac.cls, n, vers);
          if (ai && !ai.found && !ai.missing.length) { /* trieda v žiadnej verzii */ }
          else if (ai && !ai.found)
            add("err", "name", "Trieda " + ac.cls + " nemá atribút " + n + " — kontrola vždy zlyhá (odvodené a inverzné atribúty sa kontrolovať nedajú).");
          else if (ai && ai.missing.length)
            add("warn", "name", "Atribút " + n + " nie je v " + ai.missing.map(function (m) { return VER_LABEL[m]; }).join(", ") + ".");
          if (ai && ai.found) {
            if ((!ai.kind || ai.kind === "list") && f.value && !isEmpty(f.value))
              add("err", "value", "Atribút " + n + " je odkaz, zoznam alebo výber — jeho hodnotu IDS porovnať nevie, kontrola vždy zlyhá. Ponechajte hodnotu prázdnu (len „vyplnený“).");
            base = ai.kind ? KIND_BASE[ai.kind] || null : null;
            if (ai.enumName && f.value && A()) {
              var ev = [];
              vers.forEach(function (v) { (A().enumValues(ai.enumName, v) || []).forEach(function (x) { if (ev.indexOf(x) < 0) ev.push(x); }); });
              plainValues(f.value).forEach(function (x) {
                if (ev.length && ev.indexOf(x) < 0) add("warn", "value", "„" + x + "“ nie je hodnota výčtu " + ai.enumName + ".");
              });
            }
          }
        }
      }
      checkValue(f.value, base, "Hodnota", add, "value", { optional: true });
      if (inReq && f.cardinality === "optional" && isEmpty(f.value))
        add("warn", "cardinality", "Voliteľný atribút bez hodnoty nič nekontroluje — zadajte hodnotu alebo zmeňte kardinalitu.");
      return;
    }

    if (f.kind === "property") {
      if (isEmpty(f.propertySet)) add("err", "propertySet", "Názov sady vlastností (propertySet) je povinný.");
      else checkValue(f.propertySet, "xs:string", "Sada", add, "propertySet");
      if (isEmpty(f.baseName)) add("err", "baseName", "Názov vlastnosti (baseName) je povinný.");
      else checkValue(f.baseName, "xs:string", "Vlastnosť", add, "baseName");

      var dt = f.dataType, tinfo = dt && Ty ? Ty.get(dt) : null;
      var hasVal = f.value && !isEmpty(f.value);
      var c = inReq ? f.cardinality : "required";
      if (dt && !/^[A-Z]+$/.test(dt)) add("err", "dataType", "Dátový typ sa píše veľkými písmenami bez medzier (napr. IFCLABEL).");
      else if (dt && Ty && !tinfo) add("err", "dataType", "Dátový typ " + dt + " IDS nepozná.");
      else if (tinfo) {
        var bad = vers.filter(function (v) { return !Ty.inVersion(dt, v); });
        if (bad.length) add("err", "dataType", "Dátový typ " + dt + " nie je v " + bad.map(function (b) { return VER_LABEL[b]; }).join(", ") + ".");
        if (!tinfo.base) add("warn", "dataType", "Hodnotu typu " + dt + " IDS porovnať nevie.");
      }
      if (hasVal && !dt) add("err", "dataType", "Ak je zadaná hodnota, musí byť zadaný aj dátový typ.");
      if (inReq && c === "prohibited" && (dt || hasVal))
        add("err", "cardinality", "Zakázaná vlastnosť nesmie mať dátový typ ani hodnotu — zakážte celú vlastnosť, alebo hodnoty obmedzte cez povinnú / voliteľnú.");
      if (inReq && c === "optional" && !dt && !hasVal)
        add("warn", "cardinality", "Voliteľná vlastnosť bez dátového typu a hodnoty nič nekontroluje.");
      checkValue(f.value, tinfo ? tinfo.base : null, "Hodnota", add, "value", { optional: true });
      if (tinfo && tinfo.base === "xs:boolean" && f.value && f.value.t === "r" && f.value.enumeration.length)
        add("info", "value", "Výber z logických hodnôt nemá zmysel — zadajte presnú hodnotu true alebo false.");

      // porovnanie so štandardnými sadami (šablóny buildingSMART pre každú verziu IFC)
      if (Ps && f.propertySet && f.propertySet.t === "s" && /^(Pset|Qto)_/.test(f.propertySet.v)) {
        var psName = f.propertySet.v;
        var verLbl = function (list) { return list.map(function (x) { return VER_LABEL[x]; }).join(", "); };
        var inV = vers.filter(function (v) { return Ps.pset(psName, v); });
        if (!inV.length) {
          add("warn", "propertySet", "Sada " + psName + " nie je štandardná sada " + verLbl(vers) +
              ". Predpony Pset_ a Qto_ sú vyhradené pre štandardné sady — vlastná sada potrebuje iný názov." +
              (/^Qto_/.test(psName) && vers.indexOf("IFC2X3") >= 0 ? " IFC2x3 štandardné sady veličín nemá." : ""));
        } else {
          var ps = Ps.pset(psName, inV[inV.length - 1]);
          if (inV.length < vers.length)
            add("warn", "propertySet", "Sada " + ps.name + " nie je v " + verLbl(vers.filter(function (v) { return inV.indexOf(v) < 0; })) + ".");
          if (ps.name !== psName) add("err", "propertySet", "Názvy sú citlivé na veľkosť písmen — štandardná sada sa volá " + ps.name + ".");
          if (f.baseName && f.baseName.t === "s" && f.baseName.v) {
            var pn = f.baseName.v, p = null, missP = [];
            inV.forEach(function (v) { var x = Ps.prop(ps.name, pn, v); if (x) p = p || x; else missP.push(v); });
            if (!p) {
              var alt = ps.props.filter(function (x) { return x.name.toLowerCase() === pn.toLowerCase(); })[0];
              if (alt) add("err", "baseName", "Názvy sú citlivé na veľkosť písmen — vlastnosť sa volá " + alt.name + ".");
              else add("warn", "baseName", "Štandardná sada " + ps.name + " vlastnosť " + pn + " nemá.");
            } else {
              if (missP.length) add("warn", "baseName", "Vlastnosť " + pn + " v sade " + ps.name + " nie je v " + verLbl(missP) + ".");
              if (p.kind === "r")
                add("warn", "baseName", "Vlastnosť " + pn + " je odkaz na objekt (IfcPropertyReferenceValue) — IDS ju kontrolovať nevie.");
              else if (dt && p.dataType && p.dataType !== dt)
                add("warn", "dataType", "Štandard uvádza pre " + ps.name + "." + p.name + " dátový typ " + p.dataType + ".");
              if (p.values && f.value) plainValues(f.value).forEach(function (x) {
                if (p.values.indexOf(x) < 0)
                  add("warn", "value", "„" + x + "“ nie je medzi povolenými hodnotami (" + p.values.slice(0, 8).join(", ") + (p.values.length > 8 ? "…" : "") + ").");
              });
            }
          }
          // patrí sada k triede z použiteľnosti? (len ak triedu schéma pozná)
          if (ac && ac.cls && A() && inV.some(function (v) { return A().hasClass(VER_KEY[v], ac.cls); })) {
            var applies = inV.some(function (v) {
              return Ps.psetsFor(ac.cls, ac.pt, v, true).some(function (x) { return x.name === ps.name; });
            });
            if (!applies)
              add("info", "propertySet", "Podľa štandardu sa sada " + ps.name + " k triede " + ac.cls + " nepriraďuje (platí pre " +
                  ps.applicable.replace(/,/g, ", ") + ").");
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  root.IDSCore = {
    NS: NS, VERSIONS: VERSIONS, VER_KEY: VER_KEY, VER_LABEL: VER_LABEL,
    KINDS: KINDS, KIND_LABEL: KIND_LABEL, RELATIONS: RELATIONS, CARD: CARD, CARD_LABEL: CARD_LABEL,
    BOUNDS: BOUNDS, LENGTHS: LENGTHS,
    newDoc: newDoc, newSpec: newSpec, newFacet: newFacet, simple: simple, restriction: restriction, clone: clone,
    parse: parse, toXml: toXml, check: check,
    isEmpty: isEmpty, valueMode: valueMode, plainValues: plainValues, xsdRegex: xsdRegex,
    describeValue: describeValue, describeSpec: describeSpec, describeRequirement: describeRequirement,
    describeApplicability: describeApplicability, facetText: facetText, appClause: appClause,
    appCard: appCard, setAppCard: setAppCard, classesFor: classesFor, classIn: classIn, appClass: appClass, predefValues: predefValues, attrInfo: attrInfo,
    relLabel: relLabel, today: today
  };
})(typeof self !== "undefined" ? self : this);
