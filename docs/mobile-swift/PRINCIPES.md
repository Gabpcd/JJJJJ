# Principes d'architecture de l'app iOS Swift (lot 0)

Règles portées de `mobile-native/AGENTS.md` (pilote React Native, gelé puis retiré au lot 7, tag `archive/mobile-native-pilote`) et du plan
`docs/PLAN_APP_NATIVE_SWIFT.md` §4, adaptées à Swift, SwiftUI et supabase-swift. Les
consignes de Gabrielle et de `CLAUDE.md` s'appliquent en plus : « livré ≠ mergé »,
preuve par assertions, HARD STOP sur tout wording juridique exposé à l'utilisateur.

## 1. Modules et dépendances

- `ios-native/` contient `Jolene.xcodeproj` (généré par XcodeGen depuis `project.yml`,
  source de vérité) et trois packages locaux : `JoleneCore` (zéro UIKit ni SwiftUI),
  `JoleneSupabase` (seul module qui importe le SDK), `JoleneDesign` (jetons et composants).
- supabase-swift est le seul SDK réseau, épinglé en version exacte (`2.55.5`). Pas de
  Firebase. Sentry Cocoa au lot 3 seulement.
- Swift 5 avec `SWIFT_STRICT_CONCURRENCY=complete` : tout type qui traverse une
  frontière de tâche est `Sendable` ; l'état partagé vit dans des acteurs.
- Jamais de modification sous `ios/`, `android/`, `capacitor.config.ts`, `supabase/`
  ni `mobile-native/` depuis ce chantier.

## 2. Ports et gateways

- Chaque domaine est un protocole de port dans `JoleneCore/Ports` (`AuthPort`,
  `RolePort`, `MissionsPort`, `ClockPort`, puis présence, documents, contrats, compte,
  stockage sécurisé, GPS). Les vues et le contrôleur de session ne connaissent que les ports.
- Un jeu complet de ports par mode d'exécution (`Gateways`) : Demo (fixtures JSON
  versionnées, aucun réseau), Staging et Production (supabase-swift). Les gateways ne
  contiennent aucune règle métier ; le filtrage est serveur (PostgREST, RPC).
- Les modèles sont `Codable` à clés snake_case explicites, dérivés de
  `src/integrations/supabase/types.ts` et des projections du pilote ; pas de stratégie
  de conversion automatique, pour que le contrat se lise ligne à ligne.
- Les signatures existantes de `Mission.swift`, `Account.swift`, `Ports.swift` et
  `Environment.swift` sont le contrat partagé entre agents : on les étend (nouveaux
  fichiers, extensions), on ne les change pas. Seule exception, consignée au lot 1 :
  l'ajout additif de champs à `Gateways`, dans le corps du struct (Swift interdit les
  propriétés stockées en extension), chacun avec un port « non câblé » par défaut, et d'un
  second init complet ; l'init du lot 0 est conservé.
- Un port « non câblé » (`Ports/Lot1Ports.swift`) ne rend jamais un état vide plausible :
  il lève `.contract` en citant la tranche qui le livre. `Gateways.unwiredPorts` nomme les
  ports encore stubs. La liste attendue n'existe qu'à un endroit
  (`DemoWorldTests.portsEnAttenteLot1`) ; `SupabaseGatewaysTests` compare le monde Supabase
  au monde démo, si bien qu'un port câblé dans un seul monde rougit un test. Chaque tranche
  câble son port dans les deux mondes et le retire de la liste dans la même PR ; elle est
  vide à la clôture du lot : aucun nom du lot 1 dans `unwiredPorts`
  (`unwiredPorts.filter(Lot1PortsTests.portsLot1.contains).isEmpty`, T12). Pas
  `unwiredPorts.isEmpty` : cette liste nomme aussi les ports des lots suivants tant qu'ils sont ouverts.
- Lot 2 (T1, `docs/mobile-swift/LOT2_PLAN.md` §2.2) : cinq champs ajoutés dans un bloc « Lot 2 »
  du corps de `Gateways` (`pointage`, `contestation`, `notation`, `documents`, `contrats`), même
  règle (stubs de `Ports/Lot2Ports.swift`, message `UnwiredPorts.erreur(port:tranche:lot:)` partagé
  avec le lot 3). Pas de troisième init : chaque monde assigne ses ports du lot 2 après l'init
  complet du lot 1, dans une fonction unique `câblerLot2(_:)` (`DemoWorld`, `SupabaseGateways`) ;
  liste attendue unique `DemoWorldTests.portsEnAttenteLot2`. Les capacités d'appareil (position,
  réseau, identifiant terminal, magasin des reçus durables) ne sont pas des gateways : struct `Appareil`
  (`Ports/AppareilPorts.swift`), injectée par `AppContainer` à côté de `Gateways`, réelle ou démo.
  Clôture du lot 2 : `unwiredPorts.filter(Lot2PortsTests.portsLot2.contains).isEmpty` (P10 amendé,
  `docs/mobile-swift/DECISIONS_LOT2.md`).
