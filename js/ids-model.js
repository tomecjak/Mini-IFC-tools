/* ids-model.js — čo obsahuje vzorový model IFC, aby editor IDS vedel ponúknuť
 * skutočné triedy, sady vlastností, klasifikácie a materiály.
 *
 * Číta textovú podobu IFC (STEP) cez IFCCode.indexFile a atribúty tried podľa
 * IFCAttrs. Nič nevykresľuje. Výsledok scan():
 *   schema, ver ("IFC2X3" | "IFC4" | "IFC4X3_ADD2" | ""), lengthUnit
 *   classes  Map TRIEDA → { n, pt: Map TYP → n, attrs: Map Atribút → Map hodnota → n }
 *   psets    Map Sada → { n, qto, cls: Map TRIEDA → n, props: Map Vlastnosť → { n, types: Map, vals: Map } }
 *   classif  Map Systém → { n, codes: Map kód → { n, name } }
 *   materials Map názov → n
 *
 * Hodnoty veličín (dĺžky, plochy…) sa neponúkajú — v modeli sú v jednotkách
 * projektu, IDS ich zapisuje v SI a návrh by bol zavádzajúci.
 */
(function (root) {
  "use strict";

  var C = function () { return root.IFCCode; };
  var MAX_VALS = 40;                       // rôznych ukážkových hodnôt na jednu vlastnosť / atribút
  var SAMPLE_ATTRS = ["Name", "Description", "ObjectType", "Tag", "LongName", "ElementType"];
  var QTY_TYPE = {
    IFCQUANTITYLENGTH: "IFCLENGTHMEASURE", IFCQUANTITYAREA: "IFCAREAMEASURE",
    IFCQUANTITYVOLUME: "IFCVOLUMEMEASURE", IFCQUANTITYCOUNT: "IFCCOUNTMEASURE",
    IFCQUANTITYWEIGHT: "IFCMASSMEASURE", IFCQUANTITYTIME: "IFCTIMEMEASURE",
    IFCQUANTITYNUMBER: "IFCNUMERICMEASURE"
  };
  // hodnoty týchto typov sa ako ukážky neponúkajú (jednotky projektu ≠ SI v IDS)
  var MEASURE_RE = /MEASURE$/;
  var COUNTLIKE = { IFCCOUNTMEASURE: 1, IFCPOSITIVEINTEGER: 1, IFCINTEGER: 1 };

  function verOf(schema) {
    var s = String(schema || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (/^IFC4X3/.test(s)) return "IFC4X3_ADD2";
    if (/^IFC4/.test(s)) return "IFC4";
    if (/^IFC2X3/.test(s)) return "IFC2X3";
    return "";
  }

  function bump(map, key, by) { map.set(key, (map.get(key) || 0) + (by || 1)); }
  function bumpVal(map, key) {
    if (key == null || key === "") return;
    if (map.has(key) || map.size < MAX_VALS) bump(map, key);
  }

  // hodnota argumentu STEP → číslo #ID, pole, text, číslo alebo null
  function norm(raw) {
    var t = String(raw == null ? "" : raw).trim();
    if (t === "" || t === "$" || t === "*") return null;
    if (/^#\d+$/.test(t)) return +t.slice(1);
    if (t[0] === "(") return (C().listItems(t) || []).map(norm);
    var v = C().classifyValue(t);
    if (v.kind === "text") return v.value;
    if (v.kind === "enum") return v.value;
    if (v.kind === "number") return +v.value;
    return null;
  }

  // typovaná hodnota IFCLABEL('x') → { dt, text } v zápise, aký očakáva IDS
  function typed(raw) {
    var v = C().classifyValue(String(raw || "").trim());
    if (!v.wrap) return null;
    var dt = v.wrap.toUpperCase(), text = v.value;
    if (v.kind === "enum") {
      if (dt === "IFCBOOLEAN" || dt === "IFCLOGICAL") text = v.value === "T" ? "true" : v.value === "F" ? "false" : v.value;
    }
    return { dt: dt, text: text == null ? "" : String(text) };
  }

  /* Prejde model. onProgress(text, podiel 0–1). Vracia Promise. */
  function scan(text, onProgress) {
    var A = root.IFCAttrs;
    return C().indexFile(text, function (p) { if (onProgress) onProgress("analyzujem štruktúru súboru…", p * 0.6); })
      .then(function (idx) {
        return new Promise(function (resolve) {
          var schema = idx.schema, ver = verOf(schema);
          var verKey = A ? A.versionOf(schema) : null;
          var out = {
            schema: schema, ver: ver, lengthUnit: idx.lengthUnit, entities: idx.entityCount,
            classes: new Map(), psets: new Map(), classif: new Map(), materials: new Map()
          };

          // ktoré triedy sú objekty (potomkovia IfcObjectDefinition) — podľa stromu schémy
          var isObj = new Map();
          function objectClass(t) {
            if (isObj.has(t)) return isObj.get(t);
            var ok = false;
            if (A && verKey && !/^IFCREL/.test(t)) {
              var cur = t, guard = 0;
              while (cur && guard++ < 40) {
                if (cur === "IFCOBJECTDEFINITION") { ok = true; break; }
                if (cur === "IFCPROPERTYDEFINITION") break;
                cur = A.parentOf(verKey, cur);
              }
            }
            isObj.set(t, ok);
            return ok;
          }
          var attrCache = new Map();
          function attrsOf(t) {
            if (!attrCache.has(t)) attrCache.set(t, A ? A.attrsFor(t, schema) : null);
            return attrCache.get(t);
          }

          var props = new Map();      // #ID vlastnosti / veličiny → { name, dt, vals[] }
          var sets = new Map();       // #ID sady → { name, qto, items[] }
          var relProps = [];          // [objekty[], #sada]
          var typeSets = [];          // [trieda typu, sady[]]
          var relClass = [];          // [#klasifikácia]
          var objType = new Map();    // #ID objektu → TRIEDA (len pre objekty)

          var types = idx.stmtTypes, ids = idx.stmtIds, n = types.length, i = 0;

          function args(k) { return C().splitArgs(idx.stmtBody(k)); }

          function step() {
            var t0 = Date.now();
            for (; i < n; i++) {
              if ((i & 1023) === 0 && Date.now() - t0 > 30) break;
              var t = types[i], id = ids[i];
              if (id < 0 || !t) continue;
              var a;
              if (t === "IFCPROPERTYSINGLEVALUE") {
                a = args(i);
                var tv = typed(a[2]);
                props.set(id, { name: norm(a[0]), dt: tv ? tv.dt : "", vals: tv ? [tv.text] : [] });
              } else if (t === "IFCPROPERTYENUMERATEDVALUE" || t === "IFCPROPERTYLISTVALUE") {
                a = args(i);
                var items = (C().listItems(a[2]) || []).map(typed).filter(Boolean);
                props.set(id, { name: norm(a[0]), dt: items[0] ? items[0].dt : "",
                                vals: items.map(function (x) { return x.text; }) });
              } else if (t === "IFCPROPERTYBOUNDEDVALUE") {
                a = args(i);
                var ub = typed(a[2]), lb = typed(a[3]);
                props.set(id, { name: norm(a[0]), dt: (ub || lb || {}).dt || "", vals: [] });
              } else if (t === "IFCPROPERTYTABLEVALUE" || t === "IFCPROPERTYREFERENCEVALUE" || t === "IFCCOMPLEXPROPERTY") {
                a = args(i);
                props.set(id, { name: norm(a[0]), dt: "", vals: [] });
              } else if (QTY_TYPE[t]) {
                a = args(i);
                var qv = a[3] != null ? String(a[3]).trim() : "";
                props.set(id, { name: norm(a[0]), dt: QTY_TYPE[t], vals: COUNTLIKE[QTY_TYPE[t]] && qv && qv !== "$" ? [qv] : [] });
              } else if (t === "IFCPROPERTYSET") {
                a = args(i);
                sets.set(id, { name: norm(a[2]), qto: false, items: norm(a[4]) || [] });
              } else if (t === "IFCELEMENTQUANTITY") {
                a = args(i);
                sets.set(id, { name: norm(a[2]), qto: true, items: norm(a[5]) || [] });
              } else if (t === "IFCRELDEFINESBYPROPERTIES") {
                a = args(i);
                relProps.push([norm(a[4]), norm(a[5])]);
              } else if (t === "IFCRELASSOCIATESCLASSIFICATION") {
                a = args(i);
                relClass.push([norm(a[4]), norm(a[5])]);
              } else if (t === "IFCMATERIAL") {
                a = args(i);
                bumpVal(out.materials, norm(a[0]));
                if (a[2] != null) bumpVal(out.materials, norm(a[2]));      // Category (IFC4+)
              } else if (t === "IFCMATERIALLAYERSET") {
                a = args(i); bumpVal(out.materials, norm(a[1]));
              } else if (t === "IFCMATERIALLAYER" || t === "IFCMATERIALLAYERWITHOFFSETS") {
                a = args(i); bumpVal(out.materials, norm(a[3])); bumpVal(out.materials, norm(a[5]));
              } else if (t === "IFCMATERIALPROFILESET" || t === "IFCMATERIALCONSTITUENTSET") {
                a = args(i); bumpVal(out.materials, norm(a[0]));
              } else if (t === "IFCMATERIALPROFILE" || t === "IFCMATERIALPROFILEWITHOFFSETS") {
                a = args(i); bumpVal(out.materials, norm(a[0])); bumpVal(out.materials, norm(a[5]));
              } else if (t === "IFCMATERIALCONSTITUENT") {
                a = args(i); bumpVal(out.materials, norm(a[0])); bumpVal(out.materials, norm(a[4]));
              } else if (objectClass(t)) {
                objType.set(id, t);
                var info = attrsOf(t);
                var rec = out.classes.get(t);
                if (!rec) { rec = { n: 0, pt: new Map(), attrs: new Map() }; out.classes.set(t, rec); }
                rec.n++;
                if (!info) continue;
                a = args(i);
                var pi = info.names.indexOf("PredefinedType");
                if (pi >= 0) {
                  var pt = norm(a[pi]);
                  if (pt === "USERDEFINED") {
                    var oi = info.names.indexOf("ObjectType"), ei = info.names.indexOf("ElementType");
                    var ud = norm(a[oi >= 0 ? oi : ei]);
                    if (ud) bumpVal(rec.pt, String(ud));
                  }
                  if (pt) bumpVal(rec.pt, String(pt));
                }
                SAMPLE_ATTRS.forEach(function (nm) {
                  var k = info.names.indexOf(nm);
                  if (k < 0) return;
                  var v = norm(a[k]);
                  if (typeof v !== "string" || !v) return;
                  if (!rec.attrs.has(nm)) rec.attrs.set(nm, new Map());
                  bumpVal(rec.attrs.get(nm), v);
                });
                var hs = info.names.indexOf("HasPropertySets");
                if (hs >= 0) { var l = norm(a[hs]); if (Array.isArray(l) && l.length) typeSets.push([t, l]); }
              }
            }
            if (onProgress) onProgress("zbieram vlastnosti a klasifikácie…", 0.6 + 0.35 * (i / n));
            if (i < n) { setTimeout(step, 0); return; }
            finish();
          }

          function addSet(setId, cls) {
            var s = sets.get(setId);
            if (!s || !s.name) return;
            var rec = out.psets.get(s.name);
            if (!rec) {
              rec = { n: 0, qto: s.qto, cls: new Map(), props: new Map(), _seen: new Set() };
              out.psets.set(s.name, rec);
            }
            rec.n++;
            if (cls) bump(rec.cls, cls);
            if (rec._seen.has(setId)) return;      // obsah jednej sady sa číta raz
            rec._seen.add(setId);
            (s.items || []).forEach(function (pid) {
              var p = props.get(pid);
              if (!p || !p.name) return;
              var pr = rec.props.get(p.name);
              if (!pr) { pr = { n: 0, types: new Map(), vals: new Map() }; rec.props.set(p.name, pr); }
              pr.n++;
              if (p.dt) bump(pr.types, p.dt);
              if (!p.dt || !MEASURE_RE.test(p.dt) || COUNTLIKE[p.dt]) p.vals.forEach(function (v) { bumpVal(pr.vals, v); });
            });
          }

          function finish() {
            relProps.forEach(function (r) {
              var objs = Array.isArray(r[0]) ? r[0] : [r[0]];
              // IFC4: RelatingPropertyDefinition môže byť aj množina sád
              var defs = Array.isArray(r[1]) ? r[1] : [r[1]];
              objs.forEach(function (o) { defs.forEach(function (d) { addSet(d, objType.get(o) || ""); }); });
            });
            typeSets.forEach(function (r) { r[1].forEach(function (sid) { addSet(sid, r[0]); }); });
            out.psets.forEach(function (rec) { delete rec._seen; });

            // klasifikácie — systém a kódy cez IFCAssoc (pozície atribútov podľa verzie)
            if (root.IFCAssoc) {
              var get = function (id) {
                var k = idx.byId.get(id);
                if (k == null) return null;
                var t = types[k], a = null;
                return {
                  type: t,
                  a: function (name) {
                    var p = root.IFCAssoc.pos(t, name);
                    if (p < 0) return null;
                    if (!a) a = args(k);
                    return norm(a[p]);
                  }
                };
              };
              var done = new Set();
              relClass.forEach(function (r) {
                var cid = r[1];
                var nObj = Array.isArray(r[0]) ? r[0].length : 1;
                var c = cid != null ? root.IFCAssoc.classification(get, cid) : null;
                if (!c) return;
                var sys = c.system || "(bez systému)";
                var rec = out.classif.get(sys);
                if (!rec) { rec = { n: 0, codes: new Map() }; out.classif.set(sys, rec); }
                rec.n += nObj;
                if (c.code) {
                  var cr = rec.codes.get(c.code);
                  if (!cr) { cr = { n: 0, name: c.name || "" }; rec.codes.set(c.code, cr); }
                  cr.n += nObj;
                }
                done.add(cid);
              });
              // systémy, ktoré v modeli sú, aj keď nie sú nikomu priradené
              types.forEach(function (t, k) {
                if (t !== "IFCCLASSIFICATION") return;
                var c = root.IFCAssoc.classification(get, ids[k]);
                if (c && c.system && !out.classif.has(c.system)) out.classif.set(c.system, { n: 0, codes: new Map() });
              });
            }
            if (onProgress) onProgress("hotovo", 1);
            resolve(out);
          }

          setTimeout(step, 0);
        });
      });
  }

  // zoradené dvojice [kľúč, počet] z mapy počtov
  function top(map, limit) {
    return Array.from(map.entries()).sort(function (a, b) { return b[1] - a[1] || (a[0] < b[0] ? -1 : 1); })
      .slice(0, limit || 1e9);
  }

  // najčastejší dátový typ vlastnosti
  function mainType(pr) { var t = top(pr.types, 1)[0]; return t ? t[0] : ""; }

  root.IDSModel = { scan: scan, top: top, mainType: mainType, verOf: verOf };
})(typeof self !== "undefined" ? self : this);
