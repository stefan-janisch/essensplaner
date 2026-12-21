- [x] Add server-side persistence of data via a database
- [x] Add user accounts and authentication to allow users to save meal plans and recipes and access them across devices
- [x] Implement sharing of meal plans between users
- [x] Add a comprehensive recipe management suite
    - [x] Add recipe management site to add/edit/delete recipes. Adding should use the same form as "Rezept hinzufügen" in the meal plan. Don't code it twice.
    - [x] Add recipe categories
    - [x] Add recipe tags
    - [x] Add recipe search and filter functionality
    - [x] Add recipe star ratings
    - [x] Add photos to meals and let LLM identify suitable photo when web parsing recipes
- [x] Add recipe sharing - this should copy the recipe to the other user's DB and not be collaborative.
- [x] Add preparation time and total cooking time to recipes
- [x] AI parsing should include setting a category and tags and cooking time. We should discuss a proper tagging system first. Ideas/examples:
    - küche:französisch
    - schwierigkeit:leicht
    - Do you have more ideas on helpful tags?

- [x] Everytime I refresh the page, it switches

- [x] Change shopping list behaviour. use ultrathink.
    - Momentanes Verhalten: Das Parsing der Zutaten nimmt eine Konvertierung vor, die dafür gedacht ist, das Zusammenstellen der Einkaufsliste zu erleichtern (z.B. 1 EL -> 15 g). Das führt zu ungenauen Einträgen in der Rezeptansicht.
    - Neues Verhalten: Das KI-Parsing erstellt zwei Zutatenlisten: Eine für die User-Ansicht und eine für die Einkaufsliste.
        - User-Ansicht: Übernimmt die Angaben aus dem Rezept wörtlich
        - Einkaufsliste: Konvertiert Angaben in g, ml und Stück. Zutaten, die so nicht gekauft werden können, wie "Eigelb", werden zu einkaufbaren Zutaten, wie "Eier" konvertiert. Dies sollte mit einem eigenen OpenAI API-Call passieren.
        - Beide Listen werden im Rezept-Editor nebeneinander angezeigt. So kann der User die Richtigkeit der Angaben überprüfen.
    - Momentanes Verhalten: Werden Zutaten mit verschiedenen Einheiten hinzugefügt, werden sie in der Einkaufsliste z.B. als "15 g, 230 ml Olivenöl" zusammengefasst. Das ist unübersichtlich und führt zu Problemen beim Bring-Export.
    - Neues Verhalten: Zutaten mit verschiedenen Einheiten werden in der Einkaufsliste vereinheitlicht.
        - Neue Datenbank für Zutatenkonversionen anlegen. Diese ist zu Beginn leer, und wird sukzessive durch KI mit Einträgen gefüllt:
            - Pro Zutat Einträge: Bevorzugte Einheit und danach andere vorkommende Einheiten mit Konversionsfaktor. Das sollte so angelegt sein, dass neue Einheiten bei Bedarf ergänzt werden können.
            - Wenn eine Zutat mit verschiedenen Einheiten in der Einkaufsliste auftaucht -> Datenbankabfrage, ob die benötigte Konversion für Zutat und Einheit existiert. 
                - Wenn ja -> Konversionsfaktor aus DB verwenden. 
                - Wenn nein -> OpenAI-API Call, um die Konversion zu ermitteln. Das Ergebnis wird in der DB gespeichert, damit es beim nächsten Mal direkt verfügbar ist.
        - Das passiert zur Laufzeit, wenn der User die Einkaufsliste öffnet.
    - Beim Editieren von Zutatennamen in der Einkaufsliste soll ein Warnhinweis angezeigt werden, dass das den entsprechenden Eintrag im Rezept ändert.
    - Zusätzlicher Button bei Zutaten in Einkaufsliste: Öffnet ein Infofenster mit allen Rezepten, die die Zutat enthalten, und den jeweiligen Mengen.

- [x] Fix problem with parsing: "2 Zehen Knoblauch" gets parsed to "1 Stück Knoblauch", which will sum up to too much Knoblauch in the shopping list. Change the API call so it can return fractal numbers for quantities.
- [x] Some ingredients (like fresh herbs) can appear in units of "Bund". These need to be converted to grams.
- [x] In the meal plan view, make the date appear under the meal plan name instead of beside it.

- [x] Suche für meal plans

