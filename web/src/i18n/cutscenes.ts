// Subtitle / title-card strings for the film sequences in render/cutscenes.ts.
// Merged automatically into the main i18n tables (see i18n/index.ts).
// Every key exists in both languages. {score}, {level} and {hero} are params.

const en: Record<string, string> = {
  // --- intro ---
  'cs.intro.title': 'The Golden Paddle',
  'cs.intro.subtitle': 'The greatest brick-breaking tournament of all time',
  'cs.intro.hero.rocco': "Ahh, the smell of popcorn and high scores. Who's ready for the Golden Paddle?",
  'cs.intro.hero.pip': 'Splendid! I have polished my flippers especially for the tournament.',
  'cs.intro.hero.hedda': "Tournament night! I've chewed this gum for luck since breakfast.",
  'cs.intro.hero.olle': 'Hej hej! I brought cinnamon buns for everyone who loses. So, everyone.',
  'cs.intro.2': 'Tournament\'s cancelled, pal. This arcade belongs to the Boss now.',
  'cs.intro.3': "I bought every arcade in the land! They're banana-themed tax offices now. Bwahaha!",
  'cs.intro.4': 'Paperwork is due Tuesday. In triplicate.',
  'cs.intro.5': 'No way! We play you for it — winner takes the Golden Paddle!',
  'cs.intro.6': 'Fine! But first you must beat my henchmen. Good luck, tiny tax-payer!',
  'cs.intro.go': "Let's break some bricks!",
  'cs.fight': 'FIGHT!',

  // --- boss intros ---
  'cs.bossIntro.bruno.1': "Nobody gets past Bruno. Nobody. I'm a professional bouncer.",
  'cs.bossIntro.bruno.2': "…Mum? Not now, Mum! I'm at work! Yes, I'm wearing my scarf.",
  'cs.bossIntro.purrsula.1': 'Welcome to my circus, darling. Tonight, YOU are the clown.',
  'cs.bossIntro.purrsula.2': 'Prepare to — hrk — hrrk — excuse me. Hairball. Very elegant.',
  'cs.bossIntro.hootsworth.1': 'Ahem. Class is in session. Today\'s subject: losing.',
  'cs.bossIntro.hootsworth.2': 'Pop quiz! What has four corners and is about to be smashed? Hoo knows!',
  'cs.bossIntro.kongo.1': 'You beat my henchmen?! Then I shall crush you myself! With style!',
  'cs.bossIntro.kongo.2': 'Sir, this counts as your three o\'clock smashing appointment.',

  // --- boss defeats ---
  'cs.bossDefeat.bruno.1': '…My shades! Without them everyone can see my big puppy eyes. Can we still be friends?',
  'cs.bossDefeat.bruno.2': 'Good boy. Say hi to your mum from me.',
  'cs.bossDefeat.purrsula.1': 'My hat! My dignity! My — hrrk — another hairball. This is the worst night of my nine lives.',
  'cs.bossDefeat.purrsula.2': "Eight more lives to go. Maybe try a lint roller?",
  'cs.bossDefeat.hootsworth.1': 'Most irregular! I suppose I must grade that… B-minus. For effort!',
  'cs.bossDefeat.hootsworth.2': 'A B-minus? That was an A-plus smash and you know it!',
  'cs.bossDefeat.kongo.1': 'My crown! My arcades! My banana empire! This is… taxing.',
  'cs.bossDefeat.kongo.2': 'I quit. Also, you\'re bankrupt. Have a lovely day, sir.',

  // --- victory ---
  'cs.victory.title': 'Champion!',
  'cs.victory.sub': 'The Golden Paddle is yours!',
  'cs.victory.1': 'The arcades are free! Games for everyone, and no more banana taxes!',
  'cs.victory.2': 'Fine, fine. Can I at least keep the robe? It\'s very comfy.',
  'cs.victory.3': 'My mum says I can stay out till nine. Let\'s party!',
  'cs.victory.4': 'Upon reflection, I am raising your grade. A-minus. Don\'t get cocky.',
  'cs.victory.5': 'I shall now perform a celebratory dance. Without hairballs. Probably.',
  'cs.victory.6': 'I have filed the paperwork. You are officially awesome.',
  'cs.theEnd': 'The End',
  'cs.victory.score': 'Final score: {score}',

  // --- game over ---
  'cs.gameOver.title': 'Game Over',
  'cs.gameOver.score': 'Score: {score}',
  'cs.gameOver.1': 'There, there. Here is a tissue. And an invoice for the tissue.',
  'cs.gameOver.hero.rocco': "Pfft. I was just warming up. Insert coin — I'm going again!",
  'cs.gameOver.hero.pip': 'Most undignified. Right, flippers up — once more, with feeling!',
  'cs.gameOver.hero.hedda': "Ugh, my gum lost its flavour. New gum, new game. Let's go!",
  'cs.gameOver.hero.olle': 'Oj. Time for a fika break… then we try again!',

  // --- level clear ---
  'cs.levelClear.title': 'Level Clear!',
  'cs.levelClear.sub': 'Level {level} smashed to bits',
};

