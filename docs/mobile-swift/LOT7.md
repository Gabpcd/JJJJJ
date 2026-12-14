# Lot 7 — nettoyage (08/12/2026)

Plan : `docs/PLAN_APP_NATIVE_SWIFT.md` §5 (lot 7), §7 (Android) et §8 (pilote React Native, coquille
Capacitor). Contexte : l'app Swift 2.0.0 (32) est en vente sur l'App Store depuis le 27/11/2026 vers
20:19 UTC ; Android reste la coquille Capacitor 1.0.8 (25) sur Google Play. Décision Android :
`DECISION_ANDROID.md`. Mise à jour du 12/12/2026 (heures UTC) : iOS 2.0.1 (33) relue
`READY_FOR_DISTRIBUTION` le 12/12/2026 à 13:11:53, Android 1.0.10 (27) publiée sur la piste production
(run `mobile-store-status.yml` 48978269617) ; publication progressive de la 2.0.1 non relue
(`APP_STORE.md`, « État au 12/12/2026 »). Mise à jour du 13/12/2026 (heures UTC), pour l'affichage d'un contrat
rompu (`DECISION_ANDROID.md` §2 et §4) : Android 1.0.11 (28) envoyée à Google Play à 06:44, relue publiée sur la
piste production à 12:29:52 ; iOS 2.0.2 (34) soumise à la revue Apple à 12:28:32, relue `WAITING_FOR_REVIEW` à
12:29:52, ni approuvée ni en vente à cette heure (run `mobile-store-status.yml` 49109652232 ; `APP_STORE.md`,
« État au 13/12/2026 »). Mise à jour du 14/12/2026 (heures UTC) : iOS 2.0.2 (34) relue
`READY_FOR_DISTRIBUTION` le 14/12/2026 à 06:23:21, heure de l'approbation non relue, publication progressive
non relue (run `mobile-store-status.yml` 49226554679 ; `APP_STORE.md`, « État au 14/12/2026 »).

## 1. Critères de sortie du lot 7

