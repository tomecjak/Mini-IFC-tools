/* ifc-geo.js — georeferencovanie modelu a mapové podklady pre 3D prehliadač.
 * Funguje v Node aj v prehliadači (bez závislostí okrem proj4, ktorý sa podáva
 * zvonka — v prehliadači sa dotiahne z CDN až pri prvom použití).
 *
 * Reťazec súradníc:
 *   súradnice projektu IFC (m)  →  mapový systém (IfcMapConversion, S-JTSK…)
 *                               →  systém podkladu (EPSG:5514 pre ČÚZK/ZBGIS,
 *                                  EPSG:3857 pre dlaždice, WGS84 pre výšky)
 * Mapy z ČÚZK a ZBGIS sa vyžadujú priamo v S-JTSK (EPSG:5514), takže na model
 * v S-JTSK sedia bez prevodu.
 */
(function (root) {
  "use strict";

  // ---- súradnicové systémy -----------------------------------------------------
  // S-JTSK / Křovák East North; transformačný kľúč pre ČR (pre SR sa líši o
  // jednotky metrov — na výber podkladu a prevod do WGS84 to stačí, mapy sa
  // aj tak vyžadujú priamo v S-JTSK)
  var DEFS = {
    "EPSG:5514": "+proj=krovak +lat_0=49.5 +lon_0=24.83333333333333 +alpha=30.28813972222222 +k=0.9999 " +
                 "+x_0=0 +y_0=0 +ellps=bessel +towgs84=570.8,85.7,462.8,4.998,1.587,5.261,3.56 +units=m +no_defs",
    "EPSG:25833": "+proj=utm +zone=33 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
    "EPSG:25834": "+proj=utm +zone=34 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
    "EPSG:32633": "+proj=utm +zone=33 +datum=WGS84 +units=m +no_defs",
    "EPSG:32634": "+proj=utm +zone=34 +datum=WGS84 +units=m +no_defs",
    "EPSG:3857": "+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs"
  };
  var CRS_LABEL = {
    "EPSG:5514": "S-JTSK / Křovák East North (EPSG:5514)",
    "EPSG:25833": "ETRS89 / UTM 33N (EPSG:25833)",
    "EPSG:25834": "ETRS89 / UTM 34N (EPSG:25834)",
    "EPSG:32633": "WGS 84 / UTM 33N (EPSG:32633)",
    "EPSG:32634": "WGS 84 / UTM 34N (EPSG:32634)"
  };

  var P4 = null;
  function useProj4(p) {
    P4 = p;
    Object.keys(DEFS).forEach(function (k) { P4.defs(k, DEFS[k]); });
  }

  /* Kód systému z IfcProjectedCRS.Name (prípadne opisu) — „EPSG:5514“,
     „S-JTSK / Krovak East North“, ESRI 102067 a podobne. Neznámy → null. */
  function crsCode(name, description) {
    var s = String(name || "") + " " + String(description || "");
    var m = /EPSG\s*[:\s]\s*(\d{4,5})/i.exec(s) || /^\s*(\d{4,5})\s*$/.exec(String(name || ""));
    var code = m ? "EPSG:" + m[1] : null;
    if (code === "EPSG:102067" || /\b102067\b/.test(s)) code = "EPSG:5514";      // ESRI Krovak EN
    if (!code && /JTSK/i.test(s) && /East\s*North|5514/i.test(s)) code = "EPSG:5514";
    if (!code && /ETRS.*UTM.*33/i.test(s)) code = "EPSG:25833";
    if (!code && /ETRS.*UTM.*34/i.test(s)) code = "EPSG:25834";
    return code;
  }
  function supported(code) { return !!DEFS[code]; }

  /* Georeferencovanie: súradnice projektu ↔ mapový systém.
     E = E0 + s·(x·cos − y·sin), N = N0 + s·(x·sin + y·cos), H = H0 + z
     (rovnako ako IfcMapConversion; cos/sin z XAxisAbscissa/XAxisOrdinate). */
  function makeGeoref(o) {
    var len = Math.hypot(o.ax == null ? 1 : o.ax, o.ay || 0) || 1;
    var c = (o.ax == null ? 1 : o.ax) / len, sn = (o.ay || 0) / len, s = o.scale || 1;
    var g = {
      crs: o.crs, e0: +o.e0 || 0, n0: +o.n0 || 0, h0: +o.h0 || 0, cos: c, sin: sn, scale: s,
      source: o.source || "manual",
      rotationDeg: Math.atan2(sn, c) * 180 / Math.PI,
      toMap: function (x, y, z) {
        return [g.e0 + s * (x * c - y * sn), g.n0 + s * (x * sn + y * c), g.h0 + (z || 0)];
      },
      toLocal: function (E, N, H) {
        var dx = (E - g.e0) / s, dy = (N - g.n0) / s;
        return [dx * c + dy * sn, -dx * sn + dy * c, (H || 0) - g.h0];
      }
    };
    return g;
  }

  /* Súradnice modelu už ležia v S-JTSK (EPSG:5514 — záporné, Česko a Slovensko). */
  function looksLikeJtsk(x0, y0, x1, y1) {
    var inside = function (x, y) { return x > -960000 && x < -150000 && y > -1360000 && y < -900000; };
    return inside(x0, y0) && inside(x1, y1);
  }

  // ---- krajina — výber podkladu ČÚZK / ZBGIS -------------------------------------
  // hrubý obrys Slovenska (zemepisná dĺžka, šírka); presnosť na jednotky km stačí,
  // pri hranici sa dá krajina zvoliť ručne
  var SK = [[16.84, 48.37], [16.94, 48.62], [17.20, 48.87], [17.55, 48.80], [17.90, 49.00], [18.15, 49.28],
    [18.55, 49.50], [18.85, 49.52], [19.30, 49.53], [19.80, 49.20], [20.35, 49.42], [20.95, 49.35],
    [21.50, 49.43], [22.00, 49.25], [22.56, 49.08], [22.15, 48.40], [21.45, 48.57], [20.50, 48.48],
    [19.80, 48.16], [18.80, 47.83], [17.80, 47.75], [17.10, 48.00]];
  function inPoly(poly, x, y) {
    var ins = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var a = poly[i], b = poly[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) ins = !ins;
    }
    return ins;
  }
  function country(lon, lat) {
    if (inPoly(SK, lon, lat)) return "SK";
    if (lon > 12.0 && lon < 18.9 && lat > 48.5 && lat < 51.1) return "CZ";
    return "";
  }

  // ---- mapové služby ------------------------------------------------------------
  /* Podklady blízke Česku a Slovensku. WMS sa pýtajú v S-JTSK; názvy vrstiev sa
     zisťujú zo služby (GetCapabilities), aby nezáviseli od jej vnútorného číslovania. */
  var SOURCES = {
    ortofoto: {
      CZ: { kind: "wms", label: "Ortofotomapa ČÚZK", attr: "© ČÚZK",
            url: "https://ags.cuzk.cz/arcgis1/services/ORTOFOTO/MapServer/WMSServer", format: "image/jpeg" },
      SK: { kind: "wms", label: "Ortofotomozaika ZBGIS", attr: "© GKÚ Bratislava, NLC",
            url: "https://zbgisws.skgeodesy.sk/zbgis_ortofoto_wms/service.svc/get", format: "image/jpeg", pick: "Ortofoto" }
    },
    mapa: {
      CZ: { kind: "wms", label: "Základní topografická mapa ČÚZK", attr: "© ČÚZK",
            url: "https://ags.cuzk.cz/arcgis1/services/ZTM/MapServer/WMSServer", format: "image/png" },
      SK: { kind: "wms", label: "Mapa ZBGIS", attr: "© GKÚ Bratislava",
            url: "https://zbgisws.skgeodesy.sk/zbgis_wms_featureinfo/service.svc/get", format: "image/png", leaves: true }
    },
    osm: { any: { kind: "xyz", label: "OpenStreetMap", attr: "© prispievatelia OpenStreetMap",
                  url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", maxZoom: 19 } },
    terrarium: { any: { kind: "xyz", label: "Terrarium (EU-DEM / SRTM, ~30 m)", attr: "Mapzen Terrarium, AWS Open Data",
                        url: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", maxZoom: 15 } },
    /* Národné výškové modely (výšky Bpv, súradnice S-JTSK). ČÚZK dáva DMR 5G ako
       ImageServer — celý výrez naraz ako surové float32. ÚGKK zverejňuje DMR 5.0
       len ako rastrovú vrstvu MapServera, výšky sa preto pýtajú po bodoch (identify). */
    dmr: {
      CZ: { kind: "image", label: "DMR 5G ČÚZK", attr: "© ČÚZK", res: 2,
            url: "https://ags.cuzk.cz/arcgis2/rest/services/dmr5g/ImageServer" },
      SK: { kind: "identify", label: "DMR 5.0 ÚGKK SR", attr: "© ÚGKK SR", layer: 3, cover: 0,
            url: "https://zbgis.skgeodesy.sk/zbgis/rest/services/LLS_DMR5/MapServer" }
    },
    /* Pôdorysy budov (vrstva MapServera s dotazom). Výška strechy: CZ z povrchu
       DMP OK (`surface`), inak z počtu podlaží; SK z atribútu výšky ZBGIS (m). */
    budovy: {
      CZ: { label: "budovy RÚIAN", attr: "© ČÚZK", fields: "pocetpodlazi", floors: "pocetpodlazi",
            url: "https://ags.cuzk.cz/arcgis/rest/services/RUIAN/Prohlizeci_sluzba_nad_daty_RUIAN/MapServer/3",
            surface: { label: "DMP OK", res: 0.5, url: "https://ags.cuzk.cz/arcgis2/rest/services/dmp_obrazova_korelace/ImageServer" } },
      SK: { label: "budovy ZBGIS", attr: "© ÚGKK SR", fields: "HGT", height: "HGT",
            url: "https://zbgis.skgeodesy.sk/zbgis/rest/services/ZBGIS/MapServer/41" }
    },
    /* Parcely ako vektor — hranice sa kreslia čiarami po teréne, čísla ako popisy.
       CZ: RÚIAN (ArcGIS, stránkovanie po 2000), SK: INSPIRE WFS ÚGKK (GeoJSON po 1000). */
    parcely: {
      CZ: { kind: "arcgis", label: "parcely RÚIAN", attr: "© ČÚZK", page: 2000,
            fields: "id,kmenovecislo,poddelenicisla,druhcislovanikod,druhpozemkukod,zpusobyvyuzitipozemku,vymeraparcely,katastralniuzemi,zdroj",
            // číselníky RÚIAN (domény vrstvy Parcela)
            druh: { 2: "orná půda", 3: "chmelnice", 4: "vinice", 5: "zahrada", 6: "ovocný sad", 7: "trvalý travní porost",
                    8: "trvalý travní porost", 10: "lesní pozemek", 11: "vodní plocha", 13: "zastavěná plocha a nádvoří", 14: "ostatní plocha" },
            vyuziti: { 1: "skleník, pařeniště", 2: "školka", 3: "plantáž dřevin", 4: "les jiný než hospodářský",
                    5: "lesní pozemek, na kterém je budova", 6: "rybník", 7: "koryto vodního toku přirozené nebo upravené",
                    8: "koryto vodního toku umělé", 9: "vodní nádrž přírodní", 10: "vodní nádrž umělá", 11: "zamokřená plocha",
                    12: "společný dvůr", 13: "zbořeniště", 14: "dráha", 15: "dálnice", 16: "silnice", 17: "ostatní komunikace",
                    18: "ostatní dopravní plocha", 19: "zeleň", 20: "sportoviště a rekreační plocha", 21: "pohřebiště",
                    22: "kulturní a osvětová plocha", 23: "manipulační plocha", 24: "dobývací prostor", 25: "skládka",
                    26: "jiná plocha", 27: "neplodná půda", 28: "vodní plocha, na které je budova", 29: "fotovoltaická elektrárna", 30: "mez, stráň" },
            kuUrl: "https://ags.cuzk.cz/arcgis/rest/services/RUIAN/Prohlizeci_sluzba_nad_daty_RUIAN/MapServer/7",
            obecUrl: "https://ags.cuzk.cz/arcgis/rest/services/RUIAN/Prohlizeci_sluzba_nad_daty_RUIAN/MapServer/12",
            okresUrl: "https://ags.cuzk.cz/arcgis/rest/services/RUIAN/Prohlizeci_sluzba_nad_daty_RUIAN/MapServer/15",
            link: "https://nahlizenidokn.cuzk.cz/ZobrazObjekt.aspx?typ=parcela&id=", linkLabel: "Nahlížení do KN",
            url: "https://ags.cuzk.cz/arcgis/rest/services/RUIAN/Prohlizeci_sluzba_nad_daty_RUIAN/MapServer/5" },
      SK: { kind: "wfs", label: "parcely C ÚGKK (INSPIRE)", attr: "© ÚGKK SR", page: 1000,
            type: "cp:CP.CadastralParcel", url: "https://inspirews.skgeodesy.sk/geoserver/cp/ows",
            // podrobnosti po kliknutí — GetFeatureInfo nad vrstvou „Parcela registra C“ katastrálnej mapy
            gfi: { url: "https://kataster.skgeodesy.sk/eskn/services/NR/kn_wms_norm/MapServer/WmsServer", layer: "5" },
            link: "https://zbgis.skgeodesy.sk/mapka/sk/kataster/detail/kataster/parcela-c/", linkLabel: "ZBGIS kataster" }
    },
    /* Katastrálne územia (polygóny) — na zoznam území, cez ktoré ide trasa. */
    ku: {
      CZ: { label: "RÚIAN ČÚZK", attr: "© ČÚZK", fields: "kod,nazev,obec", code: "kod", name: "nazev", obecCode: "obec",
            url: "https://ags.cuzk.cz/arcgis/rest/services/RUIAN/Prohlizeci_sluzba_nad_daty_RUIAN/MapServer/7",
            obecUrl: "https://ags.cuzk.cz/arcgis/rest/services/RUIAN/Prohlizeci_sluzba_nad_daty_RUIAN/MapServer/12" },
      SK: { label: "ZBGIS ÚGKK", attr: "© ÚGKK SR", fields: "IDN5,NM5,NM4,NM3", code: "IDN5", name: "NM5", obec: "NM4", okres: "NM3",
            url: "https://zbgis.skgeodesy.sk/zbgis/rest/services/Uzemnospravne_clenenie/MapServer/4" }
    }
  };

  function wmsGetMap(src, layers, crs, bbox, w, h) {
    // WMS 1.3.0 — EPSG:5514 má poradie osí východ, sever, takže BBOX = minE,minN,maxE,maxN
    var q = ["SERVICE=WMS", "VERSION=1.3.0", "REQUEST=GetMap", "STYLES=", "TRANSPARENT=FALSE",
      "LAYERS=" + encodeURIComponent(layers.join(",")), "CRS=" + encodeURIComponent(crs),
      "BBOX=" + bbox.map(function (v) { return v.toFixed(3); }).join(","),
      "WIDTH=" + w, "HEIGHT=" + h, "FORMAT=" + encodeURIComponent(src.format || "image/png")];
    return src.url + (src.url.indexOf("?") >= 0 ? "&" : "?") + q.join("&");
  }
  function wmsCapsUrl(src) {
    return src.url + (src.url.indexOf("?") >= 0 ? "&" : "?") + "SERVICE=WMS&REQUEST=GetCapabilities&VERSION=1.3.0";
  }
  /* Z GetCapabilities: mená vrstiev na najvyššej úrovni, kde nejaké sú (ak má
     koreň meno, stačí on; nepomenované skupiny sa prechádzajú do hĺbky — ZBGIS
     ortofoto má vrstvy až pod skupinou) a podporované CRS. Voľby podkladu:
     `pick` — len vrstvy s týmto titulom (napr. bez obrysov snímok),
     `leaves` — všetky koncové vrstvy v poradí služby (mapa ZBGIS má obsah
     rozdelený do ~150 vrstiev; prvá sa kreslí naspodok). */
  function parseCaps(doc, opt) {
    opt = opt || {};
    var all = doc.getElementsByTagName("Layer");
    if (!all.length) return { layers: [], crs: [] };
    var layers = [];
    (function walk(l) {
      var name = childText(l, "Name"), kids = childLayers(l);
      if (name && !(opt.leaves && kids.length)) {
        if (!opt.pick || childText(l, "Title") === opt.pick) layers.push(name);
        return;
      }
      if (opt.leaves) { kids.forEach(walk); return; }
      var before = layers.length;
      kids.forEach(function (c) { if (childText(c, "Name")) walk(c); });
      if (layers.length === before) kids.forEach(function (c) { if (!childText(c, "Name")) walk(c); });
    })(all[0]);
    var crs = [];
    var cl = doc.getElementsByTagName("CRS");
    for (var j = 0; j < cl.length; j++) crs.push(String(cl[j].textContent || "").trim());
    return { layers: layers, crs: crs };
  }
  function childLayers(el) {
    var out = [];
    for (var i = 0; i < el.childNodes.length; i++) {
      var c = el.childNodes[i];
      if (c.nodeName === "Layer" || c.localName === "Layer") out.push(c);
    }
    return out;
  }
  function childText(el, tag) {
    for (var i = 0; i < el.childNodes.length; i++) {
      var c = el.childNodes[i];
      if (c.nodeName === tag || c.localName === tag) return String(c.textContent || "").trim();
    }
    return "";
  }

  // ---- dlaždice XYZ (Web Mercator) ---------------------------------------------
  var R = 6378137, HALF = Math.PI * R;
  function mercToTile(x, y, z) {               // súradnice EPSG:3857 → pixely dlaždicovej mriežky
    var n = Math.pow(2, z) * 256;
    return [(x + HALF) / (2 * HALF) * n, (HALF - y) / (2 * HALF) * n];
  }
  /* Najvyššie priblíženie, pri ktorom pokrytie obdĺžnika zaberie najviac maxTiles dlaždíc. */
  function zoomFor(minX, minY, maxX, maxY, maxZoom, maxTiles) {
    for (var z = maxZoom; z > 0; z--) {
      var a = mercToTile(minX, maxY, z), b = mercToTile(maxX, minY, z);
      var nx = Math.floor(b[0] / 256) - Math.floor(a[0] / 256) + 1, ny = Math.floor(b[1] / 256) - Math.floor(a[1] / 256) + 1;
      if (nx * ny <= maxTiles) return z;
    }
    return 1;
  }
  /* Výška z pixelu Terrarium: (R·256 + G + B/256) − 32768 m. */
  function terrariumHeight(r, g, b) { return r * 256 + g + b / 256 - 32768; }

  // ---- ArcGIS ImageServer / MapServer -------------------------------------------
  function arcExportUrl(src, bbox, w, h) {
    return src.url + "/exportImage?bbox=" + bbox.map(function (v) { return v.toFixed(3); }).join(",") +
      "&bboxSR=5514&imageSR=5514&size=" + w + "," + h +
      "&format=bsq&pixelType=F32&interpolation=RSP_BilinearInterpolation&f=image";
  }
  /* exportImage format=bsq: w·h float32 (little-endian, riadky od severu), za nimi
     bitová maska platných pixelov (1 bit na pixel, od najvyššieho bitu). Neplatné → NaN. */
  function parseBsq(buf, w, h) {
    var n = w * h, dv = new DataView(buf), out = new Float32Array(n);
    if (buf.byteLength < 4 * n) throw new Error("neúplné dáta výškového modelu");
    var mask = buf.byteLength >= 4 * n + Math.ceil(n / 8) ? new Uint8Array(buf, 4 * n) : null;
    for (var i = 0; i < n; i++) {
      out[i] = mask && !(mask[i >> 3] & (0x80 >> (i & 7))) ? NaN : dv.getFloat32(4 * i, true);
    }
    return out;
  }
  function arcIdentifyBody(src, pts) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    pts.forEach(function (p) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); });
    return "geometry=" + encodeURIComponent(JSON.stringify({ points: pts.map(function (p) { return [+p[0].toFixed(3), +p[1].toFixed(3)]; }) })) +
      "&geometryType=esriGeometryMultipoint&sr=5514&layers=all:" + src.layer + "&tolerance=0" +
      "&mapExtent=" + [x0 - 1, y0 - 1, x1 + 1, y1 + 1].map(function (v) { return v.toFixed(3); }).join(",") +
      "&imageDisplay=1000,1000,96&returnGeometry=true&f=json";
  }
  /* Dotaz na polygóny pokrytia (vrstva `cover`) v obdĺžniku S-JTSK. */
  function arcCoverUrl(src, b) {
    return src.url + "/" + src.cover + "/query?geometry=" + b.map(function (v) { return v.toFixed(3); }).join(",") +
      "&geometryType=esriGeometryEnvelope&inSR=5514&outSR=5514&spatialRel=esriSpatialRelIntersects" +
      "&returnGeometry=true&outFields=OBJECTID&maxAllowableOffset=1&f=json";
  }
  /* Jedna strana dotazu na prvky v obdĺžniku S-JTSK (GET — POST ÚGKK odmieta). */
  function arcQueryUrl(url, b, fields, offset, count) {
    return url + "/query?geometry=" + b.map(function (v) { return v.toFixed(3); }).join(",") +
      "&geometryType=esriGeometryEnvelope&inSR=5514&outSR=5514&spatialRel=esriSpatialRelIntersects" +
      "&outFields=" + encodeURIComponent(fields) + "&returnGeometry=true&geometryPrecision=3" +
      "&resultOffset=" + offset + "&resultRecordCount=" + count + "&f=json";
  }
  /* WFS 2.0 GetFeature v obdĺžniku S-JTSK ako GeoJSON; bez `count` len počet prvkov. */
  function wfsUrl(src, b, start, count) {
    return src.url + "?service=WFS&version=2.0.0&request=GetFeature&typeNames=" + encodeURIComponent(src.type) +
      "&srsName=EPSG:5514&bbox=" + b.map(function (v) { return v.toFixed(2); }).join(",") + ",EPSG:5514" +
      (count ? "&outputFormat=application/json&count=" + count + "&startIndex=" + start : "&resultType=hits");
  }
  /* WMS GetFeatureInfo v bode S-JTSK (malé okno 101 × 101 px okolo bodu) ako GeoJSON. */
  function gfiUrl(g, x, y) {
    return g.url + "?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=" + g.layer + "&QUERY_LAYERS=" + g.layer +
      "&STYLES=&CRS=EPSG:5514&BBOX=" + [x - 0.5, y - 0.5, x + 0.5, y + 0.5].map(function (v) { return v.toFixed(3); }).join(",") +
      "&WIDTH=101&HEIGHT=101&I=50&J=50&INFO_FORMAT=application/geo%2Bjson";
  }
  /* Dotaz na polygóny pretínajúce lomenú čiaru v S-JTSK (GET; vrcholy na celé metre —
     firewall ZBGIS odmieta dlhé adresy). `mao` — zjednodušenie vrátenej geometrie v metroch. */
  function arcQueryLineUrl(url, path, fields, mao) {
    return url + "/query?geometry=" + encodeURIComponent(JSON.stringify({ paths: [path.map(function (p) { return [Math.round(p[0]), Math.round(p[1])]; })] })) +
      "&geometryType=esriGeometryPolyline&inSR=5514&outSR=5514&spatialRel=esriSpatialRelIntersects" +
      "&outFields=" + encodeURIComponent(fields) + "&returnGeometry=true&maxAllowableOffset=" + mao + "&f=json";
  }
  /* Leží bod v niektorom z polygónov (pravidlo párnosti cez všetky prstence)? */
  function inRings(rings, x, y) {
    var ins = false;
    for (var r = 0; r < rings.length; r++) {
      var R = rings[r];
      for (var i = 0, j = R.length - 1; i < R.length; j = i++) {
        var a = R[i], c = R[j];
        if ((a[1] > y) !== (c[1] > y) && x < (c[0] - a[0]) * (y - a[1]) / (c[1] - a[1]) + a[0]) ins = !ins;
      }
    }
    return ins;
  }
  /* Výsledky identify priradí bodom podľa vrátenej geometrie. Služba ÚGKK skončí
     pri prvom bode bez dát a zvyšok vynechá — vráti sa index, od ktorého treba
     pokračovať (bod bez dát ostane NaN), alebo pts.length, keď je hotovo. */
  function arcIdentifyApply(pts, res, out, off) {
    var p = 0;
    for (var r = 0; r < res.length; r++) {
      var g = res[r].geometry, a = res[r].attributes || {};
      if (!g) continue;
      while (p < pts.length && (Math.abs(pts[p][0] - g.x) > 0.01 || Math.abs(pts[p][1] - g.y) > 0.01)) p++;
      if (p >= pts.length) break;
      var v = parseFloat(a["Stretch.Pixel Value"] !== undefined ? a["Stretch.Pixel Value"] : a["Pixel Value"]);
      out[off + p] = isFinite(v) ? v : NaN;
      p++;
    }
    return p >= pts.length ? pts.length : p + 1;
  }

  var api = {
    DEFS: DEFS, CRS_LABEL: CRS_LABEL, SOURCES: SOURCES,
    useProj4: useProj4, crsCode: crsCode, supported: supported, makeGeoref: makeGeoref,
    looksLikeJtsk: looksLikeJtsk, country: country,
    wmsGetMap: wmsGetMap, wmsCapsUrl: wmsCapsUrl, parseCaps: parseCaps,
    mercToTile: mercToTile, zoomFor: zoomFor, terrariumHeight: terrariumHeight,
    arcExportUrl: arcExportUrl, parseBsq: parseBsq, arcIdentifyBody: arcIdentifyBody, arcIdentifyApply: arcIdentifyApply,
    arcCoverUrl: arcCoverUrl, inRings: inRings, arcQueryUrl: arcQueryUrl, arcQueryLineUrl: arcQueryLineUrl, wfsUrl: wfsUrl, gfiUrl: gfiUrl,
    transform: function (from, to, xy) { return from === to ? xy.slice() : P4(from, to, xy); }
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.IFCGeo = api;
})(typeof self !== "undefined" ? self : this);
