# Distribution mobile

Les livraisons mobiles sont **exclusivement manuelles**. Un merge sur `main`,
un déploiement Vercel ou la fin d'un contrôle ne déclenche ni build de distribution,
ni soumission aux stores, ni publication OTA. Les builds de vérification CI,
les tests et les déploiements web/backend continuent normalement.

Depuis le lot 6 (`docs/mobile-swift/DECISIONS_LOT6.md`), chaque plateforme a sa chaîne, et
ce document est scindé en deux parties : **iOS, app Swift** (partie 1) et **Android, coquille
Capacitor** (partie 2). Les règles communes suivent.

| Plateforme | Envoi | Soumission | OTA |
|---|---|---|---|
| iOS, app Swift (`ios-native/`) | `ios-native-testflight.yml` (`docs/mobile-swift/TESTFLIGHT.md`) | `ios-native-app-store.yml` (`docs/mobile-swift/APP_STORE.md`) | aucune (Apple 2.5.2) |
| Android, coquille Capacitor (`android/`) | `mobile-delivery.yml`, mode `native` | même run, Google Play | `mobile-delivery.yml`, mode `ota` |

La coquille Capacitor iOS (`ios/`, 1.0.7 build 24) n'est plus livrée depuis le lot 6 et son
dossier est retiré du dépôt depuis le lot 7 (`docs/mobile-swift/LOT7.md`, tag
`archive/ios-capacitor`, procédure de retour arrière).

## Règles communes

`config/mobile-release.json` est scindé par plateforme : la section `ios` porte la version de
l'app Swift et son build minimal, la section `android` la version et le `versionCode` de la
coquille. `npm run check:mobile-version` vérifie l'alignement avec `ios-native/Config/Base.xcconfig`
et `android/app/build.gradle`, et refuse tout fichier suivi par git sous `ios/` hors procédure de
retour arrière. Un résidu local non suivi (ancien `npx cap sync`, Pods) n'est pas livré : il ne
donne qu'un avertissement, avec la consigne pour le retirer (`git status --ignored ios`, puis
supprimer le dossier).

Les tags sont scindés et aucun n'exige l'autre plateforme (détail dans chaque partie). Les tags
communs `mobile-native-20` à `mobile-native-24` restent comme historique. Les tags
`archive/…` (lot 7) ne sont pas des tags de livraison.

« Soumis », « approuvé » et « disponible dans le store » sont des états distincts ; les tags de
livraison prouvent la soumission, pas sa validation. `mobile-store-status.yml` lit l'état des deux
stores en lecture seule.

## Partie 1 — iOS, app Swift (`ios-native/`)

- **Envoi TestFlight interne** : `ios-native-testflight.yml`, lancé à la main sur `main`. Il archive
  la cible `Jolene`, exporte avec `ios-native/ExportOptions-AppStore.plist` (déplacé de `ios/` au
  lot 7, contenu identique) et envoie aux testeurs internes ; le numéro de build est attribué à
  l'envoi, au moins `ios.minimumBuildNumber`. Mode d'emploi et gardes : `docs/mobile-swift/TESTFLIGHT.md`.
- **Soumission à la revue Apple** : `ios-native-app-store.yml`, d'un build déjà traité sur
  TestFlight, en mode `verifier` puis `soumettre` avec la phrase de confirmation. Le tag
  `mobile-native-ios-N` consigne la soumission du build `N`. Détail : `docs/mobile-swift/APP_STORE.md`.
- **Aucune OTA** : un correctif iOS est toujours une nouvelle version soumise (Apple 2.5.2) ; le
  planificateur de `mobile-delivery.yml` refuse iOS.
- **Retour arrière** : par défaut une 2.0.x Swift corrigée ; en dernier recours la coquille Capacitor
  restaurée depuis le tag `archive/ios-capacitor` (`docs/mobile-swift/LOT7.md` §5, non testé).
- **Secrets** : voir « Secrets nécessaires », section Apple.

## Partie 2 — Android, coquille Capacitor (`android/`)

Le reste de ce document décrit `mobile-delivery.yml`, qui ne livre qu'Android.

Le workflow `mobile-delivery.yml` attend Validate PR, Playwright, Lighthouse,
Android native simulation et Vercel, sur le même commit de `main`.
Il ignore les PR et un commit dépassé par un main
plus récent. Les secrets de signature ne sont accessibles qu'aux jobs de livraison.

Tags Android : `mobile-native-source-android-N` fige le commit d'une livraison Android dès son
début, `mobile-native-android-N` consigne sa soumission à Google Play et sert de base aux OTA.

### Nouveau build Android