| Critère (plan, lot 7) | État |
|---|---|
| `mobile-delivery.yml` fonctionne séparément pour iOS Swift et Android Capacitor | **vérifié par lecture et tests, non exécuté** : depuis le lot 6, `mobile-delivery.yml` ne livre qu'Android (`MOBILE_DELIVERY_PLATFORM: android`, job unique `native` ou `ota`) ; iOS passe par `ios-native-testflight.yml` puis `ios-native-app-store.yml`. Le retrait de `ios/` ne change rien au chemin Android : `npx cap sync` (dans `npm run build:mobile`) ne synchronise que les plateformes dont le dossier existe. Aucun run de livraison lancé par ce lot. Seuls des commentaires de ce workflow ont changé |
| CI web inchangée verte ; aucune référence à `ios/App` dans `scripts/` | `grep -r 'ios/App' scripts/ .github/` vide ; CI à lire sur la PR |
| Décision Android consignée | `DECISION_ANDROID.md` |
| Prérequis du plan : « après un cycle de production stable de 2.x » | **non démontré, écart acté** : crash-free non mesuré, réception d'un push de production non vérifiée, aucune ligne `CONNEXION` de l'app Swift en production au 08/12/2026 (§6 ; suivi proposé à part, §8 ; depuis la 2.0.1, des lignes s'écrivent : `APP_STORE.md`, « État au 12/12/2026 » et « État au 14/12/2026 »). Le nettoyage est fait quand même parce que les tags d'archive (§4) gardent le retour arrière (§5) : rien de ce qui est retiré n'est perdu |

## 2. Ce qui est retiré de `main`

| Élément | Remplacement ou archive |
|---|---|
| `ios/` : projet Xcode de la coquille Capacitor 1.0.7 (24), `ios/App/CapApp-SPM/`, `ios/debug.xcconfig` | tag `archive/ios-capacitor` |
| `ios/ExportOptions-AppStore.plist` | déplacé, contenu identique, sous `ios-native/ExportOptions-AppStore.plist` (lu par `ios-native-testflight.yml` et deux tests) |
| `@capacitor/ios` (`package.json`, `package-lock.json`) et le script `open:ios` | aucun import dans le code : le paquet ne sert qu'à `npx cap add/sync ios` |
| Chaîne de recette Auth 1.0.7 sur staging : `ios-auth107-reelle.yml`, `scripts/native/prepare-ios-auth107.mjs`, `prepare-ios-uitests.rb`, `run-ios-auth107.sh`, `auth107-monitor.py`, `scripts/ci/auth107-staging.mjs`, `tests/native/ios/Auth107Tests.swift` | elle ne visait que `ios/App` (1.0.7) ; tag `archive/ios-capacitor` |
| `mobile-native/` (pilote React Native, gelé depuis le lot 0) | tag `archive/mobile-native-pilote` (et `archive/mobile-native-rn-pilot`, gel du lot 0) |
| Workflows `native-auth-staging.yml`, `native-contracts.yml`, `native-documents.yml`, `native-pilot.yml`, `native-presence.yml`, `native-uikit-otp-reference.yml` | tag `archive/mobile-native-pilote` |

Repris du pilote avant sa suppression, sans modification de leur code, parce que la CI Swift les
exécute :

| Avant | Après | Lecteurs |
|---|---|---|
| `mobile-native/scripts/ios-ci-toolchain.mjs` et son test | `scripts/mobile/ios-ci-toolchain.mjs`, `ios-ci-toolchain.test.mjs` | `ios-swift-ci.yml`, `ios-swift-staging.yml`, `ios-swift-lot5-staging.yml` |
| `mobile-native/scripts/png-dimensions.mjs` et son test | `scripts/mobile/png-dimensions.mjs`, `png-dimensions.test.mjs` | `ios-swift-ci.yml` |
| `mobile-native/scripts/auth-staging/{policy,admit,stage-input}.mjs` et `policy.node.test.mjs` | `scripts/mobile/auth-staging/`, test `policy.test.mjs` réduit aux cas de ces trois modules | `ios-swift-staging.yml` |

Les tests des deux premiers scripts tournent désormais dans le job « Cœur » de `ios-swift-ci.yml` et
figurent à ses filtres `pull_request` et `push`.

## 3. Ce qui reste, et pourquoi

- **Android Capacitor** : `capacitor.config.ts`, les plugins Capacitor, les wrappers `src/lib`
  (`platform.ts`, `camera.ts`, `geoloc.ts`, `pushNative.ts`), le client OTA, la lane fastlane `android`
  et `android-native-recette.yml`. Le commentaire de périmètre « Android seul depuis le lot 7 » est
  posé dans `capacitor.config.ts` (en-tête de quatre lignes et deux lignes dans le bloc `ios:`, soit
  six lignes ajoutées ; aucun document ni fichier Swift ne cite de ligne de ce fichier) et dans les
  quatre wrappers, sur des lignes existantes, sans décaler les lignes que le Swift cite. La lane
  `android` et `android-native-recette.yml` ne sont pas modifiés.
- **Bloc `ios:` de `capacitor.config.ts`** : inerte sans dossier `ios/`, gardé pour le retour arrière
  et par `src/test/mobile-shell.test.ts`.
- **`COQUILLE_IOS_FIGEE`** (`scripts/mobile/release-config.mjs`) : la garde des notes de revue
  (`fastlane/ios_review_notes.rb`) la lit encore.
- **`ios` dans les chemins natifs de `scripts/mobile/delivery-plan.mjs`** : un diff qui touche `ios/`
  (dont sa suppression, ou sa restauration) reste un changement natif, jamais une OTA.
- **OTA Android : jamais publiée, bloquée depuis le 25/11/2026.** Aucune release `mobile-ota-N`
  n'existe. La coquille embarque le build web de sa version Google Play (`webDir: 'dist'`, pas de
  `server.url`) : son front reste celui de la 1.0.8 (25), source `aafc749be` du 25/11/2026. Le
  blocage ne date pas de ce lot. `scripts/mobile/delivery-plan.mjs` refuse une OTA dès qu'une de trois
  conditions est vraie depuis la base `mobile-native-android-25` : (1) un chemin natif, de
  configuration ou de dépendance modifié (`ios`, `ios-native`, `android`, `package.json`,
  `package-lock.json`, `capacitor.config.ts`, `config`, `vite.config.ts`, `scripts/mobile`) ; (2) un
  fichier modifié hors du front (`src/`, `public/`, `tests/`, `e2e/`, `docs/`), par exemple sous
  `supabase/` ou `.github/`, ou un chemin au nom sensible (authentification, consentement, paiement,
  client OTA) ; (3) un commit de premier parent qui touche `src/` ou `public/` sans PR étiquetée
  `mobile:ota`. Les conditions 1 et 2 sont vraies dès le premier commit après la 1.0.8, #1185 (25/11),
  qui touche `ios-native/` et `.github/` ; la condition 3 l'est depuis #1188 (même jour), qui touche
  `src/` sans l'étiquette. Ce lot n'ajoute que
  des chemins à la condition 1 (`ios/`, `package.json`, `package-lock.json`, `capacitor.config.ts`).
  Une évolution du front qui compte pour Android passe donc par une version Google Play (la 1.0.9, 26,
  préparée le 08/12/2026 et publiée le 10/12/2026 ; puis la 1.0.10, 27, préparée le 10/12/2026 ; puis la
  1.0.11, 28, préparée, envoyée et relue publiée le 13/12/2026), ou
  par un chemin OTA à rétablir après une nouvelle version : c'est la charge de l'option retenue dans
  `DECISION_ANDROID.md` (conditions exactes et inventaires de compatibilité de la 1.0.8, de la 1.0.9 et
  de la 1.0.10 au §2). Depuis la base `mobile-native-android-26`, la condition 2 est vraie dès #1213 (08/12/2026,
  `.github/` et `scripts/ci/`), la condition 3 dès #1223 (10/12/2026, `src/` sans l'étiquette) et la
  condition 1 dès #1221 (10/12/2026, `ios-native/`). Depuis la base `mobile-native-android-27`, les
  conditions 1 et 2 sont vraies dès #1230 (11/12/2026, `ios-native/` et `scripts/mobile/`), la condition 3 dès
  #1234 (12/12/2026, `src/` sans l'étiquette).