- [x] date picker beim erstellen: einer für start- und enddatum zusammen

- [x] Archivfunktion für alte meal plans

- [x] KI-gestütztes Beautifying und cleaning (zB alt texte von bildern/bilder) von eingefügten Rezepttexten

- [x] Funktion für Menüplanung mit user-defined anzahl der gänge plus getränkebegleitung (abgeleitet von meal plan, aber mit gängen statt tagen)

- [x] Zusätzliches Feld im mealPlan für Sonstiges (Snacks, Getränke, Kaffee etc.)


- [x] Check for prompt hacking
- [x] Check for SQL injection at the database interaction level. That way, all queries are caught.

- [x] Make mobile version

- [x] Es sollte die Möglichkeit zum Filtern nach 0 Sternen geben


- [x] AI-Kosten-Tracking in DB: Pro AI Endpoint und User werden die Kosten und Anzahl der Aufrufe getrackt -> Admin-Account hat Admin-Tab mit eigenem Sidebar-Menü. Unter API-Kosten kann er eine detaillierte Aufstellung einsehen.

- [x] Auf aktuelle Modelle umsteigen (GPT 5.2 und GPT 5 mini).

- [x] Im Meal Plan: Spalte hinzufügen, die Grün/Gelb/Rot-Bewertung für Nährstoffe für diesen Tag anzeigt. Beim Hovern wird eine detaillierte Aufschlüsselung der Nährstoffe angezeigt. Überlege dir, wie wir das gut in die Mobile-Version integrieren können. Vielleicht als klickbares Popup?

- [x] Bild ändern funktioniert derzeit nur mit Bild entfernen, speichern, neues Bild hochladen, speichern. Es sollte möglich sein, direkt ein neues Bild hochzuladen und damit das alte zu ersetzen.

- [x] Bei einigen Inputs wird automatisch 1 gesetzt, wenn man die Zahl löscht. Das verhindert jedoch die Neueingabe einer Zahl, da beim Löschen immer sofort 1 kommt.

- [x] Gesamtbewertung Nährwerrte Rezepte: Sollte auf Idealportion bezogen sein.

- [x] Beim Parsen, egal aus welcher Quelle, sollten Informationen wie "Make-ahead" oder "Storage" oder Alternativen erkannt und am Ende des Rezepttextes  mit jeweiliger Überschrift ausgegeben werden.

- [x] Überarbeite die KI Prompts. In der User-facing UZutatenliste sollten Zutaten wire Salz und Pfeffer nicht entfernt werden, nur in der Einkaufslistenseitigen Zutatenliste. Außerdem sollten alle volumetrischen Einheiten in Gewichtseinheiten umgerechnet werden. Überlege dir, ob zur Umrechnung der Einheiten ein eigener API Call sinnvoll ist, damit die Umrechnungen in einer Datenbank gespeichert werden können und nicht jedes Mal neu berechnet werden müssen. Ich bilde mir ein, es gibt für die Einkaufsliste schon eine änhliche Datenbank. Sieh dir das an.

- [x] Ich möchte ein optionales Log pro User (ein-/ausschaltbar in den Einstellungen). Es soll alle abgehakten Rezepte und Portionsgrößen, normalisiert auf die Anzahl der Personen im jeweiligen Plan, enthalten. So könnte man am Ende jedes Monats einen Bericht generieren, der die Nährstoffaufnahme des Monats zusammenfasst. Ich möchte die Nährstoffe der Rezepte um Vitamine und Spurenelemente erweitern. Diese sollen nicht in der UI aufscheinen, aber im Hintergrund mitgeloggt werden. Du solltest die Vitamin- und Spurenelementeroutine ausführlch testen, damit sie plausible Werte ausspuckt. Brainstorme zunächst mit mir, welche Vitamine und andere Nährstoffe noch fehlen, implementiere dann die Erweiterung der Nährstoffe und dann das Log. Um die Berichtslegung kümmern wir uns in einem nächsten Schritt.

- [x] Lass uns an einer Berichtsfunktion arbeiten, die auf dem Log basiert. Es soll einen Monatsbericht geben, der die Nährstoffaufnahme des Monats zusammenfasst und mögliche Mängel aufzeigt. Er soll also sowohl Makros als auch Mikros abdecken. Überlege dir, welche Informationen in so einem Bericht sinnvoll wären und wie wir sie am besten visualisieren können. Dafür sollte es einen eigenen Tab auf der Website geben, wo der User sich jederzeit über den laufenden Monat und vergangene informieren kann. Außerdem soll einmal monatlich eine Benachrichtigung mit einem Link zum aktuellen Monatsbericht verschickt werden. In /opt gibt es einen Nachrichtenservice, den du dafür nutzen kannst.

