# Décision Android (lot 7, 08/12/2026)

Point de revue prévu par `docs/PLAN_APP_NATIVE_SWIFT.md` §7 : à la fin du lot 7, go/no-go entre trois
options (Kotlin jumeau de JoleneCore, maintien durable de la coquille Capacitor, Kotlin limité au
pointage terrain).

**Décision : maintien de la coquille Capacitor sur Android, sans chantier Kotlin, jusqu'au premier
seuil de réexamen du §5.** Décision prise par Claude sur délégation explicite de la fondatrice du
08/11/2026. C'est un choix technique et produit : aucune règle juridique exposée à l'utilisateur n'est
créée ou modifiée (hors HARD STOP n°4).

## 1. Données d'usage

Usage Android très faible, mesuré en production le 08/12/2026 (tokens push par plateforme, audits de
connexion, missions ouvertes) ; chiffres conservés hors du dépôt, qui est public. Deux constats
qualitatifs suffisent à la décision :

- l'usage de l'app native Android est très faible, et le nombre de tokens push Android ne reflète
  pas un nombre d'utilisateurs (un compte peut en porter plusieurs) ;
- le pointage terrain sur Android, seul cas d'usage qui justifierait du natif (pointage GPS et QR sur
  place, plan §9), reste marginal à cette date.

## 2. État réel de la coquille Android : front figé à la 1.0.8

- La coquille embarque le build web : `capacitor.config.ts` sert `webDir: 'dist'`, sans `server.url`
  distant (la ligne `url` n'existe qu'en commentaire, pour le développement local). La 1.0.8 (25)
  publiée sur Google Play exécute donc le front de son commit source, `aafc749be` du 25/11/2026 (tags
  `mobile-native-source-android-25` et `mobile-native-android-25`).
- **Aucune mise à jour OTA n'a jamais été publiée** : le dépôt n'a aucune release GitHub, alors que le
  client lit les archives signées sous `releases/download/` (`src/lib/mobileUpdates.ts`).
- **Le planificateur refuse aujourd'hui toute OTA** : `scripts/mobile/delivery-plan.mjs` exige un build
  store dès que le diff depuis `mobile-native-android-25` touche `ios`, `ios-native`, `android`,
  `package.json`, `package-lock.json`, `capacitor.config.ts`, `config`, `vite.config.ts` ou
  `scripts/mobile`, ou un fichier hors de `src/`, `public/`, `tests/`, `e2e/`, `docs/`. C'est le cas
  sur `main` depuis le lot 6, et ce lot en ajoute.
