/* model.js — 3D prehliadač IFC modelov a koordinácia viacerých súborov (nástroj [01]).
 *
 * Geometriu z IFC vyrába knižnica web-ifc (WebAssembly), kreslí three.js — obe sa
 * stiahnu z CDN až pri prvom otvorení modelu (adresy v import mape v index.html).
 * Súbory sa nikam neodosielajú, všetko beží v prehliadači.
 *
 * Viac súborov naraz: každý model má vlastnú skupinu v scéne. web-ifc posúva
 * geometriu k počiatku (COORDINATE_TO_ORIGIN), preto sa všetky modely vztiahnu
 * na posun prvého nahratého — spolu tak sedia v spoločnom súradnicovom systéme
 * projektu, ako pri koordinácii profesií.
 *
 * Trasa (IfcAlignment, IFC 4.3): os sa vykreslí so staničením a v ľubovoľnom
 * staničení sa urobí priečny rez — zvislá rovina kolmá na smer trasy. Rez sa
 * počíta priamo z trojuholníkov modelov a kreslí sa v 2D (odsun od osi × výška).
 * Jadro trasy je v js/ifc-alignment.js.
 *
 * LandXML (.xml): trasy, povrchy TIN a priečne rezy z js/landxml.js. Súradnice sú v mapovom
 * systéme — ak je známe georeferencovanie IFC (IfcMapConversion alebo ručne),
 * prevedú sa ním do súradníc projektu, inak sa berú priamo. Trasa ide cez to
 * isté jadro ako IFC 4.3, takže rezy a pozdĺžny profil fungujú rovnako.
 */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var AL = window.IFCAlignment;
  var LX = window.LandXML;

  var WASM_PATH = "https://cdn.jsdelivr.net/npm/web-ifc@0.0.77/";
  // farby modelov v režime „farba podľa modelu“ — dobre rozlíšiteľné aj vedľa seba
  var MODEL_COLORS = ["#2F6FB0", "#C2571A", "#2E8B57", "#8E44AD", "#B8860B", "#C0392B", "#16A085", "#5D6D7E"];
  /* Farby tried pri zobrazení „podľa triedy“ — bežné triedy majú pevnú farbu,
     ostatné dostanú farbu odvodenú z názvu (vždy rovnakú). Vlastné farby,
     ktoré si používateľ nastaví, sa pamätajú v prehliadači. */
  var CLASS_COLORS = {
    IFCWALL: "#C9B79C", IFCWALLSTANDARDCASE: "#C9B79C", IFCCURTAINWALL: "#7FB2D9",
    IFCSLAB: "#9E9E9E", IFCROOF: "#B5543C", IFCBEAM: "#D08A2E", IFCCOLUMN: "#4F7CAC",
    IFCMEMBER: "#B07D48", IFCPLATE: "#8DA9C4", IFCFOOTING: "#7D7461", IFCPILE: "#6B5E4B",
    IFCWINDOW: "#76C7E8", IFCDOOR: "#8C5A3C", IFCSTAIR: "#A3876A", IFCSTAIRFLIGHT: "#A3876A",
    IFCRAMP: "#A3876A", IFCRAMPFLIGHT: "#A3876A", IFCRAILING: "#5C6B73", IFCCOVERING: "#D9CBA3",
    IFCBUILDINGELEMENTPROXY: "#9B8EC4", IFCFURNISHINGELEMENT: "#C48E9B", IFCFURNITURE: "#C48E9B",
    IFCSPACE: "#BFE3C0", IFCOPENINGELEMENT: "#E8D36A", IFCSITE: "#8DB37A", IFCGEOGRAPHICELEMENT: "#8DB37A",
    IFCPIPESEGMENT: "#2E8B57", IFCPIPEFITTING: "#2E8B57", IFCDUCTSEGMENT: "#5A8FCF", IFCDUCTFITTING: "#5A8FCF",
    IFCCABLESEGMENT: "#E07B39", IFCCABLECARRIERSEGMENT: "#E07B39", IFCFLOWTERMINAL: "#3A9C9C",
    IFCEARTHWORKSFILL: "#B89A6A", IFCEARTHWORKSCUT: "#8A6E4B", IFCPAVEMENT: "#5F5F5F", IFCCOURSE: "#7A7A7A",
    IFCKERB: "#B0B0B0", IFCSIGN: "#D6453D", IFCSIGNAL: "#D6453D", IFCTRACKELEMENT: "#6E5A4A", IFCRAIL: "#4A4A4A",
    IFCREINFORCINGBAR: "#B33A3A", IFCREINFORCINGMESH: "#B33A3A", IFCTENDON: "#B33A3A",
    IFCBEARING: "#4F4F7A", IFCBRIDGE: "#9E9E9E", IFCANNOTATION: "#555555"
  };
  function autoClassColor(cls) {
    if (CLASS_COLORS[cls]) return CLASS_COLORS[cls];
    var h = 0;
    for (var i = 0; i < cls.length; i++) h = (h * 31 + cls.charCodeAt(i)) >>> 0;
    var hue = h % 360, s = 38 + (h >> 9) % 20, l = 48 + (h >> 14) % 14;
    // HSL → hex
    s /= 100; l /= 100;
    var k = function (n) { return (n + hue / 30) % 12; }, a = s * Math.min(l, 1 - l);
    var f = function (n) { return Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))))); };
    return "#" + [f(0), f(8), f(4)].map(function (x) { return (x < 16 ? "0" : "") + x.toString(16); }).join("").toUpperCase();
  }
  var HILITE = 0xF2A900;           // vybraný prvok
  var AXIS_COLOR = 0xD0216A;       // os trasy
  var MEAS_COLOR = 0x0B7A75;       // meranie
  var CHUNK_MAX_VERTS = 1500000;   // jeden blok geometrie (ostatné sa pridajú do ďalšieho)
  var HIDDEN_BY_DEFAULT = { IFCSPACE: 1, IFCOPENINGELEMENT: 1, IFCVIRTUALELEMENT: 1, IFCANNOTATION: 1 };
  // povrchy z LandXML — zemité odtiene, aby sa odlíšili od konštrukcií
  var SURFACE_COLORS = ["#A8957A", "#8FA37A", "#9A8FB0", "#B59A6A", "#7FA0A8"];
  var LX_CLS = "LXSURFACE";
  // z priečnych rezov LandXML: uzavreté tvary → teleso koridoru, otvorené čiary → povrch
  var LX_BODY = "LXCORRIDOR", LX_XSURF = "LXXSECTSURF";
  var CORRIDOR_COLORS = ["#8C8F94", "#C9A66B", "#9DB0C4", "#B9876B", "#7E9C7A"];
  function corridorColor(name, i) {
    if (/asf|asph|pave|kryt|obrus|wear|binder|lo[žz]n|voz/i.test(name)) return "#55595F";
    if (/humus|topsoil|ornic/i.test(name)) return "#7E9C6A";
    if (/base|podklad|[šs]trk|gran|aggr|zhutn|sub|nezp|krajn|shoulder/i.test(name)) return "#B39B6B";
    if (/curb|obrub|concr|bet[oó]n/i.test(name)) return "#C8C6C0";
    return CORRIDOR_COLORS[i % CORRIDOR_COLORS.length];
  }
  // plocha (nie teleso) — v reze ostáva otvorenou čiarou
  function isLxSurface(cls) { return cls === LX_CLS || cls === LX_XSURF; }
  // telesá z rezov majú vrcholy presne v staničeniach rezov a na osi (odsun 0) —
  // rovina rezu by nimi prechádzala a obrys by sa rozpadol; pri LandXML sa preto
  // posunie o 1 mm (v kreslení nepostrehnuteľné)
  var LX_NUDGE = 1e-3;
  // kvalita kreslenia: segs = počet úsečiek na kružnicu pri teselácii web-ifc
  // (predvolene 12 — oblé prvky sú hranaté), ss = najmenšie prevzorkovanie plátna
  // (2 = aj na bežnom monitore sa kreslí v dvojnásobnom rozlíšení a zmenšuje sa)
  // Používa sa vždy vysoká kvalita (prepínač bol odstránený).
  var QUALITY = { high: { segs: 36, ss: 2 } };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c];
    });
  }
  function fmt(n, d) {
    if (n == null || !isFinite(n)) return "—";
    return n.toLocaleString("sk-SK", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function pretty(t) { return String(t || "").replace(/^IFC/, "Ifc"); }
  function prettyCls(t) {
    // IFCWALLSTANDARDCASE → IfcWallStandardCase podľa registra schémy, ak ho poznáme
    if (t === LX_CLS) return "povrch TIN (LandXML)";
    if (t === LX_BODY) return "teleso koridoru (LandXML)";
    if (t === LX_XSURF) return "povrch z priečnych rezov (LandXML)";
    var D = window.IFCDocs, n = D && D.nameOf ? D.nameOf(t) : null;
    return n || pretty(t);
  }
  // drobné nastavenia rozhrania si pamätá prehliadač — pri zablokovanom úložisku sa nič nestane
  function readPref(k, def) { try { var v = localStorage.getItem(k); return v == null ? def : v; } catch (e) { return def; } }
  function writePref(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* bez úložiska */ } }
  function plural(n, a, b, c) { return n === 1 ? a : (n >= 2 && n <= 4 ? b : c); }

  // =========================================================================
  //  Knižnice (načítajú sa až na požiadanie)
  // =========================================================================
  var Lib = null, api = null, libsP = null;
  function loadLibs() {
    if (libsP) return libsP;
    libsP = Promise.all([
      import("three"),
      import("three/addons/controls/OrbitControls.js"),
      import("three/addons/renderers/CSS2DRenderer.js"),
      import("web-ifc"),
      import("three/addons/lines/LineSegments2.js"),
      import("three/addons/lines/LineSegmentsGeometry.js"),
      import("three/addons/lines/LineMaterial.js")
    ]).then(function (m) {
      Lib = { T: m[0], Orbit: m[1].OrbitControls, CSS2D: m[2].CSS2DRenderer, Label: m[2].CSS2DObject, W: m[3],
              FatLines: m[4].LineSegments2, FatGeo: m[5].LineSegmentsGeometry, FatMat: m[6].LineMaterial };
      api = new Lib.W.IfcAPI();
      api.SetWasmPath(WASM_PATH, true);
      // jednovláknová verzia — viacvláknová by vyžadovala izoláciu stránky (COOP/COEP)
      return api.Init(undefined, true);
    }).then(function () {
      try { api.SetLogLevel(Lib.W.LogLevel ? Lib.W.LogLevel.LOG_LEVEL_OFF : 6); } catch (e) { /* staršie verzie */ }
    });
    libsP.catch(function () { libsP = null; });
    return libsP;
  }

  // =========================================================================
  //  Stav
  // =========================================================================
  var st = {
    models: [],          // načítané modely (viď loadModel)
    origin: null,        // matica posunu prvého modelu (spoločný počiatok scény)
    uid: 0,
    sel: null,           // { m, id }
    hidden: new Set(),   // "uid:id" skryté prvky
    isolate: null,       // Set "uid:id" — zobrazené len tieto
    colorMode: readPref("md.colorMode", "file"),   // file | model | class
    clsColors: (function () { try { return JSON.parse(readPref("md.clsColors", "{}")) || {}; } catch (e) { return {}; } })(),
    ghost: false,
    sideOpen: readPref("md.side", "1") === "1",   // panel vlastností
    split: readPref("md.split", "0") === "1",     // rez / profil vedľa 3D pohľadu (široké monitory)
    quality: "high",     // kvalita kreslenia (QUALITY) — vždy vysoká
    geo: {
      georef: null,      // súradnice projektu ↔ mapa (js/ifc-geo.js)
      manual: false,     // georeferencovanie zadané ručne — nové modely ho neprepíšu
      note: "",          // odkiaľ sa poloha zistila
      opt: Object.assign({ base: "ortofoto", terrain: "dem", buildings: "off", kataster: "off", margin: 250, shape: "corridor", opacity: 1, country: "auto",
                           knLine: "#FFFFFF", knText: "#FFFFFF", knHalo: "#000000" }, savedParcColors()),
      mesh: null, model: null, busy: false, status: "", attr: ""
    },
    busy: false,
    after: null,         // čo sa má urobiť, keď dobehne načítanie (spoločný model, zatvorenie)
    sessFile: null,      // súbor modelu, ktorý je spoločným modelom všetkých nástrojov (js/ifc-session.js)
    sec: {
      al: null,          // { m, a } aktívna trasa
      station: 0, step: 20, width: 0, clip: "none", band: 10,
      data: null,        // posledný vypočítaný rez
      view: null,        // { s, cu, cv } — mierka a stred 2D pohľadu
      mode: "cross",     // cross = priečny rez · long = pozdĺžny profil
      exag: 10,          // prevýšenie výšok v profile
      prof: null,        // vypočítaný pozdĺžny profil (zneplatní sa pri zmene viditeľnosti)
      pview: null,       // { sx, cs, cv } — mierka a stred profilu
      meas: { on: false, pts: [] }   // meranie v reze / profile (body [u, v])
    }
  };

  var three = null;      // { renderer, scene, camera, controls, labels, … } po inicializácii
  // =========================================================================
  //  Scéna
  // =========================================================================
  // pomer pixelov plátna — vždy aspoň dvojnásobné prevzorkovanie (vyhladí hrany)
  function pixelRatio() {
    var d = window.devicePixelRatio || 1;
    return Math.min(Math.max(d, QUALITY[st.quality].ss), 3);
  }

  function initScene() {
    if (three) return;
    var T = Lib.T, host = $("mdView");
    // logaritmická hĺbka — pri dlhých stavbách (stovky metrov) inak blikajú blízke plochy
    var renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: false, logarithmicDepthBuffer: true });
    renderer.setPixelRatio(pixelRatio());
    renderer.localClippingEnabled = true;
    renderer.setClearColor(0xF3F2EE, 1);
    host.insertBefore(renderer.domElement, host.firstChild);
    renderer.domElement.className = "md__gl";

    var labels = new Lib.CSS2D();
    labels.domElement.className = "md__labels";
    host.insertBefore(labels.domElement, renderer.domElement.nextSibling);

    var scene = new T.Scene();
    scene.add(new T.HemisphereLight(0xffffff, 0x8a877c, 1.9));
    var sun = new T.DirectionalLight(0xffffff, 1.4); sun.position.set(0.6, 1, 0.35);
    var fill = new T.DirectionalLight(0xffffff, 0.5); fill.position.set(-0.5, 0.3, -0.8);
    scene.add(sun, fill);

    var camera = new T.PerspectiveCamera(45, 1, 0.05, 20000);
    camera.position.set(30, 25, 30);
    var controls = new Lib.Orbit(camera, renderer.domElement);
    controls.screenSpacePanning = true;
    controls.enableDamping = false;
    controls.addEventListener("change", requestRender);

    var secGroup = new T.Group(); secGroup.renderOrder = 10;
    scene.add(secGroup);

    three = { renderer: renderer, labels: labels, scene: scene, camera: camera, controls: controls,
              secGroup: secGroup, clip: [], raycaster: new T.Raycaster(), hilite: null };

    new ResizeObserver(resize).observe(host);
    wireViewport();
    initCube(host);
    resize();
  }

  var renderPending = false;
  function requestRender() {
    if (renderPending || !three) return;
    renderPending = true;
    requestAnimationFrame(function () {
      renderPending = false;
      three.renderer.render(three.scene, three.camera);
      three.labels.render(three.scene, three.camera);
      updateCube();
    });
  }
  function resize() {
    if (!three) return;
    var host = $("mdView"), w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    three.renderer.setSize(w, h, false);
    three.renderer.domElement.style.width = w + "px";
    three.renderer.domElement.style.height = h + "px";
    three.labels.setSize(w, h);
    if (st.geo.parcHi) st.geo.parcHi.material.resolution.set(w, h);
    three.camera.aspect = w / h;
    three.camera.updateProjectionMatrix();
    requestRender();
  }

  // =========================================================================
  //  Načítanie modelu
  // =========================================================================
  /* Rastúce typové pole — geometriu skladáme bez medzikroku cez JS polia. */
  function Grow(Type, n) { this.T = Type; this.a = new Type(n || 4096); this.n = 0; }
  Grow.prototype.need = function (k) {
    if (this.n + k <= this.a.length) return;
    var len = this.a.length * 2; while (len < this.n + k) len *= 2;
    var b = new this.T(len); b.set(this.a.subarray(0, this.n)); this.a = b;
  };
  Grow.prototype.done = function () { return this.a.slice(0, this.n); };

  function newChunk(m, cls, transparent) {
    return { m: m, cls: cls, transparent: transparent,
             pos: new Grow(Float32Array), nor: new Grow(Float32Array), col: new Grow(Float32Array),
             idx: new Grow(Uint32Array), verts: 0, ranges: [], mesh: null, index: null };
  }

  function typeName(code) {
    try { return String(api.GetNameFromTypeCode(code) || "").toUpperCase(); } catch (e) { return ""; }
  }

  function reader(modelID) {
    return {
      line: function (id) {
        if (id == null) return null;
        try { return api.GetLine(modelID, id, false); } catch (e) { return null; }
      },
      ids: function (t) {
        var out = [];
        try {
          var v = api.GetLineIDsWithType(modelID, api.GetTypeCodeFromName(t));
          for (var i = 0; i < v.size(); i++) out.push(v.get(i));
        } catch (e) { /* trieda v tejto schéme neexistuje */ }
        return out;
      },
      typeName: typeName
    };
  }

  function readMapConversion(R) {
    var id = R.ids("IFCMAPCONVERSION")[0];
    var e = id != null ? R.line(id) : null;
    if (!e) return null;
    var v = function (x) { return x == null ? 0 : +(x.value !== undefined ? x.value : x._representationValue) || 0; };
    var crs = R.line(e.TargetCRS && e.TargetCRS.value);
    // posuny sú v jednotkách mapy (MapUnit), bez nej v jednotkách projektu
    var f = AL ? AL.units(R).length : 1, mu = crs && crs.MapUnit ? R.line(crs.MapUnit.value) : null;
    if (mu && mu.Prefix !== undefined) f = { MILLI: 1e-3, CENTI: 1e-2, DECI: 0.1, KILO: 1e3 }[v(mu.Prefix) || ""] || 1;
    var nm = function (x) { return x && x.value != null ? String(x.value) : ""; };
    return {
      e: v(e.Eastings) * f, n: v(e.Northings) * f, h: v(e.OrthogonalHeight) * f,
      ax: e.XAxisAbscissa ? v(e.XAxisAbscissa) : 1, ay: e.XAxisOrdinate ? v(e.XAxisOrdinate) : 0,
      scale: e.Scale ? v(e.Scale) || 1 : 1,
      crs: crs ? nm(crs.Name) : "", crsDesc: crs ? nm(crs.Description) + " " + nm(crs.GeodeticDatum) : ""
    };
  }

  function isLandXml(file) { return /\.(xml|landxml)$/i.test(file.name); }

  function loadModel(file, onStep) {
    if (isLandXml(file)) return loadLandXml(file, onStep);
    var T = Lib.T;
    return file.arrayBuffer().then(function (buf) {
      onStep("spracúva sa geometria…");
      return new Promise(function (r) { setTimeout(r, 30); }).then(function () { return buf; });
    }).then(function (buf) {
      var segs = QUALITY[st.quality].segs;
      var modelID = api.OpenModel(new Uint8Array(buf), { COORDINATE_TO_ORIGIN: true, CIRCLE_SEGMENTS: segs });
      if (modelID < 0) throw new Error("Súbor sa nepodarilo otvoriť.");
      var schema = api.GetModelSchema(modelID) || "";
      var m = {
        uid: ++st.uid, name: file.name, file: file, size: file.size, modelID: modelID, schema: schema, segs: segs,
        color: savedModelColor(file.name) || MODEL_COLORS[(st.uid - 1) % MODEL_COLORS.length], visible: true,
        group: new T.Group(), chunks: [], products: new Map(), classes: new Map(), alignments: [],
        Mi: new T.Matrix4(), bbox: new T.Box3()
      };
      var chunks = new Map();
      function chunkFor(cls, transparent, nv) {
        var key = cls + "|" + (transparent ? 1 : 0), c = chunks.get(key);
        if (!c || c.verts + nv > CHUNK_MAX_VERTS) {
          c = newChunk(m, cls, transparent);
          chunks.set(key, c); m.chunks.push(c);
        }
        return c;
      }

      var typeCache = new Map();
      api.StreamAllMeshes(modelID, function (mesh) {
        var id = mesh.expressID, cls = typeCache.get(id);
        if (cls === undefined) {
          try { cls = typeName(api.GetLineType(modelID, id)); } catch (e) { cls = ""; }
          typeCache.set(id, cls);
        }
        var prod = m.products.get(id);
        if (!prod) {
          prod = { id: id, cls: cls || "IFCPRODUCT", parts: [], bb: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], color: null };
          m.products.set(id, prod);
        }
        var geoms = mesh.geometries;
        for (var gi = 0; gi < geoms.size(); gi++) {
          var pg = geoms.get(gi);
          var g = api.GetGeometry(modelID, pg.geometryExpressID);
          var vd = api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize());
          var id3 = api.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
          var nv = vd.length / 6;
          if (!nv || !id3.length) { if (g.delete) g.delete(); continue; }
          var c = pg.color, transparent = c.w < 0.99;
          // bez štýlu dáva web-ifc čistú bielu — na svetlom pozadí by splývala
          if (c.x === 1 && c.y === 1 && c.z === 1) c = { x: 0.78, y: 0.77, z: 0.74, w: c.w };
          var ch = chunkFor(prod.cls, transparent, nv);
          var M = pg.flatTransformation, base = ch.verts;
          ch.pos.need(nv * 3); ch.nor.need(nv * 3); ch.col.need(nv * 4); ch.idx.need(id3.length);
          var P = ch.pos.a, N = ch.nor.a, C = ch.col.a, bb = prod.bb;
          for (var k = 0; k < nv; k++) {
            var x = vd[k * 6], y = vd[k * 6 + 1], z = vd[k * 6 + 2];
            var nx = vd[k * 6 + 3], ny = vd[k * 6 + 4], nz = vd[k * 6 + 5];
            var X = M[0] * x + M[4] * y + M[8] * z + M[12];
            var Y = M[1] * x + M[5] * y + M[9] * z + M[13];
            var Z = M[2] * x + M[6] * y + M[10] * z + M[14];
            var o = ch.pos.n; P[o] = X; P[o + 1] = Y; P[o + 2] = Z; ch.pos.n += 3;
            o = ch.nor.n;
            N[o] = M[0] * nx + M[4] * ny + M[8] * nz;
            N[o + 1] = M[1] * nx + M[5] * ny + M[9] * nz;
            N[o + 2] = M[2] * nx + M[6] * ny + M[10] * nz; ch.nor.n += 3;
            o = ch.col.n; C[o] = c.x; C[o + 1] = c.y; C[o + 2] = c.z; C[o + 3] = c.w; ch.col.n += 4;
            if (X < bb[0]) bb[0] = X; if (Y < bb[1]) bb[1] = Y; if (Z < bb[2]) bb[2] = Z;
            if (X > bb[3]) bb[3] = X; if (Y > bb[4]) bb[4] = Y; if (Z > bb[5]) bb[5] = Z;
          }
          var I = ch.idx.a, start = ch.idx.n;
          for (var q = 0; q < id3.length; q++) I[start + q] = id3[q] + base;
          ch.idx.n += id3.length;
          ch.verts += nv;
          ch.ranges.push({ start: start, count: id3.length, id: id });
          prod.parts.push({ ch: ch, start: start, count: id3.length });
          if (!prod.color) prod.color = [c.x, c.y, c.z, c.w];
          if (g.delete) g.delete();
        }
      });

      // posun k počiatku pozná web-ifc až po spracovaní geometrie
      try { m.Mi.fromArray(api.GetCoordinationMatrix(modelID)); } catch (e) { /* bez posunu */ }
      if (!st.origin) st.origin = m.Mi.clone();
      // model i sa presunie do počiatku prvého: M0 · Mi⁻¹
      m.group.matrixAutoUpdate = false;
      m.group.matrix.copy(st.origin).multiply(m.Mi.clone().invert());
      m.group.updateMatrixWorld(true);

      // bloky geometrie → mriežky three.js
      m.chunks.forEach(function (ch) {
        var geo = new T.BufferGeometry();
        ch.posA = ch.pos.done(); ch.idxA = ch.idx.done(); ch.colA = ch.col.done();
        geo.setAttribute("position", new T.BufferAttribute(ch.posA, 3));
        geo.setAttribute("normal", new T.BufferAttribute(ch.nor.done(), 3));
        geo.setAttribute("color", new T.BufferAttribute(ch.colA, 4));
        geo.setIndex(new T.BufferAttribute(ch.idxA.slice(), 1));
        geo.computeBoundingBox(); geo.computeBoundingSphere();
        ch.pos = ch.nor = ch.col = ch.idx = null;
        var mat = new T.MeshLambertMaterial({
          vertexColors: true, side: T.DoubleSide, transparent: ch.transparent,
          depthWrite: !ch.transparent, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1
        });
        ch.mesh = new T.Mesh(geo, mat);
        ch.mesh.userData.ch = ch;
        m.group.add(ch.mesh);
      });
      m.products.forEach(function (p) {
        if (!p.parts.length) { m.products.delete(p.id); return; }
        var c = m.classes.get(p.cls);
        if (!c) { c = { n: 0, visible: !HIDDEN_BY_DEFAULT[p.cls] }; m.classes.set(p.cls, c); }
        c.n++;
      });
      m.chunks.forEach(function (ch) {
        if (!m.classes.get(ch.cls) || !m.classes.get(ch.cls).visible) ch.mesh.visible = false;
      });

      // trasy (IFC 4.3) a georeferencovanie
      var R = reader(modelID);
      try { m.alignments = AL ? AL.readAlignments(R) : []; } catch (e) { console.warn("trasa", e); m.alignments = []; }
      try { m.map = readMapConversion(R); } catch (e) { m.map = null; }
      m.alignments.forEach(function (a, i) { a.visible = true; a.key = m.uid + ":" + i; buildAxis(m, a); });

      three.scene.add(m.group);
      m.group.updateMatrixWorld(true);
      m.bbox.setFromObject(m.group);
      return m;
    });
  }

  // ---- LandXML ------------------------------------------------------------
  function loadLandXml(file, onStep) {
    return file.text().then(function (text) {
      onStep("čítajú sa trasy, povrchy a priečne rezy…");
      return new Promise(function (r) { setTimeout(r, 30); }).then(function () { return text; });
    }).then(function (text) {
      var d = LX.parse(text);
      if (!d.alignments.length && !d.surfaces.length) throw new Error("LandXML neobsahuje trasu ani povrch TIN.");
      var T = Lib.T;
      var m = {
        uid: ++st.uid, name: file.name, file: file, size: file.size, modelID: null,
        schema: "LandXML" + (d.version ? " " + d.version : ""), lx: d,
        color: savedModelColor(file.name) || MODEL_COLORS[(st.uid - 1) % MODEL_COLORS.length], visible: true,
        group: new T.Group(), chunks: [], products: new Map(), classes: new Map(), alignments: [],
        Mi: new T.Matrix4(), bbox: new T.Box3(), map: null
      };
      lxCrs(m);
      placeLandXml(m);
      three.scene.add(m.group);
      return m;
    });
  }

  /* Súradnicový systém LandXML. Hlavičke sa neverí naslepo — Civil 3D píše pri
     S-JTSK často EPSG:2065 (súradnice kladné, osi na juh a západ), hoci súradnice
     sú v EPSG:5514 (záporné, východ a sever). Rozhodujú súradnice: záporné
     v rozsahu S-JTSK → EPSG:5514; kladné pri systéme S-JTSK → preklopia sa
     do EPSG:5514 (lxFlip); inak platí kód z hlavičky. */
  var JTSK_CODES = { "EPSG:2065": 1, "EPSG:5513": 1, "EPSG:5514": 1, "EPSG:5221": 1, "EPSG:102066": 1, "EPSG:102067": 1 };
  function lxCrs(m) {
    var d = m.lx, c = d.crs, code = c && c.code || "";
    var p = d.alignments.length ? [d.alignments[0].hs[0].x, d.alignments[0].hs[0].y]
          : d.surfaces.length ? [d.surfaces[0].pos[0], d.surfaces[0].pos[1]] : null;
    var named = JTSK_CODES[code] || (c && /JTSK|K[rř]ov[aá]k/i.test(c.name || ""));
    m.lxFlip = false; m.lxCode = code; m.lxNote = "";
    if (p && G && G.looksLikeJtsk(p[0], p[1], p[0], p[1])) m.lxCode = "EPSG:5514";
    else if (p && named && G && G.looksLikeJtsk(-p[0], -p[1], -p[0], -p[1])) { m.lxCode = "EPSG:5514"; m.lxFlip = true; }
    if (code && m.lxCode !== code)
      m.lxNote = "hlavička uvádza " + code + ", súradnice zodpovedajú S-JTSK EPSG:5514" +
                 (m.lxFlip ? " — preklopené zo systému s kladnými súradnicami" : "");
  }

  /* Mapové súradnice LandXML → súradnice projektu (4×4 po stĺpcoch, ako v ifc-alignment.js).
     Inverzia georeferencovania z js/ifc-geo.js (toLocal); bez neho identita.
     Preklopenie kladného S-JTSK je otočenie o 180° okolo počiatku (E, N → −E, −N). */
  function landXmlMatrix(m) {
    var g = st.geo.georef, M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    if (g) {
      var c = g.cos / g.scale, sn = g.sin / g.scale;
      M = [c, -sn, 0, 0, sn, c, 0, 0, 0, 0, 1, 0,
           -(c * g.e0 + sn * g.n0), -(-sn * g.e0 + c * g.n0), -g.h0, 1];
    }
    if (m && m.lxFlip) { M[0] = -M[0]; M[1] = -M[1]; M[4] = -M[4]; M[5] = -M[5]; }
    return M;
  }
  function matrixKey(M) { return M.map(function (x) { return x.toFixed(6); }).join(","); }

  /* Geometria LandXML v scéne. Volá sa aj znova, keď sa zmení georeferencovanie
     (napr. IFC s IfcMapConversion nahratý až po LandXML) — trasy a povrchy sa
     preložia, aby sedeli s ostatnými modelmi. */
  function placeLandXml(m) {
    var T = Lib.T, d = m.lx, M = landXmlMatrix(m);
    m.lxKey = matrixKey(M);
    var g = st.geo.georef, code = m.lxCode;
    m.lxWarn = g && code && g.crs && code !== g.crs
      ? "LandXML je v " + code + ", georeferencovanie modelov v " + g.crs + " — nemusia na seba sedieť" : "";

    var reopen = st.sec.al && st.sec.al.m === m ? m.alignments.indexOf(st.sec.al.a) : -1;
    if (reopen >= 0) closeSection();
    if (st.sel && st.sel.m === m) select(null);
    while (m.group.children.length) {
      var old = m.group.children.pop();
      old.traverse(function (o) {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
        if (o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
      });
    }
    m.chunks = []; m.products = new Map(); m.alignments = [];

    // body povrchov v súradniciach projektu + trasy (tie prevádza samo jadro trasy)
    var lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    function grow(x, y, z) {
      if (x < lo[0]) lo[0] = x; if (y < lo[1]) lo[1] = y; if (z < lo[2]) lo[2] = z;
      if (x > hi[0]) hi[0] = x; if (y > hi[1]) hi[1] = y; if (z > hi[2]) hi[2] = z;
    }
    var proj = d.surfaces.map(function (sf) {
      var P = sf.pos, out = new Float64Array(P.length);
      for (var i = 0; i < P.length; i += 3) {
        var E = P[i], N = P[i + 1], H = P[i + 2];
        out[i] = M[0] * E + M[4] * N + M[12];
        out[i + 1] = M[1] * E + M[5] * N + M[13];
        out[i + 2] = H + M[14];
        grow(out[i], out[i + 1], out[i + 2]);
      }
      return out;
    });
    var als = [], lofts = [];
    d.alignments.forEach(function (x) {
      var a = AL.buildAlignment({ name: x.name, hs: x.hs, vs: x.vs, startStation: x.staStart, matrix: M });
      if (!a) return;
      a.speeds = x.speeds; a.speedUnit = x.speedUnit;
      [0, a.length / 2, a.length].forEach(function (t) { var p = a.pointAt(t); grow(p.x, p.y, p.z); });
      als.push(a);
      if (x.sections && x.sections.length) loftSections(a, x, M, d.alignments.length > 1, d.warnings).forEach(function (b) {
        for (var i = 0; i < b.pos.length; i += 3) grow(b.pos[i], b.pos[i + 1], b.pos[i + 2]);
        lofts.push(b);
      });
    });

    // posun k stredu — súradnice v S-JTSK sú na float32 príliš veľké (ako COORDINATE_TO_ORIGIN)
    var cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2, cz = isFinite(lo[2]) ? (lo[2] + hi[2]) / 2 : 0;
    m.Mi.makeTranslation(-cx, -cz, cy);
    if (!st.origin) st.origin = m.Mi.clone();
    m.group.matrixAutoUpdate = false;
    m.group.matrix.copy(st.origin).multiply(m.Mi.clone().invert());
    m.group.updateMatrixWorld(true);

    // mriežka v súradniciach projektu → produkt modelu (povrch TIN alebo útvar z rezov)
    function addMesh(id, cls, name, src, idx, color, info) {
      var n = src.length / 3;
      var pos = new Float32Array(n * 3), col = new Float32Array(n * 4);
      var hex = parseInt(color.slice(1), 16);
      var rgb = [(hex >> 16 & 255) / 255, (hex >> 8 & 255) / 255, (hex & 255) / 255, 1];
      var bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (var k = 0; k < n; k++) {
        // IFC (x, y, z hore) → scéna (x, z, −y), posunuté o Mi
        var X = src[k * 3] - cx, Y = src[k * 3 + 2] - cz, Z = -src[k * 3 + 1] + cy;
        pos[k * 3] = X; pos[k * 3 + 1] = Y; pos[k * 3 + 2] = Z;
        col.set(rgb, k * 4);
        if (X < bb[0]) bb[0] = X; if (Y < bb[1]) bb[1] = Y; if (Z < bb[2]) bb[2] = Z;
        if (X > bb[3]) bb[3] = X; if (Y > bb[4]) bb[4] = Y; if (Z > bb[5]) bb[5] = Z;
      }
      var geo = new T.BufferGeometry();
      geo.setAttribute("position", new T.BufferAttribute(pos, 3));
      geo.setAttribute("color", new T.BufferAttribute(col, 4));
      geo.setIndex(new T.BufferAttribute(idx.slice(), 1));
      geo.computeVertexNormals(); geo.computeBoundingBox(); geo.computeBoundingSphere();
      // telesá koridoru majú ostré hrany — tieňujú sa po plôškach
      var mat = new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide, flatShading: cls === LX_BODY,
        polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 });
      var ch = { m: m, cls: cls, transparent: false, posA: pos, idxA: idx, colA: col,
                 ranges: [{ start: 0, count: idx.length, id: id }], mesh: null };
      ch.mesh = new T.Mesh(geo, mat);
      ch.mesh.userData.ch = ch;
      m.group.add(ch.mesh);
      m.chunks.push(ch);
      m.products.set(id, { id: id, cls: cls, parts: [{ ch: ch, start: 0, count: idx.length }], bb: bb,
        color: rgb, name: name, info: info });
    }
    d.surfaces.forEach(function (sf, si) {
      addMesh(si + 1, LX_CLS, sf.name, proj[si], sf.idx, SURFACE_COLORS[si % SURFACE_COLORS.length], sf);
    });
    lofts.forEach(function (b, i) {
      addMesh(d.surfaces.length + i + 1, b.cls, b.name, b.pos, b.idx,
        b.cls === LX_BODY ? corridorColor(b.name, i) : SURFACE_COLORS[(d.surfaces.length + i) % SURFACE_COLORS.length], b.info);
    });
    // pri telesách koridoru sú čiary z rezov väčšinou pomocné spojnice (kóty, šrafy) —
    // predvolene sa skryjú
    var vis = {}, bodies = lofts.some(function (b) { return b.cls === LX_BODY; });
    m.classes.forEach(function (c, k) { vis[k] = c.visible; });
    m.classes = new Map();
    m.products.forEach(function (p) {
      var c = m.classes.get(p.cls);
      if (!c) m.classes.set(p.cls, c = { n: 0, visible: p.cls in vis ? vis[p.cls] : !(bodies && p.cls === LX_XSURF) });
      c.n++;
    });
    m.chunks.forEach(function (ch) { if (!m.classes.get(ch.cls).visible) ch.mesh.visible = false; });

    als.forEach(function (a, i) {
      a.visible = true; a.key = m.uid + ":" + i;
      buildAxis(m, a);
      m.alignments.push(a);
    });
    m.bbox.setFromObject(m.group);
    if (reopen >= 0 && m.alignments[reopen]) openSection(m, m.alignments[reopen]);
  }

  /* Koridor z priečnych rezov trasy (LandXML CrossSects, js/landxml.js). Tvary
     s rovnakým názvom a stranou sa v susedných rezoch spárujú podľa najbližšieho
     ťažiska a spoja plochou. Výšky od nivelety (Civil 3D) sa rozpoznajú a niveleta
     sa k nim pripočíta. Medzi rezmi sa tvar mení
     lineárne, poloha sa však drží osi trasy (oblúky) a zmena výšky nivelety sa
     pripočíta (výškové oblúky). Uzavreté tvary (vrstvy vozovky) dostanú na začiatku
     a konci súvislého úseku čelá — sú to telesá. Výsledok je v súradniciach projektu:
     [{ cls, name, pos: Float64Array, idx: Uint32Array, info }]. */
  function loftSections(a, x, M, multi, warnings) {
    var k = Math.hypot(M[0], M[1]) || 1;     // mierka georeferencovania pre odsuny
    function warn(msg) { if (warnings.indexOf(msg) < 0) warnings.push(msg); }
    var secs = x.sections.filter(function (s) {
      return s.sta >= a.startStation - 0.01 && s.sta <= a.endStation + 0.01;
    });
    var off = x.sections.length - secs.length;
    if (off) warn("trasa " + a.name + ": " + off + " " + plural(off, "priečny rez je", "priečne rezy sú", "priečnych rezov je") +
                  " mimo jej dĺžky — vynecháva" + (off === 1 ? "" : "jú") + " sa");

    // výšky v rezoch sú absolútne, alebo (Civil 3D) od nivelety trasy — rozhodne
    // väčšina bodov, zvlášť pre tvary návrhu (D) a rezy povrchov (G)
    var zProf = secs.map(function (s) { return a.atStation(s.sta).z - M[14]; });
    var rel = { D: false, G: false };
    if (a.hasVertical) ["D", "G"].forEach(function (kind) {
      var near = 0, tot = 0;
      secs.forEach(function (s, i) {
        s.surfs.forEach(function (sf) {
          if ((sf.design ? "D" : "G") !== kind) return;
          sf.pts.forEach(function (p) { tot++; if (Math.abs(p[1]) < Math.abs(p[1] - zProf[i])) near++; });
        });
      });
      rel[kind] = tot > 0 && near > tot / 2;
    });

    // tvary rezov s väzbou na tvar v susednom reze — rovnaký druh, názov a strana,
    // najpodobnejší rozsah (ľavý a pravý okraj, priemerná výška). Rovnaký názov
    // býva v reze viackrát (Civil 3D: vrstva pod vozovkou aj pod žľabom), preto
    // rozhoduje poloha; tvar sa smie zmeniť najviac o svoju šírku (aspoň o 6 m v súčte okrajov a výšky)
    var items = secs.map(function (s, si) {
      return s.surfs.map(function (sf) {
        var lo = Infinity, hi = -Infinity, z = 0, c = 0;
        sf.pts.forEach(function (p) { z += p[1]; c += p[0]; if (p[0] < lo) lo = p[0]; if (p[0] > hi) hi = p[0]; });
        var kind = sf.design ? "D" : "G";
        z /= sf.pts.length;
        if (!rel[kind]) z -= zProf[si];      // absolútne výšky sa porovnávajú voči nivelete
        // útvar = druh + názov + uzavretosť — Civil 3D volá rovnako vrstvu aj spojnicu
        // na jej okraji; otvorená plocha v telese by rozbila jeho obrys v reze
        return { sf: sf, kind: kind, g: kind + "|" + sf.name + "|" + sf.closed, key: kind + "|" + sf.name + "|" + sf.side + "|" + sf.closed,
                 lo: lo, hi: hi, z: z, c: c / sf.pts.length, w: hi - lo, prev: null, next: null };
      });
    });
    function cost(p, q) { return Math.abs(p.lo - q.lo) + Math.abs(p.hi - q.hi) + Math.abs(p.z - q.z); }
    // rozšírenie posunie celý tvar — posun o s dá cenu 2s; do 3 m (alebo šírky tvaru) je to ten istý tvar
    function near(p, q) { return cost(p, q) <= Math.max(6, p.w, q.w); }
    for (var i = 0; i + 1 < items.length; i++) {
      var groups = new Map();
      items[i].forEach(function (p) { var g = groups.get(p.key) || groups.set(p.key, [[], []]).get(p.key); g[0].push(p); });
      items[i + 1].forEach(function (q) { var g = groups.get(q.key); if (g) g[1].push(q); });
      groups.forEach(function (g) {
        var A = g[0], B = g[1];
        if (!B.length) return;
        // rovnaký počet — poradie zľava doprava sa zachová, aj keď sa celé usporiadanie
        // posunie (rozšírenie); podľa vzdialenosti by sa dva podobné tvary vedľa seba
        // (vrstva pod žľabom a klin pod krajnicou) mohli spárovať krížom
        if (A.length === B.length) {
          var ord = function (p, q) { return p.c - q.c || p.z - q.z; };
          A.sort(ord); B.sort(ord);
          if (A.every(function (p, k) { return near(p, B[k]); })) {
            A.forEach(function (p, k) { p.next = B[k]; B[k].prev = p; });
            return;
          }
        }
        var cand = [];
        A.forEach(function (p) { B.forEach(function (q) { if (near(p, q)) cand.push([cost(p, q), p, q]); }); });
        cand.sort(function (u, v) { return u[0] - v[0]; }).forEach(function (cd) {
          if (!cd[1].next && !cd[2].prev) { cd[1].next = cd[2]; cd[2].prev = cd[1]; }
        });
      });
    }

    var out = new Map();                     // skupina (návrh/povrch + názov + uzavretosť) → útvar
    function body(g, sf) {
      var b = out.get(g);
      if (!b) {
        b = { g: g, name: (multi ? a.name + " · " : "") + sf.name, design: sf.design, closed: sf.closed,
              material: sf.material, pos: [], idx: [], stations: new Set() };
        out.set(g, b);
      }
      return b;
    }
    function put(b, s, p, o, z) {
      b.pos.push(p.x + o * k * p.ty, p.y - o * k * p.tx, z + M[14]);
      b.stations.add(s);
    }

    /* Úsek, v ktorom sa niektorý uzavretý tvar objaví alebo zanikne (koniec žľabu,
       nový dosyp…), sa nedá plynulo spojiť tak, aby tvary na seba presne nadväzovali
       — v reze by medzi nimi ostali prázdne miesta. V takom úseku sa celý rez do
       polovice drží tvarov z predchádzajúceho rezu a od polovice tvarov z ďalšieho:
       tvary jedného rezu do seba presne zapadajú (v polovici úseku je schodík).
       Tvar, pri ktorom susedný rez v tom mieste nemá nič (koniec koridoru), končí
       čelom priamo v reze. */
    var step = secs.map(function (s, k) {
      if (k + 1 >= secs.length) return false;
      if (items[k].some(function (o) { return o.sf.closed && !o.next; }) ||
          items[k + 1].some(function (o) { return o.sf.closed && !o.prev; })) return true;
      // rovnaké tvary, ale iný počet bodov — plynulo, ak v polovici úseku nevznikne medzera
      return items[k].some(function (o) { return o.sf.closed && o.next.sf.pts.length !== o.sf.pts.length; }) && gapAtMid(k);
    });
    /* Vznikne pri plynulom spojení v polovici úseku k medzi tvarmi prázdne miesto?
       Tvary sa nakreslia na mriežku a spočíta sa plocha uzavretá tvarmi, ktorá nie
       je pokrytá; porovná sa s rezmi na koncoch úseku (vzduch v návrhu, napr. pod
       priechodným prierezom, nie je chyba). */
    function gapAtMid(k) {
      var P0 = [], P1 = [], Pm = [];
      items[k].forEach(function (o) {
        if (!o.sf.closed) return;
        var mt = matchShapes(o.sf.pts, o.next.sf.pts, true);
        P0.push(o.sf.pts); P1.push(o.next.sf.pts);
        Pm.push(mt[0].map(function (p, q) { return [(p[0] + mt[1][q][0]) / 2, (p[1] + mt[1][q][1]) / 2]; }));
      });
      return voidArea(Pm) > Math.max(voidArea(P0), voidArea(P1)) + 0.002;
    }
    function covered(it, k) {
      return items[k].some(function (o) {
        return o.sf.closed && o.kind === it.kind && o.lo < it.hi + 1 && o.hi > it.lo - 1;
      });
    }

    for (i = 0; i < secs.length; i++) {
      items[i].forEach(function (it) {
        var A = it.sf, closed = A.closed, isRel = rel[it.kind], b = body(it.g, A);
        if (!closed) {
          if (it.next) { var mt = matchShapes(A.pts, it.next.sf.pts, false); loft(b, i, mt[0], mt[1], false, isRel); }
          return;
        }
        var back = false, fwd = false;
        if (i + 1 < secs.length && step[i]) {
          if (it.next || covered(it, i + 1)) { loft(b, i, A.pts, A.pts, true, isRel, 0, 0.5); capAt(b, i, 0.5, A.pts, isRel); fwd = true; }
        } else if (it.next) {
          var mc = matchShapes(A.pts, it.next.sf.pts, true);
          loft(b, i, mc[0], mc[1], true, isRel); fwd = true;
        }
        if (i > 0 && step[i - 1]) {
          if (it.prev || covered(it, i - 1)) { loft(b, i - 1, A.pts, A.pts, true, isRel, 0.5, 1); capAt(b, i - 1, 0.5, A.pts, isRel); back = true; }
        } else if (it.prev) back = true;
        // čelo tam, kde teleso začína alebo končí
        if (back !== fwd) cap(b, secs[i].sta, a.atStation(secs[i].sta), A.pts, isRel);
      });
    }
    if (rel.D || rel.G) warn("výšky v priečnych rezoch sú od nivelety trasy — pripočítala sa niveleta");

    // výška k bodu rezu v pomernej polohe t medzi rezmi i a i+1: relatívne výšky sedia
    // na nivelete, absolútnym sa pripočíta jej odklon od priamky medzi rezmi
    function zOff(i, t, p, isRel) {
      if (isRel) return p.z - M[14];
      var pA = a.atStation(secs[i].sta), pB = a.atStation(secs[i + 1].sta);
      return p.hasZ ? p.z - (pA.z + (pB.z - pA.z) * t) : 0;
    }
    // plocha medzi rezmi i a i+1 zo spárovaných bodov qa → qb (voliteľne len časť úseku t0…t1)
    function loft(b, i, qa, qb, closed, isRel, t0, t1) {
      if (t0 == null) { t0 = 0; t1 = 1; }
      var n = qa.length, s1 = secs[i].sta, s2 = secs[i + 1].sta, pA = a.atStation(s1), pB = a.atStation(s2);
      // zahustenie: oblúk po ~0,5°, zmena sklonu nivelety po ~2 m
      var dTh = Math.abs(Math.atan2(pA.tx * pB.ty - pA.ty * pB.tx, pA.tx * pB.tx + pA.ty * pB.ty));
      var nsub = Math.ceil(dTh / (0.5 * Math.PI / 180));
      if (pA.hasZ && Math.abs(pA.gradient - pB.gradient) > 1e-6) nsub = Math.max(nsub, Math.ceil((s2 - s1) / 2));
      nsub = Math.max(1, Math.min(nsub, Math.ceil(s2 - s1)));
      nsub = Math.max(1, Math.round(nsub * (t1 - t0)));
      var base = b.pos.length / 3, j, q;
      for (j = 0; j <= nsub; j++) {
        var t = t0 + (t1 - t0) * j / nsub, s = s1 + (s2 - s1) * t, p = a.atStation(s), dz = zOff(i, t, p, isRel);
        for (q = 0; q < n; q++) {
          put(b, s, p, qa[q][0] + (qb[q][0] - qa[q][0]) * t, qa[q][1] + (qb[q][1] - qa[q][1]) * t + dz);
        }
      }
      // uhlopriečka štvoruholníka podľa polohy jeho bodov, nie podľa smeru obchádzania —
      // susedné tvary majú spoločnú hranu opačne a inak by stenu rozdelili inak
      // (skrútená stena → medzera medzi telesami)
      var cols = closed ? n : n - 1;
      for (q = 0; q < cols; q++) {
        var q1 = (q + 1) % n, P0 = qa[q], P1 = qa[q1];
        var flip = P0[0] !== P1[0] ? P0[0] > P1[0] : P0[1] !== P1[1] ? P0[1] > P1[1] : qb[q][0] > qb[q1][0];
        for (j = 0; j < nsub; j++) {
          var r0 = base + j * n, r1 = r0 + n;
          if (!flip) b.idx.push(r0 + q, r0 + q1, r1 + q1, r0 + q, r1 + q1, r1 + q);
          else b.idx.push(r0 + q, r0 + q1, r1 + q, r0 + q1, r1 + q1, r1 + q);
        }
      }
    }
    // čelo v pomernej polohe t medzi rezmi i a i+1
    function capAt(b, i, t, pts, isRel) {
      var s = secs[i].sta + (secs[i + 1].sta - secs[i].sta) * t, p = a.atStation(s);
      cap(b, s, p, pts, isRel, zOff(i, t, p, isRel));
    }
    function cap(b, s, p, pts, isRel, dzIn) {
      var tri, dz = dzIn != null ? dzIn : isRel ? p.z - M[14] : 0;
      try { tri = Lib.T.ShapeUtils.triangulateShape(pts.map(function (q) { return new Lib.T.Vector2(q[0], q[1]); }), []); }
      catch (e) { return; }
      var base = b.pos.length / 3;
      pts.forEach(function (q) { put(b, s, p, q[0], q[1] + dz); });
      tri.forEach(function (t) { b.idx.push(base + t[0], base + t[1], base + t[2]); });
    }

    var res = [];
    out.forEach(function (b) {
      if (!b.idx.length) return;
      var ss = Array.from(b.stations), lo = Math.min.apply(null, ss), hi = Math.max.apply(null, ss);
      var attrs = [["staničenie", AL.formatStation(lo, 2) + " – " + AL.formatStation(hi, 2)],
                   ["druh", b.closed ? "uzavretý tvar (vrstva)" : b.design ? "otvorená čiara návrhu" : "povrch v reze"]];
      if (b.material) attrs.push(["materiál", b.material]);
      attrs.push(["trasa", a.name]);
      res.push({ cls: b.closed ? LX_BODY : LX_XSURF, name: b.name, pos: Float64Array.from(b.pos), idx: Uint32Array.from(b.idx),
                 info: { desc: "", attrs: attrs, points: b.pos.length / 3, faces: b.idx.length / 3 } });
    });
    return res;
  }

  /* Plocha (m²) prázdnych miest uzavretých tvarmi rezu — tvary [[o, z], …] sa vyplnia
     na mriežke, prázdno sa zaleje od okraja a čo ostane nezaliate, je medzera. */
  var voidCanvas = null;
  function voidArea(polys) {
    var lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    polys.forEach(function (P) { P.forEach(function (p) {
      if (p[0] < lo[0]) lo[0] = p[0]; if (p[1] < lo[1]) lo[1] = p[1];
      if (p[0] > hi[0]) hi[0] = p[0]; if (p[1] > hi[1]) hi[1] = p[1];
    }); });
    if (!polys.length) return 0;
    var cell = Math.max(0.02, Math.max(hi[0] - lo[0], hi[1] - lo[1]) / 2000);
    var W = Math.ceil((hi[0] - lo[0]) / cell) + 4, H = Math.ceil((hi[1] - lo[1]) / cell) + 4;
    var cv = voidCanvas || (voidCanvas = document.createElement("canvas"));
    cv.width = W; cv.height = H;
    var ctx = cv.getContext("2d", { willReadFrequently: true });
    ctx.clearRect(0, 0, W, H);
    ctx.beginPath();
    polys.forEach(function (P) {
      P.forEach(function (p, i) {
        var x = (p[0] - lo[0]) / cell + 2, y = H - ((p[1] - lo[1]) / cell + 2);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      });
      ctx.closePath();
    });
    ctx.fill("nonzero");
    var D = ctx.getImageData(0, 0, W, H).data, n = W * H, mark = new Uint8Array(n), stack = [], k;
    for (k = 0; k < n; k++) if (D[k * 4 + 3] > 100) mark[k] = 1;          // pokryté
    for (k = 0; k < W; k++) stack.push(k, n - W + k);
    for (k = 0; k < H; k++) stack.push(k * W, k * W + W - 1);
    while (stack.length) {                                                 // vonkajšie prázdno
      var q = stack.pop();
      if (mark[q]) continue;
      mark[q] = 2;
      var x = q % W;
      if (x > 0) stack.push(q - 1);
      if (x < W - 1) stack.push(q + 1);
      if (q >= W) stack.push(q - W);
      if (q < n - W) stack.push(q + W);
    }
    var holes = 0;
    for (k = 0; k < n; k++) if (!mark[k]) holes++;
    return holes * cell * cell;
  }

  /* Dva tvary rezu na rovnaký počet bodov, aby sa dali spojiť plochou. Pri rovnakom
     počte sa body párujú podľa poradia (uzavretý tvar s najlepším pootočením),
     inak sa body oboch tvarov doplnia na spoločné miesta podľa pomernej dĺžky —
     zlomy oboch tvarov ostanú zachované. */
  function matchShapes(A, B, closed) {
    function area(P) {
      var s = 0;
      for (var i = 0; i < P.length; i++) { var p = P[i], q = P[(i + 1) % P.length]; s += p[0] * q[1] - q[0] * p[1]; }
      return s;
    }
    function d2(p, q) { return (p[0] - q[0]) * (p[0] - q[0]) + (p[1] - q[1]) * (p[1] - q[1]); }
    function rot(P, r) { return P.slice(r).concat(P.slice(0, r)); }
    if (closed) {
      if (area(A) * area(B) < 0) B = B.slice().reverse();
      var best = 0, bestD = Infinity;
      for (var r = 0; r < B.length; r++) {
        var s = 0;
        if (B.length === A.length) for (var i = 0; i < A.length; i++) s += d2(A[i], B[(i + r) % B.length]);
        else s = d2(A[0], B[r]);
        if (s < bestD) { bestD = s; best = r; }
      }
      B = rot(B, best);
    } else if (d2(A[0], B[B.length - 1]) + d2(A[A.length - 1], B[0]) < d2(A[0], B[0]) + d2(A[A.length - 1], B[B.length - 1])) {
      B = B.slice().reverse();
    }
    if (A.length === B.length) return [A, B];

    /* Rôzny počet bodov: body sa spárujú s najbližšími pri zachovanom poradí
       pozdĺž obrysu (DTW), pribudnutý bod sa spáruje s bližším susedom. Bod, ktorý
       majú dve susedné vrstvy spoločný, sa tak v oboch spáruje rovnako — spoločná
       hrana medzi rezmi nerozíde a nevznikne medzi vrstvami škára. */
    function dtw(P, Q) {
      var n = P.length, m = Q.length, C = new Float64Array(n * m), K = new Int8Array(n * m);
      for (var i = 0; i < n; i++) for (var j = 0; j < m; j++) {
        var c = Math.sqrt(d2(P[i], Q[j])), b = Infinity, k = -1, o = i * m + j;
        if (i === 0 && j === 0) b = 0;
        if (i > 0 && j > 0 && C[o - m - 1] < b) { b = C[o - m - 1]; k = 0; }
        if (i > 0 && C[o - m] < b) { b = C[o - m]; k = 1; }
        if (j > 0 && C[o - 1] < b) { b = C[o - 1]; k = 2; }
        C[o] = b + c; K[o] = k;
      }
      var pa = [], pb = [];
      for (i = n - 1, j = m - 1; ;) {
        pa.push(P[i]); pb.push(Q[j]);
        var kk = K[i * m + j];
        if (kk < 0) break;
        if (kk === 0) { i--; j--; } else if (kk === 1) i--; else j--;
      }
      return { cost: C[n * m - 1], a: pa.reverse(), b: pb.reverse() };
    }
    if (!closed) { var r1 = dtw(A, B); return [r1.a, r1.b]; }
    // uzavretý tvar — najlepší začiatok obrysu B
    var bestR = null;
    for (var r2 = 0; r2 < B.length; r2++) {
      var res = dtw(A, rot(B, r2));
      if (!bestR || res.cost < bestR.cost) bestR = res;
    }
    return [bestR.a, bestR.b];
  }

  // upozornenia k LandXML — z čítania súboru a k súradnicovému systému
  function lxNotes(m) { return (m.lxNote ? [m.lxNote] : []).concat(m.lx.warnings); }
  // počty v zozname modelov — povrchy a telesá koridoru
  function lxSummary(m) {
    var nb = 0;
    m.products.forEach(function (p) { if (p.cls === LX_BODY) nb++; });
    var ns = m.products.size - nb;
    return [ns || !nb ? ns + " " + plural(ns, "povrch", "povrchy", "povrchov") : "",
            nb ? nb + " " + plural(nb, "teleso", "telesá", "telies") + " koridoru" : ""].filter(Boolean).join(" · ");
  }

  // návrhová rýchlosť (LandXML) — v danom staničení a súhrn za celú trasu
  function speedAt(a, stn) {
    var v = null;
    (a.speeds || []).forEach(function (s) { if (v == null || s.station <= stn + 1e-6) v = s.speed; });
    return v;
  }
  function speedRange(a) {
    if (!a.speeds || !a.speeds.length) return "";
    var v = a.speeds.map(function (s) { return s.speed; });
    var lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
    return fmt(lo, 0) + (hi > lo ? "–" + fmt(hi, 0) : "") + " " + a.speedUnit;
  }

  /* Po zmene georeferencovania preloží LandXML, ktoré boli umiestnené podľa iného. */
  function syncLandXml() {
    var moved = false;
    st.models.forEach(function (m) {
      if (m.lx && m.lxKey !== matrixKey(landXmlMatrix(m))) { placeLandXml(m); moved = true; }
    });
    return moved;
  }

  /* IFC (m, Z hore) → lokálne súradnice skupiny modelu (Y hore, posunuté ako web-ifc). */
  function ifcToLocal(m, x, y, z) {
    return new Lib.T.Vector3(x, z, -y).applyMatrix4(m.Mi);
  }
  function ifcToWorld(m, x, y, z) {
    return ifcToLocal(m, x, y, z).applyMatrix4(m.group.matrixWorld);
  }

  // ---- os trasy so staničením --------------------------------------------
  function niceStep(raw) {
    var p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
    var f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
  }

  function buildAxis(m, a) {
    var T = Lib.T;
    var pts = a.sample(Math.max(0.5, Math.min(5, a.length / 400)));
    var arr = [];
    pts.forEach(function (p) { var v = ifcToLocal(m, p.x, p.y, p.z); arr.push(v.x, v.y, v.z); });
    var geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.Float32BufferAttribute(arr, 3));
    var line = new T.Line(geo, new T.LineBasicMaterial({ color: AXIS_COLOR, depthTest: false, transparent: true }));
    line.renderOrder = 20;
    var grp = new T.Group();
    grp.add(line);

    // popisy staničenia — okolo 12 na celú trasu, aby sa neprekrývali
    var step = niceStep(a.length / 12);
    if (step < 10) step = 10;
    var s0 = Math.ceil(a.startStation / step) * step;
    for (var s = s0; s <= a.endStation + 1e-6; s += step) addTick(s, false);
    addTick(a.startStation, true); addTick(a.endStation, true);
    function addTick(stn, edge) {
      var p = a.atStation(stn), v = ifcToLocal(m, p.x, p.y, p.z);
      var el = document.createElement("div");
      el.className = "md-tick" + (edge ? " md-tick--edge" : "");
      el.textContent = AL.formatStation(stn, edge ? 3 : 0).replace(/,(\d{3})\.0*$/, ",$1");
      var lab = new Lib.Label(el);
      lab.position.copy(v);
      grp.add(lab);
    }
    a.obj = grp;
    m.group.add(grp);
  }

  // =========================================================================
  //  Viditeľnosť, farby, výber
  // =========================================================================
  function key(m, id) { return m.uid + ":" + id; }
  function productShown(m, p) {
    var k = key(m, p.id);
    if (st.hidden.has(k)) return false;
    if (st.isolate && !st.isolate.has(k)) return false;
    var c = m.classes.get(p.cls);
    return !c || c.visible;
  }

  /* Prepočíta index blokov — skryté prvky z neho vypadnú. */
  function rebuildIndices() {
    st.models.forEach(function (m) {
      m.chunks.forEach(function (ch) {
        var c = m.classes.get(ch.cls);
        var classOn = !c || c.visible;
        ch.mesh.visible = classOn && m.visible;
        if (!ch.mesh.visible) return;
        var src = ch.idxA, out = new Uint32Array(src.length), n = 0, all = true;
        ch.ranges.forEach(function (r) {
          var k = key(m, r.id);
          if (st.hidden.has(k) || (st.isolate && !st.isolate.has(k))) { all = false; return; }
          out.set(src.subarray(r.start, r.start + r.count), n); n += r.count;
        });
        var geo = ch.mesh.geometry;
        geo.setIndex(new Lib.T.BufferAttribute(all ? src.slice() : out.slice(0, n), 1));
        ch.mesh.visible = n > 0 || all;
      });
      m.alignments.forEach(function (a) { if (a.obj) a.obj.visible = m.visible && a.visible; });
    });
    st.sec.prof = null;
    refreshSection();
    requestRender();
  }

  /* Jednotná farba bloku podľa režimu — null = farby zo súboru (vertex colors). */
  function flatColor(m, cls) {
    if (st.colorMode === "model" || (st.colorMode === "class" && m.isTerrain)) return m.color;
    if (st.colorMode === "class") return classColor(cls);
    return null;
  }
  function classColor(cls) { return st.clsColors[cls] || autoClassColor(cls || ""); }
  function savedModelColor(name) { return readPref("md.color." + name, null); }

  function setColorMode(mode) {
    // pri farbách podľa triedy sa rozbalí zoznam tried — tam sa farby menia
    if (mode === "class" && st.colorMode !== "class") st.models.forEach(function (m) { m.clsOpen = true; });
    st.colorMode = mode;
    writePref("md.colorMode", mode);
    applyMaterials(); syncToolbar(); drawSection(); renderLeft();
  }
  function setModelColor(m, hex) {
    m.color = hex.toUpperCase();
    writePref("md.color." + m.name, m.color);
    if (st.colorMode !== "model") { setColorMode("model"); return; }
    applyMaterials(); drawSection(); renderLeft(); renderSide();
  }
  function setClassColor(cls, hex) {
    st.clsColors[cls] = hex.toUpperCase();
    writePref("md.clsColors", JSON.stringify(st.clsColors));
    applyMaterials(); drawSection(); renderLeft();
  }
  function resetClassColors() {
    st.clsColors = {};
    writePref("md.clsColors", "{}");
    applyMaterials(); drawSection(); renderLeft();
  }

  function applyMaterials() {
    var T = Lib.T;
    st.models.forEach(function (m) {
      m.chunks.forEach(function (ch) {
        var mat = ch.mesh.material;
        var flat = flatColor(m, ch.cls);
        mat.vertexColors = !flat;
        mat.color = new T.Color(flat || 0xffffff);
        var transp = st.ghost || ch.transparent;
        mat.transparent = transp;
        mat.opacity = st.ghost ? 0.18 : (ch.transparent && flat ? 0.4 : 1);
        mat.depthWrite = !transp;
        mat.clippingPlanes = three.clip.length ? three.clip : null;
        mat.needsUpdate = true;
      });
    });
    if (three.hilite) {
      three.hilite.material.clippingPlanes = three.clip.length ? three.clip : null;
      three.hilite.material.needsUpdate = true;
    }
    if (st.geo.mesh) {
      [].concat(st.geo.mesh.material).forEach(function (gm) {
        gm.clippingPlanes = three.clip.length ? three.clip : null;
        gm.opacity = st.geo.opt.opacity;
        gm.transparent = st.geo.opt.opacity < 1;
        gm.depthWrite = st.geo.opt.opacity >= 1;
        gm.needsUpdate = true;
      });
    }
    [st.geo.bld, st.geo.knv && st.geo.knv.children[0]].forEach(function (o) {
      if (!o) return;
      o.material.clippingPlanes = three.clip.length ? three.clip : null;
      o.material.needsUpdate = true;
    });
    requestRender();
  }

  function clearHilite() {
    if (three && three.hilite) {
      three.hilite.parent.remove(three.hilite);
      three.hilite.geometry.dispose();
      three.hilite = null;
    }
  }
  function showHilite(m, ps) {
    clearHilite();
    var T = Lib.T, arr = [];
    ps = [].concat(ps);
    ps.forEach(function (p) {
      if (ps.length > 1 && !productShown(m, p)) return;      // skryté časti celku sa nezvýraznia
      p.parts.forEach(function (pt) {
        var P = pt.ch.posA, I = pt.ch.idxA;
        for (var i = pt.start; i < pt.start + pt.count; i++) { var v = I[i] * 3; arr.push(P[v], P[v + 1], P[v + 2]); }
      });
    });
    if (!arr.length) return;
    var geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.Float32BufferAttribute(arr, 3));
    geo.computeVertexNormals();
    var mat = new T.MeshLambertMaterial({ color: HILITE, emissive: 0x6b4a00, side: T.DoubleSide,
      transparent: true, opacity: 0.92, depthTest: true,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      clippingPlanes: three.clip.length ? three.clip : null });
    var mesh = new T.Mesh(geo, mat);
    mesh.renderOrder = 5;
    m.group.add(mesh);
    three.hilite = mesh;
  }

  function select(m, id, opts) {
    opts = opts || {};
    if (st.parc) clearParcel();
    if (!m || id == null) {
      st.sel = null; clearHilite(); renderSide(); drawSection(); requestRender(); treeReveal(); return;
    }
    st.sel = { m: m, id: id };
    // celok (IfcBridgePart, podlažie, zostava…) = všetky prvky s geometriou pod ním
    var ps = selProducts(m, id);
    if (ps.length) showHilite(m, ps); else clearHilite();
    var box = ps.length ? boxOfProducts(m, ps) : null;
    if (box && !box.isEmpty()) {
      if (opts.focus) focusBox(box); else orbitAround(box.getCenter(new Lib.T.Vector3()));
    }
    renderSide();
    drawSection();
    requestRender();
    treeReveal();
  }

  /* Označený prvok sa stane stredom otáčania: cieľ kamery sa k nemu plynulo
     presunie (kamera ostane na mieste, len sa k prvku natočí). */
  var orbitAnim = 0;
  function orbitAround(c) {
    if (!three || !isFinite(c.x)) return;
    var ctl = three.controls, from = ctl.target.clone(), t0 = performance.now();
    cancelAnimationFrame(orbitAnim);
    (function step() {
      var k = Math.min(1, (performance.now() - t0) / 300);
      ctl.target.lerpVectors(from, c, k * (2 - k));
      ctl.update();
      orbitAnim = k < 1 ? requestAnimationFrame(step) : 0;
    })();
  }

  /* Prvky s geometriou, ktoré patria k entite #id: ona sama a všetko, čo je pod
     ňou v priestorovej štruktúre či rozklade (IfcRelAggregates, IfcRelNests,
     IfcRelContainedInSpatialStructure). */
  function selIds(m, id) {
    if (!m.lx && m.modelID != null) {
      try { buildTree(m); } catch (e) { console.warn(e); }
      if (m.tree) { var d = treeDesc(m, "e" + id); if (d.length) return d; }
    }
    return m.products.has(id) ? [id] : [];
  }
  function selProducts(m, id) {
    return selIds(m, id).map(function (i) { return m.products.get(i); }).filter(Boolean);
  }
  function boxOfProducts(m, ps) {
    var box = new Lib.T.Box3();
    ps.forEach(function (p) { if (productShown(m, p)) box.union(boxOfProduct(m, p)); });
    if (box.isEmpty()) ps.forEach(function (p) { box.union(boxOfProduct(m, p)); });
    return box;
  }
  /* Izolácia skupiny: rovnaká skupina znova → zrušiť. */
  function sameIsolation(keys) {
    if (!st.isolate || st.isolate.size !== keys.length) return false;
    for (var i = 0; i < keys.length; i++) if (!st.isolate.has(keys[i])) return false;
    return true;
  }
  function isolateIds(m, ids) {
    var keys = ids.map(function (i) { return key(m, i); });
    if (!keys.length) return;
    st.isolate = sameIsolation(keys) ? null : new Set(keys);
    rebuildIndices(); renderSide(); syncToolbar();
    if (st.isolate) {
      var box = boxOfProducts(m, ids.map(function (i) { return m.products.get(i); }).filter(Boolean));
      if (!box.isEmpty()) focusBox(box);
    }
    if (st.sel) { var sp = selProducts(st.sel.m, st.sel.id); if (sp.length) showHilite(st.sel.m, sp); else clearHilite(); }
    treeSyncChecks();
    requestRender();
  }

  function boxOfProduct(m, p) {
    var T = Lib.T, b = new T.Box3(new T.Vector3(p.bb[0], p.bb[1], p.bb[2]), new T.Vector3(p.bb[3], p.bb[4], p.bb[5]));
    return b.applyMatrix4(m.group.matrixWorld);
  }

  function visibleBox() {
    var T = Lib.T, box = new T.Box3();
    st.models.forEach(function (m) {
      if (!m.visible) return;
      m.chunks.forEach(function (ch) { if (ch.mesh.visible) box.expandByObject(ch.mesh); });
      m.alignments.forEach(function (a) { if (a.obj && a.obj.visible) box.expandByObject(a.obj.children[0]); });
    });
    return box;
  }

  function focusBox(box, dir) {
    if (!three || box.isEmpty()) return;
    cancelAnimationFrame(orbitAnim);
    var T = Lib.T, c = box.getCenter(new T.Vector3()), size = box.getSize(new T.Vector3());
    var r = Math.max(size.length() / 2, 0.5);
    var cam = three.camera;
    var d = dir ? dir.clone().normalize() : cam.position.clone().sub(three.controls.target).normalize();
    if (!isFinite(d.x) || d.lengthSq() < 0.5) d.set(1, 0.8, 1).normalize();
    // úzky pohľad orezáva po šírke — rozhoduje menší z oboch uhlov záberu
    var half = Math.min(cam.fov * Math.PI / 360, Math.atan(Math.tan(cam.fov * Math.PI / 360) * cam.aspect));
    var dist = r / Math.sin(half) * 1.05;
    cam.position.copy(c).addScaledVector(d, dist);
    cam.near = Math.max(0.01, dist / 2000);
    cam.far = Math.max(dist * 20, r * 40);
    cam.updateProjectionMatrix();
    three.controls.target.copy(c);
    three.controls.update();
    requestRender();
  }

  // =========================================================================
  //  Interakcia v 3D
  // =========================================================================
  function clippedOut(p) {
    for (var i = 0; i < three.clip.length; i++) if (three.clip[i].distanceToPoint(p) < 0) return true;
    return false;
  }
  function pick(ev) {
    var T = Lib.T, rect = three.renderer.domElement.getBoundingClientRect();
    var ndc = new T.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
    three.raycaster.setFromCamera(ndc, three.camera);
    var meshes = [];
    st.models.forEach(function (m) {
      if (m.visible) m.chunks.forEach(function (ch) { if (ch.mesh.visible) meshes.push(ch.mesh); });
    });
    var hits = three.raycaster.intersectObjects(meshes, false);
    for (var i = 0; i < hits.length; i++) {
      var h = hits[i];
      if (clippedOut(h.point)) continue;
      var ch = h.object.userData.ch, idx = h.object.geometry.index.array[h.faceIndex * 3];
      // trojuholník → prvok: hľadáme rozsah v pôvodnom indexe podľa prvého vrcholu
      var id = rangeOfVertex(ch, idx);
      if (id != null) return { m: ch.m, id: id, point: h.point };
    }
    return null;
  }
  function rangeOfVertex(ch, vtx) {
    // rozsahy idú vzostupne aj podľa vrcholov (pridávané postupne)
    var R = ch.ranges, lo = 0, hi = R.length - 1, I = ch.idxA;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (I[R[mid].start] <= vtx) lo = mid; else hi = mid - 1;
    }
    return R[lo] ? R[lo].id : null;
  }

  // ---- 3D kocka (navigácia pohľadu) ----------------------------------------
  /* Kocka v rohu 3D pohľadu sa otáča spolu s kamerou. Klik na stenu = pohľad
     kolmo na ňu, na hranu alebo roh = pohľad zošikma. Os scény: Y hore,
     sever projektu (+Y v IFC) je −Z, východ (+X v IFC) je +X.
     Kreslí sa cez CSS 3D — stena je mriežka 3 × 3: stred, hrany a rohy. */
  var CUBE_HALF = 27;
  var CUBE_FACES = [
    // n = normála, up = smer „hore“ na stene pri pohľade zvonku
    { n: [0, 1, 0],  up: [0, 0, -1], label: "TOP",    k: "top",   tip: "zhora (pôdorys)" },
    { n: [0, -1, 0], up: [0, 0, 1],  label: "BOTTOM", k: "bot",   tip: "zdola" },
    { n: [0, 0, 1],  up: [0, 1, 0],  label: "FRONT",  k: "front", tip: "spredu (od juhu)" },
    { n: [0, 0, -1], up: [0, 1, 0],  label: "BACK",   k: "back",  tip: "zozadu (od severu)" },
    { n: [1, 0, 0],  up: [0, 1, 0],  label: "RIGHT",  k: "right", tip: "sprava (od východu)" },
    { n: [-1, 0, 0], up: [0, 1, 0],  label: "LEFT",   k: "left",  tip: "zľava (od západu)" }
  ];
  function v3cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function initCube(host) {
    var H = CUBE_HALF, html = "";
    CUBE_FACES.forEach(function (f) {
      var N = f.n, U = v3cross(f.up, N), V = f.up.map(function (x) { return -x; });
      var mtx = [U[0], U[1], U[2], 0, V[0], V[1], V[2], 0, N[0], N[1], N[2], 0, N[0] * H, N[1] * H, N[2] * H, 1];
      var cells = "";
      for (var j = 0; j < 3; j++) for (var i = 0; i < 3; i++) {
        var d = [0, 1, 2].map(function (k) { return N[k] + (i - 1) * U[k] + (j - 1) * V[k]; });
        var kind = i === 1 && j === 1 ? "f" : (i === 1 || j === 1 ? "e" : "c");
        var tip = kind === "f" ? "Pohľad " + f.tip : kind === "e" ? "Pohľad na hranu" : "Pohľad na roh";
        cells += '<div class="vc__c vc__c--' + kind + '" data-d="' + d.join(",") + '" title="' + tip + '">' +
          (kind === "f" ? "<span>" + f.label + "</span>" : "") + "</div>";
      }
      html += '<div class="vc__f vc__f--' + f.k + '" style="transform:matrix3d(' + mtx.join(",") + ')">' + cells + "</div>";
    });
    var box = document.createElement("div");
    box.className = "vc";
    box.innerHTML =
      '<div class="vc__stage"><div class="vc__cube" id="mdCubeIn">' + html +
        '<div class="vc__ring" style="transform:matrix3d(1,0,0,0, 0,0,1,0, 0,-1,0,0, 0,' + (-H - 3) + ',0,1)">' +
          '<span class="vc__d vc__d--n" title="Sever projektu (+Y v IFC)">N</span>' +
          '<span class="vc__d vc__d--s">S</span><span class="vc__d vc__d--e">E</span><span class="vc__d vc__d--w">W</span></div>' +
      "</div></div>" +
      '<button class="vc__home" title="Domov — celý model v 3D axonometrii (F = celý model z aktuálneho smeru)" aria-label="Domov — celý model v 3D">' +
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.2 7.6 8 2.6l5.8 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path d="M3.8 6.6V13.4h3V10h2.4v3.4h3V6.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></button>';
    host.appendChild(box);
    box.addEventListener("click", function (e) {
      if (e.target.closest(".vc__home")) { focusBox(visibleBox(), new Lib.T.Vector3(1, 0.8, 1)); return; }
      var c = e.target.closest("[data-d]"); if (!c) return;
      var d = c.getAttribute("data-d").split(",").map(Number);
      viewFrom(new Lib.T.Vector3(d[0], d[1], d[2]));
    });
    // roh a hrana patria viacerým stenám — zvýraznia sa všetky ich časti (rovnaký smer)
    function hot(d) {
      Array.prototype.forEach.call(box.querySelectorAll(".vc__c.is-hot"), function (c) { c.classList.remove("is-hot"); });
      if (d) Array.prototype.forEach.call(box.querySelectorAll('.vc__c[data-d="' + d + '"]'), function (c) { c.classList.add("is-hot"); });
    }
    box.addEventListener("mouseover", function (e) { var c = e.target.closest(".vc__c"); hot(c ? c.getAttribute("data-d") : null); });
    box.addEventListener("mouseleave", function () { hot(null); });
    // kocka nesmie pustiť udalosti do 3D pohľadu (výber, otáčanie)
    ["pointerdown", "dblclick", "wheel"].forEach(function (t) {
      box.addEventListener(t, function (e) { e.stopPropagation(); });
    });
    three.cube = box.querySelector("#mdCubeIn");
    updateCube();
  }
  function updateCube() {
    if (!three || !three.cube) return;
    var cam = three.camera;
    cam.updateMatrixWorld();
    var e = cam.matrixWorldInverse.elements;
    // svet → kamera (len otočenie), os Y v CSS smeruje dole
    three.cube.style.transform = "matrix3d(" + [e[0], -e[1], e[2], 0, e[4], -e[5], e[6], 0, e[8], -e[9], e[10], 0, 0, 0, 0, 1]
      .map(function (x) { return Math.abs(x) < 1e-10 ? 0 : x; }).join(",") + ")";
  }
  /* Plynulé otočenie kamery okolo stredu otáčania do smeru dir (od stredu ku kamere). */
  var cubeAnim = 0;
  function viewFrom(dir) {
    if (!three) return;
    var T = Lib.T, ctl = three.controls, cam = three.camera;
    var to = dir.clone().normalize();
    // presne zhora / zdola: malý odklon, aby bol sever hore a kamera sa nepreklopila
    if (Math.abs(to.x) < 1e-6 && Math.abs(to.z) < 1e-6) to.set(0, Math.sign(to.y), 5e-4).normalize();
    var off = cam.position.clone().sub(ctl.target), dist = off.length();
    var from = off.normalize();
    var q = new T.Quaternion().setFromUnitVectors(from, to), id = new T.Quaternion(), qt = new T.Quaternion();
    var t0 = performance.now();
    cancelAnimationFrame(cubeAnim); cancelAnimationFrame(orbitAnim);
    (function step() {
      var k = Math.min(1, (performance.now() - t0) / 350), s = k * (2 - k);
      qt.slerpQuaternions(id, q, s);
      var d = k < 1 ? from.clone().applyQuaternion(qt) : to;
      cam.position.copy(ctl.target).addScaledVector(d, dist);
      ctl.update();
      requestRender();
      cubeAnim = k < 1 ? requestAnimationFrame(step) : 0;
    })();
  }

  function wireViewport() {
    var el = three.renderer.domElement, down = null;
    el.addEventListener("pointerdown", function (e) { down = { x: e.clientX, y: e.clientY }; });
    el.addEventListener("pointerup", function (e) {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || e.button !== 0) { down = null; return; }
      down = null;
      if (meas.on) { measureClick(e); return; }
      var h = pick(e);
      if (h) select(h.m, h.id);
      else { var pc = pickParcel(e); if (pc) selectParcel(pc); else select(null); }
    });
    // v režime merania ukazuje, k čomu sa bod prichytí (raz za snímku)
    var hover = null;
    el.addEventListener("pointermove", function (e) {
      if (!meas.on || e.buttons) { showSnap($("mdSnap"), 0, 0, null); return; }
      var first = !hover; hover = e;
      if (first) requestAnimationFrame(function () {
        var h = hover && pickPoint(hover); hover = null;
        if (h) showSnap($("mdSnap"), h.x, h.y, h.snap); else showSnap($("mdSnap"), 0, 0, null);
      });
    });
    el.addEventListener("pointerleave", function () { showSnap($("mdSnap"), 0, 0, null); });
    el.addEventListener("dblclick", function (e) {
      var h = pick(e);
      if (!h) return;
      cancelAnimationFrame(orbitAnim);
      three.controls.target.copy(h.point);
      three.controls.update();
      requestRender();
    });
  }

  // =========================================================================
  //  Meranie a súradnice
  // =========================================================================
  /* Jeden nástroj v 3D aj v reze či profile: 1. klik ukáže súradnice bodu,
     2. klik pridá druhý bod a vzdialenosti, 3. klik začne nové meranie.
     Body sa prichytávajú k najbližšiemu vrcholu (SNAP_PX). Esc meranie zruší. */
  var SNAP_PX = 10;
  var meas = { on: false, pts: [], obj: null };          // 3D

  /* Bod v súradniciach projektu → všetko, čo sa o ňom dá povedať: projekt,
     mapové súradnice (georeferencovanie) a poloha voči trase. */
  function pointInfo(x, y, z) {
    var out = { x: x, y: y, z: z };
    var g = st.geo.georef;
    if (g) {
      var mp = g.toMap(x, y, z);
      out.E = mp[0]; out.N = mp[1]; out.H = mp[2]; out.crs = g.crs;
      // georeferencovanie bez posunu a otočenia — projekt je priamo mapa
      out.same = !g.e0 && !g.n0 && !g.h0 && g.cos === 1 && g.scale === 1;
    }
    var A = st.sec.al || firstAlignment();
    if (A) {
      var r = stationAt(A.a, x, y, z);
      if (r) { out.km = r.station; out.off = r.offset; out.dz = r.dz; out.inside = r.inside; out.al = A.a.name; }
    }
    return out;
  }
  function firstAlignment() {
    for (var i = 0; i < st.models.length; i++) if (st.models[i].alignments.length) return { m: st.models[i], a: st.models[i].alignments[0] };
    return null;
  }

  /* Kolmý priemet bodu na os trasy: staničenie, odsun (+ vpravo v smere
     staničenia, ako v reze) a výška nad niveletou. Hrubo po zahustených bodoch,
     potom niekoľko krokov Newtonovej metódy. */
  function stationAt(a, x, y, z) {
    var S = a._near || (a._near = a.sample(Math.max(0.5, Math.min(5, a.length / 2000))));
    var best = Infinity, d = 0;
    for (var i = 0; i < S.length - 1; i++) {
      var p = S[i], q = S[i + 1], dx = q.x - p.x, dy = q.y - p.y, l2 = dx * dx + dy * dy;
      var t = l2 ? Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / l2)) : 0;
      var ex = p.x + dx * t - x, ey = p.y + dy * t - y, e2 = ex * ex + ey * ey;
      if (e2 < best) { best = e2; d = p.dist + (q.dist - p.dist) * t; }
    }
    for (var k = 0; k < 5; k++) {
      var c0 = a.pointAt(d);
      d = Math.max(0, Math.min(a.length, d + (x - c0.x) * c0.tx + (y - c0.y) * c0.ty));
    }
    var c = a.pointAt(d);
    return { station: c.station, offset: (x - c.x) * c.ty - (y - c.y) * c.tx,
             dz: c.hasZ ? z - c.z : null, inside: d > 1e-6 && d < a.length - 1e-6 };
  }

  // ---- výpis merania (kompaktný) --------------------------------------------
  function sgn(v, d) { return (v >= 0 ? "+" : "") + fmt(v, d); }
  var SNAP_LABEL = { corner: "roh", mid: "stred hrany", edge: "hrana", face: "plocha", axis: "os" };

  // bod na dva riadky: súradnice (mapové, inak projektu) a poloha voči trase
  function pointLines(P) {
    var l = [P.E != null ? "E " + fmt(P.E, 3) + "  N " + fmt(P.N, 3) + "  H " + fmt(P.H, 3)
                         : "X " + fmt(P.x, 3) + "  Y " + fmt(P.y, 3) + "  Z " + fmt(P.z, 3)];
    if (P.km != null) l.push("km " + AL.formatStation(P.km, 3) + "  " + sgn(P.off, 3) + " m" +
      (P.dz != null ? "  niv. " + sgn(P.dz, 3) : "") + (P.inside ? "" : "  (mimo trasy)"));
    return l;
  }
  // vzdialenosť: hlavná hodnota a doplnky
  function distLine(A, B, long) {
    if (long) {
      var ds = B.q[0] - A.q[0], dv = B.q[1] - A.q[1];
      return { main: "Δkm " + fmt(Math.abs(ds), 3) + " m",
               sub: "Δv " + sgn(dv, 3) + (Math.abs(ds) > 1e-6 ? " · " + fmt(dv / ds * 100, 3) + " %" : "") };
    }
    var dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z, h = Math.hypot(dx, dy);
    var sub = ["vodor. " + fmt(h, 3), "Δv " + sgn(dz, 3)];
    if (h > 1e-6) sub.push(fmt(dz / h * 100, 2) + " %");
    if (A.km != null && B.km != null) sub.push("Δkm " + fmt(B.km - A.km, 3), "Δods. " + sgn(B.off - A.off, 3));
    return { main: fmt(Math.hypot(h, dz), 3) + " m", sub: sub.join(" · ") };
  }

  /* Okno merania: lišta (systém, kopírovať, zrušiť), body A, B a vzdialenosť. */
  var measText = "";
  function measHTML(pts, long) {
    if (!pts.length) return "";
    var crs = pts[0].E != null ? (pts[0].crs === "EPSG:5514" ? "S-JTSK" : pts[0].crs) : "súradnice projektu";
    var html = '<div class="mm__bar"><span class="mm__ttl">meranie</span><span class="mm__crs">' + esc(crs) + "</span>" +
      '<button class="mm__b" data-mm="copy" title="Kopírovať hodnoty">kopírovať</button>' +
      '<button class="mm__b" data-mm="clear" title="Zrušiť meranie (Esc)">×</button></div>';
    var text = [crs];
    pts.forEach(function (P, i) {
      var L = pointLines(P);
      html += '<div class="mm__p"><span class="mm__t">' + "AB"[i] + "</span>" +
        '<div class="mm__ls">' + L.map(function (l, k) { return '<div class="mm__l' + (k ? " mm__l2" : "") + '">' + esc(l) + "</div>"; }).join("") + "</div>" +
        (P.snap ? '<span class="mm__s">' + esc(SNAP_LABEL[P.snap] || P.snap) + "</span>" : "") + "</div>";
      text.push("AB"[i] + ": " + L.join(" | "));
    });
    if (pts.length === 2) {
      var D = distLine(pts[0], pts[1], long);
      html += '<div class="mm__d"><b>' + esc(D.main) + '</b><span>' + esc(D.sub) + "</span></div>";
      text.push("vzdialenosť: " + D.main + " | " + D.sub);
    } else html += '<div class="mm__hint">kliknite na druhý bod</div>';
    measText = text.join("\n").replace(/[  ]/g, " ");
    return html;
  }
  function copyMeas(btn) {
    var done = function () { btn.textContent = "skopírované"; setTimeout(function () { btn.textContent = "kopírovať"; }, 1200); };
    try { navigator.clipboard.writeText(measText).then(done, function () {}); } catch (e) { /* bez schránky */ }
  }

  // ukazovateľ prichytenia pod kurzorom — štvorec roh, trojuholník stred,
  // kosoštvorec hrana, krúžok plocha (ako v CAD)
  function showSnap(el, x, y, type) {
    if (!type) { el.hidden = true; return; }
    el.hidden = false;
    el.className = "mm-snap mm-snap--" + type;
    el.style.transform = "translate(" + Math.round(x) + "px," + Math.round(y) + "px)";
    el.title = SNAP_LABEL[type] || "";
  }

  /* Hrany telesa, ktoré naozaj vidieť: obrys plochy (hrana len jedného
     trojuholníka) a lom (susedné plochy zvierajú viac ako 20°). Uhlopriečky
     z triangulácie rovinných plôch medzi ne nepatria. Počíta sa až pri prvom
     prichytení k prvku a pamätá sa pri ňom. */
  var FEATURE_COS = Math.cos(20 * Math.PI / 180);
  function featureEdges(prod) {
    if (prod._fe) return prod._fe;
    var map = new Map(), segs = [];
    function k(P, i) { return Math.round(P[i] * 1e4) + "," + Math.round(P[i + 1] * 1e4) + "," + Math.round(P[i + 2] * 1e4); }
    prod.parts.forEach(function (pt) {
      var P = pt.ch.posA, I = pt.ch.idxA;
      for (var t = pt.start; t < pt.start + pt.count; t += 3) {
        var a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
        var ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
        var vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
        var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-12) continue;
        nx /= nl; ny /= nl; nz /= nl;
        var ks = [k(P, a), k(P, b), k(P, c)], vs = [a, b, c];
        for (var e = 0; e < 3; e++) {
          var i1 = vs[e], i2 = vs[(e + 1) % 3], k1 = ks[e], k2 = ks[(e + 1) % 3];
          if (k1 === k2) continue;
          var key2 = k1 < k2 ? k1 + "|" + k2 : k2 + "|" + k1, E = map.get(key2);
          if (!E) map.set(key2, { p: [P[i1], P[i1 + 1], P[i1 + 2], P[i2], P[i2 + 1], P[i2 + 2]], n: [nx, ny, nz], c: 1, f: false });
          else {
            E.c++;
            // rovnaká orientácia aj opačná (obojstranné plochy) — rozhoduje uhol rovín
            if (Math.abs(E.n[0] * nx + E.n[1] * ny + E.n[2] * nz) < FEATURE_COS) E.f = true;
          }
        }
      }
    });
    map.forEach(function (E) { if (E.f || E.c !== 2) segs.push.apply(segs, E.p); });
    prod._fe = new Float32Array(segs);
    return prod._fe;
  }

  // ---- 3D ------------------------------------------------------------------
  function setMeasure(on) {
    meas.on = on;
    $("mdMeasure").classList.toggle("is-on", on);
    $("mdView").classList.toggle("is-measure", on);
    if (!on) { clearMeas3D(); showSnap($("mdSnap"), 0, 0, null); }
  }
  function clearMeas3D() {
    meas.pts = [];
    drawMeas3D();
    $("mdMeas").hidden = true;
  }

  /* Bod pod kurzorom s prichytením: roh telesa → stred hrany → bod na hrane →
     plocha. Hľadá sa medzi skutočnými hranami zasiahnutého prvku (featureEdges). */
  function pickPoint(ev) {
    var T = Lib.T, rect = three.renderer.domElement.getBoundingClientRect();
    var mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
    var ndc = new T.Vector2(mx / rect.width * 2 - 1, -my / rect.height * 2 + 1);
    three.raycaster.setFromCamera(ndc, three.camera);
    var meshes = [];
    st.models.forEach(function (m) {
      if (m.visible) m.chunks.forEach(function (ch) { if (ch.mesh.visible) meshes.push(ch.mesh); });
    });
    if (st.geo.mesh && st.geo.mesh.visible) meshes.push(st.geo.mesh);
    var hits = three.raycaster.intersectObjects(meshes, false), h = null;
    for (var i = 0; i < hits.length; i++) if (!clippedOut(hits[i].point) && hits[i].face) { h = hits[i]; break; }
    if (!h) return null;

    var ch = h.object.userData.ch, prod = null;
    if (ch) prod = ch.m.products.get(rangeOfVertex(ch, h.object.geometry.index.array[h.faceIndex * 3]));
    else if (st.geo.model && h.object === st.geo.mesh) prod = st.geo.model.products.get(1);
    var Mw = h.object.matrixWorld, cam = three.camera;
    function scr(x, y, z) {
      var v = new T.Vector3(x, y, z).applyMatrix4(Mw), s = v.clone().project(cam);
      return { v: v, x: (s.x + 1) / 2 * rect.width, y: (1 - s.y) / 2 * rect.height, ok: s.z < 1 };
    }
    var best = { d: SNAP_PX + 1, w: h.point.clone(), type: "face", x: mx, y: my };
    if (prod) {
      var E = featureEdges(prod);
      // len hrany blízko zásahu — pri veľkých povrchoch ich sú státisíce
      var inv = Mw.clone().invert(), hl = h.point.clone().applyMatrix4(inv);
      var px = h.distance * Math.tan(cam.fov * Math.PI / 360) * 2 / rect.height;      // m na pixel v mieste zásahu
      var R = px * SNAP_PX * 4, R2 = R * R;
      var midBest = SNAP_PX * 0.8 + 1, edgeBest = SNAP_PX * 0.8 + 1, mid = null, edge = null;
      for (var e = 0; e < E.length; e += 6) {
        // rýchly test vzdialenosti úsečky od zásahu v priestore
        var ax = E[e], ay = E[e + 1], az = E[e + 2], bx = E[e + 3], by = E[e + 4], bz = E[e + 5];
        var dx = bx - ax, dy = by - ay, dz = bz - az, l2 = dx * dx + dy * dy + dz * dz;
        var t = l2 ? Math.max(0, Math.min(1, ((hl.x - ax) * dx + (hl.y - ay) * dy + (hl.z - az) * dz) / l2)) : 0;
        var qx = ax + dx * t - hl.x, qy = ay + dy * t - hl.y, qz = az + dz * t - hl.z;
        if (qx * qx + qy * qy + qz * qz > R2) continue;
        var A = scr(ax, ay, az), B = scr(bx, by, bz);
        [A, B].forEach(function (P) {
          var d = Math.hypot(P.x - mx, P.y - my);
          if (P.ok && d < best.d && !clippedOut(P.v)) best = { d: d, w: P.v, type: "corner", x: P.x, y: P.y };
        });
        var M = scr((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), dm = Math.hypot(M.x - mx, M.y - my);
        if (M.ok && dm < midBest && !clippedOut(M.v)) { midBest = dm; mid = { w: M.v, type: "mid", x: M.x, y: M.y }; }
        // najbližší bod úsečky na obrazovke
        var sx = B.x - A.x, sy = B.y - A.y, s2 = sx * sx + sy * sy;
        var u = s2 ? Math.max(0, Math.min(1, ((mx - A.x) * sx + (my - A.y) * sy) / s2)) : 0;
        var de = Math.hypot(A.x + sx * u - mx, A.y + sy * u - my);
        if (A.ok && B.ok && de < edgeBest) {
          var W = A.v.clone().lerp(B.v, u);       // (v perspektíve len približne — na milimetre stačí)
          if (!clippedOut(W)) { edgeBest = de; edge = { w: W, type: "edge", x: A.x + sx * u, y: A.y + sy * u }; }
        }
      }
      if (best.type !== "corner") best = mid || edge || best;
    }
    return { w: best.w, snap: best.type, x: best.x, y: best.y };
  }

  function measureClick(ev) {
    var h = pickPoint(ev);
    if (!h) return;
    if (meas.pts.length >= 2) meas.pts = [];
    var p = worldToIfc(st.models[0], h.w), P = pointInfo(p[0], p[1], p[2]);
    P.w = h.w; P.snap = h.snap;
    meas.pts.push(P);
    drawMeas3D();
    var el = $("mdMeas");
    el.innerHTML = measHTML(meas.pts, false);
    el.hidden = false;
  }

  // body, spojnica a popis dĺžky v scéne — kreslia sa cez model (bez hĺbkového testu)
  function drawMeas3D() {
    if (!three) return;
    var T = Lib.T;
    if (meas.obj) {
      three.scene.remove(meas.obj);
      meas.obj.traverse(function (o) {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
        if (o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
      });
      meas.obj = null;
    }
    if (meas.pts.length) {
      var g = new T.Group(), ws = meas.pts.map(function (P) { return P.w; });
      var pg = new T.BufferGeometry().setFromPoints(ws);
      var pts = new T.Points(pg, new T.PointsMaterial({ color: MEAS_COLOR, size: 9, sizeAttenuation: false, depthTest: false, transparent: true }));
      pts.renderOrder = 41;
      g.add(pts);
      ws.forEach(function (w, i) { g.add(label3D("AB"[i], w, "md-mlab md-mlab--pt")); });
      if (ws.length === 2) {
        var line = new T.Line(new T.BufferGeometry().setFromPoints(ws),
          new T.LineDashedMaterial({ color: MEAS_COLOR, dashSize: 0.4, gapSize: 0.25, depthTest: false, transparent: true }));
        line.computeLineDistances();
        line.renderOrder = 40;
        g.add(line);
        var A = meas.pts[0], B = meas.pts[1];
        var len = Math.hypot(B.x - A.x, B.y - A.y, B.z - A.z);
        g.add(label3D(fmt(len, 3) + " m", ws[0].clone().add(ws[1]).multiplyScalar(0.5), "md-mlab"));
      }
      three.scene.add(g);
      meas.obj = g;
    }
    requestRender();
  }
  function label3D(text, pos, cls) {
    var el = document.createElement("div");
    el.className = cls; el.textContent = text;
    var lab = new Lib.Label(el);
    lab.position.copy(pos);
    return lab;
  }

  // ---- rez a profil (2D) ------------------------------------------------------
  // body merania v súradniciach plátna rezu: priečny rez [odsun, výška],
  // profil [staničenie, výška]; zmenou staničenia či režimu sa meranie zruší
  function setSecMeasure(on) {
    st.sec.meas.on = on;
    st.sec.meas.pts = [];
    $("secMeasBtn").classList.toggle("is-on", on);
    $("secWrap").classList.toggle("is-measure", on);
    if (!on) showSnap($("secSnap"), 0, 0, null);
    renderSecMeas();
    drawSection();
  }
  function clearSecMeas() {
    if (!st.sec.meas.pts.length) return;
    st.sec.meas.pts = [];
    renderSecMeas();
  }

  // skutočné súradnice bodu rezu či profilu
  function secPointInfo(q) {
    var A = st.sec.al;
    if (st.sec.mode === "long") {
      var c = A.a.atStation(q[0]);
      return pointInfo(c.x, c.y, q[1]);
    }
    var F = st.sec.data.frame;
    var w = F.P.clone().addScaledVector(F.R, q[0]).add(new Lib.T.Vector3(0, q[1] - F.p.z, 0));
    var p = worldToIfc(A.m, w);
    return pointInfo(p[0], p[1], p[2]);
  }

  // prichytenie v reze / profile: vrchol obrysu → stred úsečky → bod na úsečke;
  // v priečnom reze aj os (niveleta)
  function secSnap(x, y) {
    var long = st.sec.mode === "long";
    var V = long ? st.sec.pview : st.sec.view;
    var toS = long ? function (u, v) { return [pX(V, u), pY(V, v)]; } : function (u, v) { return toScr(V, u, v); };
    var fromS = long ? function (X, Y) { return pInv(V, X, Y); } : function (X, Y) { return fromScr(V, X, Y); };
    var c = { d: SNAP_PX + 1, q: fromS(x, y), type: null, x: x, y: y }, m = null, md = SNAP_PX * 0.8 + 1, e = null, ed = SNAP_PX * 0.8 + 1;
    var items = long ? (st.sec.prof ? st.sec.prof.items : []) : (st.sec.data ? st.sec.data.items : []);
    function lines(L, closed) {
      var n = L.length / 2, S = [];
      for (var i = 0; i < n; i++) S.push(toS(L[i * 2], L[i * 2 + 1]));
      for (i = 0; i < n; i++) {
        var P = S[i], d = Math.hypot(P[0] - x, P[1] - y);
        if (d < c.d) c = { d: d, q: [L[i * 2], L[i * 2 + 1]], type: "corner", x: P[0], y: P[1] };
        var j = i + 1;
        if (j === n) { if (!closed) break; j = 0; }
        var Q = S[j], ui = i * 2, uj = j * 2;
        var mxp = (P[0] + Q[0]) / 2, myp = (P[1] + Q[1]) / 2, dm = Math.hypot(mxp - x, myp - y);
        if (dm < md) { md = dm; m = { q: [(L[ui] + L[uj]) / 2, (L[ui + 1] + L[uj + 1]) / 2], type: "mid", x: mxp, y: myp }; }
        var sx = Q[0] - P[0], sy = Q[1] - P[1], s2 = sx * sx + sy * sy;
        var t = s2 ? Math.max(0, Math.min(1, ((x - P[0]) * sx + (y - P[1]) * sy) / s2)) : 0;
        var de = Math.hypot(P[0] + sx * t - x, P[1] + sy * t - y);
        if (de < ed) { ed = de; e = { q: [L[ui] + (L[uj] - L[ui]) * t, L[ui + 1] + (L[uj + 1] - L[ui + 1]) * t], type: "edge", x: P[0] + sx * t, y: P[1] + sy * t }; }
      }
    }
    items.forEach(function (it) {
      it.loops.forEach(function (L) { lines(L, true); });
      it.open.forEach(function (L) { lines(L, false); });
    });
    if (!long && st.sec.data && st.sec.data.frame.p.hasZ) {
      var ax = toS(0, st.sec.data.frame.p.z), da = Math.hypot(ax[0] - x, ax[1] - y);
      if (da < c.d) c = { d: da, q: [0, st.sec.data.frame.p.z], type: "axis", x: ax[0], y: ax[1] };
    }
    if (!c.type) c = m || e || { q: fromS(x, y), type: null, x: x, y: y };
    return c;
  }

  function secMeasClick(x, y) {
    var M = st.sec.meas, r = secSnap(x, y);
    if (M.pts.length >= 2) M.pts = [];
    M.pts.push({ q: r.q, snap: r.type });
    renderSecMeas();
    drawSection();
  }

  function renderSecMeas() {
    var el = $("secMeas"), M = st.sec.meas;
    if (!M.on || !M.pts.length || !st.sec.al || (st.sec.mode !== "long" && !st.sec.data)) { el.hidden = true; return; }
    var pts = M.pts.map(function (p) { var P = secPointInfo(p.q); P.snap = p.snap; P.q = p.q; return P; });
    el.innerHTML = measHTML(pts, st.sec.mode === "long");
    el.hidden = false;
  }

  // kreslenie merania do plátna rezu / profilu (volá drawSection a drawProfile)
  function drawSecMeas(ctx) {
    var M = st.sec.meas;
    if (!M.on || !M.pts.length) return;
    var long = st.sec.mode === "long", V = long ? st.sec.pview : st.sec.view;
    if (!V) return;
    var S = M.pts.map(function (p) { return long ? [pX(V, p.q[0]), pY(V, p.q[1])] : toScr(V, p.q[0], p.q[1]); });
    ctx.save();
    ctx.strokeStyle = "#0B7A75"; ctx.fillStyle = "#0B7A75"; ctx.lineWidth = 1.5;
    if (S.length === 2) {
      ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(S[0][0], S[0][1]); ctx.lineTo(S[1][0], S[1][1]); ctx.stroke();
      ctx.setLineDash([]);
      // pravouhlý trojuholník — vodorovná a zvislá zložka
      ctx.globalAlpha = 0.45;
      ctx.beginPath(); ctx.moveTo(S[0][0], S[0][1]); ctx.lineTo(S[1][0], S[0][1]); ctx.lineTo(S[1][0], S[1][1]); ctx.stroke();
      ctx.globalAlpha = 1;
      var a = M.pts[0].q, b = M.pts[1].q, txt;
      if (long) {
        var ds = b[0] - a[0], dv = b[1] - a[1];
        txt = fmt(Math.abs(ds), 2) + " m · Δv " + fmt(dv, 3) + (Math.abs(ds) > 1e-6 ? " · " + fmt(dv / ds * 100, 2) + " %" : "");
      } else txt = fmt(Math.hypot(b[0] - a[0], b[1] - a[1]), 3) + " m";
      ctx.font = "600 11px 'IBM Plex Mono', monospace"; ctx.textAlign = "center";
      var mx = (S[0][0] + S[1][0]) / 2, my = (S[0][1] + S[1][1]) / 2 - 8, w = ctx.measureText(txt).width + 10;
      ctx.fillStyle = "rgba(255,255,255,.92)"; ctx.fillRect(mx - w / 2, my - 12, w, 16);
      ctx.fillStyle = "#0B7A75"; ctx.fillText(txt, mx, my);
    }
    S.forEach(function (s, i) {
      ctx.beginPath(); ctx.arc(s[0], s[1], 4, 0, Math.PI * 2); ctx.fill();
      ctx.font = "600 11px 'IBM Plex Mono', monospace"; ctx.textAlign = "left";
      ctx.fillText("AB"[i], s[0] + 6, s[1] - 6);
    });
    ctx.restore();
  }

  // =========================================================================
  //  Rez po trase
  // =========================================================================
  function activeAlignment() { return st.sec.al; }

  /* Rovina rezu v staničení: bod osi, smer trasy, smer „doprava“ a hore (svet). */
  function sectionFrame(stn) {
    var T = Lib.T, A = st.sec.al, a = A.a, m = A.m;
    var p = a.atStation(stn);
    var P = ifcToWorld(m, p.x, p.y, p.z);
    var P2 = ifcToWorld(m, p.x + p.tx, p.y + p.ty, p.z);
    var Tn = P2.sub(P.clone()).setY(0).normalize();
    var up = new T.Vector3(0, 1, 0);
    var Rt = new T.Vector3().crossVectors(Tn, up).normalize();
    return { p: p, P: P, T: Tn, R: Rt, U: up };
  }

  /* Prienik viditeľných prvkov všetkých modelov s rovinou rezu.
     Výsledok v 2D: u = odsun od osi (+ vpravo v smere staničenia), v = výška (m). */
  /* Modely, ktoré sa režú — načítané IFC a k nim terén (ak je zobrazený). */
  function cutModels() {
    return st.geo.model && st.geo.mesh && st.geo.mesh.visible ? st.models.concat([st.geo.model]) : st.models;
  }

  function computeSection(stn) {
    var F = sectionFrame(stn), items = [];
    var halfW = st.sec.width > 0 ? st.sec.width : Infinity;
    cutModels().forEach(function (m) {
      if (!m.visible) return;
      var inv = m.group.matrixWorld.clone().invert();
      var P = F.P.clone().applyMatrix4(inv);
      var Tn = F.T.clone().transformDirection(inv), Rt = F.R.clone().transformDirection(inv), U = F.U.clone().transformDirection(inv);
      var px = P.x, py = P.y, pz = P.z, tx = Tn.x, ty = Tn.y, tz = Tn.z;
      var rx = Rt.x, ry = Rt.y, rz = Rt.z, ux = U.x, uy = U.y, uz = U.z, z0 = F.p.z;
      if (m.lx) { px += tx * LX_NUDGE; py += ty * LX_NUDGE; pz += tz * LX_NUDGE; }
      m.products.forEach(function (prod) {
        if (!productShown(m, prod)) return;
        var bb = prod.bb, neg = false, pos = false;
        for (var c = 0; c < 8; c++) {
          var d = ((c & 1 ? bb[3] : bb[0]) - px) * tx + ((c & 2 ? bb[4] : bb[1]) - py) * ty + ((c & 4 ? bb[5] : bb[2]) - pz) * tz;
          if (d < 0) neg = true; else pos = true;
        }
        if (!(neg && pos)) return;
        var segs = [];
        prod.parts.forEach(function (pt) {
          var Pa = pt.ch.posA, I = pt.ch.idxA;
          for (var i = pt.start; i < pt.start + pt.count; i += 3) {
            var a = I[i] * 3, b = I[i + 1] * 3, cc = I[i + 2] * 3;
            var da = (Pa[a] - px) * tx + (Pa[a + 1] - py) * ty + (Pa[a + 2] - pz) * tz;
            var db = (Pa[b] - px) * tx + (Pa[b + 1] - py) * ty + (Pa[b + 2] - pz) * tz;
            var dc = (Pa[cc] - px) * tx + (Pa[cc + 1] - py) * ty + (Pa[cc + 2] - pz) * tz;
            if ((da > 0 && db > 0 && dc > 0) || (da < 0 && db < 0 && dc < 0)) continue;
            if (da === 0 && db === 0 && dc === 0) continue;     // trojuholník v rovine — obrys dajú susedia
            var out = [];
            edge(a, da, b, db); edge(b, db, cc, dc); edge(cc, dc, a, da);
            if (out.length >= 4) segs.push(out[0], out[1], out[2], out[3]);
          }
          function edge(i1, d1, i2, d2) {
            if (out.length >= 4) return;
            if (d1 === 0) { pushPt(i1, 0); return; }
            if ((d1 < 0) === (d2 < 0) || d2 === 0) return;
            if (after(Pa, i1, i2)) pushPt(i2, d2 / (d2 - d1), i1);
            else pushPt(i1, d1 / (d1 - d2), i2);
          }
          function pushPt(i1, t, i2) {
            var x = Pa[i1], y = Pa[i1 + 1], z = Pa[i1 + 2];
            if (t) { x += (Pa[i2] - x) * t; y += (Pa[i2 + 1] - y) * t; z += (Pa[i2 + 2] - z) * t; }
            var u = (x - px) * rx + (y - py) * ry + (z - pz) * rz;
            var v = (x - px) * ux + (y - py) * uy + (z - pz) * uz + z0;
            // rovnaký bod dvakrát (vrchol na rovine) nepridávame
            if (out.length === 2 && Math.abs(out[0] - u) < 1e-9 && Math.abs(out[1] - v) < 1e-9) return;
            out.push(u, v);
          }
        });
        if (!segs.length) return;
        if (halfW !== Infinity) {
          var keep = [];
          for (var s = 0; s < segs.length; s += 4) {
            if (Math.abs(segs[s]) <= halfW || Math.abs(segs[s + 2]) <= halfW) keep.push(segs[s], segs[s + 1], segs[s + 2], segs[s + 3]);
          }
          segs = keep;
          if (!segs.length) return;
        }
        var ch = chain(segs, !m.isTerrain && !isLxSurface(prod.cls));
        if (prod.cls === LX_BODY) orientLoops(ch.loops);
        items.push({ m: m, id: prod.id, cls: prod.cls, color: prod.color, segs: segs, loops: ch.loops, open: ch.open });
      });
    });
    // terén siaha ďaleko do strán — v reze sa oreže na šírku modelov s presahom
    var ter = items.filter(function (it) { return it.m.isTerrain; });
    if (ter.length && halfW === Infinity) {
      var lo = Infinity, hi = -Infinity;
      items.forEach(function (it) {
        if (it.m.isTerrain) return;
        for (var i = 0; i < it.segs.length; i += 2) { lo = Math.min(lo, it.segs[i]); hi = Math.max(hi, it.segs[i]); }
      });
      if (!isFinite(lo)) { lo = 0; hi = 0; }
      var pad = Math.max(20, (hi - lo) / 2);
      lo -= pad; hi += pad;
      ter.forEach(function (it) {
        var keep = [];
        for (var i = 0; i < it.segs.length; i += 4) {
          if (Math.max(it.segs[i], it.segs[i + 2]) >= lo && Math.min(it.segs[i], it.segs[i + 2]) <= hi) keep.push(it.segs[i], it.segs[i + 1], it.segs[i + 2], it.segs[i + 3]);
        }
        it.segs = keep;
        var c = chain(keep); it.loops = []; it.open = c.loops.concat(c.open);
      });
      items = items.filter(function (it) { return it.segs.length; });
    }
    var bb = [Infinity, Infinity, -Infinity, -Infinity];
    items.forEach(function (it) {
      for (var i = 0; i < it.segs.length; i += 2) {
        var u = it.segs[i], v = it.segs[i + 1];
        if (u < bb[0]) bb[0] = u; if (v < bb[1]) bb[1] = v; if (u > bb[2]) bb[2] = u; if (v > bb[3]) bb[3] = v;
      }
    });
    return { station: stn, frame: F, items: items, bb: bb };
  }

  /* Pravidlo výplne obrysov prvku v reze. Prvok z IFC môže mať otvory — evenodd.
     Teleso koridoru z LandXML otvory nemá, ale jeho tvary s rovnakým názvom sa
     prekrývajú (Civil 3D: vrstvy pod žľabom ležia cez vrstvy pruhu) — pri evenodd
     by prekryv ostal prázdny. Jeho obrysy sa preto otočia rovnakým smerom
     (orientLoops) a vyplnia ako zjednotenie (nonzero). */
  function fillRule(it) { return it.cls === LX_BODY ? "nonzero" : "evenodd"; }
  function orientLoops(loops) {
    loops.forEach(function (L) {
      var a = 0, n = L.length;
      for (var i = 0; i < n; i += 2) { var j = (i + 2) % n; a += L[i] * L[j + 1] - L[j] * L[i + 1]; }
      if (a >= 0) return;
      for (var lo = 0, hi = n - 2; lo < hi; lo += 2, hi -= 2) {
        var u = L[lo], v = L[lo + 1]; L[lo] = L[hi]; L[lo + 1] = L[hi + 1]; L[hi] = u; L[hi + 1] = v;
      }
    });
  }

  /* Je vrchol i „za“ vrcholom j? Priesečník hrany s rovinou sa počíta vždy od
     menšieho konca — susedné trojuholníky (web-ifc má vrcholy pre každú plochu
     zvlášť) tak dajú bitovo rovnaký bod a obrys sa spojí bez medzier. */
  function after(P, i, j) {
    return P[i] !== P[j] ? P[i] > P[j] : P[i + 1] !== P[j + 1] ? P[i + 1] > P[j + 1] : P[i + 2] > P[j + 2];
  }

  /* Úsečky rezu → uzavreté obrysy (na výplň) a otvorené čiary.
     solid = prvok je teleso — otvorené kúsky sa dopoja a malé medzery uzavrú
     (closeGaps); pri ploche (terén, povrch z LandXML) ostanú čiarou. */
  function chain(segs, solid) {
    var Q = 1e4, n = segs.length / 4, adj = new Map(), used = new Uint8Array(n);
    function k(u, v) { return Math.round(u * Q) + "," + Math.round(v * Q); }
    var keys = [];
    for (var i = 0; i < n; i++) {
      var k1 = k(segs[i * 4], segs[i * 4 + 1]), k2 = k(segs[i * 4 + 2], segs[i * 4 + 3]);
      keys.push(k1, k2);
      if (k1 === k2) { used[i] = 1; continue; }
      (adj.get(k1) || adj.set(k1, []).get(k1)).push(i);
      (adj.get(k2) || adj.set(k2, []).get(k2)).push(i);
    }
    function next(kk) {
      var l = adj.get(kk); if (!l) return -1;
      for (var j = 0; j < l.length; j++) if (!used[l[j]]) return l[j];
      return -1;
    }
    var loops = [], open = [];
    for (var s = 0; s < n; s++) {
      if (used[s]) continue;
      used[s] = 1;
      var pts = [segs[s * 4], segs[s * 4 + 1], segs[s * 4 + 2], segs[s * 4 + 3]];
      var startK = keys[s * 2], endK = keys[s * 2 + 1], closed = false;
      for (var guard = 0; guard < n; guard++) {
        var e = next(endK); if (e < 0) break;
        used[e] = 1;
        var fwd = keys[e * 2] === endK;
        var nu = fwd ? segs[e * 4 + 2] : segs[e * 4], nv = fwd ? segs[e * 4 + 3] : segs[e * 4 + 1];
        endK = fwd ? keys[e * 2 + 1] : keys[e * 2];
        if (endK === startK) { closed = true; break; }
        pts.push(nu, nv);
      }
      if (!closed) {
        for (var g2 = 0; g2 < n; g2++) {
          var b = next(startK); if (b < 0) break;
          used[b] = 1;
          var f2 = keys[b * 2] === startK;
          var bu = f2 ? segs[b * 4 + 2] : segs[b * 4], bv = f2 ? segs[b * 4 + 3] : segs[b * 4 + 1];
          startK = f2 ? keys[b * 2 + 1] : keys[b * 2];
          pts.unshift(bu, bv);
          if (startK === endK) { closed = true; break; }
        }
      }
      (closed ? loops : open).push(pts);
    }
    if (solid && open.length) closeGaps(open, loops);
    function keep(closed) {
      return function (L) { L = simplify(L, closed); return L.length >= (closed ? 6 : 4) ? L : null; };
    }
    return { loops: loops.map(keep(true)).filter(Boolean), open: open.map(keep(false)).filter(Boolean) };
  }

  /* Obrys telesa v reze má byť uzavretý — otvorený zostane, keď v geometrii
     chýba stena (odčítané otvory, chyba exportu) alebo sa prvok skladá z telies,
     ktoré sa dotýkajú. Kúsky s koncami bližšie než GAP_JOIN sa spoja; obrys,
     ktorému na uzavretie chýba málo, sa uzavrie priamkou a dostane výplň. */
  var GAP_JOIN = 0.01;         // m
  function closeGaps(open, loops) {
    function d(L, i, M, j) { return Math.hypot(L[i] - M[j], L[i + 1] - M[j + 1]); }
    function rev(L) { var o = []; for (var i = L.length - 2; i >= 0; i -= 2) o.push(L[i], L[i + 1]); return o; }
    for (var changed = true; changed;) {
      changed = false;
      for (var a = 0; a < open.length && !changed; a++) {
        var A = open[a], ae = A.length - 2;
        for (var b = a + 1; b < open.length; b++) {
          var B = open[b], be = B.length - 2, J = null;
          if (d(A, ae, B, 0) < GAP_JOIN) J = A.concat(B);
          else if (d(A, ae, B, be) < GAP_JOIN) J = A.concat(rev(B));
          else if (d(A, 0, B, be) < GAP_JOIN) J = B.concat(A);
          else if (d(A, 0, B, 0) < GAP_JOIN) J = rev(B).concat(A);
          if (J) { open.splice(b, 1); open[a] = J; changed = true; break; }
        }
      }
    }
    for (var k = open.length - 1; k >= 0; k--) {
      var L = open[k], n = L.length;
      if (n < 6) continue;
      var len = 0;
      for (var i = 2; i < n; i += 2) len += Math.hypot(L[i] - L[i - 2], L[i + 1] - L[i - 1]);
      var gap = d(L, 0, L, n - 2);
      if (gap <= Math.max(0.1, Math.min(0.05 * len, 3))) { loops.push(L); open.splice(k, 1); }
    }
  }

  /* Rovná hrana v reze sa skladá z kúskov po trojuholníkoch — body, ktoré od
     priamky odbočujú menej než SIMPLIFY_TOL (aj drobné spätné hroty), vypadnú.
     Čiara je potom naozaj rovná a obrys má len svoje skutočné zlomy. */
  var SIMPLIFY_TOL = 5e-4;     // m
  function simplify(pts, closed) {
    var n = pts.length / 2;
    if (n < 3) return pts;
    var out = [pts[0], pts[1]];
    for (var i = 1; i < n; i++) {
      var x = pts[i * 2], y = pts[i * 2 + 1], k = out.length;
      if (Math.abs(x - out[k - 2]) < 1e-7 && Math.abs(y - out[k - 1]) < 1e-7) continue;   // rovnaký bod
      out.push(x, y);
      // stredný z posledných troch bodov leží na spojnici susedov → netreba ho
      while (out.length >= 6) {
        var m = out.length;
        if (!(offLine(out[m - 6], out[m - 5], out[m - 4], out[m - 3], out[m - 2], out[m - 1]) < SIMPLIFY_TOL)) break;
        out.splice(m - 4, 2);
      }
    }
    if (closed) {
      // aj cez miesto, kde sa obrys uzatvára
      while (out.length >= 8) {
        var L = out.length;
        if (offLine(out[L - 2], out[L - 1], out[0], out[1], out[2], out[3]) < SIMPLIFY_TOL) { out.splice(0, 2); continue; }
        if (offLine(out[L - 4], out[L - 3], out[L - 2], out[L - 1], out[0], out[1]) < SIMPLIFY_TOL) { out.splice(L - 2, 2); continue; }
        break;
      }
    }
    return out;
  }
  // vzdialenosť bodu B od úsečky A–C (pri spätnom hrote od bližšieho konca)
  function offLine(ax, ay, bx, by, cx, cy) {
    var dx = cx - ax, dy = cy - ay, l2 = dx * dx + dy * dy;
    if (l2 < 1e-14) return Math.hypot(bx - ax, by - ay);
    var t = ((bx - ax) * dx + (by - ay) * dy) / l2;
    if (t < 0) return Math.hypot(bx - ax, by - ay);
    if (t > 1) return Math.hypot(bx - cx, by - cy);
    return Math.abs((bx - ax) * dy - (by - ay) * dx) / Math.sqrt(l2);
  }

  function setClip() {
    var T = Lib.T;
    three.clip = [];
    var d = st.sec.data;
    if (d && st.sec.al && st.sec.clip !== "none") {
      var F = d.frame;
      if (st.sec.clip === "ahead") {
        three.clip.push(new T.Plane().setFromNormalAndCoplanarPoint(F.T.clone(), F.P));
      } else if (st.sec.clip === "behind") {
        three.clip.push(new T.Plane().setFromNormalAndCoplanarPoint(F.T.clone().negate(), F.P));
      } else if (st.sec.clip === "band") {
        var b = st.sec.band / 2;
        three.clip.push(new T.Plane().setFromNormalAndCoplanarPoint(F.T.clone(), F.P.clone().addScaledVector(F.T, -b)));
        three.clip.push(new T.Plane().setFromNormalAndCoplanarPoint(F.T.clone().negate(), F.P.clone().addScaledVector(F.T, b)));
      }
    }
    applyMaterials();
  }

  /* Rovina rezu a prienik v 3D scéne. */
  function drawSection3D() {
    var T = Lib.T, g = three.secGroup;
    while (g.children.length) { var c = g.children.pop(); if (c.geometry) c.geometry.dispose(); }
    var d = st.sec.data;
    if (!d || !st.sec.al) { requestRender(); return; }
    var F = d.frame;
    var w = isFinite(d.bb[0]) ? Math.max(Math.abs(d.bb[0]), Math.abs(d.bb[2])) * 2 + 4 : 30;
    if (st.sec.width > 0) w = st.sec.width * 2;
    var hLo = isFinite(d.bb[1]) ? d.bb[1] - 2 : F.p.z - 5, hHi = isFinite(d.bb[3]) ? d.bb[3] + 2 : F.p.z + 5;
    var corners = [[-w / 2, hLo], [w / 2, hLo], [w / 2, hHi], [-w / 2, hHi]].map(function (q) {
      return F.P.clone().addScaledVector(F.R, q[0]).add(new T.Vector3(0, q[1] - F.p.z, 0));
    });
    var pg = new T.BufferGeometry().setFromPoints([corners[0], corners[1], corners[2], corners[0], corners[2], corners[3]]);
    var plane = new T.Mesh(pg, new T.MeshBasicMaterial({ color: 0x4B3F8F, transparent: true, opacity: 0.1, side: T.DoubleSide, depthWrite: false }));
    var frame = new T.LineLoop(new T.BufferGeometry().setFromPoints(corners), new T.LineBasicMaterial({ color: 0x4B3F8F, transparent: true, opacity: 0.55 }));
    g.add(plane, frame);
    var arr = [];
    d.items.forEach(function (it) {
      for (var i = 0; i < it.segs.length; i += 2) {
        var p = F.P.clone().addScaledVector(F.R, it.segs[i]).add(new T.Vector3(0, it.segs[i + 1] - F.p.z, 0));
        arr.push(p.x, p.y, p.z);
      }
    });
    if (arr.length) {
      var sg = new T.BufferGeometry();
      sg.setAttribute("position", new T.Float32BufferAttribute(arr, 3));
      var segs = new T.LineSegments(sg, new T.LineBasicMaterial({ color: 0x241C5C, depthTest: false, transparent: true }));
      segs.renderOrder = 30;
      g.add(segs);
    }
    requestRender();
  }

  function refreshSection() {
    if (!st.sec.al || !three) return;
    st.sec.data = computeSection(st.sec.station);
    if (st.sec.mode === "long" && !st.sec.prof) st.sec.prof = computeProfile();
    if (st.sec.clip !== "none") setClip();
    drawSection3D();
    drawSection();
    renderSecInfo();
  }

  function setStation(stn, opts) {
    var a = st.sec.al && st.sec.al.a;
    if (!a) return;
    stn = Math.max(a.startStation, Math.min(a.endStation, stn));
    st.sec.station = stn;
    if (st.sec.mode !== "long") clearSecMeas();      // body patrili inej rovine rezu
    var keepView = opts && opts.keepView;
    if (!keepView) st.sec.view = null;
    $("secSt").value = AL.formatStation(stn);
    $("secRange").value = String(stn);
    refreshSection();
  }

  function openSection(m, a) {
    st.sec.al = { m: m, a: a };
    st.sec.prof = null; st.sec.pview = null;
    var opts = $("secAl");
    opts.value = a.key;
    $("mdSec").hidden = false;
    var r = $("secRange");
    r.min = String(a.startStation); r.max = String(a.endStation); r.step = "0.001";
    $("secFrom").value = AL.formatStation(a.startStation, 0);
    $("secTo").value = AL.formatStation(a.endStation, 0);
    var s = st.sec.station;
    if (!(s >= a.startStation && s <= a.endStation)) s = a.startStation;
    renderLeft();
    setStation(s);
    requestAnimationFrame(sizeSecCanvas);
  }
  function closeSection() {
    st.sec.meas.pts = []; $("secMeas").hidden = true;
    st.sec.al = null; st.sec.data = null; st.sec.prof = null;
    $("mdSec").hidden = true;
    setClip();
    drawSection3D();
    renderLeft();
  }

  // ---- 2D kreslenie rezu ---------------------------------------------------
  var sec2d = { cv: null, ctx: null, w: 0, h: 0, paths: [] };
  function sizeSecCanvas() {
    var cv = $("secCanvas"); if (!cv) return;
    var r = cv.parentElement.getBoundingClientRect();
    var dpr = pixelRatio();
    sec2d.w = Math.max(200, r.width); sec2d.h = Math.max(200, r.height);
    cv.width = Math.round(sec2d.w * dpr); cv.height = Math.round(sec2d.h * dpr);
    cv.style.width = sec2d.w + "px"; cv.style.height = sec2d.h + "px";
    sec2d.cv = cv; sec2d.ctx = cv.getContext("2d"); sec2d.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawSection();
  }

  function fitView(d) {
    var bb = d.bb, z = d.frame.p.z;
    var u0 = isFinite(bb[0]) ? Math.min(bb[0], -1) : -10, u1 = isFinite(bb[2]) ? Math.max(bb[2], 1) : 10;
    var v0 = isFinite(bb[1]) ? Math.min(bb[1], z) : z - 5, v1 = isFinite(bb[3]) ? Math.max(bb[3], z) : z + 5;
    if (st.sec.width > 0) { u0 = -st.sec.width; u1 = st.sec.width; }
    var w = Math.max(u1 - u0, 2), h = Math.max(v1 - v0, 2);
    var s = Math.min((sec2d.w - 70) / w, (sec2d.h - 60) / h);
    return { s: s, cu: (u0 + u1) / 2, cv: (v0 + v1) / 2 };
  }
  function toScr(V, u, v) { return [sec2d.w / 2 + (u - V.cu) * V.s, sec2d.h / 2 - (v - V.cv) * V.s]; }
  function fromScr(V, x, y) { return [(x - sec2d.w / 2) / V.s + V.cu, -(y - sec2d.h / 2) / V.s + V.cv]; }

  function itemColor(it, a) {
    var c = itemRgb(it);
    return "rgba(" + Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) + "," + a + ")";
  }
  function strokeColor(it) {
    var fl = flatColor(it.m, it.cls);
    var c = fl ? hexRgb(fl) : (it.color || [0.4, 0.4, 0.4]).map(function (x) { return x * 255; });
    return "rgb(" + c.map(function (x) { return Math.round(x * 0.55); }).join(",") + ")";
  }
  function hexRgb(h) { var n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }

  function drawSection() {
    var ctx = sec2d.ctx, d = st.sec.data;
    if (!ctx || $("mdSec").hidden) return;
    // zaoblené spoje — ostrý spoj by na krátkych úsečkách robil hroty
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    if (st.sec.mode === "long") { drawProfile(); return; }
    ctx.clearRect(0, 0, sec2d.w, sec2d.h);
    ctx.fillStyle = "#FCFCFA"; ctx.fillRect(0, 0, sec2d.w, sec2d.h);
    if (!d) return;
    var V = st.sec.view || (st.sec.view = fitView(d));
    var z = d.frame.p.z;

    // mriežka
    var step = niceStep(80 / V.s);
    var a0 = fromScr(V, 0, sec2d.h), a1 = fromScr(V, sec2d.w, 0);
    ctx.lineWidth = 1; ctx.font = "10px 'IBM Plex Mono', monospace";
    for (var u = Math.ceil(a0[0] / step) * step; u <= a1[0]; u += step) {
      var x = Math.round(toScr(V, u, 0)[0]) + 0.5;
      ctx.strokeStyle = Math.abs(u) < 1e-9 ? "#B9A9E3" : "#ECEAE3";
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, sec2d.h); ctx.stroke();
      ctx.fillStyle = "#98958A"; ctx.textAlign = "center";
      var ur = Math.round(u / step) * step;
      ctx.fillText((ur > 0 ? "+" : "") + fmt(ur || 0, step < 1 ? 1 : 0), x, sec2d.h - 6);
    }
    for (var v = Math.ceil(a0[1] / step) * step; v <= a1[1]; v += step) {
      var y = Math.round(toScr(V, 0, v)[1]) + 0.5;
      ctx.strokeStyle = "#ECEAE3";
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(sec2d.w, y); ctx.stroke();
      ctx.fillStyle = "#98958A"; ctx.textAlign = "left";
      ctx.fillText(fmt(Math.round(v / step) * step || 0, step < 1 ? 1 : 0), 6, y - 3);
    }

    // prvky
    var sel = st.sel;
    sec2d.paths = [];
    d.items.forEach(function (it) {
      var isSel = sel && sel.m === it.m && sel.id === it.id;
      var path = new Path2D();
      it.loops.forEach(function (L) {
        for (var i = 0; i < L.length; i += 2) {
          var p = toScr(V, L[i], L[i + 1]);
          if (i === 0) path.moveTo(p[0], p[1]); else path.lineTo(p[0], p[1]);
        }
        path.closePath();
      });
      ctx.fillStyle = isSel ? "rgba(242,169,0,.55)" : itemColor(it, 0.38);
      ctx.fill(path, fillRule(it));
      ctx.strokeStyle = isSel ? "#9C6A00" : strokeColor(it);
      ctx.lineWidth = isSel ? 2 : 1.1;
      ctx.stroke(path);
      if (it.open.length) {
        var op = new Path2D();
        it.open.forEach(function (L) {
          for (var i = 0; i < L.length; i += 2) {
            var p = toScr(V, L[i], L[i + 1]);
            if (i === 0) op.moveTo(p[0], p[1]); else op.lineTo(p[0], p[1]);
          }
        });
        ctx.stroke(op);
      }
      sec2d.paths.push({ it: it, path: path });
    });

    // os trasy a niveleta
    var ax = toScr(V, 0, z);
    ctx.strokeStyle = "#D0216A"; ctx.lineWidth = 1; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(Math.round(ax[0]) + 0.5, 0); ctx.lineTo(Math.round(ax[0]) + 0.5, sec2d.h); ctx.stroke();
    ctx.setLineDash([]);
    if (d.frame.p.hasZ) {
      ctx.fillStyle = "#D0216A";
      ctx.beginPath(); ctx.moveTo(ax[0], ax[1]); ctx.lineTo(ax[0] - 6, ax[1] - 10); ctx.lineTo(ax[0] + 6, ax[1] - 10); ctx.closePath(); ctx.fill();
      ctx.font = "600 11px 'IBM Plex Mono', monospace"; ctx.textAlign = "left";
      ctx.fillText(fmt(z, 3), ax[0] + 9, ax[1] - 4);
    }
    // ľavá / pravá strana
    ctx.font = "600 10px 'IBM Plex Mono', monospace"; ctx.fillStyle = "#98958A";
    ctx.textAlign = "left"; ctx.fillText("◄ vľavo", 8, 16);
    ctx.textAlign = "right"; ctx.fillText("vpravo ►", sec2d.w - 8, 16);
    if (!d.items.length) {
      ctx.textAlign = "center"; ctx.fillStyle = "#5C5A52"; ctx.font = "12px 'IBM Plex Sans', sans-serif";
      ctx.fillText("V tomto staničení rez nepretína žiadny zobrazený prvok.", sec2d.w / 2, sec2d.h / 2 - 20);
    }
    drawSecMeas(ctx);
  }

  function secHit(x, y) {
    var ctx = sec2d.ctx;
    for (var i = sec2d.paths.length - 1; i >= 0; i--) {
      if (sec2d.paths[i].it.m.isTerrain) continue;
      if (ctx.isPointInPath(sec2d.paths[i].path, x * (sec2d.cv.width / sec2d.w), y * (sec2d.cv.height / sec2d.h), fillRule(sec2d.paths[i].it))) return sec2d.paths[i].it;
    }
    // najbližšia čiara do 6 px
    var V = st.sec.view, best = null, bd = 6;
    if (!V || !st.sec.data) return null;
    st.sec.data.items.forEach(function (it) {
      if (it.m.isTerrain) return;
      for (var s = 0; s < it.segs.length; s += 4) {
        var a = toScr(V, it.segs[s], it.segs[s + 1]), b = toScr(V, it.segs[s + 2], it.segs[s + 3]);
        var dd = distSeg(x, y, a, b);
        if (dd < bd) { bd = dd; best = it; }
      }
    });
    return best;
  }
  function distSeg(x, y, a, b) {
    var dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    var t = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0;
    return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
  }

  function wireSecCanvas() {
    var cv = $("secCanvas"), drag = null;
    cv.addEventListener("wheel", function (e) {
      if (st.sec.mode === "long") { e.preventDefault(); profWheel(e); return; }
      if (!st.sec.view) return;
      e.preventDefault();
      var r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, V = st.sec.view;
      var before = fromScr(V, x, y);
      V.s *= Math.pow(1.0015, -e.deltaY);
      var after = fromScr(V, x, y);
      V.cu += before[0] - after[0]; V.cv += before[1] - after[1];
      drawSection();
    }, { passive: false });
    cv.addEventListener("pointerdown", function (e) {
      drag = { x: e.clientX, y: e.clientY, moved: false };
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener("pointermove", function (e) {
      if (st.sec.meas.on && !drag) {
        var rr = cv.getBoundingClientRect(), sn = secSnap(e.clientX - rr.left, e.clientY - rr.top);
        showSnap($("secSnap"), sn.x, sn.y, sn.type);
      } else showSnap($("secSnap"), 0, 0, null);
      if (st.sec.mode === "long") { profMove(e, drag); return; }
      var r = cv.getBoundingClientRect(), V = st.sec.view;
      if (V) {
        var w = fromScr(V, e.clientX - r.left, e.clientY - r.top);
        $("secCursor").textContent = "odsun " + (w[0] >= 0 ? "+" : "") + fmt(w[0], 3) + " m · výška " + fmt(w[1], 3) + " m";
      }
      if (!drag || !V) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (!drag.moved) return;
      V.cu -= dx / V.s; V.cv += dy / V.s;
      drag.x = e.clientX; drag.y = e.clientY;
      drawSection();
    });
    cv.addEventListener("pointerup", function (e) {
      var r = cv.getBoundingClientRect();
      if (drag && !drag.moved && st.sec.meas.on) secMeasClick(e.clientX - r.left, e.clientY - r.top);
      else if (drag && !drag.moved && st.sec.mode === "long") profClick(e.clientX - r.left, e.clientY - r.top);
      else if (drag && !drag.moved) {
        var it = secHit(e.clientX - r.left, e.clientY - r.top);
        if (it) select(it.m, it.id); else select(null);
      }
      drag = null;
    });
    cv.addEventListener("pointerleave", function () { $("secCursor").textContent = ""; showSnap($("secSnap"), 0, 0, null); });
    cv.addEventListener("dblclick", function () {
      if (st.sec.mode === "long") st.sec.pview = null; else st.sec.view = null;
      drawSection();
    });
  }

  function renderSecInfo() {
    var d = st.sec.data, el = $("secInfo");
    if (!d) { el.innerHTML = ""; return; }
    var p = d.frame.p, a = st.sec.al.a;
    var H = { LINE: "priamka", CIRCULARARC: "kružnicový oblúk", CLOTHOID: "klotoida", CUBIC: "kubická parabola",
              BLOSSCURVE: "Blossova prechodnica", COSINECURVE: "kosínusová prechodnica", SINECURVE: "sínusová prechodnica",
              HELMERTCURVE: "Helmertova prechodnica", VIENNESEBEND: "Viedenský oblúk" };
    var Vt = { CONSTANTGRADIENT: "konštantný sklon", PARABOLICARC: "parabolický oblúk", CIRCULARARC: "kružnicový oblúk", CLOTHOID: "klotoida" };
    var rows = [
      ["staničenie", "km " + AL.formatStation(p.station)],
      ["X (projekt)", fmt(p.x, 3) + " m"],
      ["Y (projekt)", fmt(p.y, 3) + " m"],
      ["niveleta", p.hasZ ? fmt(p.z, 3) + " m" : "bez výškového vedenia"],
      ["pozdĺžny sklon", p.hasZ ? fmt(p.gradient * 100, 3) + " %" : "—"],
      ["smerový prvok", (H[p.hType] || p.hType.toLowerCase()) + (p.radius ? " · R " + fmt(Math.abs(p.radius), 1) + (p.radius > 0 ? " (vľavo)" : " (vpravo)") : "")],
      ["výškový prvok", p.hasZ ? (Vt[p.vType] || p.vType.toLowerCase()) + (p.vRadius && p.vType !== "CONSTANTGRADIENT" ? " · R " + fmt(Math.abs(p.vRadius), 0) : "") : "—"]
    ];
    var vn = speedAt(a, p.station);
    if (vn != null) rows.push(["návrhová rýchlosť", fmt(vn, 0) + " " + a.speedUnit]);
    if (p.cant) rows.push(["prevýšenie Ľ / P", fmt(p.cant.left * 1000, 1) + " / " + fmt(p.cant.right * 1000, 1) + " mm"]);
    if (st.sec.mode === "long") rows.push(["prvky v profile", String(st.sec.prof ? st.sec.prof.items.length : 0)]);
    else rows.push(["prvky v reze", String(d.items.length)]);
    el.innerHTML = rows.map(function (r) {
      return '<div class="si"><span class="si__k">' + esc(r[0]) + '</span><span class="si__v">' + esc(r[1]) + '</span></div>';
    }).join("") +
      (st.sec.mode === "long" ? verticalTable(a, p.dist) : "") +
      '<div class="si__note">' + esc(a.name || "trasa") + " · " + esc(st.sec.al.m.name) + "</div>";
  }

  // =========================================================================
  //  Pozdĺžny profil
  // =========================================================================
  /* Prepnutie medzi priečnym rezom a pozdĺžnym profilom. */
  function setMode(mode) {
    st.sec.mode = mode;
    clearSecMeas();
    var long = mode === "long";
    $("secModeX").classList.toggle("is-on", !long);
    $("secModeL").classList.toggle("is-on", long);
    $("secWidthL").hidden = long;
    $("secExagL").hidden = !long;
    $("secSerBox").hidden = long;
    $("secFit").textContent = long ? "celý profil" : "celý rez";
    $("mdSec").classList.toggle("is-long", long);      // profil s tabuľkou potrebuje viac výšky
    $("secCursor").style.bottom = long ? (updateBand() + 24) + "px" : "";
    $("secSvg").textContent = long ? "profil do DXF ↓" : "rez do DXF ↓";
    document.querySelector("#mdSec .sec__tag").textContent = long ? "profil" : "rez";
    if (long && !st.sec.prof && st.sec.al) {
      busySec(true);
      setTimeout(function () {
        st.sec.prof = computeProfile(); busySec(false);
        $("secCursor").style.bottom = (updateBand() + 24) + "px";
        sizeSecCanvas(); renderSecInfo();
      }, 20);
      return;
    }
    sizeSecCanvas();      // panel mení výšku — plátno sa prispôsobí a prekreslí
    renderSecInfo();
  }
  function busySec(on) {
    var ctx = sec2d.ctx; if (!ctx || !on) return;
    ctx.fillStyle = "rgba(252,252,250,.85)"; ctx.fillRect(0, 0, sec2d.w, sec2d.h);
    ctx.fillStyle = "#5C5A52"; ctx.font = "12px 'IBM Plex Mono', monospace"; ctx.textAlign = "center";
    ctx.fillText("počíta sa pozdĺžny profil…", sec2d.w / 2, sec2d.h / 2);
  }

  /* Prienik modelov s rozvinutou zvislou plochou pozdĺž osi trasy. Os sa zahustí
     na krátke úsečky; každá je zvislá rovina obmedzená na svoj úsek, takže
     susedné kúsky sa stretnú presne na zvislici cez bod osi a obrysy sa dajú
     pospájať. Výsledok: x = staničenie, y = výška (m). */
  function computeProfile() {
    var A = st.sec.al; if (!A) return null;
    var a = A.a, m0 = A.m;
    var pts = a.sample(Math.max(0.5, Math.min(5, a.length / 1500)));
    var W = pts.map(function (p) { return ifcToWorld(m0, p.x, p.y, p.z); });
    var items = [], bb = [Infinity, Infinity, -Infinity, -Infinity];

    cutModels().forEach(function (m) {
      if (!m.visible) return;
      var inv = m.group.matrixWorld.clone().invert();
      var L = W.map(function (w) { return w.clone().applyMatrix4(inv); });
      var up = new Lib.T.Vector3(0, 1, 0).transformDirection(inv);
      var ux = up.x, uy = up.y, uz = up.z;

      // mriežka prvkov v pôdoryse — na úsek osi sa testujú len prvky z jeho buniek
      var cell = Math.max(10, a.length / 300), grid = new Map(), big = [];
      var prods = [];
      m.products.forEach(function (p) { if (productShown(m, p)) prods.push(p); });
      prods.forEach(function (p, idx) {
        var i0 = Math.floor(p.bb[0] / cell), i1 = Math.floor(p.bb[3] / cell);
        var k0 = Math.floor(p.bb[2] / cell), k1 = Math.floor(p.bb[5] / cell);
        if ((i1 - i0 + 1) * (k1 - k0 + 1) > 400) { big.push(idx); return; }
        for (var i = i0; i <= i1; i++) for (var k = k0; k <= k1; k++) {
          var key2 = i + "," + k, l = grid.get(key2);
          if (l) l.push(idx); else grid.set(key2, [idx]);
        }
      });
      var segsOf = new Map(), stamp = new Int32Array(prods.length).fill(-1);

      for (var si = 0; si < L.length - 1; si++) {
        var A0 = L[si], A1 = L[si + 1];
        var dx = A1.x - A0.x, dz = A1.z - A0.z, len = Math.hypot(dx, dz);
        if (len < 1e-6) continue;
        var tx = dx / len, tz = dz / len, nx = tz, nz = -tx;     // smer úseku a kolmica v pôdoryse
        var st0 = pts[si].station, dSt = pts[si + 1].station - st0, z0 = pts[si].z;
        var cand = big.slice();
        var ia = Math.floor(Math.min(A0.x, A1.x) / cell), ib = Math.floor(Math.max(A0.x, A1.x) / cell);
        var ka = Math.floor(Math.min(A0.z, A1.z) / cell), kb = Math.floor(Math.max(A0.z, A1.z) / cell);
        for (var ci = ia; ci <= ib; ci++) for (var ck = ka; ck <= kb; ck++) {
          var l2 = grid.get(ci + "," + ck); if (l2) for (var q = 0; q < l2.length; q++) cand.push(l2[q]);
        }
        for (var c = 0; c < cand.length; c++) {
          var pi = cand[c];
          if (stamp[pi] === si) continue;
          stamp[pi] = si;
          var p = prods[pi], b = p.bb;
          // obal prvku musí pretínať rovinu a zasahovať do dĺžky úseku
          var neg = false, pos = false, amin = Infinity, amax = -Infinity;
          for (var cc = 0; cc < 4; cc++) {
            var X = (cc & 1 ? b[3] : b[0]) - A0.x, Z = (cc & 2 ? b[5] : b[2]) - A0.z;
            var dn = X * nx + Z * nz, da = X * tx + Z * tz;
            if (dn < 0) neg = true; else pos = true;
            if (da < amin) amin = da; if (da > amax) amax = da;
          }
          if (!(neg && pos) || amax < (si === 0 ? -0.5 : 0) || amin > len + (si === L.length - 2 ? 0.5 : 0)) continue;
          var out = segsOf.get(p.id);
          // krajné úseky siahajú kúsok za koniec trasy — teselácia telies končí
          // o milimetre ďalej a ich čelá by inak vypadli (obrys by sa neuzavrel)
          var lo = si === 0 ? -0.5 : 0, hi = si === L.length - 2 ? len + 0.5 : len;
          var Ac = m.lx ? { x: A0.x + nx * LX_NUDGE, y: A0.y, z: A0.z + nz * LX_NUDGE } : A0;
          cutProduct(p, Ac, tx, tz, nx, nz, len, lo, hi, st0, dSt, z0, ux, uy, uz, function (x1, y1, x2, y2) {
            if (!out) { out = []; segsOf.set(p.id, out); }
            out.push(x1, y1, x2, y2);
          });
        }
      }
      segsOf.forEach(function (segs, id) {
        var prod = m.products.get(id);
        for (var i = 0; i < segs.length; i += 2) {
          if (segs[i] < bb[0]) bb[0] = segs[i]; if (segs[i] > bb[2]) bb[2] = segs[i];
          if (segs[i + 1] < bb[1]) bb[1] = segs[i + 1]; if (segs[i + 1] > bb[3]) bb[3] = segs[i + 1];
        }
        var ch = chain(segs, !m.isTerrain && !isLxSurface(prod.cls));
        // prvok, ktorý pokračuje za začiatok či koniec trasy, je na hranici profilu
        // odrezaný — obrys s oboma koncami na tejto hranici sa uzavrie zvislou čiarou
        var edgeA = a.startStation - 0.5, edgeB = a.endStation + 0.5;
        var onEdge = function (x) { return Math.abs(x - edgeA) < 1e-4 || Math.abs(x - edgeB) < 1e-4; };
        // (terén je plocha, nie teleso — jeho čiara ostáva otvorená)
        if (!m.isTerrain) ch.open = ch.open.filter(function (Lp) {
          if (Lp.length >= 6 && onEdge(Lp[0]) && onEdge(Lp[Lp.length - 2])) { ch.loops.push(Lp); return false; }
          return true;
        });
        if (prod.cls === LX_BODY) orientLoops(ch.loops);
        items.push({ m: m, id: id, cls: prod.cls, color: prod.color, segs: segs, loops: ch.loops, open: ch.open });
      });
    });

    var nivel = a.hasVertical ? pts.map(function (p) { return [p.station, p.z]; }) : [];
    var curv = pts.map(function (p) { return [p.station, p.radius ? 1 / p.radius : 0]; });
    nivel.forEach(function (n) { if (n[1] < bb[1]) bb[1] = n[1]; if (n[1] > bb[3]) bb[3] = n[1]; });
    return { items: items, bb: bb, nivel: nivel, curv: curv, a: a };
  }

  /* Prienik trojuholníkov jedného prvku so zvislou rovinou úseku osi. */
  function cutProduct(prod, A0, tx, tz, nx, nz, len, lo, hi, st0, dSt, z0, ux, uy, uz, emit) {
    var ax = A0.x, ay = A0.y, az = A0.z, k = dSt / len;
    prod.parts.forEach(function (pt) {
      var P = pt.ch.posA, I = pt.ch.idxA, end = pt.start + pt.count;
      for (var i = pt.start; i < end; i += 3) {
        var a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
        var da = (P[a] - ax) * nx + (P[a + 2] - az) * nz;
        var db = (P[b] - ax) * nx + (P[b + 2] - az) * nz;
        var dc = (P[c] - ax) * nx + (P[c + 2] - az) * nz;
        if ((da > 0 && db > 0 && dc > 0) || (da < 0 && db < 0 && dc < 0)) continue;
        if (da === 0 && db === 0 && dc === 0) continue;
        var q = [];
        edge(a, da, b, db); edge(b, db, c, dc); edge(c, dc, a, da);
        if (q.length < 6) continue;
        // úsečka v rovine: s = vzdialenosť pozdĺž úseku, h = výška
        var s1 = (q[0] - ax) * tx + (q[2] - az) * tz, s2 = (q[3] - ax) * tx + (q[5] - az) * tz;
        var h1 = (q[0] - ax) * ux + (q[1] - ay) * uy + (q[2] - az) * uz + z0;
        var h2 = (q[3] - ax) * ux + (q[4] - ay) * uy + (q[5] - az) * uz + z0;
        // orezanie na dĺžku úseku — s toleranciou, aby čelá telies presne na
        // začiatku a konci trasy nevypadli pre zaokrúhľovaciu chybu
        var eps = 1e-6;
        if ((s1 < lo - eps && s2 < lo - eps) || (s1 > hi + eps && s2 > hi + eps)) continue;
        if (Math.abs(s2 - s1) <= eps) {
          s1 = s2 = Math.max(lo, Math.min(hi, (s1 + s2) / 2));
        } else {
          var t0 = 0, t1 = 1, ds = s2 - s1;
          var ta = (lo - s1) / ds, tb = (hi - s1) / ds;
          t0 = Math.max(t0, Math.min(ta, tb)); t1 = Math.min(t1, Math.max(ta, tb));
          if (t0 >= t1) continue;
          var S1 = s1 + ds * t0, S2 = s1 + ds * t1, H1 = h1 + (h2 - h1) * t0, H2 = h1 + (h2 - h1) * t1;
          s1 = S1; s2 = S2; h1 = H1; h2 = H2;
        }
        emit(st0 + s1 * k, h1, st0 + s2 * k, h2);
      }
      function edge(i1, d1, i2, d2) {
        if (q.length >= 6) return;
        if (d1 === 0) { q.push(P[i1], P[i1 + 1], P[i1 + 2]); return; }
        if ((d1 < 0) === (d2 < 0) || d2 === 0) return;
        if (after(P, i1, i2)) { var sw = i1; i1 = i2; i2 = sw; sw = d1; d1 = d2; d2 = sw; }
        var t = d1 / (d1 - d2);
        q.push(P[i1] + (P[i2] - P[i1]) * t, P[i1 + 1] + (P[i2 + 1] - P[i1 + 1]) * t, P[i1 + 2] + (P[i2 + 2] - P[i1 + 2]) * t);
      }
    });
  }

  // ---- kreslenie profilu ----------------------------------------------------
  /* Tabuľka pod pozdĺžnym profilom ako vo výkrese (STN/ČSN, šablóny Civil 3D):
     výšky nivelety a terénu v staniciach priečnych rezov, staničenie s číslom
     rezu, vzdialenosti medzi rezmi, smerové pomery, prípadne prevýšenie.
     Riadky bez údajov (terén, prevýšenie) sa vynechajú. */
  function profRows() {
    var pr = st.sec.prof, rows = [];
    if (!pr) return [{ key: "smer", h: 34, label: "smerové pomery" }];
    if (pr.a.hasVertical) rows.push({ key: "niv", h: 50, label: "niveleta" });
    if (profSurface(pr)) rows.push({ key: "ter", h: 50, label: "terén" });
    rows.push({ key: "km", h: 70, label: "staničenie" }, { key: "dist", h: 18, label: "vzdialenosti" },
              { key: "smer", h: 46, label: "smerové pomery" });
    if (pr.a.hasCant) rows.push({ key: "cant", h: 50, label: "prevýšenie ľ/p (mm)" });
    return rows;
  }
  // výška tabuľky sa prepočíta pri kreslení (pY ju potrebuje pri každom bode)
  var bandCache = 34;
  function bandH() { return bandCache; }
  function updateBand() { bandCache = profRows().reduce(function (s, r) { return s + r.h; }, 0); return bandCache; }

  /* Povrch pre riadok „terén“ — povrch z LandXML (prednostne pôvodný terén
     podľa názvu), inak terén z mapových podkladov. */
  function profSurface(pr) {
    if (pr.surface !== undefined) return pr.surface;
    var cand = pr.items.filter(function (it) { return it.m.isTerrain || isLxSurface(it.cls); });
    var named = cand.filter(function (it) {
      var p = it.m.products && it.m.products.get(it.id);
      return p && /^(EG|OG)\b|ter[eé]n|existing|p[oô]vodn/i.test(p.name || "");
    });
    pr.surface = named[0] || cand.filter(function (it) { return it.cls === LX_CLS; })[0] || cand[0] || null;
    return pr.surface;
  }
  // výška povrchu v staničení — najvyšší prienik zvislice s čiarami povrchu
  function surfaceAt(it, x) {
    var best = null;
    it.open.concat(it.loops).forEach(function (L) {
      for (var i = 0; i + 3 < L.length; i += 2) {
        var x1 = L[i], x2 = L[i + 2];
        if ((x < x1 && x < x2) || (x > x1 && x > x2) || x1 === x2) continue;
        var z = L[i + 1] + (L[i + 3] - L[i + 1]) * (x - x1) / (x2 - x1);
        if (best == null || z > best) best = z;
      }
    });
    return best;
  }

  /* Lomy nivelety z výškových prvkov: PVI (priesečník dotyčníc), polomer R,
     dĺžka dotyčnice T a vzopätie y = T² / 2R; medzi lomami sklon a dĺžka. */
  function niveletaPvis(a) {
    if (a._pvi) return a._pvi;
    var v = a.vertical, out = [];
    if (!v.length) return (a._pvi = out);
    var z = function (d) { return a.pointAt(d).z; };
    out.push({ d: v[0].start, z: z(v[0].start), T: 0 });
    v.forEach(function (sg, i) {
      if (sg.type === "CONSTANTGRADIENT") {
        // lom bez oblúka — dva priame úseky za sebou s iným sklonom
        var nx = v[i + 1];
        if (nx && nx.type === "CONSTANTGRADIENT" && Math.abs(nx.g0 - sg.g0) > 1e-9) out.push({ d: nx.start, z: z(nx.start), T: 0 });
        return;
      }
      var s0 = sg.start, s1 = sg.start + sg.length, z0 = z(s0), z1 = z(s1), dg = sg.g1 - sg.g0;
      if (Math.abs(dg) < 1e-9) return;
      var d = (z1 - z0 + sg.g0 * s0 - sg.g1 * s1) / (sg.g0 - sg.g1);
      var R = sg.type === "CIRCULARARC" && sg.r ? Math.abs(sg.r) : sg.length / Math.abs(dg);
      var T = sg.type === "CIRCULARARC" && sg.r ? R * Math.abs(dg) / 2 : sg.length / 2;
      out.push({ d: d, z: z0 + sg.g0 * (d - s0), R: R, T: T, y: T * T / (2 * R), s0: s0, s1: s1, crest: dg < 0 });
    });
    var last = v[v.length - 1], de = last.start + last.length;
    out.push({ d: de, z: z(de), T: 0 });
    return (a._pvi = out);
  }

  // staničenia priečnych rezov v profile — po kroku rezu, vrátane začiatku a konca
  function profStations(a) {
    var step = st.sec.step || 20, out = [a.startStation];
    for (var x = Math.floor(a.startStation / step + 1 + 1e-9) * step; x < a.endStation - 1e-6; x += step) out.push(x);
    out.push(a.endStation);
    return out;
  }

  function profFit(pr) {
    var a = pr.a, bb = pr.bb, ex = st.sec.exag;
    var x0 = a.startStation, x1 = a.endStation;
    var y0 = isFinite(bb[1]) ? bb[1] : 0, y1 = isFinite(bb[3]) ? bb[3] : 10;
    if (y1 - y0 < 1) { y0 -= 1; y1 += 1; }
    var H = sec2d.h - updateBand() - 46;
    var sx = Math.min((sec2d.w - 80) / Math.max(x1 - x0, 1), H / ((y1 - y0) * ex));
    return { sx: sx, cs: (x0 + x1) / 2, cv: (y0 + y1) / 2 };
  }
  function pX(V, x) { return 50 + (sec2d.w - 60) / 2 + (x - V.cs) * V.sx; }
  function pY(V, y) { return 16 + (sec2d.h - bandH() - 16) / 2 - (y - V.cv) * V.sx * st.sec.exag; }
  function pInv(V, X, Y) {
    return [(X - 50 - (sec2d.w - 60) / 2) / V.sx + V.cs, -(Y - 16 - (sec2d.h - bandH() - 16) / 2) / (V.sx * st.sec.exag) + V.cv];
  }
  function stLabel(x, step) {
    return AL.formatStation(x, step < 1 ? 1 : 0).replace(/\.0$/, "");
  }

  function drawProfile() {
    var ctx = sec2d.ctx, pr = st.sec.prof, W = sec2d.w, H = sec2d.h;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#FCFCFA"; ctx.fillRect(0, 0, W, H);
    if (!pr) return;
    updateBand();
    var V = st.sec.pview || (st.sec.pview = profFit(pr)), ex = st.sec.exag;
    var plotB = H - bandH();

    // mriežka: staničenia a výšky
    var xs = niceStep(90 / V.sx), ys = niceStep(46 / (V.sx * ex));
    var a0 = pInv(V, 0, plotB), a1 = pInv(V, W, 0);
    ctx.lineWidth = 1; ctx.font = "10px 'IBM Plex Mono', monospace";
    for (var x = Math.ceil(a0[0] / xs) * xs; x <= a1[0]; x += xs) {
      var X = Math.round(pX(V, x)) + 0.5;
      ctx.strokeStyle = "#ECEAE3"; ctx.beginPath(); ctx.moveTo(X, 0); ctx.lineTo(X, plotB); ctx.stroke();
      ctx.fillStyle = "#98958A"; ctx.textAlign = "center";
      ctx.fillText(stLabel(Math.round(x / xs) * xs, xs), X, plotB - 5);
    }
    for (var y = Math.ceil(a0[1] / ys) * ys; y <= a1[1]; y += ys) {
      var Y = Math.round(pY(V, y)) + 0.5;
      ctx.strokeStyle = "#ECEAE3"; ctx.beginPath(); ctx.moveTo(0, Y); ctx.lineTo(W, Y); ctx.stroke();
      ctx.fillStyle = "#98958A"; ctx.textAlign = "left";
      ctx.fillText(fmt(Math.round(y / ys) * ys || 0, ys < 1 ? 1 : 0), 6, Y - 3);
    }
    // začiatok a koniec trasy
    var a = pr.a;
    ctx.fillStyle = "rgba(237,235,228,.6)";
    var xa = pX(V, a.startStation), xb = pX(V, a.endStation);
    if (xa > 0) ctx.fillRect(0, 0, xa, plotB);
    if (xb < W) ctx.fillRect(xb, 0, W - xb, plotB);

    // prvky modelov
    var sel = st.sel;
    sec2d.paths = [];
    pr.items.forEach(function (it) {
      var isSel = sel && sel.m === it.m && sel.id === it.id;
      var path = new Path2D();
      it.loops.forEach(function (L) {
        for (var i = 0; i < L.length; i += 2) {
          var px = pX(V, L[i]), py = pY(V, L[i + 1]);
          if (i === 0) path.moveTo(px, py); else path.lineTo(px, py);
        }
        path.closePath();
      });
      ctx.fillStyle = isSel ? "rgba(242,169,0,.55)" : itemColor(it, 0.38);
      ctx.fill(path, fillRule(it));
      ctx.strokeStyle = isSel ? "#9C6A00" : strokeColor(it);
      ctx.lineWidth = isSel ? 2 : 1;
      ctx.stroke(path);
      if (it.open.length) {
        var op = new Path2D();
        it.open.forEach(function (L) {
          for (var i = 0; i < L.length; i += 2) {
            var px = pX(V, L[i]), py = pY(V, L[i + 1]);
            if (i === 0) op.moveTo(px, py); else op.lineTo(px, py);
          }
        });
        ctx.stroke(op);
      }
      sec2d.paths.push({ it: it, path: path });
    });

    // stopy priečnych rezov — zvislice od nivelety (terénu) po tabuľku
    var stations = profStations(a), surf = profSurface(pr);
    ctx.strokeStyle = "rgba(176,74,160,.45)"; ctx.lineWidth = 1;
    stations.forEach(function (x) {
      var X = Math.round(pX(V, x)) + 0.5;
      if (X < 0 || X > W) return;
      var tops = [];
      if (a.hasVertical) tops.push(a.atStation(x).z);
      var tz = surf ? surfaceAt(surf, x) : null; if (tz != null) tops.push(tz);
      var top = tops.length ? Math.min(pY(V, Math.max.apply(null, tops)), plotB) : 0;
      ctx.beginPath(); ctx.moveTo(X, top); ctx.lineTo(X, plotB); ctx.stroke();
    });

    // niveleta, lomy (PVI) s oblúkmi a sklony
    if (pr.nivel.length) {
      ctx.strokeStyle = "#D0216A"; ctx.lineWidth = 1.6; ctx.beginPath();
      pr.nivel.forEach(function (n, i) { var px = pX(V, n[0]), py = pY(V, n[1]); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
      ctx.stroke();
      ctx.lineWidth = 1;
      var pv = niveletaPvis(a), s0 = a.startStation;
      ctx.font = "10px 'IBM Plex Mono', monospace";
      pv.forEach(function (P, i) {
        var X = pX(V, s0 + P.d), Y = pY(V, P.z);
        if (P.R) {
          // dotyčnice k oblúku až po lom
          ctx.strokeStyle = "rgba(208,33,106,.6)"; ctx.setLineDash([4, 3]);
          ctx.beginPath(); ctx.moveTo(pX(V, s0 + P.s0), pY(V, a.pointAt(P.s0).z)); ctx.lineTo(X, Y);
          ctx.lineTo(pX(V, s0 + P.s1), pY(V, a.pointAt(P.s1).z)); ctx.stroke(); ctx.setLineDash([]);
        }
        if (X < -60 || X > W + 60) return;
        ctx.strokeStyle = "#D0216A"; ctx.fillStyle = "#FCFCFA";
        ctx.beginPath(); ctx.arc(X, Y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        // zvislica nad lomom s popisom oblúka a staničením lomu
        var up = Math.max(14, Y - 70);
        ctx.beginPath(); ctx.moveTo(X + 0.5, Y - 4); ctx.lineTo(X + 0.5, up); ctx.stroke();
        ctx.fillStyle = "#A01B55"; ctx.textAlign = "left";
        if (P.R) {
          ctx.font = "600 10px 'IBM Plex Mono', monospace";
          ctx.fillText("R = " + fmt(P.R, 2), X + 4, up + 8);
          ctx.font = "10px 'IBM Plex Mono', monospace";
          ctx.fillText("T = " + fmt(P.T, 3), X + 4, up + 20);
          ctx.fillText("y = " + fmt(P.y, 3), X + 4, up + 32);
        }
        ctx.save(); ctx.translate(X - 3, Y - 8); ctx.rotate(-Math.PI / 2);
        ctx.textAlign = "left"; ctx.font = "9.5px 'IBM Plex Mono', monospace";
        ctx.fillText(AL.formatStation(s0 + P.d, 2) + " · " + fmt(P.z, 3), 0, 0);
        ctx.restore();
        // sklon a dĺžka medzi lomami, v zátvorke priama časť medzi oblúkmi
        var N = pv[i + 1]; if (!N) return;
        var X2 = pX(V, s0 + N.d), Y2 = pY(V, N.z);
        if (X2 - X < 90 || X2 < 0 || X > W) return;
        var g = (N.z - P.z) / (N.d - P.d), dl = N.d - P.d, tan = dl - P.T - N.T;
        var txt = (g >= 0 ? "+" : "") + fmt(g * 100, 3) + " % dl. " + fmt(dl, 2) + (P.T || N.T ? " (" + fmt(tan, 2) + ")" : "");
        ctx.save(); ctx.translate((X + X2) / 2, (Y + Y2) / 2); ctx.rotate(Math.atan2(Y2 - Y, X2 - X));
        ctx.font = "600 10px 'IBM Plex Mono', monospace"; ctx.textAlign = "center"; ctx.fillStyle = "#A01B55";
        if (ctx.measureText(txt).width < X2 - X - 20) ctx.fillText(txt, 0, -6);
        ctx.restore();
      });
    } else {
      ctx.fillStyle = "#8A5A00"; ctx.font = "11px 'IBM Plex Sans', sans-serif"; ctx.textAlign = "left";
      ctx.fillText("Trasa nemá výškové vedenie (IfcAlignmentVertical) — zobrazujú sa len prieniky modelov.", 60, 34);
    }

    // aktuálne staničenie priečneho rezu
    var cx = Math.round(pX(V, st.sec.station)) + 0.5;
    ctx.strokeStyle = "#4B3F8F"; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, plotB); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = "600 10px 'IBM Plex Mono', monospace"; ctx.textAlign = "center";
    var tag = "km " + AL.formatStation(st.sec.station, 2), tw = ctx.measureText(tag).width + 10;
    ctx.fillStyle = "#4B3F8F"; ctx.fillRect(cx - tw / 2, 2, tw, 15);
    ctx.fillStyle = "#fff"; ctx.fillText(tag, cx, 13);

    profTable(ctx, pr, V, plotB, stations, surf);
    drawSecMeas(ctx);
  }

  /* Tabuľka pod profilom. Hodnoty v staniciach rezov sú otočené o 90°; keď sú
     stanice na obrazovke príliš husto, popisuje sa len každá n-tá. */
  function profTable(ctx, pr, V, plotB, stations, surf) {
    var W = sec2d.w, a = pr.a, rows = profRows(), y = plotB;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, plotB, W, sec2d.h - plotB);
    var vis = stations.filter(function (x) { var X = pX(V, x); return X > -20 && X < W + 20; });
    var gap = vis.length > 1 ? (pX(V, vis[vis.length - 1]) - pX(V, vis[0])) / (vis.length - 1) : 99;
    var every = Math.max(1, Math.ceil(13 / Math.max(gap, 1e-6)));
    var numOf = new Map(stations.map(function (x, i) { return [x, i + 1]; }));
    var shown = vis.filter(function (x) { var n = numOf.get(x); return n === 1 || n === stations.length || (n - 1) % every === 0; });

    function rot(txt, X, yb, color, bold) {
      ctx.save(); ctx.translate(X + 3.5, yb - 4); ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = color; ctx.font = (bold ? "600 " : "") + "9.5px 'IBM Plex Mono', monospace"; ctx.textAlign = "left";
      ctx.fillText(txt, 0, 0); ctx.restore();
    }
    function ticks(y0, h) {
      ctx.strokeStyle = "#ECEAE3";
      shown.forEach(function (x) { var X = Math.round(pX(V, x)) + 0.5; ctx.beginPath(); ctx.moveTo(X, y0); ctx.lineTo(X, y0 + h); ctx.stroke(); });
    }

    rows.forEach(function (r) {
      ctx.strokeStyle = "#D3CFC4"; ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
      if (r.key === "niv") {
        ticks(y, r.h);
        shown.forEach(function (x) { rot(fmt(a.atStation(x).z, 3), pX(V, x), y + r.h, "#A01B55", true); });
      } else if (r.key === "ter") {
        ticks(y, r.h);
        shown.forEach(function (x) { var z = surfaceAt(surf, x); if (z != null) rot(fmt(z, 3), pX(V, x), y + r.h, "#2E6B3A"); });
      } else if (r.key === "km") {
        ticks(y + 18, r.h - 18);
        shown.forEach(function (x) {
          var X = pX(V, x);
          ctx.strokeStyle = "#B04AA0"; ctx.fillStyle = "#fff";
          ctx.beginPath(); ctx.arc(X, y + 9, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.fillStyle = "#B04AA0"; ctx.font = "600 8.5px 'IBM Plex Mono', monospace"; ctx.textAlign = "center";
          ctx.fillText(String(numOf.get(x)), X, y + 12);
          rot(AL.formatStation(x, 2), X, y + r.h, "#2A2925");
        });
      } else if (r.key === "dist") {
        ctx.font = "9.5px 'IBM Plex Mono', monospace"; ctx.textAlign = "center"; ctx.fillStyle = "#5C5A52";
        for (var i = 0; i + 1 < stations.length; i++) {
          var X1 = pX(V, stations[i]), X2 = pX(V, stations[i + 1]);
          if (X2 < 0 || X1 > W) continue;
          ctx.strokeStyle = "#ECEAE3"; ctx.beginPath(); ctx.moveTo(Math.round(X1) + 0.5, y); ctx.lineTo(Math.round(X1) + 0.5, y + r.h); ctx.stroke();
          if (X2 - X1 > 34) ctx.fillText(fmt(stations[i + 1] - stations[i], 2), (X1 + X2) / 2, y + 13);
        }
      } else if (r.key === "smer") {
        smerRow(ctx, pr, V, y, r.h);
      } else if (r.key === "cant") {
        ticks(y, r.h);
        shown.forEach(function (x) {
          var c = a.atStation(x).cant;
          if (c) rot(fmt(c.left * 1000, 0) + " / " + fmt(c.right * 1000, 0), pX(V, x), y + r.h, "#4B3F8F");
        });
      }
      // názov riadku
      ctx.font = "9px 'IBM Plex Mono', monospace"; ctx.textAlign = "left";
      var lw = ctx.measureText(r.label).width + 8;
      ctx.fillStyle = "rgba(255,255,255,.9)"; ctx.fillRect(0, y + 1, lw, 12);
      ctx.fillStyle = "#98958A"; ctx.fillText(r.label, 4, y + 10);
      y += r.h;
    });
    ctx.textAlign = "right"; ctx.fillStyle = "#98958A"; ctx.font = "9px 'IBM Plex Mono', monospace";
    ctx.fillText("prevýšenie " + st.sec.exag + "× · ▲ vľavo  ▼ vpravo", W - 8, plotB - 4);
  }

  /* Smerové pomery: diagram krivosti a popis každého prvku — priama s dĺžkou,
     oblúk s polomerom, prechodnica s parametrom A a dĺžkou; hranice prvkov
     so staničením. */
  function smerRow(ctx, pr, V, y, h) {
    var W = sec2d.w, a = pr.a, mid = y + h / 2 + 4, kmax = 0;
    pr.curv.forEach(function (c) { kmax = Math.max(kmax, Math.abs(c[1])); });
    ctx.strokeStyle = "#ECEAE3"; ctx.beginPath(); ctx.moveTo(0, mid + 0.5); ctx.lineTo(W, mid + 0.5); ctx.stroke();
    if (kmax > 0) {
      ctx.strokeStyle = "#4B3F8F"; ctx.lineWidth = 1.3; ctx.beginPath();
      pr.curv.forEach(function (c, i) {
        var px = pX(V, c[0]), py = mid - c[1] / kmax * (h / 2 - 12);
        if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      });
      ctx.stroke(); ctx.lineWidth = 1;
    }
    var NAME = { LINE: "priama", CIRCULARARC: "oblúk" };
    a.horizontal.forEach(function (e) {
      var s0 = a.startStation + e.start, X1 = pX(V, s0), X2 = pX(V, s0 + e.length);
      if (X2 < 0 || X1 > W) return;
      ctx.strokeStyle = "#B8B3A6"; ctx.beginPath(); ctx.moveTo(Math.round(X1) + 0.5, y); ctx.lineTo(Math.round(X1) + 0.5, y + h); ctx.stroke();
      var R = Math.abs(e.r0 || e.r1 || 0), txt;
      if (e.type === "LINE") txt = "priama dl. " + fmt(e.length, 2);
      else if (e.type === "CIRCULARARC") txt = "R = " + fmt(Math.abs(e.r0), 2) + " dl. " + fmt(e.length, 2);
      else {
        // prechodnica — parameter A = √(R·L) k väčšiemu polomeru
        var Rp = Math.max(Math.abs(e.r0 || 0), Math.abs(e.r1 || 0));
        txt = (Rp ? "A = " + fmt(Math.sqrt(Rp * e.length), 2) + " " : "") + "L = " + fmt(e.length, 2);
      }
      ctx.font = "9.5px 'IBM Plex Mono', monospace"; ctx.textAlign = "center"; ctx.fillStyle = "#4B3F8F";
      var tw = ctx.measureText(txt).width;
      // stred prvku, no pri prvku presahujúcom okraj plátna v jeho viditeľnej časti
      var cx = Math.max(Math.max(X1, 0) + tw / 2 + 3, Math.min((X1 + X2) / 2, Math.min(X2, W) - tw / 2 - 3));
      if (tw < X2 - X1 - 6) ctx.fillText(txt, cx, y + 11);
      // staničenie hranice prvku (otočené), ak je miesto
      if (X2 - X1 > 12 && X1 > 0) {
        ctx.save(); ctx.translate(X1 - 2, y + h - 3); ctx.rotate(-Math.PI / 2);
        ctx.font = "8.5px 'IBM Plex Mono', monospace"; ctx.textAlign = "left"; ctx.fillStyle = "#7A7568";
        ctx.fillText(AL.formatStation(s0, 2), 0, 0); ctx.restore();
      }
    });
  }

  function profHit(x, y) {
    var ctx = sec2d.ctx, sx = sec2d.cv.width / sec2d.w, sy = sec2d.cv.height / sec2d.h;
    for (var i = sec2d.paths.length - 1; i >= 0; i--) {
      if (sec2d.paths[i].it.m.isTerrain) continue;
      if (ctx.isPointInPath(sec2d.paths[i].path, x * sx, y * sy, fillRule(sec2d.paths[i].it))) return sec2d.paths[i].it;
    }
    return null;
  }
  function profClick(x, y) {
    var V = st.sec.pview; if (!V || !st.sec.prof) return;
    if (y < sec2d.h - bandH()) {
      var it = profHit(x, y);
      if (it) select(it.m, it.id);
    }
    setStation(pInv(V, x, y)[0], { keepView: true });
  }
  function profWheel(e) {
    var V = st.sec.pview; if (!V) return;
    var r = sec2d.cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    var b = pInv(V, x, y);
    V.sx *= Math.pow(1.0015, -e.deltaY);
    var c = pInv(V, x, y);
    V.cs += b[0] - c[0]; V.cv += b[1] - c[1];
    drawSection();
  }
  function profMove(e, drag) {
    var V = st.sec.pview; if (!V) return;
    var r = sec2d.cv.getBoundingClientRect(), w = pInv(V, e.clientX - r.left, e.clientY - r.top);
    var a = st.sec.al && st.sec.al.a, z = "";
    if (a && a.hasVertical && w[0] >= a.startStation && w[0] <= a.endStation) z = " · niveleta " + fmt(a.atStation(w[0]).z, 3) + " m";
    $("secCursor").textContent = "km " + AL.formatStation(w[0], 2) + " · výška " + fmt(w[1], 3) + " m" + z;
    if (!drag) return;
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    V.cs -= dx / V.sx; V.cv += dy / (V.sx * st.sec.exag);
    drag.x = e.clientX; drag.y = e.clientY;
    drawSection();
  }

  /* Tabuľka výškových prvkov (lomy nivelety) pre bočný panel profilu. */
  function verticalTable(a, dist) {
    if (!a.vertical.length) return '<div class="vt__h">výškové prvky</div><div class="dt__none">trasa nemá výškové vedenie</div>';
    var T = { CONSTANTGRADIENT: "sklon", PARABOLICARC: "parab.", CIRCULARARC: "oblúk", CLOTHOID: "klotoida" };
    var rows = a.vertical.map(function (sg) {
      var cur = dist >= sg.start - 1e-9 && dist <= sg.start + sg.length + 1e-9;
      var val = sg.type === "CONSTANTGRADIENT" ? fmt(sg.g0 * 100, 2) + " %" : "R " + fmt(Math.abs(sg.r || 0), 0);
      return "<tr" + (cur ? ' class="is-cur"' : "") + "><td>" + AL.formatStation(a.startStation + sg.start, 2) +
        "</td><td>" + (T[sg.type] || sg.type.toLowerCase()) + '</td><td class="r">' + val +
        '</td><td class="r">' + fmt(a.pointAt(sg.start).z, 3) + "</td></tr>";
    }).join("");
    return '<div class="vt__h">výškové prvky</div><table class="vt"><tr><th>začiatok km</th><th>prvok</th><th class="r">sklon / R</th><th class="r">výška</th></tr>' + rows + "</table>";
  }

  // ---- export do DXF ---------------------------------------------------------
  /* Jednoduchý zapisovač DXF R12 (AC1009) — ten načíta každý CAD (AutoCAD,
     BricsCAD, QCAD, LibreCAD…). Kreslí sa v metroch 1 : 1. Každá trieda IFC má
     vlastnú hladinu, obrysy prvkov sú uzavreté polyčiary. Súbor je v kódovej
     stránke Windows-1250 ($DWGCODEPAGE ANSI_1250) — tá pokryje slovenskú
     diakritiku a R12 inú ani nepozná. */
  function Dxf() { this.layers = new Map(); this.out = []; this.ext = [Infinity, Infinity, -Infinity, -Infinity]; }
  Dxf.prototype.layer = function (name, aci, dashed) {
    name = String(name).toUpperCase().replace(/[^A-Z0-9_$-]/g, "_").slice(0, 31) || "0";
    if (!this.layers.has(name)) this.layers.set(name, { aci: aci || 7, dashed: !!dashed });
    return name;
  };
  Dxf.prototype.grow = function (x, y) {
    var e = this.ext;
    if (x < e[0]) e[0] = x; if (y < e[1]) e[1] = y; if (x > e[2]) e[2] = x; if (y > e[3]) e[3] = y;
  };
  Dxf.prototype.line = function (ly, x1, y1, x2, y2) {
    this.out.push("0", "LINE", "8", ly, "10", n6(x1), "20", n6(y1), "30", "0", "11", n6(x2), "21", n6(y2), "31", "0");
    this.grow(x1, y1); this.grow(x2, y2);
  };
  Dxf.prototype.poly = function (ly, pts, closed, aci) {
    if (pts.length < 4) return;
    this.out.push("0", "POLYLINE", "8", ly);
    if (aci) this.out.push("62", String(aci));
    this.out.push("66", "1", "10", "0", "20", "0", "30", "0", "70", closed ? "1" : "0");
    for (var i = 0; i < pts.length; i += 2) {
      this.out.push("0", "VERTEX", "8", ly, "10", n6(pts[i]), "20", n6(pts[i + 1]), "30", "0");
      this.grow(pts[i], pts[i + 1]);
    }
    this.out.push("0", "SEQEND", "8", ly);
  };
  /* align: 0 vľavo, 1 na stred, 2 vpravo; rot v stupňoch */
  Dxf.prototype.text = function (ly, x, y, h, str, align, rot) {
    this.out.push("0", "TEXT", "8", ly, "10", n6(x), "20", n6(y), "30", "0", "40", n6(h), "1", dxfStr(str));
    if (rot) this.out.push("50", n6(rot));
    if (align) this.out.push("72", String(align), "11", n6(x), "21", n6(y), "31", "0");
    this.grow(x, y);
  };
  Dxf.prototype.bytes = function () {
    var e = this.ext, o = [];
    if (!isFinite(e[0])) e = [0, 0, 1, 1];
    o.push("0", "SECTION", "2", "HEADER",
      "9", "$ACADVER", "1", "AC1009",
      "9", "$DWGCODEPAGE", "3", "ANSI_1250",
      "9", "$EXTMIN", "10", n6(e[0]), "20", n6(e[1]), "30", "0",
      "9", "$EXTMAX", "10", n6(e[2]), "20", n6(e[3]), "30", "0",
      "0", "ENDSEC");
    o.push("0", "SECTION", "2", "TABLES");
    o.push("0", "TABLE", "2", "LTYPE", "70", "2",
      "0", "LTYPE", "2", "CONTINUOUS", "70", "0", "3", "Solid line", "72", "65", "73", "0", "40", "0.0",
      "0", "LTYPE", "2", "DASHED", "70", "0", "3", "__ __ __", "72", "65", "73", "2", "40", "1.5", "49", "1.0", "49", "-0.5",
      "0", "ENDTAB");
    o.push("0", "TABLE", "2", "LAYER", "70", String(this.layers.size + 1),
      "0", "LAYER", "2", "0", "70", "0", "62", "7", "6", "CONTINUOUS");
    this.layers.forEach(function (l, name) {
      o.push("0", "LAYER", "2", name, "70", "0", "62", String(l.aci), "6", l.dashed ? "DASHED" : "CONTINUOUS");
    });
    o.push("0", "ENDTAB", "0", "ENDSEC");
    o.push("0", "SECTION", "2", "ENTITIES");
    o = o.concat(this.out);
    o.push("0", "ENDSEC", "0", "EOF");
    return cp1250(o.join("\r\n") + "\r\n");
  };
  function n6(x) { return (Math.round(x * 1e6) / 1e6).toString(); }
  // tvrdé medzery a typografické mínus z toLocaleString sú v CAD zbytočné
  function dxfStr(s) { return String(s).replace(/[\u00a0\u202f]/g, " ").replace(/\u2212/g, "-"); }
  var CP1250 = null;
  function cp1250(text) {
    if (!CP1250) {
      CP1250 = new Map();
      var dec = new TextDecoder("windows-1250");
      for (var b = 0x80; b <= 0xff; b++) CP1250.set(dec.decode(new Uint8Array([b])), b);
    }
    var out = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      out[i] = c < 0x80 ? c : (CP1250.get(text[i]) || 0x3f);   // znak mimo stránky → „?“
    }
    return out;
  }
  // najbližšia farba zo základnej palety AutoCADu (ACI)
  var ACI = [[1, 255, 0, 0], [2, 255, 255, 0], [3, 0, 255, 0], [4, 0, 255, 255], [5, 0, 0, 255], [6, 255, 0, 255],
    [8, 128, 128, 128], [9, 192, 192, 192], [30, 255, 127, 0], [40, 255, 191, 0], [94, 0, 127, 0], [74, 127, 255, 0],
    [134, 0, 127, 127], [150, 0, 127, 255], [174, 0, 0, 127], [200, 127, 0, 255], [22, 165, 82, 0], [42, 165, 124, 0],
    [32, 255, 170, 127], [52, 255, 234, 127], [92, 127, 255, 127], [252, 166, 166, 166], [250, 51, 51, 51]];
  function aciOf(rgb) {
    var best = 7, bd = Infinity;
    ACI.forEach(function (c) {
      var d = (c[1] - rgb[0]) * (c[1] - rgb[0]) + (c[2] - rgb[1]) * (c[2] - rgb[1]) + (c[3] - rgb[2]) * (c[3] - rgb[2]);
      if (d < bd) { bd = d; best = c[0]; }
    });
    return best;
  }
  function itemRgb(it) {
    var fl = flatColor(it.m, it.cls);
    return fl ? hexRgb(fl) : (it.color || [0.6, 0.6, 0.6]).map(function (x) { return x * 255; });
  }
  /* Obrysy prvkov rezu/profilu do DXF; tx, ty prevádzajú súradnice do výkresu. */
  function dxfItems(dx, items, tx, ty) {
    items.forEach(function (it) {
      var ly = dx.layer(prettyCls(it.cls).replace(/^Ifc/, "IFC_"), aciOf(itemRgb(it)));
      var map = function (L) { var o = []; for (var i = 0; i < L.length; i += 2) o.push(tx(L[i]), ty(L[i + 1])); return o; };
      it.loops.forEach(function (L) { dx.poly(ly, map(L), true); });
      it.open.forEach(function (L) { dx.poly(ly, map(L), false); });
    });
  }

  // ---- pozdĺžny profil do DXF ----------------------------------------------
  /* x = staničenie (m), y = (výška − porovnávacia rovina) × prevýšenie.
     Porovnávacia rovina (S. R.) je zaokrúhlená pod najnižší bod profilu. */
  function exportProfile() {
    var pr = st.sec.prof; if (!pr) return;
    var a = pr.a, ex = st.sec.exag, dx = new Dxf();
    var len = a.endStation - a.startStation;
    var y0 = isFinite(pr.bb[1]) ? pr.bb[1] : 0, y1 = isFinite(pr.bb[3]) ? pr.bb[3] : 10;
    var gs = niceStep((y1 - y0) / 8 || 1);
    var datum = Math.floor(y0 / gs) * gs - gs, top = Math.ceil(y1 / gs) * gs + gs;
    var X = function (x) { return x; }, Y = function (y) { return (y - datum) * ex; };
    var xs = niceStep(len / 20), th = Math.max(xs * 0.12, 0.2);       // výška písma v metroch výkresu
    var PH = (top - datum) * ex, band = PH * 0.12, x0 = a.startStation, x1 = a.endStation;
    var LG = dx.layer("MRIEZKA", 8), LT = dx.layer("POPIS", 7), LF = dx.layer("RAM", 8);

    // nad rámom stoja zvislé popisy lomov nivelety — nadpis ide až nad ne
    var tTop = PH + th * 24;
    dx.text(LT, x0, tTop + th * 2.5, th * 2, "Pozdĺžny profil — " + (a.name || "trasa"));
    dx.text(LT, x0, tTop, th, "prevýšenie " + ex + "× · S. R. " + fmt(datum, 2) + " m · km " +
      AL.formatStation(x0, 3) + " – " + AL.formatStation(x1, 3) + " · mini-ifc/tools");
    dx.poly(LF, [x0, 0, x1, 0, x1, PH, x0, PH], true);
    for (var x = Math.ceil(x0 / xs) * xs; x <= x1 + 1e-9; x += xs) {
      dx.line(LG, X(x), 0, X(x), PH);
      dx.text(LT, X(x), -band - th * 1.6, th, stLabel(Math.round(x / xs) * xs, xs), 1);
    }
    for (var y = datum; y <= top + 1e-9; y += gs) {
      dx.line(LG, x0, Y(y), x1, Y(y));
      dx.text(LT, x0 - th * 0.8, Y(y) - th / 2, th, fmt(Math.round(y / gs) * gs || 0, gs < 1 ? 1 : 0), 2);
    }
    dx.text(LT, x0 - th * 0.8, -band - th * 3.4, th * 0.8, "S. R. " + fmt(datum, 2), 2);

    dxfItems(dx, pr.items, X, Y);

    if (pr.nivel.length) {
      var LN = dx.layer("NIVELETA", 1), LL = dx.layer("NIVELETA_POPIS", 1), pts = [];
      pr.nivel.forEach(function (n) { pts.push(X(n[0]), Y(n[1])); });
      dx.poly(LN, pts, false);
      var bounds = a.vertical.map(function (sg) { return sg.start; });
      bounds.push(a.vertical[a.vertical.length - 1].start + a.vertical[a.vertical.length - 1].length);
      bounds.forEach(function (d) {
        var z = a.pointAt(d).z, xx = X(a.startStation + d);
        dx.line(LL, xx, 0, xx, Y(z));
        dx.text(LL, xx - th * 0.3, Y(z) + th, th * 0.8, "km " + AL.formatStation(a.startStation + d, 2) + "  " + fmt(z, 3), 0, 90);
      });
      a.vertical.forEach(function (sg) {
        if (sg.length < xs * 0.8) return;
        var mid = sg.start + sg.length / 2;
        dx.text(LL, X(a.startStation + mid), Y(a.pointAt(mid).z) + th * 0.8, th,
          sg.type === "CONSTANTGRADIENT" ? fmt(sg.g0 * 100, 2) + " %" : "R " + fmt(Math.abs(sg.r || 0), 0), 1);
      });
    }
    // pás smerových pomerov pod profilom
    var LS = dx.layer("SMEROVE_POMERY", 5), mid0 = -band / 2, kmax = 0;
    dx.poly(LF, [x0, -band, x1, -band, x1, 0, x0, 0], true);
    dx.line(LG, x0, mid0, x1, mid0);
    pr.curv.forEach(function (c) { kmax = Math.max(kmax, Math.abs(c[1])); });
    if (kmax > 0) {
      var cp = [];
      pr.curv.forEach(function (c) { cp.push(X(c[0]), mid0 + c[1] / kmax * band * 0.4); });
      dx.poly(LS, cp, false);
    }
    a.horizontal.forEach(function (h) {
      if (h.type === "LINE" || h.length < xs * 0.8) return;
      var R = h.type === "CIRCULARARC" ? "R " + fmt(Math.abs(h.r0), 0) : h.type.toLowerCase().replace("curve", "");
      dx.text(LS, X(a.startStation + h.start + h.length / 2), -band + th * 0.4, th * 0.8, R, 1);
    });
    dx.text(LT, x0 - th * 0.8, mid0 - th / 2, th * 0.8, "smer", 2);
    download("profil_" + safeName(a.name) + ".dxf", dx.bytes(), "application/dxf");
  }

  // ---- priečne rezy do DXF ---------------------------------------------------
  /* Jeden rez sa zapíše v skutočných súradniciach (x = odsun od osi, y = výška).
     Séria sa poukladá po dvoch vedľa seba; každý rez má vlastný rám a výšky
     sú v ňom popísané. */
  function dxfSections(list) {
    var dx = new Dxf(), a = st.sec.al.a, single = list.length === 1;
    var LG = dx.layer("MRIEZKA", 8), LT = dx.layer("POPIS", 7), LF = dx.layer("RAM", 8);
    var LA = dx.layer("OS_TRASY", 6, true), LN = dx.layer("NIVELETA", 1);
    var maxW = 1, maxH = 1;
    var B = list.map(function (d) { var V = fitBounds(d); maxW = Math.max(maxW, V.w); maxH = Math.max(maxH, V.h); return V; });
    var gs = niceStep(Math.max(maxW, maxH) / 12), th = Math.max(gs * 0.18, 0.08);
    var CW = maxW + gs * 3, CH = maxH + gs * 2 + th * 6, cols = single ? 1 : 2;
    var titleAt = [0, 0];
    list.forEach(function (d, i) {
      var V = B[i], z = d.frame.p.z;
      var vlo = Math.floor((V.cv - V.h / 2) / gs) * gs, vhi = Math.ceil((V.cv + V.h / 2) / gs) * gs;
      // v sérii majú všetky rámy rovnakú šírku — rezy sa dajú porovnávať pod sebou
      var half = Math.ceil((single ? V.w : maxW) / 2 / gs) * gs;
      // posun rámu vo výkrese; samostatný rez ostáva v skutočných výškach
      var ox = single ? 0 : (i % cols) * CW, oy = single ? 0 : -Math.floor(i / cols) * CH - vlo;
      var X = function (u) { return ox + u; }, Y = function (v) { return oy + v; };
      dx.poly(LF, [X(-half), Y(vlo), X(half), Y(vlo), X(half), Y(vhi), X(-half), Y(vhi)], true);
      if (i === 0) titleAt = [X(-half), Y(vhi)];
      dx.text(LT, X(-half), Y(vhi) + th * 1.2, th * 1.6, "km " + AL.formatStation(d.station));
      if (d.frame.p.hasZ) dx.text(LT, X(half), Y(vhi) + th * 1.2, th, "niveleta " + fmt(z, 3) + " · sklon " + fmt(d.frame.p.gradient * 100, 2) + " %", 2);
      for (var u = -half; u <= half + 1e-9; u += gs) {
        var ur = Math.round(u / gs) * gs || 0;
        dx.line(Math.abs(ur) < 1e-9 ? LA : LG, X(ur), Y(vlo), X(ur), Y(vhi));
        dx.text(LT, X(ur), Y(vlo) - th * 1.6, th * 0.8, (ur > 0 ? "+" : "") + fmt(ur, gs < 1 ? 1 : 0), 1);
      }
      for (var v = vlo; v <= vhi + 1e-9; v += gs) {
        dx.line(LG, X(-half), Y(v), X(half), Y(v));
        dx.text(LT, X(-half) - th * 0.5, Y(v) - th * 0.4, th * 0.8, fmt(Math.round(v / gs) * gs || 0, gs < 1 ? 1 : 0), 2);
      }
      dxfItems(dx, d.items, X, Y);
      if (d.frame.p.hasZ) {
        var s = th * 0.8;
        dx.poly(LN, [X(0), Y(z), X(-s / 2), Y(z) + s, X(s / 2), Y(z) + s], true);
        dx.text(LN, X(0) + s, Y(z) + s * 0.2, th * 0.9, fmt(z, 3));
      }
      dx.text(LT, X(-half), Y(vlo) - th * 3.4, th * 0.8, "vľavo");
      dx.text(LT, X(half), Y(vlo) - th * 3.4, th * 0.8, "vpravo", 2);
    });
    if (!single) dx.text(LT, titleAt[0], titleAt[1] + th * 4.5, th * 2.2,
      "Priečne rezy — " + (a.name || "trasa") + " · " + list.length + " " + plural(list.length, "rez", "rezy", "rezov"));
    return dx.bytes();
  }

  function fitBounds(d) {
    var bb = d.bb, z = d.frame.p.z;
    var u0 = isFinite(bb[0]) ? Math.min(bb[0], -1) : -10, u1 = isFinite(bb[2]) ? Math.max(bb[2], 1) : 10;
    var v0 = isFinite(bb[1]) ? Math.min(bb[1], z) : z - 5, v1 = isFinite(bb[3]) ? Math.max(bb[3], z) : z + 5;
    if (st.sec.width > 0) { u0 = -st.sec.width; u1 = st.sec.width; }
    // os trasy v strede rámu — rezy v sérii sa dajú porovnávať pod sebou
    var half = Math.max(Math.abs(u0), Math.abs(u1)) + 0.5;
    return { w: half * 2, h: (v1 - v0) * 1.1 + 1, cu: 0, cv: (v0 + v1) / 2 };
  }
  function download(name, text, type) {
    var blob = new Blob([text], { type: type });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  function safeName(s) { return String(s || "trasa").replace(/[^\w\-]+/g, "_").replace(/^_+|_+$/g, "") || "trasa"; }

  function exportCurrent() {
    if (!st.sec.data) return;
    var a = st.sec.al.a;
    download("rez_" + safeName(a.name) + "_km" + AL.formatStation(st.sec.station).replace(/[,.]/g, "_") + ".dxf",
             dxfSections([st.sec.data]), "application/dxf");
  }
  function exportSeries() {
    var a = st.sec.al && st.sec.al.a; if (!a) return;
    var from = AL.parseStation($("secFrom").value), to = AL.parseStation($("secTo").value), step = +$("secEvery").value;
    var msg = $("secSerMsg");
    if (from == null || to == null || !(step > 0)) { msg.textContent = "Zadajte platné staničenie od – do a krok."; return; }
    if (to < from) { var t = from; from = to; to = t; }
    from = Math.max(from, a.startStation); to = Math.min(to, a.endStation);
    var list = [];
    for (var s = from; s <= to + 1e-6; s += step) list.push(s);
    if ($("secEnds").checked && list[list.length - 1] < to - 1e-6) list.push(to);
    if (list.length > 400) { msg.textContent = "Priveľa rezov (" + list.length + ") — zväčšite krok, najviac 400."; return; }
    if (!list.length) { msg.textContent = "Interval je mimo trasy."; return; }
    msg.textContent = "počíta sa " + list.length + " " + plural(list.length, "rez", "rezy", "rezov") + "…";
    setTimeout(function () {
      var data = list.map(function (s) { return computeSection(s); });
      download("rezy_" + safeName(a.name) + ".dxf", dxfSections(data), "application/dxf");
      msg.textContent = "Hotovo — " + list.length + " " + plural(list.length, "rez", "rezy", "rezov") + " v jednom DXF.";
    }, 30);
  }


  // =========================================================================
  //  Terén a mapové podklady
  // =========================================================================
  var G = window.IFCGeo;
  var PROJ4_URL = "https://cdn.jsdelivr.net/npm/proj4@2.20.9/dist/proj4.js";
  var proj4P = null;
  function loadProj4() {
    if (proj4P) return proj4P;
    proj4P = new Promise(function (res, rej) {
      if (window.proj4) { G.useProj4(window.proj4); res(); return; }
      var sc = document.createElement("script");
      sc.src = PROJ4_URL;
      sc.onload = function () { G.useProj4(window.proj4); res(); };
      sc.onerror = function () { proj4P = null; rej(new Error("knižnicu proj4 sa nepodarilo stiahnuť")); };
      document.head.appendChild(sc);
    });
    return proj4P;
  }

  /* Súradnice sveta (scéna, Y hore) → súradnice projektu IFC (m, Z hore). */
  function worldToIfc(m, v) {
    var M = m.group.matrixWorld.clone().multiply(m.Mi).invert();
    var p = v.clone().applyMatrix4(M);
    return [p.x, -p.z, p.y];
  }

  /* Poloha z načítaných modelov: IfcMapConversion so známym systémom, inak
     súradnice priamo v S-JTSK. Ručne zadanú polohu nové modely neprepíšu. */
  function detectGeoref() {
    if (st.geo.manual || !G) return;
    st.geo.georef = null; st.geo.note = "";
    for (var i = 0; i < st.models.length; i++) {
      var m = st.models[i], mc = m.map;
      if (!mc) continue;
      var code = G.crsCode(mc.crs, mc.crsDesc);
      // bez mena systému, ale posun leží v S-JTSK — v Česku a na Slovensku obvyklé
      if (!code && G.looksLikeJtsk(mc.e, mc.n, mc.e, mc.n)) code = "EPSG:5514";
      if (code && G.supported(code)) {
        st.geo.georef = G.makeGeoref({ crs: code, e0: mc.e, n0: mc.n, h0: mc.h, ax: mc.ax, ay: mc.ay, scale: mc.scale, source: "mapconv" });
        st.geo.note = "IfcMapConversion v " + m.name;
        return;
      }
      st.geo.note = "IfcMapConversion v " + m.name + " používa systém „" + (mc.crs || "neuvedený") + "“, ktorý nástroj nepozná — zadajte polohu ručne.";
    }
    if (!st.models.length) return;
    // LandXML nesie súradnicový systém priamo — jeho súradnice sú mapové
    for (var j = 0; j < st.models.length; j++) {
      var lc = st.models[j].lx && st.models[j].lxCode;
      if (lc && G.supported(lc)) {
        st.geo.georef = G.makeGeoref({ crs: lc, source: "direct" });
        st.geo.note = "súradnicový systém z " + st.models[j].name;
        return;
      }
    }
    var b = projectBox();
    if (b && G.looksLikeJtsk(b[0], b[1], b[2], b[3])) {
      st.geo.georef = G.makeGeoref({ crs: "EPSG:5514", source: "direct" });
      st.geo.note = "súradnice modelu ležia priamo v S-JTSK";
    }
  }

  /* Obdĺžnik zobrazených modelov v súradniciach projektu [minX, minY, maxX, maxY, minZ, maxZ]. */
  function projectBox() {
    var box = visibleBox(); if (box.isEmpty() || !st.models.length) return null;
    var m = st.models[0], T = Lib.T, out = [Infinity, Infinity, -Infinity, -Infinity, Infinity, -Infinity];
    for (var c = 0; c < 8; c++) {
      var p = worldToIfc(m, new T.Vector3(c & 1 ? box.max.x : box.min.x, c & 2 ? box.max.y : box.min.y, c & 4 ? box.max.z : box.min.z));
      out[0] = Math.min(out[0], p[0]); out[1] = Math.min(out[1], p[1]); out[2] = Math.max(out[2], p[0]); out[3] = Math.max(out[3], p[1]);
      out[4] = Math.min(out[4], p[2]); out[5] = Math.max(out[5], p[2]);
    }
    return out;
  }

  function loadImg(url) {
    return new Promise(function (res, rej) {
      var im = new Image();
      im.crossOrigin = "anonymous";     // bez CORS by sa obrázok nedal použiť ako textúra
      im.onload = function () { res(im); };
      im.onerror = function () { rej(new Error("obrázok sa nenačítal")); };
      im.src = url;
    });
  }

  /* Mozaika dlaždíc XYZ pokrývajúca obdĺžnik v EPSG:3857. */
  function xyzMosaic(src, minX, minY, maxX, maxY, maxTiles) {
    var z = G.zoomFor(minX, minY, maxX, maxY, src.maxZoom || 18, maxTiles);
    var a = G.mercToTile(minX, maxY, z), b = G.mercToTile(maxX, minY, z);
    var tx0 = Math.floor(a[0] / 256), ty0 = Math.floor(a[1] / 256), tx1 = Math.floor(b[0] / 256), ty1 = Math.floor(b[1] / 256);
    var cv = document.createElement("canvas");
    cv.width = (tx1 - tx0 + 1) * 256; cv.height = (ty1 - ty0 + 1) * 256;
    var ctx = cv.getContext("2d"), jobs = [], fails = 0;
    for (var tx = tx0; tx <= tx1; tx++) for (var ty = ty0; ty <= ty1; ty++) (function (tx, ty) {
      var url = src.url.replace("{z}", z).replace("{x}", tx).replace("{y}", ty);
      jobs.push(loadImg(url).then(function (im) { ctx.drawImage(im, (tx - tx0) * 256, (ty - ty0) * 256); }, function () { fails++; }));
    })(tx, ty);
    return Promise.all(jobs).then(function () {
      if (fails === jobs.length) throw new Error(src.label + ": dlaždice sa nenačítali");
      return { canvas: cv, z: z, px0: tx0 * 256, py0: ty0 * 256 };
    });
  }

  var capsCache = {};
  function wmsLayers(src) {
    if (capsCache[src.url]) return capsCache[src.url];
    capsCache[src.url] = fetch(G.wmsCapsUrl(src)).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    }).then(function (t) {
      var caps = G.parseCaps(new DOMParser().parseFromString(t, "text/xml"), src);
      if (!caps.layers.length) throw new Error("služba neuvádza vrstvy");
      // niektoré služby ArcGIS uvádzajú S-JTSK len ako ESRI:102067
      var crs = caps.crs.indexOf("EPSG:5514") >= 0 || !caps.crs.length ? "EPSG:5514" :
        caps.crs.indexOf("EPSG:102067") >= 0 ? "EPSG:102067" : "EPSG:5514";
      return { layers: caps.layers, crs: crs };
    });
    capsCache[src.url].catch(function () { delete capsCache[src.url]; });
    return capsCache[src.url];
  }

  function setGeoStatus(text, attr) {
    st.geo.status = text || ""; if (attr !== undefined) st.geo.attr = attr;
    var el = $("mdGeoStatus"); if (el) el.textContent = st.geo.status;
    var at = $("mdGeoAttr"); if (at) at.textContent = st.geo.attr;
  }

  function removeTerrain() {
    if (st.geo.mesh) {
      three.scene.remove(st.geo.mesh);
      st.geo.mesh.geometry.dispose();
      [].concat(st.geo.mesh.material).forEach(function (mt) {
        if (mt.map) mt.map.dispose();
        mt.dispose();
      });
      disposeLod();
    }
    if (st.geo.bld) {
      three.scene.remove(st.geo.bld);
      st.geo.bld.geometry.dispose();
      st.geo.bld.material.dispose();
    }
    if (st.geo.knv) {
      three.scene.remove(st.geo.knv);
      st.geo.knv.traverse(function (o) {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
        if (o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
      });
    }
    if (st.parc) { clearParcel(); renderSide(); }
    st.geo.mesh = null; st.geo.model = null; st.geo.bld = null; st.geo.knv = null;
    st.geo.parcels = null; st.geo.tjob = null;
    st.sec.prof = null;
    refreshSection();
    requestRender();
  }

  /* Terén okolo modelov: pravidelná sieť v súradniciach projektu, výšky
     z výškového modelu, na ňom mapa. Každý vrchol sa prevedie do systému
     podkladu, takže mapa sedí aj pri inom systéme modelu než má služba. */
  function buildTerrain() {
    var g = st.geo, o = g.opt, T = Lib.T;
    if (g.busy) return;
    if (!g.georef) { setGeoStatus("Poloha modelu nie je známa — zadajte ju ručne."); return; }
    var b = projectBox(); if (!b) return;
    g.busy = true; renderGeo();
    setGeoStatus("sťahuje sa knižnica na prevod súradníc…", "");
    loadProj4().then(function () {
      var gr = g.georef;
      var x0 = b[0] - o.margin, y0 = b[1] - o.margin, x1 = b[2] + o.margin, y1 = b[3] + o.margin;
      var span = Math.max(x1 - x0, y1 - y0), step = Math.max(1, span / 180), cells = null;
      if (o.shape !== "box") {
        // pás okolo geometrie: najprv hrubo zistiť jeho plochu, podľa nej hustota siete
        // (~TER_PTS bodov v páse, najviac TER_GRID bodov na stranu celej mriežky)
        var g0 = terrainGrid(x0, y0, x1, y1, step), fp0 = modelFootprint(g0, o.margin), cnt = 0;
        if (fp0) {
          for (var q = 0; q < fp0.length; q++) cnt += fp0[q];
          step = Math.max(1, span / TER_GRID, Math.sqrt(cnt * g0.sx * g0.sy / TER_PTS));
          if (step > span / 180) step = span / 180;
          var gg = terrainGrid(x0, y0, x1, y1, step);
          cells = modelFootprint(gg, o.margin);
        }
      }
      var grid = terrainGrid(x0, y0, x1, y1, step), nx = grid.cx + 1, ny = grid.cy + 1;
      var n = nx * ny, xs = new Float64Array(n), ys = new Float64Array(n), use = null, used = n;
      if (cells) {                                // vrchol patrí do pásu, ak susedí s bunkou pásu
        use = new Uint8Array(n); used = 0;
        for (var cj = 0; cj < grid.cy; cj++) for (var ci = 0; ci < grid.cx; ci++) if (cells[cj * grid.cx + ci]) {
          var a0 = cj * nx + ci; use[a0] = use[a0 + 1] = use[a0 + nx] = use[a0 + nx + 1] = 1;
        }
        for (q = 0; q < n; q++) used += use[q];
      }
      var E = new Float64Array(n).fill(NaN), N = new Float64Array(n).fill(NaN), lon = new Float64Array(n).fill(NaN), lat = new Float64Array(n).fill(NaN);
      var c = -1;
      for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++) {
        var k = j * nx + i, x = grid.x0 + grid.sx * i, y = grid.y0 + grid.sy * j;
        xs[k] = x; ys[k] = y;
        if (use && !use[k]) continue;
        var mp = gr.toMap(x, y, 0); E[k] = mp[0]; N[k] = mp[1];
        var ll = G.transform(gr.crs, "EPSG:4326", [mp[0], mp[1]]); lon[k] = ll[0]; lat[k] = ll[1];
        if (c < 0 || Math.abs(i - (nx >> 1)) + Math.abs(j - (ny >> 1)) < Math.abs(c % nx - (nx >> 1)) + Math.abs(((c / nx) | 0) - (ny >> 1))) c = k;
      }
      var land = o.country === "auto" ? (G.country(lon[c], lat[c]) || "CZ") : o.country;
      var job = { nx: nx, ny: ny, n: n, xs: xs, ys: ys, E: E, N: N, lon: lon, lat: lat, land: land, g: grid,
                  cells: cells, use: use, used: used, H: null, uv: null, tex: null, notes: [], attr: [] };
      setGeoStatus("načítava sa výškový model…");
      return terrainHeights(job).then(function () {
        setGeoStatus("načítava sa mapa…");
        return terrainImage(job);
      }).then(function () {
        return o.kataster === "vector" ? loadParcels(job) : null;
      }).then(function () {
        return o.buildings === "on" ? loadBuildings(job) : null;
      }).then(function () { makeTerrainMesh(job, b); });
    }).catch(function (e) {
      setGeoStatus("Terén sa nepodarilo vytvoriť: " + (e && e.message ? e.message : e));
    }).then(function () { g.busy = false; renderGeo(); });
  }

  /* Vrcholy terénu v S-JTSK (národné mapy a výškové modely sa pýtajú priamo v ňom). */
  function jtsk(job) {
    if (job.jtsk) return job.jtsk;
    var gr = st.geo.georef, e = new Float64Array(job.n), nn = new Float64Array(job.n), b = [Infinity, Infinity, -Infinity, -Infinity];
    for (var k = 0; k < job.n; k++) {
      if (job.use && !job.use[k]) { e[k] = nn[k] = NaN; continue; }
      var p = gr.crs === "EPSG:5514" ? [job.E[k], job.N[k]] : G.transform(gr.crs, "EPSG:5514", [job.E[k], job.N[k]]);
      e[k] = p[0]; nn[k] = p[1];
      b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
    }
    return (job.jtsk = { e: e, n: nn, b: b });
  }

  /* Výšky terénu: národný DMR (ČÚZK / ÚGKK), body bez údajov (napr. za hranicou)
     a výpadok služby sa doplnia z Terrarium. */
  function terrainHeights(job) {
    var t = st.geo.opt.terrain;
    if (t === "flat") return Promise.resolve();
    var src = t === "dem" ? G.SOURCES.dmr[job.land] : null;
    return (src ? dmrHeights(job, src) : Promise.resolve()).catch(function (e) {
      job.H = null;
      job.notes.push(src.label + " nedostupný (" + e.message + ")");
    }).then(function () {
      var gaps = 0;
      if (job.H) for (var k = 0; k < job.n; k++) if (isNaN(job.H[k]) && !(job.use && !job.use[k])) gaps++;
      if (job.H && !gaps) return;
      if (gaps) job.notes.push(src.label + ": " + Math.max(1, Math.round(100 * gaps / job.used)) + " % bodov bez údajov, doplnené z Terrarium");
      return terrariumHeights(job);
    });
  }

  function dmrHeights(job, src) {
    var J = jtsk(job);
    setGeoStatus("načítava sa " + src.label + "…");
    if (src.kind === "image") {
      // celý výrez jedným obrázkom float32; mriežka najjemnejšia, akú služba má, najviac 2048 px
      var b = J.b, step = Math.max(src.res || 1, Math.max(b[2] - b[0], b[3] - b[1]) / 2000);
      var bb = [b[0] - step, b[1] - step, b[2] + step, b[3] + step];
      var w = Math.max(2, Math.round((bb[2] - bb[0]) / step)), h = Math.max(2, Math.round((bb[3] - bb[1]) / step));
      return fetch(G.arcExportUrl(src, bb, w, h)).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.arrayBuffer();
      }).then(function (buf) {
        var Z = G.parseBsq(buf, w, h), sx = w / (bb[2] - bb[0]), sy = h / (bb[3] - bb[1]);
        job.H = new Float64Array(job.n);
        for (var k = 0; k < job.n; k++) {
          var u = (J.e[k] - bb[0]) * sx - 0.5, v = (bb[3] - J.n[k]) * sy - 0.5;
          var i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, sum = 0, wt = 0;
          [[i, j, (1 - fu) * (1 - fv)], [i + 1, j, fu * (1 - fv)], [i, j + 1, (1 - fu) * fv], [i + 1, j + 1, fu * fv]].forEach(function (c) {
            var z = Z[Math.max(0, Math.min(h - 1, c[1])) * w + Math.max(0, Math.min(w - 1, c[0]))];
            if (!isNaN(z) && c[2] > 0) { sum += z * c[2]; wt += c[2]; }
          });
          job.H[k] = wt > 0 ? sum / wt : NaN;
        }
        job.attr.push("výšky: " + src.label + " " + src.attr);
        job.notes.push("výškový model " + src.label + " · bunka " + (+step.toFixed(1)) + " m");
      });
    }
    // identify po dávkach bodov; služba ÚGKK pri bode mimo rastra dávku preruší a pokračuje sa
    // za ním. Body mimo polygónov pokrytia sa preto vôbec neposielajú (doplní ich Terrarium)
    // a počet opakovaní je obmedzený.
    var idx = [], pts = [], CH = 2000, queue = [], done = 0, retries = 60;
    job.H = new Float64Array(job.n).fill(NaN);
    var cover = src.cover === undefined ? Promise.resolve(null) : fetch(G.arcCoverUrl(src, J.b)).then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (d) {
      return d && d.features ? [].concat.apply([], d.features.map(function (f) { return (f.geometry && f.geometry.rings) || []; })) : null;
    }).catch(function () { return null; });
    function chunk(off, len, i) {
      var part = pts.slice(off + i, off + len), out = new Float64Array(part.length).fill(NaN);
      return fetch(src.url + "/identify", { method: "POST", body: G.arcIdentifyBody(src, part),
        headers: { "Content-Type": "application/x-www-form-urlencoded" } }).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      }).then(function (d) {
        if (d.error) throw new Error(d.error.message || "chyba služby");
        var adv = G.arcIdentifyApply(part, d.results || [], out, 0);
        for (var q = 0; q < adv; q++) job.H[idx[off + i + q]] = out[q];
        done += adv;
        setGeoStatus("načítava sa " + src.label + "… " + Math.round(100 * done / pts.length) + " %");
        if (i + adv < len && retries-- > 0) return chunk(off, len, i + adv);
      });
    }
    function worker() {
      var q = queue.shift();
      return q ? chunk(q[0], q[1], 0).then(worker) : Promise.resolve();
    }
    return cover.then(function (rings) {
      for (var k = 0; k < job.n; k++) {
        if (job.use && !job.use[k]) continue;
        if (rings && !G.inRings(rings, J.e[k], J.n[k])) continue;
        idx.push(k); pts.push([J.e[k], J.n[k]]);
      }
      if (!pts.length) throw new Error("oblasť je mimo pokrytia");
      for (var o = 0; o < pts.length; o += CH) queue.push([o, Math.min(CH, pts.length - o)]);
      return Promise.all([worker(), worker(), worker(), worker()]);
    }).then(function () {
      var ok = 0;
      for (var k = 0; k < job.n; k++) if (!isNaN(job.H[k])) ok++;
      if (!ok) throw new Error("v oblasti nie sú údaje");
      job.attr.push("výšky: " + src.label + " " + src.attr);
      job.notes.push("výškový model " + src.label);
    });
  }

  function terrariumHeights(job) {
    var src = G.SOURCES.terrarium.any, fill = job.H;
    var mx = new Float64Array(job.n), my = new Float64Array(job.n), b = [Infinity, Infinity, -Infinity, -Infinity];
    for (var k = 0; k < job.n; k++) {
      if (job.use && !job.use[k]) { mx[k] = my[k] = NaN; continue; }
      var p = G.transform("EPSG:4326", "EPSG:3857", [job.lon[k], job.lat[k]]); mx[k] = p[0]; my[k] = p[1];
      b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
    }
    return xyzMosaic(src, b[0], b[1], b[2], b[3], 36).then(function (mo) {
      var W = mo.canvas.width, H = mo.canvas.height;
      var data = mo.canvas.getContext("2d").getImageData(0, 0, W, H).data;
      var px = function (x, y) {
        x = Math.max(0, Math.min(W - 1, x)); y = Math.max(0, Math.min(H - 1, y));
        var o = (y * W + x) * 4;
        return G.terrariumHeight(data[o], data[o + 1], data[o + 2]);
      };
      job.H = fill || new Float64Array(job.n);
      for (var k = 0; k < job.n; k++) {
        if (fill && !isNaN(fill[k])) continue;
        if (isNaN(mx[k])) { job.H[k] = NaN; continue; }
        var t = G.mercToTile(mx[k], my[k], mo.z), u = t[0] - mo.px0 - 0.5, v = t[1] - mo.py0 - 0.5;
        var i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
        job.H[k] = px(i, j) * (1 - fu) * (1 - fv) + px(i + 1, j) * fu * (1 - fv) + px(i, j + 1) * (1 - fu) * fv + px(i + 1, j + 1) * fu * fv;
      }
      job.attr.push("výšky: " + src.attr);
      if (!fill) job.notes.push("výškový model " + src.label + " · zoom " + mo.z);
    }).catch(function (e) {
      if (!fill) {
        job.H = null;
        job.notes.push("výškový model nedostupný (" + e.message + ") — terén je rovina");
        return;
      }
      // medzery bez náhrady: priemerná výška zo známych bodov
      var s = 0, c = 0;
      for (var k = 0; k < job.n; k++) if (!isNaN(fill[k])) { s += fill[k]; c++; }
      for (k = 0; k < job.n; k++) if (isNaN(fill[k]) && !(job.use && !job.use[k])) fill[k] = s / c;
    });
  }

  function terrainImage(job) {
    var o = st.geo.opt;
    if (o.base === "none") return Promise.resolve();
    var src = o.base === "osm" ? G.SOURCES.osm.any : (G.SOURCES[o.base] || {})[job.land];
    if (!src) return Promise.resolve();
    var uv = new Float32Array(job.n * 2);
    if (src.kind === "wms") {
      return wmsTexture(job, src).then(function (r) {
        job.tex = r.im; job.uv = r.uv; job.attr.push("mapa: " + src.label + " " + src.attr);
      }).then(function () { return detailTiles(job, src); }, function (e) { job.notes.push(wmsFail(src, e)); });
    }
    var mx = new Float64Array(job.n), my = new Float64Array(job.n), b = [Infinity, Infinity, -Infinity, -Infinity];
    for (var k = 0; k < job.n; k++) {
      if (job.use && !job.use[k]) { mx[k] = my[k] = NaN; continue; }
      var p = G.transform("EPSG:4326", "EPSG:3857", [job.lon[k], job.lat[k]]); mx[k] = p[0]; my[k] = p[1];
      b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
    }
    return xyzMosaic(src, b[0], b[1], b[2], b[3], 48).then(function (mo) {
      for (var k = 0; k < job.n; k++) {
        if (isNaN(mx[k])) continue;
        var t = G.mercToTile(mx[k], my[k], mo.z);
        uv[k * 2] = (t[0] - mo.px0) / mo.canvas.width; uv[k * 2 + 1] = 1 - (t[1] - mo.py0) / mo.canvas.height;
      }
      job.tex = mo.canvas; job.uv = uv; job.attr.push("mapa: " + src.attr);
    }).catch(function (e) { job.notes.push(src.label + " nedostupná (" + e.message + ")"); })
      .then(function () { return detailTiles(job, src); });
  }

  /* Bunky siete terénu v blízkosti geometrie modelov (vrcholy telies a osí trás
     prevedené do súradníc projektu), rozšírené o okraj. Pri dlhej trase je to len
     pás okolo nej, nie celý obdĺžnik. */
  var TER_PTS = 60000, TER_GRID = 1000;
  function terrainGrid(x0, y0, x1, y1, step) {
    var cx = Math.max(1, Math.ceil((x1 - x0) / step)), cy = Math.max(1, Math.ceil((y1 - y0) / step));
    return { x0: x0, y0: y0, sx: (x1 - x0) / cx, sy: (y1 - y0) / cy, cx: cx, cy: cy };
  }
  /* Leží bod projektu na teréne (v bunke pásu)? */
  function onTerrain(job, x, y) {
    if (!job.cells) return true;
    var g = job.g, i = Math.floor((x - g.x0) / g.sx), j = Math.floor((y - g.y0) / g.sy);
    return i >= 0 && j >= 0 && i < g.cx && j < g.cy && job.cells[j * g.cx + i] === 1;
  }
  function modelFootprint(g, margin) {
    var T = Lib.T, base = st.models[0], cx = g.cx, cy = g.cy, x0 = g.x0, y0 = g.y0, sx = g.sx, sy = g.sy;
    var Minv = base.group.matrixWorld.clone().multiply(base.Mi).invert();
    var objs = [], total = 0;
    st.models.forEach(function (m) {
      if (!m.visible) return;
      m.chunks.forEach(function (ch) { if (ch.mesh.visible) objs.push(ch.mesh); });
      m.alignments.forEach(function (a) { if (a.obj && a.obj.visible) objs.push(a.obj.children[0]); });
    });
    objs.forEach(function (o) { var pa = o.geometry && o.geometry.attributes.position; if (pa) total += pa.count; });
    var stride = Math.max(1, Math.floor(total / 400000)), hit = new Uint8Array(cx * cy), v = new T.Vector3(), M = new T.Matrix4();
    objs.forEach(function (o) {
      var pa = o.geometry && o.geometry.attributes.position; if (!pa) return;
      M.copy(Minv).multiply(o.matrixWorld);
      for (var q = 0; q < pa.count; q += stride) {
        v.fromBufferAttribute(pa, q).applyMatrix4(M);
        var i = Math.floor((v.x - x0) / sx), j = Math.floor((-v.z - y0) / sy);
        if (i >= 0 && j >= 0 && i < cx && j < cy) hit[j * cx + i] = 1;
      }
    });
    // rozšírenie o okraj (oddeliteľne po riadkoch a stĺpcoch)
    var rx = Math.ceil(margin / sx), ry = Math.ceil(margin / sy), tmp = new Uint8Array(cx * cy), out = new Uint8Array(cx * cy), any = false;
    for (var j = 0; j < cy; j++) for (var i = 0; i < cx; i++) if (hit[j * cx + i])
      for (var a = Math.max(0, i - rx); a <= Math.min(cx - 1, i + rx); a++) tmp[j * cx + a] = 1;
    for (j = 0; j < cy; j++) for (i = 0; i < cx; i++) if (tmp[j * cx + i]) {
      any = true;
      for (var b = Math.max(0, j - ry); b <= Math.min(cy - 1, j + ry); b++) out[b * cx + i] = 1;
    }
    return any ? out : null;
  }

  /* Podrobná mapa po blokoch siete: blok, ktorý zasahuje do pásu okolo modelu,
     dostane vlastný obrázok. Bloky majú pevnú veľkosť (DET_TS px pri najjemnejšom
     rozlíšení podkladu). Najprv sa načítajú všetky v rozlíšení, pri ktorom spolu
     nepresiahnu DET_BUDGET px; bloky blízko kamery sa potom dotiahnu na plné
     rozlíšenie (updateLod), najviac HI_MAX naraz. */
  var DET_TS = 2048, DET_BUDGET = 28e6, HI_MAX = 10;
  function detailTiles(job, src) {
    var cx = job.nx - 1, cy = job.ny - 1, step = job.g.sx;
    var fp = job.cells || modelFootprint(job.g, Math.min(st.geo.opt.margin, 300) + step);
    if (!fp) return Promise.resolve();
    var minRes = src.kind === "wms" ? (src.format === "image/jpeg" ? 0.25 : 0.5) : 0.3;
    var cpb = Math.max(1, Math.round(DET_TS * minRes / step)), blocks = [], px = 0;
    for (var bj = 0; bj < cy; bj += cpb) for (var bi = 0; bi < cx; bi += cpb) {
      var i1 = Math.min(cx, bi + cpb), j1 = Math.min(cy, bj + cpb), near = false;
      for (var j = bj; j < j1 && !near; j++) for (var i = bi; i < i1; i++) if (fp[j * cx + i]) { near = true; break; }
      if (near) { blocks.push({ i0: bi, i1: i1, j0: bj, j1: j1 }); px += (i1 - bi) * (j1 - bj) * step * step; }
    }
    var res = Math.max(minRes, Math.sqrt(px / DET_BUDGET));
    // prehľadový obrázok už je dosť jemný (malé územie) — netreba nič navyše
    var span = Math.max(job.xs[job.nx - 1] - job.xs[0], job.ys[job.n - 1] - job.ys[0]);
    if (job.tex && span / 2048 <= minRes * 1.3) return Promise.resolve();
    job.blockCells = cpb; job.tiles = [];
    job.lod = { src: src, res: res, minRes: minRes };
    var done = 0, queue = blocks.slice(), fails = 0;
    setGeoStatus("načítava sa podrobná mapa… 0 / " + blocks.length);
    function one(bl) {
      var ids = [];
      for (var j = bl.j0; j <= bl.j1; j++) for (var i = bl.i0; i <= bl.i1; i++) ids.push(j * job.nx + i);
      var live = job.use ? ids.filter(function (k) { return job.use[k]; }) : ids;
      bl.fetch = function (r) { return src.kind === "wms" ? wmsBlock(job, src, ids, live, r) : xyzBlock(job, src, ids, live, r); };
      return bl.fetch(res).then(function (r) { bl.tex = r.tex; bl.uv = r.uv; job.tiles.push(bl); }, function () { fails++; })
        .then(function () { setGeoStatus("načítava sa podrobná mapa… " + (++done) + " / " + blocks.length); });
    }
    function worker() { var bl = queue.shift(); return bl ? one(bl).then(worker) : Promise.resolve(); }
    return Promise.all([worker(), worker(), worker(), worker()]).then(function () {
      if (job.tiles.length) job.notes.push("podrobná mapa " + job.tiles.length + " blokov · " + (+res.toFixed(2)) + " m/px" +
        (res > minRes * 1.05 ? ", pri priblížení " + minRes + " m/px" : ""));
      if (fails) job.notes.push(fails + " blokov podrobnej mapy sa nenačítalo");
      if (!job.tex && job.tiles.length) job.attr.push("mapa: " + src.label + " " + src.attr);
    });
  }

  function wmsBlock(job, src, ids, live, res) {
    return wmsLayers(src).then(function (caps) {
      var J = jtsk(job), b = [Infinity, Infinity, -Infinity, -Infinity];
      live.forEach(function (k) {
        b[0] = Math.min(b[0], J.e[k]); b[1] = Math.min(b[1], J.n[k]); b[2] = Math.max(b[2], J.e[k]); b[3] = Math.max(b[3], J.n[k]);
      });
      var dE = b[2] - b[0], dN = b[3] - b[1];
      var w = Math.max(16, Math.min(DET_TS, Math.round(dE / res))), h = Math.max(16, Math.min(DET_TS, Math.round(dN / res)));
      return loadImg(G.wmsGetMap(src, caps.layers, caps.crs, b, w, h)).then(function (im) {
        var uv = new Float32Array(ids.length * 2);
        ids.forEach(function (k, q) { uv[q * 2] = (J.e[k] - b[0]) / dE; uv[q * 2 + 1] = (J.n[k] - b[1]) / dN; });
        return { tex: im, uv: uv };
      });
    });
  }

  /* Dlaždice XYZ pre blok, orezané presne na obálku bloku v EPSG:3857 — súradnice
     textúry potom nezávisia od priblíženia a obrázok sa dá vymeniť za jemnejší. */
  function xyzBlock(job, src, ids, live, res) {
    var mx = [], my = [], b = [Infinity, Infinity, -Infinity, -Infinity];
    ids.forEach(function (k) {
      if (job.use && !job.use[k]) { mx.push(NaN); my.push(NaN); return; }
      var p = G.transform("EPSG:4326", "EPSG:3857", [job.lon[k], job.lat[k]]); mx.push(p[0]); my.push(p[1]);
      b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
    });
    // metre Mercatora sú v našich šírkach ~1/cos(φ) krát dlhšie než v teréne
    var k = 1 / Math.cos(job.lat[live[0]] * Math.PI / 180), side = DET_TS / 256 + 1;
    var tiles = Math.ceil(Math.min(side, (b[2] - b[0]) / (res * k) / 256 + 1) * Math.min(side, (b[3] - b[1]) / (res * k) / 256 + 1));
    return xyzMosaic(src, b[0], b[1], b[2], b[3], Math.max(4, tiles)).then(function (mo) {
      var a0 = G.mercToTile(b[0], b[3], mo.z), a1 = G.mercToTile(b[2], b[1], mo.z);
      var sx = a0[0] - mo.px0, sy = a0[1] - mo.py0, sw = Math.max(1, a1[0] - a0[0]), sh = Math.max(1, a1[1] - a0[1]);
      var cv = document.createElement("canvas");
      cv.width = Math.max(16, Math.min(4096, Math.round(sw))); cv.height = Math.max(16, Math.min(4096, Math.round(sh)));
      cv.getContext("2d").drawImage(mo.canvas, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
      var uv = new Float32Array(ids.length * 2);
      for (var q = 0; q < ids.length; q++) {
        if (isNaN(mx[q])) continue;
        uv[q * 2] = (mx[q] - b[0]) / (b[2] - b[0]); uv[q * 2 + 1] = (my[q] - b[1]) / (b[3] - b[1]);
      }
      return { tex: cv, uv: uv };
    });
  }

  /* Úroveň detailu mapy: po zastavení kamery sa bloky v zábere, pri ktorých je
     pixel obrazovky menší než pixel mapy, stiahnu v plnom rozlíšení (najbližšie
     prvé). Vzdialené jemné obrázky sa uvoľnia, aby ich naraz nebolo viac než HI_MAX. */
  var lodTimer = 0, lodActive = 0;
  function scheduleLod() {
    if (!st.geo.lod) return;
    clearTimeout(lodTimer);
    lodTimer = setTimeout(updateLod, 300);
  }
  function updateLod() {
    var L = st.geo.lod, T = Lib.T;
    if (!L || !st.geo.mesh || !st.geo.mesh.visible || L.res <= L.minRes * 1.05) return;
    var cam = three.camera, Hpx = three.renderer.domElement.height || 1;
    var kpx = 2 * Math.tan(cam.fov * Math.PI / 360) / Hpx;
    var fr = new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    var sph = new T.Sphere(), cand = [];
    L.blocks.forEach(function (bl) {
      bl.d = Infinity;
      sph.set(bl.c, bl.r);
      if (!fr.intersectsSphere(sph)) return;
      bl.d = Math.max(1, cam.position.distanceTo(bl.c) - bl.r);
      if (bl.d * kpx < L.res * 0.8) cand.push(bl);
    });
    cand.sort(function (p, q) { return p.d - q.d; });
    var want = new Set(cand.slice(0, HI_MAX));
    // uvoľniť jemné obrázky, ktoré už nie sú potrebné, ak treba miesto
    var hi = L.blocks.filter(function (bl) { return bl.hi; }).sort(function (p, q) { return q.d - p.d; });
    var need = 0;
    want.forEach(function (bl) { if (!bl.hi && !bl.loading) need++; });
    for (var i = 0; i < hi.length && hi.length - i + need > HI_MAX; i++) {
      if (want.has(hi[i])) continue;
      hi[i].mat.map = hi[i].base; hi[i].hi.dispose(); hi[i].hi = null;
    }
    var queue = cand.slice(0, HI_MAX).filter(function (bl) { return !bl.hi && !bl.loading; });
    function next() {
      if (st.geo.lod !== L) return;
      var bl = queue.shift(); if (!bl) return;
      lodActive++; bl.loading = true;
      bl.fetch(L.minRes).then(function (r) {
        bl.loading = false;
        if (st.geo.lod !== L) return;
        var tx = L.makeTex(r.tex);
        if (bl.hi) bl.hi.dispose();
        bl.hi = tx; bl.mat.map = tx;
        requestRender();
      }, function () { bl.loading = false; }).then(function () { lodActive--; next(); });
    }
    for (var w = lodActive; w < 4; w++) next();
  }
  function disposeLod() {
    var L = st.geo.lod;
    if (!L) return;
    L.blocks.forEach(function (bl) { if (bl.hi) bl.hi.dispose(); if (bl.base) bl.base.dispose(); bl.hi = null; });
    st.geo.lod = null;
  }

  /* Obrázok WMS cez celý terén a súradnice textúry vo vrcholoch. Vrcholy sú
     v S-JTSK — mapa sa pýta priamo v ňom. */
  function wmsTexture(job, src) {
    return wmsLayers(src).then(function (caps) {
      var J = jtsk(job), e = J.e, nn = J.n, b = J.b, uv = new Float32Array(job.n * 2);
      var dE = b[2] - b[0], dN = b[3] - b[1], max = 2048;
      var w = dE >= dN ? max : Math.max(64, Math.round(max * dE / dN)), h = dE >= dN ? Math.max(64, Math.round(max * dN / dE)) : max;
      return loadImg(G.wmsGetMap(src, caps.layers, caps.crs, b, w, h)).then(function (im) {
        for (var k = 0; k < job.n; k++) { uv[k * 2] = (e[k] - b[0]) / dE; uv[k * 2 + 1] = (nn[k] - b[1]) / dN; }
        return { im: im, uv: uv };
      });
    });
  }
  function wmsFail(src, e) {
    // ZBGIS nepovoľuje CORS pre stránku otvorenú zo súboru (Origin: null), ČÚZK áno
    return src.label + " nedostupná (" + e.message + "; " + (location.protocol === "file:" ?
      "služba nepovoľuje stránku otvorenú zo súboru — spustite nástroj cez lokálny server, napr. python3 -m http.server" :
      "služba nemusí povoľovať CORS") + ")";
  }

  function makeTerrainMesh(job, b) {
    var T = Lib.T, gr = st.geo.georef, base = st.models[0];
    var pos = new Float32Array(job.n * 3);
    var flat = b[4] - 0.05;                       // bez výšok: rovina tesne pod modelom
    job.Z = new Float64Array(job.n);              // lokálne z terénu — budovy na ňom stoja
    var bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (var k = 0; k < job.n; k++) {
      var off = job.use && !job.use[k];         // mimo pásu: len výplň, nekreslí sa
      var z = job.H && !off ? gr.toLocal(job.E[k], job.N[k], job.H[k])[2] : flat;
      if (isNaN(z)) z = flat;
      job.Z[k] = z;
      var v = ifcToWorld(base, job.xs[k], job.ys[k], z);
      pos[k * 3] = v.x; pos[k * 3 + 1] = v.y; pos[k * 3 + 2] = v.z;
      if (off) continue;
      bb[0] = Math.min(bb[0], v.x); bb[1] = Math.min(bb[1], v.y); bb[2] = Math.min(bb[2], v.z);
      bb[3] = Math.max(bb[3], v.x); bb[4] = Math.max(bb[4], v.y); bb[5] = Math.max(bb[5], v.z);
    }
    var C = job.cells, ncell = (job.nx - 1) * (job.ny - 1);
    if (C) { ncell = 0; for (var q0 = 0; q0 < C.length; q0++) ncell += C[q0]; }
    var idx = new Uint32Array(ncell * 6), q = 0;
    for (var j = 0; j < job.ny - 1; j++) for (var i = 0; i < job.nx - 1; i++) {
      if (C && !C[j * (job.nx - 1) + i]) continue;
      var a = j * job.nx + i, c = a + job.nx;
      idx[q++] = a; idx[q++] = a + 1; idx[q++] = c; idx[q++] = a + 1; idx[q++] = c + 1; idx[q++] = c;
    }
    var geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(pos, 3));
    geo.setIndex(new T.BufferAttribute(idx, 1));
    if (job.uv) geo.setAttribute("uv", new T.BufferAttribute(job.uv, 2));
    geo.computeVertexNormals();
    var aniso = Math.min(16, three.renderer.capabilities.getMaxAnisotropy ? three.renderer.capabilities.getMaxAnisotropy() : 4);
    function makeTex(img) {
      var map = img.tagName === "CANVAS" ? new T.CanvasTexture(img) : new T.Texture(img);
      map.colorSpace = T.SRGBColorSpace; map.anisotropy = aniso; map.needsUpdate = true;
      return map;
    }
    function terrainMat(img) {
      var map = img ? makeTex(img) : null;
      return new T.MeshLambertMaterial({ map: map, color: map ? 0xffffff : 0xCFC8B6, side: T.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: 3, polygonOffsetUnits: 3 });
    }
    var mat = terrainMat(job.tex), lodBlocks = null;
    if (job.tiles && job.tiles.length) {
      // bloky s vlastnou podrobnou mapou: každý blok má svoje vrcholy (iné súradnice textúry),
      // normály sa preberú zo spojitej siete, aby na hraniciach blokov nebolo vidieť švy
      var nor = geo.attributes.normal.array, cpb = job.blockCells, cx = job.nx - 1, cy = job.ny - 1;
      var byKey = {}, mats = [mat];
      job.tiles.forEach(function (t) { byKey[t.i0 + "," + t.j0] = t; t.mi = mats.length; mats.push(terrainMat(t.tex)); });
      var nv = 0, ni = 0, bi, bj;
      for (bj = 0; bj < cy; bj += cpb) for (bi = 0; bi < cx; bi += cpb) {
        var w = Math.min(cx, bi + cpb) - bi, h = Math.min(cy, bj + cpb) - bj;
        nv += (w + 1) * (h + 1); ni += w * h * 6;   // horný odhad, nadbytok sa oreže
      }
      var P = new Float32Array(nv * 3), N = new Float32Array(nv * 3), U = new Float32Array(nv * 2), I = new Uint32Array(ni);
      var g2 = new T.BufferGeometry(), ov = 0, oi = 0;
      for (bj = 0; bj < cy; bj += cpb) for (bi = 0; bi < cx; bi += cpb) {
        var i1 = Math.min(cx, bi + cpb), j1 = Math.min(cy, bj + cpb), t = byKey[bi + "," + bj], bw = i1 - bi + 1, start = oi, l = 0;
        for (var jj = bj; jj <= j1; jj++) for (var ii = bi; ii <= i1; ii++, l++) {
          var kk = jj * job.nx + ii, o = ov + l;
          P[o * 3] = pos[kk * 3]; P[o * 3 + 1] = pos[kk * 3 + 1]; P[o * 3 + 2] = pos[kk * 3 + 2];
          N[o * 3] = nor[kk * 3]; N[o * 3 + 1] = nor[kk * 3 + 1]; N[o * 3 + 2] = nor[kk * 3 + 2];
          if (t) { U[o * 2] = t.uv[l * 2]; U[o * 2 + 1] = t.uv[l * 2 + 1]; }
          else if (job.uv) { U[o * 2] = job.uv[kk * 2]; U[o * 2 + 1] = job.uv[kk * 2 + 1]; }
        }
        for (jj = 0; jj < j1 - bj; jj++) for (ii = 0; ii < i1 - bi; ii++) {
          if (C && !C[(bj + jj) * cx + bi + ii]) continue;
          var a2 = ov + jj * bw + ii, c2 = a2 + bw;
          I[oi++] = a2; I[oi++] = a2 + 1; I[oi++] = c2; I[oi++] = a2 + 1; I[oi++] = c2 + 1; I[oi++] = c2;
        }
        if (oi > start) g2.addGroup(start, oi - start, t ? t.mi : 0);
        ov += l;
      }
      g2.setAttribute("position", new T.BufferAttribute(P, 3));
      g2.setAttribute("normal", new T.BufferAttribute(N, 3));
      g2.setAttribute("uv", new T.BufferAttribute(U, 2));
      g2.setIndex(new T.BufferAttribute(I.slice(0, oi), 1));
      geo.dispose(); geo = g2; mat = mats;
      // stred a polomer bloku vo svete — podľa nich sa vyberá, ktorý blok spresniť
      var lodBlocks = job.tiles.map(function (t) {
        t.mat = mats[t.mi]; t.base = t.mat.map; t.hi = null;
        var c0 = new T.Vector3(), c1 = new T.Vector3(), k0 = t.j0 * job.nx + t.i0, k1 = t.j1 * job.nx + t.i1;
        c0.fromArray(pos, k0 * 3); c1.fromArray(pos, k1 * 3);
        var k2 = t.j0 * job.nx + t.i1, k3 = t.j1 * job.nx + t.i0, c2 = new T.Vector3().fromArray(pos, k2 * 3), c3 = new T.Vector3().fromArray(pos, k3 * 3);
        t.c = c0.clone().add(c1).add(c2).add(c3).multiplyScalar(0.25);
        t.r = Math.max(t.c.distanceTo(c0), t.c.distanceTo(c1), t.c.distanceTo(c2), t.c.distanceTo(c3)) + 30;
        return t;
      });
    }
    if (st.geo.mesh) removeTerrain();
    var mesh = new T.Mesh(geo, mat);
    if (job.lod && lodBlocks) {
      st.geo.lod = Object.assign(job.lod, { blocks: lodBlocks, makeTex: makeTex });
      if (!three.lodHook) { three.lodHook = true; three.controls.addEventListener("change", scheduleLod); }
      scheduleLod();
    }
    mesh.renderOrder = -1;
    three.scene.add(mesh);
    st.geo.mesh = mesh;
    // terén ako „model“ pre rezy a profil — prieniky sa počítajú rovnako ako pri IFC
    var prod = { id: 1, cls: "TEREN", parts: [{ ch: { posA: pos, idxA: idx }, start: 0, count: idx.length }], bb: bb, color: [0.55, 0.42, 0.26, 1] };
    st.geo.model = { uid: 0, name: "terén", color: "#8C6B42", visible: true, isTerrain: true,
      group: { matrixWorld: new T.Matrix4() }, products: new Map([[1, prod]]), classes: new Map() };
    if (job.bld) makeBuildingsMesh(job);
    if (job.parc) makeParcelLines(job);
    applyMaterials();
    st.sec.prof = null;
    refreshSection();
    setGeoStatus((job.H ? "Terén je hotový" : "Plocha je hotová") + " — " + (job.cells ? "pás okolo trasy, " + job.used + " bodov po " + (+job.g.sx.toFixed(1)) + " m" : job.nx + " × " + job.ny + " bodov") + ", " +
      (job.land === "SK" ? "Slovensko" : "Česko") + ". " + job.notes.join(" · "), job.attr.join(" · "));
  }

  // ---- 3D budovy okolo modelu -----------------------------------------------------
  /* Pôdorysy z RÚIAN (ČÚZK) / ZBGIS (ÚGKK) v oblasti terénu. Steny začínajú na
     najnižšom bode terénu pod pôdorysom, strecha je plochá: CZ vo výške povrchu
     DMP OK nad pôdorysom, inak z počtu podlaží; SK z výšky budovy v ZBGIS. */
  function loadBuildings(job) {
    var src = G.SOURCES.budovy[job.land];
    if (!src) return Promise.resolve();
    var J = jtsk(job), feats = [], PAGE = 1000, MAXF = 20000;
    setGeoStatus("načítavajú sa budovy…");
    function page(off) {
      return fetch(G.arcQueryUrl(src.url, J.b, src.fields, off, PAGE)).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      }).then(function (d) {
        if (d.error) throw new Error(d.error.message || "chyba služby");
        var fs = d.features || [];
        feats = feats.concat(fs);
        setGeoStatus("načítavajú sa budovy… " + feats.length);
        if (fs.length && (d.exceededTransferLimit || fs.length === PAGE) && feats.length < MAXF) return page(off + fs.length);
      });
    }
    return page(0).then(function () {
      feats = feats.filter(function (f) { return f.geometry && f.geometry.rings && f.geometry.rings.length; });
      if (!feats.length) { job.notes.push("v oblasti nie sú budovy"); return; }
      job.bld = { src: src, feats: feats, top: null };
      if (!src.surface) return;
      setGeoStatus("načítava sa povrch " + src.surface.label + " pre výšky budov…");
      return surfaceTops(src.surface, J.b, feats).then(function (top) { job.bld.top = top; }).catch(function (e) {
        job.notes.push(src.surface.label + " nedostupný (" + e.message + ") — výšky budov z počtu podlaží");
      });
    }).catch(function (e) {
      job.notes.push(src.label + " nedostupné (" + e.message + ")");
    });
  }

  /* Výška strechy každej budovy z povrchu (DMP): 70. percentil pixelov vnútri
     pôdorysu — komíny a presahujúce stromy ju tak nevytiahnu nahor. */
  function surfaceTops(sf, b, feats) {
    var step = Math.max(sf.res || 1, Math.max(b[2] - b[0], b[3] - b[1]) / 2000);
    var bb = [b[0] - step, b[1] - step, b[2] + step, b[3] + step];
    var w = Math.max(2, Math.round((bb[2] - bb[0]) / step)), h = Math.max(2, Math.round((bb[3] - bb[1]) / step));
    return fetch(G.arcExportUrl(sf, bb, w, h)).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.arrayBuffer();
    }).then(function (buf) {
      var Z = G.parseBsq(buf, w, h), sx = (bb[2] - bb[0]) / w, sy = (bb[3] - bb[1]) / h;
      return feats.map(function (f) {
        var R = f.geometry.rings, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, vals = [];
        R[0].forEach(function (p) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); });
        var i0 = Math.max(0, Math.floor((x0 - bb[0]) / sx)), i1 = Math.min(w - 1, Math.ceil((x1 - bb[0]) / sx));
        var j0 = Math.max(0, Math.floor((bb[3] - y1) / sy)), j1 = Math.min(h - 1, Math.ceil((bb[3] - y0) / sy));
        for (var j = j0; j <= j1; j++) for (var i = i0; i <= i1; i++) {
          var z = Z[j * w + i];
          if (!isNaN(z) && G.inRings(R, bb[0] + (i + 0.5) * sx, bb[3] - (j + 0.5) * sy)) vals.push(z);
        }
        if (!vals.length) {                       // malý pôdorys: pixel pod stredom obrysu
          var ci = Math.min(w - 1, Math.max(0, Math.floor(((x0 + x1) / 2 - bb[0]) / sx)));
          var cj = Math.min(h - 1, Math.max(0, Math.floor((bb[3] - (y0 + y1) / 2) / sy)));
          return Z[cj * w + ci];
        }
        vals.sort(function (a, c) { return a - c; });
        return vals[Math.floor(0.7 * (vals.length - 1))];
      });
    });
  }

  /* Výška terénu (lokálne z) v bode projektu — presne na trojuholníkoch siete
     terénu (bunka a, a+1, c / a+1, c+1, c ako v makeTerrainMesh), aby čiary a budovy
     ležali na tom, čo je vidieť. */
  function cellUV(job, x, y) {
    return [(x - job.xs[0]) / (job.xs[job.nx - 1] - job.xs[0]) * (job.nx - 1),
            (y - job.ys[0]) / (job.ys[job.n - 1] - job.ys[0]) * (job.ny - 1)];
  }
  function groundZ(job, x, y) {
    var uv = cellUV(job, x, y);
    var u = Math.max(0, Math.min(job.nx - 1.000001, uv[0])), v = Math.max(0, Math.min(job.ny - 1.000001, uv[1]));
    var i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, k = j * job.nx + i, Z = job.Z;
    if (fu + fv <= 1) return Z[k] + fu * (Z[k + 1] - Z[k]) + fv * (Z[k + job.nx] - Z[k]);
    var d = k + job.nx + 1;
    return Z[d] + (1 - fu) * (Z[d - 1] - Z[d]) + (1 - fv) * (Z[k + 1] - Z[d]);
  }
  /* Úsečka v súradniciach projektu položená na terén: rozdelí sa všade, kde pretína
     hranu trojuholníka (zvislé, vodorovné a uhlopriečne čiary mriežky), takže každý
     kúsok leží v jednej rovine siete. Volá put(x, y) pre začiatok a koniec kúskov. */
  function drapeSegment(job, ax, ay, bx, by, put) {
    var A = cellUV(job, ax, ay), B = cellUV(job, bx, by), du = B[0] - A[0], dv = B[1] - A[1], ts = [0, 1];
    function cross(a0, d) {
      if (Math.abs(d) < 1e-12) return;
      var lo = Math.min(a0, a0 + d), hi = Math.max(a0, a0 + d);
      for (var k = Math.ceil(lo); k <= Math.floor(hi); k++) { var tt = (k - a0) / d; if (tt > 1e-9 && tt < 1 - 1e-9) ts.push(tt); }
    }
    cross(A[0], du); cross(A[1], dv); cross(A[0] + A[1], du + dv);
    ts.sort(function (p, q) { return p - q; });
    for (var i = 0; i < ts.length - 1; i++) {
      if (ts[i + 1] - ts[i] < 1e-9) continue;
      var tm = (ts[i] + ts[i + 1]) / 2;
      if (!onTerrain(job, ax + (bx - ax) * tm, ay + (by - ay) * tm)) continue;
      put(ax + (bx - ax) * ts[i], ay + (by - ay) * ts[i]);
      put(ax + (bx - ax) * ts[i + 1], ay + (by - ay) * ts[i + 1]);
    }
  }

  function makeBuildingsMesh(job) {
    var T = Lib.T, gr = st.geo.georef, base = st.models[0], B = job.bld, src = B.src;
    var pos = [], cnt = { surf: 0, attr: 0, est: 0 };
    function area(r) { var s = 0; for (var i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return s / 2; }
    function put(p, z) { var v = ifcToWorld(base, p[0], p[1], z); pos.push(v.x, v.y, v.z); }
    B.feats.forEach(function (f, fi) {
      // prstence v súradniciach projektu, bez zdvojeného koncového bodu
      var rings = f.geometry.rings.map(function (r) {
        var out = r.map(function (p) {
          var m = gr.crs === "EPSG:5514" ? p : G.transform("EPSG:5514", gr.crs, p);
          var l = gr.toLocal(m[0], m[1], 0);
          return [l[0], l[1], m[0], m[1]];
        });
        var a = out[0], z = out[out.length - 1];
        if (out.length > 1 && Math.abs(a[0] - z[0]) < 1e-6 && Math.abs(a[1] - z[1]) < 1e-6) out.pop();
        return out;
      }).filter(function (r) { return r.length >= 3; });
      if (!rings.length || !rings[0].some(function (p) { return onTerrain(job, p[0], p[1]); })) return;
      var zb = Infinity;
      rings.forEach(function (r) { r.forEach(function (p) { zb = Math.min(zb, groundZ(job, p[0], p[1])); }); });
      var zt = NaN, a = f.attributes || {}, p0 = rings[0][0];
      if (B.top && isFinite(B.top[fi])) {
        zt = gr.toLocal(p0[2], p0[3], B.top[fi])[2];
        if (!(zt - zb >= 2 && zt - zb <= 400)) zt = NaN; else cnt.surf++;
      }
      if (isNaN(zt) && src.height && a[src.height] > 0 && a[src.height] < 500) { zt = zb + a[src.height]; cnt.attr++; }
      if (isNaN(zt) && src.floors && a[src.floors] > 0) { zt = zb + a[src.floors] * 3 + 1; cnt.est++; }
      if (isNaN(zt)) { zt = zb + 6; cnt.est++; }
      // ArcGIS: vonkajšie prstence v smere hodinových ručičiek, otvory proti nemu
      var outers = [], holes = [];
      rings.forEach(function (r) { (area(r) > 0 ? outers : holes).push(r); });
      if (!outers.length) { outers = holes; holes = []; }
      outers.forEach(function (o) {
        var hs = holes.filter(function (hr) { return G.inRings([o], hr[0][0], hr[0][1]); });
        var all = o.concat.apply(o, hs), tri;
        try {
          tri = T.ShapeUtils.triangulateShape(o.map(function (q) { return new T.Vector2(q[0], q[1]); }),
            hs.map(function (hr) { return hr.map(function (q) { return new T.Vector2(q[0], q[1]); }); }));
        } catch (e) { tri = []; }
        tri.forEach(function (t3) { put(all[t3[0]], zt); put(all[t3[1]], zt); put(all[t3[2]], zt); });
        [o].concat(hs).forEach(function (r) {
          for (var i = 0; i < r.length; i++) {
            var A = r[i], C = r[(i + 1) % r.length];
            put(A, zb); put(C, zb); put(C, zt);
            put(A, zb); put(C, zt); put(A, zt);
          }
        });
      });
    });
    if (!pos.length) return;
    var geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(new Float32Array(pos), 3));
    geo.computeVertexNormals();
    var mesh = new T.Mesh(geo, new T.MeshLambertMaterial({ color: 0xE2DED6, side: T.DoubleSide }));
    mesh.visible = !st.geo.mesh || st.geo.mesh.visible;
    three.scene.add(mesh);
    st.geo.bld = mesh;
    job.attr.push("budovy: " + src.label + " " + src.attr);
    job.notes.push(src.label + ": " + B.feats.length +
      (cnt.surf ? " · výška z " + src.surface.label + " " + cnt.surf : "") +
      (cnt.attr ? " · výška z atribútu " + cnt.attr : "") + (cnt.est ? " · odhad výšky " + cnt.est : ""));
  }

  // ---- parcely ako vektor ------------------------------------------------------
  /* Hranice parciel z RÚIAN / INSPIRE WFS ÚGKK: čiary položené na terén (hrany sa
     zahustia po kroku mriežky terénu), spoločné hrany susedov len raz. Čísla parciel
     sú popisy, ktoré sa ukážu len pri priblížení (parcelLabels). */
  var PARC_MAX = 40000;
  function loadParcels(job) {
    var src = G.SOURCES.parcely[job.land];
    if (!src) return Promise.resolve();
    var b = jtsk(job).b, out = [], done = 0;
    setGeoStatus("zisťuje sa počet parciel…");
    var countP = src.kind === "wfs"
      ? fetch(G.wfsUrl(src, b)).then(function (r) { return r.text(); }).then(function (x) {
          var m = /numberMatched="(\d+)"/.exec(x);
          if (!m) throw new Error("služba nevrátila počet");
          return +m[1];
        })
      : fetch(src.url + "/query?geometry=" + b.map(function (v) { return v.toFixed(2); }).join(",") +
          "&geometryType=esriGeometryEnvelope&inSR=5514&spatialRel=esriSpatialRelIntersects&returnCountOnly=true&f=json")
          .then(function (r) { return r.json(); }).then(function (d) {
          if (d.error || d.count == null) throw new Error(d.error && d.error.message || "služba nevrátila počet");
          return d.count;
        });
    return countP.then(function (n) {
      if (!n) { job.notes.push("v oblasti nie sú parcely"); return; }
      var total = Math.min(n, PARC_MAX), queue = [];
      for (var s = 0; s < total; s += src.page) queue.push(s);
      // GeoServer ÚGKK pri súbežných dotazoch občas vráti 400/5xx — strana sa zopakuje
      function page(start, tries) {
        var url = src.kind === "wfs" ? G.wfsUrl(src, b, start, src.page)
          : G.arcQueryUrl(src.url, b, src.fields, start, src.page);
        tries = tries || 0;
        return fetch(url).then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.json();
        }).catch(function (e) {
          if (tries >= 3) throw e;
          return new Promise(function (res) { setTimeout(res, 500 * (tries + 1)); }).then(function () { return page(start, tries + 1); }).then(function () { return null; });
        }).then(function (d) {
          if (!d) return;
          if (d.error) throw new Error(d.error.message || "chyba služby");
          (d.features || []).forEach(function (f) { var p = parcelOf(src, f); if (p) out.push(p); });
          done += src.page;
          setGeoStatus("načítavajú sa parcely… " + Math.min(done, total) + " / " + total);
        });
      }
      function worker() { var s0 = queue.shift(); return s0 == null ? Promise.resolve() : page(s0).then(worker); }
      return Promise.all(src.kind === "wfs" ? [worker(), worker()] : [worker(), worker(), worker(), worker()]).then(function () {
        job.parc = { src: src, list: out };
        job.attr.push("kataster: " + src.label + " " + src.attr);
        job.notes.push(src.label + ": " + out.length + (n > PARC_MAX ? " z " + n + " (zmenšite oblasť)" : ""));
      });
    }).catch(function (e) {
      job.notes.push(src.label + " nedostupné (" + e.message + ")");
    });
  }
  // prvok služby → { rings, label, ref }
  function parcelOf(src, f) {
    var rings, label, ref = null;
    if (src.kind === "wfs") {
      var gm = f.geometry, pr = f.properties || {};
      if (!gm) return null;
      rings = gm.type === "Polygon" ? gm.coordinates : gm.type === "MultiPolygon" ? [].concat.apply([], gm.coordinates) : null;
      label = pr.label || "";
      if (pr.referencePoint && pr.referencePoint.coordinates) ref = pr.referencePoint.coordinates;
      var attrs = { ref: pr.nationalCadastralReference || "", area: pr.areaValue && pr.areaValue.value };
    } else {
      var a = f.attributes || {};
      attrs = a;
      rings = f.geometry && f.geometry.rings;
      label = a.kmenovecislo == null ? "" : (a.druhcislovanikod === 1 ? "st. " : "") + a.kmenovecislo + (a.poddelenicisla ? "/" + a.poddelenicisla : "");
    }
    if (!rings || !rings.length) return null;
    if (!ref) {                                   // ťažisko vonkajšieho prstenca, inak stred obálky
      var R = rings[0], A = 0, cx = 0, cy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (var i = 0, j = R.length - 1; i < R.length; j = i++) {
        var c = R[j][0] * R[i][1] - R[i][0] * R[j][1];
        A += c; cx += (R[j][0] + R[i][0]) * c; cy += (R[j][1] + R[i][1]) * c;
        x0 = Math.min(x0, R[i][0]); y0 = Math.min(y0, R[i][1]); x1 = Math.max(x1, R[i][0]); y1 = Math.max(y1, R[i][1]);
      }
      ref = Math.abs(A) > 1e-6 ? [cx / (3 * A), cy / (3 * A)] : [(x0 + x1) / 2, (y0 + y1) / 2];
      if (!G.inRings([R], ref[0], ref[1])) ref = [(x0 + x1) / 2, (y0 + y1) / 2];
    }
    return { src: src, rings: rings, label: label, ref: ref, attrs: attrs };
  }

  function makeParcelLines(job) {
    var T = Lib.T, base = st.models[0], P = job.parc;
    var X0 = job.xs[0], X1 = job.xs[job.nx - 1], Y0 = job.ys[0], Y1 = job.ys[job.n - 1];
    var seen = new Set(), pos = [], lift = PARC_LIFT;
    function put(x, y) { var v = ifcToWorld(base, x, y, groundZ(job, x, y) + lift); pos.push(v.x, v.y, v.z); }
    P.list.forEach(function (pc) {
      pc.loc = pc.rings.map(function (R) { return R.map(function (p) { return parcelLoc(p); }); });
      var b = [Infinity, Infinity, -Infinity, -Infinity];
      pc.loc[0].forEach(function (q) { b[0] = Math.min(b[0], q[0]); b[1] = Math.min(b[1], q[1]); b[2] = Math.max(b[2], q[0]); b[3] = Math.max(b[3], q[1]); });
      pc.bb = b;
      pc.rings.forEach(function (R, ri) {
        var L = pc.loc[ri];
        for (var i = 0; i < R.length - 1; i++) {
          var a = R[i], c = R[i + 1];
          var ka = a[0].toFixed(2) + "," + a[1].toFixed(2), kc = c[0].toFixed(2) + "," + c[1].toFixed(2);
          var key = ka < kc ? ka + "|" + kc : kc + "|" + ka;
          if (seen.has(key)) continue;
          seen.add(key);
          clipDrape(job, L[i], L[i + 1], put);
        }
      });
    });
    var grp = new T.Group();
    var geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    var lines = new T.LineSegments(geo, new T.LineBasicMaterial({ color: st.geo.opt.knLine }));
    lines.renderOrder = 1;
    grp.add(lines);
    P.list.forEach(function (pc) {
      if (!pc.label) return;
      var q = parcelLoc(pc.ref);
      if (q[0] < X0 || q[0] > X1 || q[1] < Y0 || q[1] > Y1 || !onTerrain(job, q[0], q[1])) return;
      var el = document.createElement("div");
      el.className = "md-parc"; el.textContent = pc.label;
      var lab = new Lib.Label(el);
      lab.position.copy(ifcToWorld(base, q[0], q[1], groundZ(job, q[0], q[1]) + lift));
      // polomer parcely (m) — podľa neho sa číslo ukáže, až keď je parcela na obrazovke dosť veľká
      lab.userData = { r: Math.min(pc.bb[2] - pc.bb[0], pc.bb[3] - pc.bb[1]) / 2, w: pc.label.length * 6.6 + 6 };
      lab.visible = false;
      grp.add(lab);
    });
    grp.visible = !st.geo.mesh || st.geo.mesh.visible;
    three.scene.add(grp);
    st.geo.knv = grp;
    parcelColors();
    st.geo.tjob = job; st.geo.parcels = P.list;
    if (!three.parcHook) {
      three.parcHook = true;
      three.controls.addEventListener("change", parcelLabels);
      window.addEventListener("resize", parcelLabels);
    }
    parcelLabels();
  }
  var PARC_LIFT = 0.05;
  function parcelLoc(p) {                         // S-JTSK → súradnice projektu
    var gr = st.geo.georef, m = gr.crs === "EPSG:5514" ? p : G.transform("EPSG:5514", gr.crs, p);
    return gr.toLocal(m[0], m[1], 0);
  }
  /* Úsečka orezaná na obdĺžnik terénu (Liang–Barsky) a položená na terén. */
  function clipDrape(job, A, C, put) {
    var X0 = job.xs[0], X1 = job.xs[job.nx - 1], Y0 = job.ys[0], Y1 = job.ys[job.n - 1];
    var dx = C[0] - A[0], dy = C[1] - A[1], ta = 0, tb = 1;
    var cut = [[-dx, A[0] - X0], [dx, X1 - A[0]], [-dy, A[1] - Y0], [dy, Y1 - A[1]]];
    for (var q = 0; q < 4 && ta <= tb; q++) {
      var pq = cut[q][0], qq = cut[q][1];
      if (pq === 0) { if (qq < 0) ta = 2; continue; }
      var r = qq / pq;
      if (pq < 0) ta = Math.max(ta, r); else tb = Math.min(tb, r);
    }
    if (ta >= tb) return;
    drapeSegment(job, A[0] + dx * ta, A[1] + dy * ta, A[0] + dx * tb, A[1] + dy * tb, put);
  }

  /* Farby katastra podľa nastavenia — čiary priamo v materiáli, čísla cez CSS
     premenné na vrstve popisov. Voľba používateľa sa pamätá v prehliadači (save). */
  var PARC_COLORS = { knLine: "#FFFFFF", knText: "#FFFFFF", knHalo: "#000000" }, PARC_KEY = "mdParcColors2";
  function savedParcColors() {
    try {
      var s = JSON.parse(localStorage.getItem(PARC_KEY) || "{}"), out = {};
      ["knLine", "knText", "knHalo"].forEach(function (k) { if (/^#[0-9a-f]{6}$/i.test(s[k] || "")) out[k] = s[k]; });
      return out;
    } catch (e) { return {}; }
  }
  function parcelColors(save) {
    var o = st.geo.opt;
    if (st.geo.knv) st.geo.knv.children[0].material.color.set(o.knLine);
    if (three && three.labels) {
      three.labels.domElement.style.setProperty("--parc-text", o.knText);
      three.labels.domElement.style.setProperty("--parc-halo", o.knHalo);
    }
    if (save) try { localStorage.setItem(PARC_KEY, JSON.stringify({ knLine: o.knLine, knText: o.knText, knHalo: o.knHalo })); } catch (e) {}
    requestRender();
  }

  /* Čísla parciel podľa veľkosti parcely na obrazovke: číslo dostane parcela, ktorej
     polomer má aspoň PARC_PX px; väčšie majú prednosť a popisy sa neprekrývajú. */
  var PARC_PX = 16, PARC_LABELS = 800;
  function parcelLabels() {
    var g = st.geo.knv;
    if (!g || !three) return;
    var cam = three.camera, cv = three.renderer.domElement, W = cv.clientWidth, H = cv.clientHeight;
    var f = H / 2 / Math.tan(cam.fov * Math.PI / 360), v = new Lib.T.Vector3(), cand = [];
    for (var i = 1; i < g.children.length; i++) {
      var lab = g.children[i];
      lab.visible = false;
      if (!g.visible) continue;
      var px = lab.userData.r * f / Math.max(1e-6, lab.position.distanceTo(cam.position));
      if (px < PARC_PX) continue;
      v.copy(lab.position).project(cam);
      if (v.z > 1 || v.z < -1 || Math.abs(v.x) > 1.02 || Math.abs(v.y) > 1.02) continue;
      cand.push({ lab: lab, px: px, x: (v.x + 1) / 2 * W, y: (1 - v.y) / 2 * H, w: lab.userData.w });
    }
    cand.sort(function (a, b) { return b.px - a.px; });
    var grid = new Map(), shown = 0, CS = 48;
    function cells(c, fn) {
      for (var gx = Math.floor((c.x - c.w / 2) / CS); gx <= Math.floor((c.x + c.w / 2) / CS); gx++)
        for (var gy = Math.floor((c.y - 8) / CS); gy <= Math.floor((c.y + 8) / CS); gy++) if (fn(gx + ":" + gy) === false) return false;
      return true;
    }
    for (var k = 0; k < cand.length && shown < PARC_LABELS; k++) {
      var c = cand[k];
      var free = cells(c, function (key) {
        var L = grid.get(key);
        if (L) for (var q = 0; q < L.length; q++) {
          var o = L[q];
          if (Math.abs(o.x - c.x) * 2 < o.w + c.w && Math.abs(o.y - c.y) < 15) return false;
        }
      });
      if (!free) continue;
      cells(c, function (key) { if (!grid.has(key)) grid.set(key, []); grid.get(key).push(c); });
      c.lab.visible = true; shown++;
    }
  }

  // ---- vlastnosti parcely --------------------------------------------------------
  /* Klik na terén s parcelami: bod zásahu → súradnice projektu → parcela, ktorá ho
     obsahuje. Parcela sa zvýrazní obrysom a v paneli sa ukážu jej vlastnosti. */
  function pickParcel(ev) {
    var g = st.geo;
    if (!g.knv || !g.knv.visible || !g.mesh || !g.mesh.visible || !g.parcels) return null;
    var T = Lib.T, rect = three.renderer.domElement.getBoundingClientRect();
    three.raycaster.setFromCamera(new T.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1,
      -((ev.clientY - rect.top) / rect.height) * 2 + 1), three.camera);
    var hit = three.raycaster.intersectObject(g.mesh, false).filter(function (h) { return !clippedOut(h.point); })[0];
    if (!hit) return null;
    var m = st.models[0], w = hit.point.clone().applyMatrix4(new T.Matrix4().copy(m.group.matrixWorld).invert())
      .applyMatrix4(new T.Matrix4().copy(m.Mi).invert());
    var x = w.x, y = -w.z;                        // ifcToLocal: (x, y, z) → (x, z, −y)
    for (var i = 0; i < g.parcels.length; i++) {
      var pc = g.parcels[i];
      if (!pc.loc || x < pc.bb[0] || x > pc.bb[2] || y < pc.bb[1] || y > pc.bb[3]) continue;
      if (G.inRings(pc.loc, x, y)) return pc;
    }
    return null;
  }
  function selectParcel(pc) {
    select(null);
    st.parc = pc;
    var T = Lib.T, job = st.geo.tjob, base = st.models[0], pos = [];
    pc.loc.forEach(function (L) {
      for (var i = 0; i < L.length - 1; i++) clipDrape(job, L[i], L[i + 1], function (x, y) {
        var v = ifcToWorld(base, x, y, groundZ(job, x, y) + PARC_LIFT * 2); pos.push(v.x, v.y, v.z);
      });
    });
    // hrubšia čiara (px) — bežné čiary WebGL majú vždy 1 px
    var geo = new Lib.FatGeo();
    geo.setPositions(pos);
    var cv = three.renderer.domElement;
    var hl = new Lib.FatLines(geo, new Lib.FatMat({ color: 0x00E5FF, linewidth: 3, depthTest: false, transparent: true }));
    hl.material.resolution.set(cv.clientWidth, cv.clientHeight);
    hl.renderOrder = 30;
    three.scene.add(hl);
    st.geo.parcHi = hl;
    renderSide();
    requestRender();
  }
  function clearParcel() {
    st.parc = null;
    if (st.geo.parcHi) {
      three.scene.remove(st.geo.parcHi);
      st.geo.parcHi.geometry.dispose(); st.geo.parcHi.material.dispose();
      st.geo.parcHi = null;
    }
  }
  function parcelBox(pc) {
    var T = Lib.T, job = st.geo.tjob, base = st.models[0], box = new T.Box3();
    [[pc.bb[0], pc.bb[1]], [pc.bb[2], pc.bb[1]], [pc.bb[0], pc.bb[3]], [pc.bb[2], pc.bb[3]]].forEach(function (q) {
      var z = groundZ(job, q[0], q[1]);
      box.expandByPoint(ifcToWorld(base, q[0], q[1], z)); box.expandByPoint(ifcToWorld(base, q[0], q[1], z + 5));
    });
    return box;
  }

  function renderParcelSide(el, pc, seq) {
    var src = pc.src, a = pc.attrs || {}, cz = src.kind === "arcgis", rows = [], link = "";
    if (cz) {
      rows.push(["číslo parcely", pc.label], ["druh číslovania", a.druhcislovanikod === 1 ? "stavební parcela" : "pozemková parcela"],
        ["výměra", a.vymeraparcely != null ? fmt(a.vymeraparcely, 0) + " m²" : "—"],
        ["druh pozemku", src.druh[a.druhpozemkukod] || (a.druhpozemkukod != null ? "kód " + a.druhpozemkukod : "—")]);
      if (a.zpusobyvyuzitipozemku != null) rows.push(["způsob využití", src.vyuziti[a.zpusobyvyuzitipozemku] || "kód " + a.zpusobyvyuzitipozemku]);
      rows.push(["katastrální území", "kód " + a.katastralniuzemi], ["obec", "…"], ["okres", "…"],
        ["ID parcely (RÚIAN)", String(a.id)], ["mapa", a.zdroj === 1 ? "DKM" : a.zdroj === 2 ? "KMD / UKM" : "—"]);
      if (a.id != null) link = src.link + a.id;
    } else {
      var ku = String(a.ref || "").split("_")[0];
      rows.push(["číslo parcely", pc.label + " (register C)"], ["výmera", a.area != null ? fmt(+a.area, 0) + " m²" : "—"],
        ["katastrálne územie", "kód " + ku], ["obec", "…"], ["okres", "…"], ["národná referencia", a.ref || "—"]);
      if (ku) link = src.link + ku + "/" + encodeURIComponent(pc.label);
    }
    function attrRows(r) {
      return r.map(function (x) { return '<div class="at"><span class="at__n">' + esc(x[0]) + '</span><span class="at__v">' + esc(x[1]) + "</span></div>"; }).join("");
    }
    el.innerHTML = '<div class="dt__head"><span class="dt__id">' + esc(pc.label) + '</span><span class="dt__type">parcela' + (cz ? " KN" : " registra C") + "</span></div>" +
      '<div class="dt__meta"><span class="dt__where">' + esc(src.label) + " " + esc(src.attr) + "</span></div>" +
      '<div class="md-acts"><button class="minibtn" data-pact="focus">priblížiť</button>' +
      (link ? '<a class="minibtn" href="' + esc(link) + '" target="_blank" rel="noopener noreferrer">' + esc(src.linkLabel) + " ↗</a>" : "") + "</div>" +
      '<div class="dt__sec">vlastnosti parcely</div><div class="dt__attrs" id="mdParcAttrs">' + attrRows(rows) + "</div>" +
      '<div class="dt__none" id="mdParcMore">' + (cz || src.gfi ? "načítavajú sa ďalšie údaje…" : "") + "</div>";
    var more = $("mdParcMore");
    function set(name, val) {
      var i = rows.findIndex(function (x) { return x[0] === name; });
      if (i >= 0) rows[i][1] = val;
    }
    function show() { if (seq === sideSeq) $("mdParcAttrs").innerHTML = attrRows(rows); }
    function json(url) { return fetch(url).then(function (r) { return r.json(); }); }
    function q(url, where, fields) {
      return json(url + "/query?where=" + encodeURIComponent(where) + "&outFields=" + fields + "&returnGeometry=false&f=json")
        .then(function (d) { return d.features && d.features[0] ? d.features[0].attributes : null; });
    }
    if (cz) {
      // RÚIAN: k. ú. → obec → okres (Praha okres nemá)
      var ku0 = null;
      q(src.kuUrl, "kod=" + (+a.katastralniuzemi), "nazev,obec").then(function (k) {
        if (!k) throw new Error("k. ú. sa nenašlo");
        ku0 = k;
        set("katastrální území", k.nazev + " (" + a.katastralniuzemi + ")"); show();
        return q(src.obecUrl, "kod=" + (+k.obec), "nazev,okres");
      }).then(function (o) {
        set("obec", o ? o.nazev + " (" + ku0.obec + ")" : "—"); show();
        return o && o.okres != null ? q(src.okresUrl, "kod=" + (+o.okres), "nazev") : null;
      }).then(function (ok) {
        set("okres", ok ? ok.nazev : "—"); show();
        if (seq === sideSeq) more.textContent = "";
      }).catch(function () {
        ["obec", "okres"].forEach(function (k) { if (rows.some(function (x) { return x[0] === k && x[1] === "…"; })) set(k, "—"); });
        show();
        if (seq === sideSeq) more.textContent = "";
      });
    } else {
      // ZBGIS: obec a okres podľa bodu parcely (dotazy s „where“ firewall ZBGIS odmieta);
      // podrobnosti parcely z katastrálnej mapy ÚGKK
      var kuSrc = G.SOURCES.ku.SK;
      var admP = json(kuSrc.url + "/query?geometry=" + pc.ref[0].toFixed(2) + "," + pc.ref[1].toFixed(2) +
        "&geometryType=esriGeometryPoint&inSR=5514&spatialRel=esriSpatialRelIntersects&outFields=IDN5,NM5,NM4,NM3&returnGeometry=false&f=json")
        .then(function (d) { return d.features && d.features[0] ? d.features[0].attributes : null; }).catch(function () { return null; });
      var gfiP = src.gfi ? json(G.gfiUrl(src.gfi, pc.ref[0], pc.ref[1])).catch(function () { return null; }) : Promise.resolve(null);
      admP.then(function (k) {
        if (seq !== sideSeq) return;
        if (k) set("katastrálne územie", k.NM5 + " (" + ku + ")");
        set("obec", k ? k.NM4 : "—"); set("okres", k ? k.NM3 : "—"); show();
      });
      Promise.all([admP, gfiP]).then(function (r) {
        if (seq !== sideSeq) return;
        var f = r[1] && (r[1].features || [])[0], p0 = f && f.properties, p = {};
        if (!p0) { more.textContent = "podrobnosti nie sú dostupné"; return; }
        // názvy polí majú občas medzeru na konci, prázdne hodnoty prichádzajú ako „Null“
        Object.keys(p0).forEach(function (k) { var x = p0[k]; if (x != null && x !== "Null" && x !== "") p[k.trim()] = x; });
        var obec = rows.find(function (x) { return x[0] === "obec"; })[1], okres = rows.find(function (x) { return x[0] === "okres"; })[1];
        rows = [["číslo parcely", (p["Číslo parcely registra C"] || pc.label) + " (register C)"],
          ["katastrálne územie", (p["Názov katastrálneho územia"] || "") + " (" + (p["Kód katastrálneho územia"] || ku) + ")"],
          ["obec", obec], ["okres", okres],
          ["výmera", p["Výmera SPI v m2"] ? fmt(+p["Výmera SPI v m2"], 0) + " m²" : "—"],
          ["druh pozemku", p["Názov druhu pozemku"] || "—"],
          ["spôsob využívania", p["Názov spôsobu využívania pozemku"] || "—"],
          ["poloha", p["Názov polohy v zastavanom území"] || "—"],
          ["list vlastníctva", p["Číslo listu vlastníctva"] || "—"]];
        show();
        more.textContent = "";
      });
    }
  }

  // ---- katastrálne územia na trase --------------------------------------------
  /* Os trasy sa zahustí, prevedie do S-JTSK a z RÚIAN / ZBGIS sa stiahnu polygóny
     katastrálnych území, ktoré ju pretínajú. Každý bod osi sa priradí územiu,
     prechody medzi územiami sa spresnia delením intervalu na milimetre. */
  function allAlignments() {
    var out = [];
    st.models.forEach(function (m) { m.alignments.forEach(function (a) { out.push({ m: m, a: a }); }); });
    return out;
  }

  function kuRun() {
    var g = st.geo, als = allAlignments(), A = als[g.kuAl || 0] || als[0];
    if (!A || !g.georef || (g.ku && g.ku.busy)) return;
    g.ku = { busy: true, status: "sťahuje sa knižnica na prevod súradníc…", al: A.a.name };
    renderGeo();
    loadProj4().then(function () { return kuAlong(A.a); }).then(function (rows) {
      g.ku = { rows: rows, al: A.a.name, status: "" };
    }).catch(function (e) {
      g.ku = { status: "Zoznam sa nepodarilo zostaviť: " + (e && e.message ? e.message : e) };
    }).then(function () { renderGeo(); });
  }
  function kuStatus(s) {
    if (st.geo.ku) st.geo.ku.status = s;
    var el = $("mgKuOut"); if (el) el.innerHTML = '<div class="mg__status">' + esc(s) + "</div>";
  }

  function kuAlong(a) {
    var gr = st.geo.georef, o = st.geo.opt;
    function toJ(d) {
      var p = a.pointAt(d), mp = gr.toMap(p.x, p.y, 0);
      return gr.crs === "EPSG:5514" ? [mp[0], mp[1]] : G.transform(gr.crs, "EPSG:5514", [mp[0], mp[1]]);
    }
    function landOf(P) {
      if (o.country !== "auto") return o.country;
      var ll = G.transform("EPSG:5514", "EPSG:4326", P);
      return G.country(ll[0], ll[1]) || "CZ";
    }
    var step = Math.max(0.5, Math.min(5, a.length / 4000)), D = [];
    for (var d = 0; d < a.length; d += step) D.push(d);
    D.push(a.length);
    var P = D.map(toJ);

    // dotazy: os zjednodušená (krok ~20 m), najviac 40 vrcholov na dotaz — dlhšiu adresu
    // firewall ZBGIS odmietne; krajina sa určuje po dotazoch
    var qs = Math.max(1, Math.round(20 / step)), V = [];
    for (var i = 0; i < P.length; i += qs) V.push(P[i]);
    if (V[V.length - 1] !== P[P.length - 1]) V.push(P[P.length - 1]);
    var jobs = [];
    for (var s = 0; s < V.length - 1; s += 39) {
      var path = V.slice(s, Math.min(V.length, s + 40));
      jobs.push({ path: path, land: landOf(path[path.length >> 1]) });
    }
    var polys = new Map(), done = 0;
    kuStatus("sťahujú sa katastrálne územia… 0 / " + jobs.length);
    function one(jb) {
      var src = G.SOURCES.ku[jb.land];
      return fetch(G.arcQueryLineUrl(src.url, jb.path, src.fields, 0.1)).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      }).then(function (d) {
        if (d.error) throw new Error(d.error.message || "chyba služby");
        (d.features || []).forEach(function (f) {
          var at = f.attributes || {}, key = jb.land + ":" + at[src.code];
          if (polys.has(key) || !f.geometry || !f.geometry.rings) return;
          var b = [Infinity, Infinity, -Infinity, -Infinity];
          f.geometry.rings.forEach(function (r) { r.forEach(function (q) {
            b[0] = Math.min(b[0], q[0]); b[1] = Math.min(b[1], q[1]); b[2] = Math.max(b[2], q[0]); b[3] = Math.max(b[3], q[1]);
          }); });
          polys.set(key, { key: key, land: jb.land, code: at[src.code], name: at[src.name],
            obec: src.obec ? at[src.obec] : null, obecCode: src.obecCode ? at[src.obecCode] : null,
            okres: src.okres ? at[src.okres] : null, rings: f.geometry.rings, b: b });
        });
        kuStatus("sťahujú sa katastrálne územia… " + (++done) + " / " + jobs.length);
      });
    }
    var queue = jobs.slice();
    function worker() { var jb = queue.shift(); return jb ? one(jb).then(worker) : Promise.resolve(); }

    return Promise.all([worker(), worker(), worker()]).then(function () {
      var list = Array.from(polys.values()), last = null;
      function find(Q) {
        if (last && inPoly(last, Q)) return last;
        for (var k = 0; k < list.length; k++) if (list[k] !== last && inPoly(list[k], Q)) return (last = list[k]);
        return null;
      }
      function inPoly(pl, Q) {
        return Q[0] >= pl.b[0] && Q[0] <= pl.b[2] && Q[1] >= pl.b[1] && Q[1] <= pl.b[3] && G.inRings(pl.rings, Q[0], Q[1]);
      }
      // úseky: prechod medzi bodmi s iným územím sa spresní delením intervalu
      var segs = [], cur = find(P[0]), from = 0;
      for (var i = 1; i < P.length; i++) {
        var nx = find(P[i]);
        if (nx === cur) continue;
        var lo = D[i - 1], hi = D[i];
        for (var it = 0; it < 30 && hi - lo > 0.001; it++) {
          var mid = (lo + hi) / 2;
          if (find(toJ(mid)) === cur) lo = mid; else hi = mid;
        }
        segs.push({ pl: cur, from: from, to: hi });
        cur = nx; from = hi;
      }
      segs.push({ pl: cur, from: from, to: a.length });
      segs = segs.filter(function (sg) { return sg.to - sg.from > 0.01; });
      return kuObce(list).then(function () {
        return segs.map(function (sg, n) {
          var pl = sg.pl || {};
          return { n: n + 1, land: pl.land || "", code: pl.code != null ? pl.code : "", name: pl.name || "mimo známych k. ú.",
            obec: pl.obec || "", okres: pl.okres || "", from: a.pointAt(sg.from).station, to: a.pointAt(sg.to).station,
            len: sg.to - sg.from };
        });
      });
    });
  }
  // RÚIAN uvádza pri k. ú. len kód obce — názvy sa dopytujú zvlášť
  function kuObce(list) {
    var src = G.SOURCES.ku.CZ, codes = [];
    list.forEach(function (pl) { if (pl.land === "CZ" && pl.obecCode != null && codes.indexOf(pl.obecCode) < 0) codes.push(pl.obecCode); });
    if (!codes.length) return Promise.resolve();
    return fetch(src.obecUrl + "/query?where=" + encodeURIComponent("kod IN (" + codes.join(",") + ")") +
      "&outFields=kod,nazev&returnGeometry=false&f=json").then(function (r) { return r.json(); }).then(function (d) {
      var names = {};
      (d.features || []).forEach(function (f) { names[f.attributes.kod] = f.attributes.nazev; });
      list.forEach(function (pl) { if (pl.land === "CZ") pl.obec = names[pl.obecCode] || ""; });
    }).catch(function () {});
  }

  function kuPanel(gr, sel) {
    var g = st.geo, als = allAlignments(), K = g.ku || {};
    var h = '<div class="pop__sub">katastrálne územia na trase</div>';
    if (!als.length) return h + '<div class="help">Načítajte trasu (IFC 4.3 alebo LandXML) — zostaví sa zoznam území, cez ktoré prechádza.</div>';
    h += '<div class="mg__row">' +
      (als.length > 1 ? sel("mgKuAl", g.kuAl || 0, als.map(function (x, i) { return [i, x.a.name || "trasa " + (i + 1)]; })) : "") +
      '<button class="minibtn" id="mgKu"' + (K.busy || !gr ? " disabled" : "") + ">" + (K.busy ? "zisťuje sa…" : "zostaviť zoznam") + "</button>" +
      (K.rows ? '<button class="linkbtn" id="mgKuCopy">kopírovať</button><button class="linkbtn" id="mgKuCsv">CSV</button>' : "") +
      "</div>";
    h += '<div class="mg__ku" id="mgKuOut">';
    if (K.status) h += '<div class="mg__status">' + esc(K.status) + "</div>";
    if (K.rows) {
      var tot = 0, uniq = {};
      K.rows.forEach(function (r) { tot += r.len; if (r.code !== "") uniq[r.land + r.code] = 1; });
      h += '<div class="mg__status">' + esc(K.al || "trasa") + " · " + Object.keys(uniq).length + " k. ú., " + K.rows.length + " úsekov, " + fmt(tot, 2) + " m</div>" +
        "<table><thead><tr><th>#</th><th>k. ú.</th><th>obec</th><th>staničenie</th><th>dĺžka</th></tr></thead><tbody>" +
        K.rows.map(function (r) {
          return "<tr><td>" + r.n + "</td><td>" + esc(r.name) + (r.code !== "" ? ' <span class="mg__src">' + esc(r.code) + "</span>" : "") +
            "</td><td>" + esc(r.obec) + "</td><td>" + AL.formatStation(r.from, 2) + " – " + AL.formatStation(r.to, 2) +
            "</td><td>" + fmt(r.len, 2) + "</td></tr>";
        }).join("") + "</tbody></table>";
    }
    return h + "</div>";
  }

  function kuTable(sep, dec) {
    var num = function (v, d) { var s = v.toFixed(d); return dec === "," ? s.replace(".", ",") : s; };
    var lines = [["poradie", "krajina", "kód k. ú.", "katastrálne územie", "obec", "okres", "staničenie od", "staničenie do", "od [m]", "do [m]", "dĺžka [m]"].join(sep)];
    st.geo.ku.rows.forEach(function (r) {
      lines.push([r.n, r.land, r.code, r.name, r.obec, r.okres, AL.formatStation(r.from, 3), AL.formatStation(r.to, 3),
        num(r.from, 3), num(r.to, 3), num(r.len, 3)].map(function (v) {
        v = String(v);
        return sep === ";" && /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }).join(sep));
    });
    return lines.join("\r\n");
  }
  function kuCopy() {
    if (!st.geo.ku || !st.geo.ku.rows) return;
    navigator.clipboard.writeText(kuTable("\t", ",")).then(function () { kuFlash("skopírované do schránky"); },
      function () { kuFlash("schránka nie je dostupná — použite CSV"); });
  }
  function kuFlash(s) {
    var el = $("mgKuOut"), d = document.createElement("div");
    d.className = "mg__status"; d.textContent = s;
    if (el) { el.insertBefore(d, el.firstChild); setTimeout(function () { d.remove(); }, 2500); }
  }
  function kuCsv() {
    if (!st.geo.ku || !st.geo.ku.rows) return;
    var blob = new Blob(["\ufeff" + kuTable(";", ",")], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "katastralne_uzemia_" + String(st.geo.ku.al || "trasa").replace(/[^\w\-]+/g, "_") + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  // ---- panel „terén a mapa“ ----------------------------------------------------
  function renderGeo() {
    var g = st.geo, o = g.opt, el = $("mdGeoBody"); if (!el) return;
    var gr = g.georef;
    var where = gr ? esc(G.CRS_LABEL[gr.crs] || gr.crs) + ' <span class="mg__src">· ' + esc(g.manual ? "zadané ručne" : g.note) + "</span>" :
      '<span class="mg__bad">' + esc(g.note || "Poloha modelu nie je známa — model nemá IfcMapConversion a nie je v S-JTSK.") + "</span>";
    var sel = function (id, cur, opts) {
      return '<select id="' + id + '">' + opts.map(function (x) {
        return '<option value="' + x[0] + '"' + (String(cur) === String(x[0]) ? " selected" : "") + ">" + esc(x[1]) + "</option>";
      }).join("") + "</select>";
    };
    var m0 = gr || { crs: "EPSG:5514", e0: 0, n0: 0, h0: 0, rotationDeg: 0 };
    el.innerHTML =
      '<div class="pop__sub">poloha modelu</div><div class="mg__where">' + where + "</div>" +
      '<details class="mg__man"' + (!gr ? " open" : "") + "><summary>zadať polohu ručne</summary>" +
        '<div class="mg__grid">' +
          '<label>systém ' + sel("mgCrs", m0.crs, Object.keys(G.CRS_LABEL).map(function (k) { return [k, G.CRS_LABEL[k]]; })) + "</label>" +
          '<label>E počiatku <input id="mgE" type="number" step="0.001" value="' + m0.e0 + '"></label>' +
          '<label>N počiatku <input id="mgN" type="number" step="0.001" value="' + m0.n0 + '"></label>' +
          '<label>výška počiatku <input id="mgH" type="number" step="0.001" value="' + m0.h0 + '"></label>' +
          '<label>natočenie osi X (°) <input id="mgR" type="number" step="0.0001" value="' + (+m0.rotationDeg.toFixed(6)) + '"></label>' +
        "</div>" +
        '<div class="mg__row"><button class="minibtn" id="mgApply">použiť</button>' +
        (g.manual ? '<button class="linkbtn" id="mgAuto">zistiť z modelu</button>' : "") + "</div>" +
        '<div class="help">Bod 0,0,0 súradníc modelu v zvolenom systéme. Pre S-JTSK zadajte záporné súradnice (napr. E −598 000, N −1 160 000).</div>' +
      "</details>" +
      '<div class="pop__sub">podklad</div>' +
      '<div class="mg__grid">' +
        "<label>mapa " + sel("mgBase", o.base, [["ortofoto", "ortofotomapa (ČÚZK / ZBGIS)"], ["mapa", "základná mapa (ZTM / ZBGIS)"], ["osm", "OpenStreetMap"], ["none", "bez mapy"]]) + "</label>" +
        "<label>krajina " + sel("mgLand", o.country, [["auto", "podľa polohy"], ["CZ", "Česko — ČÚZK"], ["SK", "Slovensko — GKÚ"]]) + "</label>" +
        "<label>kataster " + sel("mgKn", o.kataster, [["off", "bez katastra"], ["vector", "parcely (RÚIAN / ÚGKK)"]]) + "</label>" +
        (o.kataster === "vector" ? '<label>farby katastra <span class="mg__colors">' +
          '<input type="color" id="mgKnLine" value="' + o.knLine + '" title="čiary parciel">' +
          '<input type="color" id="mgKnText" value="' + o.knText + '" title="čísla parciel">' +
          '<input type="color" id="mgKnHalo" value="' + o.knHalo + '" title="obrys čísel">' +
          '<span class="mg__sample" style="color:' + o.knText + ";text-shadow:0 0 2px " + o.knHalo + ",0 0 2px " + o.knHalo +
            ";border-bottom:2px solid " + o.knLine + '">2486/5</span>' +
          '<button class="linkbtn" id="mgKnReset">pôvodné</button></span></label>' : "") +
        "<label>budovy " + sel("mgBld", o.buildings, [["off", "bez budov"], ["on", "3D budovy (RÚIAN / ZBGIS)"]]) + "</label>" +
        "<label>terén " + sel("mgTer", o.terrain, [["dem", "DMR 5G / DMR 5.0 (ČÚZK / ÚGKK)"], ["world", "Terrarium (~30 m)"], ["flat", "rovina pod modelom"]]) + "</label>" +
        "<label>tvar " + sel("mgShape", o.shape, [["corridor", "pás okolo trasy / modelov"], ["box", "celý obdĺžnik"]]) + "</label>" +
        "<label>oblasť " + sel("mgMargin", o.margin, [[100, "±100 m okolo modelov"], [250, "±250 m"], [500, "±500 m"], [1000, "±1 km"], [2000, "±2 km"]]) + "</label>" +
        '<label>priehľadnosť <input id="mgOp" type="range" min="0.2" max="1" step="0.05" value="' + o.opacity + '"></label>' +
      "</div>" +
      '<div class="mg__row"><button class="btn btn--sm" id="mgGo"' + (g.busy || !gr ? " disabled" : "") + ">" +
        (g.busy ? "načítava sa…" : g.mesh ? "obnoviť terén" : "načítať terén a mapu") + "</button>" +
        (g.mesh ? '<label class="radio radio--flat"><input type="checkbox" id="mgShow"' + (g.mesh.visible ? " checked" : "") + '><span>zobraziť</span></label>' +
                  (g.knv ? '<label class="radio radio--flat"><input type="checkbox" id="mgShowK"' + (g.knv.visible ? " checked" : "") + '><span>kataster</span></label>' : "") +
                  (g.bld ? '<label class="radio radio--flat"><input type="checkbox" id="mgShowB"' + (g.bld.visible ? " checked" : "") + '><span>budovy</span></label>' : "") +
                  '<button class="linkbtn" id="mgDel">odstrániť</button>' : "") + "</div>" +
      '<div class="mg__status" id="mdGeoStatus">' + esc(g.status) + "</div>" +
      '<div class="mg__attr" id="mdGeoAttr">' + esc(g.attr) + "</div>" +
      kuPanel(gr, sel);
    $("mdGeoBtn").classList.toggle("is-on", !!(g.mesh && g.mesh.visible));
  }

  // LandXML sa po zmene polohy preloží — scéna a zoznamy sa musia obnoviť
  function relocated() {
    if (!syncLandXml()) return;
    clearMeas3D();
    applyMaterials(); rebuildIndices(); renderLeft(); renderAlSelect(); renderChips();
  }

  function wireGeo() {
    var body = $("mdGeoBody");
    body.addEventListener("click", function (e) {
      var id = e.target.id;
      if (id === "mgGo") buildTerrain();
      else if (id === "mgKnReset") { Object.assign(st.geo.opt, PARC_COLORS); parcelColors(true); renderGeo(); }
      else if (id === "mgKu") kuRun();
      else if (id === "mgKuCopy") kuCopy();
      else if (id === "mgKuCsv") kuCsv();
      else if (id === "mgDel") { removeTerrain(); setGeoStatus("", ""); renderGeo(); }
      else if (id === "mgAuto") { st.geo.manual = false; detectGeoref(); relocated(); renderGeo(); }
      else if (id === "mgApply") {
        var r = (+$("mgR").value || 0) * Math.PI / 180;
        st.geo.georef = G.makeGeoref({ crs: $("mgCrs").value, e0: +$("mgE").value, n0: +$("mgN").value, h0: +$("mgH").value,
          ax: Math.cos(r), ay: Math.sin(r), source: "manual" });
        st.geo.manual = true;
        relocated();
        setGeoStatus("Poloha nastavená — načítajte terén.");
        renderGeo();
      }
    });
    body.addEventListener("change", function (e) {
      var o = st.geo.opt, id = e.target.id;
      if (id === "mgBase") o.base = e.target.value;
      else if (id === "mgLand") o.country = e.target.value;
      else if (id === "mgTer") o.terrain = e.target.value;
      else if (id === "mgBld") o.buildings = e.target.value;
      else if (id === "mgKn") { o.kataster = e.target.value; renderGeo(); }
      else if (id === "mgKuAl") st.geo.kuAl = +e.target.value;
      else if (id === "mgMargin") o.margin = +e.target.value;
      else if (id === "mgShape") o.shape = e.target.value;
      else if (id === "mgShow") {
        st.geo.mesh.visible = e.target.checked;
        if (st.geo.bld) st.geo.bld.visible = e.target.checked;
        if (st.geo.knv) { st.geo.knv.visible = e.target.checked; parcelLabels(); }
        scheduleLod();
        st.sec.prof = null; refreshSection(); renderGeo(); requestRender();
      }
      else if (id === "mgShowB") { st.geo.bld.visible = e.target.checked; requestRender(); }
      else if (id === "mgShowK") {
        if (st.geo.knv) { st.geo.knv.visible = e.target.checked; parcelLabels(); }
        requestRender();
      }
    });
    body.addEventListener("input", function (e) {
      if (e.target.id === "mgOp") { st.geo.opt.opacity = +e.target.value; applyMaterials(); }
      var ck = { mgKnLine: "knLine", mgKnText: "knText", mgKnHalo: "knHalo" }[e.target.id];
      if (ck) {
        st.geo.opt[ck] = e.target.value; parcelColors(true);
        var smp = body.querySelector(".mg__sample"), o = st.geo.opt;
        if (smp) { smp.style.color = o.knText; smp.style.textShadow = "0 0 2px " + o.knHalo + ",0 0 2px " + o.knHalo; smp.style.borderBottomColor = o.knLine; }
      }
    });
    $("mdGeo").addEventListener("toggle", function () { if (this.open) renderGeo(); });
    document.addEventListener("click", function (e) {
      var d = $("mdGeo");
      if (d.open && !d.contains(e.target)) d.open = false;
    });
  }

  // =========================================================================
  //  Rozhranie
  // =========================================================================
  var UPLOAD_ICON = '<svg class="drop__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 16V4m0 0L7 9m5-5l5 5"/><path d="M4 17v2a1 1 0 001 1h14a1 1 0 001-1v-2"/></svg>';

  function renderDrop(err) {
    $("mdHead").hidden = false;      // úvodný popis nástroja
    $("mdPanel").hidden = false;
    $("mdPanel").classList.toggle("is-error", !!err);
    $("mdTitle").textContent = err ? "súbor sa nepodarilo načítať" : "nahrajte jeden alebo viac IFC";
    $("mdBody").innerHTML =
      (err ? '<div class="note note--bad" style="margin-bottom:12px"><span class="note__i">✕</span><span>' + esc(err) + "</span></div>" : "") +
      '<div class="drop drop--tall" id="mdDrop">' + UPLOAD_ICON +
        '<div class="drop__main">presuňte sem .ifc alebo LandXML — aj viac naraz</div>' +
        '<div class="drop__hint">alebo kliknite pre výber · modely sa zobrazia spolu na koordináciu · ' +
          'z LandXML sa načítajú trasy, povrchy TIN a priečne rezy (teleso koridoru)</div>' +
      "</div>";
    var dz = $("mdDrop");
    dz.addEventListener("click", function () { $("fileM").click(); });
    wireDrop(dz);
  }
  function wireDrop(el) {
    el.addEventListener("dragover", function (e) { e.preventDefault(); el.classList.add("is-over"); });
    el.addEventListener("dragleave", function () { el.classList.remove("is-over"); });
    el.addEventListener("drop", function (e) {
      e.preventDefault(); el.classList.remove("is-over");
      if (e.dataTransfer.files && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
    });
  }

  function busy(text) {
    var b = $("mdBusy");
    if (!text) { b.hidden = true; return; }
    b.hidden = false;
    b.querySelector(".md__busyT").textContent = text;
  }

  /* list — súbory od používateľa; opt.session — spoločný model z iného nástroja
     (môže mať aj príponu .stp, preto sa nefiltruje podľa prípony). */
  function addFiles(list, opt) {
    var fromSess = !!(opt && opt.session);
    var files = Array.prototype.slice.call(list).filter(function (f) { return fromSess || /\.ifc$/i.test(f.name) || isLandXml(f); });
    if (!files.length) { if (!st.models.length) renderDrop("Vyberte súbory .ifc alebo LandXML (.xml)."); return; }
    if (st.busy) return;
    st.busy = true;
    var added = [];
    var first = !st.models.length;
    if (first) {
      $("mdBody").innerHTML = '<div class="drop drop--busy drop--tall"><div class="spinner"></div>' +
        '<div class="drop__main">načítava sa prehliadač…</div><div class="drop__hint">three.js + web-ifc (WebAssembly), prvýkrát niekoľko sekúnd</div></div>';
    }
    loadLibs().then(function () {
      $("mdHead").hidden = true;     // po načítaní je popis zbytočný, scéna dostane viac miesta
      $("mdPanel").hidden = true;
      $("mdApp").hidden = false;
      initScene();
      resize();
      var errs = [], i = 0;
      function nextFile() {
        if (i >= files.length) return Promise.resolve();
        var f = files[i++];
        busy("načítava sa " + f.name + (files.length > 1 ? " (" + i + "/" + files.length + ")" : "") + "…");
        return new Promise(function (r) { setTimeout(r, 30); }).then(function () {
          return loadModel(f, function (t) { busy(f.name + " — " + t); });
        }).then(function (m) {
          st.models.push(m);
          added.push(m);
        }, function (e) {
          errs.push(f.name + ": " + (e && e.message ? e.message : String(e)));
        }).then(nextFile);
      }
      return nextFile().then(function () {
        busy(null);
        if (!st.models.length) {
          $("mdApp").hidden = true;
          renderDrop(errs.join(" · ") || "Súbor neobsahuje zobraziteľnú geometriu.");
          return;
        }
        $("mdErr").hidden = !errs.length;
        $("mdErr").innerHTML = errs.length ? '<span class="note__i">✕</span><span>' + esc(errs.join(" · ")) + "</span>" : "";
        // georeferencovanie pred umiestnením kamery — LandXML sa podľa neho môže preložiť
        detectGeoref();
        syncLandXml();
        rebuildIndices();
        applyMaterials();
        if (first) focusBox(visibleBox(), new Lib.T.Vector3(1, 0.8, 1));
        renderGeo();
        renderAll();
        // prvá trasa → hneď pripraviť rezy
        if (!st.sec.al) {
          for (var k = 0; k < st.models.length; k++) if (st.models[k].alignments.length) { openSection(st.models[k], st.models[k].alignments[0]); break; }
        }
        shareLoaded(added, fromSess);
      });
    }).catch(function (e) {
      busy(null);
      console.error(e);
      if (!st.models.length) {
        $("mdApp").hidden = true;
        renderDrop("Prehliadač sa nepodarilo spustiť: " + (e && e.message ? e.message : e) + ". Skontrolujte pripojenie na internet (knižnice sa sťahujú z cdn.jsdelivr.net).");
      }
    }).then(function () {
      st.busy = false;
      var next = st.after; st.after = null;
      if (next) next();
    });
  }

  // ---- spoločný model (js/ifc-session.js) ----------------------------------
  function isIfcModel(m) { return !isLandXml(m.file); }
  function sessModel() {
    var S = window.IFCSession;
    return st.sessFile && S ? st.models.filter(function (m) { return S.sameFile(m.file, st.sessFile); })[0] || null : null;
  }

  /* Po načítaní: model zo spoločného zdroja sa len označí. Model od používateľa
     sa stane spoločným, keď ešte žiadny nie je — ďalšie modely pridané ku
     koordinácii spoločný model nemenia. */
  function shareLoaded(added, fromSess) {
    var S = window.IFCSession;
    var ifc = added.filter(isIfcModel);
    if (!S || !ifc.length) return;
    if (fromSess) { st.sessFile = ifc[0].file; return; }
    if (sessModel() && S.same(st.sessFile)) return;
    st.sessFile = ifc[0].file;
    S.offer(ifc[0].file, "model");
  }

  /* Spoločný model nahratý v inom nástroji: nahradí v scéne predošlý spoločný
     model, ostatné modely na koordináciu zostanú. */
  function loadShared(file) {
    var S = window.IFCSession;
    if (st.busy) { st.after = function () { loadShared(file); }; return; }
    var have = st.models.filter(function (m) { return S.sameFile(m.file, file); })[0];
    if (have) { st.sessFile = have.file; return; }
    var old = sessModel();
    st.sessFile = null;
    if (old) removeModel(old, true);
    addFiles([file], { session: true });
  }

  /* quiet — odobratie pri výmene spoločného modelu, bez zásahu do ostatných nástrojov */
  function removeModel(m, quiet) {
    var i = st.models.indexOf(m); if (i < 0) return;
    var S = window.IFCSession;
    var wasShared = !quiet && S && st.sessFile && S.sameFile(m.file, st.sessFile) && S.same(m.file);
    if (st.sel && st.sel.m === m) select(null);
    if (st.sec.al && st.sec.al.m === m) closeSection();
    clearMeas3D();
    three.scene.remove(m.group);
    m.group.traverse(function (o) {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
      if (o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
    });
    if (m.modelID != null) try { api.CloseModel(m.modelID); } catch (e) { /* už zatvorený */ }
    st.models.splice(i, 1);
    Array.from(st.hidden).forEach(function (k) { if (k.indexOf(m.uid + ":") === 0) st.hidden.delete(k); });
    if (wasShared) {
      // spoločným sa stane ďalší model IFC v scéne; keď žiadny nie je, model sa zatvorí všade
      var next = st.models.filter(isIfcModel)[0];
      st.sessFile = next ? next.file : null;
      if (next) S.offer(next.file, "model");
      else if (!st.models.length && S.close()) return;   // zatvorenie zavolá aj ModelTool.reset
    }
    if (!st.models.length) { window.ModelTool.reset(); return; }
    detectGeoref();
    if (syncLandXml()) applyMaterials();
    renderGeo();
    rebuildIndices();
    renderAll();
  }

  function renderAll() {
    renderChips();
    renderLeft();
    renderSide();
    renderAlSelect();
    syncBar();
    syncToolbar();
  }

  function renderChips() {
    var nEl = 0, nAl = 0, schemas = {};
    st.models.forEach(function (m) { nEl += m.products.size; nAl += m.alignments.length; schemas[m.schema] = 1; });
    var maps = st.models.filter(function (m) { return m.map; });
    var ifcs = st.models.filter(function (m) { return !m.lx; });
    var mismatch = false;
    for (var i = 1; i < maps.length; i++) {
      var a = maps[0].map, b = maps[i].map;
      if (Math.abs(a.e - b.e) > 1e-3 || Math.abs(a.n - b.n) > 1e-3 || Math.abs(a.h - b.h) > 1e-3 ||
          Math.abs(Math.atan2(a.ay, a.ax) - Math.atan2(b.ay, b.ax)) > 1e-7) mismatch = true;
    }
    var html = '<span class="m">modely <b>' + st.models.length + "</b></span>" +
      '<span class="m">prvky s geometriou <b>' + nEl.toLocaleString("sk-SK") + "</b></span>" +
      '<span class="m">schéma <b>' + esc(Object.keys(schemas).join(", ")) + "</b></span>" +
      '<span class="m">trasy <b>' + nAl + "</b></span>";
    if (mismatch) html += '<span class="m is-warn">modely majú rozdielne georeferencovanie (IfcMapConversion) — nemusia na seba sedieť</span>';
    else if (ifcs.length > 1 && maps.length && maps.length < ifcs.length) html += '<span class="m is-warn">georeferencovanie má len časť modelov</span>';
    st.models.forEach(function (m) { if (m.lxWarn) html += '<span class="m is-warn">' + esc(m.lxWarn) + "</span>"; });
    $("mdChips").innerHTML = html;
  }

  function renderLeft() {
    var html = '<div class="ml__sec">modely <button class="linkbtn" id="mdAdd2">+ pridať</button></div>';
    st.models.forEach(function (m) {
      var cls = Array.from(m.classes.entries()).sort(function (a, b) { return b[1].n - a[1].n || a[0].localeCompare(b[0]); });
      html += '<div class="mdm' + (m.visible ? "" : " is-off") + '" data-m="' + m.uid + '">' +
        '<div class="mdm__h">' +
          '<input type="checkbox" class="mdm__vis" title="zobraziť / skryť model"' + (m.visible ? " checked" : "") + ">" +
          '<label class="mdm__sw mdm__pick" style="background:' + m.color + '" title="Zmeniť farbu modelu (zobrazenie podľa modelu)">' +
            '<input type="color" class="mdm__col" value="' + m.color.toLowerCase() + '"></label>' +
          '<span class="mdm__n" title="' + esc(m.name) + '">' + esc(m.name) + "</span>" +
          '<button class="mdm__x" title="zavrieť model" data-rm="1">×</button>' +
        "</div>" +
        '<div class="mdm__meta">' + esc(m.schema) + " · " +
          (m.lx ? lxSummary(m) +
                  (m.lxCode ? " · " + esc(m.lxCode) : "") +
                  (lxNotes(m).length ? ' <span class="mdm__warn" title="' + esc(lxNotes(m).join("\n")) + '">⚠ ' +
                    lxNotes(m).length + "</span>" : "")
                : m.products.size.toLocaleString("sk-SK") + " prvkov") +
          (m.map ? " · E " + fmt(m.map.e, 1) + " N " + fmt(m.map.n, 1) : "") + "</div>" +
        (m.lx ? "" : '<details class="mdm__cls mdm__tree"' + (m.treeShown ? " open" : "") + '><summary>štruktúra</summary>' +
          '<div class="mdm__list tn__body">' + (m.treeShown ? treeHTML(m) : "") + "</div></details>") +
        '<details class="mdm__cls mdm__clsl"' + (m.clsOpen ? " open" : "") + '><summary>triedy (' + cls.length + ')' +
          (st.colorMode === "class" && Object.keys(st.clsColors).length ? ' <button class="linkbtn mdm__creset" title="Vrátiť predvolené farby tried">pôvodné farby</button>' : "") +
          '</summary><div class="mdm__list">' +
          cls.map(function (c) {
            return '<label class="tf"><input type="checkbox" class="mdm__c" data-c="' + esc(c[0]) + '"' + (c[1].visible ? " checked" : "") + ">" +
              (st.colorMode === "class" ? '<span class="mdm__sw mdm__pick" style="background:' + classColor(c[0]) + '" title="Zmeniť farbu triedy">' +
                '<input type="color" class="mdm__ccol" data-c="' + esc(c[0]) + '" value="' + classColor(c[0]).toLowerCase() + '"></span>' : "") +
              '<span class="tf__n">' + esc(prettyCls(c[0])) + '</span><span class="tf__c">' + c[1].n.toLocaleString("sk-SK") + "</span></label>";
          }).join("") +
        "</div></details>";
      if (m.alignments.length) {
        html += '<div class="mdm__als">' + m.alignments.map(function (a, i) {
          var on = st.sec.al && st.sec.al.a === a;
          return '<div class="al' + (on ? " is-on" : "") + '" data-al="' + i + '">' +
            '<input type="checkbox" class="al__vis" title="zobraziť os"' + (a.visible ? " checked" : "") + ">" +
            '<span class="al__n">' + esc(a.name || "trasa " + (i + 1)) + "</span>" +
            '<button class="al__go" title="priečne rezy po trase">' + (on ? "rezy ✓" : "rezy") + "</button>" +
            '<div class="al__m">km ' + AL.formatStation(a.startStation, 1) + " – " + AL.formatStation(a.endStation, 1) +
              " · " + fmt(a.length, 1) + " m" + (a.hasVertical ? "" : " · bez nivelety") +
              (speedRange(a) ? " · " + esc(speedRange(a)) : "") + "</div>" +
          "</div>";
        }).join("") + "</div>";
      }
      html += "</div>";
    });
    $("mdLeft").innerHTML = html;
    Array.prototype.forEach.call($("mdLeft").querySelectorAll("input[data-mix]"), function (cb) { cb.indeterminate = true; });
  }

  // ---- strom priestorovej štruktúry IFC ------------------------------------
  /* IfcProject → IfcSite → IfcBuilding → IfcBuildingStorey → prvky. Skladá sa
     z IfcRelAggregates / IfcRelNests (rozklad) a IfcRelContainedInSpatialStructure
     (prvky v priestore; v strome zoskupené podľa triedy). Zostaví sa až pri
     prvom rozbalení — pri veľkých modeloch to chvíľu trvá. Uzly sa kľúčujú
     reťazcom: "e123" = entita #123, "g123|IFCWALL" = skupina prvkov triedy
     v kontajneri #123, "u" = prvky mimo štruktúry. */
  var TREE_LIM = 200;   // koľko detí uzla sa vykreslí naraz

  function buildTree(m) {
    if (m.tree) return m.tree;
    var R = reader(m.modelID);
    var t = { roots: [], kids: new Map(), parent: new Map(), cls: new Map(), names: new Map(), desc: new Map() };
    m.tree = t;
    m.treeOpen = m.treeOpen || new Set();
    m.treeLim = new Map();
    function ref(x) { return x && x.value != null ? x.value : null; }
    function refs(x) { return (Array.isArray(x) ? x : []).map(ref).filter(function (i) { return i != null; }); }
    function kidsOf(k) {
      var o = t.kids.get(k);
      if (!o) { o = []; t.kids.set(k, o); }
      return o;
    }
    function clsOf(id) {
      var c = t.cls.get(id);
      if (c === undefined) {
        try { c = typeName(api.GetLineType(m.modelID, id)); } catch (e) { c = ""; }
        t.cls.set(id, c);
      }
      return c;
    }
    function link(pk, ck) {
      if (t.parent.has(ck) || pk === ck) return;
      t.parent.set(ck, pk);
      kidsOf(pk).push(ck);
    }
    // rozklad: celok → časti
    ["IFCRELAGGREGATES", "IFCRELNESTS"].forEach(function (rt) {
      R.ids(rt).forEach(function (rid) {
        var r = R.line(rid); if (!r) return;
        var p = ref(r.RelatingObject); if (p == null) return;
        refs(r.RelatedObjects).forEach(function (c) { link("e" + p, "e" + c); });
      });
    });
    // prvky v priestore — skupiny podľa triedy
    R.ids("IFCRELCONTAINEDINSPATIALSTRUCTURE").forEach(function (rid) {
      var r = R.line(rid); if (!r) return;
      var p = ref(r.RelatingStructure); if (p == null) return;
      refs(r.RelatedElements).forEach(function (c) {
        if (t.parent.has("e" + c)) return;
        var gk = "g" + p + "|" + clsOf(c);
        link("e" + p, gk);
        link(gk, "e" + c);
      });
    });
    // poradie detí: najprv priestorové časti a rozklad, potom skupiny podľa triedy
    t.kids.forEach(function (arr, k) {
      if (k.charAt(0) !== "e") return;
      var e = arr.filter(function (x) { return x.charAt(0) === "e"; });
      var g = arr.filter(function (x) { return x.charAt(0) === "g"; })
        .sort(function (a, b) { return a.slice(a.indexOf("|") + 1).localeCompare(b.slice(b.indexOf("|") + 1)); });
      t.kids.set(k, e.concat(g));
    });
    var proj = R.ids("IFCPROJECT");
    proj.forEach(function (id) { t.roots.push("e" + id); });
    // ďalšie korene (rozklad bez väzby na projekt) a prvky s geometriou mimo štruktúry
    t.kids.forEach(function (arr, k) {
      if (k.charAt(0) === "e" && !t.parent.has(k) && t.roots.indexOf(k) < 0) t.roots.push(k);
    });
    var loose = [];
    m.products.forEach(function (p) { if (!t.parent.has("e" + p.id) && t.roots.indexOf("e" + p.id) < 0) loose.push("e" + p.id); });
    if (loose.length) { t.kids.set("u", []); loose.forEach(function (k) { link("u", k); }); t.roots.push("u"); }
    return t;
  }

  function treeId(k) { return k.charAt(0) === "e" ? +k.slice(1) : null; }

  function treeName(m, id) {
    var t = m.tree, n = t.names.get(id);
    if (n !== undefined) return n;
    var l = null;
    try { l = api.GetLine(m.modelID, id, false); } catch (e) { l = null; }
    var nm = l && l.Name ? String(v(l.Name) || "") : "";
    var ln = l && l.LongName ? String(v(l.LongName) || "") : "";
    n = nm && ln && ln !== nm ? nm + " – " + ln : nm || ln;
    t.names.set(id, n);
    return n;
  }

  /* Prvky s geometriou v podstrome uzla (id), uložené pre ďalšie použitie. */
  function treeDesc(m, k) {
    var t = m.tree, d = t.desc.get(k);
    if (d) return d;
    d = [];
    var stack = [k];
    while (stack.length) {
      var x = stack.pop(), id = treeId(x);
      if (id != null && m.products.has(id)) d.push(id);
      var ks = t.kids.get(x);
      if (ks) for (var i = 0; i < ks.length; i++) stack.push(ks[i]);
    }
    t.desc.set(k, d);
    return d;
  }

  /* Stav zaškrtávača: 1 = všetko vidno, 0 = všetko skryté, 0.5 = časť. */
  function treeVis(m, k) {
    var d = treeDesc(m, k), h = 0;
    if (!d.length) return 1;
    for (var i = 0; i < d.length; i++) if (st.hidden.has(key(m, d[i]))) h++;
    return h === 0 ? 1 : h === d.length ? 0 : 0.5;
  }

  function treeRowHTML(m, k, depth) {
    var t = m.tree, ks = t.kids.get(k) || [], open = t && m.treeOpen.has(k);
    var id = treeId(k), label, sub = "", title;
    if (k === "u") { label = "mimo priestorovej štruktúry"; title = label; }
    else if (k.charAt(0) === "g") {
      label = prettyCls(k.slice(k.indexOf("|") + 1)); title = label;
    } else {
      var c = prettyCls(t.cls.has(id) ? t.cls.get(id) : (function () { try { return typeName(api.GetLineType(m.modelID, id)); } catch (e) { return ""; } })());
      var nm = treeName(m, id);
      label = nm || c; sub = nm ? c : "#" + id;
      title = c + (nm ? " · " + nm : "") + " · #" + id;
    }
    var n = treeDesc(m, k).length, vis = treeVis(m, k);
    var isSel = st.sel && st.sel.m === m && id != null && st.sel.id === id;
    var h = '<div class="tn" data-k="' + k + '">' +
      '<div class="tn__r' + (isSel ? " is-sel" : "") + (vis === 0 ? " is-off" : "") + '" style="padding-left:' + (depth * 12) + 'px" title="' + esc(title) + '">' +
        (ks.length ? '<button class="tn__t" aria-label="rozbaliť">' + (open ? "▾" : "▸") + "</button>" : '<span class="tn__t"></span>') +
        (n ? '<input type="checkbox" class="tn__v" title="zobraziť / skryť"' + (vis === 1 ? " checked" : "") + (vis === 0.5 ? " data-mix" : "") + ">" : '<span class="tn__v"></span>') +
        '<span class="tn__n">' + esc(label) + (sub ? ' <span class="tn__s">' + esc(sub) + "</span>" : "") + "</span>" +
        (ks.length ? '<span class="tn__c">' + (k.charAt(0) === "g" ? ks.length : n || ks.length).toLocaleString("sk-SK") + "</span>" : "") +
      "</div>";
    if (open && ks.length) {
      var lim = m.treeLim.get(k) || TREE_LIM;
      h += '<div class="tn__k">' + ks.slice(0, lim).map(function (c) { return treeRowHTML(m, c, depth + 1); }).join("");
      if (ks.length > lim) h += '<button class="tn__more" style="margin-left:' + ((depth + 1) * 12 + 16) + 'px">zobraziť ďalšie (' +
        (ks.length - lim).toLocaleString("sk-SK") + ")</button>";
      h += "</div>";
    }
    return h + "</div>";
  }

  function treeHTML(m) {
    if (!m.tree) return '<div class="tn__empty">načítava sa…</div>';
    if (!m.tree.roots.length) return '<div class="tn__empty">model nemá priestorovú štruktúru</div>';
    return m.tree.roots.map(function (k) { return treeRowHTML(m, k, 0); }).join("");
  }

  function treeBox(m) { return document.querySelector('.mdm[data-m="' + m.uid + '"] .tn__body'); }

  function renderTree(m) {
    var el = treeBox(m); if (!el) return;
    var sc = el.scrollTop;
    el.innerHTML = treeHTML(m);
    Array.prototype.forEach.call(el.querySelectorAll("input[data-mix]"), function (cb) { cb.indeterminate = true; });
    el.scrollTop = sc;
  }

  function openTree(m) {
    m.treeShown = true;
    if (m.tree) { renderTree(m); return; }
    renderTree(m);
    setTimeout(function () {
      buildTree(m);
      // projekt a jeho prvá úroveň rozbalené hneď, aby bolo vidieť stavbu
      m.tree.roots.forEach(function (k) {
        if (k === "u") return;
        m.treeOpen.add(k);
        (m.tree.kids.get(k) || []).forEach(function (c) {
          m.treeOpen.add(c);
          (m.tree.kids.get(c) || []).forEach(function (cc) { if (cc.charAt(0) === "e") m.treeOpen.add(cc); });
        });
      });
      renderTree(m);
      treeReveal();
    }, 20);
  }

  /* Po zmene viditeľnosti inde (skryť, zobraziť všetko) — len zaškrtávače. */
  function treeSyncChecks() {
    st.models.forEach(function (m) {
      if (!m.tree || !m.treeShown) return;
      var el = treeBox(m); if (!el) return;
      Array.prototype.forEach.call(el.querySelectorAll(".tn"), function (n) {
        var cb = n.firstChild.querySelector("input.tn__v"); if (!cb) return;
        var vis = treeVis(m, n.getAttribute("data-k"));
        cb.checked = vis === 1; cb.indeterminate = vis === 0.5;
        n.firstChild.classList.toggle("is-off", vis === 0);
      });
    });
  }

  /* Označený prvok sa v strome rozbalí, zvýrazní a posunie do pohľadu. */
  function treeReveal() {
    st.models.forEach(function (m) {
      var el = m.tree && m.treeShown ? treeBox(m) : null; if (!el) return;
      Array.prototype.forEach.call(el.querySelectorAll(".tn__r.is-sel"), function (r) { r.classList.remove("is-sel"); });
      if (!st.sel || st.sel.m !== m) return;
      var k = "e" + st.sel.id, row = el.querySelector('.tn[data-k="' + k + '"] > .tn__r');
      if (!row) {
        if (!m.tree.parent.has(k) && m.tree.roots.indexOf(k) < 0) return;
        for (var c = k, p = m.tree.parent.get(c); p; c = p, p = m.tree.parent.get(p)) {
          m.treeOpen.add(p);
          var ks = m.tree.kids.get(p), i = ks.indexOf(c);
          if (i >= (m.treeLim.get(p) || TREE_LIM)) m.treeLim.set(p, Math.ceil((i + 1) / TREE_LIM) * TREE_LIM);
        }
        renderTree(m);
        row = el.querySelector('.tn[data-k="' + k + '"] > .tn__r');
        if (!row) return;
      }
      row.classList.add("is-sel");
      var top = row.offsetTop;   // .tn__body je position:relative
      if (top < el.scrollTop || top + row.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = top - el.clientHeight / 3;
    });
  }

  function treeClick(m, e) {
    var n = e.target.closest(".tn");
    if (e.target.closest(".tn__more")) {
      var pk = n.getAttribute("data-k");
      m.treeLim.set(pk, (m.treeLim.get(pk) || TREE_LIM) + TREE_LIM * 5);
      renderTree(m); return;
    }
    if (!n || e.target.classList.contains("tn__v")) return;
    var k = n.getAttribute("data-k"), id = treeId(k), ks = m.tree.kids.get(k);
    if (e.target.closest(".tn__t") || id == null) {
      if (ks && ks.length) { if (m.treeOpen.has(k)) m.treeOpen.delete(k); else m.treeOpen.add(k); renderTree(m); }
      return;
    }
    if (e.detail === 2) { treeFocus(m, k); return; }
    select(m, id);
  }

  /* Priblíženie na uzol — na celý jeho podstrom. */
  function treeFocus(m, k) {
    var T = Lib.T, box = new T.Box3();
    treeDesc(m, k).forEach(function (id) {
      var p = m.products.get(id); if (p && productShown(m, p)) box.union(boxOfProduct(m, p));
    });
    if (!box.isEmpty()) focusBox(box);
  }

  function treeToggleVis(m, k, on) {
    treeDesc(m, k).forEach(function (id) {
      var K = key(m, id);
      if (on) st.hidden.delete(K); else st.hidden.add(K);
    });
    if (!on && st.sel && st.sel.m === m && st.hidden.has(key(m, st.sel.id))) select(null);
    rebuildIndices(); syncToolbar();
  }

  function renderAlSelect() {
    var opts = [];
    st.models.forEach(function (m) {
      m.alignments.forEach(function (a, i) {
        opts.push('<option value="' + a.key + '">' + esc((a.name || "trasa " + (i + 1)) + (st.models.length > 1 ? " — " + m.name : "")) + "</option>");
      });
    });
    $("secAl").innerHTML = opts.join("");
    if (st.sec.al) $("secAl").value = st.sec.al.a.key;
  }

  function findAlignment(k) {
    for (var i = 0; i < st.models.length; i++) {
      var m = st.models[i];
      for (var j = 0; j < m.alignments.length; j++) if (m.alignments[j].key === k) return { m: m, a: m.alignments[j] };
    }
    return null;
  }

  // ---- bočný panel s vlastnosťami ----------------------------------------
  var sideSeq = 0;
  function v(x) {
    if (x == null) return null;
    if (typeof x !== "object") return x;
    if (x.value !== undefined) return x.value;
    if (x._representationValue !== undefined) return x._representationValue;
    return null;
  }
  function valStr(x) {
    var r = v(x);
    if (r == null) return "—";
    if (typeof r === "number") return Math.abs(r) >= 1e6 || (Math.abs(r) < 1e-3 && r !== 0) ? r.toExponential(4) : String(+r.toFixed(6));
    if (r === "T" || r === true) return "áno";
    if (r === "F" || r === false) return "nie";
    return String(r);
  }

  /* Odkaz na neoficiálny český preklad (ifc.ardit.cz) — rovnako ako v prehliadači
     kódu: len pri schéme IFC4X3_ADD2 a len pre heslá, ktoré tam sú. */
  function czLink(name, schema, cls) {
    var d = window.IFCDocsCZ && name ? window.IFCDocsCZ.find(name, schema) : null;
    if (!d) return "";
    return '<a class="czlink' + (cls ? " " + cls : "") + '" href="' + esc(d.url) +
      '" target="_blank" rel="noopener noreferrer" title="Otvoriť český preklad na ifc.ardit.cz · ' + esc(d.name) + '">' +
      'CZ<span class="doclink__x" aria-hidden="true">↗</span></a>';
  }

  // ---- materiál a klasifikácia (js/ifc-assoc.js) --------------------------
  function assocVal(x) {
    if (x == null) return null;
    if (Array.isArray(x)) return x.map(assocVal);
    if (typeof x === "object") {
      if (x.type === 5 && typeof x.value === "number") return x.value;     // odkaz #ID
      return x.value !== undefined ? assocVal(x.value) : null;
    }
    return x;
  }
  function assocGetter(m) {
    return function (id) {
      var l = null;
      try { l = api.GetLine(m.modelID, id, false); } catch (e) { l = null; }
      if (!l) return null;
      var t = typeName(l.type);
      return { type: t, a: function (n) {
        var x = l[n];
        if (x === undefined && n === "Identification") x = l.ItemReference;   // IFC2x3
        return assocVal(x);
      } };
    };
  }
  /* Index: #ID objektu → väzby materiálu, klasifikácie a typu, ktoré ho uvádzajú. */
  function assocIndex(m) {
    if (m.assocIdx) return m.assocIdx;
    var R = reader(m.modelID), ix = new Map();
    window.IFCAssoc.REL_TYPES.forEach(function (t) {
      R.ids(t).forEach(function (rid) {
        var r = R.line(rid), objs = r && r.RelatedObjects;
        (Array.isArray(objs) ? objs : []).forEach(function (o) {
          var oid = o && o.value; if (oid == null) return;
          (ix.get(oid) || ix.set(oid, []).get(oid)).push(rid);
        });
      });
    });
    return (m.assocIdx = ix);
  }
  function assocOf(m, id) {
    var A = window.IFCAssoc; if (!A || m.lx) return null;
    var get = assocGetter(m), ix = assocIndex(m);
    var res = A.describe(get, ix.get(id) || [], id);
    if (res.typeId != null) {
      var tr = A.describe(get, ix.get(res.typeId) || [], res.typeId);
      tr.materials.forEach(function (x) { x.fromType = res.typeId; res.materials.push(x); });
      tr.classes.forEach(function (x) { x.fromType = res.typeId; res.classes.push(x); });
    }
    return res;
  }
  function assocHTML(m, as) {
    var tn = function (t) { return t.replace(/^IFC/, "Ifc"); };
    var tag = function (x) { return x.fromType != null ? '<span class="pset__t" title="Priradené typovému objektu #' + x.fromType + '">z typu</span>' : ""; };
    var h = "";
    as.materials.forEach(function (mt) {
      var rows = mt.rows.map(function (r) {
        return '<div class="pr"><span class="pr__n">' + esc(r.name) +
          (r.layer && r.layer !== r.name ? ' <span class="pr__s">' + esc(r.layer) + "</span>" : "") + "</span>" +
          '<span class="pr__v">' + esc(r.value || "") + "</span></div>";
      }).join("");
      var note = [];
      if (mt.via) note.push("cez " + tn(mt.via.type));
      if (mt.note) note.push(mt.note);
      h += '<div class="pset"><div class="pset__h">' + esc(mt.name || tn(mt.type)) +
        '<span class="pset__id">' + esc(tn(mt.type)) + "</span>" + czLink(mt.type, m.schema, "pset__cz") + tag(mt) + "</div>" +
        rows + (note.length ? '<div class="pr pr--note">' + esc(note.join(" · ")) + "</div>" : "") + "</div>";
    });
    as.classes.forEach(function (c) {
      var rows = c.path.map(function (p) {
        return '<div class="pr pr--path"><span class="pr__n">' + esc(p.code || "—") + '</span><span class="pr__v">' + esc(p.name) + "</span></div>";
      }).join("");
      if (c.type !== "IFCCLASSIFICATION") rows += '<div class="pr"><span class="pr__n">' + esc(c.code || "(bez kódu)") +
        '</span><span class="pr__v">' + esc(c.name) + "</span></div>";
      h += '<div class="pset pset--cls"><div class="pset__h">' + esc(c.system || "(systém neuvedený)") +
        (c.edition ? '<span class="pset__id">' + esc(c.edition) + "</span>" : "") +
        '<span class="pset__t">klasifikácia</span>' + tag(c) + "</div>" + rows + "</div>";
    });
    return h;
  }

  function renderSide() {
    var el = $("mdSide"), seq = ++sideSeq;
    syncToolbar();      // bodka na tlačidle „vlastnosti“, keď je panel skrytý
    if (st.parc) { renderParcelSide(el, st.parc, seq); return; }
    if (!st.sel) {
      el.innerHTML = '<div class="dt--empty"><p><b>Kliknite na prvok</b> v 3D pohľade alebo v reze — zobrazia sa jeho atribúty a vlastnosti.</p>' +
        "<p>Ovládanie: ľavé tlačidlo otáča, pravé posúva, koliesko približuje. Dvojklik nastaví stred otáčania.</p>" +
        "<p>Viac súborov sa zobrazí spolu v súradniciach projektu — vhodné na koordináciu profesií.</p></div>";
      return;
    }
    var m = st.sel.m, id = st.sel.id, line = null;
    if (!m.lx) try { line = api.GetLine(m.modelID, id, false); } catch (e) { line = null; }
    var cls = m.products.get(id) ? m.products.get(id).cls : (line ? typeName(line.type) : "");
    var attrs = [];
    if (line) ["GlobalId", "Name", "Description", "ObjectType", "Tag", "LongName", "PredefinedType"].forEach(function (k) {
      if (line[k] != null && v(line[k]) != null && v(line[k]) !== "") attrs.push([k, valStr(line[k])]);
    });
    var lp = m.lx ? m.products.get(id) : null;
    if (lp) {
      var crs = m.lx.crs;
      attrs = [["Name", lp.name]];
      if (lp.info.desc) attrs.push(["Description", lp.info.desc]);
      if (lp.info.attrs) attrs = attrs.concat(lp.info.attrs);
      attrs.push(["body", lp.info.points.toLocaleString("sk-SK")], ["trojuholníky", lp.info.faces.toLocaleString("sk-SK")]);
      if (m.lxCode || crs) attrs.push(["súradnicový systém", m.lxCode || crs.code]);
      if (crs && crs.name) attrs.push(["systém v hlavičke", (crs.code ? crs.code + " · " : "") + crs.name]);
      attrs.push(["jednotky súboru", m.lx.unit]);
    }
    var selI = selIds(m, id), selK = selI.map(function (i) { return key(m, i); });
    var whole = selI.length > 1 || (selI.length === 1 && selI[0] !== id);
    var doc = window.IFCDocs && IFCDocs.docFor ? IFCDocs.docFor(cls, m.schema) : null;
    var clsHtml = doc ? '<a class="doclink" href="' + esc(doc.url) + '" target="_blank" rel="noopener noreferrer" title="Dokumentácia ' + esc(doc.label) + '">' +
      esc(prettyCls(cls)) + '<span class="doclink__x">↗</span></a>' : esc(prettyCls(cls));
    var html = '<div class="dt__head"><span class="dt__id">#' + id + '</span><span class="dt__type">' + clsHtml + "</span>" + (m.lx ? "" : czLink(cls, m.schema)) + "</div>" +
      '<div class="dt__meta"><span class="mdm__sw" style="background:' + m.color + '"></span><span class="dt__where">' + esc(m.name) + "</span></div>" +
      (whole ? '<div class="dt__whole">obsahuje <b>' + selI.length.toLocaleString("sk-SK") + "</b> " +
        plural(selI.length, "prvok", "prvky", "prvkov") + " s geometriou — akcie platia na všetky</div>" : "") +
      '<div class="md-acts">' +
        (selI.length ? '<button class="minibtn" data-act="focus">priblížiť</button>' +
          '<button class="minibtn" data-act="hide">skryť</button>' +
          '<button class="minibtn" data-act="iso">' + (sameIsolation(selK) ? "zrušiť izoláciu" : "izolovať") + "</button>" : "") +
        (window.ViewerTool && !m.lx ? '<button class="minibtn" data-act="code">v kóde →</button>' : "") +
      "</div>" +
      '<div class="dt__sec">atribúty</div><div class="dt__attrs">' +
      (attrs.length ? attrs.map(function (a) {
        return '<div class="at"><span class="at__n">' + esc(a[0]) + '</span><span class="at__v">' + esc(a[1]) + "</span></div>";
      }).join("") : '<div class="dt__none">bez pomenovaných atribútov</div>') + "</div>" +
      (function () {
        var as = null;
        try { as = assocOf(m, id); } catch (e) { console.warn(e); as = null; }
        if (!as) return "";
        return '<div class="dt__sec">materiál a klasifikácia</div>' +
          (as.materials.length || as.classes.length ? assocHTML(m, as) : '<div class="dt__none">bez priradeného materiálu a klasifikácie</div>');
      })() +
      (m.lx ? "" : '<div class="dt__sec">vlastnosti</div><div id="mdPsets"><div class="dt__none">načítava sa…</div></div>');
    el.innerHTML = html;
    if (m.lx) return;      // LandXML nemá property sety

    Promise.all([
      api.properties.getPropertySets(m.modelID, id, true).catch(function () { return []; }),
      api.properties.getTypeProperties(m.modelID, id, true).catch(function () { return []; })
    ]).then(function (r) {
      if (seq !== sideSeq) return;
      var sets = (r[0] || []).map(function (s) { return { s: s, from: "" }; });
      (r[1] || []).forEach(function (t) {
        (t.HasPropertySets || []).forEach(function (s) { if (s && s.Name) sets.push({ s: s, from: "typ" }); });
      });
      var box = $("mdPsets"); if (!box) return;
      if (!sets.length) { box.innerHTML = '<div class="dt__none">prvok nemá property sety</div>'; return; }
      box.innerHTML = sets.map(function (x) {
        var s = x.s, props = s.HasProperties || s.Quantities || [];
        var rows = props.map(function (p) {
          if (!p) return "";
          var val = p.NominalValue != null ? valStr(p.NominalValue) :
            ["LengthValue", "AreaValue", "VolumeValue", "CountValue", "WeightValue", "TimeValue"].reduce(function (acc, kk) {
              return acc != null ? acc : (p[kk] != null ? valStr(p[kk]) : null);
            }, null);
          if (val == null && p.EnumerationValues) val = (p.EnumerationValues || []).map(valStr).join(", ");
          var en = p.EnumerationReference && typeof p.EnumerationReference === "object" ? valStr(p.EnumerationReference.Name) : null;
          return '<div class="pr"><span class="pr__n">' + esc(valStr(p.Name)) +
            (en && en !== "—" ? czLink(en, m.schema, "pr__cz") : "") + '</span><span class="pr__v">' + esc(val == null ? "—" : val) + "</span></div>";
        }).join("");
        return '<div class="pset"><div class="pset__h">' + esc(valStr(s.Name)) + czLink(valStr(s.Name), m.schema, "pset__cz") +
          (x.from || s.Quantities ? '<span class="pset__t">' + (x.from ? "z typu" : "veličiny") + "</span>" : "") +
          "</div>" + (rows || '<div class="pr"><span class="pr__n dt__none">prázdny</span></div>') + "</div>";
      }).join("");
    });
  }

  function sideAction(act) {
    if (!st.sel) return;
    var m = st.sel.m, id = st.sel.id, ids = selIds(m, id);
    if (act === "focus" && ids.length) {
      var box = boxOfProducts(m, ids.map(function (i) { return m.products.get(i); }).filter(Boolean));
      if (!box.isEmpty()) focusBox(box);
    }
    else if (act === "hide" && ids.length) {
      ids.forEach(function (i) { st.hidden.add(key(m, i)); });
      select(null); rebuildIndices(); syncToolbar();
    }
    else if (act === "iso") isolateIds(m, ids);
    else if (act === "code" && window.ViewerTool) {
      window.ViewerTool.open({ file: m.file, id: id, back: { label: "← späť na 3D model", go: function () {
        if (window.AppBar && AppBar.go) AppBar.go("model"); else location.hash = "#/model";
      } } });
    }
  }

  /* Panel vlastností sa dá skryť — 3D pohľad sa roztiahne (ResizeObserver
     prepočíta plátno). Voľba sa pamätá medzi návštevami. */
  function setSide(open) {
    st.sideOpen = open;
    writePref("md.side", open ? "1" : "0");
    document.querySelector(".md__main").classList.toggle("no-side", !open);
    syncToolbar();
  }

  /* Rez a profil vedľa 3D pohľadu namiesto pod ním — rozloženie rieši CSS
     (#view-model.is-split, len pri otvorenom reze a širokom okne). */
  function setSplit(on) {
    st.split = on;
    writePref("md.split", on ? "1" : "0");
    $("view-model").classList.toggle("is-split", on);
    syncToolbar();
  }

  function syncToolbar() {
    $("mdShowAll").disabled = !st.hidden.size && !st.isolate;
    $("mdShowAll").textContent = "zobraziť všetko" + (st.hidden.size ? " (" + st.hidden.size + " skrytých)" : st.isolate ? " (izolácia)" : "");
    Array.prototype.forEach.call(document.querySelectorAll(".md-colors [data-cm]"), function (b) {
      b.classList.toggle("is-on", b.getAttribute("data-cm") === st.colorMode);
    });
    $("mdSideBtn").classList.toggle("is-on", st.sideOpen);
    $("mdSplitBtn").classList.toggle("is-on", st.split);
    $("mdSideBtn").classList.toggle("has-sel", !st.sideOpen && !!st.sel);
    $("mdGhost").classList.toggle("is-on", st.ghost);
    treeSyncChecks();
  }

  function syncBar() {
    if (!window.AppBar) return;
    var n = st.models.length;
    AppBar.setStatus(n ? (n === 1 ? st.models[0].name : n + " " + plural(n, "model", "modely", "modelov") + " · " +
      st.models.map(function (m) { return m.name; }).join(", ")) : "3D prehliadač a koordinácia");
    AppBar.setBadge("");
    if (three) requestAnimationFrame(function () { resize(); sizeSecCanvas(); });
  }

  // ---- udalosti -------------------------------------------------------------
  function wire() {
    $("fileM").addEventListener("change", function (e) {
      if (e.target.files && e.target.files.length) addFiles(e.target.files);
      e.target.value = "";
    });
    wireDrop($("mdView"));
    $("mdAdd").addEventListener("click", function () { $("fileM").click(); });
    document.querySelector(".md-colors").addEventListener("click", function (e) {
      var b = e.target.closest("[data-cm]"); if (b) setColorMode(b.getAttribute("data-cm"));
    });
    $("mdGhost").addEventListener("click", function () { st.ghost = !st.ghost; applyMaterials(); syncToolbar(); });
    $("mdMeasure").addEventListener("click", function () { setMeasure(!meas.on); });
    $("secMeasBtn").addEventListener("click", function () { setSecMeasure(!st.sec.meas.on); });
    function measButtons(clear) {
      return function (e) {
        var b = e.target.closest("[data-mm]"); if (!b) return;
        if (b.getAttribute("data-mm") === "copy") copyMeas(b); else clear();
      };
    }
    $("mdMeas").addEventListener("click", measButtons(clearMeas3D));
    $("secMeas").addEventListener("click", measButtons(function () { clearSecMeas(); drawSection(); }));
    $("mdSideBtn").addEventListener("click", function () { setSide(!st.sideOpen); });
    $("mdSplitBtn").addEventListener("click", function () { setSplit(!st.split); });
    $("mdSideX").addEventListener("click", function () { setSide(false); });
    $("mdShowAll").addEventListener("click", function () {
      st.hidden.clear(); st.isolate = null; rebuildIndices(); renderSide(); syncToolbar();
    });

    $("mdLeft").addEventListener("click", function (e) {
      if (e.target.id === "mdAdd2") { $("fileM").click(); return; }
      if (e.target.closest(".mdm__creset")) { e.preventDefault(); resetClassColors(); return; }
      var mm = e.target.closest(".mdm"); if (!mm) return;
      var m = st.models.filter(function (x) { return x.uid === +mm.getAttribute("data-m"); })[0];
      if (!m) return;
      if (e.target.closest("[data-rm]")) { removeModel(m); return; }
      if (e.target.closest(".tn__body")) { if (m.tree) treeClick(m, e); return; }
      var al = e.target.closest(".al");
      if (al && e.target.closest(".al__go")) {
        var a = m.alignments[+al.getAttribute("data-al")];
        if (st.sec.al && st.sec.al.a === a) closeSection(); else openSection(m, a);
      }
    });
    $("mdLeft").addEventListener("toggle", function (e) {
      if (e.target.classList && e.target.classList.contains("mdm__clsl")) {
        var mc = st.models.filter(function (x) { return x.uid === +e.target.closest(".mdm").getAttribute("data-m"); })[0];
        if (mc) mc.clsOpen = e.target.open;
        return;
      }
      if (!e.target.classList || !e.target.classList.contains("mdm__tree")) return;
      var mm = e.target.closest(".mdm");
      var m = st.models.filter(function (x) { return x.uid === +mm.getAttribute("data-m"); })[0];
      if (!m) return;
      if (e.target.open) { if (!m.treeShown || !m.tree) openTree(m); }
      else m.treeShown = false;
    }, true);
    $("mdLeft").addEventListener("change", function (e) {
      var mm = e.target.closest(".mdm"); if (!mm) return;
      var m = st.models.filter(function (x) { return x.uid === +mm.getAttribute("data-m"); })[0];
      if (!m) return;
      if (e.target.classList.contains("mdm__col")) { setModelColor(m, e.target.value); return; }
      if (e.target.classList.contains("mdm__ccol")) { setClassColor(e.target.getAttribute("data-c"), e.target.value); return; }
      if (e.target.classList.contains("tn__v")) {
        treeToggleVis(m, e.target.closest(".tn").getAttribute("data-k"), e.target.checked);
      } else if (e.target.classList.contains("mdm__vis")) {
        m.visible = e.target.checked; m.group.visible = m.visible;
        mm.classList.toggle("is-off", !m.visible);
        if (!m.visible && st.sel && st.sel.m === m) select(null);
        rebuildIndices();
      } else if (e.target.classList.contains("mdm__c")) {
        var c = m.classes.get(e.target.getAttribute("data-c"));
        if (c) { c.visible = e.target.checked; rebuildIndices(); }
      } else if (e.target.classList.contains("al__vis")) {
        var a = m.alignments[+e.target.closest(".al").getAttribute("data-al")];
        a.visible = e.target.checked; if (a.obj) a.obj.visible = a.visible && m.visible;
        requestRender();
      }
    });
    $("mdSide").addEventListener("click", function (e) {
      var b = e.target.closest("[data-act]"); if (b) sideAction(b.getAttribute("data-act"));
      if (e.target.closest("[data-pact]") && st.parc) focusBox(parcelBox(st.parc));
    });
    document.addEventListener("keydown", function (e) {
      if (!$("view-model").classList.contains("is-active") || !st.models.length) return;
      if (/INPUT|SELECT|TEXTAREA/.test((e.target.tagName || ""))) return;
      if (e.key === "Escape") {
        // najprv zruší rozpracované meranie, až potom výber
        if (meas.pts.length) clearMeas3D();
        else if (st.sec.meas.pts.length) { clearSecMeas(); drawSection(); }
        else select(null);
      }
      else if ((e.key === "h" || e.key === "H") && st.sel) sideAction("hide");
      else if ((e.key === "i" || e.key === "I") && st.sel) sideAction("iso");
      else if (e.key === "p" || e.key === "P") setSide(!st.sideOpen);
      else if (e.key === "m" || e.key === "M") setMeasure(!meas.on);
      else if ((e.key === "f" || e.key === "F")) { if (st.sel) sideAction("focus"); else focusBox(visibleBox()); }
      else if (st.sec.al && (e.key === "PageDown" || e.key === "PageUp")) {
        e.preventDefault(); setStation(st.sec.station + (e.key === "PageDown" ? 1 : -1) * st.sec.step, { keepView: true });
      }
    });

    // ---- rezy
    $("secAl").addEventListener("change", function () {
      var f = findAlignment(this.value); if (f) openSection(f.m, f.a);
    });
    $("secSt").addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      var s = AL.parseStation(this.value);
      this.classList.toggle("is-bad", s == null);
      if (s != null) setStation(s);
    });
    $("secSt").addEventListener("blur", function () {
      var s = AL.parseStation(this.value);
      if (s != null && Math.abs(s - st.sec.station) > 1e-6) setStation(s);
      else this.value = AL.formatStation(st.sec.station);
      this.classList.remove("is-bad");
    });
    $("secRange").addEventListener("input", function () { setStation(+this.value, { keepView: true }); });
    $("secPrev").addEventListener("click", function () { setStation(st.sec.station - st.sec.step, { keepView: true }); });
    $("secNext").addEventListener("click", function () { setStation(st.sec.station + st.sec.step, { keepView: true }); });
    $("secSnapP").addEventListener("click", function () { snap(-1); });
    $("secSnapN").addEventListener("click", function () { snap(1); });
    // krok je aj odstup stôp priečnych rezov v pozdĺžnom profile
    $("secStep").addEventListener("change", function () { st.sec.step = +this.value || 10; if (st.sec.mode === "long") drawSection(); });
    $("secWidth").addEventListener("change", function () { st.sec.width = +this.value || 0; st.sec.view = null; refreshSection(); });
    $("secClip").addEventListener("change", function () { st.sec.clip = this.value; setClip(); requestRender(); });
    $("secLook").addEventListener("click", lookAtSection);
    $("secClose").addEventListener("click", closeSection);
    $("secSvg").addEventListener("click", function () { if (st.sec.mode === "long") exportProfile(); else exportCurrent(); });
    $("secModeX").addEventListener("click", function () { setMode("cross"); });
    $("secModeL").addEventListener("click", function () { setMode("long"); });
    $("secExag").addEventListener("change", function () {
      st.sec.exag = +this.value || 10;
      // pri zmene prevýšenia zostane stred aj vodorovná mierka
      drawSection();
    });
    $("secSer").addEventListener("click", exportSeries);
    $("secFit").addEventListener("click", function () {
      if (st.sec.mode === "long") st.sec.pview = null; else st.sec.view = null;
      drawSection();
    });
    wireSecCanvas();
    wireGeo();
    new ResizeObserver(function () { if (!$("mdSec").hidden) sizeSecCanvas(); }).observe($("secWrap"));
  }

  /* Skok na najbližšie zaokrúhlené staničenie podľa kroku (napr. na celé 20 m). */
  function snap(dir) {
    var s = st.sec.station, step = st.sec.step;
    var n = dir > 0 ? Math.floor(s / step + 1e-9) + 1 : Math.ceil(s / step - 1e-9) - 1;
    setStation(n * step, { keepView: true });
  }

  /* Kamera v osi trasy pred rezom, pohľad v smere staničenia. */
  function lookAtSection() {
    var d = st.sec.data; if (!d) return;
    var F = d.frame, cam = three.camera;
    var w = isFinite(d.bb[0]) ? Math.max(d.bb[2] - d.bb[0], 10) : 30;
    var dist = w / 2 / Math.tan(cam.fov * Math.PI / 360) * 1.15;
    var target = F.P.clone();
    if (isFinite(d.bb[1])) target.y += (d.bb[1] + d.bb[3]) / 2 - F.p.z;
    cam.position.copy(target).addScaledVector(F.T, -dist).add(new Lib.T.Vector3(0, dist * 0.08, 0));
    cam.near = Math.max(0.01, dist / 2000); cam.far = Math.max(cam.far, dist * 50);
    cam.updateProjectionMatrix();
    three.controls.target.copy(target);
    three.controls.update();
    requestRender();
  }

  window.ModelTool = {
    syncBar: syncBar,
    reset: function () {
      if (st.busy) { st.after = window.ModelTool.reset; return; }
      st.sessFile = null;
      if (three) {
        st.models.slice().forEach(function (m) {
          three.scene.remove(m.group);
          m.group.traverse(function (o) {
            if (o.geometry) o.geometry.dispose();
            if (o.material) o.material.dispose();
            if (o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
          });
          if (m.modelID != null) try { api.CloseModel(m.modelID); } catch (e) { /* nič */ }
        });
        clearHilite();
        clearMeas3D();
      }
      st.models = []; st.origin = null; st.sel = null; st.hidden = new Set(); st.isolate = null;
      st.sec.al = null; st.sec.data = null; st.sec.view = null; st.sec.prof = null; st.sec.pview = null;
      if (three) { removeTerrain(); three.clip = []; drawSection3D(); }
      st.geo.georef = null; st.geo.manual = false; st.geo.note = ""; st.geo.status = ""; st.geo.attr = "";
      $("mdGeo").open = false;
      $("mdApp").hidden = true; $("mdSec").hidden = true;
      renderDrop();
      syncBar();
    }
  };

  if (window.IFCSession) IFCSession.register("model", {
    load: loadShared,
    close: function () { window.ModelTool.reset(); },
    hasModel: function () { return st.models.length > 0 || st.busy; }
  });

  if ($("mdPanel")) {
    wire(); renderDrop();
    if (!st.sideOpen) document.querySelector(".md__main").classList.add("no-side");
    if (st.split) $("view-model").classList.add("is-split");
  }
})();