- **`.gitignore`** (`ios/App/App/GoogleService-Info.plist`) et **`eslint.config.js`** (`ios/**`) :
  sans effet aujourd'hui, utiles si `ios/` est restauré.
- Les tags `mobile-native-ios-N`, `mobile-native-android-N` et `mobile-native-source-android-N` sont des
  tags de livraison : ils ne désignent pas le dossier `mobile-native/`.

Gardes recalées sans les affaiblir :

| Garde | Avant | Après |
|---|---|---|
| Assets de marque (`scripts/check-brand-assets.mjs`, `brand-assets.sha256`, `generate-brand-assets.swift`) | sept fichiers de `ios/App/App/Assets.xcassets` | les sept mêmes fichiers de `ios-native/Jolene/Assets.xcassets`, mêmes empreintes ; le parcours des anciens hashes interdits vise ce dossier |
| Alignement des versions (`scripts/check-mobile-build-alignment.mjs`, garde-fou 15) | coquille gelée à 1.0.7 (24) | tout fichier suivi par git sous `ios/` est refusé (`git ls-files -- ios` ; git injoignable = échec net) ; un résidu local non suivi ne donne qu'un avertissement, avec la consigne `git status --ignored ios` puis supprimer le dossier ; la procédure de retour arrière (§5) lève ce verrou dans la même PR |
| Garde-fou 9 (mentions d'autorisation iOS) | `ios/App/App/Info.plist` | `ios-native/Jolene/Info.plist`, mêmes cinq clés exigées |
| `iosNativeUxGuard.test.ts` | Info.plist de la coquille | Info.plist de l'app Swift |
| `stripe-connect-return-origin.test.ts` (équipe Apple) | `ios/App/App.xcodeproj/project.pbxproj` | `ios-native/Config/Base.xcconfig` (`DEVELOPMENT_TEAM` = équipe actuelle, ancienne équipe absente) ; dans `ios-native/Jolene.xcodeproj/project.pbxproj` (réglages de cible), `ios-native/project.yml`, `Production.xcconfig` et `Staging.xcconfig` : ancienne équipe absente et toute autre valeur de `DEVELOPMENT_TEAM` refusée |
| `ios-store-physical-harness.node.mjs` (le banc ne modifie pas le produit) | projet de la coquille | `ios-native/Jolene.xcodeproj/project.pbxproj` |

Citations historiques : dans les documents antérieurs au lot 7, un chemin `ios/…` désigne l'état du
tag `archive/ios-capacitor`, un chemin `mobile-native/…` celui du tag `archive/mobile-native-pilote`.
Ces documents ne sont pas réécrits.

## 4. Tags d'archive

| Tag | Objet | Commit | Contenu utile |
|---|---|---|---|
| `archive/ios-capacitor` (annoté) | `2ad3f1a5624d95670553a35d8cca1086a8e00547` | `b4fee899b9c90eb6a83f205d59466c4824852d50` (dernier `main` avant ce lot) | `ios/` complet, `ios/ExportOptions-AppStore.plist`, `@capacitor/ios` 8.4.1, chaîne Auth107 |
| `archive/mobile-native-pilote` (annoté) | `4211c23b1bb9f581c948bb390553a1d9275b7532` | `b4fee899b9c90eb6a83f205d59466c4824852d50` | `mobile-native/` (dont les sept flows `mobile-native/maestro/*.yaml`) et les six workflows `native-*.yml` |
| `archive/mobile-native-rn-pilot` (léger, lot 0) | — | `412b1cac6879128ebd081422cebc8a2325113129` | pilote au gel du 01/11/2026 (PR #1098) |

## 5. Rebâtir depuis les tags

Consulter sans toucher `main` :

```bash
git fetch origin tag archive/ios-capacitor tag archive/mobile-native-pilote
git worktree add ../jolene-archive-ios archive/ios-capacitor        # arbre complet, détaché
git show archive/mobile-native-pilote:mobile-native/maestro/presence-run.yaml
git ls-tree -r --name-only archive/mobile-native-pilote mobile-native/maestro
```

Restaurer la coquille Capacitor iOS (dernier recours, **non testé**) — à faire dans une seule PR :

1. Restaurer le dossier et la dépendance : `git checkout archive/ios-capacitor -- ios`, puis
   `npm install @capacitor/ios@^8.4.1` (version du tag) et, si utile, le script `open:ios`. Ne pas
   encore synchroniser (étape 5).
2. Lever le verrou du lot 7 : `scripts/check-mobile-build-alignment.mjs` refuse les fichiers suivis
   sous `ios/` ; reprendre la
   comparaison de version de la coquille depuis le tag
   (`git show archive/ios-capacitor:scripts/check-mobile-build-alignment.mjs`) et son test dans
   `tests/node/mobile-delivery-plan.node.mjs`. Remettre au besoin les entrées `ios/App` de
   `scripts/brand-assets.sha256` (mêmes empreintes).
3. Lever les verrous du lot 6, comme le décrit `LOT6_PLAN.md` (T7) : `release-config.mjs` (exige
   `ios.runtime = swift`, interdit `ios.buildNumber`), `plateformeMobileDelivery` dans
   `delivery-plan.mjs`, `release-state.mjs`, le job iOS de `mobile-delivery.yml` et la lane
   `ios submit` à reprendre de `f6e6be496`. L'export lit désormais
   `ios-native/ExportOptions-AppStore.plist` : pointer le job restauré sur ce chemin (contenu
   identique).
4. Numéroter au-dessus de la version en vente (2.0.x) et du dernier build d'App Store Connect : un
   numéro « 1.0.x » n'est plus soumissible après 2.0.0 (D6 de `DECISIONS_LOT6.md`, page Apple non
   explicite), puis mettre à jour `COQUILLE_IOS_FIGEE` si la garde des notes doit lire cette version.
5. Construire le web en mode natif, puis seulement synchroniser : `npm run build:mobile` (préflight,
   build `VITE_NATIVE_BUILD=true`, puis `npx cap sync`) ; à défaut des secrets du préflight, en
   local, `VITE_NATIVE_BUILD=true VITE_TURNSTILE_SITE_KEY= npm run build` puis `npx cap sync ios`.
   Jamais `npx cap sync ios` sur un `dist/` construit pour le web : la coquille embarquerait ce build.
6. Les utilisateurs devraient se reconnecter une seconde fois.

La voie par défaut reste une 2.0.x Swift corrigée, par le chemin normal (`TESTFLIGHT.md`,
`APP_STORE.md`).

Rejouer le pilote React Native n'est pas prévu : ses dépendances Expo et React Native ne sont plus
maintenues dans ce dépôt. Les flows Maestro servent de base de scénarios à un éventuel jumeau Android
(`DECISION_ANDROID.md`).

## 6. Critères de sortie du lot 6, relus le 08/12/2026

| Critère | État | Source |
|---|---|---|
| Publication progressive non interrompue | **terminée** (sept jours depuis la mise en vente du 27/11) | consigne du lot 7 ; non relu dans App Store Connect par ce lot |
| Push de production reçu sur un token enregistré par 2.0.0 | **non vérifié** : 2.0.0 enregistre bien des tokens iOS en production ; la réception d'un push n'est pas vérifiée ici | `tokens_push` en production, lecture agrégée du 08/12/2026 ; chiffres conservés hors du dépôt |
| Crash-free ≥ 99,5 % | **non mesuré** | pas d'accès Sentry depuis cette session |
| Taux de reconnexion suivi via `fn_audit_connexion` | **non mesuré** ; non mesurable au 08/12/2026, mesurable depuis la 2.0.1 (cause et correctif ci-dessous, premières lignes de production relues les 12/12 et 14/12/2026) | voir ci-dessous |

Taux de reconnexion, lecture agrégée de `journaux_audit` du 08/12/2026 (aucune donnée nominative
relevée, chiffres conservés hors du dépôt) : depuis la mise en vente, aucune ligne `CONNEXION` ou
`DECONNEXION` ne porte l'agent `jolene-ios/…` de l'app Swift, alors que l'app Swift écrit bien
d'autres audits sous cet agent (`DONNEES_PERSO_CONSULTATION`). L'appel `fn_audit_connexion` de l'app
Swift n'aboutit donc à aucune ligne en production ; la fonction avale ses erreurs
(`RETURN '{"success":false}'`). Cause non établie, à instruire hors du lot 7 (code Swift et fonction
SQL hors périmètre, §8). Tant qu'elle ne l'est pas, le taux de reconnexion après 2.0.0 ne se lit pas
dans `journaux_audit`.

**Cause établie le 10/12/2026 : l'appel n'est jamais émis.** Le port `AuditPort` et sa passerelle
(`SupabaseAuditGateway`, lot 1, T1) existent et sont testés depuis le lot 1, mais aucun code de
production ne les appelle : le câblage appartenait à la tranche L1-T9, dont la branche n'a jamais
rejoint `main` (écart consigné sous D3 de `DECISIONS_LOT3.md` au lot 3, jamais refermé). Preuve,
lecture agrégée des journaux de la passerelle d'API de production sur une fenêtre de 24 heures
(aucune donnée nominative relevée) : pour le client `jolene-ios/2.0.0`, une connexion par mot de
passe aboutit, suivie des appels habituels (`fn_get_my_role`, `fn_upsert_token_push`,
`fn_ecrire_audit_safe`) et d'aucune requête vers `fn_audit_connexion` ni `fn_maj_activite_soignant`.
Le serveur n'est pas en cause pour un compte doté d'un rôle : la fonction en production est
`SECURITY DEFINER`, exécutable par `authenticated`, et `CONNEXION` / `DECONNEXION` figurent dans
`journaux_audit_action_check`. Limite du serveur, web compris, lue dans le schéma versionné : un
compte sans rôle n'obtient aucune ligne (`mon_role()` rend `'INCONNU'`, que
`journaux_audit_type_acteur_check` refuse ; l'exception est avalée). Même cause, autre effet :
`soignants.derniere_activite_le` n'est pas rafraîchi par l'app Swift.

Second constat : la fonction écrit `navigateur_acteur` depuis l'en-tête `User-Agent`, et l'app
n'envoie `jolene-ios/<version>` que dans `X-Client-Info` (et dans le paramètre `p_navigateur` de
`fn_ecrire_audit_safe`). Câblé seul, l'appel aurait donc écrit des lignes sous l'agent CFNetwork du
système.