- Lot 3 (T1, `docs/mobile-swift/LOT3_PLAN.md` §2.2) : treize champs ajoutés dans un bloc
  « Lot 3 » du corps de `Gateways`, même règle (stubs de `Ports/Lot3Ports.swift`, message
  `UnwiredPorts.erreur(port:tranche:lot:)` qui cite la tranche, le lot et son plan). Pas de
  troisième init : les deux inits existants restent mot pour mot et chaque monde assigne ses
  ports du lot 3 après l'init complet du lot 1, dans une fonction unique `câblerLot3(_:)`
  (`DemoWorld`, `SupabaseGateways`). `unwiredPorts` nomme aussi les ports du lot 3 ; liste
  attendue unique `DemoWorldTests.portsEnAttenteLot3`, comparée entre les deux mondes par
  `SupabaseGatewaysTests`. Les capacités système du lot 3 (autorisation et enregistrement
  push, flux hébergé, rapport de crash) sont des ports hors `Gateways`, injectés par
  `AppContainer` ; la localisation est le `LocationPort` du lot 2, sans variante. La position du profil garde son
  port minimal `LocalisationPort` (`DECISIONS_LOT3.md`, section T10, décision « T10 — localisation du profil livrée
  sans le port du lot 2 ») : depuis la fusion des lots 2 et 3, il est servi par un adaptateur sur
  `Appareil.localisation` (`LocalisationProfilAppareil`, JoleneCore), et l'implémentation isolée
  `LocalisationProfilProvisoire` est supprimée (garde `FusionLocalisationLot2Tests`) : un seul service de
  localisation dans l'app (`LocationService`).