const sv: Record<string, string> = {
  // --- intro ---
  'cs.intro.title': 'Gyllene Paddeln',
  'cs.intro.subtitle': 'Tidernas största tegelkrossarturnering',
  'cs.intro.hero.rocco': 'Ahh, doften av popcorn och rekord. Vem är redo för Gyllene Paddeln?',
  'cs.intro.hero.pip': 'Utmärkt! Jag har putsat mina fenor alldeles särskilt inför turneringen.',
  'cs.intro.hero.hedda': 'Turneringskväll! Jag har tuggat det här tuggummit för tur sen frukost.',
  'cs.intro.hero.olle': 'Hej hej! Jag tog med kanelbullar till alla som förlorar. Alltså alla.',
  'cs.intro.2': 'Turneringen är inställd, kompis. Hallen tillhör Bossen nu.',
  'cs.intro.3': 'Jag har köpt varenda spelhall i landet! Nu är de banan-skattekontor. Bwahaha!',
  'cs.intro.4': 'Blanketterna ska in på tisdag. I tre exemplar.',
  'cs.intro.5': 'Aldrig! Vi spelar om saken — vinnaren tar Gyllene Paddeln!',
  'cs.intro.6': 'Visst! Men först måste du slå mina hantlangare. Lycka till, lilla skattebetalare!',
  'cs.intro.go': 'Nu krossar vi tegel!',
  'cs.fight': 'KÖR!',

  // --- boss intros ---
  'cs.bossIntro.bruno.1': 'Ingen kommer förbi Bruno. Ingen. Jag är professionell dörrvakt.',
  'cs.bossIntro.bruno.2': '…Mamma? Inte nu, mamma! Jag är på jobbet! Ja, jag har halsduken på mig.',
  'cs.bossIntro.purrsula.1': 'Välkommen till min cirkus, älskling. I kväll är det DU som är clownen.',
  'cs.bossIntro.purrsula.2': 'Förbered dig på att — hrk — hrrk — ursäkta. Hårboll. Mycket elegant.',
  'cs.bossIntro.hootsworth.1': 'Ehem. Lektionen har börjat. Dagens ämne: att förlora.',
  'cs.bossIntro.hootsworth.2': 'Överraskningsförhör! Vad har fyra hörn och ska snart krossas? Uhu, vem vet!',
  'cs.bossIntro.kongo.1': 'Du slog mina hantlangare?! Då krossar jag dig själv! Med stil!',
  'cs.bossIntro.kongo.2': 'Herrn, det här räknas som ert krossmöte klockan tre.',

  // --- boss defeats ---
  'cs.bossDefeat.bruno.1': '…Mina brillor! Nu ser alla mina stora valpögon. Kan vi fortfarande vara kompisar?',
  'cs.bossDefeat.bruno.2': 'Duktig vovve. Hälsa din mamma.',
  'cs.bossDefeat.purrsula.1': 'Min hatt! Min värdighet! Min — hrrk — en hårboll till. Värsta kvällen på alla mina nio liv.',
  'cs.bossDefeat.purrsula.2': 'Åtta liv kvar. Testa en klädrulle kanske?',
  'cs.bossDefeat.hootsworth.1': 'Högst oegentligt! Jag antar att jag måste betygsätta det där… B-minus. För ansträngningen!',
  'cs.bossDefeat.hootsworth.2': 'B-minus? Det där var en A-plus-smash och det vet du!',
  'cs.bossDefeat.kongo.1': 'Min krona! Mina spelhallar! Mitt bananimperium! Det här är… beskattande.',
  'cs.bossDefeat.kongo.2': 'Jag säger upp mig. Dessutom är ni i konkurs. Ha en fin dag, herrn.',

  // --- victory ---
  'cs.victory.title': 'Mästare!',
  'cs.victory.sub': 'Gyllene Paddeln är din!',
  'cs.victory.1': 'Spelhallarna är fria! Spel åt alla, och inga fler banan-skatter!',
  'cs.victory.2': 'Okej då. Får jag åtminstone behålla morgonrocken? Den är så mysig.',
  'cs.victory.3': 'Mamma säger att jag får vara ute till nio. Nu festar vi!',
  'cs.victory.4': 'Vid närmare eftertanke höjer jag ditt betyg. A-minus. Bli inte kaxig.',
  'cs.victory.5': 'Jag ska nu framföra en segerdans. Utan hårbollar. Förmodligen.',
  'cs.victory.6': 'Jag har lämnat in blanketterna. Ni är officiellt grymma.',
  'cs.theEnd': 'Slut',
  'cs.victory.score': 'Slutpoäng: {score}',

  // --- game over ---
  'cs.gameOver.title': 'Game Over',
  'cs.gameOver.score': 'Poäng: {score}',
  'cs.gameOver.1': 'Såja, såja. Här är en näsduk. Och en faktura för näsduken.',
  'cs.gameOver.hero.rocco': 'Pff. Jag höll bara på att värma upp. Stoppa i ett mynt — en gång till!',
  'cs.gameOver.hero.pip': 'Högst ovärdigt. Nåväl, fenorna upp — en gång till, med känsla!',
  'cs.gameOver.hero.hedda': 'Usch, tuggummit har tappat smaken. Nytt tuggummi, nytt spel. Kör!',
  'cs.gameOver.hero.olle': 'Oj. Dags för fikapaus… sen försöker vi igen!',

  // --- level clear ---
  'cs.levelClear.title': 'Bana klar!',
  'cs.levelClear.sub': 'Bana {level} krossad i småbitar',
};

export const cutsceneStrings: { en: Record<string, string>; sv: Record<string, string> } = { en, sv };