- [x] Ich möchte einige Funktionen zum Skalieren von Rezeptmengen direkt in der Rezeptansicht hinzufügen:
    - Die Anzahl der Personen, für die das Rezept gedacht ist, soll editierbar sein. Die Zutatenmengen passen sich dann automatisch an.
    - Jede Zutatenmenge soll per Klick editierbar sein. Die restlichen Zutatenmengen passen sich dann automatisch an (Use-case: Ich habe genau 500 g Zucchini, und möchte wissen, wie ich die anderen Zutaten anpassen muss, um die Zucchini komplett zu verbrauchen).
    - Ein Klick auf "Empfohlene Portionsgröße: X× (XXX kcal) — klicken zum Anwenden" unten in der Nährstoffansicht soll die empfohlene Portionsgröße, multipliziert mit der Anzahl Personen im aktuellen Meal Plan, auf die Zutatenmengen anwenden.
    - Beim Schließen des Rezeptes soll der User gefragt werden, ob er die geänderte Menge in den jeweiligen Meal Plan-Eintrag übernehmen oder verwerfen möchte.

- [x] Füge der Rezeptansicht eine ausklappbare Detailansicht zu den Nährwerten hinzu, die die Vitamine etc. enthält.

- [x] Wir haben ja bereits Nährwerte für die Rezepte hinterlegt. Überlege dir einen sinnvollen Nutritional Score von 0-100 für die Rezepte, der auf den Nährwerten basiert. Dann implementiere die Möglichkeit, die Rezepte danach zu sortieren.

- [x] Favoriten sollten in der Rezepte Sidebar nicht automatisch immer ganz oben angezeigt werden. Sortiere standardmäßig nach Nutritional Score

- [x] Nutritional Score überprüfen. Er wirkt unzuverlässig. Evtl. nur auf Protein und kcal beschränken.

- [x] Nährwert-Scoring für Meal Plans: Berechne einen Score für den gesamten Meal Plan, der die Nährwerte aller Rezepte zusammenfasst. Zeige diesen Score in der Meal Plan Sidebar an. Der Score sollte auf den Nährwerten basieren und eine Gesamtbewertung von 0-100 liefern.

- [x] g Protein pro 100 kcal in den Rezeptkarten anzeigen.

- [x] Hinzufügen von einzelnen Mahlzeiten (keinen Rezepten): Wenn ich zu Mittag in die Kantine gehe, möchte ich trotzdem die Nährwerte für den Tag tracken können. Ich möchte also eine Mahlzeit hinzufügen können, die keine Rezepte enthält, sondern nur die Nährwerte. Dazu soll es eine KI-Funktion geben, die mir die Nährwerte für eine Mahlzeit schätzt, wenn ich ihr den Namen der Mahlzeit und die ungefähre Portionsgröße gebe. Die KI soll mir dann die Nährwerte für diese Mahlzeit zurückgeben, die ich dann in meinen Meal Plan einfügen kann. Das kann als Chat mit der KI implementiert werden, die mir die Nährwerte schätzt. Ich kann dann die geschätzten Nährwerte anpassen, bevor ich sie in meinen Meal Plan einfüge. Brainstorme zunächst mit mir, wie wir die KI-Funktion am besten implementieren können. Wir sollten auch überlegen, wie wir die Nährwerte für die Mahlzeiten in der Datenbank speichern und abrufen können.
    - [x] Nur für User janisch.stef@gmail.com eine Anbindung an diese Website: https://www.napopizza.at/campus mit Auswahlmöglichkeit eines der beiden Tagesmenüs für jeden Wochentag. Die KI soll die Nährwerte für das gewählte Menü schätzen und in den Meal Plan einfügen.


- [x] Meal Plan Auto-Optimizer
  Ein Button im Meal Plan, der für alle Einträge eines Tages die Portionsgrößen
  gleichzeitig optimiert — nicht einzeln pro Rezept, sondern so dass die
  Tagessumme die Ziele trifft. Rezept A bekommt 0.7×, Rezept B bekommt 1.2×,
  insgesamt passt der Tag.

