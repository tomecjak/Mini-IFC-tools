/* ifc-assoc.js — materiál a klasifikácia priradené objektu IFC.
 *
 * Spoločné jadro pre prehliadač kódu (číta text STEP) aj 3D prehliadač (web-ifc).
 * Obidva podajú „čitateľa“ get(id) → { type: "IFCMATERIAL", a: function (meno) }
 * — a(meno) vráti hodnotu atribútu znormalizovanú: odkaz = číslo #ID, zoznam = pole,
 * text = reťazec, číslo = number, nezadané = null.
 *
 * Sleduje IfcRelAssociatesMaterial a IfcRelAssociatesClassification; väzby typového
 * objektu (IfcRelDefinesByType) si volajúci doplní sám a označí ich „z typu“.
 * Funguje pre IFC2x3, IFC4 aj IFC4.3 — pozície atribútov, ktoré sa medzi verziami
 * nemenia, sú v tabuľke ATTRS (pre čítanie z textu).
 */
(function (root) {
  "use strict";

  var REL = "GlobalId|OwnerHistory|Name|Description|RelatedObjects|";
  var ATTRS = {
    IFCRELASSOCIATESMATERIAL: REL + "RelatingMaterial",
    IFCRELASSOCIATESCLASSIFICATION: REL + "RelatingClassification",
    IFCRELDEFINESBYTYPE: REL + "RelatingType",
    IFCMATERIAL: "Name|Description|Category",
    IFCMATERIALLAYERSETUSAGE: "ForLayerSet|LayerSetDirection|DirectionSense|OffsetFromReferenceLine|ReferenceExtent",
    IFCMATERIALLAYERSET: "MaterialLayers|LayerSetName|Description",
    IFCMATERIALLAYER: "Material|LayerThickness|IsVentilated|Name|Description|Category|Priority",
    IFCMATERIALLAYERWITHOFFSETS: "Material|LayerThickness|IsVentilated|Name|Description|Category|Priority",
    IFCMATERIALPROFILESETUSAGE: "ForProfileSet|CardinalPoint|ReferenceExtent",
    IFCMATERIALPROFILESETUSAGETAPERING: "ForProfileSet|CardinalPoint|ReferenceExtent|ForProfileEndSet|CardinalEndPoint",
    IFCMATERIALPROFILESET: "Name|Description|MaterialProfiles|CompositeProfile",
    IFCMATERIALPROFILE: "Name|Description|Material|Profile|Priority|Category",
    IFCMATERIALPROFILEWITHOFFSETS: "Name|Description|Material|Profile|Priority|Category",
    IFCMATERIALCONSTITUENTSET: "Name|Description|MaterialConstituents",
    IFCMATERIALCONSTITUENT: "Name|Description|Material|Fraction|Category",
    IFCMATERIALLIST: "Materials",
    // IFC2x3: ItemReference na mieste Identification
    IFCCLASSIFICATIONREFERENCE: "Location|Identification|Name|ReferencedSource|Description|Sort",
    IFCCLASSIFICATION: "Source|Edition|EditionDate|Name|Description|Location|ReferenceTokens"
  };
  var POS = {};
  Object.keys(ATTRS).forEach(function (t) {
    POS[t] = {};
    ATTRS[t].split("|").forEach(function (n, i) { POS[t][n] = i; });
  });
  function pos(type, name) { var p = POS[type]; return p && p[name] != null ? p[name] : -1; }

  function str(x) { return x == null ? "" : typeof x === "number" ? String(+x.toFixed(6)) : String(x); }
  function has(list, id) { return Array.isArray(list) && list.indexOf(id) >= 0; }

  function matName(get, id) {
    var e = id != null ? get(id) : null;
    return e ? str(e.a("Name")) : "";
  }

  /* Materiál z RelatingMaterial → { id, type, name, rows: [{ id, type, name, value }], note } */
  function material(get, id) {
    var e = get(id); if (!e) return null;
    var t = e.type, out = { id: id, type: t, name: "", rows: [], note: "" };
    if (t === "IFCMATERIALLAYERSETUSAGE" || t === "IFCMATERIALPROFILESETUSAGE" || t === "IFCMATERIALPROFILESETUSAGETAPERING") {
      var set = e.a(t === "IFCMATERIALLAYERSETUSAGE" ? "ForLayerSet" : "ForProfileSet");
      var inner = set != null ? material(get, set) : null;
      if (!inner) return out;
      inner.via = { id: id, type: t };
      if (t === "IFCMATERIALLAYERSETUSAGE") {
        var dir = str(e.a("LayerSetDirection")), off = e.a("OffsetFromReferenceLine");
        var u = (dir ? "smer " + dir : "") + (off != null ? (dir ? " · " : "") + "odsadenie " + str(off) : "");
        inner.note = [inner.note, u].filter(Boolean).join(" · ");
      }
      return inner;
    }
    if (t === "IFCMATERIAL") {
      out.name = str(e.a("Name"));
      out.note = str(e.a("Category"));
    } else if (t === "IFCMATERIALLAYERSET") {
      out.name = str(e.a("LayerSetName"));
      var total = 0;
      (e.a("MaterialLayers") || []).forEach(function (lid) {
        var l = get(lid); if (!l) return;
        var mid = l.a("Material"), th = l.a("LayerThickness");
        if (typeof th === "number") total += th;
        out.rows.push({ id: mid != null ? mid : lid, type: mid != null ? "IFCMATERIAL" : l.type,
                        name: matName(get, mid) || str(l.a("Name")) || "(bez materiálu)",
                        value: th != null ? str(th) : "", layer: str(l.a("Name")) });
      });
      if (out.rows.length) out.note = "hrúbka spolu " + str(total);
    } else if (t === "IFCMATERIALPROFILESET") {
      out.name = str(e.a("Name"));
      (e.a("MaterialProfiles") || []).forEach(function (pid) {
        var p = get(pid); if (!p) return;
        var mid = p.a("Material"), pr = p.a("Profile"), pe = pr != null ? get(pr) : null;
        out.rows.push({ id: mid != null ? mid : pid, type: mid != null ? "IFCMATERIAL" : p.type,
                        name: matName(get, mid) || str(p.a("Name")) || "(bez materiálu)",
                        value: (str(p.a("Name")) || "") + (pe ? (p.a("Name") ? " · " : "") + pe.type.replace(/^IFC/, "Ifc") : "") });
      });
    } else if (t === "IFCMATERIALCONSTITUENTSET") {
      out.name = str(e.a("Name"));
      (e.a("MaterialConstituents") || []).forEach(function (cid) {
        var c = get(cid); if (!c) return;
        var mid = c.a("Material"), fr = c.a("Fraction"), cat = str(c.a("Category"));
        out.rows.push({ id: mid != null ? mid : cid, type: mid != null ? "IFCMATERIAL" : c.type,
                        name: (str(c.a("Name")) ? str(c.a("Name")) + " — " : "") + (matName(get, mid) || "(bez materiálu)"),
                        value: (fr != null ? str(+(fr * 100).toFixed(2)) + " %" : "") + (cat ? (fr != null ? " · " : "") + cat : "") });
      });
    } else if (t === "IFCMATERIALLIST") {
      (e.a("Materials") || []).forEach(function (mid) {
        out.rows.push({ id: mid, type: "IFCMATERIAL", name: matName(get, mid) || "(bez názvu)", value: "" });
      });
    } else {
      out.name = str(e.a("Name"));
    }
    return out;
  }

  /* Klasifikácia z RelatingClassification → { id, type, code, name, system, sysId, path } */
  function classification(get, id) {
    var e = get(id); if (!e) return null;
    if (e.type === "IFCCLASSIFICATION") {
      return { id: id, type: e.type, code: "", name: "", system: str(e.a("Name")), edition: str(e.a("Edition")), sysId: id, path: [] };
    }
    var out = { id: id, type: e.type, code: str(e.a("Identification")), name: str(e.a("Name")),
                system: "", edition: "", sysId: null, path: [] };
    if (e.type !== "IFCCLASSIFICATIONREFERENCE") return out;
    // ReferencedSource môže byť nadradená položka (strom klasifikácie) — až po systém
    var src = e.a("ReferencedSource"), seen = {};
    while (src != null && !seen[src]) {
      seen[src] = 1;
      var s = get(src); if (!s) break;
      if (s.type === "IFCCLASSIFICATION") {
        out.system = str(s.a("Name")); out.edition = str(s.a("Edition")); out.sysId = src; break;
      }
      out.path.unshift({ id: src, code: str(s.a("Identification")), name: str(s.a("Name")) });
      src = s.a("ReferencedSource");
    }
    return out;
  }

  /* Z väzieb, ktoré sa na objekt odkazujú, vyberie materiál, klasifikáciu a typ.
     relIds — #ID väzieb (stačí, ak medzi nimi sú tie správne; ostatné sa preskočia). */
  function describe(get, relIds, myId) {
    var res = { materials: [], classes: [], typeId: null };
    relIds.forEach(function (rid) {
      var r = get(rid); if (!r) return;
      if (!has(r.a("RelatedObjects"), myId)) return;
      if (r.type === "IFCRELASSOCIATESMATERIAL") {
        var mm = r.a("RelatingMaterial"), mat = mm != null ? material(get, mm) : null;
        if (mat) { mat.rel = rid; res.materials.push(mat); }
      } else if (r.type === "IFCRELASSOCIATESCLASSIFICATION") {
        var cc = r.a("RelatingClassification"), cl = cc != null ? classification(get, cc) : null;
        if (cl) { cl.rel = rid; res.classes.push(cl); }
      } else if (r.type === "IFCRELDEFINESBYTYPE") {
        var ty = r.a("RelatingType"); if (ty != null) res.typeId = ty;
      }
    });
    return res;
  }

  var REL_TYPES = ["IFCRELASSOCIATESMATERIAL", "IFCRELASSOCIATESCLASSIFICATION", "IFCRELDEFINESBYTYPE"];

  root.IFCAssoc = { describe: describe, material: material, classification: classification,
                    pos: pos, REL_TYPES: REL_TYPES };
})(typeof self !== "undefined" ? self : this);
