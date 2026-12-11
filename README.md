# KI-Bildvergleich – Ein Prompt. Vier Modelle. Drei Jahre.

Derselbe Prompt in Midjourney V4 (Jänner 2023) und in den Modellen von heute:
Midjourney V8.2, ChatGPT und Gemini. Statische Seite, ausgeliefert als
Cloudflare Worker (Static Assets). Kein Framework, kein Build-Schritt für den Code.

## Aufbau

```
public/
  index.html, styles.css, app.js   App (Übersicht, Detail, Slider, Lightbox)
  data/gallery.json                ALLE Inhalte: Modelle + Prompts
  images/<prompt-id>/<model-id>.webp      Bild (max. 1600 px)
  images/<prompt-id>/<model-id>-sm.webp   Vorschau (max. 640 px)
originals/                         Originalbilder (nicht im Git, siehe .gitignore)
scripts/build-images.mjs           originals/ → public/images/ (WebP)
wrangler.jsonc                     Cloudflare-Konfiguration
```

## Neuen Prompt hinzufügen

1. Originale ablegen: `originals/<prompt-id>/<model-id>.png` (oder .jpg)
   z. B. `originals/robot-cafe/mj-v4.png`, `originals/robot-cafe/gemini.jpg`
2. Bilder umwandeln:
   ```
   npm install        # nur beim ersten Mal
   npm run images
   ```
   Das Skript meldet am Ende, ob zu jedem Eintrag in `gallery.json` ein Bild existiert.
3. In `public/data/gallery.json` unter `prompts` einen Eintrag ergänzen:
   ```json
   {
     "id": "robot-cafe",
     "title": "Roboter im Kaffeehaus",
     "prompt": "…exakter Prompt…",
     "images": ["mj-v4", "mj-v8-2", "chatgpt", "gemini"]
   }
   ```
   `images` listet nur die Modelle, für die es ein Bild gibt.
4. Committen und pushen – Cloudflare deployt automatisch (siehe unten).

## Neues Modell hinzufügen

In `gallery.json` unter `models` einen Eintrag ergänzen (Reihenfolge = Reihenfolge
in der App, am besten chronologisch):

```json
{ "id": "flux-2", "name": "FLUX", "version": "2", "maker": "Black Forest Labs", "date": "2027-03-01", "color": "#c98fb0" }
```

Danach die Bilder als `originals/<prompt-id>/flux-2.png` ablegen und `npm run images`.

`"current": true` markiert die heutigen Vergleichsmodelle. Sie erscheinen bei jedem Prompt,
auch ohne Bild. Alte Ausgangsmodelle (Midjourney V3/V4/V5) erscheinen nur dort, wo es ein Bild gibt.

Bekommt ein Anbieter ein neues Modell (z. B. Gemini Nano Banana 2 → 3), beim alten Eintrag
`"current": true` entfernen und den neuen Eintrag mit `"current": true` anlegen. Die alten Bilder
bleiben sichtbar und lassen sich in der Zeitleiste mit dem Nachfolger vergleichen.

`npm run images` schreibt zusätzlich `public/data/dims.json` (Breite/Höhe je Bild). Die App
braucht die Datei für den Vergleichsrahmen und die Großansicht, also mit committen.
Am besten alle Bilder in 1:1 erzeugen. Bei unterschiedlichen Formaten schneidet der
Schieberegler beide Bilder auf 1:1 zu, die Großansicht zeigt immer das ganze Bild.

## Verweigert und Hinweise

Pro Prompt optional:

```json
"refused": ["chatgpt"],
"notes": { "mj-v8-2": "Mit gekürzter Prompt-Fassung erzeugt" }
```

`refused` zeigt statt des Bildes „Anfrage vom Modell verweigert“. `notes` erscheint unter dem Bild.
Für ChatGPT und Gemini ist `version` leer – bei Bedarf eintragen, die App zeigt sie dann an.

## Lokal ansehen

```
npm run dev        # http://localhost:8787
```

## Deploy

### Einmalig: GitHub
```
git init
git add .
git commit -m "KI-Bildvergleich: erste Version"
git branch -M main
git remote add origin https://github.com/andischwaiger87-oss/ai-image-compare.git
git push -u origin main
```

### Einmalig: Cloudflare mit GitHub verbinden (empfohlen)
Cloudflare Dashboard → **Workers & Pages** → **Create** → **Import a repository** →
`ai-image-compare` wählen. Build command leer lassen, Deploy command `npx wrangler deploy`.
Ab dann wird jeder Push auf `main` automatisch veröffentlicht.

### Alternativ: direkt vom Rechner
```
npx wrangler login
npm run deploy
```

## Bewertungen (`public/data/ratings.json`)

Jedes Bild hat fünf Noten von 1 bis 5: `t` Prompt-Treue, `v` Verständnis, `i` Interpretation, `a` Ästhetik, `q` Technik, dazu `note` (kurze Begründung).
`by: "andi"` markiert geprüfte Noten. Die Beste Umsetzung je Prompt und die Rangliste rechnet die App selbst.

Korrigieren: Seite einmal mit `#/andi` öffnen (schaltet den Andi-Modus ein), dann „Funktionen“ → „Bewertungen bearbeiten“. Änderungen bleiben im Browser.
Danach „Bewertungen exportieren“, die Datei `ratings.json` nach `public/data/` legen, committen, pushen.

## Zusatzfunktionen

Standardmäßig aus, über „Funktionen“ einschaltbar: Vergleichsregler, Zeitreise abspielen, Bewertung im Detail.
Nur im Andi-Modus (`#/andi`, beenden im Funktionen-Fenster): Bewertungen bearbeiten, Feedback an Claude. Das ist ausgeblendet, nicht geschützt. Notizen und Korrekturen bleiben im Browser.
Feld `short` bei einem Modell (z. B. „NB 3“) ist die Kurzform für die Modellleiste am Handy.
