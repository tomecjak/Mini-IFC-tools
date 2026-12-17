# vendor/

Cudzí kód, ktorý nástroj **validate** spúšťa v prehliadači.

## gherkin-rules.zip

Normatívne pravidlá buildingSMART zabalené tak, aby sa dali spustiť v Pyodide.
Súbor **negenerujte ručne** — zostavuje ho skript:

```
python3 vendor/build-gherkin-bundle.py
```

Obsah (~330 kB, 104 pravidiel):

| časť | zdroj | licencia |
|---|---|---|
| `features/**` — pravidlá `.feature` a kroky v Pythone | [buildingSMART/ifc-gherkin-rules](https://github.com/buildingSMART/ifc-gherkin-rules) | MIT |
| `ifc_validation_models/dataclass_compat.py` | [buildingSMART/ifc-validation-data-model](https://github.com/buildingSMART/ifc-validation-data-model) | MIT |
| `simple_spf/**` — modul `ifcopenshell.simple_spf` | [IfcOpenShell/step-file-parser](https://github.com/IfcOpenShell/step-file-parser) | LGPL-2.1 |

Licenčné texty sú v zipe priložené.

### Prečo je to zabalené a nie sťahované za behu

GitHub neposiela pri archívoch hlavičky CORS, takže prehliadač si ich sám stiahnuť
nemôže. Balíček je navyše verzionovaný spolu so stránkou — pravidlá sa nezmenia
pod rukami medzi dvoma spusteniami.

### Dve odchýlky od originálu

1. **`validation_results.py` je nahradený** verziou bez Djanga. Pôvodný modul pri
   importe spúšťa `django.setup()` a zapisuje výsledky do databázy validačnej
   služby; v prehliadači sa výsledky odovzdávajú rovno do rozhrania.
2. **`ifcopenshell.simple_spf`** je v IfcOpenShelli git submodul a wasm zostava ho
   neobsahuje, preto sa dopĺňa z tohto balíčka (`js/validate-pyodide.js` ho pri
   štarte skopíruje do nainštalovaného balíka `ifcopenshell`).

Samotné pravidlá ani kroky sa nemenia — výsledky preto zodpovedajú tomu, čo hlási
oficiálna služba.

### Čo v prehliadači nebeží

`pyproj` (georeferencovanie) a `rtree` (priestorový index) stoja na C knižniciach,
ktoré pre WebAssembly neexistujú. Sú nahradené atrapami, ktoré pri použití vyhodia
výnimku — pravidlo sa potom v rozhraní zobrazí ako **nevyhodnotené**, nie ako
prejdené. Týka sa to len pravidiel, ktoré tieto knižnice naozaj potrebujú
(georeferencovanie, prieniky telies).

### Aktualizácia

Skript ťahá vetvu `main` oboch repozitárov buildingSMART. Po aktualizácii sa oplatí
prejsť nástroj na testovacom modeli — ak pravidlá pribudnú do súborov, ktoré
importujú ďalšie knižnice, môže byť potrebné doplniť ich do zoznamu v
`js/validate-pyodide.js` (funkcia `bootRules`).

## ifctester.zip

Knižnica **IfcTester** z IfcOpenShellu — vyhodnocuje požiadavky zo súboru IDS
(Information Delivery Specification) v režime **IDS** nástroja validate.
Súbor **negenerujte ručne** — zostavuje ho skript:

```
python3 vendor/build-ifctester-bundle.py
```

Obsah (~35 kB): `ifctester/` (`ids.py`, `facet.py`, `reporter.py`, `__init__.py`,
`ids.xsd`) z wheelu [ifctester](https://pypi.org/project/ifctester/) na PyPI a
licenčné texty `COPYING.LESSER` + `COPYING` (LGPL-3.0+) z repozitára
[IfcOpenShell](https://github.com/IfcOpenShell/IfcOpenShell). Kód sa nemení.

### Prečo nie priamo z PyPI

Wheel má ~25 MB, lebo nesie aj vlastnú webovú aplikáciu IfcTesteru s celým
Pyodide. Samotná knižnica má desiatky kilobajtov. Jej závislosť `xmlschema` je
čistý Python a za behu sa inštaluje cez `micropip` z PyPI.

### Aktualizácia

Verzia v skripte (`VERSION`) musí sedieť s wasm zostavou IfcOpenShellu
(`WHEEL_URL` v `js/validate-pyodide.js`) — IfcTester volá `ifcopenshell.util.*`,
ktorého API sa medzi verziami mení. Pri zmene jednej treba zmeniť aj druhú.

## build-pset-registry.py → js/ifc-psets.js

Štandardné sady vlastností a veličín (`Pset_…`, `Qto_…`) pre nástroj **ids**:
našepkávanie sád a vlastností, dátové typy, povolené hodnoty a kontrola, či sada
k triede z použiteľnosti patrí. Súbor `js/ifc-psets.js` **negenerujte ručne**:

```
python3 vendor/build-pset-registry.py              # stiahne šablóny a zapíše js/ifc-psets.js
python3 vendor/build-pset-registry.py --src DIR    # použije už stiahnuté Pset_*.ifc z DIR
```

Zdroj sú oficiálne šablóny sád vlastností buildingSMART (IfcPropertySetTemplate)
pre IFC2X3, IFC4 ADD2 TC1 a IFC4X3 ADD2 tak, ako ich v repozitári
[IfcOpenShell](https://github.com/IfcOpenShell/IfcOpenShell) distribuuje
`ifcopenshell/util/schema/Pset_*.ifc` (verzia je v skripte, `TAG`). Do registra
sa preberajú len názvy, priradenie k triedam, dátové typy a povolené hodnoty,
nie popisy. Pri vlastnostiach IFC 4.3 sa odvodí URI v tvare bSDD
(`identifier.buildingsmart.org`).

### Prečo nie bSDD

API bSDD posiela hlavičky CORS len vlastnej doméne a obmedzuje počet dopytov
(približne 3 za minútu). Väzbu sada → trieda vedie len pri triedach, takže
snímka by trvala hodiny, a pokrýva iba IFC 4.3.

### Aktualizácia

Zmeňte `TAG` v skripte a spustite ho. Výsledok (~340 kB) sa načíta iba so stránkou,
za behu sa nič nesťahuje.