Incrémenter la section `android` de `config/mobile-release.json`, `versionCode` et
`versionName` de `android/app/build.gradle`, et écrire le changelog Android
(`fastlane/metadata/android/fr-FR/changelogs/<versionCode>.txt`). Après recette,
revue fraîche et merge, lancer explicitement le workflow sur `main` avec le mode
`native`. Ce lancement construit le bundle signé et le soumet à Google Play.
Le mode par défaut `check` vérifie les prérequis sans construire ni publier.
Un workflow désactivé doit être réactivé seulement après présence de ces déclencheurs
manuels sur `main` ; sa réactivation ne constitue pas un lancement.
Google suit le réglage de publication gérée du compte. Aucun délai de validation
des stores n'est garanti par cette automatisation.

Un workflow vert peut ne rien livrer : consulter le résumé `Delivery` pour
identifier `native`, `ota` ou `none` et le commit concerné. Sans nouvel incrément
de version native ni correction compatible revue `mobile:ota`, aucun build
n'est soumis.

Le bundle AAB est conservé 30 jours dans les artefacts GitHub, pas dans les releases
publiques. Google Play est interrogé avant chaque nouvel upload pour réutiliser un
`versionCode` déjà reçu. Un échec après upload mais avant soumission reste
une erreur visible à examiner ; il n'est jamais présenté comme une livraison.

### Correctifs compatibles sans nouveau téléchargement du store (Android seul)

Le build 20 introduit le client Capawesome Live Update, auto-hébergé sur GitHub
Releases. Il faut donc installer cette version native une première fois.

Le mode manuel `ota` publie seulement un correctif compatible. Il ne se transforme
jamais en build natif si le runtime requis manque. Un merge, même avec le label,
ne publie rien automatiquement.

