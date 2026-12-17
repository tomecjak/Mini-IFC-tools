/* ids.js — nástroj ids: prehliadanie a tvorba súborov IDS (Information Delivery
 * Specification, buildingSMART IDS 1.0).
 *
 * Tri pohľady na jeden dokument:
 *   prehľad — čitateľný popis všetkých špecifikácií s vyhľadávaním,
 *   úpravy  — editor informácií o IDS, špecifikácií a ich fazet (použiteľnosť
 *             a požiadavky) s našepkávaním a priebežnou kontrolou,
 *   XML     — výsledný zápis, ktorý sa stiahne ako .ids.
 *
 * Našepkávanie: triedy, atribúty a preddefinované typy zo schémy IFC (IFCAttrs),
 * štandardné sady vlastností zo šablón buildingSMART pre IFC2x3, IFC4 a IFC4.3 (IFCPsets) a — ak je nahratý —
 * zo vzorového modelu IFC (IDSModel). Čítanie, zápis a kontroly sú v js/ids-core.js.
 *
 * Rozpracovaný dokument sa priebežne ukladá do localStorage prehliadača, aby sa
 * po obnovení stránky neprišlo o prácu. Nikam sa neodosiela.
 */
(function () {
  "use strict";

  var C = window.IDSCore;
  if (!C) return;
  var $ = function (id) { return document.getElementById(id); };
  var LS_KEY = "mini-ifc.ids.draft";
  var MODE_KEY = "mini-ifc.ids.mode";

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c];
    });
  }
  function kB(n) { return n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + " kB" : (n / 1048576).toFixed(1).replace(".", ",") + " MB"; }
  function plural(n, a, b, c) { return n === 1 ? a : n >= 2 && n <= 4 ? b : c; }
  function fmt(n) { return Number(n).toLocaleString("sk-SK"); }

  // malý tvorca prvkov: h("div", {class, text, onclick…}, [deti])
  function h(tag, props, kids) {
    var el = document.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k === "html") el.innerHTML = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else if (k === "checked" || k === "disabled" || k === "selected" || k === "hidden" || k === "open") el[k] = !!v;
      else el.setAttribute(k, v === true ? "" : v);
    });
    (kids || []).forEach(function (c) {
      if (c == null || c === false) return;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return el;
  }

  var UPLOAD_ICON = '<svg class="drop__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 16V4m0 0L7 9m5-5l5 5"/><path d="M4 17v2a1 1 0 001 1h14a1 1 0 001-1v-2"/></svg>';
  var IDS_ICON = '<svg class="drop__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M7 3h7l5 5v12a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1z"/><path d="M14 3v5h5"/><path d="M9 13l2 2 4-4"/></svg>';

  // ---------------------------------------------------------------------------
  // Stav
  // ---------------------------------------------------------------------------
  var st = {
    doc: null,            // dokument IDS (IDSCore)
    name: "",             // názov súboru, z ktorého sa čítalo (alebo prázdny pri novom)
    dirty: false,
    notes: [],            // poznámky z čítania súboru
    issues: [],           // výsledok IDSCore.check
    sel: "info",          // "info" alebo uid špecifikácie
    mode: loadMode(),     // read | edit | xml
    q: "",
    openErr: "",
    model: null, modelName: "", modelSize: 0, modelBusy: "", modelPct: 0, modelErr: ""
  };

  function loadMode() {
    try { var m = localStorage.getItem(MODE_KEY); return m === "edit" || m === "xml" ? m : "read"; }
    catch (e) { return "read"; }
  }

  // ---------------------------------------------------------------------------
  // Rozpracovaný dokument v prehliadači
  // ---------------------------------------------------------------------------
  var draftTimer = 0;
  function saveDraftSoon() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 500);
  }
  function saveDraft() {
    if (!st.doc) return;
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({
        xml: C.toXml(st.doc), name: st.name, dirty: st.dirty, at: Date.now(),
        title: st.doc.info.title, specs: st.doc.specs.length
      }));
    } catch (e) { /* plné úložisko — bez zálohy */ }
  }
  function readDraft() {
    try { var d = JSON.parse(localStorage.getItem(LS_KEY) || "null"); return d && d.xml ? d : null; }
    catch (e) { return null; }
  }
  function dropDraft() { try { localStorage.removeItem(LS_KEY); } catch (e) { /* nič */ } }

  // ---------------------------------------------------------------------------
  // Otvorenie a založenie dokumentu
  // ---------------------------------------------------------------------------
  function openDoc(doc, name, notes, dirty) {
    st.doc = doc; st.name = name || ""; st.notes = notes || []; st.dirty = !!dirty;
    st.sel = doc.specs[0] ? doc.specs[0].uid : "info";
    st.q = ""; st.openErr = "";
    if ($("idQ")) $("idQ").value = "";
    st.issues = C.check(doc);
    saveDraft();
    render();
    window.scrollTo(0, 0);
  }

  function handleIdsFile(file) {
    if (!file) return;
    if (st.dirty && st.doc && !confirm("Rozpracované IDS má neuložené zmeny. Otvoriť napriek tomu iný súbor?")) return;
    var r = new FileReader();
    r.onload = function () {
      try {
        var res = C.parse(String(r.result).replace(/^﻿/, ""));
        openDoc(res.doc, file.name, res.notes, false);
      } catch (e) {
        st.openErr = file.name + ": " + e.message;
        if (st.doc) alert(st.openErr); else renderStart();
      }
    };
    r.onerror = function () { st.openErr = "Súbor sa nepodarilo prečítať."; renderStart(); };
    r.readAsText(file);
  }

  function newEmpty() {
    var d = C.newDoc();
    d.info.title = "Nové IDS";
    var s = C.newSpec("Špecifikácia 1", ["IFC4", "IFC4X3_ADD2"]);
    s.app.facets.push(C.newFacet("entity", false));
    d.specs.push(s);
    openDoc(d, "", [], true);
    setMode("edit");
  }

  // vzorový dokument — ukážka všetkých druhov podmienok a kardinalít
  function newTemplate() {
    var d = C.newDoc(), V = ["IFC4", "IFC4X3_ADD2"];
    d.info.title = "Vzor — požiadavky na model budovy";
    d.info.version = "1.0";
    d.info.purpose = "Odovzdanie modelu na koordináciu";
    d.info.milestone = "DSP";
    d.info.description = "Ukážkové požiadavky. Upravte ich podľa zmluvy alebo BEP projektu.";

    function ent(cls, pt) {
      var f = C.newFacet("entity", false); f.name = C.simple(cls);
      if (pt) f.predefinedType = C.simple(pt);
      return f;
    }
    function prop(ps, pn, dt, val, inReq) {
      var f = C.newFacet("property", inReq); f.propertySet = C.simple(ps); f.baseName = C.simple(pn); f.dataType = dt || "";
      if (val) f.value = val;
      var P2 = window.IFCPsets;
      if (inReq && P2 && V.indexOf("IFC4X3_ADD2") >= 0 && P2.prop(ps, pn, "IFC4X3_ADD2")) f.uri = P2.propUri(pn, "IFC4X3_ADD2");
      return f;
    }

    var s1 = C.newSpec("Steny — požiarna odolnosť a nosnosť", V);
    s1.identifier = "S-01";
    s1.description = "Údaje potrebné na posúdenie požiarnej bezpečnosti a statiky.";
    s1.app.facets.push(ent("IFCWALL"));
    s1.req.facets.push(prop("Pset_WallCommon", "LoadBearing", "IFCBOOLEAN", null, true));
    var fr = prop("Pset_WallCommon", "FireRating", "IFCLABEL", null, true);
    fr.instructions = "Požiarna odolnosť podľa PBS, napr. REI 60.";
    s1.req.facets.push(fr);
    var m1 = C.newFacet("material", true); s1.req.facets.push(m1);
    d.specs.push(s1);

    var s2 = C.newSpec("Vonkajšie steny — tepelná priepustnosť", V);
    s2.identifier = "S-02";
    s2.app.facets.push(ent("IFCWALL"));
    s2.app.facets.push(prop("Pset_WallCommon", "IsExternal", "IFCBOOLEAN", C.simple("true"), false));
    var u = C.restriction("xs:double"); u.minExclusive = "0"; u.maxInclusive = "0.22";
    s2.req.facets.push(prop("Pset_WallCommon", "ThermalTransmittance", "IFCTHERMALTRANSMITTANCEMEASURE", u, true));
    d.specs.push(s2);

    var s3 = C.newSpec("Podlažia — pomenovanie", V);
    s3.identifier = "P-01";
    s3.app.facets.push(ent("IFCBUILDINGSTOREY"));
    var an = C.newFacet("attribute", true); an.name = C.simple("Name");
    var pat = C.restriction("xs:string"); pat.pattern = ["(PP|NP)[0-9]{2}"];
    an.value = pat; an.instructions = "Podzemné podlažia PP01, PP02…, nadzemné NP01, NP02…";
    s3.req.facets.push(an);
    d.specs.push(s3);

    var s4 = C.newSpec("Miestnosti — číslo a podlahová plocha", V);
    s4.identifier = "M-01";
    s4.app.facets.push(ent("IFCSPACE"));
    var sn = C.newFacet("attribute", true); sn.name = C.simple("Name"); s4.req.facets.push(sn);
    var ar = C.restriction("xs:double"); ar.minExclusive = "0";
    s4.req.facets.push(prop("Qto_SpaceBaseQuantities", "NetFloorArea", "IFCAREAMEASURE", ar, true));
    var po = C.newFacet("partOf", true); po.entity.name = C.simple("IFCBUILDINGSTOREY");
    po.relation = "IFCRELAGGREGATES"; s4.req.facets.push(po);
    d.specs.push(s4);

    var s5 = C.newSpec("Bez zástupných objektov", V);
    s5.identifier = "Q-01";
    s5.description = "Všetky prvky musia byť modelované správnou triedou IFC.";
    s5.app.facets.push(ent("IFCBUILDINGELEMENTPROXY"));
    C.setAppCard(s5, "prohibited");
    d.specs.push(s5);

    openDoc(d, "", [], true);
  }

  function resumeDraft() {
    var d = readDraft();
    if (!d) return;
    try {
      var res = C.parse(d.xml);
      openDoc(res.doc, d.name, [], d.dirty);
    } catch (e) { dropDraft(); renderStart(); }
  }

  // ---------------------------------------------------------------------------
  // Vzorový model IFC
  // ---------------------------------------------------------------------------
  /* Vzorový model je spoločný model všetkých nástrojov (js/ifc-session.js):
     súbor vybraný tu (fromUser) sa po prečítaní načíta aj v kóde, 3D a validácii. */
  function userModelFile(file) { handleModelFile(file, true); }
  function handleModelFile(file, fromUser) {
    if (!file) return;
    if (!window.IDSModel || !window.IFCCode) return;
    st.model = null; st.modelFile = file; st.modelName = file.name; st.modelSize = file.size;
    st.modelErr = ""; st.modelBusy = "čítam súbor…"; st.modelPct = 0;
    renderModelBits();
    var r = new FileReader();
    r.onprogress = function (e) {
      if (e.lengthComputable) { st.modelPct = e.loaded / e.total * 0.15; renderModelBits(); }
    };
    r.onload = function () {
      var text = String(r.result);
      if (!/ISO-10303-21/.test(text.slice(0, 2000))) {
        st.modelBusy = ""; st.modelErr = "Toto nie je súbor IFC (STEP) — chýba hlavička ISO-10303-21.";
        renderModelBits(); return;
      }
      window.IDSModel.scan(text, function (msg, p) {
        st.modelBusy = msg; st.modelPct = 0.15 + p * 0.85; renderModelBitsSoon();
      }).then(function (m) {
        if (st.modelName !== file.name) return;
        st.model = m; st.modelBusy = "";
        renderModelBits();
        if (fromUser && window.IFCSession) IFCSession.offer(file, "ids");
        if (st.doc && st.mode === "edit") renderPane();
      }).catch(function (e) {
        st.modelBusy = ""; st.modelErr = e && e.message ? e.message : "Model sa nepodarilo spracovať.";
        renderModelBits();
      });
    };
    r.onerror = function () { st.modelBusy = ""; st.modelErr = "Súbor sa nepodarilo prečítať."; renderModelBits(); };
    r.readAsText(file);
  }
  var modelRaf = 0;
  function renderModelBitsSoon() {
    if (modelRaf) return;
    modelRaf = requestAnimationFrame(function () { modelRaf = 0; renderModelBits(); });
  }
  function dropModel() {
    st.model = null; st.modelFile = null; st.modelName = ""; st.modelErr = ""; st.modelBusy = "";
    renderModelBits();
    if (st.doc && st.mode === "edit") renderPane();
  }
  function renderModelBits() {
    if (!st.doc) renderStart(); else renderChips();
  }

  function modelSummary(m) {
    var psets = 0, qtos = 0;
    m.psets.forEach(function (p) { if (p.qto) qtos++; else psets++; });
    return [
      ["schéma", m.schema], ["tried", fmt(m.classes.size)], ["sád vlastností", fmt(psets)],
      ["sád veličín", fmt(qtos)], ["klasifikácií", fmt(m.classif.size)], ["materiálov", fmt(m.materials.size)]
    ];
  }

  // ---------------------------------------------------------------------------
  // Úvodná obrazovka
  // ---------------------------------------------------------------------------
  function bindDrop(el, inputId, onFile) {
    el.addEventListener("click", function () { $(inputId).click(); });
    el.addEventListener("dragover", function (e) { e.preventDefault(); el.classList.add("is-over"); });
    el.addEventListener("dragleave", function () { el.classList.remove("is-over"); });
    el.addEventListener("drop", function (e) {
      e.preventDefault(); el.classList.remove("is-over");
      if (e.dataTransfer.files && e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]);
    });
  }

  function panelHead(tag, title, sub) {
    return '<div class="panel__head"><span class="panel__tag">' + esc(tag) + "</span>" +
           '<span class="panel__title">' + esc(title) + "</span>" +
           '<span class="panel__sub">' + esc(sub) + "</span></div>";
  }

  function renderStart() {
    var p = $("idStartIds");
    var draft = readDraft();
    p.classList.toggle("is-error", !!st.openErr);
    p.innerHTML = panelHead("ids", "otvoriť alebo založiť", ".ids · .xml · IDS 1.0") +
      '<div class="panel__body"><div class="drop" id="idDrop">' + IDS_ICON +
        '<div class="drop__main">presuňte sem súbor IDS</div>' +
        '<div class="drop__hint">alebo kliknite pre výber · <b>IDS 1.0</b> od buildingSMART</div></div>' +
        (st.openErr ? '<div class="note note--bad ids-start__err">' + esc(st.openErr) + "</div>" : "") +
        '<div class="ids-start__act">' +
          '<button class="btn btn--sm" type="button" id="idNew">nové prázdne IDS</button>' +
          '<button class="btn btn--sm btn--ghost" type="button" id="idTpl">začať zo vzoru</button>' +
        "</div>" +
        (draft ? '<button class="ids-draft" type="button" id="idResume">' +
          '<span class="ids-draft__k">pokračovať v rozpracovanom</span>' +
          '<span class="ids-draft__t">' + esc(draft.title || "(bez názvu)") + "</span>" +
          '<span class="ids-draft__m">' + fmt(draft.specs || 0) + " " + plural(draft.specs || 0, "špecifikácia", "špecifikácie", "špecifikácií") +
            " · uložené " + esc(new Date(draft.at).toLocaleString("sk-SK")) + "</span></button>" : "") +
      "</div>";
    bindDrop($("idDrop"), "fileIds", handleIdsFile);
    $("idNew").addEventListener("click", newEmpty);
    $("idTpl").addEventListener("click", newTemplate);
    if (draft) $("idResume").addEventListener("click", resumeDraft);

    var m = $("idStartModel");
    m.classList.toggle("is-error", !!st.modelErr);
    var body;
    if (st.modelBusy) {
      body = '<div class="drop drop--busy"><div class="spinner"></div><div class="drop__main">' + esc(st.modelName) + "</div>" +
             '<div class="drop__hint">' + esc(st.modelBusy) + '</div><div class="pbar pbar--ids"><i style="width:' +
             Math.round(st.modelPct * 100) + '%"></i></div></div>';
    } else if (st.model) {
      body = '<div class="idsf">' + modelSummary(st.model).map(function (r) {
               return '<div class="idsf__r"><span class="idsf__k">' + esc(r[0]) + "</span><span>" + esc(r[1]) + "</span></div>";
             }).join("") + '<div class="idsf__d">Editor bude ponúkať triedy, sady vlastností, klasifikácie a materiály z tohto modelu.</div></div>' +
             '<div class="idsf__act"><button class="btn btn--sm btn--ghost" type="button" id="idMChg">iný model</button>' +
             '<span class="idsf__n">Model zatvoríte tlačidlom <b>zatvoriť model</b> vpravo hore.</span></div>';
    } else {
      body = '<div class="drop" id="idMDrop">' + UPLOAD_ICON +
             '<div class="drop__main">presuňte sem vzorový model</div>' +
             '<div class="drop__hint">nepovinné · editor potom ponúkne triedy, vlastnosti, klasifikácie a materiály, ktoré v modeli naozaj sú</div></div>' +
             (st.modelErr ? '<div class="note note--bad ids-start__err">' + esc(st.modelErr) + "</div>" : "");
    }
    m.innerHTML = panelHead("model", st.model || st.modelBusy ? st.modelName : "vzorový model IFC",
                            st.model || st.modelBusy ? kB(st.modelSize) : ".ifc · voliteľné") +
                  '<div class="panel__body">' + body + "</div>";
    if ($("idMDrop")) bindDrop($("idMDrop"), "fileIdsM", userModelFile);
    if ($("idMChg")) $("idMChg").addEventListener("click", function () { $("fileIdsM").click(); });
  }

  // ---------------------------------------------------------------------------
  // Hlavné vykreslenie
  // ---------------------------------------------------------------------------
  function render() {
    var on = !!st.doc;
    $("idStart").hidden = on;
    $("idApp").hidden = !on;
    syncBar();
    if (!on) { renderStart(); return; }
    renderChips();
    renderModeBtns();
    renderList();
    renderPane();
  }

  function syncBar() {
    var bar = window.AppBar;
    if (!bar || !$("view-ids").classList.contains("is-active")) return;
    if (!st.doc) { bar.setStatus("prehliadanie a tvorba IDS"); bar.setBadge(""); return; }
    var n = st.doc.specs.length;
    bar.setStatus((st.name || st.doc.info.title || "nové IDS") + " · " + n + " " + plural(n, "špecifikácia", "špecifikácie", "špecifikácií"));
    bar.setBadge(st.dirty ? "neuložené zmeny" : "");
  }

  function counts(list) {
    var c = { err: 0, warn: 0, info: 0 };
    list.forEach(function (i) { c[i.lv]++; });
    return c;
  }

  function renderChips() {
    var d = st.doc, c = counts(st.issues);
    var vers = {};
    d.specs.forEach(function (s) { s.ifcVersion.forEach(function (v) { vers[v] = 1; }); });
    var html = '<span class="m">IDS <b>' + esc(d.info.title || "(bez názvu)") + "</b></span>" +
      (d.info.version ? '<span class="m">verzia <b>' + esc(d.info.version) + "</b></span>" : "") +
      '<span class="m"><b>' + d.specs.length + "</b> " + plural(d.specs.length, "špecifikácia", "špecifikácie", "špecifikácií") + "</span>" +
      '<span class="m">IFC <b>' + (Object.keys(vers).map(function (v) { return C.VER_LABEL[v] || v; }).join(" · ") || "—") + "</b></span>" +
      '<span class="m ' + (c.err ? "is-bad" : c.warn ? "is-warn" : "is-ok") + '">' +
        (c.err ? "<b>" + c.err + "</b> " + plural(c.err, "chyba", "chyby", "chýb") : "") +
        (c.err && c.warn ? " · " : "") +
        (c.warn ? "<b>" + c.warn + "</b> " + plural(c.warn, "upozornenie", "upozornenia", "upozornení") : "") +
        (!c.err && !c.warn ? "kontrola bez nálezov" : "") + "</span>";
    if (st.modelBusy) html += '<span class="m">model <b>' + esc(st.modelName) + "</b> · " + Math.round(st.modelPct * 100) + " %</span>";
    else if (st.model) html += '<span class="m ids-chip-model">model <b>' + esc(st.modelName) + "</b> · " + esc(st.model.schema) + "</span>";
    else if (st.modelErr) html += '<span class="m is-bad">model: ' + esc(st.modelErr) + "</span>";
    $("idChips").innerHTML = html;
    $("idModelBtn").textContent = st.model ? "iný vzorový model" : "vzorový model";
  }

  function renderModeBtns() {
    Array.prototype.forEach.call(document.querySelectorAll("#idModes .seg__b"), function (b) {
      b.classList.toggle("is-on", b.getAttribute("data-mode") === st.mode);
    });
  }

  function setMode(m) {
    st.mode = m;
    try { localStorage.setItem(MODE_KEY, m); } catch (e) { /* nič */ }
    renderModeBtns();
    renderPane();
  }

  // ---------------------------------------------------------------------------
  // Hľadanie
  // ---------------------------------------------------------------------------
  function specText(s) {
    var d = C.describeSpec(s);
    return [s.name, s.identifier, s.description, s.instructions, s.req.description, d.applies]
      .concat(d.requires, s.app.facets.map(C.facetText), s.req.facets.map(C.facetText),
              s.req.facets.map(function (f) { return f.instructions || ""; }))
      .join(" \n ").toLowerCase();
  }
  function matches(s) {
    var q = st.q.trim().toLowerCase();
    if (!q) return true;
    var t = specText(s);
    return q.split(/\s+/).every(function (w) { return t.indexOf(w) >= 0; });
  }

  // ---------------------------------------------------------------------------
  // Zoznam vľavo
  // ---------------------------------------------------------------------------
  function specIssues(si) { return st.issues.filter(function (i) { return i.s === si; }); }

  function mark(list) {
    var c = counts(list);
    if (c.err) return '<span class="ids-mk is-bad" title="' + c.err + " " + plural(c.err, "chyba", "chyby", "chýb") + '">' + c.err + "</span>";
    if (c.warn) return '<span class="ids-mk is-warn" title="' + c.warn + " " + plural(c.warn, "upozornenie", "upozornenia", "upozornení") + '">' + c.warn + "</span>";
    return "";
  }

  function entityOf(s) {
    var e = s.app.facets.filter(function (f) { return f.kind === "entity"; })[0];
    if (!e || C.isEmpty(e.name)) return "";
    return e.name.t === "s" ? e.name.v : C.describeValue(e.name);
  }

  function renderList() {
    var d = st.doc, hits = 0;
    var infoIss = st.issues.filter(function (i) { return i.s === -1; });
    var html = '<button class="il__i il__i--info' + (st.sel === "info" ? " is-on" : "") + '" data-sel="info" type="button">' +
      '<span class="il__n">ⓘ</span><span class="il__b"><span class="il__t">' + esc(d.info.title || "(bez názvu)") + "</span>" +
      '<span class="il__s">informácie o IDS</span></span>' + mark(infoIss) + "</button>" +
      '<div class="il__h">špecifikácie</div>';
    d.specs.forEach(function (s, si) {
      var ok = matches(s);
      if (ok) hits++;
      var card = C.appCard(s);
      html += '<button class="il__i' + (st.sel === s.uid ? " is-on" : "") + (ok ? "" : " is-out") + '" data-sel="' + s.uid + '" type="button">' +
        '<span class="il__n">' + (si + 1) + "</span><span class=\"il__b\">" +
        '<span class="il__t">' + esc(s.name || "(bez názvu)") + "</span>" +
        '<span class="il__s">' + esc(entityOf(s) || "—") + " · " +
          (card === "prohibited" ? "zakázané" : s.req.facets.length + " " + plural(s.req.facets.length, "požiadavka", "požiadavky", "požiadaviek")) +
        "</span></span>" + mark(specIssues(si)) + "</button>";
    });
    if (!d.specs.length) html += '<div class="il__empty">Zatiaľ žiadna špecifikácia.</div>';
    html += '<button class="il__add" type="button" id="idListAdd">+ pridať špecifikáciu</button>';
    var box = $("idList");
    var top = box.scrollTop;
    box.innerHTML = html;
    box.scrollTop = top;
    $("idHits").textContent = st.q.trim() ? hits + " / " + d.specs.length : "";
    $("idListAdd").addEventListener("click", addSpec);
  }

  function select(uid) {
    st.sel = uid;
    renderList();
    if (st.mode === "read") {
      var el = document.querySelector('.rd[data-uid="' + uid + '"]') || (uid === "info" ? $("rdInfo") : null);
      if (!el) { renderPane(); el = document.querySelector('.rd[data-uid="' + uid + '"]'); }
      if (el) {
        Array.prototype.forEach.call(document.querySelectorAll(".rd.is-on"), function (x) { x.classList.remove("is-on"); });
        el.classList.add("is-on");
        var y = el.getBoundingClientRect().top + window.scrollY - 70;
        window.scrollTo({ top: y, behavior: "smooth" });
      }
      return;
    }
    if (st.mode === "xml") setMode("edit");
    else renderPane();
    var pane = $("idPane");
    var y2 = pane.getBoundingClientRect().top + window.scrollY - 64;
    if (window.scrollY > y2) window.scrollTo(0, y2);
  }

  // ---------------------------------------------------------------------------
  // Zmeny dokumentu
  // ---------------------------------------------------------------------------
  var live = [];             // obnovovače častí editora pri drobnej zmene (bez prekreslenia)

  function touched() {
    st.dirty = true;
    st.issues = C.check(st.doc);
    saveDraftSoon();
    syncBar();
    renderChips();
    renderList();
    live.forEach(function (fn) { try { fn(); } catch (e) { /* prvok už nie je v DOM */ } });
  }
  function restructure() { touched(); renderPane(); }

  function specIndex(uid) {
    for (var i = 0; i < st.doc.specs.length; i++) if (st.doc.specs[i].uid === uid) return i;
    return -1;
  }
  function curSpec() { var i = specIndex(st.sel); return i >= 0 ? st.doc.specs[i] : null; }

  function addSpec() {
    var prev = curSpec() || st.doc.specs[st.doc.specs.length - 1];
    var s = C.newSpec("Špecifikácia " + (st.doc.specs.length + 1), prev ? prev.ifcVersion : ["IFC4", "IFC4X3_ADD2"]);
    s.app.facets.push(C.newFacet("entity", false));
    var at = prev ? specIndex(prev.uid) + 1 : st.doc.specs.length;
    st.doc.specs.splice(at, 0, s);
    st.sel = s.uid;
    if (st.mode !== "edit") { st.mode = "edit"; renderModeBtns(); }
    restructure();
    setTimeout(function () { var n = document.querySelector(".ie__name"); if (n) { n.focus(); n.select(); } }, 0);
  }

  // ---------------------------------------------------------------------------
  // Pravý panel
  // ---------------------------------------------------------------------------
  function renderPane() {
    live = [];
    closeAc();
    var pane = $("idPane");
    pane.innerHTML = "";
    pane.className = "ids__pane ids__pane--" + st.mode;
    if (st.mode === "xml") pane.appendChild(xmlView());
    else if (st.mode === "read") pane.appendChild(readView());
    else if (st.sel === "info" || !curSpec()) pane.appendChild(infoEditor());
    else pane.appendChild(specEditor(curSpec()));
  }

  // ---------- prehľad ----------
  function cardBadge(c) {
    return '<span class="ids-card ids-card--' + c + '">' + esc(C.CARD_LABEL[c] || "vlastná") + "</span>";
  }

  function issuesHtml(list, compact) {
    if (!list.length) return "";
    return '<ul class="iss' + (compact ? " iss--c" : "") + '">' + list.map(function (i) {
      return '<li class="iss__i is-' + i.lv + '"><span class="iss__k">' + ({ err: "chyba", warn: "pozor", info: "tip" }[i.lv]) +
             "</span><span>" + esc(i.msg) + "</span></li>";
    }).join("") + "</ul>";
  }

  function readView() {
    var d = st.doc, inf = d.info, box = h("div", { class: "rdv" });
    var rows = [["verzia", inf.version], ["autor", inf.author], ["dátum", inf.date], ["účel", inf.purpose],
                ["míľnik", inf.milestone], ["copyright", inf.copyright]].filter(function (r) { return r[1]; });
    var infoIss = st.issues.filter(function (i) { return i.s === -1; });
    var info = h("section", { class: "rd rd--info" + (st.sel === "info" ? " is-on" : ""), id: "rdInfo", "data-uid": "info" });
    info.innerHTML = '<div class="rd__h"><span class="rd__t">' + esc(inf.title || "(bez názvu)") + "</span>" +
      '<button class="minibtn rd__go" type="button" data-edit="info">upraviť</button></div>' +
      (rows.length ? '<div class="rd__meta">' + rows.map(function (r) {
        return '<span><span class="rd__mk">' + esc(r[0]) + "</span> " + esc(r[1]) + "</span>";
      }).join("") + "</div>" : "") +
      (inf.description ? '<p class="rd__d">' + esc(inf.description) + "</p>" : "") +
      (st.notes.length ? '<div class="note note--warn rd__notes"><span class="note__i">!</span><div>Pri čítaní súboru: ' +
        st.notes.slice(0, 6).map(esc).join(" · ") + (st.notes.length > 6 ? " …" : "") + "</div></div>" : "") +
      issuesHtml(infoIss, true);
    box.appendChild(info);

    var shown = 0;
    d.specs.forEach(function (s, si) {
      if (!matches(s)) return;
      shown++;
      var ds = C.describeSpec(s), c = C.appCard(s);
      var el = h("section", { class: "rd" + (st.sel === s.uid ? " is-on" : ""), "data-uid": s.uid });
      el.innerHTML =
        '<div class="rd__h"><span class="rd__no">' + (si + 1) + "</span>" +
          '<span class="rd__t">' + esc(s.name || "(bez názvu)") + "</span>" +
          (s.identifier ? '<span class="rd__id">' + esc(s.identifier) + "</span>" : "") +
          '<span class="rd__v">' + s.ifcVersion.map(function (v) { return esc(C.VER_LABEL[v] || v); }).join(" · ") + "</span>" +
          '<button class="minibtn rd__go" type="button" data-edit="' + s.uid + '">upraviť</button></div>' +
        (s.description ? '<p class="rd__d">' + esc(s.description) + "</p>" : "") +
        '<div class="rd__row"><span class="rd__k">platí pre</span><div class="rd__body">' + cardBadge(c) +
          " <span>" + esc(ds.applies) + '</span><div class="rd__lead">' + esc(ds.lead) + "</div></div></div>" +
        (s.req.facets.length ? '<div class="rd__row"><span class="rd__k">požaduje</span><div class="rd__body">' +
          (s.req.description ? '<div class="rd__lead">' + esc(s.req.description) + "</div>" : "") +
          '<ul class="rd__req">' + s.req.facets.map(function (f, fi) {
            return '<li class="is-' + (f.cardinality || "required") + '">' + esc(ds.requires[fi]) +
              (f.instructions ? '<span class="rd__ins">' + esc(f.instructions) + "</span>" : "") + "</li>";
          }).join("") + "</ul></div></div>" : "") +
        (s.instructions ? '<div class="rd__row"><span class="rd__k">pokyny</span><div class="rd__body rd__lead">' + esc(s.instructions) + "</div></div>" : "") +
        issuesHtml(specIssues(si), true);
      box.appendChild(el);
    });
    if (!shown) box.appendChild(h("div", { class: "rd rd--empty",
      text: d.specs.length ? "Hľadanému textu nezodpovedá žiadna špecifikácia." : "IDS zatiaľ nemá žiadnu špecifikáciu." }));

    box.addEventListener("click", function (e) {
      var b = e.target.closest("[data-edit]");
      if (!b) return;
      st.sel = b.getAttribute("data-edit");
      setMode("edit");
      renderList();
      window.scrollTo(0, $("idApp").getBoundingClientRect().top + window.scrollY - 60);
    });
    return box;
  }

  // ---------- XML ----------
  function hlXml(x) {
    return esc(x).replace(/(&lt;\/?)([\w:.-]+)((?:\s+[\w:.-]+=&quot;[\s\S]*?&quot;)*)\s*(\/?&gt;)/g, function (_, a, tag, at, end) {
      return '<span class="x-p">' + a + '</span><span class="x-t">' + tag + "</span>" +
        at.replace(/([\w:.-]+)=(&quot;[\s\S]*?&quot;)/g, '<span class="x-a">$1</span>=<span class="x-v">$2</span>') +
        '<span class="x-p">' + end + "</span>";
    });
  }

  function xmlView() {
    var xml = C.toXml(st.doc);
    var box = h("div", { class: "xmlv" });
    var bar = h("div", { class: "xmlv__bar" }, [
      h("span", { class: "xmlv__info", text: xml.split("\n").length + " riadkov · " + kB(new Blob([xml]).size) + " · IDS 1.0, menný priestor " + C.NS }),
      h("button", { class: "minibtn", type: "button", text: "kopírovať", onclick: function (e) {
        var b = e.currentTarget;
        (navigator.clipboard ? navigator.clipboard.writeText(xml) : Promise.reject()).then(function () {
          b.textContent = "skopírované ✓"; setTimeout(function () { b.textContent = "kopírovať"; }, 1400);
        }, function () { b.textContent = "nedá sa kopírovať"; });
      } })
    ]);
    var pre = h("pre", { class: "xmlv__code", html: hlXml(xml) });
    box.appendChild(bar);
    box.appendChild(pre);
    return box;
  }

  // ---------- editor: spoločné ----------
  /* Pole formulára. help môže byť funkcia — vtedy sa text obnovuje pri každej zmene
     (napr. jednotka podľa dátového typu, odkaz do dokumentácie podľa triedy). */
  function field(label, control, opts) {
    opts = opts || {};
    var help = null;
    if (typeof opts.help === "function") {
      help = h("div", { class: "ef__h" });
      var fn = opts.help;
      live.push(function () { var t = fn() || ""; if (help.innerHTML !== t) help.innerHTML = t; help.hidden = !t; });
    } else if (opts.help) help = h("div", { class: "ef__h", html: opts.help });
    return h("div", { class: "ef" + (opts.wide ? " ef--wide" : "") + (opts.cls ? " " + opts.cls : "") }, [
      h("label", { class: "ef__l", text: label }),
      control,
      help
    ]);
  }

  function textInput(get, set, opts) {
    opts = opts || {};
    var el = h(opts.area ? "textarea" : "input", {
      class: "ei" + (opts.cls ? " " + opts.cls : ""), type: opts.area ? null : (opts.type || "text"),
      value: get() || "", placeholder: opts.ph || "", spellcheck: opts.spell ? "true" : "false",
      rows: opts.area ? (opts.rows || 2) : null, autocomplete: "off"
    });
    el.addEventListener("input", function () { set(opts.upper ? el.value.toUpperCase() : el.value); touched(); });
    if (opts.upper) el.addEventListener("blur", function () { if (el.value !== el.value.toUpperCase()) { el.value = el.value.toUpperCase(); } });
    return el;
  }

  function seg(options, cur, onPick, cls) {
    var box = h("span", { class: "seg seg--ids" + (cls ? " " + cls : ""), role: "group" });
    options.forEach(function (o) {
      box.appendChild(h("button", { class: "seg__b" + (o.v === cur ? " is-on" : ""), type: "button", text: o.label, title: o.title || null,
        onclick: function () {
          Array.prototype.forEach.call(box.children, function (b) { b.classList.remove("is-on"); });
          this.classList.add("is-on");
          onPick(o.v);
        } }));
    });
    return box;
  }

  // ---------- našepkávač ----------
  var AC = { el: null, input: null, items: [], idx: -1, onPick: null };
  function closeAc() {
    if (AC.el) AC.el.hidden = true;
    AC.input = null; AC.items = []; AC.idx = -1;
  }
  function acEl() {
    if (AC.el) return AC.el;
    AC.el = h("div", { class: "ac", hidden: true });
    AC.el.addEventListener("mousedown", function (e) { e.preventDefault(); });
    AC.el.addEventListener("click", function (e) {
      var it = e.target.closest(".ac__i");
      if (it) acPick(+it.getAttribute("data-i"));
    });
    document.body.appendChild(AC.el);
    window.addEventListener("scroll", function () { if (AC.input) acPlace(); }, true);
    window.addEventListener("resize", closeAc);
    return AC.el;
  }
  function acPlace() {
    var r = AC.input.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) { closeAc(); return; }
    var el = AC.el;
    el.style.left = Math.max(4, Math.min(r.left, window.innerWidth - 384)) + "px";
    el.style.minWidth = Math.max(r.width, 260) + "px";
    var below = window.innerHeight - r.bottom;
    if (below < 220 && r.top > below) { el.style.top = ""; el.style.bottom = (window.innerHeight - r.top + 2) + "px"; }
    else { el.style.bottom = ""; el.style.top = (r.bottom + 2) + "px"; }
  }
  function acPick(i) {
    var it = AC.items[i], input = AC.input, cb = AC.onPick;
    if (!it || !input) return;
    closeAc();
    cb(it, input);
  }
  function acRender() {
    var el = acEl();
    if (!AC.items.length) { el.hidden = true; return; }
    el.innerHTML = AC.items.map(function (it, i) {
      return '<div class="ac__i' + (i === AC.idx ? " is-on" : "") + '" data-i="' + i + '">' +
        '<span class="ac__v">' + esc(it.label || it.v) + "</span>" +
        (it.hint ? '<span class="ac__h">' + esc(it.hint) + "</span>" : "") +
        (it.src ? '<span class="ac__s ac__s--' + it.src + '">' + esc({ model: "model", bs: "štandard", ifc: "schéma", ids: "IDS" }[it.src] || it.src) + "</span>" : "") +
        "</div>";
    }).join("");
    el.hidden = false;
    acPlace();
    var on = el.querySelector(".is-on");
    if (on) on.scrollIntoView({ block: "nearest" });
  }

  /* source(q) → [{v, label?, hint?, src?, …}]; onPick(item, input) */
  function combo(input, source, onPick) {
    function open() {
      var q = input.value.trim().toLowerCase();
      var all = source(q) || [], seen = {}, list = [];
      all.forEach(function (it) {
        if (it == null || it.v == null || it.v === "" || seen[it.v]) return;
        seen[it.v] = 1;
        list.push(it);
      });
      if (q) {
        var pre = [], mid = [];
        list.forEach(function (it) {
          var v = String(it.v).toLowerCase(), hint = String(it.hint || "").toLowerCase(), lab = String(it.label || "").toLowerCase();
          if (v.indexOf(q) === 0 || lab.indexOf(q) === 0) pre.push(it);
          else if (v.indexOf(q) >= 0 || lab.indexOf(q) >= 0 || hint.indexOf(q) >= 0) mid.push(it);
        });
        list = pre.concat(mid);
        if (list.length === 1 && String(list[0].v) === input.value) list = [];
      }
      AC.input = input; AC.onPick = onPick; AC.items = list.slice(0, 80); AC.idx = -1;
      acRender();
    }
    input.addEventListener("focus", open);
    input.addEventListener("input", open);
    input.addEventListener("blur", function () { if (AC.input === input) closeAc(); });
    input.addEventListener("keydown", function (e) {
      if (AC.input !== input || AC.el.hidden) {
        if (e.key === "ArrowDown") { open(); e.preventDefault(); }
        return;
      }
      if (e.key === "ArrowDown") { AC.idx = Math.min(AC.items.length - 1, AC.idx + 1); acRender(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { AC.idx = Math.max(-1, AC.idx - 1); acRender(); e.preventDefault(); }
      else if (e.key === "Enter" && AC.idx >= 0) { acPick(AC.idx); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === "Escape") { closeAc(); e.preventDefault(); }
      else if (e.key === "Tab") closeAc();
    });
  }

  // ---------- zdroje návrhov ----------
  var A = function () { return window.IFCAttrs; };
  var P = function () { return window.IFCPsets; };
  var M = function () { return window.IDSModel; };
  var SPATIAL_FIRST = ["IFCBUILDINGSTOREY", "IFCSPACE", "IFCBUILDING", "IFCSITE", "IFCFACILITY", "IFCFACILITYPART",
    "IFCBRIDGE", "IFCROAD", "IFCRAILWAY", "IFCELEMENTASSEMBLY", "IFCGROUP", "IFCSYSTEM", "IFCDISTRIBUTIONSYSTEM",
    "IFCZONE", "IFCBUILTSYSTEM", "IFCBUILDINGSYSTEM", "IFCCURTAINWALL", "IFCSTAIR", "IFCROOF", "IFCWALL", "IFCSLAB", "IFCOPENINGELEMENT"];

  function verList(spec) { return spec.ifcVersion.length ? spec.ifcVersion : ["IFC4"]; }

  // --- štandardné sady vlastností (šablóny buildingSMART) podľa verzií špecifikácie ---
  var PS_ORDER = ["IFC4X3_ADD2", "IFC4", "IFC2X3"];
  // verzie špecifikácie od najnovšej — pri zlúčení má prednosť najnovšia definícia
  function psVers(spec) { var v = verList(spec); return PS_ORDER.filter(function (x) { return v.indexOf(x) >= 0; }); }
  // „ · len IFC4.3“, ak niečo nie je vo všetkých verziách špecifikácie
  function onlyIn(spec, have) {
    return have.length < psVers(spec).length ? " · len " + have.map(function (v) { return C.VER_LABEL[v]; }).join(", ") : "";
  }
  // zlúči sady z viacerých verzií podľa názvu → [{ set, vers }]
  function psMerge(spec, fn) {
    var out = [], by = new Map();
    if (!P()) return out;
    psVers(spec).forEach(function (v) {
      (fn(v) || []).forEach(function (s) {
        var e = by.get(s.name);
        if (!e) { e = { set: s, vers: [] }; by.set(s.name, e); out.push(e); }
        e.vers.push(v);
      });
    });
    return out;
  }
  function psFind(spec, name) {
    var r = null;
    if (P() && name) psVers(spec).some(function (v) { r = P().pset(name, v); return !!r; });
    return r;
  }
  function psProp(spec, ps, pn) {
    var r = null;
    if (P() && ps && pn) psVers(spec).some(function (v) { r = P().prop(ps, pn, v); return !!r; });
    return r;
  }
  // URI v tvare bSDD — len pre IFC 4.3 (bSDD vedie iba túto verziu)
  function psUri(spec, ps, pn) {
    return P() && verList(spec).indexOf("IFC4X3_ADD2") >= 0 && P().prop(ps, pn, "IFC4X3_ADD2") ? P().propUri(pn, "IFC4X3_ADD2") : "";
  }
  var KIND_HINT = { e: "výber", b: "rozsah", l: "zoznam", t: "tabuľka", r: "odkaz — IDS nekontroluje" };
  function propHint(p) {
    return (p.dataType || "") + (p.values ? " · výber " + p.values.length : KIND_HINT[p.kind] && p.kind !== "e" ? " · " + KIND_HINT[p.kind] : "");
  }

  function classItems(spec, first) {
    var vers = verList(spec), items = [], model = st.model;
    var union = {}, inAll = {};
    vers.forEach(function (v, i) {
      C.classesFor(v).forEach(function (c) { union[c] = (union[c] || 0) + 1; });
    });
    Object.keys(union).forEach(function (c) { if (union[c] === vers.length) inAll[c] = 1; });
    function hint(c) {
      var nm = window.IFCDocs && window.IFCDocs.nameOf(c);
      var only = !inAll[c] ? " · len " + vers.filter(function (v) { return C.classIn(v, c); }).map(function (v) { return C.VER_LABEL[v]; }).join(", ") : "";
      return (nm && /[A-Z].*[A-Z]/.test(nm.slice(3)) ? nm : "") + only;
    }
    if (model) M().top(new Map(Array.from(model.classes.entries()).map(function (e) { return [e[0], e[1].n]; }))).forEach(function (e) {
      items.push({ v: e[0], hint: "v modeli " + fmt(e[1]) + "×", src: "model" });
    });
    (first || []).forEach(function (c) { if (union[c]) items.push({ v: c, hint: hint(c), src: "ifc" }); });
    Object.keys(union).sort().forEach(function (c) { items.push({ v: c, hint: hint(c), src: "ifc" }); });
    return items;
  }

  function predefItems(spec, cls) {
    if (!cls) return [];
    var items = [], C2 = cls.toUpperCase();
    var mrec = st.model && st.model.classes.get(C2);
    if (mrec) M().top(mrec.pt).forEach(function (e) { items.push({ v: e[0], hint: "v modeli " + fmt(e[1]) + "×", src: "model" }); });
    (C.predefValues(C2, verList(spec)) || []).forEach(function (v) { items.push({ v: v, src: "ifc" }); });
    return items;
  }

  var COMMON_ATTRS = ["Name", "Description", "ObjectType", "Tag", "LongName", "GlobalId", "PredefinedType"];
  function attrItems(spec, cls) {
    var items = [];
    if (cls && A()) {
      var info = null;
      verList(spec).some(function (v) { info = A().hasClass(C.VER_KEY[v], cls) ? A().attrsFor(cls, v) : null; return !!info; });
      if (info) info.names.forEach(function (n, i) {
        var k = A().kindInfo(info.kinds[i]);
        items.push({ v: n, hint: (info.types[i] || "") + (k ? "" : " · len vyplnenie"), src: "ifc" });
      });
    }
    COMMON_ATTRS.forEach(function (n) { items.push({ v: n, src: "ifc" }); });
    return items;
  }

  function attrValueItems(spec, cls, attrName) {
    var items = [];
    if (!attrName) return items;
    var mrec = cls && st.model && st.model.classes.get(cls);
    var vals = mrec && mrec.attrs.get(attrName);
    if (vals) M().top(vals).forEach(function (e) { items.push({ v: e[0], hint: fmt(e[1]) + "×", src: "model" }); });
    if (cls) {
      var ai = C.attrInfo(cls, attrName, verList(spec));
      if (ai && ai.enumName) verList(spec).forEach(function (v) {
        (A().enumValues(ai.enumName, v) || []).forEach(function (x) { items.push({ v: x, src: "ifc" }); });
      });
    }
    return items;
  }

  function psetItems(spec, ac) {
    var items = [], model = st.model, cls = ac && ac.cls;
    if (model) {
      var withCls = [], other = [];
      model.psets.forEach(function (p, name) {
        var n = cls ? (p.cls.get(cls) || 0) : p.n;
        (n ? withCls : other).push({ v: name, hint: (p.qto ? "veličiny · " : "") + (cls ? (n ? cls + " " + fmt(n) + "×" : "iné triedy") : fmt(p.n) + "×"), src: "model", n: n });
      });
      withCls.sort(function (a, b) { return b.n - a.n; });
      items = items.concat(withCls, cls ? [] : other);
    }
    if (P()) {
      var list = psMerge(spec, function (v) { return cls ? P().psetsFor(cls, ac.pt, v) : P().allPsets(v); });
      list.forEach(function (e) {
        var n = e.set.props.length;
        items.push({ v: e.set.name, hint: n + " " + plural(n, "vlastnosť", "vlastnosti", "vlastností") + onlyIn(spec, e.vers), src: "bs" });
      });
      if (cls) psMerge(spec, function (v) { return P().allPsets(v); }).forEach(function (e) {
        items.push({ v: e.set.name, hint: "iné triedy" + onlyIn(spec, e.vers), src: "bs" });
      });
    }
    if (model && cls) model.psets.forEach(function (p, name) { items.push({ v: name, hint: "v modeli pri iných triedach", src: "model" }); });
    return items;
  }

  function propItems(spec, psetName) {
    var items = [];
    if (!psetName) {
      if (P()) {
        var seen = new Set();
        psVers(spec).forEach(function (v) {
          P().allProps(v).forEach(function (p) {
            var k = p.pset + "." + p.name;
            if (seen.has(k) || seen.size >= 3000) return;
            seen.add(k);
            items.push({ v: p.name, hint: p.pset + " · " + propHint(p), src: "bs", dt: p.dataType, pset: p.pset });
          });
        });
      }
      return items;
    }
    var mp = st.model && st.model.psets.get(psetName);
    if (mp) M().top(new Map(Array.from(mp.props.entries()).map(function (e) { return [e[0], e[1].n]; }))).forEach(function (e) {
      var dt = M().mainType(mp.props.get(e[0]));
      items.push({ v: e[0], hint: (dt || "") + " · " + fmt(e[1]) + "×", src: "model", dt: dt });
    });
    if (P()) {
      var pv = {};
      psVers(spec).forEach(function (v) {
        var s = P().pset(psetName, v);
        if (s) s.props.forEach(function (p) { (pv[p.name] = pv[p.name] || []).push(v); });
      });
      var done = {};
      psVers(spec).forEach(function (v) {
        var s = P().pset(psetName, v);
        if (s) s.props.forEach(function (p) {
          if (done[p.name]) return;
          done[p.name] = 1;
          items.push({ v: p.name, hint: propHint(p) + onlyIn(spec, pv[p.name]), src: "bs", dt: p.dataType });
        });
      });
    }
    return items;
  }

  function propValueItems(spec, psetName, propName) {
    var items = [];
    var bp = psProp(spec, psetName, propName);
    if (bp && bp.values) bp.values.forEach(function (v) { items.push({ v: v, src: "bs" }); });
    var mp = st.model && st.model.psets.get(psetName);
    var pr = mp && mp.props.get(propName);
    if (pr) M().top(pr.vals).forEach(function (e) { items.push({ v: e[0], hint: fmt(e[1]) + "×", src: "model" }); });
    return items;
  }

  function dataTypeItems(spec, f) {
    var items = [], vers = verList(spec);
    var ps = f.propertySet && f.propertySet.t === "s" ? f.propertySet.v : "";
    var pn = f.baseName && f.baseName.t === "s" ? f.baseName.v : "";
    var bp = psProp(spec, ps, pn);
    if (bp && bp.dataType) items.push({ v: bp.dataType, hint: "podľa štandardu", src: "bs" });
    var mp = st.model && st.model.psets.get(ps);
    var pr = mp && mp.props.get(pn);
    if (pr) M().top(pr.types).forEach(function (e) { items.push({ v: e[0], hint: "v modeli " + fmt(e[1]) + "×", src: "model" }); });
    ["IFCLABEL", "IFCTEXT", "IFCIDENTIFIER", "IFCBOOLEAN", "IFCINTEGER", "IFCREAL", "IFCLENGTHMEASURE",
     "IFCAREAMEASURE", "IFCVOLUMEMEASURE", "IFCCOUNTMEASURE", "IFCDATE"].forEach(function (t) { items.push({ v: t, src: "ids" }); });
    if (window.IDSTypes) window.IDSTypes.all().forEach(function (t) {
      if (vers.every(function (v) { return window.IDSTypes.inVersion(t.name, v); }))
        items.push({ v: t.name, hint: (t.base || "nekontroluje sa") + (t.unit ? " · " + t.unit : ""), src: "ids" });
    });
    return items.map(function (it) {
      var t = window.IDSTypes && window.IDSTypes.get(it.v);
      if (t && !it.hint) it.hint = (t.base || "") + (t.unit ? " · " + t.unit : "");
      return it;
    });
  }

  function classifItems() {
    var items = [];
    if (st.model) st.model.classif.forEach(function (r, name) { items.push({ v: name, hint: r.codes.size + " kódov", src: "model" }); });
    ["Uniclass 2015", "OmniClass", "CCI", "Uniformat II", "MasterFormat", "CoClass", "ETIM", "NL-SfB"].forEach(function (s) { items.push({ v: s, src: "ids" }); });
    return items;
  }
  function classifCodeItems(system) {
    var items = [], r = st.model && system && st.model.classif.get(system);
    if (r) M().top(new Map(Array.from(r.codes.entries()).map(function (e) { return [e[0], e[1].n]; }))).forEach(function (e) {
      items.push({ v: e[0], hint: (r.codes.get(e[0]).name || "") + " · " + fmt(e[1]) + "×", src: "model" });
    });
    return items;
  }
  function materialItems() {
    var items = [];
    if (st.model) M().top(st.model.materials).forEach(function (e) { items.push({ v: e[0], hint: fmt(e[1]) + "×", src: "model" }); });
    return items;
  }

  // ---------- editor hodnoty parametra (idsValue) ----------
  var MODES = [
    { v: "none", label: "ľubovoľná" },
    { v: "simple", label: "presne" },
    { v: "enum", label: "jedna z" },
    { v: "pattern", label: "vzor" },
    { v: "bounds", label: "rozsah" },
    { v: "length", label: "dĺžka" }
  ];

  /* opts: get(), set(v), modes[], base() → xs:… alebo null (voliteľný), suggest(q), ph, upper,
           onPick(item) — po výbere z návrhov (napr. doplnenie dátového typu) */
  function valueEditor(opts) {
    var wrap = h("div", { class: "ve" });
    function base() { return (opts.base && opts.base()) || null; }

    function draw() {
      wrap.innerHTML = "";
      var v = opts.get(), mode = C.valueMode(v);
      var modes = MODES.filter(function (m) { return opts.modes.indexOf(m.v) >= 0; });
      if (mode === "mixed") modes = modes.concat([{ v: "mixed", label: "kombinácia" }]);
      if (modes.length > 1 || mode === "mixed") {
        var sel = h("select", { class: "ve__mode", title: "Druh hodnoty" });
        modes.forEach(function (m) { sel.appendChild(h("option", { value: m.v, text: m.label, selected: m.v === mode })); });
        sel.addEventListener("change", function () { switchMode(sel.value); });
        wrap.appendChild(sel);
      }
      var body = h("div", { class: "ve__b" });
      wrap.appendChild(body);
      if (mode === "none") {
        body.appendChild(h("span", { class: "ve__none", text: opts.noneText || "bez obmedzenia — stačí, že je vyplnená" }));
        return;
      }
      if (mode === "simple") { body.appendChild(simpleInput(v)); return; }
      if (mode === "enum" || (mode === "mixed" && v.enumeration.length)) body.appendChild(enumInput(v));
      if (mode === "pattern" || (mode === "mixed" && v.pattern.length)) body.appendChild(patternInput(v));
      if (mode === "bounds" || (mode === "mixed" && C.BOUNDS.some(function (k) { return v[k] !== ""; }))) body.appendChild(boundsInput(v));
      if (mode === "length" || (mode === "mixed" && C.LENGTHS.some(function (k) { return v[k] !== ""; }))) body.appendChild(lengthInput(v));
      // základný typ a poznámka obmedzenia
      var foot = h("div", { class: "ve__foot" });
      if (!opts.fixedBase) {
        var bsel = h("select", { class: "ve__base", title: "Základný typ obmedzenia (xs:restriction base)" });
        (window.IDSTypes ? window.IDSTypes.BASES : ["xs:string", "xs:double", "xs:integer", "xs:boolean"]).forEach(function (b) {
          bsel.appendChild(h("option", { value: b, text: b, selected: b === v.base }));
        });
        bsel.addEventListener("change", function () { v.base = bsel.value; touched(); });
        foot.appendChild(h("label", { class: "ve__fl" }, ["základ ", bsel]));
        live.push(function () { var b = base(); if (b && v.base !== b) { v.base = b; bsel.value = b; } });
      }
      var doc = h("input", { class: "ei ve__doc", value: v.doc || "", placeholder: "poznámka k obmedzeniu (xs:annotation) — nepovinná", spellcheck: "true" });
      doc.addEventListener("input", function () { v.doc = doc.value; touched(); });
      foot.appendChild(doc);
      body.appendChild(foot);
    }

    function switchMode(m) {
      var v = opts.get(), keep = C.plainValues(v);
      if (v && v.t === "r" && v.pattern.length) keep = keep.length ? keep : [];
      var b = base();
      if (m === "none") opts.set(null);
      else if (m === "simple") opts.set(C.simple(keep[0] || ""));
      else {
        var r = C.restriction(b || (m === "bounds" ? "xs:double" : m === "length" ? "xs:string" : "xs:string"));
        if (m === "enum") r.enumeration = keep;
        if (m === "pattern") r.pattern = [v && v.t === "r" && v.pattern[0] ? v.pattern[0] : (keep[0] || "")];
        if (v && v.t === "r" && v.doc) r.doc = v.doc;
        opts.set(r);
      }
      draw();
      touched();
      var f = wrap.querySelector("input:not(.ve__doc)");
      if (f) f.focus();
    }

    function simpleInput(v) {
      var inp = h("input", { class: "ei" + (opts.upper ? " ei--up" : ""), value: v.v, placeholder: opts.ph || "", spellcheck: "false", autocomplete: "off" });
      inp.addEventListener("input", function () { v.v = opts.upper ? inp.value.toUpperCase() : inp.value; touched(); });
      inp.addEventListener("blur", function () { if (opts.upper && inp.value !== inp.value.toUpperCase()) inp.value = inp.value.toUpperCase(); });
      if (opts.suggest) combo(inp, opts.suggest, function (it) {
        inp.value = it.v; v.v = it.v;
        if (opts.onPick) opts.onPick(it);
        touched();
      });
      return inp;
    }

    function enumInput(v) {
      var box = h("div", { class: "tags" });
      function drawTags() {
        box.innerHTML = "";
        v.enumeration.forEach(function (x, i) {
          box.appendChild(h("span", { class: "tag" }, [
            h("span", { class: "tag__v", text: x === "" ? "(prázdne)" : x }),
            h("button", { class: "tag__x", type: "button", title: "Odobrať", text: "×", onclick: function () {
              v.enumeration.splice(i, 1); drawTags(); touched();
            } })
          ]));
        });
        var inp = h("input", { class: "tags__in" + (opts.upper ? " ei--up" : ""), placeholder: v.enumeration.length ? "ďalšia hodnota…" : (opts.ph ? opts.ph + " — Enter pridá" : "hodnota — Enter pridá"), spellcheck: "false", autocomplete: "off" });
        function addVal(x) {
          x = opts.upper ? x.toUpperCase() : x;
          if (x === "" || v.enumeration.indexOf(x) >= 0) return;
          v.enumeration.push(x); drawTags(); touched();
          var n = box.querySelector(".tags__in"); if (n) n.focus();
        }
        // našepkávač sa pripája prvý — Enter na vybranom návrhu má prednosť pred písaným textom
        if (opts.suggest) combo(inp, function (q) {
          return (opts.suggest(q) || []).filter(function (it) { return v.enumeration.indexOf(it.v) < 0; });
        }, function (it) { addVal(it.v); });
        inp.addEventListener("keydown", function (e) {
          if (e.key === "Enter" && !e.defaultPrevented) { e.preventDefault(); addVal(inp.value.trim()); }
          else if (e.key === "Backspace" && !inp.value && v.enumeration.length) { v.enumeration.pop(); drawTags(); touched(); var n = box.querySelector(".tags__in"); if (n) n.focus(); }
        });
        inp.addEventListener("paste", function (e) {
          var t = (e.clipboardData || window.clipboardData).getData("text");
          if (!/[\n;\t]/.test(t)) return;
          e.preventDefault();
          t.split(/[\n;\t]+/).map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (x) {
            x = opts.upper ? x.toUpperCase() : x;
            if (v.enumeration.indexOf(x) < 0) v.enumeration.push(x);
          });
          drawTags(); touched();
        });
        box.appendChild(inp);
        box.onclick = function (e) { if (e.target === box) inp.focus(); };
      }
      drawTags();
      return h("div", { class: "ve__sec" }, [box, h("div", { class: "ef__h", text: "Vložením zoznamu (hodnoty na riadkoch alebo oddelené bodkočiarkou) sa pridajú všetky naraz." })]);
    }

    function patternInput(v) {
      if (!v.pattern.length) v.pattern.push("");
      var inp = h("input", { class: "ei ei--mono", value: v.pattern[0], placeholder: "napr. DT[0-9]{2}", spellcheck: "false", autocomplete: "off" });
      var test = h("input", { class: "ei ve__test", placeholder: "vyskúšať text…", spellcheck: "false" });
      var res = h("span", { class: "ve__res" });
      function upd() {
        var re = C.xsdRegex(inp.value);
        if (!inp.value) { res.textContent = ""; res.className = "ve__res"; return; }
        if (!re) { res.textContent = "neplatný vzor"; res.className = "ve__res is-bad"; return; }
        if (!test.value) { res.textContent = ""; res.className = "ve__res"; return; }
        var ok = re.test(test.value);
        res.textContent = ok ? "✓ vyhovuje" : "✗ nevyhovuje";
        res.className = "ve__res " + (ok ? "is-ok" : "is-bad");
      }
      inp.addEventListener("input", function () { v.pattern[0] = inp.value; upd(); touched(); });
      test.addEventListener("input", upd);
      var extra = v.pattern.length > 1 ? h("div", { class: "ef__h", text: "Ďalšie vzory (stačí zhoda s jedným): " + v.pattern.slice(1).join(" · ") }) : null;
      return h("div", { class: "ve__sec" }, [
        h("div", { class: "ve__row" }, [inp]),
        h("div", { class: "ve__row" }, [test, res]),
        extra,
        h("div", { class: "ef__h", html: "Regulárny výraz XSD — platí vždy pre <b>celý</b> text. <code>.</code> ľubovoľný znak, <code>.*</code> čokoľvek, <code>[0-9]{2}</code> dve číslice, <code>(A|B)</code> A alebo B." })
      ]);
    }

    function boundsInput(v) {
      function side(lo) {
        var kIn = lo ? "minInclusive" : "maxInclusive", kEx = lo ? "minExclusive" : "maxExclusive";
        var useEx = v[kEx] !== "" && v[kIn] === "";
        var sel = h("select", { class: "ve__op" }, [
          h("option", { value: "in", text: lo ? "≥" : "≤", selected: !useEx }),
          h("option", { value: "ex", text: lo ? ">" : "<", selected: useEx })
        ]);
        var inp = h("input", { class: "ei ei--num", value: useEx ? v[kEx] : v[kIn], placeholder: lo ? "od" : "do", inputmode: "decimal", spellcheck: "false" });
        function put() {
          var val = inp.value.trim().replace(",", ".");
          v[kIn] = sel.value === "in" ? val : "";
          v[kEx] = sel.value === "ex" ? val : "";
          touched();
        }
        inp.addEventListener("input", put);
        sel.addEventListener("change", put);
        return h("span", { class: "ve__side" }, [h("span", { class: "ve__sl", text: lo ? "od" : "do" }), sel, inp]);
      }
      return h("div", { class: "ve__sec" }, [
        h("div", { class: "ve__row" }, [side(true), side(false)]),
        h("div", { class: "ef__h", text: "Stačí jedna hranica. Desatinná bodka; hodnoty v jednotkách SI (dĺžka v m, plocha v m², …)." })
      ]);
    }

    function lengthInput(v) {
      function one(k, lab) {
        var inp = h("input", { class: "ei ei--num", value: v[k], placeholder: "—", inputmode: "numeric" });
        inp.addEventListener("input", function () { v[k] = inp.value.trim(); touched(); });
        return h("span", { class: "ve__side" }, [h("span", { class: "ve__sl", text: lab }), inp]);
      }
      return h("div", { class: "ve__sec" }, [
        h("div", { class: "ve__row" }, [one("length", "presne"), one("minLength", "najmenej"), one("maxLength", "najviac")]),
        h("div", { class: "ef__h", text: "Počet znakov textu." })
      ]);
    }

    draw();
    return wrap;
  }

  // ---------- editor: informácie o IDS ----------
  function infoEditor() {
    var inf = st.doc.info;
    var box = h("div", { class: "ie" });
    var fields = {};
    function f(key, label, opts) {
      opts = opts || {};
      var ctl = textInput(function () { return inf[key]; }, function (v) { inf[key] = v; }, opts);
      var el = field(label, ctl, { wide: opts.wide, help: opts.help });
      fields[key] = el;
      return el;
    }
    box.appendChild(h("div", { class: "ie__head" }, [
      h("span", { class: "ie__kind", text: "informácie o IDS" }),
      h("span", { class: "ie__hint", text: "časť <info> — kto, čo a na aký účel požaduje" })
    ]));
    box.appendChild(h("div", { class: "ie__grid" }, [
      f("title", "názov *", { wide: true, ph: "napr. Požiadavky na model — SO 201 Most", spell: true }),
      f("version", "verzia", { ph: "napr. 1.0" }),
      f("date", "dátum", { type: "date" }),
      f("author", "autor (e-mail)", { ph: "meno@firma.sk", type: "email" }),
      f("copyright", "copyright", { ph: "napr. Investor, a. s.", spell: true }),
      f("purpose", "účel", { ph: "napr. koordinácia, výkaz výmer, prevádzka", spell: true }),
      f("milestone", "míľnik", { ph: "napr. DSP, DRS, DSV", spell: true }),
      f("description", "popis", { wide: true, area: true, rows: 3, spell: true })
    ]));
    var issBox = h("div", { class: "ie__iss" });
    box.appendChild(issBox);
    if (st.notes.length) box.appendChild(h("div", { class: "note note--warn" }, [
      h("span", { class: "note__i", text: "!" }),
      h("div", { html: "<b>Pri čítaní súboru:</b><br>" + st.notes.map(esc).join("<br>") })
    ]));
    // prehľad nálezov celého dokumentu
    var all = h("div", { class: "ie__all" });
    box.appendChild(all);
    function upd() {
      var mine = st.issues.filter(function (i) { return i.s === -1; });
      Object.keys(fields).forEach(function (k) {
        var hit = mine.filter(function (i) { return i.field === k; });
        fields[k].classList.toggle("is-bad", hit.some(function (i) { return i.lv === "err"; }));
        fields[k].classList.toggle("is-warn", hit.some(function (i) { return i.lv === "warn"; }));
      });
      issBox.innerHTML = issuesHtml(mine);
      var c = counts(st.issues);
      var bySpec = {};
      st.issues.forEach(function (i) { if (i.s >= 0 && i.lv !== "info") (bySpec[i.s] = bySpec[i.s] || []).push(i); });
      var keys = Object.keys(bySpec);
      all.innerHTML = '<div class="ie__sub">kontrola celého IDS</div>' +
        (!c.err && !c.warn ? '<div class="valid ok">✓ bez chýb a upozornení' + (c.info ? " · " + c.info + " " + plural(c.info, "tip", "tipy", "tipov") : "") + "</div>" :
        '<ul class="ie__allL">' + keys.map(function (k) {
          var s = st.doc.specs[+k], cc = counts(bySpec[k]);
          return '<li><button class="linkbtn linkbtn--ids" type="button" data-go="' + s.uid + '">' + (+k + 1) + ". " + esc(s.name || "(bez názvu)") + "</button> — " +
            (cc.err ? cc.err + " " + plural(cc.err, "chyba", "chyby", "chýb") : "") + (cc.err && cc.warn ? ", " : "") +
            (cc.warn ? cc.warn + " " + plural(cc.warn, "upozornenie", "upozornenia", "upozornení") : "") + "</li>";
        }).join("") + "</ul>");
    }
    all.addEventListener("click", function (e) {
      var b = e.target.closest("[data-go]");
      if (b) select(b.getAttribute("data-go"));
    });
    upd();
    live.push(upd);
    return box;
  }

  // ---------- editor: špecifikácia ----------
  function specEditor(s) {
    var si = specIndex(s.uid);
    var box = h("div", { class: "ie" });
    var specFields = {};

    // hlavička: názov a akcie
    var name = textInput(function () { return s.name; }, function (v) { s.name = v; }, { cls: "ie__name", ph: "názov špecifikácie", spell: true });
    specFields.name = name;
    box.appendChild(h("div", { class: "ie__head" }, [
      h("span", { class: "ie__kind", text: "špecifikácia " + (si + 1) + " / " + st.doc.specs.length }),
      h("span", { class: "ie__gap" }),
      h("button", { class: "minibtn", type: "button", text: "↑", title: "Posunúť vyššie", disabled: si === 0, onclick: function () { move(si, -1); } }),
      h("button", { class: "minibtn", type: "button", text: "↓", title: "Posunúť nižšie", disabled: si === st.doc.specs.length - 1, onclick: function () { move(si, 1); } }),
      h("button", { class: "minibtn", type: "button", text: "duplikovať", onclick: function () {
        var c = C.clone(s); c.name = s.name + " (kópia)";
        st.doc.specs.splice(si + 1, 0, c); st.sel = c.uid; restructure();
      } }),
      h("button", { class: "minibtn minibtn--bad", type: "button", text: "zmazať", onclick: function () {
        if (!confirm("Zmazať špecifikáciu „" + (s.name || "bez názvu") + "“?")) return;
        st.doc.specs.splice(si, 1);
        var n = st.doc.specs[Math.min(si, st.doc.specs.length - 1)];
        st.sel = n ? n.uid : "info"; restructure();
      } })
    ]));
    box.appendChild(name);

    // verzie IFC a identifikátor
    var vers = h("div", { class: "ie__vers" });
    C.VERSIONS.forEach(function (v) {
      var cb = h("input", { type: "checkbox", checked: s.ifcVersion.indexOf(v) >= 0 });
      cb.addEventListener("change", function () {
        var on = s.ifcVersion.indexOf(v) >= 0;
        if (cb.checked && !on) s.ifcVersion = C.VERSIONS.filter(function (x) { return x === v || s.ifcVersion.indexOf(x) >= 0; });
        if (!cb.checked && on) s.ifcVersion = s.ifcVersion.filter(function (x) { return x !== v; });
        touched();
      });
      vers.appendChild(h("label", { class: "radio radio--flat ie__v" }, [cb, h("span", { class: "rt", text: v })]));
    });
    specFields.ifcVersion = field("verzie IFC *", vers);
    specFields.identifier = field("identifikátor", textInput(function () { return s.identifier; }, function (v) { s.identifier = v; }, { ph: "napr. ARCH-01" }));
    box.appendChild(h("div", { class: "ie__grid ed__grid--top" }, [specFields.ifcVersion, specFields.identifier]));

    var det = h("details", { class: "adv ie__more", open: !!(s.description || s.instructions) }, [
      h("summary", { text: "popis a pokyny pre autora modelu" }),
      h("div", { class: "ie__grid" }, [
        field("popis — prečo sa údaj požaduje", textInput(function () { return s.description; }, function (v) { s.description = v; }, { area: true, spell: true }), { wide: true }),
        field("pokyny — ako ho do modelu doplniť", textInput(function () { return s.instructions; }, function (v) { s.instructions = v; }, { area: true, spell: true }), { wide: true })
      ])
    ]);
    box.appendChild(det);

    // čitateľné zhrnutie
    var sum = h("div", { class: "ie__sum" });
    box.appendChild(sum);
    var specIss = h("div", { class: "ie__iss" });
    box.appendChild(specIss);
    live.push(function () {
      var d = C.describeSpec(s);
      sum.innerHTML = '<div><span class="ie__sk">platí pre</span> ' + esc(d.applies) + "</div>" +
        '<div class="ie__sl">' + esc(d.lead) + "</div>" +
        (d.requires.length ? '<div><span class="ie__sk">požaduje</span></div><ul>' + d.requires.map(function (r) { return "<li>" + esc(r) + "</li>"; }).join("") + "</ul>"
          : C.appCard(s) === "prohibited" ? "" : '<div class="ie__sl">Bez požiadaviek — kontroluje sa len prítomnosť objektov.</div>');
      var mine = st.issues.filter(function (i) { return i.s === specIndex(s.uid) && i.part === "spec"; });
      specIss.innerHTML = issuesHtml(mine);
      Object.keys(specFields).forEach(function (k) {
        var hit = mine.filter(function (i) { return i.field === k; });
        specFields[k].classList.toggle("is-bad", hit.some(function (i) { return i.lv === "err"; }));
      });
    });

    // použiteľnosť
    var c = C.appCard(s);
    var appSec = h("section", { class: "ie__sec" });
    var cardHelp = h("div", { class: "ef__h" });
    function cardHelpText(cc) {
      cardHelp.textContent = {
        required: "Povinná — v modeli musí byť aspoň jeden takýto objekt a každý musí spĺňať požiadavky.",
        optional: "Voliteľná — takéto objekty v modeli byť nemusia; ak sú, musia spĺňať požiadavky.",
        prohibited: "Zakázaná — takéto objekty sa v modeli nesmú vyskytovať. Požiadavky sa nezadávajú.",
        custom: "Vlastný počet výskytov zo súboru (minOccurs " + s.app.min + ", maxOccurs " + s.app.max + ")."
      }[cc];
    }
    cardHelpText(c);
    appSec.appendChild(h("div", { class: "ie__sh" }, [
      h("span", { class: "ie__st", text: "použiteľnosť" }),
      h("span", { class: "ie__sd", text: "na ktoré objekty sa špecifikácia vzťahuje" }),
      h("span", { class: "ie__gap" }),
      seg(C.CARD.map(function (x) { return { v: x, label: C.CARD_LABEL[x] }; }), c, function (v) {
        C.setAppCard(s, v); cardHelpText(v);
        if (v === "prohibited" && s.req.facets.length &&
            confirm("Zakázaná špecifikácia nesmie mať požiadavky. Odstrániť " + s.req.facets.length + " " + plural(s.req.facets.length, "požiadavku", "požiadavky", "požiadaviek") + "?")) {
          s.req.facets = [];
        }
        restructure();
      })
    ]));
    appSec.appendChild(cardHelp);
    var appList = h("div", { class: "fcs" });
    s.app.facets.forEach(function (f, fi) { appList.appendChild(facetCard(s, f, "app", fi)); });
    appSec.appendChild(appList);
    appSec.appendChild(addBar(s, "app"));
    var appIss = h("div", { class: "ie__iss" });
    appSec.appendChild(appIss);
    live.push(function () {
      appIss.innerHTML = issuesHtml(st.issues.filter(function (i) { return i.s === specIndex(s.uid) && i.part === "app" && i.f < 0; }));
    });
    box.appendChild(appSec);

    // požiadavky
    if (C.appCard(s) !== "prohibited" || s.req.facets.length) {
      var reqSec = h("section", { class: "ie__sec" });
      reqSec.appendChild(h("div", { class: "ie__sh" }, [
        h("span", { class: "ie__st", text: "požiadavky" }),
        h("span", { class: "ie__sd", text: "čo musia tieto objekty spĺňať" })
      ]));
      reqSec.appendChild(textInput(function () { return s.req.description; }, function (v) { s.req.description = v; },
        { cls: "ie__rd", ph: "popis požiadaviek (nepovinné)", spell: true }));
      var reqList = h("div", { class: "fcs" });
      s.req.facets.forEach(function (f, fi) { reqList.appendChild(facetCard(s, f, "req", fi)); });
      if (!s.req.facets.length) reqList.appendChild(h("div", { class: "fcs__empty", text: "Zatiaľ žiadna požiadavka — pridajte ju tlačidlami nižšie alebo z návrhov vlastností." }));
      reqSec.appendChild(reqList);
      reqSec.appendChild(addBar(s, "req"));
      var reqIss = h("div", { class: "ie__iss" });
      reqSec.appendChild(reqIss);
      live.push(function () {
        reqIss.innerHTML = issuesHtml(st.issues.filter(function (i) { return i.s === specIndex(s.uid) && i.part === "req" && i.f < 0; }));
      });
      box.appendChild(reqSec);
      box.appendChild(suggestPanel(s));
    }

    live.forEach(function (fn) { fn(); });
    return box;
  }

  function move(si, d) {
    var a = st.doc.specs, j = si + d;
    if (j < 0 || j >= a.length) return;
    var t = a[si]; a[si] = a[j]; a[j] = t;
    restructure();
  }

  function addBar(s, part) {
    var bar = h("div", { class: "fcs__add" });
    bar.appendChild(h("span", { class: "fcs__al", text: part === "app" ? "+ podmienka" : "+ požiadavka" }));
    C.KINDS.forEach(function (k) {
      var dis = part === "app" && k === "entity" && s.app.facets.some(function (f) { return f.kind === "entity"; });
      bar.appendChild(h("button", { class: "minibtn", type: "button", text: C.KIND_LABEL[k], disabled: dis,
        title: dis ? "Použiteľnosť môže mať len jednu triedu" : null,
        onclick: function () {
          var f = C.newFacet(k, part === "req");
          (part === "app" ? s.app.facets : s.req.facets).push(f);
          restructure();
          setTimeout(function () {
            var el = document.querySelector('.fc[data-uid="' + f.uid + '"] input, .fc[data-uid="' + f.uid + '"] select');
            if (el) { el.focus(); el.scrollIntoView({ block: "center", behavior: "smooth" }); }
          }, 0);
        } }));
    });
    return bar;
  }

  // ---------- karta fazety ----------
  function facetCard(s, f, part, fi) {
    var inReq = part === "req";
    var card = h("div", { class: "fc fc--" + f.kind + (inReq ? " is-" + (f.cardinality || "required") : ""), "data-uid": f.uid });
    var txt = h("span", { class: "fc__txt" });
    var head = h("div", { class: "fc__head" }, [h("span", { class: "fc__tag", text: C.KIND_LABEL[f.kind] }), txt]);
    if (inReq && f.kind !== "entity") {
      var cards = f.kind === "partOf" ? ["required", "prohibited"] : C.CARD;
      head.appendChild(seg(cards.map(function (x) {
        return { v: x, label: C.CARD_LABEL[x], title: {
          required: "Povinná — údaj musí byť vyplnený a spĺňať obmedzenie",
          optional: "Voliteľná — ak je údaj vyplnený, musí spĺňať obmedzenie",
          prohibited: "Zakázaná — údaj nesmie byť vyplnený" }[x] };
      }), f.cardinality || "required", function (v) {
        f.cardinality = v;
        card.className = card.className.replace(/\bis-(required|optional|prohibited)\b/, "is-" + v);
        touched();
      }, "seg--sm"));
    }
    var list = inReq ? s.req.facets : s.app.facets;
    head.appendChild(h("button", { class: "iconbtn fc__x", type: "button", title: "Odstrániť", text: "×", onclick: function () {
      list.splice(list.indexOf(f), 1); restructure();
    } }));
    card.appendChild(head);

    var body = h("div", { class: "fc__body" });
    var fields = {};
    function put(key, label, ctl, opts) { var el = field(label, ctl, opts); fields[key] = el; body.appendChild(el); }
    function ac() { return C.appClass(s); }
    function clsOf(v) { return v && v.t === "s" && v.v ? v.v.toUpperCase() : ""; }

    if (f.kind === "entity") {
      put("name", "trieda IFC", valueEditor({
        get: function () { return f.name; }, set: function (v) { f.name = v; },
        modes: ["simple", "enum", "pattern"], fixedBase: true, upper: true, ph: "IFCWALL",
        suggest: function () { return classItems(s); }
      }), { help: function () { return docLink(f.name, s); } });
      put("predefinedType", "preddefinovaný typ", valueEditor({
        get: function () { return f.predefinedType; }, set: function (v) { f.predefinedType = v; },
        modes: ["none", "simple", "enum", "pattern"], fixedBase: true, ph: "napr. SOLIDWALL",
        noneText: "ľubovoľný",
        suggest: function () { return predefItems(s, clsOf(f.name)); }
      }));
    } else if (f.kind === "partOf") {
      put("entity", "nadradená trieda", valueEditor({
        get: function () { return f.entity.name; }, set: function (v) { f.entity.name = v; },
        modes: ["simple", "enum", "pattern"], fixedBase: true, upper: true, ph: "IFCBUILDINGSTOREY",
        suggest: function () { return classItems(s, SPATIAL_FIRST); }
      }));
      put("entityPt", "jej preddefinovaný typ", valueEditor({
        get: function () { return f.entity.predefinedType; }, set: function (v) { f.entity.predefinedType = v; },
        modes: ["none", "simple", "enum", "pattern"], fixedBase: true, noneText: "ľubovoľný",
        suggest: function () { return predefItems(s, clsOf(f.entity.name)); }
      }));
      var rel = h("select", { class: "ei" });
      C.RELATIONS.forEach(function (r) { rel.appendChild(h("option", { value: r.v, text: r.label + (r.v ? " — " + r.v : ""), selected: r.v === f.relation })); });
      rel.addEventListener("change", function () { f.relation = rel.value; touched(); });
      put("relation", "väzba", rel, { help: "Hľadá sa aj cez viac úrovní (napr. miestnosť → podlažie → budova)." });
    } else if (f.kind === "attribute") {
      put("name", "atribút", valueEditor({
        get: function () { return f.name; }, set: function (v) { f.name = v; },
        modes: ["simple", "enum", "pattern"], fixedBase: true, ph: "Name",
        suggest: function () { var a = ac(); return attrItems(s, a && a.cls); }
      }));
      put("value", "hodnota", valueEditor({
        get: function () { return f.value; }, set: function (v) { f.value = v; },
        modes: ["none", "simple", "enum", "pattern", "bounds", "length"],
        base: function () {
          var a = ac(); if (!a || !f.name || f.name.t !== "s") return null;
          var ai = C.attrInfo(a.cls, f.name.v, verList(s));
          return ai && ai.kind ? { text: "xs:string", enum: "xs:string", number: "xs:double", int: "xs:integer", bool: "xs:boolean", logical: "xs:boolean" }[ai.kind] || null : null;
        },
        suggest: function () { var a = ac(); return attrValueItems(s, a && a.cls, f.name && f.name.t === "s" ? f.name.v : ""); }
      }));
    } else if (f.kind === "property") {
      put("propertySet", "sada vlastností", valueEditor({
        get: function () { return f.propertySet; }, set: function (v) { f.propertySet = v; },
        modes: ["simple", "enum", "pattern"], fixedBase: true, ph: "Pset_WallCommon",
        suggest: function () { return psetItems(s, ac()); }
      }), { help: function () { return psetLink(s, f); } });
      put("baseName", "vlastnosť", valueEditor({
        get: function () { return f.baseName; }, set: function (v) { f.baseName = v; },
        modes: ["simple", "enum", "pattern"], fixedBase: true, ph: "FireRating",
        suggest: function () { return propItems(s, f.propertySet && f.propertySet.t === "s" ? f.propertySet.v : ""); },
        onPick: function (it) {
          if (it.pset && (!f.propertySet || C.isEmpty(f.propertySet))) f.propertySet = C.simple(it.pset);
          if (it.dt && !f.dataType && !(inReq && f.cardinality === "prohibited")) f.dataType = it.dt;
          if (it.src === "bs" && inReq && !f.uri) f.uri = psUri(s, it.pset || (f.propertySet && f.propertySet.t === "s" ? f.propertySet.v : ""), it.v);
          redrawCard();
        }
      }));
      var dt = h("input", { class: "ei ei--up", value: f.dataType, placeholder: "napr. IFCLABEL", spellcheck: "false", autocomplete: "off" });
      dt.addEventListener("input", function () { f.dataType = dt.value.toUpperCase().trim(); touched(); });
      combo(dt, function () { return dataTypeItems(s, f); }, function (it) { dt.value = it.v; f.dataType = it.v; redrawCard(); });
      put("dataType", "dátový typ", dt, { help: function () { return dataTypeHelp(f); } });
      put("value", "hodnota", valueEditor({
        get: function () { return f.value; }, set: function (v) { f.value = v; },
        modes: ["none", "simple", "enum", "pattern", "bounds", "length"],
        base: function () { var t = window.IDSTypes && window.IDSTypes.get(f.dataType); return t && t.base || null; },
        suggest: function () {
          return propValueItems(s, f.propertySet && f.propertySet.t === "s" ? f.propertySet.v : "", f.baseName && f.baseName.t === "s" ? f.baseName.v : "");
        }
      }));
    } else if (f.kind === "classification") {
      put("system", "systém klasifikácie", valueEditor({
        get: function () { return f.system; }, set: function (v) { f.system = v; },
        modes: ["simple", "enum", "pattern"], fixedBase: true, ph: "napr. Uniclass 2015",
        suggest: classifItems
      }));
      put("value", "kód", valueEditor({
        get: function () { return f.value; }, set: function (v) { f.value = v; },
        modes: ["none", "simple", "enum", "pattern"], fixedBase: true, noneText: "ľubovoľný kód", ph: "napr. EF_25_10",
        suggest: function () { return classifCodeItems(f.system && f.system.t === "s" ? f.system.v : ""); }
      }), { help: "Porovnáva sa s kódom (Identification) aj s kódmi nadradených položiek." });
    } else if (f.kind === "material") {
      put("value", "materiál", valueEditor({
        get: function () { return f.value; }, set: function (v) { f.value = v; },
        modes: ["none", "simple", "enum", "pattern"], fixedBase: true, noneText: "ľubovoľný — stačí, že je priradený", ph: "napr. betón C30/37",
        suggest: materialItems
      }), { help: "Porovnáva sa s názvom aj kategóriou materiálu, vrstvy, profilu či zložky." });
    }

    if (inReq) {
      if (f.kind === "property" || f.kind === "classification" || f.kind === "material") {
        put("uri", "URI definície", textInput(function () { return f.uri; }, function (v) { f.uri = v.trim(); }, { ph: "https://identifier.buildingsmart.org/uri/…" }),
          { help: "Nepovinné — odkaz na definíciu (napr. bSDD). Pri štandardnej vlastnosti a verzii IFC 4.3 sa doplní sám. Pri kontrole modelu sa nepoužíva." });
      }
      put("instructions", "pokyny pre autora modelu", textInput(function () { return f.instructions; }, function (v) { f.instructions = v; }, { ph: "ako údaj v modeli doplniť (nepovinné)", spell: true }), { wide: true });
    }
    card.appendChild(body);
    var iss = h("div", { class: "fc__iss" });
    card.appendChild(iss);

    function redrawCard() {
      var fresh = facetCard(s, f, part, (inReq ? s.req.facets : s.app.facets).indexOf(f));
      card.replaceWith(fresh);
      touched();
    }

    live.push(function () {
      var sIdx = specIndex(s.uid), fIdx = list.indexOf(f);
      txt.textContent = inReq ? C.describeRequirement(f) : (C.appClause(f) || C.facetText(f));
      var mine = st.issues.filter(function (i) { return i.s === sIdx && i.part === part && i.f === fIdx; });
      iss.innerHTML = issuesHtml(mine, true);
      Object.keys(fields).forEach(function (k) {
        var hit = mine.filter(function (i) { return i.field === k; });
        fields[k].classList.toggle("is-bad", hit.some(function (i) { return i.lv === "err"; }));
        fields[k].classList.toggle("is-warn", !hit.some(function (i) { return i.lv === "err"; }) && hit.some(function (i) { return i.lv === "warn"; }));
      });
      card.classList.toggle("has-err", mine.some(function (i) { return i.lv === "err"; }));
    });
    return card;
  }

  function docLink(v, s) {
    if (!v || v.t !== "s" || !v.v || !window.IFCDocs) return "";
    var ver = s.ifcVersion[s.ifcVersion.length - 1] || "IFC4";
    var d = window.IFCDocs.docFor(v.v.toUpperCase(), ver);
    return d ? '<a href="' + esc(d.url) + '" target="_blank" rel="noopener noreferrer">dokumentácia ' + esc(window.IFCDocs.nameOf(v.v) || v.v) + " · " + esc(d.label) + " ↗</a>" : "";
  }
  function psetLink(s, f) {
    if (!P() || !f.propertySet || f.propertySet.t !== "s") return "";
    var ps = psFind(s, f.propertySet.v);
    if (!ps) return "";
    return '<a href="' + esc(P().docUrl(ps.name, ps.ver)) + '" target="_blank" rel="noopener noreferrer">' + esc(ps.name) +
      " v dokumentácii " + esc(C.VER_LABEL[ps.ver]) + " ↗</a>";
  }
  function dataTypeHelp(f) {
    var t = window.IDSTypes && window.IDSTypes.get(f.dataType);
    if (!t) return "Povinný, ak je zadaná hodnota. Veľkými písmenami, napr. IFCLABEL, IFCBOOLEAN, IFCLENGTHMEASURE.";
    return "Hodnota sa zapisuje ako " + (t.base || "—") + (t.unit ? ", v jednotkách SI: <b>" + esc(t.unit) + "</b>" : "") +
      (t.base === "xs:boolean" ? " — <b>true</b> alebo <b>false</b> malými písmenami" : "") + ".";
  }

  // ---------- návrhy vlastností pre triedu ----------
  function suggestPanel(s) {
    var ac = C.appClass(s);
    var b = P(), model = st.model;
    var groups = [];
    if (model) {
      var mg = [];
      model.psets.forEach(function (p, name) {
        var n = ac ? p.cls.get(ac.cls) || 0 : p.n;
        if (!n) return;
        var props = Array.from(p.props.entries()).map(function (e) { return { name: e[0], dataType: M().mainType(e[1]), n: e[1].n }; });
        mg.push({ name: name, src: "model", n: n, qto: p.qto, props: props });
      });
      mg.sort(function (a, b2) { return b2.n - a.n; });
      groups = groups.concat(mg);
    }
    if (b && ac) psMerge(s, function (v) { return b.psetsFor(ac.cls, ac.pt, v); }).forEach(function (e) {
      groups.push({ name: e.set.name, src: "bs", qto: e.set.qto, props: e.set.props, only: onlyIn(s, e.vers).replace(/^ · /, "") });
    });

    var title = ac ? "návrhy vlastností pre " + ac.cls + (ac.pt ? " / " + ac.pt : "") : "návrhy vlastností";
    var det = h("details", { class: "sg", open: !!ac && groups.length > 0 && s.req.facets.length < 3 });
    det.appendChild(h("summary", {}, [
      h("span", { class: "sg__t", text: title }),
      h("span", { class: "sg__n", text: groups.length ? groups.length + " " + plural(groups.length, "sada", "sady", "sád") +
        (model ? " · model " + groups.filter(function (g) { return g.src === "model"; }).length : "") +
        (b && ac ? " · štandard " + groups.filter(function (g) { return g.src === "bs"; }).length : "") : "" })
    ]));
    var bodyEl = h("div", { class: "sg__b" });
    det.appendChild(bodyEl);
    if (!ac) {
      bodyEl.appendChild(h("div", { class: "fcs__empty", text: "Zadajte v použiteľnosti triedu (napr. IFCWALL) — potom sa tu ponúknu sady vlastností, ktoré k nej patria podľa štandardu buildingSMART (pre verzie IFC zvolené v špecifikácii)" + (model ? " aj podľa vzorového modelu." : ". Nahratím vzorového modelu pribudnú aj vlastnosti z neho.") }));
      return det;
    }
    if (!groups.length) {
      bodyEl.appendChild(h("div", { class: "fcs__empty", text: "Pre triedu " + ac.cls + " nie sú známe žiadne sady vlastností." }));
      return det;
    }
    var q = h("input", { class: "ei sg__q", type: "search", placeholder: "filtrovať sady a vlastnosti…", spellcheck: "false" });
    var list = h("div", { class: "sg__l" });
    bodyEl.appendChild(q);
    bodyEl.appendChild(list);
    bodyEl.appendChild(h("div", { class: "ef__h", html: "Kliknutím na vlastnosť sa pridá ako povinná požiadavka s dátovým typom. <b>štandard</b> = sada podľa šablón buildingSMART pre verzie IFC špecifikácie, <b>model</b> = sada zo vzorového modelu. Vlastnosti typu odkaz IDS kontrolovať nevie, preto sa nepridávajú." }));

    function exists(pset, prop) {
      return s.req.facets.some(function (f) {
        return f.kind === "property" && f.propertySet && f.propertySet.t === "s" && f.propertySet.v === pset &&
               f.baseName && f.baseName.t === "s" && f.baseName.v === prop;
      });
    }
    function draw() {
      var qq = q.value.trim().toLowerCase();
      list.innerHTML = "";
      var shown = 0;
      groups.forEach(function (g) {
        var props = g.props.filter(function (p) { return !qq || g.name.toLowerCase().indexOf(qq) >= 0 || p.name.toLowerCase().indexOf(qq) >= 0; });
        if (!props.length) return;
        if (shown > 60) return;
        shown++;
        var grp = h("div", { class: "sg__g" });
        grp.appendChild(h("div", { class: "sg__gh" }, [
          h("span", { class: "ac__s ac__s--" + g.src, text: g.src === "bs" ? "štandard" : "model" }),
          h("span", { class: "sg__gn", text: g.name }),
          g.only ? h("span", { class: "sg__gc", text: g.only }) : null,
          g.n ? h("span", { class: "sg__gc", text: fmt(g.n) + "×" }) : null
        ]));
        var ul = h("div", { class: "sg__ps" });
        props.forEach(function (p) {
          var has = exists(g.name, p.name), ref = p.kind === "r";
          ul.appendChild(h("button", { class: "sg__p" + (has ? " is-has" : ""), type: "button", disabled: has || ref,
            title: has ? "Už je medzi požiadavkami" : ref ? "Odkaz na objekt (IfcPropertyReferenceValue) — IDS ho kontrolovať nevie" : "Pridať ako požiadavku",
            onclick: function () {
              var f = C.newFacet("property", true);
              f.propertySet = C.simple(g.name); f.baseName = C.simple(p.name); f.dataType = p.dataType || "";
              if (g.src === "bs") f.uri = psUri(s, g.name, p.name);
              s.req.facets.push(f);
              restructure();
            } }, [
            h("span", { class: "sg__pn", text: (has ? "✓ " : "+ ") + p.name }),
            h("span", { class: "sg__pt", text: ref ? "odkaz" : (p.dataType || "") + (p.values ? " · výber" : "") })
          ]));
        });
        grp.appendChild(ul);
        list.appendChild(grp);
      });
      if (!shown) list.appendChild(h("div", { class: "fcs__empty", text: "Nič nezodpovedá filtru." }));
    }
    q.addEventListener("input", draw);
    draw();
    return det;
  }

  // ---------------------------------------------------------------------------
  // Uloženie
  // ---------------------------------------------------------------------------
  function fileName() {
    if (st.name) return st.name.replace(/\.(xml|ids)$/i, "") + ".ids";
    var t = (st.doc.info.title || "poziadavky").normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
    return (t || "poziadavky") + ".ids";
  }

  function download() {
    if (!st.doc) return;
    var c = counts(st.issues);
    if (c.err && !confirm("IDS obsahuje " + c.err + " " + plural(c.err, "chybu", "chyby", "chýb") +
        " — iné nástroje ho môžu odmietnuť alebo vyhodnotiť inak. Stiahnuť napriek tomu?")) return;
    var xml = C.toXml(st.doc);
    var blob = new Blob([xml], { type: "application/xml" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fileName();
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    st.name = a.download;
    st.dirty = false;
    saveDraft();
    syncBar();
  }

  // ---------------------------------------------------------------------------
  // Väzby
  // ---------------------------------------------------------------------------
  $("fileIds").addEventListener("change", function (e) {
    var f = e.target.files && e.target.files[0];
    e.target.value = "";
    handleIdsFile(f);
  });
  $("fileIdsM").addEventListener("change", function (e) {
    var f = e.target.files && e.target.files[0];
    e.target.value = "";
    userModelFile(f);
  });
  $("idList").addEventListener("click", function (e) {
    var b = e.target.closest("[data-sel]");
    if (b) select(b.getAttribute("data-sel"));
  });
  Array.prototype.forEach.call(document.querySelectorAll("#idModes .seg__b"), function (b) {
    b.addEventListener("click", function () { setMode(b.getAttribute("data-mode")); });
  });
  var qTimer = 0;
  $("idQ").addEventListener("input", function () {
    clearTimeout(qTimer);
    qTimer = setTimeout(function () {
      st.q = $("idQ").value;
      renderList();
      if (st.mode === "read") renderPane();
    }, 120);
  });
  $("idAdd").addEventListener("click", addSpec);
  $("idOpen").addEventListener("click", function () { $("fileIds").click(); });
  $("idModelBtn").addEventListener("click", function () { $("fileIdsM").click(); });
  $("idSave").addEventListener("click", download);
  $("idClose").addEventListener("click", function () { window.IdsTool.reset(); });

  // pretiahnutie súboru IDS alebo IFC kamkoľvek na otvorený nástroj
  $("idApp").addEventListener("dragover", function (e) { e.preventDefault(); });
  $("idApp").addEventListener("drop", function (e) {
    e.preventDefault();
    var f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    if (/\.ifc$/i.test(f.name)) userModelFile(f); else handleIdsFile(f);
  });

  // Ctrl/Cmd+S stiahne IDS
  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === "s" && st.doc && $("view-ids").classList.contains("is-active")) {
      e.preventDefault();
      download();
    }
  });

  window.IdsTool = {
    syncBar: syncBar,
    // zatvorenie dokumentu IDS (tlačidlo v paneli nástroja) — vzorový model zostáva
    reset: function () {
      if (st.doc && st.dirty && !confirm("Rozpracované IDS má neuložené zmeny. Zavrieť ho? (Zostane ponúknuté ako rozpracované.)")) return;
      st.doc = null; st.name = ""; st.dirty = false; st.notes = []; st.issues = []; st.openErr = "";
      render();
    }
  };

  // spoločný model (js/ifc-session.js) — dokument IDS sa pri zatvorení modelu nemení
  if (window.IFCSession) IFCSession.register("ids", {
    load: function (file) {
      if (st.modelFile && IFCSession.sameFile(st.modelFile, file) && (st.model || st.modelBusy)) return;
      handleModelFile(file);
    },
    close: dropModel,
    hasModel: function () { return !!(st.model || st.modelBusy); }
  });

  render();
})();