- [x] Wochenplan-Scoring als Info-Button mit Popup
  Gesamtbewertung für die Woche: "Dein Wochenplan deckt 94% deiner Ziele — mit
  optimierten Portionen wären es 98%". Ein-Klick-Optimierung für den ganzen Plan.

- [x] Neue Funktion: Wokchenplaner (sid!) 
    Mit dem Wokchenplaner kann der User sich schnell Woks zusammenbauen, indem er aus einer Liste von Saucen, Beilagen und Zutaten auswählt. Dafür brauchen wir die neue Essenskategorie Saucen (Wok). Der User wählt eine Sauce aus, dann eine Beilage (Reis, Udon, Reisnudeln, Glasnudeln, etc.) und dann die Zutaten (entweder als Liste oder als Foto). Das ganze soll ähnlich wie die QuickMeals auch eine Historie mit Favoriten-Kombis haben. Die KI soll dann die Nährwerte für den zusammengestellten Wok schätzen und ein Rezept für den Meal Plan erstellen. Dieses gibt die Reihenfolge der Zutaten und die Bratdauer an. Der User kann dann die Portionsgröße anpassen, bevor er den Wok in seinen Meal Plan einfügt. Brainstorme zunächst mit mir, wie wir die KI-Funktion am besten implementieren können. Wir sollten auch überlegen, wie wir die Nährwerte für die Woks in der Datenbank speichern und abrufen können. Woksaucen sollen über das Rezept hinzufügen Menü automatisch als solche erkannt werden, damit sie in der Wok-Auswahl erscheinen. Überlege dir gut, wie du das möglichst benutzerfreundlich integrierst; die Oberfläche ist jetzt schon ziemlich vollgepackt. Teste die Saucenerstellung an folgenden Rezepten: https://www.hungryhuy.com/gochujang-sauce/#wprm-recipe-container-23191, https://www.daringgourmet.com/homemade-teriyaki-sauce/#recipe,https://jessicainthekitchen.com/thai-peanut-sauce-recipe/#recipe 

    - Füge außerdem noch Pad See Ew-Sauce hinzu: 2 tsp dark soy sauce ▢ 1 1/2 tbsp oyster sauce ▢ 1 tbsp light soy sauce (or all purpose, Note 3) ▢ 2 tsp white vinegar (plain white vinegar) ▢ 2 tsp sugar (any type)

- [x] Ergänze die Möglichkeit, dass Zutatenliste Unterüberschriften haben, wie in diesem Beispiel. Dann sollen die Zutatn in der User-Ansicht gruppiert sein und die Einkaufsliste soll die Unterüberschriften ignorieren und alle Zutaten in einer Liste zusammenfassen.
Zutaten (große Tarte)
Mürbteigboden (Pâte sablée)
113 g ungesalzene Butter (Zimmertemperatur)
60 g Staubzucker
1 Eigelb (Zimmertemperatur)
170 g glattes Mehl
½ TL Salz
Espresso (für alle Schichten)
3 doppelte Espressi à 18 g Kaffee → 43 g Espresso = 129 g gesamt
davon 93 g für die Espresso-Gel-Schicht
davon 36 g für die Kaffee-Milch-Schicht
Entkoffeinierter Kaffee (decaf) funktioniert ohne Qualitätsverlust.
Espresso-Gel-Schicht
93 g Espresso
2 Tropfen Salzlösung (20 % Salz : 80 % Wasser)
17 g Demerara-/brauner Zucker
150 g weiches Wasser (wie für Espresso)
0,45 g Iota-Carrageen
0,25 g Kappa-Carrageen
Kaffee-Milch-Schicht
220 ml Vollmilch
36 g Espresso
47 g Zucker
18 g Speisestärke (cornstarch)
Milchschaum-Schicht
170 ml Vollmilch
10 g Staubzucker
0,6 g Iota-Carrageen
Zum Servieren
Kakaopulver (oder Zimt)

- [ ] Nahrungsmittelunverträglichkeiten: Der User kann in den Einstellungen Unverträglichkeiten angeben, z.B. gegen Histamin, Nüsse, Laktose, Gluten oder FODMAPs. [...]
    - Histamin
    - Nüsse
    - Laktose
    - Gluten
    - FODMAPs