/* viewer.js — rozhranie prehliadača IFC kódu.
 * Načíta súbor, dá ho zaindexovať jadru js/ifc-code.js a zobrazí zdrojový kód
 * s farebným zvýraznením. Vykresľujú sa len viditeľné riadky (virtualizácia),
 * takže nástroj zvládne aj súbory so stovkami tisíc riadkov.
 */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var C = window.IFCCode;
  var ROW_H = 22;          // výška riadku v px (musí sedieť s .cl v styles.css)
  var PAD = 40;            // vodorovné odsadenie kódu (.lc)
  var HIT_LIMIT = 5000;    // strop pre počet nájdených riadkov

  var st = {
    file: null,           // načítaný súbor (kvôli prekliku z validácie)
    pending: null,        // cieľ, na ktorý sa má skočiť hneď po načítaní
    back: null,           // { label, go } — návrat tam, odkiaľ preklik prišiel
    name: "", size: 0, idx: null,
    visible: null,        // Int32Array indexov riadkov, alebo null = všetky
    visEntities: null,    // koľko entít prejde filtrom (null = všetky)
    filter: null,         // Set vybraných tried, alebo null = bez filtra
    sel: -1,              // vybraný príkaz (index do stmt polí)
    hits: [], hitPos: -1, // nájdené riadky (pozície vo viditeľnom zozname)
    directHit: false,     // hľadanie „#123“ skočilo rovno na entitu
    hist: [],             // história preklikov v paneli detailu
    typeQuery: "",        // text v poli „Nájsť triedu…“
    typeShown: null,      // triedy práve ponúknuté v zozname (v poradí zobrazenia)
    origArgs: new Map(),  // "príkaz:argument" → pôvodný zápis (kvôli vráteniu zmeny)
    editedStmts: new Set(),
    onlyEdited: false,    // prepínač „Upravené“ v hornej lište
    catCache: new Map(),
    charW: 7.53,
    from: -1, to: -1      // aktuálne vykreslené okno
  };

  var esc = C.esc;

  // ---- kategória triedy (farba) — počíta sa raz pre každý typ ---------------
  function catOf(type) {
    if (!type) return "other";
    var c = st.catCache.get(type);
    if (c) return c;
    var sample = st.idx && st.idx.typeSample.get(type);
    c = C.categoryOf(type, sample != null ? st.idx.stmtBody(sample) : null);
    st.catCache.set(type, c);
    return c;
  }

  // =========================================================================
  //  Načítanie súboru
  // =========================================================================
  var UPLOAD_ICON = '<svg class="drop__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 16V4m0 0L7 9m5-5l5 5"/><path d="M4 17v2a1 1 0 001 1h14a1 1 0 001-1v-2"/></svg>';

  function panel() { return $("vwPanel"); }
  function setHead(tag, title, sub) {
    panel().querySelector(".panel__tag").textContent = tag;
    $("vwTitle").textContent = title;
    $("vwSub").textContent = sub || "";
  }

  function renderDrop(errorMsg) {
    $("vwHead").hidden = false;      // úvodný popis nástroja
    panel().hidden = false;
    panel().classList.toggle("is-error", !!errorMsg);
    $("vwApp").hidden = true;
    if (window.AppBar) { AppBar.setStatus("prehliadač zdrojového kódu"); AppBar.setBadge(""); }
    setHead(errorMsg ? "chyba" : "súbor",
            errorMsg ? "súbor sa nepodarilo načítať" : "nahrajte IFC alebo STEP",
            ".ifc · .step · .stp");
    $("vwBody").innerHTML =
      (errorMsg ? '<div class="note note--bad" style="margin-bottom:12px"><span class="note__i">✕</span>' +
                  "<span>" + esc(errorMsg) + "</span></div>" : "") +
      '<div class="drop drop--tall" id="vwDrop">' + UPLOAD_ICON +
        '<div class="drop__main">' + (errorMsg ? "skúsiť iný súbor" : "presuňte sem súbor") + "</div>" +
        '<div class="drop__hint">alebo kliknite pre výber · súbor zostáva vo vašom počítači</div>' +
      "</div>";
    var dz = $("vwDrop");
    dz.addEventListener("click", function () { $("fileV").click(); });
    dz.addEventListener("dragover", function (e) { e.preventDefault(); dz.classList.add("is-over"); });
    dz.addEventListener("dragleave", function () { dz.classList.remove("is-over"); });
    dz.addEventListener("drop", function (e) {
      e.preventDefault(); dz.classList.remove("is-over");
      if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0], true);
    });
  }

  function progress(label, pct) {
    panel().classList.remove("is-error");
    setHead("súbor", pct == null ? "načítava sa" : "indexujem", pct == null ? "" : Math.round(pct * 100) + " %");
    $("vwBody").innerHTML =
      '<div class="drop drop--busy drop--tall">' +
        (pct == null ? '<div class="spinner"></div>' : "") +
        '<div class="drop__main">' + esc(label) + "</div>" +
        '<div class="drop__hint">' + esc(st.name) + " · " +
          Math.round(st.size / 1024).toLocaleString("sk-SK") + " kB</div>" +
        (pct == null ? "" : '<div class="pbar pbar--sec"><i style="width:' + Math.round(pct * 100) + '%"></i></div>') +
      "</div>";
  }

  /* fromUser — súbor vybral používateľ priamo tu: po úspešnom načítaní sa stane
     spoločným modelom pre ostatné nástroje (js/ifc-session.js). */
  function handleFile(file, fromUser) {
    st.file = file; st.name = file.name; st.size = file.size;
    progress("číta sa súbor…", null);
    var reader = new FileReader();
    reader.onload = function () {
      progress("analyzujem štruktúru súboru…", 0);
      C.indexFile(reader.result, function (p) { progress("analyzujem štruktúru súboru…", p); })
        .then(function (idx) {
          if (!idx.entityCount) {
            throw new Error("V súbore sa nenašli žiadne IFC entity v tvare #ID = TRIEDA(…). " +
                            "Skontrolujte, či ide o STEP zápis IFC a nie o zip alebo ifcXML.");
          }
          st.idx = idx; st.catCache = new Map();
          startViewer();
          if (fromUser && window.IFCSession) IFCSession.offer(file, "viewer");
        })
        .catch(function (err) { st.pending = null; renderDrop(err.message); });
    };
    reader.onerror = function () { st.pending = null; renderDrop("Chyba pri čítaní súboru."); };
    reader.readAsText(file);
  }

  // =========================================================================
  //  Spustenie prehliadača nad načítaným súborom
  // =========================================================================
  function startViewer() {
    var idx = st.idx;
    st.visible = null; st.filter = null; st.sel = -1;
    st.hits = []; st.hitPos = -1; st.hist = []; st.from = st.to = -1; st.directHit = false;
    $("vwQ").value = ""; $("vwHits").textContent = "";   // hľadanie patrí predošlému súboru
    st.origArgs = new Map(); st.editedStmts = new Set(); st.onlyEdited = false;
    updateSave();

    $("vwHead").hidden = true;       // po načítaní súboru je popis zbytočný, kód dostane viac miesta
    panel().hidden = true;
    $("vwApp").hidden = false;
    syncBar();                       // až teraz je čo do lišty napísať
    $("vwChips").innerHTML =
      '<div class="m">schéma <b>' + esc(idx.schema) + "</b></div>" +
      (idx.lengthUnit !== "?" ? '<div class="m">jednotka <b>' + esc(idx.lengthUnit) + "</b></div>"
                              : '<div class="m is-warn">jednotka neurčená</div>') +
      '<div class="m">entity <b>' + idx.entityCount.toLocaleString("sk-SK") + "</b></div>" +
      '<div class="m">triedy <b>' + idx.types.length + "</b></div>" +
      '<div class="m">' + Math.round(st.size / 1024).toLocaleString("sk-SK") + " kB</div>";

    measureChar();
    $("vwTypeQ").value = "";
    st.typeQuery = ""; st.typeShown = null;
    renderTypeList("");
    layout();
    render(true);
    showEmptyDetail();
    // prvá entita ako úvodná ukážka
    if (idx.stmtIds.length) {
      for (var i = 0; i < idx.stmtIds.length; i++) {
        if (idx.stmtIds[i] >= 0) { selectStmt(i, false, false); break; }
      }
    }
    // preklik z inej časti stránky (nález validácie) má prednosť pred ukážkou
    if (st.pending) { var t = st.pending; st.pending = null; goTarget(t); }
  }

  // =========================================================================
  //  Preklik zvonku — otvorenie konkrétnej entity (volá sa z validácie)
  // =========================================================================
  // Cieľ je buď #ID entity, alebo riadok súboru; #ID má prednosť. Keď sa nenájde
  // ani jedno, prehliadač ostane tam, kde bol, a vráti sa false.
  function goTarget(t) {
    if (!st.idx || !t) return false;
    var s = null;
    if (t.id != null && t.id >= 0) {
      var byId = st.idx.byId.get(t.id);
      if (byId != null) s = byId;
    }
    if (s == null && t.line != null && t.line >= 0 && t.line < st.idx.lineCount) {
      var byLine = st.idx.lineStmt[t.line];
      if (byLine >= 0) s = byLine;
    }
    if (s == null) {
      // ani entita, ani príkaz — aspoň sa posunieme na riadok
      if (t.line != null && t.line >= 0) {
        var r = rowOfLine(t.line);
        if (r >= 0) { scrollToRow(r, true); return true; }
      }
      return false;
    }
    // cieľ mohol byť skrytý filtrom tried alebo prepínačom „Upravené“ — preklik
    // má entitu ukázať, takže sa obmedzenie zruší
    if (rowOfLine(st.idx.stmtFrom[s]) < 0) {
      st.filter = null; st.onlyEdited = false;
      renderTypeList(st.typeQuery);
      applyFilter();
    }
    selectStmt(s, true, true);
    return true;
  }

  function sameFile(f) {
    return !!(st.file && f && st.file.name === f.name && st.file.size === f.size &&
              st.file.lastModified === f.lastModified);
  }

  /* Obsah hornej lišty patriaci tomuto nástroju: názov súboru, počet zmien,
     tlačidlo na stiahnutie upravenej kópie a návrat tam, odkiaľ preklik prišiel.
     Volá sa po načítaní súboru aj po každom prepnutí na tento nástroj (js/nav.js). */
  function syncBar() {
    if (!window.AppBar) return;
    AppBar.setStatus(st.idx ? st.name : "prehliadač zdrojového kódu");
    var n = st.origArgs.size;
    AppBar.setBadge(n ? n + (n === 1 ? " zmena" : n < 5 ? " zmeny" : " zmien") : "");
    $("vwSave").hidden = n === 0;
    if (AppBar.setBack) AppBar.setBack(st.idx && st.back ? st.back.label : "",
                                       st.back ? st.back.go : null);
  }

  function measureChar() {
    var probe = document.createElement("span");
    probe.className = "lc";
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre;padding:0";
    probe.textContent = "0123456789012345678901234567890123456789";
    $("vwCanvas").appendChild(probe);
    var w = probe.getBoundingClientRect().width / 40;
    probe.remove();
    if (w > 2) st.charW = w;
  }

  function layout() {
    var rows = visCount();
    var canvas = $("vwCanvas");
    canvas.style.height = (rows * ROW_H) + "px";
    var need = PAD + Math.min(st.idx.maxLen, 4000) * st.charW;
    canvas.style.width = Math.max(need, $("vwCode").clientWidth) + "px";
  }

  // ---- viditeľné riadky ----------------------------------------------------
  function visCount() { return st.visible ? st.visible.length : st.idx.lineCount; }
  function lineOfRow(r) { return st.visible ? st.visible[r] : r; }
  // Pozícia riadku vo viditeľnom zozname, alebo -1 ak ho skrýva filter.
  function rowOfLine(line) {
    if (!st.visible) return line;
    var lo = 0, hi = st.visible.length - 1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1, v = st.visible[mid];
      if (v === line) return mid;
      if (v < line) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }

  function applyFilter() {
    var idx = st.idx;
    var byType = st.filter && st.filter.size;
    if (!byType && !st.onlyEdited) { st.visible = null; st.visEntities = null; }
    else {
      var buf = [], ents = 0;
      for (var i = 0; i < idx.lineCount; i++) {
        var s = idx.lineStmt[i];
        if (s < 0) continue;
        if (byType && !st.filter.has(idx.stmtTypes[s])) continue;
        if (st.onlyEdited && !st.editedStmts.has(s)) continue;
        // entita sa počíta raz, aj keď je jej zápis rozpísaný na viac riadkov
        if (idx.stmtFrom[s] === i && idx.stmtIds[s] >= 0) ents++;
        buf.push(i);
      }
      st.visible = Int32Array.from(buf);
      st.visEntities = ents;
    }
    st.from = st.to = -1;
    layout();
    $("vwCode").scrollTop = 0;
    render(true);
    runSearch();      // hity sa počítajú len z viditeľných riadkov
    updateFilterLabel();
  }

  // =========================================================================
  //  Vykresľovanie kódu (virtualizácia)
  // =========================================================================
  function render(force) {
    if (!st.idx) return;
    var idx = st.idx, code = $("vwCode");
    var rows = visCount();
    var first = Math.max(0, Math.floor(code.scrollTop / ROW_H) - 12);
    var last = Math.min(rows - 1, first + Math.ceil(code.clientHeight / ROW_H) + 24);
    if (!force && first === st.from && last === st.to) return;
    st.from = first; st.to = last;

    var html = "";
    for (var r = first; r <= last; r++) {
      var li = lineOfRow(r);
      var line = idx.lines[li];
      var s = idx.lineStmt[li];
      var isStart = s >= 0 && idx.stmtFrom[s] === li && idx.stmtIds[s] >= 0;
      var cls = "cl";
      if (s >= 0 && st.editedStmts.has(s)) cls += " is-edited";
      if (s >= 0 && s === st.sel) cls += " is-sel";
      if (st.hitLines && st.hitLines.has(li)) cls += (st.hitPos >= 0 && lineOfRow(st.hits[st.hitPos]) === li) ? " is-cur" : " is-hit";
      html += '<div class="' + cls + '" style="top:' + (r * ROW_H) + 'px" data-line="' + li + '">' +
                '<span class="lc">' +
                  C.tokenizeLine(line, {
                    inString: !!idx.startsInStr[li],
                    isStart: isStart,
                    mainCat: "kc-" + (s >= 0 ? catOf(idx.stmtTypes[s]) : "other")
                  }) +
                "</span>" +
              "</div>";
    }
    $("vwRows").innerHTML = html;
    syncEmpty();
  }

  // Prázdny stav plochy s kódom — filter alebo hľadanie nič nenechali.
  function syncEmpty() {
    var box = $("vwEmpty");
    if (!box) return;
    var q = $("vwQ").value.trim();
    var nFilter = st.filter ? st.filter.size : 0;
    var noRows = visCount() === 0;
    var noHits = !noRows && !!q && !st.directHit && st.hits.length === 0;
    $("vwQ").parentNode.classList.toggle("is-empty", noHits);
    // plocha s kódom sa prázdnym stavom nahradí, nie prekryje
    $("vwCanvas").hidden = noRows || noHits;
    if (!noRows && !noHits) { box.hidden = true; box.innerHTML = ""; return; }
    $("vwCode").scrollTop = 0;

    var why = noRows
      ? (st.onlyEdited ? "Zobrazujú sa len upravené entity a filter tried ich všetky odfiltroval."
                       : "Vybrané triedy sa v tomto súbore nevyskytujú.")
      : "Hľadá sa len medzi <b>zobrazenými</b> entitami." +
        (nFilter ? " Zapnuté sú " + nFilter + " triedy — zrušte filter alebo hľadajte inak." : "");

    box.hidden = false;
    box.innerHTML =
      "<h3>" + (noRows ? "žiadna zobrazená entita" : "žiadna entita nezodpovedá hľadaniu") + "</h3>" +
      "<p>" + why + "</p>" +
      '<div class="row">' +
        (nFilter ? '<button class="btn btn--sm" data-clear="filter">zrušiť filter tried</button>' : "") +
        (q ? '<button class="btn btn--sm btn--ghost" data-clear="query">vymazať hľadanie</button>' : "") +
        (st.onlyEdited ? '<button class="btn btn--sm btn--ghost" data-clear="edited">zobraziť všetky entity</button>' : "") +
      "</div>";
  }

  function scrollToRow(r, center) {
    var code = $("vwCode");
    var y = r * ROW_H;
    if (center) code.scrollTop = Math.max(0, y - code.clientHeight / 2);
    else if (y < code.scrollTop + ROW_H * 2 || y > code.scrollTop + code.clientHeight - ROW_H * 3) {
      code.scrollTop = Math.max(0, y - code.clientHeight / 3);
    }
    render(true);
  }

  // =========================================================================
  //  Výber entity a panel detailu
  // =========================================================================
  function selectStmt(sIdx, push, scroll) {
    if (sIdx == null || sIdx < 0) return;
    if (push && st.sel >= 0 && st.sel !== sIdx) st.hist.push(st.sel);
    st.sel = sIdx;
    if (scroll !== false) {
      var r = rowOfLine(st.idx.stmtFrom[sIdx]);
      if (r >= 0) scrollToRow(r, true);
    }
    render(true);
    renderDetail(sIdx);
  }

  function selectId(id, push) {
    var s = st.idx.byId.get(id);
    if (s == null) return;
    selectStmt(s, push !== false, true);
  }

  function showEmptyDetail() {
    $("vwSide").innerHTML =
      '<div class="dt__sec" style="border-top:none;margin-top:0;padding-top:0">detail entity</div>' +
      '<div class="dt dt--empty">' +
        "<p>Kliknite na ktorúkoľvek entitu v kóde.</p>" +
        "<p>Zobrazí sa rozpis jej atribútov podľa IFC schémy, property sety a zoznam entít, ktoré sa na ňu odkazujú.</p>" +
      "</div>";
  }

  function entityLabel(sIdx) {
    var idx = st.idx, type = idx.stmtTypes[sIdx];
    var args = C.splitArgs(idx.stmtBody(sIdx));
    var nm = "";
    if (args.length >= 3 && /^'[0-9A-Za-z_$]{22}'$/.test((args[0] || "").trim()) && (args[2] || "")[0] === "'") {
      nm = C.decodeIfcText(args[2]);
    } else if ((args[0] || "")[0] === "'" && /^IFC(MATERIAL|PROPERTY|QUANTITY)/.test(type)) {
      nm = C.decodeIfcText(args[0]);
    }
    return { type: type, name: nm, args: args };
  }

  // ---- odkazy do dokumentácie buildingSMART --------------------------------
  // Verzia dokumentácie sa riadi schémou zo súboru (FILE_SCHEMA).
  function docInfo(type) {
    return window.IFCDocs && st.idx ? window.IFCDocs.docFor(type, st.idx.schema) : null;
  }
  function docLink(type, cls, text) {
    var label = esc(text || type), d = docInfo(type);
    if (!d) return '<span class="' + cls + '" title="Táto trieda nie je v dokumentácii buildingSMART">' + label + "</span>";
    return '<a class="' + cls + ' doclink" href="' + esc(d.url) + '" target="_blank" rel="noopener noreferrer" title="' +
             "Otvoriť dokumentáciu buildingSMART · " + esc(d.label) +
             (d.exact ? "" : " — trieda nie je v schéme tohto súboru") + '">' +
             label + '<span class="doclink__x" aria-hidden="true">↗</span></a>';
  }
  /* Odkaz na neoficiálny český preklad (ifc.ardit.cz). Ponúka sa len pri súboroch
     so schémou IFC4X3_ADD2 — pre triedy, property sety, veličiny a číselníky, ktoré tam sú.
     Ak heslo na stránke nie je, nevráti sa nič a rozloženie ostáva nezmenené. */
  function czLink(name, cls) {
    var d = window.IFCDocsCZ && st.idx ? window.IFCDocsCZ.find(name, st.idx.schema) : null;
    if (!d) return "";
    return '<a class="czlink' + (cls ? " " + cls : "") + '" href="' + esc(d.url) +
             '" target="_blank" rel="noopener noreferrer" title="' +
             "Otvoriť český preklad na ifc.ardit.cz · " + esc(d.name) + '">' +
             'CZ<span class="doclink__x" aria-hidden="true">↗</span></a>';
  }

  // Upozornenie, že odkaz vedie do dokumentácie inej verzie IFC, než hlási súbor.
  // Pri zhode so schémou súboru sa nič nezobrazuje — to je bežný stav.
  function docNote(type) {
    var d = docInfo(type);
    if (!d || d.exact) return "";
    return '<span class="dt__doc is-other" title="Táto trieda v schéme súboru nie je">' +
           esc(d.label) + " · iná verzia</span>";
  }

  function refChip(id) {
    var s = st.idx.byId.get(id);
    if (s == null) return '<span class="reflink is-dead" title="cieľ neexistuje">#' + id + "</span>";
    var l = entityLabel(s);
    return '<button class="reflink kc-' + catOf(l.type) + '" data-goid="' + id + '">' +
             "#" + id + ' <span class="rl__t">' + esc(l.type.replace(/^IFC/, "")) + "</span>" +
             (l.name ? ' <span class="rl__n">' + esc(trunc(l.name, 26)) + "</span>" : "") +
           "</button>";
  }
  function trunc(s, n) { return s.length > n ? s.slice(0, n - 1) + "…" : s; }

  /* Vykreslenie hodnoty. hideType=true potlačí názov dátového typu, v ktorom je
     hodnota zabalená (v tabuľke property setov je zbytočný). */
  function valHTML(raw, depth, hideType) {
    var v = (raw == null ? "" : String(raw)).trim();
    depth = depth || 0;
    if (v === "") return '<i class="t-nil">—</i>';
    if (v === "$") return '<i class="t-nil">nezadané</i>';
    if (v === "*") return '<i class="t-nil">odvodené (*)</i>';
    if (/^#\d+$/.test(v)) return refChip(+v.slice(1));
    if (v[0] === "'") return '<span class="t-str">' + esc(C.decodeIfcText(v)) + "</span>";
    if (/^\.[A-Za-z_][A-Za-z0-9_]*\.$/.test(v)) return '<span class="t-enum">' + esc(v.slice(1, -1)) + "</span>";
    if (v[0] === "(") {
      var items = C.splitTopLevel(v.slice(1, v.length - 1));
      if (!items.length) return '<i class="t-nil">prázdny zoznam</i>';
      var allRefs = items.every(function (x) { return /^#\d+$/.test(x); });
      if (allRefs && depth === 0) {
        var shown = items.slice(0, 12).map(function (x) { return refChip(+x.slice(1)); }).join("");
        return '<span class="cnt">' + items.length + ' položiek</span><div class="vlist">' + shown +
               (items.length > 12 ? '<span class="more">+ ' + (items.length - 12) + " ďalších</span>" : "") + "</div>";
      }
      return '<span class="cnt">' + items.length + " položiek</span> " +
             '<span class="t-num">' + esc(trunc(v, 160)) + "</span>";
    }
    var m = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/.exec(v);
    if (m) return valHTML(m[2], depth + 1, hideType) +
                  (hideType ? "" : ' <span class="wrapt">' + esc(m[1]) + "</span>");
    if (/^[-+.\d]/.test(v)) return '<span class="t-num">' + esc(v) + "</span>";
    return esc(v);
  }

  // Príkazy, ktoré sa odkazujú na dané #ID (prehľadanie riadkov, bez indexu).
  function findReferrers(id, self, cap) {
    var idx = st.idx, needle = "#" + id, out = [], seen = new Set();
    for (var i = 0; i < idx.lineCount && out.length < cap; i++) {
      var line = idx.lines[i], p = line.indexOf(needle);
      while (p >= 0) {
        var after = line.charCodeAt(p + needle.length);
        if (!(after >= 48 && after <= 57)) {
          var s = idx.lineStmt[i];
          if (s >= 0 && s !== self && !seen.has(s)) { seen.add(s); out.push(s); }
          break;
        }
        p = line.indexOf(needle, p + 1);
      }
    }
    return out;
  }

  // Property sety a veličiny naviazané na vybraný objekt.
  function psetsFor(sIdx, referrers) {
    var idx = st.idx, out = [];
    var myId = idx.stmtIds[sIdx];
    var mine = new RegExp("#" + myId + "(?![0-9])");
    referrers.forEach(function (r) {
      if (idx.stmtTypes[r] !== "IFCRELDEFINESBYPROPERTIES") return;
      var a = C.splitArgs(idx.stmtBody(r));
      var related = a[4] || "", pset = (a[5] || "").trim();
      if (!mine.test(related)) return;
      var pi = /^#(\d+)$/.exec(pset) ? idx.byId.get(+pset.slice(1)) : null;
      if (pi == null) return;
      var pa = C.splitArgs(idx.stmtBody(pi));
      var ptype = idx.stmtTypes[pi];
      var listRaw = ptype === "IFCELEMENTQUANTITY" ? (pa[5] || "") : (pa[4] || "");
      var props = [];
      C.splitTopLevel(listRaw.replace(/^\(|\)$/g, "")).forEach(function (ref) {
        var mm = /^#(\d+)$/.exec(ref.trim());
        if (!mm) return;
        var qi = idx.byId.get(+mm[1]);
        if (qi == null) return;
        var qa = C.splitArgs(idx.stmtBody(qi)), qt = idx.stmtTypes[qi];
        var value = qt === "IFCPROPERTYSINGLEVALUE" ? qa[2]
                  : /^IFCQUANTITY/.test(qt) ? qa[3]
                  : qt === "IFCPROPERTYENUMERATEDVALUE" ? qa[2]
                  : qt === "IFCPROPERTYLISTVALUE" ? qa[2]
                  : qa[2];
        // názov číselníka (PEnum_…) nesie až entita IFCPROPERTYENUMERATION, na ktorú
        // sa hodnota odkazuje — bez nej sa na preklad číselníka odkázať nedá
        var enumName = "";
        if (qt === "IFCPROPERTYENUMERATEDVALUE") {
          var er = /^#(\d+)$/.exec((qa[3] || "").trim());
          var ei = er ? idx.byId.get(+er[1]) : null;
          if (ei != null && idx.stmtTypes[ei] === "IFCPROPERTYENUMERATION") {
            enumName = C.decodeIfcText(C.splitArgs(idx.stmtBody(ei))[0] || "");
          }
        }
        props.push({ name: C.decodeIfcText(qa[0] || ""), value: value, id: +mm[1], type: qt, enumName: enumName });
      });
      out.push({ name: C.decodeIfcText(pa[2] || ""), id: idx.stmtIds[pi], type: ptype, props: props });
    });
    return out;
  }

  // ---- materiál a klasifikácia (js/ifc-assoc.js) --------------------------
  function assocVal(raw) {
    var t = String(raw == null ? "" : raw).trim();
    if (t === "" || t === "$" || t === "*") return null;
    if (/^#\d+$/.test(t)) return +t.slice(1);
    if (t[0] === "(") return (C.listItems(t) || []).map(assocVal);
    var v = C.classifyValue(t);
    if (v.kind === "number") return +v.value;
    if (v.kind === "text" || v.kind === "enum") return v.value;
    return t;
  }
  function assocGet(id) {
    var idx = st.idx, s = idx.byId.get(id);
    if (s == null) return null;
    var t = idx.stmtTypes[s], args = null;
    return { type: t, a: function (n) {
      var p = window.IFCAssoc.pos(t, n);
      if (p < 0) return null;
      args = args || C.splitArgs(idx.stmtBody(s));
      return assocVal(args[p]);
    } };
  }
  /* Materiál a klasifikácia objektu — vlastné aj zdedené z typu (IfcRelDefinesByType). */
  function assocFor(id, refs) {
    var A = window.IFCAssoc, idx = st.idx;
    if (!A) return null;
    function relIds(list) {
      return list.filter(function (r) { return A.REL_TYPES.indexOf(idx.stmtTypes[r]) >= 0; })
                 .map(function (r) { return idx.stmtIds[r]; });
    }
    var res = A.describe(assocGet, relIds(refs), id);
    if (res.typeId != null && idx.byId.has(res.typeId)) {
      var ts = idx.byId.get(res.typeId);
      var tr = A.describe(assocGet, relIds(findReferrers(res.typeId, ts, 400)), res.typeId);
      tr.materials.forEach(function (x) { x.fromType = res.typeId; res.materials.push(x); });
      tr.classes.forEach(function (x) { x.fromType = res.typeId; res.classes.push(x); });
    }
    return res;
  }
  function goBtn(cls, id, type, label) {
    return '<button class="' + cls + '" data-goid="' + id + '" title="Zobraziť entitu #' + id + " · " + esc(type) + '">' + esc(label) + "</button>";
  }
  function fromTypeTag(x) {
    return x.fromType != null
      ? '<button class="pset__t pset__from" data-goid="' + x.fromType + '" title="Priradené typovému objektu #' + x.fromType + '">z typu</button>' : "";
  }
  function assocHTML(as) {
    var h = "";
    if (as.materials.length) {
      h += '<div class="dt__sub">Materiál</div>' + as.materials.map(function (mt) {
        var head = mt.name || mt.type.replace(/^IFC/, "Ifc");
        var rows = mt.rows.map(function (r) {
          return '<div class="pr"><span class="pr__n">' + goBtn("pr__go", r.id, r.type, r.name) +
                   (r.layer && r.layer !== r.name ? ' <span class="pr__s">' + esc(r.layer) + "</span>" : "") + "</span>" +
                 '<span class="pr__v">' + esc(r.value || "") + "</span></div>";
        }).join("");
        var note = [];
        if (mt.via) note.push('cez ' + goBtn("pr__go", mt.via.id, mt.via.type, mt.via.type.replace(/^IFC/, "Ifc")));
        if (mt.note) note.push(esc(mt.note));
        return '<div class="pset"><div class="pset__h">' + goBtn("pset__go", mt.id, mt.type, head) +
                 '<span class="pset__id">#' + mt.id + "</span>" +
                 docLink(mt.type, "pset__t", mt.type.replace(/^IFC/, "")) + fromTypeTag(mt) + "</div>" +
               rows + (note.length ? '<div class="pr pr--note">' + note.join(" · ") + "</div>" : "") + "</div>";
      }).join("");
    }
    if (as.classes.length) {
      h += '<div class="dt__sub">Klasifikácia</div>' + as.classes.map(function (c) {
        var sys = c.system || "(systém neuvedený)";
        var head = c.sysId != null ? goBtn("pset__go", c.sysId, "IFCCLASSIFICATION", sys) : '<span>' + esc(sys) + "</span>";
        var rows = c.path.map(function (p) {
          return '<div class="pr pr--path"><span class="pr__n">' + goBtn("pr__go", p.id, "IFCCLASSIFICATIONREFERENCE", p.code || "—") + "</span>" +
                 '<span class="pr__v">' + esc(p.name) + "</span></div>";
        }).join("");
        if (c.type !== "IFCCLASSIFICATION") rows += '<div class="pr"><span class="pr__n">' + goBtn("pr__go", c.id, c.type, c.code || "(bez kódu)") + "</span>" +
                 '<span class="pr__v">' + esc(c.name) + "</span></div>";
        return '<div class="pset"><div class="pset__h">' + head +
                 (c.edition ? '<span class="pset__id">' + esc(c.edition) + "</span>" : "") +
                 docLink(c.type, "pset__t", c.type.replace(/^IFC/, "")) + fromTypeTag(c) + "</div>" + rows + "</div>";
      }).join("");
    }
    return h;
  }

  function renderDetail(sIdx) {
    var idx = st.idx, side = $("vwSide");
    var id = idx.stmtIds[sIdx], type = idx.stmtTypes[sIdx];
    var body = idx.stmtBody(sIdx);
    var args = C.splitArgs(body);
    var cat = catOf(type);
    var an = C.attrNames(type, args, idx.schema);
    // odkiaľ sú názvy atribútov — pri inej verzii schémy alebo odhade to treba povedať
    var anNote = an.exact ? ""
      : an.version ? ' <span class="dt__doc is-other" title="Táto trieda nie je v schéme súboru, názvy sú z inej verzie IFC">názvy podľa ' + esc(an.version) + "</span>"
                   : ' <span class="dt__doc is-other" title="Trieda nie je v žiadnej podporovanej schéme IFC — názvy sú odhadnuté podľa štruktúry entity">odhad</span>';

    var rows = args.map(function (a, i) {
      var nm = an.names[i];
      var info = C.classifyValue(a);
      var ki = kindAt(an, i);
      var can = canEdit(info, nm, ki, a);
      var changed = st.origArgs.has(sIdx + ":" + i);
      var tip = "Upraviť hodnotu" + (ki && KIND_LABEL[ki.kind] ? " (" + KIND_LABEL[ki.kind] + ")" : "");
      var vh = valHTML(a);
      // dátový typ sa píše za hodnotu; ak už hodnota nesie vlastný obal
      // (napr. IFCLABEL('W-01')), deklarovaný typ sa neopakuje
      var dtype = an.types && an.types[i];
      var typeHTML = (dtype && vh.indexOf('class="wrapt"') < 0)
        ? ' <span class="at__t" title="dátový typ podľa schémy">' + esc(dtype) + "</span>" : "";
      return '<div class="at' + (changed ? " is-edited" : "") + '" data-ai="' + i + '">' +
               '<div class="at__n"><span class="at__i">' + (i + 1) + "</span>" +
                 (nm ? esc(nm)
                     : '<span class="at__unk">atribút ' + (i + 1) + "</span>") +
                 (changed ? ' <button class="at__undo" data-undo="' + i + '" title="Vrátiť pôvodnú hodnotu">vrátiť</button>' : "") +
               "</div>" +
               '<div class="at__v" data-vi="' + i + '">' +
                 '<span class="at__val">' + vh + typeHTML + "</span>" +
                 (can ? ' <button class="at__edit" data-edit="' + i + '" title="' + esc(tip) + '">✎</button>' : "") +
               "</div>" +
             "</div>";
    }).join("");

    var html =
      '<div class="dt">' +
        '<div class="dt__head">' +
          (id >= 0 ? '<span class="dt__id">#' + id + "</span>" : "") +
          docLink(type, "dt__type kc-" + cat) +
          czLink(type) +
          (st.hist.length ? '<button class="dt__back" id="dtBack" title="Späť na predchádzajúcu entitu">← späť</button>' : "") +
        "</div>" +
        // kategória triedy patrí pod jej názov — v hlavičke by tlačidlo „späť“
        // odsúvala tým viac, čím dlhší je názov triedy
        '<div class="dt__cat kc-' + cat + '">' + esc(C.categoryLabel(cat)) + "</div>" +
        '<div class="dt__meta">' +
          (id >= 0 ? '<button class="linkbtn" id="dtGoto">zobraziť v kóde</button>' : "") +
          '<span class="dt__where">' + args.length + " atribútov</span>" +
          docNote(type) +
          '<span class="dt__hint" id="dtHint"></span>' +
        "</div>" +
        (args.length ? '<div class="dt__sec">atribúty <span>' + args.length + "</span>" + anNote + "</div>" +
                       '<div class="dt__attrs">' + rows + "</div>"
                     : '<div class="dt__sec">atribúty</div><div class="dt__none">bez argumentov</div>') +
        '<div class="dt__sec">materiál, klasifikácia a vlastnosti</div>' +
        '<div id="dtRefs"><button class="btn btn--ghost btn--sm" id="dtScan">nájsť materiál, klasifikáciu, property sety a odkazy</button></div>' +
      "</div>";
    side.innerHTML = html;
    side.scrollTop = 0;

    var back = $("dtBack");
    if (back) back.addEventListener("click", function () {
      var prev = st.hist.pop();
      if (prev != null) selectStmt(prev, false, true);
    });
    var goto = $("dtGoto");
    if (goto) goto.addEventListener("click", function () {
      var r = rowOfLine(idx.stmtFrom[sIdx]);
      if (r >= 0) { scrollToRow(r, true); $("dtHint").textContent = ""; }
      else $("dtHint").textContent = "entitu skrýva filter tried";
    });
    var scan = $("dtScan");
    if (scan) scan.addEventListener("click", function () { scanRelations(sIdx); });
    if (id >= 0 && idx.lineCount < 120000) scanRelations(sIdx);   // pri menších súboroch rovno
  }

  // =========================================================================
  //  Úprava hodnôt atribútov
  //  Editovateľné sú len jednoduché hodnoty; odkazy (#123), odvodené (*),
  //  nezadané ($), zoznamy a vlastné ID entity zostávajú nemenné.
  // =========================================================================
  var EDITABLE = { text: 1, number: 1, enum: 1 };
  var KIND_LABEL = { text: "text", number: "číslo", int: "celé číslo", bool: "áno/nie",
                     logical: "áno/nie/neznáme", enum: "výčtová hodnota", list: "zoznam hodnôt" };

  // Zoznam sa dá upraviť, ak sú všetky jeho položky jednoduché hodnoty očakávaného druhu.
  function listEditable(raw, ki) {
    var items = C.listItems(raw);
    if (!items) return false;
    var want = ki.item.kind === "text" ? "text"
             : (ki.item.kind === "number" || ki.item.kind === "int") ? "number" : "enum";
    return items.every(function (it) { return C.classifyValue(it).kind === want; });
  }

  // GlobalId je totožnosť objektu (na ňu sa viažu iné nástroje aj BCF) — neupravuje sa.
  function isIdentity(info, name) {
    return info.kind === "text" && (name === "GlobalId" || /^[0-9A-Za-z_$]{22}$/.test(info.value));
  }
  // Dátový typ atribútu podľa schémy (potrebný pre výber z výčtu a pre prázdne hodnoty).
  function kindAt(an, i) {
    var A = window.IFCAttrs;
    return A && an.kinds ? A.kindInfo(an.kinds[i]) : null;
  }
  function canEdit(info, name, ki, raw) {
    if (isIdentity(info, name)) return false;
    if (ki && ki.kind === "list") return info.kind === "unset" || listEditable(raw, ki);
    if (EDITABLE[info.kind]) return true;
    // nezadanú hodnotu vieme doplniť len vtedy, keď zo schémy poznáme jej typ
    return info.kind === "unset" && !!ki && !!KIND_LABEL[ki.kind];
  }

  // Povolené hodnoty pre výber zo zoznamu; null = voľný zápis.
  function enumChoices(ki, info) {
    var A = window.IFCAttrs, vals = null;
    if (ki && ki.kind === "enum" && A) vals = A.enumValues(ki.enumName, st.idx.schema);
    else if (ki && ki.kind === "bool") vals = ["T", "F"];
    else if (ki && ki.kind === "logical") vals = ["T", "F", "U"];
    // hodnota zabalená v dátovom type (typicky NominalValue property setu)
    if (!vals && info.wrap === "IFCBOOLEAN") vals = ["T", "F"];
    if (!vals && info.wrap === "IFCLOGICAL") vals = ["T", "F", "U"];
    if (!vals && info.wrap && A) vals = A.enumValues(info.wrap, st.idx.schema);
    if (!vals || !vals.length) return null;
    vals = vals.slice();
    if (info.kind === "enum" && info.value && vals.indexOf(info.value) < 0) vals.unshift(info.value);
    return vals;
  }

  function beginEdit(sIdx, i) {
    if (sIdx !== st.sel) return;
    var args = C.splitArgs(st.idx.stmtBody(sIdx));
    var info = C.classifyValue(args[i]);
    var an = C.attrNames(st.idx.stmtTypes[sIdx], args, st.idx.schema);
    var ki = kindAt(an, i);
    if (!canEdit(info, an.names[i], ki)) return;

    var cell = $("vwSide").querySelector('.at__v[data-vi="' + i + '"]');
    if (!cell) return;

    if (ki && ki.kind === "list") { editList(sIdx, i, args[i], ki, cell); return; }

    // pri prázdnej hodnote určuje spôsob zápisu schéma
    var wasUnset = info.kind === "unset";
    if (wasUnset) {
      info = ki.kind === "text" ? { kind: "text", value: "", wrap: "" }
           : ki.kind === "number" ? { kind: "number", value: "", real: true, wrap: "" }
           : ki.kind === "int" ? { kind: "number", value: "", int: true, wrap: "" }
           : { kind: "enum", value: "", wrap: "" };
    } else if (ki && info.kind === "number") {
      info.real = ki.kind === "number"; info.int = ki.kind === "int";
    }
    var optional = !ki || ki.optional;
    var choices = info.kind === "enum" ? enumChoices(ki, info) : null;

    if (choices) {
      cell.innerHTML =
        '<div class="ed">' +
          '<select class="ed__sel">' +
            (optional ? '<option value="">(nezadané)</option>' : "") +
            choices.map(function (v) {
              return '<option value="' + esc(v) + '"' + (v === info.value ? " selected" : "") + ">" + esc(v) + "</option>";
            }).join("") +
          "</select>" +
          '<button class="ed__ok" title="Uložiť">✓</button>' +
          '<button class="ed__no" title="Zrušiť (Esc)">✗</button>' +
        "</div>" +
        '<div class="ed__err" hidden></div>';
    } else {
      var hint = KIND_LABEL[ki ? ki.kind : info.kind] || "hodnota";
      cell.innerHTML =
        '<div class="ed">' +
          '<input class="ed__in" type="text" spellcheck="false" placeholder="' + esc(hint) + (optional ? " · prázdne = nezadané" : "") + '">' +
          '<button class="ed__ok" title="Uložiť (Enter)">✓</button>' +
          '<button class="ed__no" title="Zrušiť (Esc)">✗</button>' +
        "</div>" +
        '<div class="ed__err" hidden></div>';
    }

    // popis, ako sa hodnota do súboru zapíše
    var kk = ki ? ki.kind : info.kind;
    var howto = kk === "text" ? "Text sa zapíše v apostrofoch, diakritiku aj apostrofy zakóduje nástroj."
              : kk === "int" ? "Celé číslo, bez desatinnej časti."
              : kk === "number" ? "Desatinná bodka aj čiarka; reálne číslo dostane bodku (3000 → 3000.)."
              : choices ? "Vyberte jednu z hodnôt povolených schémou."
              : "Výčtová hodnota bez bodiek, zapíše sa veľkými písmenami (.HODNOTA.).";
    if (optional) howto += choices ? "" : " Prázdne pole = nezadané ($).";
    cell.insertAdjacentHTML("beforeend", '<div class="ed__how">' + esc(howto) + "</div>" +
                                         '<div class="ed__prev"></div>');

    var field = cell.querySelector(choices ? ".ed__sel" : ".ed__in");
    if (!choices) { field.value = info.value; field.select(); }
    field.focus();

    function fail(msg) {
      var box = cell.querySelector(".ed__err");
      box.hidden = false; box.textContent = msg;
      field.focus();
    }
    function compose() {
      var v = String(field.value);
      if (v.trim() === "") {
        return optional ? { raw: "$" } : { error: "Tento atribút je v schéme povinný, prázdny byť nemôže." };
      }
      return C.serializeValue(info, v);
    }
    function preview() {
      var res = compose(), box = cell.querySelector(".ed__prev"), err = cell.querySelector(".ed__err");
      if (res.error) { box.innerHTML = ""; }
      else { box.innerHTML = "Zapíše sa ako <code>" + esc(res.raw) + "</code>"; err.hidden = true; }
    }
    function save() {
      var res = compose();
      if (res.error) { fail(res.error); return; }
      applyRaw(sIdx, i, res.raw, false, fail);
    }
    preview();
    cell.querySelector(".ed__ok").addEventListener("click", save);
    cell.querySelector(".ed__no").addEventListener("click", function () { renderDetail(sIdx); });
    field.addEventListener(choices ? "change" : "input", choices ? save : preview);
    field.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); save(); }
      else if (e.key === "Escape") { e.preventDefault(); renderDetail(sIdx); }
    });
  }

  /* Editor zoznamu jednoduchých hodnôt (napr. OPTIONAL LIST [1:?] OF IfcLabel).
     Každá položka je na samostatnom riadku; pod poľom je popis zápisu aj živý
     náhľad toho, ako bude hodnota v súbore naozaj vyzerať. */
  function editList(sIdx, i, raw, ki, cell) {
    var itemKind = ki.item.kind;
    var itemInfo = itemKind === "text" ? { kind: "text", wrap: "" }
                 : itemKind === "int" ? { kind: "number", int: true, wrap: "" }
                 : itemKind === "number" ? { kind: "number", real: true, wrap: "" }
                 : { kind: "enum", wrap: "" };
    var allowed = (itemKind === "enum" && window.IFCAttrs)
      ? window.IFCAttrs.enumValues(ki.item.enumName, st.idx.schema)
      : (itemKind === "bool" ? ["T", "F"] : itemKind === "logical" ? ["T", "F", "U"] : null);

    var items = C.listItems(raw) || [];
    var lines = items.map(function (it) {
      var v = C.classifyValue(it);
      return v.kind === "text" ? v.value : v.value != null ? v.value : it;
    });

    var howto = itemKind === "text"
        ? "Každá hodnota na samostatný riadok. Apostrofy aj diakritiku zapíše nástroj sám."
      : itemKind === "enum"
        ? "Každá hodnota na samostatný riadok, bez bodiek." + (allowed ? " Povolené: " + allowed.join(", ") + "." : "")
      : itemKind === "int"
        ? "Každé celé číslo na samostatný riadok."
        : "Každé číslo na samostatný riadok (desatinná bodka aj čiarka).";
    var rules = (ki.min > 0 ? "Zoznam musí mať aspoň " + ki.min + (ki.min === 1 ? " položku. " : " položky. ") : "") +
                (ki.optional ? "Prázdny zoznam = nezadané ($)." : "");

    cell.innerHTML =
      '<div class="ed ed--list">' +
        '<textarea class="ed__area" rows="' + Math.min(8, Math.max(3, lines.length + 1)) + '" spellcheck="false"></textarea>' +
        '<div class="ed__btns">' +
          '<button class="ed__ok" title="Uložiť (Ctrl+Enter)">✓</button>' +
          '<button class="ed__no" title="Zrušiť (Esc)">✗</button>' +
        "</div>" +
      "</div>" +
      '<div class="ed__how">' + esc(howto) + (rules ? " " + esc(rules) : "") + "</div>" +
      '<div class="ed__prev"></div>' +
      '<div class="ed__err" hidden></div>';

    var area = cell.querySelector(".ed__area");
    area.value = lines.join("\n");
    area.focus();

    function values() {
      return area.value.split("\n").map(function (x) { return x.trim(); })
                 .filter(function (x) { return x !== ""; });
    }
    function compose() {
      var vals = values();
      if (!vals.length) {
        if (ki.optional) return { raw: "$" };
        return { error: "Tento zoznam je v schéme povinný — zadajte aspoň " + Math.max(1, ki.min) + " hodnotu." };
      }
      if (vals.length < ki.min) return { error: "Zoznam musí mať aspoň " + ki.min + " položiek, zadané sú " + vals.length + "." };
      if (allowed) {
        for (var n = 0; n < vals.length; n++) {
          if (allowed.indexOf(vals[n].toUpperCase()) < 0)
            return { error: "Riadok " + (n + 1) + ": „" + vals[n] + "“ nie je povolená hodnota. Povolené: " + allowed.join(", ") + "." };
        }
      }
      return C.serializeList(itemInfo, vals);
    }
    function preview() {
      var res = compose();
      var box = cell.querySelector(".ed__prev"), err = cell.querySelector(".ed__err");
      if (res.error) { box.innerHTML = ""; err.hidden = false; err.textContent = res.error; }
      else { box.innerHTML = "Zapíše sa ako <code>" + esc(res.raw) + "</code>"; err.hidden = true; }
    }
    function save() {
      var res = compose();
      if (res.error) { preview(); area.focus(); return; }
      applyRaw(sIdx, i, res.raw, false, function (m) {
        var err = cell.querySelector(".ed__err"); err.hidden = false; err.textContent = m;
      });
    }
    preview();
    area.addEventListener("input", preview);
    area.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
      else if (e.key === "Escape") { e.preventDefault(); renderDetail(sIdx); }
    });
    cell.querySelector(".ed__ok").addEventListener("click", save);
    cell.querySelector(".ed__no").addEventListener("click", function () { renderDetail(sIdx); });
  }

  // Zapíše nový zápis argumentu do riadkov súboru.
  function applyRaw(sIdx, i, raw, isUndo, fail) {
    var idx = st.idx, from = idx.stmtFrom[sIdx], to = idx.stmtTo[sIdx];
    var key = sIdx + ":" + i;
    var orig = st.origArgs.has(key) ? st.origArgs.get(key) : C.splitArgs(idx.stmtBody(sIdx))[i];
    var newText;
    try { newText = C.replaceArg(idx.stmtText(sIdx), i, raw); }
    catch (e) { if (fail) fail("Zápis sa nepodarilo upraviť: " + e.message); return; }

    idx.lines[from] = newText + ";";
    for (var j = from + 1; j <= to; j++) idx.lines[j] = "";

    if (isUndo || raw.trim() === String(orig).trim()) {
      st.origArgs.delete(key);
      if (!hasEdits(sIdx)) st.editedStmts.delete(sIdx);
    } else {
      if (!st.origArgs.has(key)) st.origArgs.set(key, orig);
      st.editedStmts.add(sIdx);
    }

    if (newText.length + 1 > idx.maxLen) { idx.maxLen = newText.length + 1; layout(); }
    updateSave();
    if (st.onlyEdited) applyFilter();          // prepočíta, ktoré riadky sú viditeľné
    else {
      render(true);
      if ($("vwQ").value.trim()) runSearch();
    }
    renderDetail(sIdx);
  }
  function hasEdits(sIdx) {
    var pref = sIdx + ":", found = false;
    st.origArgs.forEach(function (v, k) { if (k.indexOf(pref) === 0) found = true; });
    return found;
  }
  function undoEdit(sIdx, i) {
    var key = sIdx + ":" + i;
    if (!st.origArgs.has(key)) return;
    applyRaw(sIdx, i, st.origArgs.get(key), true);
  }

  function updateSave() {
    var n = st.origArgs.size, btn = $("vwSave");
    btn.hidden = n === 0;
    btn.textContent = "stiahnuť upravený ↓";
    btn.title = n + (n === 1 ? " zmenená hodnota" : n < 5 ? " zmenené hodnoty" : " zmenených hodnôt");
    if (window.AppBar) {
      AppBar.setBadge(n ? n + (n === 1 ? " zmena" : n < 5 ? " zmeny" : " zmien") : "");
    }

    // prepínač „Upravené“ v hornej lište
    var e = st.editedStmts.size, eb = $("vwEdited");
    eb.disabled = e === 0;
    eb.title = e ? "Zobraziť len upravené entity (" + e + ")" : "Zatiaľ ste nič neupravili";
    $("vwEditedN").textContent = e ? "· " + e : "";
    if (st.onlyEdited && !e) { st.onlyEdited = false; applyFilter(); }   // po vrátení všetkých zmien
    eb.classList.toggle("is-on", st.onlyEdited);
  }
  function downloadEdited() {
    if (!st.idx) return;
    var blob = new Blob([st.idx.lines.join("\n")], { type: "application/octet-stream" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = st.name.replace(/\.[^.]+$/, "") + "_upraveny.ifc";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function scanRelations(sIdx) {
    var idx = st.idx, id = idx.stmtIds[sIdx], box = $("dtRefs");
    if (!box) return;
    if (id < 0) { box.innerHTML = '<div class="dt__none">nejde o entitu s vlastným #ID</div>'; return; }
    box.innerHTML = '<div class="dt__none">hľadám…</div>';
    setTimeout(function () {
      if (st.sel !== sIdx) return;
      var refs = findReferrers(id, sIdx, 400);
      var psets = psetsFor(sIdx, refs);
      var as = assocFor(id, refs);

      // v property sete sa dá prekliknúť na entitu (do kódu) aj na dokumentáciu triedy
      var ph = psets.map(function (p) {
        var items = p.props.map(function (pr) {
          return '<div class="pr">' +
                   '<span class="pr__n">' +
                     '<button class="pr__go" data-goid="' + pr.id + '" title="Zobraziť entitu #' + pr.id + " · " + esc(pr.type) + '">' +
                       esc(pr.name || "(bez názvu)") + "</button>" +
                     docLink(pr.type, "pr__t", "↗") +
                     czLink(pr.enumName, "pr__cz") +
                   "</span>" +
                   '<span class="pr__v">' + valHTML(pr.value, 1, true) + "</span>" +
                 "</div>";
        }).join("");
        return '<div class="pset"><div class="pset__h">' +
                 '<button class="pset__go" data-goid="' + p.id + '" title="Zobraziť entitu #' + p.id + " · " + esc(p.type) + '">' +
                   esc(p.name || "(bez názvu)") + "</button>" +
                 '<span class="pset__id">#' + p.id + "</span>" +
                 docLink(p.type, "pset__t", p.type.replace(/^IFC/, "")) +
                 czLink(p.name, "pset__cz") +
               "</div>" +
               (items || '<div class="dt__none">bez vlastností</div>') + "</div>";
      }).join("");

      var others = refs.filter(function (r) { return idx.stmtTypes[r] !== "IFCRELDEFINESBYPROPERTIES" || !psets.length; });
      var oh = others.slice(0, 60).map(function (r) { return refChip(idx.stmtIds[r]); }).join("");

      box.innerHTML =
        (as ? assocHTML(as) : "") +
        (psets.length ? '<div class="dt__sub">Property sety a veličiny</div>' + ph : "") +
        '<div class="dt__sub">Odkazujú sa na ňu <span>' + others.length + (refs.length >= 400 ? "+" : "") + "</span></div>" +
        (others.length ? '<div class="vlist">' + oh + (others.length > 60 ? '<span class="more">+ ' + (others.length - 60) + " ďalších</span>" : "") + "</div>"
                       : '<div class="dt__none">žiadna ďalšia entita sa na ňu neodkazuje</div>');
    }, 10);
  }

  // =========================================================================
  //  Hľadanie
  // =========================================================================
  function runSearch() {
    if (!st.idx) return;
    // kód musí byť viditeľný skôr, než sa naň posunieme na prvú zhodu
    $("vwCanvas").hidden = false;
    var q = $("vwQ").value.trim();
    st.hits = []; st.hitPos = -1; st.hitLines = null; st.directHit = false;
    if (!q) { $("vwHits").textContent = ""; render(true); return; }

    // hľadanie tvaru #123 skočí rovno na entitu — nie je to zhoda v riadkoch,
    // ale ani prázdny výsledok (st.directHit to odlíši pre prázdny stav)
    var direct = /^#(\d+)$/.exec(q);
    if (direct && st.idx.byId.has(+direct[1])) {
      st.directHit = true;
      selectId(+direct[1], true);
      $("vwHits").textContent = "entita #" + direct[1];
      return;
    }

    var idx = st.idx, needle = q.toLowerCase(), rows = visCount();
    var lines = new Set();
    for (var r = 0; r < rows && st.hits.length < HIT_LIMIT; r++) {
      var li = lineOfRow(r);
      if (idx.lines[li].toLowerCase().indexOf(needle) >= 0) { st.hits.push(r); lines.add(li); }
    }
    st.hitLines = lines;
    if (st.hits.length) { st.hitPos = 0; scrollToRow(st.hits[0], true); }
    else render(true);
    updateHits();
  }
  function updateHits() {
    var n = st.hits.length;
    $("vwHits").textContent = n
      ? (st.hitPos + 1) + " / " + n.toLocaleString("sk-SK") + (n >= HIT_LIMIT ? "+" : "")
      : "žiadna zhoda";
  }
  function gotoHit(d) {
    if (!st.hits.length) return;
    st.hitPos = (st.hitPos + d + st.hits.length) % st.hits.length;
    scrollToRow(st.hits[st.hitPos], true);
    updateHits();
  }

  // =========================================================================
  //  Filter tried
  // =========================================================================
  // Zoznam tried sa prekresľuje podľa toho, čo používateľ píše — najprv triedy
  // začínajúce hľadaným textom, potom tie, ktoré ho obsahujú; v rámci skupiny
  // zostáva poradie podľa počtu výskytov. Zhoda sa v názve zvýrazní.
  function renderTypeList(q) {
    st.typeQuery = (q || "").trim().toLowerCase();
    var needle = st.typeQuery, ranked = [];

    st.idx.types.forEach(function (t) {
      var full = t.type.toLowerCase(), short = full.replace(/^ifc/, ""), rank = 3;
      if (needle) {
        if (short.indexOf(needle) === 0) rank = 0;
        else if (full.indexOf(needle) === 0) rank = 1;
        else if (full.indexOf(needle) > 0) rank = 2;
        else return;
      }
      ranked.push({ t: t, rank: rank });
    });
    ranked.sort(function (a, b) { return a.rank - b.rank; });   // stabilné → počty ostávajú zoradené
    st.typeShown = ranked.map(function (r) { return r.t.type; });

    $("vwTypeList").innerHTML = ranked.length
      ? ranked.map(function (r, i) {
          var type = r.t.type, name = type.replace(/^IFC/, "");
          var on = st.filter && st.filter.has(type);
          return '<label class="tf kc-' + catOf(type) + (i === 0 && needle ? " is-first" : "") + '">' +
                   '<input type="checkbox" class="tf-cb" data-type="' + esc(type) + '"' + (on ? " checked" : "") + ">" +
                   '<span class="tf__n">' + markMatch(name, needle) + "</span>" +
                   '<span class="tf__c">' + r.t.count.toLocaleString("sk-SK") + "</span>" +
                 "</label>";
        }).join("")
      : '<div class="pop__empty">Žiadna trieda nezodpovedá textu „' + esc(q) + "“.</div>";

    renderTypeCount();
  }

  // Zvýrazní nájdenú časť názvu (hľadá sa aj s predponou IFC, ktorá sa nezobrazuje).
  function markMatch(name, needle) {
    if (!needle) return esc(name);
    var pos = name.toLowerCase().indexOf(needle.replace(/^ifc/, ""));
    if (pos < 0 || !needle.replace(/^ifc/, "")) return esc(name);
    var len = needle.replace(/^ifc/, "").length;
    return esc(name.slice(0, pos)) + "<mark>" + esc(name.slice(pos, pos + len)) + "</mark>" + esc(name.slice(pos + len));
  }

  function renderTypeCount() {
    var total = st.idx.types.length, shown = st.typeShown ? st.typeShown.length : total;
    var sel = st.filter ? st.filter.size : 0;
    $("vwTypeCount").innerHTML =
      (st.typeQuery ? shown.toLocaleString("sk-SK") + " z " + total.toLocaleString("sk-SK") : total.toLocaleString("sk-SK")) +
      " tried" + (sel ? ' · <b>vybraných ' + sel + "</b>" : "");
  }

  // Zapne/vypne triedu vo filtri. rerender=true prekreslí aj zoznam
  // (potrebné, keď zmena neprišla priamo z políčka v zozname).
  function toggleType(type, on, rerender) {
    if (!st.filter) st.filter = new Set();
    on ? st.filter.add(type) : st.filter.delete(type);
    if (!st.filter.size) st.filter = null;
    if (rerender) {
      var keep = $("vwTypeList").scrollTop;
      renderTypeList(st.typeQuery);
      $("vwTypeList").scrollTop = keep;
    }
    applyFilter();
  }

  function updateFilterLabel() {
    var n = st.filter ? st.filter.size : 0;
    $("vwFilterN").textContent = n ? "· " + n : "";
    $("vwFilter").classList.toggle("is-on", !!n);
    $("vwEdited").classList.toggle("is-on", st.onlyEdited);
    $("vwVisible").textContent = (n || st.onlyEdited)
      ? (st.visEntities || 0).toLocaleString("sk-SK") + " z " +
        st.idx.entityCount.toLocaleString("sk-SK") + " entít"
      : "";
    renderTypeCount();
  }

  // =========================================================================
  //  Udalosti
  // =========================================================================
  function wire() {
    $("fileV").addEventListener("change", function (e) {
      // súbor vybraný priamo tu už s prekliknutým nálezom nesúvisí
      if (e.target.files[0]) { st.back = null; handleFile(e.target.files[0], true); }
      e.target.value = "";
    });

    var code = $("vwCode");
    code.addEventListener("scroll", function () { render(false); });
    window.addEventListener("resize", function () { if (st.idx) { layout(); render(true); } });

    // tlačidlá v prázdnom stave plochy s kódom
    $("vwEmpty").addEventListener("click", function (e) {
      var b = e.target.closest("[data-clear]");
      if (!b) return;
      var what = b.getAttribute("data-clear");
      if (what === "filter") { st.filter = null; renderTypeList(st.typeQuery); applyFilter(); }
      else if (what === "query") { $("vwQ").value = ""; runSearch(); }
      else if (what === "edited") { st.onlyEdited = false; applyFilter(); }
    });

    code.addEventListener("click", function (e) {
      var ref = e.target.closest(".t-ref");
      if (ref) { e.stopPropagation(); selectId(+ref.getAttribute("data-ref"), true); return; }
      var row = e.target.closest(".cl");
      if (!row) return;
      var s = st.idx.lineStmt[+row.getAttribute("data-line")];
      if (s >= 0) selectStmt(s, true, false);
    });

    $("vwSide").addEventListener("click", function (e) {
      var b = e.target.closest("[data-goid]");
      if (b) { selectId(+b.getAttribute("data-goid"), true); return; }
      var ed = e.target.closest("[data-edit]");
      if (ed) { beginEdit(st.sel, +ed.getAttribute("data-edit")); return; }
      var un = e.target.closest("[data-undo]");
      if (un) undoEdit(st.sel, +un.getAttribute("data-undo"));
    });
    $("vwSave").addEventListener("click", downloadEdited);

    var timer = null;
    $("vwQ").addEventListener("input", function () {
      clearTimeout(timer);
      timer = setTimeout(runSearch, 260);
    });
    $("vwQ").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); clearTimeout(timer); st.hits.length ? gotoHit(e.shiftKey ? -1 : 1) : runSearch(); }
    });
    $("vwPrev").addEventListener("click", function () { gotoHit(-1); });
    $("vwNext").addEventListener("click", function () { gotoHit(1); });

    // políčko v zozname — zoznam sa zámerne neprekresľuje, aby kliknutie
    // neodstránilo prvok spod kurzora (zavrelo by to rozbaľovací panel)
    $("vwTypeList").addEventListener("change", function (e) {
      if (!e.target.classList.contains("tf-cb")) return;
      toggleType(e.target.getAttribute("data-type"), e.target.checked, false);
    });
    $("vwTypeNone").addEventListener("click", function () {
      st.filter = null;
      renderTypeList(st.typeQuery);
      applyFilter();
    });

    // písanie v poli „Nájsť triedu…“ hneď zužuje ponuku
    $("vwTypeQ").addEventListener("input", function () {
      renderTypeList(this.value);
      $("vwTypeList").scrollTop = 0;
    });
    // prepínač „Upravené“ — zobrazí len entity, v ktorých ste niečo zmenili
    $("vwEdited").addEventListener("click", function () {
      if (!st.editedStmts.size) return;
      st.onlyEdited = !st.onlyEdited;
      applyFilter();
    });

    $("vwTypeQ").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {                 // Enter zapne/vypne prvú ponúknutú triedu
        e.preventDefault();
        var first = st.typeShown && st.typeShown[0];
        if (first) toggleType(first, !(st.filter && st.filter.has(first)), true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (this.value) { this.value = ""; renderTypeList(""); }
        else $("vwFilter").open = false;
      }
    });

    // zatvorenie rozbaľovacích panelov kliknutím mimo nich
    document.addEventListener("click", function (e) {
      ["vwFilter", "vwLegend"].forEach(function (id) {
        var d = $(id);
        if (d && d.open && !d.contains(e.target)) d.open = false;
      });
    });
  }

  // Nahratie nového súboru — volá sa z tlačidla v hornej lište (js/nav.js).
  function unsavedOk(what) {
    return !st.origArgs.size || confirm("V prehliadači kódu máte neuložené úpravy súboru " + st.name +
      ". " + what + " Pokračovať?");
  }

  window.ViewerTool = {
    reset: function () {
      st.file = null; st.pending = null; st.back = null;
      st.idx = null; st.origArgs = new Map(); st.editedStmts = new Set();
      $("vwSave").hidden = true;
      renderDrop();
    },

    /* Otvorenie entity z iného nástroja. t = { file, id, line }.
       Ak je ten istý súbor už načítaný, skočí sa rovno; inak sa najprv načíta
       (rozpracované úpravy iného súboru by sa tým stratili, preto sa pýtame —
       kým sa nepotvrdí, nástroj sa ani neprepne).
       Vracia false, keď sa nič neotvorilo. */
    open: function (t) {
      if (!t || !t.file) return false;
      var loaded = sameFile(t.file) && !!st.idx;
      if (!loaded && st.origArgs.size &&
          !confirm("V prehliadači kódu máte neuložené úpravy súboru " + st.name +
                   ". Načítaním iného súboru sa stratia. Pokračovať?")) return false;
      st.back = t.back || null;      // tlačidlo návratu doplní syncBar()
      // súbor sa načíta tu — pri zobrazení sa spoločný model už znova nenačítava
      if (window.IFCSession) IFCSession.mark("viewer");
      // sekcia sa musí zobraziť skôr, než sa počíta posun na riadok — nad
      // skrytou plochou by vyšiel nulový
      if (window.AppBar && AppBar.go) AppBar.go("viewer");
      else location.hash = "#/viewer";
      if (loaded) return goTarget(t);
      st.pending = t;
      handleFile(t.file);
      return true;
    },
    syncBar: syncBar
  };

  // spoločný model (js/ifc-session.js)
  if (window.IFCSession) IFCSession.register("viewer", {
    load: function (file) {
      if (sameFile(file) && st.idx) return;
      if (!unsavedOk("Načítaním modelu " + file.name + " sa stratia.")) return;
      st.back = null; st.pending = null;
      handleFile(file);
    },
    close: function () { window.ViewerTool.reset(); },
    confirmClose: function () { return unsavedOk("Zatvorením modelu sa stratia."); },
    hasModel: function () { return !!st.file; }
  });

  // ---- štart ---------------------------------------------------------------
  if ($("vwPanel")) { wire(); renderDrop(); }
})();