- Lot 4 (T1, `docs/mobile-swift/LOT4_PLAN.md` §2.2, décision D1) : treize champs additifs dans un bloc « Lot 4 »
  du corps de `Gateways` (stubs de `Ports/Lot4Ports.swift`, même message `UnwiredPorts.erreur(port:tranche:lot:)`),
  entrées ajoutées à `unwiredPorts` et liste attendue unique `DemoWorldTests.portsEnAttenteLot4` ; câblage par
  fabriques de domaine, un fichier par domaine et par monde (`Demo/Lot4/Demo<Domaine>Gateway.swift`,
  `Lot4/Supabase<Domaine>Factory.swift`), appelées une seule fois par `DemoLot4.cabler` et `SupabaseLot4.cabler` :
  chaque tranche ne touche que sa fabrique et sa ligne de `portsEnAttenteLot4`. Le port des évaluations reçues est le
  champ `evaluationsRecues` (aucun littéral Swift ne vaut exactement le nom d'une table de notations, garde-fou 18).
  T12 ajoute un quatorzième champ, `serie` (`Ports/SeriePort.swift`, lecture et acceptation d'une série de missions,
  précision 13 de `DECISIONS_LOT4.md`), câblé dans les deux mondes par sa fabrique dans la même PR.
- Lot 5 (T1) : un **seul** champ additif de plus, `Gateways.etablissement`
  (`Ports/EtablissementGateways.swift`), qui regroupe les ports de l'espace établissement, non
  câblés par défaut (`Ports/Lot5Ports.swift`). Même règle de preuve, liste à part :
  `DemoWorldTests.portsEnAttenteLot5`, comparée au monde Supabase par `SupabaseGatewaysTests`,
  vide à la clôture du lot 5 (T14). Les refus 42501 de droit sont interceptés avant
  `SupabaseErrorMapping` par listes blanches exactes (`RPC/RPCInterception.swift`), le mapping du
  lot 0 reste inchangé.
- Lot 5 (T2a, D3) : **seule exception** au gel de `Mission.swift`, `UserRole.isNativelyServed`
  rend `true` pour `adminEtablissement` et `etablissementLegacy` (une API figée à `false` aurait été
  un piège silencieux) ; aucune autre signature ne change. `MobileAccess.validate` (`Account.swift`)
  reste tel quel : le contrôleur de session appelle désormais `EspaceResolution.espace`
  (`Session/EspaceResolution.swift`). `SessionState` reçoit un cas additif `readyEtablissement`
  (D1) : aucun `SoignantProfile` fabriqué, `SessionSnapshot` inchangé ; le périmètre est celui que
  confirme `fn_mes_permissions_etab(NULL)`, jamais `user.id` (§3).

## 3. Aucun succès fabriqué

- Aucune réponse fictive ne remplace une erreur serveur. Un bouton de mutation
  n'annonce un succès qu'après réponse serveur vérifiée **et relecture de l'objet**
  (mission, présence, document, contrat) par le port de lecture.
- Les erreurs PostgREST `PGRST202` et `300` à `303` sont des refus définitifs : pas
  de renvoi automatique, message utilisateur en français sans valeur saisie ni détail
  technique (`JoleneError`).
- Montants, net estimé, heures facturées, règles juridiques (mode d'exercice,
  avertissements) sont des **valeurs serveur** affichées telles quelles, jamais
  recalculées ni interprétées côté client. Tout texte juridique est celui du web.
- Les écrans d'un établissement (lot 5) utilisent l'identifiant et les permissions
  renvoyés par le serveur (`fn_mes_permissions_etab`), jamais `user.id` par défaut.

## 4. Reçus durables et réconciliation

- Avant tout upload Storage et avant tout scan de pointage, un reçu est écrit en
  Keychain avec les phases `prepared` → `started` → `refused` / `not_sent` / terminé.
- Journal générique (`JoleneCore/Receipts/ReceiptJournal.swift`, livré par le lot 2 T1, décision 23 de
  `DECISIONS_LOT2.md`) : une clé par utilisateur et par domaine (`scan`, `document`, `justificatif`),
  service Keychain `app.jolene.receipts` (`AfterFirstUnlockThisDeviceOnly`, jamais synchronisé, conservé
  à la déconnexion, relu seulement par le même utilisateur) ; un seul essai en vol par domaine ; relecture
  après chaque écriture ; tout échec du trousseau ou reçu illisible bloque l'action (fail-closed), sans
  réparation automatique.
- Règle : **aucun renvoi automatique**. Après un arrêt forcé ou une coupure, l'app
  réconcilie par relecture serveur (état de la présence, ligne `documents_soignants`)
  et ne rejoue une action que si la relecture prouve qu'elle n'a pas été reçue.
- Aucun scan n'est mis en file : le code rotatif est horodaté par le serveur ; un scan hors ligne est refusé avant envoi, un scan incertain est réconcilié par relecture de `scans_pointage`.
  (Amendé le 2026-11-02, décisions 1 et 2 de `docs/mobile-swift/DECISIONS_LOT2.md` : la file
  `src/lib/qr-offline-queue.ts` n'existe que pour le système de pointage ①, non porté, et rejoue
  automatiquement ; un code rejoué serait horodaté à l'heure du rejeu.)

## 5. Session et epoch d'identité

- Le contrôleur de session est un acteur avec un **epoch d'identité** : toute
  connexion, déconnexion ou changement d'utilisateur incrémente l'epoch et invalide
  tous les caches (listes, détails, profil, rôle). Une réponse réseau portant un
  epoch périmé est ignorée.
- La session complète est conservée par supabase-swift dans le Keychain
  (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`, sans sauvegarde iCloud). On ne
  copie pas le schéma Capgo du refresh token stocké à part.
- Rôle résolu par `fn_get_my_role`, raccourci `app_metadata.role` puis repli legacy
  `ETABLISSEMENT`. Rôles non servis nativement : écran de renvoi vers jolene.app,
  aucune RPC `fn_admin_*` embarquée.
- **Écart assumé, rôle `INCONNU`** : le web (`src/hooks/useRole.ts` l.150-165) relit
  `parcours_inscription` et ouvre l'espace soignant si `type_compte = 'SOIGNANT'` (compte en
  cours d'inscription). Le port Swift (`RoleResolution.resolve` → `candidate = nil` →
  `.blocked(.unsupportedRole(nil))`, test `testUnknownRoleIsBlockedWithNil`) renvoie vers
  jolene.app sans ce repli : l'inscription est hors périmètre natif jusqu'au lot 3, qui
  portera le repli `parcours_inscription` avec l'inscription (`PARITE_SOIGNANT.md`).
  Lot 3, T7 : le repli est porté **dans la vue** — `RootView` sert ces `.blocked` (rôle `INCONNU` ou profil
  soignant absent, `OnboardingResolution.concerne`) par l'aiguillage d'onboarding (`OnboardingRootView`), qui relit
  `parcours_inscription` ; `RoleResolution`, `SessionController` et `MobileAccess` sont inchangés et aucun espace
  soignant n'est ouvert sans profil (D9).
- Chaque appel de port de la résolution (restauration, rôle, profil) est borné à 15 s
  (`SessionController.resolutionTimeout`, comme le pilote) ; au-delà, l'état est
  récupérable (`.signedOut` avec message générique, epoch inchangé), jamais un chargement
  sans issue. Depuis le lot 1, la borne est le helper public `bounded(timeout:_:)`
  (`Session/Bounded.swift`) et `resolutionTimeout` est public : les modèles d'écran bornent
  leurs lectures et mutations au même délai. Un délai dépassé sur une mutation impose une
  relecture, jamais un renvoi. L'annulation de l'appelant (vue qui disparaît) lève
  `CancellationError`, jamais le message de délai dépassé.
- Le SDK est observé (`AuthPort.authEvents()` → `SessionController.handleAuthEvent`) : une
  session effacée côté serveur (révocation, déconnexion globale, refresh refusé) avance
  l'epoch et ramène l'écran de connexion sans action de l'utilisateur. Une revalidation
  (reprise après 30 minutes) ne démonte pas l'espace prêt et tolère une erreur transitoire.
- Garde d'environnement : seuls `demo`, `staging`, `production` ; un mode inconnu ou absent
  est refusé (écran bloquant qui nomme la valeur), jamais remplacé par `production` ; clé
  `sb_publishable_` obligatoire, toute clé secrète refusée, ref de projet dans
  l'allowlist, sinon écran bloquant. Le mode démo n'a ni URL ni clé. Les surcharges de
  lancement ne sont honorées qu'en build DEBUG.

## 6. Identifiants d'accessibilité

- Convention reprise du pilote : `tab-accueil`, `tab-explorer`, `tab-missions`,
  `tab-revenus`, `tab-profil` ; `login-email`, `login-password`, `login-submit`,
  `login-scroll` ; `contract-otp` ; cartes et écrans nommés `mission-card-<id>`,
  `mission-detail`, `blocking-screen`.
- Un identifiant est posé sur chaque contrôle qu'un XCUITest doit atteindre, jamais
  déduit du libellé affiché (les libellés changent, vouvoiement compris).
- Les XCUITest atteignent un contrôle par défilement borné dans le conteneur
  identifié ; aucun scénario n'est sauté parce qu'un contrôle n'est pas visible.

## 7. Preuves par niveau

Cinq niveaux hérités du pilote ; un lot n'est livré que si les niveaux exigés par ses
critères de sortie sont acquis. Aucun niveau ne prouve les autres.

| Niveau | Ce qu'il prouve | Où |
|---|---|---|
| 1. Tests injectés | Règles pures, contrats de décodage, transports simulés (PGRST202, 300-303) | `swift test` dans `JoleneCore` et `JoleneSupabase` ; vecteurs golden exportés des tests vitest |
| 2. Démo simulateur | Navigation, écrans, orientation, aucune requête réseau en mode démo | `JoleneUITests` sur iPhone, iPad portrait, iPad paysage (`ios-swift-ci.yml`) |
| 3. STAGING | Connexion réelle, rôle, lecture et mutations relues sur `mejpriaetwgtcstbgfid` | `ios-swift-staging.yml` (dispatch manuel, environnement protégé) |
| 4. Fournisseurs TEST | Stripe TEST, APNs sandbox, SMS de recette | Workflows dédiés, preuves reliées aux objets backend |
| 5. Appareil physique | Caméra, GPS, Keychain, Face ID, push, arrêt forcé | Recette consignée dans `docs/mobile-swift/RECETTE_DEVICE_LOT<n>.md` |

- La preuve est une **assertion** (XCTest, résumé xcresult relu, requête SQL STAGING),
  jamais une capture seule. Les captures sont des artefacts pour l'humain ; leur
  orientation est contrôlée par `scripts/mobile/png-dimensions.mjs` repris tel quel du pilote (déplacé au lot 7).
- Un run sans capture n'est pas une preuve d'orientation ; le résumé du job le dit.
- Les logs publics ne contiennent jamais d'identifiant, de mot de passe ni de jeton :
  rédaction par `policy.redact`, masquage `::add-mask::` de chaque forme encodée,
  xcresult STAGING conservé privé.
- Mode démo explicitement affiché dans l'app ; intégration uniquement sur STAGING avec
  clé publishable et JWT utilisateur. Aucun accès privilégié, aucun repli production.

## 8. Livraison

- Aucun build de livraison, aucune soumission store automatique depuis la CI du lot 0.
  `mobile-delivery.yml` n'est réécrit qu'au lot 6.
- Disque local serré : un seul `DerivedData` (`~/Library/Developer/Xcode/DerivedData/JoleneNative`),
  les packages se compilent avec `swift build` / `swift test` dans leur dossier.
- Toolchain CI fixée (Xcode 26.4.1 build 17E202, runtime iOS 26.2, simulateurs
  « iPhone 17 » et « iPad (A16) ») : jamais de repli silencieux vers une autre version.
