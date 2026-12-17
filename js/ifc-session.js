/* ifc-session.js — jeden spoločný model IFC pre všetky nástroje.
 *
 * Súbor IFC nahratý v ktoromkoľvek nástroji (kód, 3D, validácia, IDS, zlúčenie)
 * sa stane spoločným modelom. Ostatné nástroje si ho načítajú až vtedy, keď sa
 * na ne používateľ prepne (js/nav.js volá sync) — model sa tak nečíta päťkrát
 * naraz a ťažká validácia sa nespustí, kým o ňu nikto nestojí.
 *
 * Tlačidlo „zatvoriť model“ v hornej lište volá close(): model sa zatvorí vo
 * všetkých nástrojoch naraz.
 *
 * Nástroj sa prihlási cez register(kľúč, { load, close, confirmClose, hasModel }):
 *   load(file)      — načítať spoločný model (volá sa pri zobrazení nástroja),
 *   close()         — zahodiť model a vrátiť sa na úvodnú plochu nástroja,
 *   confirmClose()  — nepovinné; false zastaví zatvorenie (neuložené úpravy),
 *   hasModel()      — nepovinné; má nástroj otvorený nejaký model (aj iný než spoločný)?
 * Súbor, ktorý nástroj nahral od používateľa, ohlási cez offer(file, kľúč).
 */
(function (root) {
  "use strict";

  var cur = null;          // spoločný model (File)
  var tools = {};          // kľúč nástroja → rozhranie
  var seen = {};           // kľúč nástroja → spoločný model, ktorý už má načítaný
  var subs = [];

  function same(a, b) {
    return !!(a && b && (a === b ||
      (a.name === b.name && a.size === b.size && a.lastModified === b.lastModified)));
  }

  // Len zápis STEP so schémou IFC — LandXML, zip či STEP iného protokolu sa nezdieľa.
  function isIfc(file) {
    if (!file || !file.slice) return Promise.resolve(false);
    return file.slice(0, 65536).text().then(function (t) {
      return /ISO-10303-21/.test(t) && /FILE_SCHEMA\s*\(\s*\(\s*'IFC/i.test(t);
    }, function () { return false; });
  }

  function emit() { subs.forEach(function (fn) { try { fn(cur); } catch (e) { console.error(e); } }); }

  root.IFCSession = {
    get file() { return cur; },
    same: function (f) { return same(cur, f); },
    sameFile: same,

    register: function (key, t) { tools[key] = t; },

    /* Nástroj načítal súbor od používateľa — stane sa spoločným modelom.
       Ten istý nástroj si ho už znova načítavať nebude. */
    offer: function (file, key) {
      if (!file) return Promise.resolve(false);
      if (same(cur, file)) { if (key) seen[key] = cur; return Promise.resolve(true); }
      return isIfc(file).then(function (ok) {
        if (!ok) return false;
        cur = file;
        if (key) seen[key] = file;
        emit();
        return true;
      });
    },

    /* Nástroj má spoločný model zobrazený inou cestou (napr. preklik z validácie
       do kódu) — pri najbližšom zobrazení ho netreba načítavať znova. */
    mark: function (key) { if (cur) seen[key] = cur; },

    /* Pri zobrazení nástroja: dotiahnuť spoločný model, ak ho ešte nemá. */
    sync: function (key) {
      var t = tools[key];
      if (!t || !t.load || !cur || same(seen[key], cur)) return;
      seen[key] = cur;
      t.load(cur);
    },

    /* Zatvorenie modelu vo všetkých nástrojoch. Vráti false, keď to niektorý
       nástroj (s neuloženými úpravami) zastavil. */
    close: function () {
      var keys = Object.keys(tools);
      for (var i = 0; i < keys.length; i++) {
        var t = tools[keys[i]];
        if (t.confirmClose && t.confirmClose() === false) return false;
      }
      cur = null; seen = {};
      keys.forEach(function (k) {
        try { if (tools[k].close) tools[k].close(); } catch (e) { console.error(e); }
      });
      emit();
      return true;
    },

    /* Je čo zatvárať? Spoločný model, alebo model, ktorý drží niektorý nástroj. */
    hasAny: function () {
      return !!cur || Object.keys(tools).some(function (k) { return tools[k].hasModel && tools[k].hasModel(); });
    },

    on: function (fn) { subs.push(fn); }
  };
})(typeof self !== "undefined" ? self : this);