Aucune OTA n'a été publiée à ce jour (aucune release `mobile-ota-N`) : la coquille Android
embarque le build web de sa version Google Play (`webDir: 'dist'`, pas de `server.url`), son
front est celui de son commit source. La 1.0.9 (`versionCode` 26), publiée sur Google Play le
10/12/2026, exécute le front de `546828adb` (tags `mobile-native-source-android-26` et
`mobile-native-android-26`) ; la 1.0.10 (`versionCode` 27), préparée le 10/12/2026, est envoyée à
Google Play le 10/12/2026 à 22:26 UTC (run `mobile-delivery` 48660944123) ; état publié sur la piste production
(`RELEASE_LIFECYCLE_STATE_PUBLISHED`) relu le 11/12/2026 à 06:29 UTC (run `mobile-store-status` 48728694119),
date de publication par Google non connue ; elle exécute le front de `c4a848244` (tags
`mobile-native-source-android-27` et `mobile-native-android-27`). La 1.0.11 (`versionCode` 28), préparée le
13/12/2026, est envoyée à Google Play le 13/12/2026 à 06:44 UTC (run `mobile-delivery` 49077655642) ; relue en
revue (`RELEASE_LIFECYCLE_STATE_IN_REVIEW`) à 06:46 UTC (run `mobile-store-status` 49078297472), puis publiée sur
la piste production (`RELEASE_LIFECYCLE_STATE_PUBLISHED`) à 12:29 UTC (run 49109652232), date de publication par
Google non connue ; elle exécute le front de `75b05f2f6` (tags `mobile-native-source-android-28` et
`mobile-native-android-28`), donc sans #1246, mergée ensuite. Le planificateur refuse toute OTA depuis
`mobile-native-android-27` dès le premier commit de
`main` qui suit la 1.0.10 (#1230, 11/12/2026, qui touche `ios-native/` et `scripts/mobile/`), depuis
`mobile-native-android-26` dès #1213 (08/12/2026, qui touche `.github/`), et depuis
`mobile-native-android-25` dès #1185 (25/11/2026). Conditions exactes et inventaires de
compatibilité des fronts de la 1.0.8, de la 1.0.9 et de la 1.0.10 : `docs/mobile-swift/DECISION_ANDROID.md` §2.

Une OTA ne vise qu'Android : iOS natif est refusé avant tout contrôle, dans tous les modes. La
base est le tag `mobile-native-android-N`, N étant le `versionCode` de `config/mobile-release.json`
au commit lancé. Dans l'ordre de `scripts/mobile/delivery-plan.mjs`, le mode `ota` :

1. rend `none` sans soumission Google Play consignée pour ce N ;
2. est refusé, en erreur, sur un runtime que la coquille iOS a aussi porté (build 24 ou moins) :
   le client ne compare que le bundle, la version et le build, le manifeste atteindrait donc les
   iPhone restés en 1.0.7 (sans objet depuis la 1.0.8) ;
3. rend `none` si le commit lancé n'est pas le merge d'une PR étiquetée `mobile:ota` ;
4. est enfin refusé, en erreur, dans chacun des cas suivants.

- **chemin natif, de configuration ou de dépendance** : un fichier modifié depuis la base sous
  `ios/` (y compris sa suppression au lot 7), `ios-native/`, `android/`, `config/`,
  `scripts/mobile/`, ou `package.json`, `package-lock.json`, `capacitor.config.ts`,
  `vite.config.ts` ;
- **hors du front** : un fichier modifié depuis la base hors de `src/`, `public/`, `tests/`,
  `e2e/`, `docs/` (par exemple `supabase/`, `.github/`, `fastlane/`, `scripts/`), ou dont le
  chemin contient `auth`, `inscription`, `connexion`, `consent`, `cgu`, `legal`, `payment`,
  `paiement`, `escrow`, `stripe`, `sepa`, `mobileUpdates` ou `NativeUpdateReady` (casse ignorée).
  Une seule évolution serveur ou CI mergée après la base bloque donc toute OTA jusqu'à la
  version Google Play suivante ;
- **sans revue OTA** : un commit de premier parent depuis la base qui touche `src/` ou `public/`
  sans être le merge d'une PR étiquetée `mobile:ota`.

Le label de PR `mobile:ota` est une décision de revue explicite : uniquement des
correctifs compatibles et des ajustements visuels, sans nouvelle fonctionnalité.
Le workflow contrôle tous les changements depuis le runtime natif : chaque PR
qui modifie le client doit avoir ce label. Une modification de plugin, de
dépendance, de configuration native, d'authentification, de paiement ou de
consentement exige une nouvelle version store. Un label ne remplace pas la recette.

Le ZIP et le manifeste sont signés avec une clé RSA privée conservée en secret
GitHub. Seule la clé publique est embarquée. Le manifeste authentifié impose le
bundle ID, la version et le numéro du build natif. L'archive est vérifiée une
seconde fois par le plugin natif (SHA-256 + signature). Aucun service Capawesome
Cloud, abonnement ou compte utilisateur n'est requis.

Le téléchargement se fait après affichage de la route, sans interrompre une
saisie. L'activation attend un redémarrage de l'app. Sans réseau, sans manifeste
ou avec une signature incorrecte, la version présente reste utilisable. Si une
nouvelle version ne signale pas un démarrage réussi dans les 30 secondes, le
plugin la révoque et recharge le bundle embarqué au timeout. Une
version ayant échoué est bloquée sur l'appareil.

Pour retirer un correctif, publier un nouveau commit correctif signé après la
même recette. Ne jamais modifier le ZIP d'un SHA existant. Le manifeste est
publié en dernier afin de ne pas désigner une archive absente.

## Secrets nécessaires

- Communs : `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`,
  `VITE_STRIPE_PUBLISHABLE_KEY`, `VITE_SENTRY_DSN`, `GOOGLE_SERVICES_JSON_BASE64`.
  `VITE_SUPABASE_PUBLISHABLE_KEY` doit être la clé publishable de production (`sb_publishable_…`) :
  le préflight (`scripts/prepare-mobile-secrets.mjs`) refuse la clé `anon` legacy avant tout build
  (`docs/MIGRATION_CLES_API_SUPABASE.md`, § 3.4).
- OTA : `MOBILE_UPDATE_PRIVATE_KEY` (PEM correspondant à la clé publique du dépôt).
- Android : `ANDROID_UPLOAD_KEYSTORE_BASE64`, `ANDROID_UPLOAD_PASSWORD`,
  `GOOGLE_PLAY_SERVICE_ACCOUNT_BASE64` (autorisé uniquement sur Jolene).
- Apple (workflows de l'app Swift seulement) : `IOS_DISTRIBUTION_P12_BASE64`,
  `IOS_CERTIFICATE_PASSWORD`, `IOS_PROFILE_BASE64`, `ASC_KEY_ID`, `ASC_ISSUER_ID`,
  `ASC_PRIVATE_KEY_BASE64`.

Ne jamais placer une clé privée dans `VITE_*`, le dépôt, les artefacts de build
ou une release. Les profils et certificats sont supprimés du runner en fin de job.

Documentation : [Live Update](https://capawesome.io/docs/sdks/capacitor/live-update/),
[signature](https://capawesome.io/docs/cloud/live-updates/code-signing/),
[Apple 2.5.2](https://developer.apple.com/app-store/review/guidelines/#software-requirements),
[fastlane Apple](https://docs.fastlane.tools/actions/upload_to_app_store/),
[fastlane Google](https://docs.fastlane.tools/actions/upload_to_play_store/).
