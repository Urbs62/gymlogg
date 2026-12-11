# gymlogg
Files for my Gym App Ett Pass Till

## Ett Pass Till 2.0 på VPS

Appen hämtar stationer, planer och historik från servern. Träningspass som
pågår finns i minnet tills servern har bekräftat sparningen. Vid avbrott kan
du försöka spara igen från samma sida.

Öppna Historik och tryck på **Exportera ALLT (JSON)**. På iPhone hämtar det
första trycket en backup från servern. Tryck sedan på **Dela backup (JSON)**
och välj **Spara i Filer**. Nedladdning och manuell kopiering finns också.
JSON-import visar en förhandsgranskning och ber om bekräftelse innan
serverns data ersätts.

Produktionsversion 2.0.0 finns på [gym.sandlund.org](https://gym.sandlund.org).
Logga in med det separata GymLogg-kontot. På iPhone öppnar du sidan i Safari,
lägger till den på hemskärmen och startar appen från den nya ikonen. Ägaren
verifierade att appen öppnas fristående, att ett pass sparat på iPhone visas
i Historik och att en JSON-backup går att spara och öppna i Filer.

Appen kräver en anslutning. Se [server, migrering och återställning](vps/README.md).

### Planerat för 2.1.0

- Lägg till en knapp för att hämta senaste data manuellt.
- Utvärdera automatisk uppdatering när appen återupptas, med bevarade
  osparade ändringar och pågående pass.

I 2.0.0 visas ändringar från andra enheter när appen öppnas på nytt.

## Historisk dokumentation för GitHub Pages-versionen

Stationer kan vara styrka eller kondition. Äldre stationer utan typ räknas som
styrka. Konditionsstationer använder manuellt angiven tid (timmar/minuter/sekunder),
distans i kilometer och en valfri kommentar. Målvärden kan anges i passet och
justeras under träningen utan att ändra passets mål.

All data sparas i befintliga localStorage-nycklar. Konditionshistorik sparar
`type: "cardio"`, `hours`, `minutes`, `seconds`, `distanceKm` och `comment`.
JSON-backup och CSV-export/import inkluderar konditionsvärden; äldre filer fungerar
fortfarande. Ingen migrering eller rensning av användardata krävs.

Kör regressionstester med `node --test app.test.cjs` (Node.js 20+). Testerna kör
appens händelsehanterare med en DOM-fixtur och isolerad localStorage.

## Komplett JSON-backup, inklusive iPhone

Tryck på **Exportera ALLT (JSON)** under Historik. När fildelning stöds öppnas
enhetens delningsruta. På iPhone: välj **Spara i Filer**, välj mapp och bekräfta.
Kontrollera därefter filen i Filer. Att delningen avslutats utan fel bevisar inte
att en fil sparats. Avbruten delning och fel visas i appen; ingen nedladdning
startas automatiskt efter avbruten eller misslyckad delning.

Om fildelning inte stöds begär appen en vanlig nedladdning. Knappen **Ladda ner
backup (JSON)** ger även möjlighet att försöka separat efter delning. Kontrollera
Hämtningar/Filer; webbläsaren rapporterar inte om filen faktiskt sparades. Om
inget händer finns hela innehållet under **Visa backuptext för manuell kopiering**.
Kopiera i så fall hela texten till en fil med ändelsen `.json`.

Backupen innehåller `stations`, `plans`, `history`, `settings`, appversion och
exporttid. `settings` innehåller eventuella övriga `ept_`-nycklar. Appen har för
närvarande ingen separat inställningsmodell. `localStorage` innehåller dessutom
exakta råvärden för alla `ept_`-nycklar, även sådana som inte kan tolkas som JSON.
Andra appars nycklar på samma ursprung exporteras inte. Export ändrar inga lokala
data. Befintlig JSON-import läser stationer, pass och historik som tidigare;
extra inställnings- och rådatanycklar bevaras i filen men återställs inte av den
nuvarande importfunktionen. CSV-funktionen påverkas inte av denna exportändring.

### Orsak och teknisk lösning

I den tidigare committade koden låg registreringen av JSON-exportknappen inne i
CSV-importens händelsehanterare. Knappen saknade därför funktion innan en CSV-fil
importerats. Registreringen ligger nu på toppnivå. Den tidigare nedladdningen
återkallade dessutom blob-URL:en direkt efter ett syntetiskt klick och saknade
återkoppling. Detta gav inget tillförlitligt besked vid misslyckad nedladdning.
Den exakta orsaken på en viss iPhone måste bekräftas där.

Exporten provar `navigator.canShare({files})` och använder `navigator.share`
direkt från knapptrycket utan föregående asynkront arbete. Filen heter
`ett-pass-till-backup.json`; om JSON-MIME inte stöds för delning provas samma
filnamn och innehåll med `text/plain`. Om ingen variant stöds används
nedladdningsvägen. Blob-URL:er behålls medan sidan är öppen, inklusive vid
återgång från sidcache, i stället för att återkallas direkt efter klicket.
Efter ett delningsfel kräver nedladdningen ett nytt tryck, med ny användaraktivering.

Referenser: [Web Share-specifikationen](https://www.w3.org/TR/web-share/) och
[WebKits beskrivning av användaraktivering](https://webkit.org/blog/13862/the-user-activation-api/).

### Manuell verifiering på iPhone

1. Kör via HTTPS och öppna den uppdaterade appen i det läge där befintliga data
   syns. Kontrollera antal stationer, pass och historikrader före export.
   Safari och hemskärmsappen kan ha olika lagringskontext: exportera där datan finns.
2. Tryck på **Exportera ALLT (JSON)**. Kontrollera delningsrutan, välj **Spara i
   Filer**, spara och öppna filen i Filer. Kontrollera att den går att tolka som
   JSON och att `stations`, `plans`, `history` samt eventuella `settings` stämmer.
   Kontrollera svenska tecken, kommentarer och både styrke- och konditionsposter.
3. Upprepa exporten och avbryt delningsrutan. Kontrollera att avbrottet visas,
   att ingen automatisk nedladdning startar och att exportknappen fungerar igen.
4. Prova **Ladda ner backup (JSON)**. Kontrollera Hämtningar/Filer. Om webbläsaren
   inte sparar filen, öppna backuptexten och kontrollera att hela texten går att
   markera och kopiera. Statusen ska aldrig påstå att filen säkert är sparad.
5. Upprepa i både Safari och installerad hemskärmsapp, även med en stor historik.
   Bakgrundslägg och återgå till appen under delning och kontrollera återkopplingen.
6. Ladda om appen och bekräfta att ursprungliga stationer, pass och historik finns
   kvar. Prova återimport av filen endast i en separat testprofil/enhet; befintlig
   import ersätter data efter bekräftelse. Skriv inte över originaldata för testet.

Automatiska tester simulerar delning, avbrott, nekad delning, saknat API,
MIME-fallback, nedladdning, lagringsfel och dataoförändring. De kan inte bekräfta
iOS delningsruta eller att en fil faktiskt hamnat i Filer.
# Historik och efterregistrering

I Historik visas alla registrerade pass med senaste träningsdatum först. Välj ett
pass för att se stationerna och ta bort just det passet efter bekräftelse.
”Registrera tidigare pass” öppnar ett formulär med datum, befintligt pass,
justerbar total tid och redigerbara stationsvärden. Styrkevärden hämtas från
planen; saknade värden lämnas tomma. Kondition registreras med timmar, minuter,
sekunder, kilometer och valfri kommentar.

Lagringen använder fortfarande `ept_history_v1` med en rad per station. Nya pass
har gemensamt `sessionId`, `planId` och `durationMin`; även vanlig träning sparar
nu sin beräknade total tid. Ingen migrering eller återställning krävs. JSON-backup
bevarar dessa fält och återställer även medföljande appinställningar.

Äldre rader grupperas enligt tidigare regel: exakt datum/tid och passnamn.
Separata äldre pass med identiska värden kan därför inte skiljas åt. Saknad äldre
träningstid kan inte återskapas. Efterregistrering väljer en dag, inte klockslag;
datumet lagras med lokal tid 12:00 för att behålla befintligt datumformat.

Kör `node --test app.test.cjs`. Testerna använder en minimal DOM-fixtur och kör
appens riktiga händelsehanterare, localStorage-flöden och JSON-import/export.
Visuell kontroll i riktig webbläsare ingår inte i dessa tester.