- Conséquence : les utilisateurs Android gardent le front du 25/11 face au serveur à jour. Une évolution
  qui touche à la fois le serveur et `src/` (par exemple #1206) n'atteint Android qu'au prochain build
  Google Play ; la compatibilité de l'ancien front avec le nouveau serveur se vérifie parcours par
  parcours.

## 3. Les trois options

Les coûts sont des estimations de Claude, en effort de réalisation et en charge récurrente, pas en
euros. Point de comparaison : l'app Swift compte environ 105 000 lignes de code de production
(JoleneCore 62 700, JoleneSupabase 11 000, JoleneDesign 5 200, app 26 000) et 94 000 lignes de tests ;
elle a été construite du 01/11 au 27/11/2026 (le plan prévoyait environ 25 semaines pour les lots 0 à
6), avec une recette sur appareil encore incomplète au 28/11 (`LOT6_PLAN.md` §2).

### A. Kotlin, jumeau de JoleneCore

- **Contenu** : réécriture native Android des parcours soignant et établissement terrain, JoleneCore
  servant de spécification (mêmes vecteurs golden, mêmes contrats RPC, mêmes identifiants
  d'accessibilité) ; push FCM v1 via `send-push` inchangé.
- **Coût initial** : du même ordre que l'app Swift, soit plusieurs semaines de travail continu
  (estimation : 4 à 8 semaines calendaires au rythme de novembre 2026), plus une recette sur
  plusieurs téléphones et une tablette Android, une fiche Play à refaire (captures, sécurité des
  données) et une reconnexion forcée de tous les utilisateurs Android.
- **Charge récurrente** : chaque évolution produit se fait trois fois (web, Swift, Kotlin), avec trois
  surfaces de preuve ; chaque correctif passe par la revue Google Play.
- **Gain** : parité d'expérience avec iOS, indépendance vis-à-vis de Capacitor.

### B. Maintien durable de la coquille Capacitor (retenue)

- **Contenu** : la coquille Android actuelle (`capacitor.config.ts`, plugins, wrappers `src/lib`, lane
  fastlane `android`, `android-native-recette.yml`), qui embarque le front au moment de son build.
- **Coût initial** : nul.
- **Charge récurrente, la vraie** : tant qu'aucune OTA ne peut partir (§2), **chaque évolution du front
  qui compte pour les utilisateurs Android exige une version Google Play** : PR de release (version,
  `versionCode`, notes), recette Android, `mobile-delivery.yml` en mode `native`, revue Google Play.
  L'autre voie est de rétablir un chemin OTA : après un nouveau build Google Play qui sert de runtime
  de base, revoir le planificateur pour ne compter comme natif, côté Android, que ce qui change le
  runtime Android (aujourd'hui, une modification sous `ios-native/`, `config/` ou `scripts/mobile/`
  bloque aussi l'OTA Android) ; suivi à ouvrir, hors de ce lot. S'y ajoutent les montées de
  version Capacitor et des plugins (8.x aujourd'hui), le niveau d'API cible exigé chaque année par
  Google Play (`targetSdkVersion` 36 aujourd'hui) et la compatibilité des pages mémoire de 16 Ko
  exigée pour les mises à jour à partir du 01/02/2027, non vérifiée à ce jour (`LOT6_PLAN.md` §4).
- **Limites** : l'expérience Android reste celle du site dans une WebView, différente de l'app iOS ;
  les wrappers `src/lib` gardent des branches iOS devenues mortes côté natif (Safari iOS les utilise
  encore).

### C. Kotlin limité au pointage terrain

- **Contenu** : écran de pointage natif (GPS, scan du code rotatif, journal des tentatives et reçus)
  dans la coquille, le reste restant web. Base : `Pointage/` et `Receipts/` de JoleneCore (environ
  4 700 lignes) et leurs vecteurs golden.
- **Coût initial** : estimation 1,5 à 3 semaines, dont une recette sur appareil obligatoire : le
  pointage est juridiquement sensible (plan §9).
- **Charge récurrente** : celle de B (le reste de l'app reste un front embarqué), plus deux mondes dans
  une même app (session Supabase partagée entre la WebView et le module natif, sans jamais exposer de
  refresh token côté web : contrainte du plan §9) et deux implémentations natives du pointage à tenir
  alignées avec le serveur.
- **Gain** : utile seulement si le pointage Android est réellement utilisé, ce qui n'est pas établi
  aujourd'hui (§1).

## 4. Recommandation et raisons

Option B. Les données ne justifient ni A ni C : un usage Android natif très faible, un pointage
terrain marginal sur Android. A et C ajoutent une base de code native à maintenir pour un usage qui n'existe
pas encore. B a un coût réel (une version Google Play pour chaque évolution du front qui compte, tant
qu'aucune OTA ne peut partir), mais ce coût est proportionnel à l'usage et ne crée aucun code de plus.
L'effort est mieux placé sur ce qui reste ouvert : recette sur iPhone des liens universels et du push
de production, mesure du crash-free, audit de connexion de l'app Swift (`LOT7.md` §6), et un build
Android de resynchronisation dès qu'une évolution du front doit atteindre les utilisateurs Android.

Conséquences : interdiction maintenue d'ajouter un plugin natif Android sans décision écrite ; gardes
`isNative()` du web conservées ; flows Maestro consultables au tag `archive/mobile-native-pilote` comme
base de scénarios si A ou C sont lancés plus tard.

## 5. Seuils de réexamen

La décision est rouverte au premier de ces événements :

1. **Usage natif** : au moins 15 comptes distincts avec un token push Android actif (`tokens_push`,
   `plateforme = 'ANDROID'`, `actif`).
2. **Terrain** : un établissement réel publie des missions deux mois de suite, ce qui ouvre le pointage
   sur place ; réexaminer alors en priorité l'option C.
3. **Technique** : un blocage de la coquille sans correctif Capacitor ou plugin sous 30 jours (refus
   Google Play, exigence des pages de 16 Ko non tenue, plugin abandonné).
4. **Livraison** : plus d'une version Google Play par mois imposée par les seules évolutions du front,
   sans chemin OTA rétabli.
5. **Date** : au plus tard le 08/06/2027.

Le réexamen refait les lectures du §1, hors du dépôt, et chiffre de nouveau les trois options.