Correctif (app Swift seule, aucune migration, PR #1221) : `SessionStore` journalise `CONNEXION`
après une connexion explicite, puis l'activité d'un soignant servi, et `DECONNEXION` avant la
révocation ; l'appel porte `User-Agent: jolene-ios/<version>`. La mesure ne commence qu'avec la
première version de l'App Store qui embarque ce correctif, la 2.0.1 (préparée le 10/12/2026) : les sessions
ouvertes sous 2.0.0 restent sans ligne.

État de la preuve (« livré ≠ mergé ») : tests unitaires et mutations seulement. Aucune écriture
réelle n'a été observée, et un échec serait silencieux (toute erreur d'audit est avalée par
construction, côté app comme côté serveur).

**Condition avant la soumission de la version qui embarque le correctif** : un run vert de
`ios-swift-lot5-staging.yml` (parcours établissement STAGING du lot 5) sur un commit de `main` dont
les sources de l'app (`ios-native/` hors `ios-native/JoleneUITests/`) sont identiques à celles du
commit source du build soumis. Vérification de l'identité :
`git diff --quiet <commit du build> <commit du run> -- ios-native ':(exclude)ios-native/JoleneUITests'`
doit réussir (aucune différence).

- Ce que le run prouve. Le XCUITest `StagingEtabParcoursTests` se connecte par l'écran de connexion
  en phase 1, de nouveau en phase 2 sauf session restaurée, et se déconnecte une fois par l'onglet
  Compte à la fin de la phase 2. L'étape « Relectures en base » (`staging-lot5-fixture.mjs
  verifier`) relit ensuite `journaux_audit` pour le compte établissement du run, et
  échoue nettement sauf si elle trouve au moins une ligne `CONNEXION` et exactement une ligne
  `DECONNEXION` sous l'agent `jolene-ios/<version>` et aucune ligne de session sous un autre agent.
  La version est lue dans `JoleneCore.version` du commit du run, recoupée avec `MARKETING_VERSION`.
  Le journal de l'étape publie les deux comptes et la version d'agent, rien d'autre.
- Bornage au run. La relecture filtre sur l'identifiant du compte établissement, créé par le run avec
  un identifiant neuf : aucune de ses lignes ne peut précéder le run. Il n'y a pas de borne de temps,
  qui comparerait l'horloge de la base à celle du runner.
- Nombre de connexions. Le script exige au moins une `CONNEXION`, pas deux. En pratique, deux
  lignes sont attendues : le build de simulateur non signé du workflow garde la session en mémoire
  du processus (DECISIONS_LOT5.md, parcours n° 4 et 5), donc la phase 2 se reconnecte. Le test admet
  aussi une session restaurée, qui n'écrit pas de `CONNEXION`. Le nombre relu est publié par l'étape.
- Échec sur une ligne manquante. L'audit de session est best-effort côté app : la déconnexion
  n'attend son audit que 2,5 s, et tout échec est avalé. Une lenteur ponctuelle du STAGING peut donc
  faire manquer une ligne sans défaut de l'app. Sur un échec « non journalisée par l'app », relancer
  le run une fois avant de conclure ; le message d'échec le rappelle.
- Préalable couvert. La cohorte du lot 5 pose `app_metadata.role` sur le compte établissement
  (`staging-lot5-fixture.mjs preparer`), ce qu'exige `fn_audit_connexion` (`mon_role()`, limite
  ci-dessus). Le banc PostgreSQL 17 de `validate-pr` rejoue `fn_audit_connexion` sous le JWT de ce
  compte avec l'en-tête de l'app, puis la même relecture. Cela prouve le SQL, pas l'app.
- Condition tenue le 11/12/2026 pour la 2.0.1 (heures UTC). Run 48738992332 de
  `ios-swift-lot5-staging.yml` sur `21f58f1da`, vert à 10:51. Ligne du journal de l'étape :
  « Journal de session d'E1 conforme : 2 CONNEXION et 1 DECONNEXION sous jolene-ios/2.0.1, aucune
  ligne de session sous un autre agent. » Le build soumis (2.0.1, build 33) vient de `c4a848244` ;
  `git diff --quiet c4a848244 21f58f1da -- ios-native ':(exclude)ios-native/JoleneUITests'` rend 0.
  Deux `CONNEXION` : la phase 2 s'est reconnectée, comme attendu.
- Limite de cette preuve. Elle porte sur le STAGING, avec un build de simulateur du schéma
  `Jolene-Staging`, pas sur le binaire de l'App Store ni en production. Reste à relire, après la
  mise en vente de la 2.0.1, la première ligne de production sous `jolene-ios/2.0.1` dans
  `journaux_audit`.
- Première lecture de production, le 12/12/2026 vers 13:15 UTC (résultats agrégés, aucune donnée
  nominative relevée) : sous `jolene-ios/2.0.1`, une `CONNEXION` le 11/12/2026 à 13:15:49 UTC,
  aucune `DECONNEXION` à la date de la lecture. La 2.0.1 était alors soumise, pas encore relue
  approuvée (`APP_STORE.md`, « État au 12/12/2026 ») : le binaire d'origine de cette ligne (build 33
  de TestFlight interne, relecteur Apple, App Store ou autre build) n'est pas établi. Elle montre
  qu'une ligne de session s'écrit en production sous cet agent ; une `DECONNEXION` de production
  reste à relire.
- Lecture de production du 14/12/2026 vers 06:30 UTC (résultats agrégés seulement) : sous
  `jolene-ios/2.0.2`, une `CONNEXION` le 13/12/2026 à 12:33 UTC et une `DECONNEXION` le 13/12/2026 à
  12:36 UTC ; ni le binaire d'origine de ces lignes (TestFlight interne, relecteur Apple, App Store) ni
  le compte utilisateur qui les a écrites ne sont relevés. Sous `jolene-ios/2.0.1` : toujours une seule `CONNEXION` (11/12/2026 à
  13:15 UTC) et aucune `DECONNEXION`. C'est la première `DECONNEXION` de production relue pour l'app
  Swift ; le taux de reconnexion n'est toujours pas mesuré (`APP_STORE.md`, « État au 14/12/2026 »).

Condition d'origine abandonnée : elle demandait un run de `ios-swift-staging.yml` et la relecture
manuelle de `journaux_audit`. Ce workflow n'est pas exécutable en l'état. Il n'a jamais été lancé,
les variables de dépôt qu'il lit (`JOLENE_NATIVE_AUTH_REVIEWED_SHA`,
`JOLENE_NATIVE_STAGING_PUBLISHABLE_KEY`) et le secret de sa cohorte n'existent pas, et il ne relit
pas `journaux_audit`.

Mode d'emploi du run de preuve (sur `main` seulement, SHA relu égal au SHA dispatché) :
`gh workflow run ios-swift-lot5-staging.yml --ref main -f reviewed_sha=<sha de main>`.

Portée de l'activité : comme sur le web, `fn_maj_activite_soignant()` ne part qu'à la connexion par
mot de passe. Une app native garde sa session bien plus longtemps qu'un navigateur : un soignant
dont la session est restaurée sans nouvelle connexion sort du compteur à 7 jours
(`fn_compteur_soignants_disponibles`) et du récapitulatif à 30 jours (`fn_email_recap_hebdo`), sauf
quand une de ses missions passe à `TERMINEE` (`dec_mettre_a_jour_fiabilite`, seul autre écrivain de
cette colonne dans le schéma versionné). Cet effet n'est donc corrigé qu'en partie (§8).

## 7. Vérifications du lot

Locales, avant la PR : `npx tsc -b`, `npm run test:guards`, toutes les étapes `node --test` de
`validate-pr.yml` (hors bancs PostgreSQL), les tests Ruby de `validate-pr.yml`, les tests vitest des
fichiers modifiés, `node scripts/check-brand-assets.mjs`, `node scripts/check-mobile-build-alignment.mjs`,
`node scripts/mobile/check-sources-web-ios-ci.mjs`, les tests des scripts repris. Résultats dans la PR.

Non vérifié par ce lot : un run réel de `mobile-delivery.yml` (Android) et de `ios-native-testflight.yml`
après le déplacement de `ExportOptions-AppStore.plist` (le prochain envoi TestFlight le prouvera) ; un
run de `ios-swift-staging.yml` avec les scripts repris (lancement manuel, environnement protégé) ; la
procédure du §5.

## 8. Suivis hors lot

- **Connexions de l'app Swift absentes de `journaux_audit`** (§6) : cause établie et correctif écrit
  le 10/12/2026 (PR #1221 ; l'appel n'était jamais émis). Reste à faire, dans l'ordre : le run STAGING
  et la relecture des lignes décrits au §6, avant la soumission ; puis, après la mise en vente de la
  version qui l'embarque, relire en production les lignes `CONNEXION` portant l'agent `jolene-ios/…`
  et mesurer le taux de reconnexion et le crash-free, qui manquent pour démontrer le « cycle de
  production stable » (§1). Avancement au 12/12/2026 : run STAGING vert le 11/12 (§6) ; 2.0.1 (33)
  relue `READY_FOR_DISTRIBUTION` le 12/12 ; une `CONNEXION` de production sous `jolene-ios/2.0.1`
  relue, aucune `DECONNEXION` (§6). Restent la `DECONNEXION` de production, le taux de reconnexion
  et le crash-free. Avancement au 14/12/2026 : 2.0.2 (34) relue `READY_FOR_DISTRIBUTION` ; une
  `CONNEXION` et une `DECONNEXION` de production relues sous `jolene-ios/2.0.2` (§6), binaire
  d'origine non établi. Restent le taux de reconnexion et le crash-free.
- **Suites de la revue B8 de #1221, hors de cette PR** :
  - *Agent et numéro de version.* L'agent écrit vient de `JoleneCore.version`
    (`ios-native/Packages/JoleneCore/Sources/JoleneCore/JoleneCore.swift`), que rien ne relie à
    `MARKETING_VERSION` (`ios-native/Config/Base.xcconfig`) ni à `config/mobile-release.json` : sans
    montée de cette constante, la version corrigée écrira encore `jolene-ios/2.0.0`. Cela ne fausse
    pas la mesure (2.0.0 n'émet aucune ligne), mais l'agent ne dira pas la version. À relier par une
    garde (`scripts/check-mobile-build-alignment.mjs`) lors de la prochaine montée de version.
  - *Compte sans rôle.* `fn_audit_connexion` n'écrit rien pour un compte sans `app_metadata.role`
    (§6), sur le web comme dans l'app. Correction côté serveur : migration d'une fonction
    `SECURITY DEFINER`, catégorie B9, à partir de la définition en production.
  - *Activité d'une session restaurée.* Rafraîchir `derniere_activite_le` à la reprise d'une session
    native (§6, « Portée de l'activité ») : décision de produit, à instruire avec la même question
    pour le web.
- **Test structurel du workflow qui porte le secret STAGING** : `scripts/mobile/auth-staging/policy.test.mjs`
  ne tourne que dans `ios-swift-staging.yml` (lancement manuel), comme avant ce lot ; le test qui
  vérifiait le workflow lui-même visait `native-auth-staging.yml` et part avec lui (lancement manuel
  seul, `main` seul, SHA relu, secret dans une seule étape). Suivi : lancer `policy.test.mjs` dans le
  job « Cœur » de `ios-swift-ci.yml` et y reporter ces assertions sur `ios-swift-staging.yml`.
- **OTA Android** (§3) : soit une version Google Play pour chaque évolution du front qui compte, soit
  un chemin OTA rétabli après une nouvelle version ; décision et charge dans `DECISION_ANDROID.md`.
- **Lockfiles inutilisés** : `bun.lock` et `deno.lock` listent encore `@capacitor/ios`. Laissés tels
  quels, cosmétique : la CI ne les lit pas (`npm ci` sur `package-lock.json`, étapes Deno en
  `--no-lock`) et `bun.lock` était déjà désynchronisé.
