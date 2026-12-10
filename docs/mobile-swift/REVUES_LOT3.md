# Revues fraîches B8 — lot 3 (app iOS Swift native)

Rapports des revues à contexte vierge (CLAUDE.md, B8) des tranches du lot 3, consignés par l'intégrateur sur
`feat/ios-lot3`. Une section par tranche, dans l'ordre d'intégration. Les rapports sont reproduits tels que
rendus ; seuls les niveaux de titre sont décalés d'un cran pour tenir sous le titre de la tranche.

## L3-T0

### Revue fraîche B8 — L3-T0

**Verdict : CLÔTURABLE.** Ni bloquant ni majeur. Dix constats mineurs, à corriger dans la tranche ou dans la suivante.

Périmètre relu : `git diff origin/feat/ios-lot1...origin/lot3/l3-t0`, commits `85d9a8f6` (test) puis `65f0c27e` (docs), soit 11 fichiers et +3 062/−27 lignes. La revue s'est faite en lecture seule. Je n'ai lancé aucun build ni test et fait aucun appel MCP, car ce n'est pas une PR backend. Le dump `supabase/schema/public.sql`, les edges et le web cités sont identiques entre `main` et la branche, et toutes les confrontations ont été faites sur ces fichiers.

#### Ce qui a été vérifié

- **Périmètre.** Aucune ligne Swift, rien sous `supabase/`, `src/`, `ios/`, `android/` ou `mobile-native/`, aucune migration. Pas de SQL redéfini, pas d'ACL touchée. Les fichiers correspondent à la liste T0 du blueprint, plus la garde et la ligne `run:` de `validate-pr.yml`. La garde du lot 1 ne change que par l'ajout à `INTERDITES_NATIF`, ce qui est cohérent.
- **`RPC_SUIVIES`.** Les 14 RPC sont en `a_venir`, lot 3, dans l'ordre du blueprint, juste après `fn_upsert_token_push`. `fn_lier_iban_verifie_document` est dans `RPC_JAMAIS_SUIVIES` : son seul GRANT va à `service_role` (l.83209-83210), et sa garde 42501 passe par `current_user = postgres` quand elle est appelée depuis `fn_enregistrer_mon_iban` (SECURITY DEFINER, l.32305).
- **`rpc-contracts.json`.** Uniquement des ajouts, 41 entrées dans l'ordre des RPC suivies. `types: null` pour `fn_demarrer_inscription`, `fn_enregistrer_parcours_inscription` et `fn_mes_paiements_escrow`, `manifeste: null` pour les deux RPC d'inscription : c'est conforme à `types.ts` et au manifeste. Le GRANT de `fn_types_exercice_autorises` inclut `anon` (`PUBLIC_VOLONTAIRE`).
- **Fiches RPC.** J'ai contrôlé une soixantaine de numéros de ligne cités : tous exacts. Corps confrontés :
  - push (`void`, 6 RAISE, `{success:false,error}`) ;
  - préférences (création de la ligne par défaut, défauts de colonne, enums à 4 et 18 valeurs) ;
  - inscription (4 et 6 exceptions, 7 codes `ACCOUNT_*`, message web du 23505) ;
  - profil (clés sensibles) ;
  - export RGPD ;
  - confirmation de paiement (5 refus) ;
  - contestation (23514 sur `notifications_type_check` l.70815, index l.75280, trigger l.76080) ;
  - IBAN (9 `error_code`, dont 2 avec `error`) ;
  - revenus et escrow (7 états).

  Les REVOKE et GRANT annoncés correspondent au dump pour les 16 RPC du lot 3.
- **Fiches edge.** `register-soignant` : 16 réponses littérales, 2 replis RPPS, 4 messages de l'annuaire, 3 messages de réservation. `stripe-connect-status` : POST, `force=true`, 7 erreurs, `verifyUserOrServiceRole`, 6 statuts du CHECK. `stripe-connect-onboard` : `Origin` obligatoire, 6 erreurs, `return_url`/`refresh_url`. Payload `send-push` : `ALLOWED_DATA_KEYS` (14 clés), clés racine à côté de `aps`, aucun badge. Fiche PSC. Tout est conforme aux sources.
- **Garde `check-rpc-contracts-lot3.node.mjs`.** Relecture à la main des regex contre les sources (délimiteurs `$$`/`$_$`, messages sur plusieurs lignes, `\'` JS) : elles devraient passer. Elles restent fail-closed sur toute re-baseline, comme au lot 1. **Non exécutée ici** : la CI le confirmera à l'ouverture de la PR.
- **Documents.** `LOT3_PLAN.md` est identique au blueprint v2, préambule mis à part (vérifié par `diff`). `DECISIONS_LOT3.md` reprend D1 à D25, toutes « Adoptée » et fidèles au §7. Il contient aussi les critères amendés (l.196-200, plus PSC l.193), la liste B9 (B3, T7, T8, T12, T13, T14a, T14b, T16), les règles HARD STOP n°4 (verbatim, aucun texte juridique nouveau) et les points §6.1 à §6.11 en attente. `RECETTE_DEVICE_LOT3.md` et `PORTE_LOT3.md` sont présents.
- **HARD STOP n°4 et B9.** Aucun texte juridique nouveau ou reformulé. Le classement B9 de la T0 (non B9) est justifié.
- **Secrets.** Aucun littéral sensible. L'IBAN d'exemple ISO 13616 et les refs de projet sont déjà publics dans le dépôt.

#### Notes de l'auteur

1. **Fuite dans l'export RGPD.** Confirmée **dans le dump** : à la l.55300, `notations_recues` est lu sur `notations_missions` avec `note_id = v_uid AND masque = false`, sans `publie_le IS NOT NULL`, contrairement à `evaluations_publiees` (l.69517). Le point est bien renvoyé à Gabrielle. Il reste à confirmer sur la définition live, ce qui sort du cadre d'une revue non backend.
2. **Audit en double.** Confirmé : l.55304-55311 côté serveur, `SectionConfidentialite.tsx` l.42-48 côté web.
3. **Écarts blueprint/dump.** Confirmés : 6 exceptions, 16 réponses. Le 503 `TEST_ACCOUNT_CLASSIFICATION_UNAVAILABLE` figurait déjà, en abrégé, au §2.4 du blueprint (« 503 classification »).

#### Constats mineurs

1. `PARITE_SOIGNANT.md:52` — l'IBAN est placé sous `/soignant/mes-gains`, alors que le web monte `SectionPaiements` dans `/soignant/mon-compte` (`MonCompteSoignant.tsx` l.162-164). Écart de placement à déclarer comme « assumé », comme pour l'export RGPD, ou sous-ligne à déplacer, avec mise à jour du test.
2. `PARITE_SOIGNANT.md:33` — `MonCompteSoignant l.37-48` ne pointe pas les entrées du hub, qui sont vers l.60-120.
3. `PARITE_SOIGNANT.md:27` — la route `/soignant/mon-compte` a pour lot cible « 1 » alors qu'elle porte des sous-lignes du lot 3 → « 1 (T8, T9), 3 (T11) ».
4. `CONTRATS_RPC_SOIGNANT.md:987` — « aucun champ ne peut être vidé » est inexact : une chaîne `''` écrase les champs texte, seuls prénom et nom sont protégés. Le web envoie `|| null`. À préciser pour que T9 envoie `nil`.
5. `CONTRATS_RPC_SOIGNANT.md:1229/1280/1315` — `verify_jwt = false` vient de `config.toml`, qui n'est qu'un mémo selon `CLAUDE.md`. Annoter, et prévoir dans `EdgeResponse` un 401 de passerelle au corps non conforme.
6. `CONTRATS_RPC_SOIGNANT.md:499-500` — « JSON requis » se déclenche avec `p_plateforme = 'WEB'` sans JSON, pas pour un token commençant par `{`.
7. `PORTE_LOT3.md:25` — le critère d'inscription est présenté comme amendé alors que la reformulation attend la validation de Gabrielle (§6.4).
8. `PORTE_LOT3.md:63` — le décompte « 41 RPC » sera faux après L2-T0 : à ajouter à la liste des conflits ou à retirer.
9. `check-rpc-contracts-lot3.node.mjs:312, :370` — deux boucles n'affirment rien si la regex ne trouve rien → remplacer par un `deepEqual` sur les refus attendus.
10. `LOT3_PLAN.md:7` — le renvoi à `LOT2_PLAN.md` est mort jusqu'au merge de L2-T0.

#### Conditions avant merge

- CI verte sur la PR (`validate-pr` avec la « Garde de livraison mobile » à trois fichiers, et la dérive `check-rpc-contracts.mjs` de `ios-swift-ci.yml`). Ces gardes n'ont pas été exécutées pendant cette revue.
- Conflits avec L2-T0 à résoudre en gardant les deux côtés, comme l'auteur l'annonce : `RPC_SUIVIES`, `INTERDITES_NATIF`/« Jamais suivies », `run:`, en-tête et décompte de CONTRATS, `PORTE_LOT3` 6.1, « Dernière mise à jour » de PARITE.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-02)

- Branche créée depuis `origin/feat/ios-lot1` (`3c0eed95`, avec T3, T4a et T8 du lot 1), puis
  `git merge --no-ff origin/lot3/l3-t0` (`65f0c27e`).
- Conflits résolus en gardant les deux côtés : commentaire de `RPC_SUIVIES` dans `check-rpc-contracts.mjs`
  (paragraphe « Lot 3 (T0) » et reclassements du lot 1, dont `fn_suggestions_missions_pour_soignant` en lot 4) ;
  `PARITE_SOIGNANT.md` (« Dernière mise à jour » du lot 1 suivie de la ligne « Lot 3, T0 », ligne Accueil du
  lot 1, ligne `/soignant/profil` du lot 3 et ses trois sous-lignes). `rpc-contracts.json` fusionné
  automatiquement, puis régénéré par `check-rpc-contracts.mjs --update` : 41 RPC, aucun écart.
- Garde exécutée après fusion (ce que la revue n'avait pas fait) : `node --test tests/node/mobile-delivery-plan.node.mjs
  tests/node/check-rpc-contracts.node.mjs tests/node/check-rpc-contracts-lot3.node.mjs` vert (136 tests, 0 échec,
  0 ignoré) ; `check-rpc-contracts.mjs` sans dérive ; `export-golden-vectors.mjs` (1 613 vecteurs) et
  `export-demo-fixtures.mjs` sans diff. Aucun fichier Swift ni web n'est touché par T0 : ni `swift test` ni
  `npx tsc -b` n'ont été relancés pour cette intégration.
- Les dix constats mineurs restent ouverts : ils sont à traiter par T0 (correctif) ou par la tranche suivante qui
  touche le fichier, pas par l'intégration. Le conflit annoncé avec L2-T0 ne se pose pas sur cette branche :
  `origin/lot2/l2-t0` n'est contenu dans aucune autre branche distante (ni `main`, ni `feat/ios-lot1`) ; il se
  résoudra à la reprise de `main` ou de `feat/ios-lot1` quand L2-T0 y sera fusionné.

## L3-T1

### Consignes de l'auteur pour l'intégration (corrections de la revue B8)

Consignées par l'auteur de la tranche, à la demande de la revue fraîche ; le rapport de revue lui-même reste à
reproduire ici par l'intégrateur.

- **`UnwiredPorts.erreur(port:tranche:lot:)`** vit dans `ios-native/Packages/JoleneCore/Sources/JoleneCore/Ports/Lot1Ports.swift`,
  à côté de `erreur(port:tranche:)`, et non dans `Lot3Ports.swift`. L2-T1 la réutilise et ne la redéclare pas dans
  `Lot2Ports.swift` : deux déclarations identiques ne compilent pas (`DECISIONS_LOT3.md`, « Précisions du mémo »).
- **Exceptions métier** (`ios-native/Packages/JoleneSupabase/Sources/JoleneSupabase/RPC/RPCResponse+ExceptionsMetier.swift`) :
  `appeler(…, exceptionsMetier:)`, `executer(fallback:exceptionsMetier:_:)` et la visibilité interne de
  `RPCResponse.executer(fallback:_:)` sont posés par L3-T1 ; L2-T1 les réutilise sans les redéclarer. Le helper suit
  désormais `LOT2_PLAN.md` §2.4 et la liste de tests de son T1 : un SQLSTATE déclaré dont le message commence par
  « permission denied for » (GRANT manquant, incident #835) lève `.contract` au lieu d'être restitué
  (`test42501PrivilegeManquantDeclareEstUneErreurDeContrat`) ; 42501 non déclaré reste une session expirée (lot 1,
  `SupabaseErrorMapping` inchangé). Une seule déclaration subsiste à l'intégration ; en cas d'écart entre les deux
  copies, le comportement exigé par `LOT2_PLAN.md` §2.4 fait foi.
- **`NotificationPreferencesPort.enregistrer(_:context:)`** : écart assumé avec le tableau §2.3 de `LOT3_PLAN.md`
  (`enregistrer(_:, smsAlertes: Bool?, context:)`). Le paramètre `smsAlertes` est retiré :
  `PreferencesNotifications.smsAlertesActives` est la seule source de l'alerte SMS (principe « État dérivé ») ; nil =
  colonne non écrite (parité web `profilSmsPresent`, `PageParametresNotifications.tsx` l.230). T6 implémente cette
  signature.
- **Critère de clôture du lot 1 (L1-T12)** : aucun nom du lot 1 dans `unwiredPorts`
  (`unwiredPorts.filter(Lot1PortsTests.portsLot1.contains).isEmpty`), jamais `unwiredPorts.isEmpty`, qui reste faux
  tant que le lot 3 est ouvert (`PRINCIPES.md` §2). Le test de clôture de L1-T12 prend cette forme.
- **`EdgeResponse`** : un 2xx dont le corps n'est pas un objet JSON (portail captif, proxy, corps vide, `null`,
  tableau, scalaire) est un refus au `fallback`, sans code. `estSucces` reste plus faible que `RPCResponse.estSucces`
  (aucun drapeau exigé, à cause de `stripe-connect-status`) : chaque gateway exige ensuite ses propres clés.
  `delete-account` n'est pas concerné (`issue(corps:)` exige `success == true`).

### Revue fraîche B8 — L3-T1

**Verdict : CLÔTURABLE.** Aucun constat bloquant ni majeur. Six constats mineurs, à traiter dans cette tranche ou dans la suivante.

#### Périmètre

J'ai relu en entier `git diff origin/feat/ios-lot3...origin/lot3/l3-t1` (base `79ad1a81`, identique à la pointe de `feat/ios-lot3`), soit cinq commits :
- `3f211b30` : tests ;
- `020ef84e` : implémentation ;
- `c2f6099d` : docs ;
- `e633ffb6` : tests des corrections ;
- `452973c6` : corrections.

Cela fait 22 fichiers, +1 900/−27. La branche se fusionne sans conflit dans `feat/ios-lot3`.

Méthode : lecture seule, sans build, sans test et sans appel MCP.
- J'ai confronté le code au SDK supabase-swift **v2.55.5** extrait dans DerivedData : `FunctionsClient.rawInvoke` (le relais est vérifié avant `httpError`) et les deux surcharges de `PostgrestBuilder.execute` (Void et Decodable ; rejeu limité à GET et HEAD).
- J'ai confronté les citations au dump `supabase/schema/public.sql` de la branche et aux edges `register-soignant`, `stripe-connect-status`, `stripe-connect-onboard` et `_shared/errors.ts`, ainsi qu'à `_shared/stripe-errors.ts`.

#### Ce qui a été vérifié

##### Conformité au blueprint v2 (T1)

**Fichiers.** Tous les fichiers listés par T1 sont présents :
- les 13 ports backend, chacun avec son stub `Unwired…` ;
- les 4 capacités système hors `Gateways` ;
- `Lot3Results` avec les 9 types exigés ;
- `AuditAction` avec 3 cas de plus ;
- `câblerLot3` dans les deux mondes, sans troisième init (les deux inits du lot 1 sont restés mot pour mot) ;
- `unwiredPorts` étendu ;
- la surcharge `erreur(port:tranche:lot:)`, qui rend pour `lot: 1` le même texte que l'ancienne version ;
- PRINCIPES §2.

**Écarts annoncés par l'auteur.** Je les juge tous acceptables et alignés sur `LOT2_PLAN.md` §2.4 :
- fichiers séparés `RPCResponse+ExceptionsMetier.swift` et `RPCResponse+SansCorps.swift` ;
- `executer` passé en interne ;
- `IssueDesactivationPush` ;
- `statut(force:)` (correction 17) ;
- `ExportDonneesRGPD` ;
- `enregistrer(_:context:)` avec une seule source pour l'alerte SMS.

**Aucun fichier hors périmètre.** `SupabaseAccountGateway` est bien attribué à L3-T1 par le tableau des dépendances. Rien sous `supabase/`, `src/` ni dans l'app ; aucune migration.

##### `EdgeResponse`
- Le corps de `FunctionsError.httpError` est lu avant tout mapping.
- Un 401 donne `.unauthorized`, quel que soit le corps.
- Les refus se lisent à la fois dans un 2xx (drapeaux, ou `error` sans drapeau vrai) et hors 2xx.
- Un 2xx dont le corps n'est pas un objet JSON est un refus au `fallback`. C'était le majeur de la revue précédente : il est corrigé et testé (HTML, vide, `[]`, `null`, scalaires, 201 et 204 vides).
- Un objet sans drapeau n'est pas un refus, ce qui convient à `stripe-connect-status`.
- `x-relay-error` donne `.unknown`, jamais un succès, conformément à l'ordre du SDK.
- Les options sont transmises telles quelles (`force=true`, `Origin`).
- Les codes machine ne sont jamais affichés. J'ai vérifié chaque forme réelle : `_shared/errors.ts` (`error` est le miroir de `message`), `{error:'CODE'}`, `mapStripeError` (`{error: code, message}` toujours accompagné d'un `userMessage`), et `{error, error_code}` de `delete-account`.

##### `SupabaseAccountGateway`
Comportement inchangé :
- `success == true` reste exigé ;
- seuls `error` et `error_code` sont lus ;
- un 401 reste un refus affiché, ce qui est voulu au lot 1.

Aucun autre appelant de `lire` ou de `refus(RPCResponse)`, ni sur la branche ni sur les branches `lot1/*` non intégrées.

##### Exceptions métier
- Ordre respecté : `[CODE DU TRAVAIL]` (exclu dans le `where`, restitué par l'`executer` du lot 1), puis les exceptions déclarées, puis `SupabaseErrorMapping`, inchangé.
- Le refus produit a la forme `{success:false, ok:false, code:"SQLSTATE_x", error}`, comme au lot 2.
- Un SQLSTATE déclaré dont le message commence par « permission denied for » donne `.contract`. Sans déclaration, un 42501 garde le comportement du lot 1.
- Un `JoleneError` levé à l'intérieur traverse `map` sans être modifié.
- Pour les RPC `void`, la surcharge `execute()` → `Void` est bien celle choisie, et 204, 200 vide et `null` donnent un succès. Le contrat `RETURNS void` de `fn_upsert_token_push` est suivi dans `rpc-contracts.json`.
- Les messages et numéros de ligne cités ont été recoupés dans le dump : 30110, 30118, 30127, 32456, 55649, 55652, 64642 et 64645, plus la liste blanche l.32436-32442.

##### Tests
Chaque test porte une règle réelle :
- les gardes de dump (CHECK `journaux_audit_action_check` l.70243, `stripe_connect_onboarding_statut_check` l.72036, enum `canal_notification` l.22-27) ont été vérifiées sur le fichier ;
- `return_url` et `refresh_url` l.202-203 ;
- la liste blanche par `Mirror` ;
- « une seule requête » est comptée partout.

La lecture de fichiers du dépôt par `#filePath` dans JoleneCoreTests sur le simulateur suit un usage déjà établi (`DemoNoNetworkTests`, `LinksAASATests`), compatible avec la porte `skipped === 0`.

##### Régressions des lots 0 et 1
- `DemoNoNetworkTests` : ni `URLSession` ni import réseau dans JoleneCore.
- Sentinelle démo : les stubs lèvent sans aucun réseau.
- Aucun identifiant d'accessibilité, aucun XCUITest et aucun écran touchés ; le comportement dans les trois formats ne change pas.
- Aucun `switch` exhaustif sur `AuditAction`.
- Aucun nom en collision dans l'app, dans JoleneDesign ni sur les branches `lot2/*`, `lot3/*`, `feat/ios-lot{1,2,4,5}`.
- `AppContainer` passe bien par `DemoWorld.gateways()` et `SupabaseGateways.make`, qui appellent tous deux `câblerLot3`.

##### Concurrence (Swift 6)
- Tous les ports sont `Sendable`, de même que les types d'échange.
- Les closures de décodage ne s'échappent pas.
- Aucun `MainActor` n'est requis à ce stade.

##### Juridique, B9 et secrets
- **HARD STOP n°4** : aucun texte nouveau affiché à l'utilisateur, aucun wording juridique.
- **B9** : aucun selon le blueprint. Les ports Stripe, paiements et IBAN ne sont que des interfaces dont les stubs lèvent une erreur, sans aucun flux monétaire.
- **Secrets** : aucun littéral suspect. L'IBAN de test est l'exemple ISO 13616 prévu au §2.7.

#### Constats mineurs
Le détail (fichier:ligne et correction attendue) est dans la liste `mineurs` :
1. Des erreurs de la plateforme Supabase (`BOOT_ERROR`, `WORKER_LIMIT`, `NOT_FOUND`) seraient affichées telles quelles. Point à confirmer selon la présence de `x-relay-error`.
2. Un `error` qui n'est pas du texte, dans un 2xx sans drapeau, n'est pas traité comme un refus.
3. Le garde sur la source de l'edge `stripe-connect-onboard` est absent du filtre `paths` de `ios-swift-ci.yml`.
4. Trois écarts de signature (`desactiver`, `statut(force:)`, `exporter`) ne sont pas consignés dans REVUES_LOT3.
5. Les assertions à liste exacte sur `unwiredPorts` casseront à l'arrivée du bloc du lot 2, et la consigne de coordination n'existe que côté lot 3.
6. L'en-tête de `Lot3Ports.swift` dit que toutes les méthodes reçoivent un contexte, mais `desactiver(token:)` n'en reçoit pas, sans que ce soit expliqué.

#### Pour l'intégrateur
- Si L2-T1 est intégré lui aussi : conserver une seule copie de `RPCResponse+ExceptionsMetier.swift` (conflit add/add) et une seule déclaration de `UnwiredPorts.erreur(port:tranche:lot:)`. Comme le consigne REVUES_LOT3, c'est `LOT2_PLAN.md` §2.4 qui fait foi.
- Lot 1 n'est pas clos (T4b, T5, T6, T10, T12) : à chaque reprise de `feat/ios-lot1`, ajuster les listes `portsEnAttenteLot1` en gardant le bloc du lot 3, et formuler le critère de L1-T12 comme un filtre, jamais comme `unwiredPorts.isEmpty`.
- Ni build ni test n'ont été lancés pour cette revue. La CI, `swift test` en concurrence stricte et les trois formats du simulateur, fait la preuve.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-03)

- `int-lot3` créée depuis `origin/feat/ios-lot3` (`79ad1a81`). `git merge --no-ff origin/feat/ios-lot1` : déjà à jour
  (`3c0eed95`, déjà contenu depuis l'intégration de L3-T0 ; aucune avancée du lot 1 à reprendre, donc aucune liste
  `portsEnAttenteLot1` à ajuster).
- `git merge --no-ff origin/lot3/l3-t1` (`452973c6`) → `2f893735`, sans conflit.
- Consignes « Pour l'intégrateur » : aucune branche `lot2/*` n'est contenue dans `feat/ios-lot3`, la déduplication de
  `RPCResponse+ExceptionsMetier.swift` et de `UnwiredPorts.erreur(port:tranche:lot:)` ne se pose donc pas ici ; elle
  s'appliquera à la rencontre avec L2-T1 (`LOT2_PLAN.md` §2.4 fait foi).
- La liste `mineurs` citée par le rapport (fichier:ligne de chaque constat) n'accompagnait pas le texte transmis à
  l'intégrateur ; les six constats restent ouverts, à traiter par T1 (correctif) ou par la tranche suivante qui touche
  le fichier.

## L3-T1b

### Revue fraîche B8 — L3-T1b

**Verdict : CLÔTURABLE.** Aucun bloquant, aucun majeur, huit constats mineurs.

#### Périmètre

J'ai relu `git diff origin/feat/ios-lot3...origin/lot3/l3-t1b` en entier : 9 fichiers, +1 766 lignes.
- La base de fusion est bien la pointe actuelle de `feat/ios-lot3` (79ad1a81).
- Quatre commits, tests d'abord : b9701f71 (tests) puis fbdd76a0 (code), et 81daa073 (tests des corrections) puis 65cbd9a4 (corrections).
- Fichiers touchés : les sept composants et leur fichier de tests, tous nouveaux sous `JoleneDesign`, plus une puce dans `DECISIONS_LOT3.md`. Cette puce est un bloc séparé du bloc modifié par L3-T1 (vers la l.151 contre l.115-122), sans conflit attendu.
- Rien sous `src/`, `supabase/`, `ios/`, `android/` ni `mobile-native/`, aucun fichier d'app, pas de CI.

La revue s'est faite en lecture seule, sans build, sans test du projet et sans appel MCP.
- Pour recouper, j'ai copié les six sources web dans le scratchpad et lancé deux petits scripts Node v24.14.0 hors dépôt : vecteurs de hachage et d'initiales, et rapports de contraste.
- `LOTS_2_5_DECISIONS.md` du scratchpad a été effacé. Le cadre a donc été lu dans les copies du dépôt : `LOT3_PLAN.md` (§2.1, T1b, T4-T6, T11, T12), `DECISIONS_LOT3.md`, `PRINCIPES.md` et `CLAUDE.md`. Pour le lot 4, j'ai lu directement la branche `origin/lot4/l4-t1b`.

#### Ce qui a été vérifié

- **Blueprint T1b.** Les sept fichiers prévus sont là, avec tests de contraste clair et sombre, de cibles 44 pt et d'identifiants. Le critère « XCUITest indirect » est respecté. Les composants n'utilisent que des API iOS 16 (`ViewThatFits`, `dynamicTypeSize`, `.tint`, `overlay {}`) et les jetons dynamiques existants.
- **Gardes de dérive.** J'ai relu dans les fichiers web chacune des 28 chaînes cherchées par les tests, ainsi que les blocs relus par extraction (`TEXTES.soignant`, liste `FALLBACK_COLORS`, lignes à 14 espaces de la note et des boutons) : toutes présentes à l'identique. Tous les numéros de ligne cités dans les docs sont exacts (ToggleCanal l.442-461, matrice l.402-413, `aria-label` l.410, MesGains l.664 et l.748, DemandePermissionPush l.20-28, l.149, l.158, l.164, ChangementMotDePasse l.198-242, AvatarUpload l.10-31, l.78, l.117, l.179).
- **Vecteurs Avatar.** J'ai recalculé avec le code web sous Node les 22 hachages (et leurs index de couleur) et les 15 jeux d'initiales : 0 écart. J'ai contrôlé que les accents du fichier de tests sont précomposés (`É` = C3 89). Le port Swift (`&<<`, `&-`, `&+` sur `Int32`, puis `Int(magnitude)`) est équivalent à `| 0` suivi de `Math.abs`, y compris pour `Int32.min`. L'emoji donne `\ud83d` sur le web : c'est l'écart documenté.
- **Contrastes.** J'ai recalculé chaque assertion. Toutes tiennent, par exemple :
  - rose / cloud 2,51 ;
  - rose-700 / rose100 3,54 ;
  - bubblegum / lavender 5,18 ;
  - butter-800 / butter100 4,09 ;
  - blanc sur émeraude 4,87 (le minimum) ;
  - `#2B183D` sur les arrêts du dégradé : de 4,95 à 10,81 ;
  - raison du blocage sous voile : 2,04 à 2,12, donc bien sous AA comme le test l'affirme ;
  - remplissage de la jauge sur mauve-100 : de 3,12 à 6,10 en clair.

  `bubblegum` sur rose100 (4,44) reste exclu, selon le précédent `SlotList` du lot 1.
- **Swift 6 et concurrence.** Les motifs sont ceux du lot 1, déjà verts en CI sous Xcode 26.4.1 :
  - types imbriqués `Presentation` et `Appearance` non isolés, appelés depuis des tests non `@MainActor` ;
  - `nonisolated static` uniquement sur des types `Sendable` ;
  - tests de rendu marqués `@MainActor`.

  Aucun `@unchecked`, `nonisolated(unsafe)`, `Task` ni `try!`.
- **HARD STOP n°4.** Aucun texte juridique nouveau ni reformulé. Les textes repris (pré-prompt, libellés de force, critères, « Changer ma photo de profil ») sont verbatim et gardés par un test. Les textes seulement vocalisés (« environ », « Montant indisponible », « critère rempli / non rempli ») sont listés dans `DECISIONS_LOT3.md` pour relecture par Gabrielle (§6.7). Le texte affiché reste verbatim. B9 n'est pas touché.
- **Corrections de la revue précédente.** M1 et m1 à m4, m7 à m9 sont effectifs dans le code et les tests :
  - identifiants `push-preprompt-activer` / `-plus-tard` / `push-ouvrir-reglages`, avec surcharge et dérivation ;
  - capsule sur une ligne, rectangle arrondi de rayon 8 au-delà (8 ≤ marge horizontale, le raisonnement est juste) ;
  - fond de PermissionCard posé sur la carte bornée ;
  - raison du blocage dans le libellé et hors du voile ;
  - règle commune `spokenText` ;
  - identifiants `compte-mdp-*`.

  Le XCUITest `app.switches[id].tap()` touche le centre de la ligne, donc le libellé, ce qui bascule l'interrupteur une seule fois.
- **Régressions lots 0 et 1.** Aucun identifiant existant touché ; DemoNoNetworkTests, sentinelle démo et matrice des trois formats sont inchangés. Seule collision de nom dans les branches : `StatusPill` du lot 4 (constat 1). `Segment` du lot 5 est imbriqué dans un type du cœur, sans conflit.
- **Divers.** Aucun réseau, aucun littéral qui ressemble à un secret. `XCTSkip` sur une source absente est bien bloqué par la porte `skipped === 0` de la CI.

#### Constats mineurs

1. **`StatusPill.swift:28` — doublon du lot 4.** `origin/lot4/l4-t1b` contient déjà `Components/StatusPill.swift`, copie exacte de la version d'avant revue (fbdd76a0) ; la version corrigée (65cbd9a4) en diverge. À la rencontre des deux branches sur main, il y aura un conflit add/add. Avec la règle « garder les deux côtés », `public struct StatusPill` serait déclaré deux fois et le build casserait.
   - **Correction :** écrire dans la PR et dans DECISIONS que la version lot 3 l'emporte et que la copie du lot 4 est supprimée. L'API utilisée par le lot 4 reste compatible.
2. **`AmountRow.swift:108-126` — disposition instable.** `ViewThatFits` juge sur la largeur idéale du texte sur une ligne : un titre long fait passer la ligne en colonne. Dans T12, les lignes alterneront entre les deux dispositions, alors que le web garde toujours le montant à droite (MesGains l.736-737).
   - **Correction :** disposition en ligne par défaut, titre flexible, colonne montant en `fixedSize` ; colonne seulement aux tailles d'accessibilité. Ajouter un test avec un titre long.
3. **`AmountRow.swift:115-118` et `StatusPill.swift:120` — testabilité pour T12.** Avec `children: .ignore` et aucun trait, le montant affiché tel quel est illisible par XCUITest (le libellé est « environ … »), il n'y a qu'un identifiant pour les trois prévus par T12 (l.703-704), et les éléments sortent en `otherElements`.
   - **Correction :** documenter le montage et le contrat d'assertion, et ajouter `.isStaticText`.
4. **`AvatarView.swift:95,109-110` — zone de tap.** `scaledToFill` déborde ; `clipShape` ne coupe pas la zone de toucher, ce qui l'étendrait hors du cercle dans le bouton de T10.
   - **Correction :** `.contentShape(forme)`.
5. **`PermissionCard.swift:85-86` — largeur.** La doc dit 448 px (`sm:max-w-md`) mais la valeur est 480, figée par le test (l.521).
   - **Correction :** aligner sur 448 ou justifier 480.
6. **`PasswordCriteriaList.swift:101-102` — « Force : ».** Deux `Text` dans un `HStack` : l'espace dépend de l'espace final du premier, et le tout ne passe pas à la ligne comme une phrase aux tailles d'accessibilité.
   - **Correction :** concaténer les `Text`, avec `foregroundColor` (cible iOS 16).
7. **`JoleneDesignLot3Tests.swift:20` — angle mort de la CI.** Les six sources web relues ne sont pas dans les `paths` d'ios-swift-ci.yml (l.13-33, l.36-56), pas plus que `src/index.css` du lot 1. Une PR web merge sans rouge et le natif reste figé jusqu'à la prochaine PR iOS. Le report à T17 n'est noté que dans le scratchpad.
   - **Correction :** l'inscrire dans DECISIONS_LOT3 ou PORTE_LOT3.
8. **`AvatarView.swift:9` — promesse « aucun réseau » non verrouillée.** Aucune garde ne couvre JoleneDesign ; DemoNoNetworkTests ne lit que JoleneCore.
   - **Correction :** garde statique sur `Sources/JoleneDesign` (aucun `URLSession`, `AsyncImage` ni `URL(string:`).

#### Notes pour les tranches suivantes (pas des défauts de T1b)

- **T12.** Sur le web, le montant « net salarié » est un bouton « Voir le détail de l'estimation salariale » (MesGains l.738-744), qui ouvre le détail des cotisations. Ce bouton n'apparaît ni dans LOT3_PLAN ni dans PARITE_SOIGNANT, et AmountRow n'a pas d'emplacement d'action. Il faut le porter (bouton autour de la ligne ou action dédiée) ou le déclarer comme écart assumé.
- **T12 (opacité).** La matrice web utilise `opacity-40`, ToggleRow 0,5 partout. L'écart est insignifiant, à consigner si T6 veut la parité stricte.
- **Autres tranches.** Les notes de l'auteur pour T5, T9, T10, T11 et T12 sont justes : T5 utilise `pushSoignant`, T9 et T10 fournissent une `Image` déjà chargée, T11 passe les critères de JoleneCore, T12 passe les chaînes de `MontantMission`.

#### Conditions avant merge

- **CI.** ios-swift-ci verte sur les trois formats (iphone, ipad-portrait, ipad-landscape), avec JoleneDesignTests exécutés, `skipped == 0` et `failed == 0`. Ce sera la **première exécution iOS réelle** des 28 tests : rendu UIHostingController, mesures 44 pt, retour à la ligne de StatusPill.
- **Corps de PR.**
  - Toolchain locale Xcode 16.4 / iOS 18.6 contre Xcode 26.4.1 en CI.
  - Tests jamais exécutés sur iOS, seulement build-for-testing.
  - « Livré ≠ mergé » : aucun XCUITest visible à cette tranche.
  - Résolution du doublon StatusPill avec le lot 4 (constat 1).
- **Gabrielle.** Les trois textes seulement vocalisés sont à relire (§6.7). Ce n'est ni un HARD STOP ni du B9.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-03)

- `git merge --no-ff origin/lot3/l3-t1b` (`65cbd9a4`) → `eee72265`. `DECISIONS_LOT3.md` fusionné automatiquement : la puce
  de T1b et le bloc modifié par T1 sont distincts, comme la revue l'annonçait. Aucun autre fichier commun.
- Constat 1 (doublon `StatusPill`) : `feat/ios-lot3` ne contient aucune branche du lot 4, le conflit add/add ne se pose
  pas ici. Il reste à résoudre à la rencontre avec `lot4/l4-t1b` selon la correction proposée par la revue (une seule
  déclaration, la version du lot 3) ; « garder les deux côtés » ne s'applique pas à ce fichier, puisque deux
  `public struct StatusPill` ne compilent pas.
- Les huit constats mineurs restent ouverts, à traiter par T1b ou par la tranche consommatrice (T5, T6, T10, T11, T12).
  Les JoleneDesignTests (dont `JoleneDesignLot3Tests`) ont été compilés par `build-for-testing` (voir L3-T2), mais pas
  exécutés : la première exécution iOS reste celle de la CI.

## L3-T2

### Revue fraîche B8 — L3-T2

**Verdict : CLÔTURABLE.** Aucun bloquant, aucun majeur. Cinq mineurs sont à traiter dans la tranche ou dans le corps de PR.

Branche relue : `origin/lot3/l3-t2` (e834ef0c), comparée à `origin/feat/ios-lot3` (79ad1a81) avec `git diff A...B`. 26 fichiers, dont 7 JSON golden.
Mode : lecture seule (aucun build, aucun test projet, aucun MCP, aucune écriture). Le cadre scratchpad (LOTS_2_5_DECISIONS.md, LOT3_PLAN.md) est absent du disque. J'ai relu à la place `docs/mobile-swift/LOT3_PLAN.md` (§T2, v2), `DECISIONS_LOT3.md`, `PRINCIPES.md` et `CLAUDE.md` sur la base.

#### Ce qui a été vérifié

- **Exporteur** (`scripts/mobile/export-golden-vectors.mjs`)
  - L'exception nommée D22 est bornée à `pushNative.ts`, clé = URL du parent. Les modules inertes lèvent à l'appel, à la lecture ou à la conversion. `./nativeLinks` reste réel.
  - Garde des imports : présente (voir mineur 1).
  - Les `case` sont extraits par l'AST TypeScript, bornés au corps de `navigationPathForEvent`, avec échec sur un `case` non littéral.
  - `canon()` suit `JSON.stringify` (undefined, trous, toJSON, nombres non finis) ; sa garde de démarrage est relue.
  - `canonEcrit` refuse `undefined` et vérifie l'aller-retour JSON. `verifieVitest` compare la forme écrite.
  - Les cas vitest des 6 modules sont recopiés fidèlement : 15 attentes pushNative, paiement, finance, profil, modes.
  - La CI fait bien `npm ci`. `typescript` et `@capacitor/core` sont des dépendances du dépôt.
- **Ports Swift comparés ligne à ligne au web**
  - `navigationPathForEvent` + `valeurTexte` / `segment` / `lienExplicite`.
  - `missionFinanceDisplay` : contrat effectif, correction Rist, `??` JS, `Math.round`.
  - `paiementSoignantUi` : `Number()`, `toFixed(2)` exact avec égalités vers la plus grande valeur absolue, `localeCompare` sur un domaine uuid, `??` contre texte vide.
  - `valider-profil-soignant`, `{error}` en HTTP 200 compris.
  - `session-count` : `parseInt`, `String(n)` aux chiffres les plus courts.
  - `preferencesModesExercice` et listes RPPS (constantes.ts l.55, l.61 ; register-soignant l.49, l.260-261).
- **Émulation hors disque de la logique Swift relue, contre les vecteurs versionnés : 0 divergence**
  - paiement : 284 répartitions + 344 classements ;
  - finance : 560, y compris les assertions de type strict, aucun montant texte ;
  - push : 873 vecteurs sans lien ;
  - session : 72 (seuls écarts : −0 contre 0, égaux en Swift) ;
  - profil : 277.
  - `typesRoutes` du web est identique à `PushRouting.typesRoutes` : 32 types, même ordre.
  - Les liens explicites (139 vecteurs) dépendent de `JoleneLink.normalize` du lot 0, non modifié. Le contrôle à la main des 25 formes de `LIENS` ne montre aucun écart.
- **Libellés (HARD STOP n°4)**
  - Ils sont verbatim, octet pour octet, et en NFC des deux côtés : missionFinanceDisplay.ts l.103-104, l.115-116, l.126-127 ; paiementSoignantUi.ts l.103-114. Les citations de lignes sont exactes.
  - Aucun texte nouveau. Modes d'exercice et RPPS : codes et listes seulement, aucun blocage de mode d'exercice. L'exception AS (`InscriptionSoignant.tsx` l.221-222) est bien renvoyée à T8.
- **Décisions et blueprint**
  - D5 : les colonnes exactes de `MesGains.tsx` l.95 sont vérifiées, la correction reste inactive ; un témoin à 336,96 est présent.
  - D11 et D22 sont respectées.
  - Écarts déclarés et acceptables : 7 fichiers au lieu de 6, rôles en plus, `incrementerSession`, code unique `PROFIL_INVALIDE`.
- **Intégration**
  - `ValeurJSON.swift` a le même blob que L2-T2 (ce9754d3).
  - Aucune collision de type avec la base, L2-T2, L3-T0, L3-T1 ou L3-T1b.
  - Le filtre de chemins `ios-swift-ci.yml` couvre les 6 modules (pull_request et push).
- **Concurrence**
  - Types `Sendable`, règles statiques pures, aucun état partagé.
  - Je n'ai pas repéré d'erreur de compilation ni de `var` non muté (le job CI exige 0 avertissement).
- **Non-régression lots 0 et 1** : ni UI, ni identifiants d'accessibilité, ni DemoNoNetworkTests, ni sentinelle démo, ni formats de lien ne sont touchés. Aucun littéral ressemblant à un secret. Aucun fichier hors périmètre.

#### Mineurs

1. **Garde des imports de `pushNative.ts` par regex** (`export-golden-vectors.mjs:139`). Elle ignore les guillemets doubles, les imports à effet de bord et `export … from`. → Passer par l'AST TypeScript.
2. **Le rejeu golden du push contourne `path(userInfo:)`** (`RulesPushRoutingTests.swift:15`, `PushRouting.swift:83`). → Rejouer via `userInfo` (String/NSNumber).
3. **`montantRestant` calculé côté client** (`EtatPaiement.swift:95`). Il est en tension avec PRINCIPES §3 / D4, et D5 ne couvre que la correction Rist. → Le consigner pour T12/T13.
4. **Primitive `trim` en double avec `JSTexte` de L2-T2** (`PrimitivesJS.swift:24-26`). → Tâche d'intégration tracée : un seul port.
5. **Précisions de doc** (`ValidationProfil.swift:10, :65`). → Citer le `catch` l.197-198 ; parler de « toute unité de substitution non appariée ».

#### Ce que je n'ai pas pu prouver (laissé à la CI)

- `swift build --build-tests` / `swift test` de JoleneCore sur macOS et sur le simulateur.
- `node scripts/mobile/export-golden-vectors.mjs` suivi de `git diff --exit-code`, en particulier pour l'absence de changement des fichiers lots 0 et 1 avec le nouveau `Collecteur`.
- Les 139 vecteurs de liens rejoués contre `JoleneLink.normalize`.

#### Pour le corps de PR

Reprendre les conflits annoncés avec L2-T2 :
- la double déclaration de `constantes` ;
- les sections de règles à prendre entières de chaque branche ;
- `fichiers` ;
- `Golden.fichiers` ;
- le filtre de chemins de `ios-swift-ci.yml`.

Y ajouter les mineurs 3 et 4.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-03)

- `git merge --no-ff origin/lot3/l3-t2` (`e834ef0c`) → `32e2d0f7`, sans conflit. Aucune branche `lot2/*` n'étant
  contenue dans `feat/ios-lot3`, les conflits annoncés avec L2-T2 (`constantes`, sections de règles, `fichiers`,
  `Golden.fichiers`, filtre de chemins de `ios-swift-ci.yml`) et le mineur 4 (un seul port de `trim`/`JSTexte`) se
  poseront à la rencontre avec le lot 2, pas ici. Les cinq mineurs restent ouverts.
- **Vérifications exécutées sur `32e2d0f7`** (pointe contenant T1, T1b et T2 ; c'est ce que les trois revues avaient
  laissé à la CI) :
  - `node --test tests/node/mobile-delivery-plan.node.mjs tests/node/check-rpc-contracts.node.mjs
    tests/node/check-rpc-contracts-lot3.node.mjs` : 136 tests, 0 échec, 0 ignoré. Aucun test Node n'est dédié à
    `export-golden-vectors.mjs` : ses gardes (`canon`, `canonEcrit`, `verifieVitest`, `case` bornés) s'exécutent à
    l'export ci-dessous.
  - `node scripts/mobile/export-golden-vectors.mjs` : 4 306 vecteurs, dont ceux du lot 3 (`push-routing` 1 013,
    `session-count` 72, `mission-finance-display` 560, `paiement-soignant-ui` 651, `valider-profil-soignant` 277,
    `preferences-modes-exercice` 97, `professions-rpps` 23). Aucun diff sous `ios-native/` ni `scripts/mobile/`, aucun
    fichier non versionné : les fichiers des lots 0 et 1 sont inchangés avec le nouveau `Collecteur`.
  - `node scripts/mobile/export-demo-fixtures.mjs` : aucun diff.
  - `node scripts/mobile/check-rpc-contracts.mjs` : 41 RPC, aucune dérive.
  - `swift build --build-tests` puis `swift test`, avec `-Xswiftc -strict-concurrency=complete`, toolchain locale
    Xcode 16.4 (16F6) : JoleneCore 356 tests XCTest, 0 échec, 0 ignoré, 0 avertissement ; JoleneSupabase 200 tests,
    0 échec, 0 ignoré, 0 avertissement (hors `.build/checkouts/`).
  - `xcodebuild build-for-testing -scheme Jolene` sur le simulateur existant « Jolene iPhone 16 Pro Max » (iOS 18.6),
    `-derivedDataPath` dans le worktree, `COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO` : `TEST BUILD
    SUCCEEDED`, 0 avertissement de compilation (seules les notes « Metadata extraction skipped » de
    `appintentsmetadataprocessor`). Cibles compilées : app, JoleneUITests, JoleneCoreTests, JoleneSupabaseTests et
    JoleneDesignTests.
- **Non exécuté** : aucun test sur simulateur, ni unitaire iOS ni XCUITest (disque presque plein, consigne de la
  tâche). L'exécution sur les trois formats (iphone, ipad-portrait, ipad-landscape) avec `skipped == 0` reste la preuve
  apportée par la CI, en Xcode 26.4.1 (16.4 en local).
- Aucun correctif d'intégration n'a été nécessaire, donc pas de commit `fix(ios-native): intégration lot 3 …`. Les
  dossiers de build (`.build` des packages, `-derivedDataPath`) ont été supprimés après vérification.

## L3-T3

> **Intégrée sous le nom « L3-T3a » seulement** (livraison partielle). T3 reste ouverte jusqu'à T3b (coordinateur de
> liens de L1-T10, XCUITest sur trois formats) et sa propre revue fraîche B8.

### Revue fraîche B8 — L3-T3

**Verdict : CLÔTURABLE, pour la livraison partielle L3-T3a seulement.** Aucun bloquant, aucun majeur, sept mineurs. **T3 n'est pas close** : le critère « Universal Links complets » n'est pas atteint tant que T3b n'est pas faite (coordinateur et XCUITest sur 3 formats). L'auteur le dit lui-même et le consigne.

#### Périmètre

J'ai relu `git diff origin/feat/ios-lot3...origin/lot3/l3-t3-v2` en entier : base `2297747d`, HEAD `84ece4a4`, 7 commits, 10 fichiers, +1 039/−33. Ordre des commits : tests d'abord à chaque passe (`35c1fa97`, `16bc5253`, `df5a5b30`), puis le code, puis la doc (`84ece4a4`). La revue s'est faite en lecture seule : ni build, ni test, ni appel MCP, car rien ne touche au backend. Les journaux de l'auteur (`t3fix-test*.log` : 376 tests, 0 échec, 0 avertissement) sont un indice, pas une preuve ; la CI tranchera.

#### Ce qui a été vérifié

- **Absence de L1-T10, confirmée.** Aucune branche distante n'a `onOpenURL`, `onContinueUserActivity`, `DeepLinkCoordinator.swift` ou `DeepLinkIntent.swift`. Les seules occurrences sont des commentaires (`PresentateurRenvoiWeb.swift`, qui n'est qu'un protocole sans implémentation). Il était donc impossible de livrer T3 en entier ; requalifier la branche en T3a avec un reliquat T3b est honnête : PARITE ne change aucun statut et aucun critère n'est revendiqué.
- **Nom `DestinationLien`.** Le renommage est justifié : LOT1_PLAN l.53 et l.304-305 attribuent `Links/DeepLinkIntent.swift` et `DeepLinkIntentTests` à L1-T10, avec un autre rôle (intention différée, epoch). Les branches WIP du lot 3 (`wip/lot3-l3-t6`, `t9`) ne font référence ni à l'ancien nom ni au nouveau.
- **Table de routage.** Toutes les sources web citées sont exactes :
  - `src/App.tsx` : l.286, 290, 291, 313, 314, 325, 327, 335, 339, 341, 393, 395-397, 399-400, 417-418, 433, 437 ;
  - `MesGains.tsx` : l.833 et l.899-900 ;
  - `PageStripeConnect.tsx` : `success === 'true'` ;
  - `stripe-connect-onboard` : l.202-203 ;
  - `pushNative.ts` : l.294-296 ;
  - `BarreNavigation.tsx` : l.37 ;
  - `InscriptionRapide.tsx` : l.35-42 ;
  - `InscriptionSoignant.tsx` : l.109-117.

  PSC, `/inscription/etablissement`, `/inscription/soignant/completion` et `/inscription/succes` restent dans Safari. L'AASA garde ses 15 motifs. La séparation `.profil` / `.monCompte` et le maintien de score et fiabilité sur le hub suivent le blueprint v2, et l'écart est consigné.
- **`DestinationLien.ecranNatifLivre`.** Les `switch` sont exhaustifs, y compris sur `SectionRevenus` et `EtapeInscription.Page` : un nouveau cas ou la fusion de `.favoris` (L1-T4b) ne compilera pas sans sa ligne, ce qui verrouille bien le gap. `.serieDetail` part en Safari, conformément à la décision 11 du lot 1. Factures, bulletins et avances restent web (D4).
- **Vecteurs push.** J'ai recalculé les familles depuis `push-routing.json` : 890 chemins non nuls, mêmes 15 familles et mêmes décomptes, avec 448 destinations natives et 442 renvois web. Le test n'est plus tautologique : la famille se lit sur le texte du chemin, indépendamment du routeur.
- **Masquage (PRINCIPES §7).** Tout segment hors vocabulaire est masqué. La query et le fragment ne sont signalés que par leur présence. Les identifiants de rappel passent par la description déjà masquée d'`AuthCallbackCredentials`. Les tests couvrent les jetons de chemin (`/etab/invitation`, `/contrat`, missions, série) et de query/fragment, sous trois formes : `describing`, `reflecting` et l'interpolation.
- **Comportement à l'exécution.** `AccueilPresentation.renvoiWeb` rend les mêmes valeurs qu'avant pour `/soignant/presences` et `/soignant/notifications`. Sans ce passage par `DestinationLien`, le bouton de notifications de l'Accueil aurait disparu dès T3a. Aucun autre consommateur de `JoleneRoute` n'existe dans l'app ni dans JoleneSupabase, et l'app n'est pas modifiée.
- **Points de fusion avec le lot 1.** Ils sont exacts :
  - `lot1/t9` `EcransNatifs.swift` l.42-50 : `/soignant/mon-compte` y donnerait `nil` en silence ;
  - `FeatureFlagsTests` l.147 ;
  - `lot1/t4b` `case favoris` ;
  - `lot1/t5` `MesMissionsPresentationTests` : non affecté ;
  - `lot3/l3-t4-v2` : aucun fichier commun.
- **Concurrence Swift 6.** Tous les types sont des valeurs `Sendable`, les `static let` portent des types `Sendable`, rien n'est `@MainActor` et aucune erreur n'est avalée.
- **HARD STOP n°4 et B9.** Aucun texte visible par l'utilisateur ni texte juridique. Aucune RPC, aucune logique Stripe : `RetourConnect` ne fait que lire une query, et sa doc impose de relire le statut. Je ne classe pas la tranche en B9.
- **Régressions des lots 0 et 1.** Identifiants d'accessibilité, `DemoNoNetworkTests` (imports Foundation seuls, pas d'`URLSession`), sentinelle réseau démo et XCUITest sur les 3 formats : rien n'est touché. Aucun XCUITest n'est ajouté, donc aucune fragilité iPad n'est introduite.
- **Secrets.** Seulement des littéraux de test (`SECRET1`…`SECRET10`, `ABCD-12`, `XY12`).

#### Constats mineurs

1. **Numéros de ligne de PARITE décalés d'une ligne** : `DECISIONS_LOT3.md:193`, `:196` et `DestinationLienTests.swift:73`. Le détail de série est à la l.49 (et non l.48), `/soignant/score` à la l.63 (et non l.62). Citer la route plutôt que le numéro.
2. **Commentaires qui renvoient à la route brute** : `PushRouting.swift:5` et `LinkRouter.swift:43-44` (et `AccueilScreen.swift:15`, hors diff) orientent encore vers `LinkRouter.resolve(link:)`, contre la règle de `JoleneRoute.swift:10-11`. Pointer vers `DestinationLien(link:)?.destination`. En T3b, l'API du coordinateur et des taps ne doit accepter qu'une `DestinationLien`.
3. **En-tête de `DestinationLien.swift:9`** : il promet « la page web au lieu d'un écran vide », mais les onglets provisoires Mes missions et Revenus (l.78-83) comptent comme livrés. Reformuler l'en-tête.
4. **Masquage limité à `description`** : `dump()` et `Mirror` exposent encore `canonique`, les identifiants et la query d'inscription (`LienMasque.swift:48`, `:81` ; `DestinationLien.swift:28`). Ajouter `CustomReflectable` avec un test, ou au moins étendre la règle écrite.
5. **`LienMasque.swift:32`** : `url.path` décode `%2F`, ce qui coupe un segment dynamique en plusieurs. Préférer `url.path(percentEncoded: true)`.
6. **`DECISIONS_LOT3.md:178`** : l'IBAN n'est pas une sous-ligne de `/soignant/mes-gains`. Le web le monte dans `MonCompteSoignant.tsx` l.164. Corriger la justification de T14b ; la conclusion « sans objet » ne change pas.
7. **Suivi de T3b** : il ne figure que dans `DECISIONS_LOT3.md`. Ajouter une ligne dans `PORTE_LOT3.md` (ou dans la clôture T17), et faire consigner par l'intégrateur « L3-T3a seulement » dans `REVUES_LOT3.md`.

#### Notes pour T3b (pas des défauts de T3a)

- Le libellé DEBUG `deeplink-route` attendu par T5 ne doit pas reprendre `description` : celle-ci masque les identifiants, et T5 ne pourrait plus vérifier vers quelle mission un tap mène. Prévoir un format propre au DEBUG.
- Depuis le masquage, les messages d'échec d'`XCTAssertEqual` montrent deux `.safari` différents sous le même gabarit. Les tests contournent le problème en passant le lien en message ; garder cette habitude.

#### Conditions avant merge

- CI verte : `swift test` des deux packages en `strict-concurrency=complete` sans avertissement, et exporteurs sans diff.
- L'intégration sur `feat/ios-lot3` porte le nom « L3-T3a » ; T3 reste ouverte jusqu'à T3b et sa propre revue B8.
- Les tranches T5, T7 et T14a restent bloquées par L1-T10, qu'il faudra fusionner selon les points consignés dans `DECISIONS_LOT3.md`.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-08)

- `git merge --no-ff origin/lot3/l3-t3-v2` (`84ece4a4`) → `4ed3f5a0`, sans conflit, sous le titre « Merge branch
  'lot3/l3-t3-v2' into feat/ios-lot3 (L3-T3a seulement) ». **Ce qui est intégré est la livraison partielle L3-T3a**
  (`DestinationLien`, `LienMasque`, table de routage du lot 3, vecteurs push par famille) ; **T3 n'est pas close** :
  T3b (coordinateur de liens de L1-T10, `onOpenURL`/`onContinueUserActivity`, XCUITest `DemoLiensLot3Tests` sur
  iphone, ipad-portrait et ipad-landscape) reste à livrer, avec sa propre revue fraîche B8 (condition 2 et mineur 7
  de la revue, part de l'intégrateur). Les tranches T5, T7 et T14a restent bloquées par L1-T10.
- Les sept mineurs restent ouverts pour l'auteur (ou pour T3b) ; la ligne de suivi de T3b dans `PORTE_LOT3.md` (ou
  dans la clôture T17), demandée par le mineur 7, n'est pas ajoutée par l'intégration.
- Vérifications : exécutées sur la pointe qui contient T3a et T4 (section L3-T4 ci-dessous, `c57d0a0d`).

## L3-T3b

### Consignes de l'auteur pour l'intégration

Branche `lot3/l3-t3b-v2` (base `origin/feat/ios-lot3` `14fe31fa`) ; écarts, choix et consignes aux tranches suivantes
détaillés dans `DECISIONS_LOT3.md`, section « T3b — coordinateur des liens et points d'entrée ». À faire relire par une
revue fraîche B8 : T3 n'est close qu'avec elle et la CI trois formats.

- **Fichiers propres** : `JoleneCore/Links/DeepLinkIntent.swift` (+ `DeepLinkIntentTests`), `JoleneRoute.swift`,
  `LinkRouter.swift` (onglet `?tab=confidentialite` du profil → hub ; commentaires vers `DestinationLien`, mineur 2 de
  la revue de T3a), `Jolene/Composition/DeepLinkCoordinator.swift`, `PresentateurRenvoiWeb.swift` (L1-T10),
  `JoleneUITests/DemoLiensLot3Tests.swift`.
- **Fichiers partagés, retouches localisées** : `DestinationLien.swift` (lignes reset et confirmation à `false`,
  en-tête), `AppContainer.swift` (`liens`, `-JOLENE_OPEN_URL`), `JoleneApp.swift` (une ligne : `PointDEntreeLiens`),
  `MainTabView.swift` (consommation des taps reprise par le coordinateur, `push-tap-cible` retiré : au conflit avec T12,
  garder les deux côtés, T12 ne remplace que le contenu de l'onglet Revenus), commentaires de `PushTapIntent.swift`,
  `CentreNotifications.swift`, `NotificationCenterDelegate.swift`, `AccueilScreen.swift`, `NotificationsScreen.swift`.
- **Tests d'autres tranches changés, et pourquoi** : `DestinationLienTests` et `CentreNotificationsTests` (reset et
  confirmation en renvoi web, exclusion nommée réduite à `connexion`, `?tab=confidentialite` → hub) ; XCUITest migrés
  (règle 8) : `DemoPushTests`, `DemoNotificationsTests`, `DemoProfilTests`, `DemoAccueilTests`, `DemoPreferencesTests`
  (commentaire). Aucun test sauté, désactivé ni affaibli : chaque assertion d'absence « sans présentateur » devient la
  présence du bouton et la présentation du renvoi, URL vérifiée sur le double démo.
- **Projet** : `project.pbxproj` régénéré par `xcodegen generate` (deux fichiers ajoutés, diff limité à eux ; groupe
  vide `Jolene/Resources` recréé localement le temps de la génération).
- **Condition de merge** : XCUITest compilés, jamais lancés (consigne) — CI trois formats verte relue dans le `xcresult`
  (`DemoLiensLot3Tests` 5 tests, `DemoPushTests`, `DemoNotificationsTests`, `DemoProfilTests`, `DemoAccueilTests` ;
  0 échec, `skipped = 0`). Pas de B9 (aucune RPC, aucun texte juridique) ; le refus du reset `?code=` applique la
  décision 7 du lot 1.

### Consignes de l'auteur pour l'intégration (corrections de la revue fraîche B8, 08/11/2026)

Revue fraîche : aucun bloquant, un majeur (M1), huit mineurs (m1 à m8). Tous corrigés sur `lot3/l3-t3b-v2` ; choix et
écarts dans `DECISIONS_LOT3.md`, section T3b, « corrections de la revue fraîche B8 ». Tests d'abord (niveau 1 puis
XCUITest), puis code.

- **M1** : port `FinIdentiteWebPort` (`JoleneCore/Session/FinIdentiteWeb.swift`) injecté dans `SessionStore`
  (`init(controller:push:finIdentiteWeb:)`, défaut nil) et implémenté par `DeepLinkCoordinator` (feuille fermée,
  `SFSafariViewController.DataStore.default.clearWebsiteData` hors démo, renvoi différé pendant l'effacement).
  `SessionStore.suivrePush` devient `suivreIdentite` (même déclencheur `didSet`, push inchangé) : **au merge de
  L1-T9**, garder ce nom dans la consigne « garder le `didSet` de T4 » (section L3-T4 ci-dessous). Nouveaux tests :
  `SessionStoreFinIdentiteWebTests` (13).
- **m1, m7** : `JoleneCore/Links/PresentationsRacine.swift` (+ `PresentationsRacineTests`, 10) ; le coordinateur ne
  pose l'anti-boucle et `deeplink-route` qu'à la présentation effective ; alerte numérotée, hôte recréé par `.id`.
  DEBUG démo : `-JOLENE_OPEN_URL_SUIVANT` et bouton `renvoi-web-lien-suivant` du double (aucun texte : libellé = URL).
- **m2** : `CibleNotification.init` (`.aucune` pour `?code=`). **m3** : `LinkRouter` (`?tab=confidentialite` →
  `.safari`), garde liée au port `exportRGPD` (T11 l'inverse). **m4** : `DemoDashboardGateway(missionsOubliees:)`,
  surcharge DEBUG `JOLENE_FORCE_OUBLI_POINTAGE` (`AppContainer`). **m5** : `cheminExplorer` (`MainTabView`). **m6** :
  docstrings. **m8** : `requireAbsence` (`UITestSupport.swift`), nouveaux XCUITest.
- **XCUITest ajoutés** (compilés, jamais lancés) : `DemoLiensLot3Tests.testLienDetailDeMissionOuvreLeDetailNatif`,
  `.testLienDeReinitialisationPkceRefuseParUneAlerte`, `.testRenvoiAffichePuisLienDeReinitialisationAlerteApresLaFermeture`
  (8 tests au total dans la classe) ; `DemoAccueilTests.testOubliDePointageOuvreLesPresencesSurLeWeb`. Condition de
  merge inchangée : CI trois formats verte, `xcresult` relu (`DemoLiensLot3Tests` 8 tests, `DemoAccueilTests` 3 tests,
  0 échec, `skipped = 0`).
- **Projet** : aucun fichier ajouté ni retiré dans l'app ou les XCUITest (nouveaux fichiers dans le paquet JoleneCore
  seulement) : `project.pbxproj` inchangé, `xcodegen generate` sans objet.

### Revue fraîche B8 — L3-T3b (n°2)

**Verdict : CLÔTURABLE.** Aucun bloquant, aucun majeur, six mineurs.

La CI trois formats reste la condition de merge. Les XCUITest n'ont jamais tourné : `xcresult` relu, `DemoLiensLot3Tests` 8 tests, `DemoAccueilTests` 3 tests, 0 échec, `skipped = 0`.

#### Périmètre relu
- J'ai relu en entier `git diff origin/feat/ios-lot3...origin/lot3/l3-t3b-v2` : 6 commits, 38 fichiers, +2624/−180.
- La base est la pointe `14fe31fa`.
- Le diff de `project.pbxproj` se limite à `DeepLinkCoordinator.swift` et `DemoLiensLot3Tests.swift`.
- J'ai aussi lu le cadre : LOT3_PLAN.md (§2.5, §3 T3 et T5, §4), LOTS_2_5_DECISIONS.md, DECISIONS_LOT3.md (T3a et T3b), la décision 7 et T10 de LOT1_PLAN.md, et CLAUDE.md.
- Lecture seule : aucun build, aucun test, aucun appel MCP.

#### Vérifié sans constat
- **M1 (revue n°1).** `FinIdentiteWebPort` est appelé une fois par fin d'identité :
  - `signOut`, après la révocation ;
  - `signOutLocally` ;
  - absence de session confirmée après un espace prêt ou bloqué.

  Il n'est jamais appelé sur une fin transitoire. Il l'est en plus avant chaque `signIn`. Les cas suivants ne donnent qu'un seul appel : double tap, `.signedOut` du SDK émis pendant la déconnexion, même absence revue deux fois (`SessionStoreFinIdentiteWebTests`, 13 tests). La déconnexion SDK est `scope: .global`. `clearWebsiteData` existe bien en iOS 16.0 (en-tête SDK relu). La cible app est en Swift 5 avec `SWIFT_STRICT_CONCURRENCY = complete` : pas de piège d'isolation dynamique sur le gestionnaire de fin.
- **m1 / m7.** `PresentationsRacine` pose l'anti-boucle et `deeplink-route` à l'apparition effective. Il les lève par numéro d'item. Le refus est présenté après `onDismiss`. Chaque refus a son item, et l'hôte de l'alerte est recréé par `.id`. Tests au niveau 1 et au niveau 2 (bouton DEBUG démo `-JOLENE_OPEN_URL_SUIVANT`, limité à la démo et à DEBUG).
- **Option B.** Elle est lue sur la route, dans `DeepLinkIntent` comme dans `CibleNotification` (m2). Elle n'est jamais mémorisée ni servie par Safari, que le lien vienne d'un lien universel, d'un tap ou du centre. Le texte vient mot pour mot de la décision 7 du lot 1 ; « Fermer » est repris de `FiltresSheet`.
- **Aiguillage.** Un lien de l'espace reçu avant `.ready` est mémorisé (le dernier gagne), puis rejoué une seule fois pour l'epoch de l'espace. Entre un lien et un tap en attente, le plus récent gagne et l'autre sert de repli, y compris quand le tap est écarté par l'epoch. La règle d'epoch de `BoiteTapsPush` est inchangée. Avec `.id(epoch)`, l'ancien espace ne ferme pas le nouveau. Une demande d'un autre epoch n'est jamais exécutée.
- **m3.** `?tab=confidentialite` reste un renvoi web, avec une garde liée au port `exportRGPD` (le nom est bien présent dans `unwiredPorts`).
- **m4.** Variante démo `JOLENE_FORCE_OUBLI_POINTAGE`, en DEBUG seulement.
- **m5.** Les liens d'Explorer sont par valeur (`MissionRoute`), donc la pile par chemin est efficace.
- **Tests.**
  - Aucun test supprimé ni sauté. Les migrations d'identifiants (règle 8) rendent les assertions plus fortes : la présence du bouton et de la page remplace l'absence.
  - Plus aucune référence à `push-tap-cible` dans les tests.
  - `requireAbsence` est une absence bornée sur condition, pas un délai fixe nu.
  - Tous les tests héritent de `JoleneUITestCase`, donc des trois formats.
- **Sécurité.**
  - Aucun journal, `print` ni `sleep` ajouté, aucun littéral qui ressemble à un secret.
  - `deeplink-route` n'existe qu'en DEBUG et en démo.
  - Les descriptions de `DeepLinkIntent` et `Action` sont masquées, `dump` compris.
  - La démo n'ouvre aucun `SFSafariViewController` et n'efface rien : la sentinelle réseau n'est pas touchée.
- **HARD STOP n°4 / B9.** Aucun texte juridique, aucune RPC, aucune donnée de production.

#### Mineurs
1. **Reste de M1 au lancement à froid** (`SessionStore.swift:204-210`, `FinIdentiteWeb.swift:11-13`, `DECISIONS_LOT3.md:598`).
   - Les docs disent qu'une « identité close hors de l'app » est couverte par l'effacement fait avant `signIn`.
   - Or un renvoi présenté sur l'écran de connexion avant toute connexion (écart n°1) ouvre un magasin jamais effacé.
   - Cas concernés : session révoquée pendant que l'app est fermée, restauration refusée au lancement, app tuée avant la fin de `clearWebsiteData`.
   - Correction : effacer sans fermer, avec le renvoi de lancement différé, quand la perte d'une session stockée est confirmée. À défaut, corriger les docs et ajouter le cas à §6 bis de `RECETTE_DEVICE_LOT3.md`.
2. **Effacement lancé en même temps que la fermeture de la feuille** (`DeepLinkCoordinator.swift:164-169`).
   - La page encore vivante peut réécrire son `localStorage`.
   - Correction : quand un renvoi est affiché, lancer l'effacement à `renvoiDisparu`/`renvoiCongedie`.
3. **Effacement « fail-closed » non consigné et silencieux** (`PresentationsRacine.swift:56-59`).
   - Si Apple n'appelle jamais le gestionnaire de fin, aucun renvoi ne s'ouvre plus jusqu'à la fin du processus, et les boutons restent sans effet.
   - Correction : le consigner dans `DECISIONS_LOT3.md` et `RECETTE_DEVICE_LOT3.md`, et si possible ajouter un garde-fou borné qui rend l'échec visible ou journalisé.
4. **Consigne manquante pour les ouvertures d'identité hors `signIn`** (`DECISIONS_LOT3.md:572-576`).
   - Sont concernés : T7 (`.sessionOuverte`, confirmation), T8 (`refreshSession`) et le reset natif.
   - Correction : chacun appelle le port avant d'ouvrir l'identité. Mieux : un verrou dans `SessionStore` au premier `.ready` d'un nouvel userId, avec son test.
5. **Deux cas XCUITest consignés manquent** (`DECISIONS_LOT3.md:143-150`).
   - `/inscription/soignant` : renvoi présenté aussitôt, sans session.
   - `/soignant/mon-compte` : hub natif.
   - Correction : les ajouter à `DemoLiensLot3Tests` dans les trois formats, ou consigner leur remplacement.
6. **Docs restées sur l'état d'avant la revue n°1.**
   - `PARITE_SOIGNANT.md:43`, écart (9) : la ligne dit encore « non exercé en démo » et cite le verrou T12 n°2 comme ouvert, alors que m4 l'a levé.
   - `REVUES_LOT3.md:527` et `:536` : « `?tab=confidentialite` → hub », contredit par la correction m3.

#### Condition de merge (inchangée)
1. CI trois formats verte, `xcresult` relu avec 0 échec et `skipped = 0`.
2. Mineurs traités ou consignés.
3. Merge sériel par la file de la session principale.

Hors B9 : pas de go Gabrielle requis. Les deux textes non juridiques sont à relire comme l'auteur l'indique.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-09, vague 3)

- `git merge --no-ff origin/lot3/l3-t3b-v2` (`992d768b`) → `b668686a`, après `origin/main` (`546c1036`) et
  `origin/fix/ios-tests-instables` (`575e7e48`), sans conflit. Vérifications et recette CI : section « Intégration de
  T3b, T7 et T11 (vague 3) » en fin de fichier.
- Suite des mineurs de la revue n°2 :
  - **m4 traité en partie** par le correctif d'intégration `db90d362` (T7) : `SessionStore.ouvrirIdentiteInscription()`
    appelle le port avant la relecture d'une identité ouverte hors de `signIn` (compte créé avec session, lien de
    confirmation), test `SessionStoreFinIdentiteWebTests.testOuvertureDIdentiteParLInscriptionEstPrecedeeDUnAppel`.
    Restent `refreshSession` de T8 et le reset natif (consigne de `DECISIONS_LOT3.md`, section d'intégration) ; le
    verrou « premier `.ready` d'un nouvel userId » n'est pas posé.
  - **m5 traité** : `DemoLiensLot3Tests.testLienMonCompteOuvreLeHubNatif` ; `/inscription/soignant` est natif depuis T7
    (`testLienInscriptionSoignantOuvreLeCompteRapideProfessionPreRemplie`, à la place du renvoi web consigné).
  - **m6 traité** : `PARITE_SOIGNANT.md`, écart (9) mis à jour (variante démo, verrou T12 n°2 levé). Les lignes 527 et
    536 de ce fichier (« `?tab=confidentialite` → hub ») redeviennent exactes avec l'intégration de T11 (la ligne de
    `LinkRouter` mène au hub depuis `db90d362`) : laissées telles quelles.
  - **m1, m2, m3 consignés, ouverts** (navigateur intégré : renvoi de lancement sur un magasin jamais effacé,
    effacement concomitant à la fermeture, effacement sans fin) : à traiter par T3b ou en recette appareil
    (`RECETTE_DEVICE_LOT3.md`), sans effet sur la démo.

## L3-T4

### Consignes de l'auteur pour l'intégration (corrections de la revue B8)

Consignées par l'auteur de la tranche (`lot3/l3-t4-v2`), à la demande de la revue fraîche du 08/11/2026, puis
complétées après la deuxième revue fraîche du même jour (majeur : fin de session confirmée par le contrôleur ;
mineurs : verrou biométrique de L1-T9, délais du test de parallélisme, réentrance, écart l.346, test de la
déconnexion retenue, `RootView` parmi les écarts, preuve niveau 2) ; les rapports de revue eux-mêmes restent à
reproduire ici par l'intégrateur.

- **D3 — audit `DECONNEXION` et désactivation du token en parallèle, au merge de L1-T9.** *Suite du 10/12/2026 :
  L1-T9 n'a jamais été mergée ; l'audit de session est câblé directement dans `SessionStore`, en `async let` avec
  la désactivation et borné à 2,5 s (clôture de l'écart sous D3 dans `DECISIONS_LOT3.md`). Ce qui suit reste la
  consigne d'une éventuelle reprise du reste de T9 (biométrie).* L1-T9 (`origin/lot1/t9`)
  n'est ni sur `main` ni sur `feat/ios-lot3` : T4 n'a ni `async let` ni test d'ordre (écart consigné sous D3 dans
  `DECISIONS_LOT3.md`). Au merge de L1-T9 dans `feat/ios-lot3`, le conflit de
  `ios-native/Packages/JoleneCore/Sources/JoleneCore/Session/SessionStore.swift` **ne se résout pas en gardant les
  deux côtés** : `await auditerDeconnexion()` (borné à `resolutionTimeout`, 15 s) suivi de
  `await desactiverPushAvantDeconnexion()` (borné à 2,5 s) mettrait les deux appels en série, contre D3 (« ne jamais
  bloquer une déconnexion hors ligne »), et aucun test de T4 ne le verrait. Résolution attendue :

  ```swift
  public func signOut() async {
      guard !deconnexionEnCours else { return }
      deconnexionEnCours = true
      finsDeSessionVoulues += 1
      defer {
          finsDeSessionVoulues -= 1
          deconnexionEnCours = false
      }
      canRetryRestore = false
      // D3 : deux appels JWT indépendants, lancés ensemble ; la révocation suit dès que les deux ont rendu ou expiré.
      async let audit: Void = auditerDeconnexion()
      async let push: Void = desactiverPushAvantDeconnexion()
      _ = await (audit, push)
      state = await controller.signOut()
      canRetryRestore = await controller.canRetryRestore
      biometrie.oublierIdentite()
  }
  ```

  - `deconnexionEnCours` : une seule déclaration, celle de T4 (`@Published public private(set)`, lue par l'écran
    bloqué de `RootView`) ; la variable privée de L1-T9 disparaît, sa garde est la même.
  - `state` : garder le `didSet { suivrePush(depuis: oldValue) }` de T4 sur la déclaration de L1-T9. **La cause
    d'un `.signedOut` vient du contrôleur, jamais du texte du message ni de `canRetryRestore`** (publié après
    `state`, donc périmé dans le `didSet`) : `SessionController.Publication` porte l'état et le compteur
    `absencesConfirmees`, incrémenté **seulement** par une restauration sans session (`restoreSession()` → nil)
    et par un `.signedOut` du SDK avec une identité active. Les publications de L1-T9 se raccordent ainsi :
    - `publier()` de L1-T9 lit `await controller.publication` et passe par `appliquer(_:)` de T4, au lieu de
      `state = await controller.state` (une absence confirmée pendant `controller.start()` reste portée par le
      compteur jusqu'à cette lecture, après `preparer`) ;
    - boucle d'événements : `controller.handleAuthEventPublication(event)` ; la branche `.ready` garde
      `preparer` puis `publier()`, la branche « sinon » appelle `self.appliquer(publication)` ;
    - `refresh()` : celui de T4 (`appliquer(await controller.publication)`) ;
    - **`lockForBiometrics()`** (`origin/lot1/t9`, `SessionController` l.161-166) publie `.signedOut(nil)` avec
      `restoreRetryable = true` alors que la session Keychain reste intacte : il **n'incrémente pas**
      `absencesConfirmees`, et `SessionStore.start()` garde `state = await controller.lockForBiometrics()` (sans
      `appliquer`). Le crochet push le traite donc comme un `.signedOut` transitoire : ni
      `unregisterForRemoteNotifications()`, ni oubli du token, identité suivie conservée — parité web, le push
      reste actif pour une session verrouillée par la biométrie. Une affirmation « rien d'autre à ajouter »
      (version précédente de cette consigne) était fausse : sans cette exclusion, un Face ID annulé
      désinscrirait l'appareil pendant tout le verrouillage.
  - `observeAuthEvents` : garder la boucle de L1-T9 (`preparer`/`publier`, `biometrie.oublierIdentite()`), avec
    `handleAuthEventPublication` et `appliquer` comme ci-dessus, et y ajouter `self.evenementsAuthTraites += 1`
    en fin d'itération (preuve des tests de T4).
  - `auditerDeconnexion()` lit `state` avant toute mutation ; `epochDeLIdentiteOuverte()` de T4 fait la même lecture
    et peut la remplacer.
  - Tests à ajouter dans `SessionStorePushTests` (avec le double d'audit de L1-T9) :
    `testSignOutLanceAuditEtDesactivationEnParallele` — `audit.deconnexion()` et `desactiver` retenus chacun par une
    `Gate` : les deux appels sont observés commencés alors qu'aucun n'a rendu et `auth.signOut` est absent ;
    ouverture de la première barrière → toujours aucun `auth.signOut` ; ouverture de la seconde → `auth.signOut`
    en dernier ; `testSignOutHorsLigneBorneParLePlusLongDesDeuxDelais` — audit muet (`resolutionTimeout` 1 s)
    et désactivation muette (`delaiDesactivation` 1 s) : `signOut` dure moins de 1,8 s, soit le plus long des
    deux délais (1 s) et non leur somme (2 s) ; la marge de 0,8 s tient sur un runner CI chargé (des délais de
    0,2 s avec une borne de 0,35 s ne laissaient que 150 ms) ; `testVerrouBiometriqueApresReadyConserveLeToken` —
    espace prêt, token enregistré, reprise avec biométrie refusée → `.signedOut(nil)`, aucun `desinscrire`, token
    conservé, `finDeSessionPush` nil, puis déverrouillage → `.ready` sans désinscription ; et
    `testVerrouBiometriqueAuLancementConserveLeToken` — lancement à froid, token mémorisé, biométrie refusée →
    aucun `desinscrire`, token conservé.
- **Fin de session subie (mineurs 1 et 2 ; corrigé par la deuxième revue, majeur).** La désinscription locale ne
  suit qu'une absence de session **confirmée par `SessionController`** (compteur `absencesConfirmees` de
  `SessionController.Publication` : restauration sans session, `.signedOut` du SDK avec une identité active),
  hors `signOut`/`signOutLocally` : après une identité (`.ready` ou `.blocked`) → `surDeconnexionSubie(epoch:)` ;
  sans identité (lancement à froid, « Réessayer » qui ne trouve plus de session) → `surSessionAbsente`, qui oublie
  un token laissé par une session précédente, sans RPC. Elle part après la publication (`finDeSessionPush`) :
  l'écran de connexion n'attend pas la désinscription. Un `.signedOut` transitoire — restauration impossible hors
  ligne (`restoreFailedMessage`, « Réessayer » sans mot de passe), rôle ou profil illisible
  (`sessionCheckFailedMessage`, `profileLoadFailedMessage`), connexion refusée, plus tard le verrou biométrique —
  ne désinscrit rien et ne touche ni au token ni à l'identité suivie : le SDK détient encore la session et
  l'appareil doit continuer de recevoir les push (D2 : « déconnexion subie » seulement ; fiche
  `fn_desactiver_mon_token_push` : « le SDK n'a rien restauré »). Une même absence publiée deux fois (retour de
  `start()` et boucle d'événements) n'est traitée qu'une fois. `surDeconnexionSubie(epoch:)` ferme l'epoch perdu
  sans lire l'epoch courant du contrôleur (une identité suivante n'est jamais fermée) ; l'enregistrement d'un
  nouvel espace attend la fin de la désinscription précédente. Tests : `SessionStorePushTests` (lancement à froid
  hors ligne et profil illisible avec token mémorisé, espace bloqué revalidé hors ligne : aucun `desinscrire`,
  token conservé ; relance en ligne sans session : oubli ; `testSeulesLesAbsencesConfirmeesComptent`).
- **`.signedOut` du SDK pendant la désactivation (deuxième revue, mineur).** Le cas gardé par
  `finsDeSessionVoulues` — révocation reçue pendant la RPC de 2,5 s, identité encore active — est testé avec la RPC
  retenue par une `Gate` (`testSignedOutEmisPendantLaDesactivationNeDesinscritQuUneFois` : une seule
  désinscription, aucune `finDeSessionPush`) ; l'ancien test, qui émettait après `signOut()`, s'appelle
  `testSignedOutEmisApresUneDeconnexionVolontaireEstIgnore`.
- **Réentrance de `PushCoordinator.executer` (deuxième revue, mineur).** La génération (`actif(courante)`) est
  relue après la lecture `await controller.epoch`, sans suspension avant d'écrire `confirme` et le token
  mémorisé : une déconnexion exécutée pendant cette lecture n'est jamais suivie d'une mémorisation. Fenêtre non
  reproductible par un test déterministe (lecture d'acteur sans point d'injection) : garde vérifiée à la lecture.
- **Double tap sur « Se déconnecter » (mineur 3).** `SessionStore.signOut` ignore un second appel pendant la
  déconnexion (`deconnexionEnCours`, publié) ; l'écran bloqué (`access-blocked`, `logout-button`) montre l'attente
  et désactive le bouton (`BlockingScreen(secondaryIsLoading:)`).
- **Tests sans délai arbitraire (mineur 8).** `PushCoordinatorTests` attend `enregistrementsRejoints` au lieu de
  50 ms ; `SessionStorePushTests` attend `evenementsAuthTraites` et `finDeSessionPush` au lieu de yields et 50 ms.
- **Carte « Autorisation du téléphone » : une seule surface (T6, T11 ; mineur 4).** L'hôte prévu par le blueprint est l'écran
  de préférences de T6 (§3 T6 : `push-etat-appareil` de T4 dans `PreferencesScreen`), et le hub
  `Jolene/Screens/ProfileScreen.swift` appartient au seul T11. T4 monte la carte dans le hub **à titre provisoire**
  (section « Notifications », après « Application ») avec le modèle `EtatNotificationsAppareilModel` (JoleneCore,
  lu à l'affichage et au retour au premier plan) et la vue `Jolene/Screens/Profil/EtatNotificationsAppareilRow.swift`.
  - **T6** monte la carte dans `PreferencesScreen` avec `model.canalPush` lu des préférences (`global.canal_push`)
    et **retire la section provisoire du hub dans la même tranche**, en migrant `DemoPushTests` (identifiants
    `push-etat-appareil`, `push-etat-appareil-message`, `push-ouvrir-reglages`) vers l'écran de préférences.
  - **T11** n'ajoute pas de seconde carte : l'entrée « Notifications » du hub ouvre les préférences
    (`.parametresNotifications`). Si T11 passe avant T6, T11 garde la section provisoire telle quelle et T6 la retire.
  - Règles d'affichage (`EtatNotificationsAppareil`, testées) : autorisation jamais demandée → texte l.349 (« Le canal
    est actif dans Jolene… ») **seulement si `canal_push` est connu vrai** ; dans le hub (canal inconnu) comme avec un
    canal coupé, aucune carte. Le web affiche l.349 quel que soit le canal : écart à confirmer par T6. Autorisé et
    enregistré : l.346 (« Les notifications sont autorisées sur cet appareil. »), ou l.347 si `canal_push` est connu
    faux ; **dans le hub (canal inconnu), l.346** — le web n'affiche l.346 que si `global.canal_push` est vrai
    (sinon l.347, `PageParametresNotifications.tsx` l.345-347) : second écart du hub provisoire (texte verbatim,
    règle de choix différente), consigné par la deuxième revue B8 et levé par T6, qui passe `canalPush` lu des
    préférences ; T6 vérifie les deux écarts (l.346/l.347 et l.349) avant de retirer la section du hub. Bouton
    « Ouvrir les réglages » seulement si refusé, ou autorisé sans enregistrement confirmé ; absent quand
    l'autorisation n'a jamais été demandée (Réglages n'a pas d'entrée Notifications tant que l'app n'a rien demandé,
    l'activation relève de T5/T6) et quand tout est en ordre.
- **Libellé « Ouvrir les réglages » (mineur 5).** Sans source web (le web n'ouvre pas les réglages système) ; nommé
  au §1.1 du blueprint, déjà employé par les tests de T1b ; action non juridique. Constante
  `EtatNotificationsAppareil.ouvrirReglages`, épinglée par `EtatNotificationsAppareilTests` ; listé à relire par
  Gabrielle dans `DECISIONS_LOT3.md` (HARD STOP n°4, textes sans équivalent web).
- **Ce que `DemoPushTests` prouve (mineurs 6 et 7).** Niveau 2 : carte et bouton selon l'autorisation, retour à la
  connexion sans attente ni erreur. L'ordre « désactivation → désinscription → oubli → révocation » et l'absence de
  demande système sont prouvés au niveau 1 (`SessionStorePushTests`, `PushCoordinatorTests`,
  `EtatNotificationsAppareilModelTests`) ; en démo, l'absence de feuille SpringBoard ne garde que contre un câblage
  du centre de notifications réel. Chaque contrôle exigé est amené à l'écran par `scrollTo` borné. Ces XCUITest
  n'ont pas été exécutés localement : la CI trois formats doit les confirmer. **Condition de merge (deuxième
  revue B8)** : les `DemoPushTests` (3 tests, iPhone, iPad portrait, iPad paysage) et les nouveaux cas de
  `JoleneDesignLot3Tests` (carte d'état sans action principale, écran bloqué pendant la déconnexion) n'ont jamais
  tourné ; le merge n'est possible qu'après une CI trois formats verte **relue** (rapport `xcresult` : 0 échec,
  `skipped = 0`).
- **Journal DEBUG (mineur 9).** `PushCoordinator` journalise (`Logger`, `app.jolene`, catégorie `push`, DEBUG
  seulement) l'étape et la catégorie d'erreur (`motif(_:)` : genre de `JoleneError`, « délai dépassé », domaine et
  code APNs), jamais le token, l'identifiant ni le message.
- **Contrats (mineur 10).** Les fiches `fn_upsert_token_push` et `fn_desactiver_mon_token_push` de
  `CONTRATS_RPC_SOIGNANT.md` ne citent plus de relecture en production (règle 4 du mémo des lots 2 à 5 : lecture
  live réservée aux PR backend) ; elles renvoient au dump du 01/11/2026 (sécurité, `search_path`, GRANT).
- **Fichiers d'autres tranches touchés par T4 (écarts au §4 du blueprint ; liste complétée par la deuxième revue
  B8).** Chacun est une retouche minimale, gardée par un test, à conserver telle quelle au merge du propriétaire :
  - `ios-native/Jolene/Screens/ProfileScreen.swift` (**T11 seul**) : section provisoire « Notifications » (carte
    `push-etat-appareil`) après « Application » ; T6 la retire, T11 la garde s'il passe avant T6 (puce « Carte
    « Autorisation du téléphone » » ci-dessus).
  - `ios-native/Jolene/Screens/RootView.swift` (**T7 seul**, l.42-51 réécrites par l'aiguillage d'onboarding) :
    **une ligne**, `secondaryIsLoading: session.deconnexionEnCours` sur le `BlockingScreen` `access-blocked`
    (l.68 : « Se déconnecter » montre l'attente de la désactivation, jusqu'à 2,5 s, et refuse un second tap).
    Consigne d'intégration : au conflit avec T7, garder les deux côtés — l'argument reste sur tout
    `BlockingScreen` qui offre `logout-button`, et si `OnboardingRootView` (T7) propose « Se déconnecter », son
    bouton lit aussi `session.deconnexionEnCours` (attente visible, bouton désactivé). `SessionStore.signOut`
    ignore de toute façon un second appel (`testDoubleTapSurSeDeconnecterUneSeuleDeconnexion`) ; l'état visuel
    est épinglé par `JoleneDesignLot3Tests` (`BlockingScreen.isSecondaryEnabled`).
  - `ios-native/Packages/JoleneCore/Sources/JoleneCore/Compte/CompteModel.swift` (**L1-T8**) :
    `await session.signOutLocally()` remplace `controller.signOutLocally()` suivi de `session.refresh()`
    (désinscription push locale avant la purge ; `testSuppressionDeCompteDesinscritLocalementSansRPC`).
  - API `JoleneDesign` (**T1b**) : `PermissionCard(onPrimary:)` devient optionnel (nil : aucun bouton principal,
    `showsPrimary(onPrimary:)`) ; `BlockingScreen(secondaryIsLoading:)` (défaut `false`,
    `isSecondaryEnabled(isLoading:)`). Appels existants inchangés.
  - `ios-native/Packages/JoleneCore/Sources/JoleneCore/Session/SessionController.swift` (lot 0, modifié aussi par
    **L1-T9**) : compteur `absencesConfirmees`, `Publication`, `publication`, `startPublication()`,
    `handleAuthEventPublication(_:)` (internes au module). Au merge de L1-T9, garder les deux côtés ;
    `lockForBiometrics()` n'incrémente pas le compteur (puce D3 ci-dessus).

### Revue fraîche B8 — L3-T4

**Verdict : CLOTURABLE.** Aucun constat bloquant ni majeur, 7 constats mineurs. Le merge reste soumis à la CI trois formats : voir « Conditions de merge ».

#### Ce que j'ai relu

- Le diff complet `origin/feat/ios-lot3...origin/lot3/l3-t4-v2` : 42 fichiers, +3 232 / −47, six commits de `9ff6e265` à `3b94f927`.
- Le cadre : `LOT3_PLAN.md` v2 (§1.1, §2.3 à 2.7, corrections 11, 12, 16, §3 T4), `LOTS_2_5_DECISIONS.md`, `DECISIONS_LOT3.md` (D1 à D3), `PRINCIPES.md`, `CLAUDE.md`.
- Le dump `supabase/schema/public.sql` : l.30176-30223, l.64628-64696, et les GRANT l.82446-82448 et l.85471-85473.
- Les sources web : `pushNative.ts`, `pushDeviceToken.ts`, `AuthContext.tsx` l.140-277, `PageParametresNotifications.tsx` l.100-200 et l.320-360, `MonCompteSoignant.tsx` l.115.
- `origin/lot1/t9`, pour vérifier les consignes de merge.

Lecture seule : aucun build, aucun test, aucun appel Supabase.

#### Points vérifiés, conformes

##### Contrat RPC
- **`fn_upsert_token_push`** (`void`) passe par `appelerSansCorps` (`execute()` sans décodage, conforme à la correction 16) : 204 et 200 vide valent succès.
  - 22023 est traité par `exceptionsMetier` avant `SupabaseErrorMapping`, puis rendu en `.contract`, sans renvoi.
  - 42501 devient `.unauthorized`. Le coordinateur avale l'erreur, sans jamais déconnecter.
- **`fn_desactiver_mon_token_push`** (jsonb en 200) :
  - `{success:false}` rend `.nonDesactive` avant `leverSiErreur`, donc jamais « session expirée ».
  - `{}` et `{success:true, error}` ne sont jamais traités comme des succès.
- Les corps SQL du dump correspondent aux bornes 16-4096, aux messages et au périmètre `auth.uid()`.
- Les 11 tests `StubURLProtocol` sont pertinents.

##### PushCoordinator
- **Garde-fous** : epoch plus génération ; contrôle d'identité via `gateways(for:)` avant l'appel ; nouvelle lecture de `actif` après `await controller.epoch`.
- **Rejoindre plutôt que doubler** : un enregistrement déjà en cours est rejoint.
- **Délais** : 15 s pour obtenir le token APNs, 2,5 s pour la RPC puis 2,5 s pour la désinscription, comme le web.
- **Ordre du logout** : RPC, puis désinscription, puis oubli, puis `controller.signOut()`. C'est conforme à D2 et à la correction 11.
- **Journal DEBUG** : sans token ni message.

##### Fin de session subie
- Elle n'est déclenchée que sur une absence **confirmée** (`absencesConfirmees`).
- J'ai vérifié `SupabaseAuthGateway.restoreSession` : il ne rend `nil` que sans session, sur `sessionMissing` ou sur une réponse 4xx. Les erreurs réseau lèvent bien une erreur, donc un lancement hors ligne ne désinscrit rien.
- Les cas transitoires (restauration, rôle, profil) et la double publication sont couverts par des tests synchronisés sur des conditions observables.

##### Concurrence (Swift 5 + StrictConcurrency)
- Types `Sendable`, `PushRegistrar` en `@MainActor` avec une continuation par appel.
- L'annulation est reprise par `onCancel`, et `bounded` annule le perdant.
- `didSet` sur `@Published` est appelé dans le main actor.

##### Textes (HARD STOP n°4)
- Les 8 textes de la carte sont verbatim de l.341 à l.352, apostrophes typographiques comprises ; je les ai comparés ligne à ligne et un test les épingle.
- « Notifications » vient de `MonCompteSoignant.tsx` l.115.
- Seul « Ouvrir les réglages » n'a pas de source web ; il est consigné pour Gabrielle. Aucun texte juridique nouveau.

##### Régressions des lots 0 et 1
- Les identifiants de `ProfileScreen` sont inchangés.
- En démo par défaut (`nonDemandee`), aucune section n'apparaît, donc DemoCompteTests et les autres tests ne bougent pas.
- La démo n'utilise que des doubles : ni `UNUserNotificationCenter` ni APNs. DemoNoNetworkTests reste satisfait (ni import réseau ni `URLSession`), et la sentinelle reste à 0.
- `CompteModel` garde un comportement équivalent (une ligne).
- Les changements d'API JoleneDesign sont additifs.
- `-JOLENE_PUSH_*` est réservé à DEBUG, et le token factice au mode staging.

##### Contrats, projet, secrets
- Contrats : `rpc-contracts.json`, `check-rpc-contracts.mjs`, les fiches, le tableau de synthèse et le test node sont cohérents.
- `pbxproj` ne contient que des ajouts de fichiers. L'entitlement `aps-environment` existait déjà.
- Aucun littéral ressemblant à un secret : les tokens sont calculés.

#### Constats mineurs

1. **D3 / L1-T9, dette de merge** (`SessionStore.swift:87-101`).
   - Il n'y a ni audit ni `async let`, et le test « ordre audit → push → signOut » manque.
   - L'écart est justifié (`origin/lot1/t9` absent de `main` et de `feat/ios-lot3`) et consigné.
   - À faire : condition explicite du merge de L1-T9. Appliquer la résolution documentée dans `REVUES_LOT3.md` et ajouter les 4 tests listés.
2. **Garantie documentée mais pas imposée** (`PushCoordinator.swift:201-210`).
   - « Le nouvel enregistrement attend la désinscription précédente » n'est vrai que pour `surReady` (`SessionStore.swift:166-170`).
   - `surActive` (`JoleneApp.swift:30-31`, `EtatNotificationsAppareilModel.swift:56`) peut s'intercaler pendant `desinscrireLocalement` :
     - `desinscrire()` annule alors sa continuation (`PushRegistrar.swift:40-43`) ;
     - `oublier()` efface son token.
   - La fenêtre est quasi nulle en pratique.
   - À faire : faire attendre la fin de session en cours par `enregistrer()`, ou corriger la doc. Ajouter un test.
3. **`PermissionCard.showsPrimary` n'est pas utilisé par `body`** (`PermissionCard.swift:86` et `:137`).
   - Les assertions `JoleneDesignLot3Tests.swift:517-518` ne gardent donc pas le rendu.
   - À faire : utiliser le helper dans `body`, ou le supprimer avec son test.
4. **« Ouvrir les réglages » sur une erreur d'enregistrement** (`EtatNotificationsAppareil.swift:72-77`).
   - Le texte l.352 dit « Vérifiez votre connexion puis réessayez. » et le web propose une relance (l.356-360) ; Réglages ne corrige rien ici.
   - À trancher en T6 et à ajouter à la liste de Gabrielle.
5. **Surface provisoire dans le hub** (`ProfileScreen.swift:54-64`, fichier de T11).
   - Deux écarts de règle sont documentés : l.346 au lieu de l.347 quand le canal est inconnu ; « jamais demandée » masquée alors que le web affiche l.349.
   - Risque de « deux surfaces » : T6 doit retirer la section et migrer DemoPushTests dans la même tranche.
6. **Traçabilité du commit `4908b8d4`**.
   - Son message affirme une lecture live en production, ce qui contredit la règle 4 et la déclaration finale de l'auteur.
   - À faire : rectifier dans le message d'intégration et dans `REVUES_LOT3.md`, sans force-push.
7. **Preuve niveau 2 jamais exécutée**.
   - DemoPushTests (3 tests × 3 formats) et les nouveaux cas JoleneDesign n'ont jamais tourné.
   - Le build-for-testing complet n'a pas été relancé après `3b94f927`.

#### Conditions de merge

- CI trois formats verte, relue dans le `xcresult` : 0 échec, `skipped = 0`, `passed = total`.
- Au merge de L1-T9 dans `feat/ios-lot3` : résolution `async let` et les 4 tests de `REVUES_LOT3.md` §L3-T4. Ne jamais garder audit et désactivation en série.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-08)

- `git merge --no-ff origin/lot3/l3-t4-v2` (`3b94f927`) → `c57d0a0d`, après L3-T3a, sans conflit. Le seul fichier
  commun avec L3-T3a, `docs/mobile-swift/DECISIONS_LOT3.md`, a été fusionné automatiquement : les ajouts de T3a
  (requalification en T3a, reliquat T3b, points de fusion) et ceux de T4 (écart D3, libellé « Ouvrir les réglages »
  parmi les textes à relire par Gabrielle) sont tous conservés. Aucun conflit sémantique : les deux tranches ne
  partagent aucun fichier Swift, et aucun consommateur de `JoleneRoute` (`.profil` scindé en `.profil`/`.monCompte`
  par T3a) n'existe dans les fichiers de T4 (compilation et tests ci-dessous). `project.pbxproj` n'étant pas en
  conflit, `xcodegen generate` n'était pas requis ; lancé quand même pour contrôle, il reproduit les ajouts de T4 à
  l'identique et ne diffère que par le groupe vide `Resources` (dossier `ios-native/Jolene/Resources` vide, donc non
  versionné et absent d'un worktree neuf ; groupe déjà présent sur la base) : régénération annulée, aucun diff
  commité.
- **Rectification de traçabilité (mineur 6).** Le message du commit `4908b8d4` affirme que les définitions live de
  `fn_upsert_token_push` et `fn_desactiver_mon_token_push` ont été relues en lecture seule en production. Cette
  affirmation contredit la règle 4 des décisions des lots 2 à 5 (lecture seule en production réservée aux PR
  backend) et la déclaration finale de l'auteur ; **elle n'est pas retenue comme preuve**. La conformité du contrat
  repose sur le dump `supabase/schema/public.sql` (l.30176-30223, l.64628-64696 ; GRANT l.82446-82448 et
  l.85471-85473), relu par la revue B8 ci-dessus ; les fiches de `CONTRATS_RPC_SOIGNANT.md` renvoient au dump
  (mineur 10 des consignes de l'auteur). Rectification portée aussi par le message du merge `c57d0a0d` ; l'historique
  de la branche n'est pas réécrit (aucun force-push).
- **Vérifications exécutées sur `c57d0a0d`** (pointe contenant L3-T3a et L3-T4) :
  - `node --test tests/node/mobile-delivery-plan.node.mjs tests/node/check-rpc-contracts.node.mjs
    tests/node/check-rpc-contracts-lot3.node.mjs` : 137 tests, 0 échec, 0 ignoré.
  - Exporteurs relancés en écriture puis en contrôle : `export-golden-vectors.mjs` (4 306 vecteurs) et
    `export-demo-fixtures.mjs` (4 fichiers) sans diff ; `check-rpc-contracts.mjs --update` puis
    `check-rpc-contracts.mjs` : 41 RPC, aucune dérive, aucun diff ; `fn_upsert_token_push` et
    `fn_desactiver_mon_token_push` en `consommee` (lot 3), câblées par T4.
  - `swift build --build-tests` puis `swift test`, avec `-Xswiftc -strict-concurrency=complete`, toolchain locale
    Xcode 16.4 (16F6) : JoleneCore 449 tests XCTest, 0 échec, 0 ignoré, 0 avertissement ; JoleneSupabase 217 tests,
    0 échec, 0 ignoré, 0 avertissement (hors `.build/checkouts/` ; les messages « CoreData: error: Failed to create
    NSXPCConnection » du runner xctest sont du bruit du bac à sable, sans échec associé).
  - `xcodebuild build-for-testing -scheme Jolene` sur le simulateur existant « Jolene iPhone 16 Pro Max » (iOS 18.6),
    `-derivedDataPath` dans le worktree, `COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO` : `TEST BUILD
    SUCCEEDED`, 0 avertissement de compilation (seules les notes « Metadata extraction skipped » de
    `appintentsmetadataprocessor`). Cibles compilées : app, JoleneUITests (dont `DemoPushTests`), JoleneCoreTests,
    JoleneSupabaseTests et JoleneDesignTests (dont les nouveaux cas de `JoleneDesignLot3Tests`). C'est le
    build-for-testing complet que le mineur 7 disait non relancé après `3b94f927`.
- **Non exécuté** : aucun test sur simulateur, ni unitaire iOS ni XCUITest (disque presque plein, consigne de la
  tâche). `DemoPushTests` (3 tests × iphone, ipad-portrait, ipad-landscape) et les nouveaux cas de
  `JoleneDesignLot3Tests` n'ont donc toujours pas tourné : **condition de merge maintenue**, CI trois formats verte
  relue dans le `xcresult` (0 échec, `skipped = 0`, `passed = total`), en Xcode 26.4.1 (16.4 en local).
- Mineurs 1 à 5 ouverts : le 1 est une condition du merge de L1-T9 dans `feat/ios-lot3` (résolution `async let` et
  quatre tests, consignes de l'auteur ci-dessus ; jamais audit et désactivation en série) ; le 4 est à trancher en T6
  et à ajouter à la liste de Gabrielle ; le 5 est levé par T6 (retrait de la section provisoire du hub et migration de
  `DemoPushTests` dans la même tranche).
- Aucun correctif d'intégration n'a été nécessaire, donc pas de commit `fix(ios-native): intégration lot 3 …`. Les
  dossiers de build (`.build` des packages, `-derivedDataPath`) ont été supprimés après vérification.

## L3-T5

### Consignes de l'auteur pour l'intégration

Consignées par l'auteur de la tranche (`lot3/l3-t5-v2`) ; écarts et point de fusion détaillés dans
`DECISIONS_LOT3.md`, section « T5 livrée sans le coordinateur de liens de L1-T10 ».

- **Dépendance absente.** `DeepLinkCoordinator`, `DeepLinkIntent` et le présentateur `.safari` (L1-T10, reliquat
  T3b) n'existent sur aucune branche : T5 livre un point d'extension (`BoiteTapsPush`, `CibleNotification`,
  `MainTabView.presenter`) et ne revendique pas la présentation d'un renvoi web. Le critère « tap ouvrant l'écran
  attendu pour au moins six types » est visé au niveau 2 pour six types natifs (`DemoPushTests`), le litige
  (renvoi web) par la route présentée seulement.
- **Fichiers d'autres tranches touchés (retouches minimales, gardées par un test)** :
  - `Jolene/Screens/MainTabView.swift` (T5 surcouche puis T12 onglet Revenus) : init explicite (même signature),
    pile de l'Accueil avec chemin (`cheminAccueil`), destination `CentreNotificationsRoute`, surcouches du
    pré-prompt et de son issue, consommation des taps. Au conflit avec T12 : garder les deux côtés (T12 ne remplace
    que le contenu de l'onglet Revenus).
  - `Jolene/Screens/Accueil/AccueilScreen.swift` (L1-T3) : « Voir » natif (point de fusion de T3a) ;
    `JoleneUITests/DemoAccueilTests.swift` migré.
  - `Jolene/Composition/PushAppDelegate.swift`, `AppContainer.swift` (T4) : délégué posé au lancement, boîte des
    taps, contexte du pré-prompt (ajouts localisés).
  - `JoleneUITests/StagingConnexionTests.swift` (lot 0) : `-JOLENE_SESSION_COUNT 1` au lancement STAGING.
  - `Jolene/Composition/PresentateurRenvoiWeb.swift` (L1-T10) : commentaire seulement.
  - Corrections de la revue fraîche : `JoleneCore/Accueil/AccueilModel.swift` (L1-T3, ajout additif
    `loadIfStale(peremption:)`), `AccueilPresentation.swift` (commentaires), `Links/DestinationLien.swift` (T3a,
    commentaire seulement).
- **Ligne de DestinationLien** : `.notifications` à `true` ; les tranches T6, T7, T8, T9, T13, T14a qui passent leur
  ligne ajoutent aussi leur cible dans `CibleNotification` et `MainTabView.presenter`. Depuis la correction de la
  revue fraîche (M1, ci-dessous), c'est verrouillé : la garde `CentreNotificationsTests` rougit sinon, et l'écran
  retombe sur son renvoi web (jamais un tap sans effet). À l'intégration de T6 et T9 avec T5, la garde est rouge
  tant que leurs cibles ne sont pas ajoutées (voulu).
- **Vérifications de l'auteur** : voir la sortie de la tranche (commandes et résultats) ; les XCUITest n'ont pas été
  lancés (consigne de la tâche) : CI trois formats à relire dans le `xcresult` (0 échec, `skipped = 0`).

### Vérification de compilation et des tests unitaires (08/11/2026, pointe `4f56f2eb`)

L'auteur n'avait pu lancer aucun build (disque plein à la vague 2). Vérification refaite sur la pointe de
`lot3/l3-t5-v2`, toolchain locale Xcode 16.4 (16F6) ; **aucun correctif de code n'a été nécessaire**.

- `swift build --build-tests -Xswiftc -strict-concurrency=complete` puis `swift test -Xswiftc
  -strict-concurrency=complete` :
  - JoleneCore : 499 tests XCTest, 0 échec, 0 ignoré, 0 avertissement ; dont les suites de T5 `PushTapIntentTests`
    (13), `PushPolicyTests` (16), `CentreNotificationsTests` (13), `DistanceRelativeTests` (3),
    `DemoNotificationsGatewayTests` (5), et les suites retouchées `DestinationLienTests` (12),
    `AccueilAssemblageTests` (20), `DemoWorldTests` (12).
  - JoleneSupabase : 227 tests XCTest, 0 échec, 0 ignoré, 0 avertissement (hors `.build/checkouts/`), dont
    `SupabaseNotificationsGatewayTests` (10) ; « CoreData: error: Failed to create NSXPCConnection » = bruit du bac à
    sable du runner xctest, sans échec associé.
- `xcodegen generate` : seul écart, le groupe vide `Jolene/Resources` (présent sur la base, dossier vide non suivi
  par git) ; le `project.pbxproj` versionné est gardé tel quel (il référence déjà les fichiers de T5).
- `xcodebuild build-for-testing -scheme Jolene -configuration Debug -sdk iphonesimulator -destination
  'generic/platform=iOS Simulator'`, `-derivedDataPath` dans le worktree, `CODE_SIGNING_ALLOWED=NO
  CODE_SIGNING_REQUIRED=NO` (comme la CI : signé en local, le bundle de ressources `JoleneCore_JoleneCore.bundle`
  est refusé par `codesign`, « bundle format unrecognized », sans rapport avec T5) : `TEST BUILD SUCCEEDED`, 0
  avertissement de compilation (seules les notes « Metadata extraction skipped » de `appintentsmetadataprocessor`).
  Cibles compilées : app (dont `NotificationCenterDelegate`, `NotificationsScreen`, `PrePromptPushScreen`,
  `StockageAppareil`, `MainTabView`), JoleneUITests (dont `DemoPushTests`, `DemoNotificationsTests`,
  `DemoAccueilTests`, `StagingConnexionTests`), JoleneCoreTests, JoleneSupabaseTests, JoleneDesignTests.
- Exporteurs en contrôle, sans diff : `export-demo-fixtures.mjs --check` (5 fichiers, dont
  `demo-notifications.json`), `export-golden-vectors.mjs --check` (4 306 vecteurs), `check-rpc-contracts.mjs`
  (41 RPC, aucune dérive) ; `node --test tests/node/check-rpc-contracts.node.mjs
  tests/node/check-rpc-contracts-lot3.node.mjs` : 60 tests, 0 échec, 0 ignoré.
- Textes : les douze constantes `// source:` de `CentreNotificationsTextes` (9) et `PrePromptPush` (3) relues contre
  `PageNotifications.tsx` (l.93, 101, 124, 140, 142, 146, 165), `PanneauNotifications.tsx` (l.160) et
  `DemandePermissionPush.tsx` (l.106, 107, 119) : identiques au caractère près.
- **Non exécuté** : aucun test sur simulateur (consigne de la tâche). Les XCUITest de T5 (`DemoPushTests` +9,
  `DemoNotificationsTests`, `DemoAccueilTests` migré) sont compilés mais n'ont jamais tourné : **condition de merge
  maintenue**, CI trois formats verte relue dans le `xcresult` (0 échec, `skipped = 0`, `passed = total`).

### Corrections de la revue fraîche (08/11/2026)

Revue fraîche : aucun bloquant, un majeur (M1), douze mineurs (m1-m12). Tests d'abord (commit `test(ios-native):
L3-T5 — garde…`), puis code et documentation. Tous les mineurs sont corrigés, sauf m12, consigné dans
`DECISIONS_LOT3.md`.

- **M1** : nouvelle garde `CentreNotificationsTests.testToutEcranNatifLivreAUneCibleNativePresentable`. Elle prend un
  lien par genre de route (switch exhaustif sans `default`) et toute la famille push golden, puis exige pour chaque
  route où `ecranNatifLivre == true` une cible native présentable (ni `.aucune` ni `.web`), hors exclusion nommée
  `connexion`, `resetPassword`, `confirmerInscription`. Vérifiée rouge en simulant la ligne de T9 passée à `true`
  sans cible : 7 échecs `/soignant/profil`, puis ligne remise.
  - La cible Revenus porte sa section (`.revenus(section:)`) ; seule `.apercu` est présentable avant T13.
  - Repli d'exécution : un écran livré sans cible retombe sur `.web(.safari(canonique))`, jamais sur `.aucune`.
- **m1** : `AccueilModel.loadIfStale(peremption:)` (jeton avancé à chaque lecture relue dans le centre,
  `CentreNotificationsModel.lectures`) ; `AccueilScreen` utilise `.task(id: peremption)`. Prouvé au niveau 1 : le
  compteur démo est figé par `demo-dashboard.json`.
- **m2** : un marquage en échec ou en délai dépassé relit la liste, silencieusement et en gardant le message.
- **m3** : `rafraichir()` ajoute l'encart `notifications-refresh-error`, au texte web `erreurChargement`.
- **m4** : la tâche d'ouverture est annulée à la disparition du centre. Le modèle ne rend aucune cible et n'affiche
  ni message ni relecture après une annulation.
- **m5** : `estPresentable(…, depuisCentre:)` : le centre n'est pas présentable depuis le centre. `.accueil` vide
  `cheminAccueil`. `presenter` ne présente qu'une cible présentable.
- **m6** : `DemoPushTests.testTapContratASignerVersLeWebDuContrat`.
- **m7** : chaque ligne déjà lue est amenée à l'écran et exigée rendue avant l'assertion « pas un bouton ».
  L'absence du pré-prompt n'est affirmée qu'après le délai de 5 s, plus une marge (attente inversée bornée).
- **m8** : `push-tap-cible` n'est exposé qu'en DEBUG et en démo (`container.isDemo`).
- **m9** : `OngletEspace` (JoleneCore) ; `MainTabView.Tab` en est un alias. La correspondance depuis `EcranNatif` est
  supprimée.
- **m10** :
  - la démo trie en NULLS FIRST (`plusRecenteDAbord`, test dédié) ;
  - `notification-voir-<id>` est retiré de la doc et du code, car il n'était pas exposé ;
  - la carte du pré-prompt n'a plus d'`isLoading`, car elle n'était jamais visible ;
  - les commentaires d'`AccueilPresentation` sont mis à jour.
- **m11** : l'indication est gardée, en attente de Gabrielle. Elle est désormais la constante
  `CentreNotificationsTextes.indicationOuvrirCentre`, épinglée par un test.
- **m12** : consigné (parité web, RLS ; écarter ce tap supposerait de distinguer la déconnexion volontaire dans
  `SessionStore`, fichier de T4).
- **Tests ajustés, et pourquoi** :
  - `testEchecDuMarquageNOuvreRien` : le script fournit les relectures de réconciliation. Sinon le port rendrait une
    liste vide et la ligne disparaîtrait : c'est le nouveau comportement voulu par m2, pas un affaiblissement ;
  - `testVoirEtLigneActionnable` affirmait « Voir » sur une ligne vers le centre, qui n'ouvrait rien (m5) ;
  - les cas `.onglet(…)` deviennent les cibles explicites (m9).
- **Vérification** (Xcode 16.4, Swift 6.1.2) :
  - JoleneCore : 510 tests, 0 échec, 0 avertissement (build propre `--build-tests -strict-concurrency=complete`) ;
  - JoleneSupabase : 227 tests, 0 échec, 0 avertissement hors `checkouts/` ;
  - `xcodegen generate` : seul écart, le groupe vide `Jolene/Resources`, non retenu ;
  - `xcodebuild build-for-testing` : `TEST BUILD SUCCEEDED`, 0 avertissement de nos sources ;
  - exporteurs `--check` sans diff ; `node --test` des contrats : 60 tests, 0 échec.
- **Non exécuté** : XCUITest (compilés seulement). La condition de merge sur la CI trois formats est maintenue.

### Revue fraîche B8 — L3-T5 (vague 2 bis, n°2)

**Verdict : CLÔTURABLE.** Aucun bloquant, aucun majeur, 9 mineurs. La condition de merge ne change pas : CI verte sur les trois formats (iphone, ipad-portrait, ipad-landscape), relue dans le xcresult avec 0 échec et `skipped = 0`. Les XCUITest de T5 n'ont encore jamais tourné.

#### Ce qui a été relu
J'ai relu en entier `git diff origin/feat/ios-lot3...origin/lot3/l3-t5-v2` à la pointe `94df9e05` : 42 fichiers, 4 326 lignes de diff. La base `847e31c6` est à jour, c'est le merge-base. En lecture seule, sans build, sans test et sans appel Supabase. J'ai aussi relu :
- le blueprint v2, section T5 et §2.5-2.7 ;
- LOTS_2_5_DECISIONS, PRINCIPES et DECISIONS_LOT3 ;
- les sources web : `PageNotifications.tsx`, `DemandePermissionPush.tsx`, `pushNative.ts`, `session-count.ts`, `PanneauNotifications.tsx` ;
- dans `supabase/schema/public.sql` : la table `notifications`, les politiques `pol_notif_*` et les déclencheurs `fn_protect_notification_update` et `dec_proteger_contenu_notification` ;
- `PushCoordinator` (T4), `bounded`, `DateHeureParis` et `DestinationLien`.

#### Corrections de la revue n°1, vérifiées
- **M1 corrigé.** La garde `testToutEcranNatifLivreAUneCibleNativePresentable` est solide. Elle prend un lien par genre de route, recense les genres par un switch exhaustif et vérifie que tous sont couverts. Elle parcourt aussi toute la famille push des vecteurs golden, avec une exclusion nommée et fermée. Les `switch` de `CibleNotification` et de `presenter` n'ont pas de `default` : une nouvelle cible ne compile pas sans sa présentation. Les repères relus de m1 à m10 tiennent. m12 est consigné.
- **Tests modifiés.** Les deux tests réécrits (`testEchecDuMarquageNOuvreRien`, `testVoirEtLigneActionnable`) sont justifiés et n'ont pas été affaiblis : les nouvelles assertions comptent les relectures de m2 et l'absence de bouton sans effet.

#### Points de contrôle passés sans constat
- **Correction des données.** Le décodage tolère `lue` à null ; `titre` et `corps`, NOT NULL en base, sont stricts. Toute erreur PostgREST passe par `SupabaseErrorMapping` avec un texte web en repli. Le filtre `destinataire_id` est explicite : `pol_notif_select` laisse les admins tout lire, il ne suffirait pas. Le PATCH ne touche que `lue` et `lue_le`, puis la ligne est **relue** ; une mise à jour sans effet ou une ligne invisible n'est jamais un succès. Pas de forme `{error}` en HTTP 200 : aucune RPC.
- **Concurrence Swift 6.** Chaque réponse est contrôlée sur l'epoch et la génération, et l'annulation n'est jamais traitée comme une erreur. Le double envoi est empêché par `ouvertureEnCours`, `tacheOuverture` et le bouton désactivé. Le délégué est `nonisolated` et ne remet au main actor que des valeurs `Sendable`. `limite` est `nonisolated`.
- **Pré-prompt.** Parité avec le web : marque lue avant tout, compteur à froid, marque `accepted` ou `denied` posée sans affichage, délai de 5 s et marque relue avant d'afficher. Après « Activer », un enregistrement confirmé par `PushCoordinator` est exigé ; sans lui, c'est un échec et la marque n'est pas posée.
- **Mode démo.** Le compteur est en mémoire vive, si bien que les suites démo et `DemoNoNetworkTests` n'ont pas de pré-prompt. La sentinelle « 0 requête » est affirmée. STAGING est lancé avec `-JOLENE_SESSION_COUNT 1`. `push-tap-cible` n'existe qu'en DEBUG et en démo.
- **Textes (HARD STOP n°4).** Les 12 constantes `// source:` sont identiques au web au caractère près, sans texte juridique nouveau. Le seul texte sans source web est une indication VoiceOver non juridique, en attente de Gabrielle.
- **Sécurité.** Pas de littéral qui ressemble à un secret, pas de journalisation. Les descriptions masquent les identifiants et les liens. Les dates relatives portées de date-fns sont exactes, y compris le calcul du décalage horaire.
- **Périmètre.** Les retouches hors tranche sont minimes et additives : AccueilModel, StagingConnexionTests et des commentaires. Rien n'a changé sous `ios/`, `android/` ou `supabase/`.

#### Mineurs
Le détail est dans le champ `mineurs`.
1. Un tap à chaud vers Explorer ou Profil ne revient pas à la racine de l'onglet : les piles n'ont pas de chemin.
2. Un tap vers le centre déjà affiché ne relit pas la liste ; le web traite ce cas avec `OUVERTURE_NOTIFICATION`.
3. Le repli des sections de Revenus contredit la doc : à l'exécution, le tap n'ouvre rien au lieu de retomber sur le web.
4. Une ouverture annulée par un changement d'onglet laisse une ligne périmée.
5. Le message d'échec d'action est inséré en tête du défilement et peut rester hors écran.
6. Le test du toast du pré-prompt est fragile face à son effacement automatique au bout de 6 s.
7. `push-tap-cible` affirme « présenté » alors que la route n'est que résolue, sans verrou pour L1-T10.
8. Le verrou n°2 du lot 1 (LOT1_PLAN l.306 et l.322) est rendu caduc par le « Voir » natif, sans que ce point de fusion soit consigné.
9. L'indication vocale attend la relecture de Gabrielle.

#### Branchement de T3b
Le coordinateur absent n'est pas compté comme défaut. Trois points rendront son branchement plus coûteux, et il vaut mieux les traiter avant ou avec L1-T10 :
- `presenter` est privé et lié aux `@State` de `MainTabView` : il faudra un modèle de navigation partagé.
- Les piles Explorer, Mes missions, Revenus et Profil n'ont pas de chemin (m1).
- Le libellé `push-tap-cible` ne fera pas rougir les tests au passage à la vraie présentation (m7).

La règle d'epoch de `BoiteTapsPush` (un tap reçu sans espace ouvert est rejoué par le premier espace prêt) est compatible avec « intention mémorisée avant `.ready` » du lot 1.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-08, vague 2 bis)

- Base : `origin/feat/ios-lot3` (`847e31c6`), puis `git merge --no-ff origin/main` (`404fc012` : PR B9 #1114, #1117,
  #1118) → `0c17a21b`, sans conflit (aucun fichier sous `ios-native/`).
- `git merge --no-ff origin/lot3/l3-t5-v2` (`94df9e05`) → `b0400108`, sans conflit textuel : `DECISIONS_LOT3.md`,
  `REVUES_LOT3.md` et `PARITE_SOIGNANT.md` fusionnés automatiquement, ajouts conservés.
- La garde de T5 (`CentreNotificationsTests.testToutEcranNatifLivreAUneCibleNativePresentable`) a joué son rôle à
  l'arrivée de T6 et T9 : leurs cibles ont été ajoutées par l'intégrateur (sections L3-T6 et L3-T9 ci-dessous).
- Mineur 1 de la revue n°2 **en partie levé** par l'intégration : la pile de l'onglet Profil a désormais un chemin
  (`cheminProfil`) et `.monCompte` la ramène à sa racine ; Explorer, Mes missions et Revenus restent sans chemin
  (point de branchement de T3b). Mineurs 2 à 9 ouverts.
- Vérifications : sur la pointe finale, voir la section L3-T9.

## L3-T6

### Revue fraîche B8 — L3-T6 (vague 2 bis, n°1)

**Périmètre relu.** `git diff origin/feat/ios-lot3...origin/lot3/l3-t6-v2`, soit 33 fichiers (+2684/−215), lu en entier, pointe `e83a9b74`. J'ai confronté le code à plusieurs sources :
- la page web `src/pages/PageParametresNotifications.tsx` (l.1-460) et `MonCompteSoignant.tsx` (l.113-115) ;
- le dump `supabase/schema/public.sql` : les deux RPC l.44100 et l.45986, `preferences_notifications_par_evenement` (`actif NOT NULL`), et les GRANT `soignants` l.85722 et l.85758 ;
- `RPCResponse` et `RPCResponse+ExceptionsMetier`, `bounded`, `ToggleRow`, `PermissionCard`, `InlineNotice`, `EmptyState` ;
- `MainTabView`, `AccueilModel`, `UITestSupport` ;
- les documents de cadre : LOT3_PLAN v2 §3 T6, LOTS_2_5_DECISIONS, DECISIONS_LOT3 (D1, D18, HARD STOP), REVUES_LOT3 §L3-T4 et PRINCIPES §3, §5 et §6.

Lecture seule : aucun build, aucun test, aucun MCP.

**Verdict : CLÔTURABLE.** Aucun bloquant ni majeur. Neuf constats mineurs, détaillés plus bas. **Condition de merge** : CI trois formats verte avec le xcresult relu (DemoPreferencesTests 2 tests et DemoPushTests 3 tests, 0 échec, `skipped = 0`). Ces XCUITest n'ont jamais tourné.

#### Vérifié conforme
- **Contrat serveur.**
  - `fn_obtenir…` renvoie toujours `par_evenement` (`COALESCE(…,'[]')`), donc le décodage strict ne casse pas un compte sans exception.
  - `{error:'Non authentifié'}` en HTTP 200 donne `.unauthorized`. `{success:true}` est le seul succès.
  - 22P02 (casts l.44130-44131) passe par `exceptionsMetier`, est intercepté avant `SupabaseErrorMapping` et donne `.contract`, sans détail technique.
  - Le PATCH ne porte que `sms_alertes_actives` (GRANT de colonne), filtré `eq(id, context.userId)`, et seulement si la ligne a été lue.
  - Le SELECT `soignants` est couvert par le GRANT de table.
- **Aucun succès fabriqué.**
  - « Préférences enregistrées » n'est annoncé qu'après une relecture concordante. Une alerte SMS non relue donne l'échec partiel verbatim l.237.
  - Un refus `{error}` est affiché verbatim et le brouillon est conservé.
  - Il n'y a ni renvoi automatique ni double envoi (garde `.enCours` testée).
  - Les réponses d'un epoch périmé sont ignorées : `generation` en lecture, epoch en écriture.
- **Parité web.**
  - Le catalogue `EVENTS_SOIGNANT` est relu dans le fichier web par une regex (13 entrées, dans l'ordre, avec le régime). Le filtre de régime fait une comparaison stricte.
  - Une ligne absente vaut « actif ». Un canal coupé grise la case et ignore le clic.
  - `sms_alertes_actives ?? true`. Une ligne `soignants` absente masque l'alerte et ne l'écrit pas.
  - Seuls les types du catalogue sont envoyés ; le serveur fait un upsert par clé.
- **D1.**
  - `verifier()` ne demande jamais l'autorisation : `demander()` n'est appelé que dans `activer()`, au tap.
  - « Activer sur cet appareil » apparaît dans les conditions du web l.356, et le second tap est ignoré.
  - « Ouvrir les réglages » n'est proposé que sur refus (mineur 4 de T4 tranché).
- **Une seule surface.** La carte n'est plus montée que dans `PreferencesScreen`. `sectionHub` et `proposeReglages` sont retirés, et `DemoPushTests` est migré.
- **HARD STOP n°4.** Aucun texte nouveau. Les textes sont verbatim et gardés par des tests qui relisent les fichiers web ; seuls les deux textes tutoyés passent au vouvoiement (décision 9). « Session à vérifier » reprend le lot 1. B9 non concerné (D18).
- **Lien.** La ligne `DestinationLien.ecranNatifLivre(.parametresNotifications)` passe à true, ce qui suit la consigne. Aucun consommateur vivant n'est affecté : le seul lecteur hors tests est `AccueilPresentation.renvoiWeb`, qui ne vise que `/presences` et `/notifications`, et aucune notification du dump ne pointe vers les préférences.
- **Lots 0 et 1.** `logout-button`, `profile-*` et `network-sentinel` sont inchangés et restent à la même place ; la nouvelle section se trouve après « Application ». Le monde démo n'émet aucune requête réseau. Les tests de T4 sont remplacés par des tests plus stricts, sans affaiblissement.
- **Fuites et périmètre.** Aucun secret, aucun log de données sensibles. Les fichiers hors tranche (ProfileScreen de T11, fichiers T4, DestinationLien) sont des retouches consignées.

#### Constats mineurs (à traiter avant ou avec le merge de T11/T3b)
1. **`PreferencesModel.swift:163-171`.**
   - Problème : la relecture qui suit une issue inconnue publie sans garde. Elle écrase les modifications faites pendant la relecture, peut afficher une relecture périmée sous « Préférences enregistrées » si un second envoi se termine avant elle, et garde l'échec même quand la relecture concorde.
   - Correction : un jeton d'opération ou la garde `preferences == demande`, puis la concordance sur la relecture.
2. **`PreferencesModel.swift:75-80`.**
   - Problème : `sessionExpired` n'est jamais remis à false sur un échec d'un autre type.
   - Correction : l'aligner sur `AccueilModel`.
3. **`PreferencesModelTests`.**
   - Problème : aucun test sur une réponse tardive après changement d'identité, ni en lecture ni en écriture, et aucun test de `verifierSession`.
   - Correction : ajouter ces cas.
4. **`PreferencesScreen.swift:77-79`.**
   - Problème : `canalPush` est une copie recopiée par `onChange`, en écart au principe « État dérivé ». Sur le premier rendu, l.346 peut s'afficher à tort.
   - Correction : dériver le canal au rendu.
5. **`ProfileScreen.swift:49-55`.**
   - Problème : le `NavigationLink` à destination fermée empêchera T3b de pousser l'écran par programme.
   - Correction : `NavigationLink(value:)` et `.navigationDestination(for:)`, comme `MissionRoute`.
6. **`PreferencesScreen.swift:179-185`.**
   - Problème : les cases sont vocalisées par le seul canal.
   - Correction : reprendre le patron web l.410 (« ${c} pour ${e.label} »).
7. **`DemoPushTests.swift:100-113`.**
   - Problème : l'absence de carte dans le hub n'est plus vérifiée en état « refusé ».
   - Correction : ajouter `aucuneCarteDansLeHub()`.
8. **Traçabilité de HARD STOP n°4.**
   - Problème : « Coût supporté par Jolene. Vous pouvez désactiver… » est vouvoyé, et le mineur 4 de T4 est tranché, mais aucun des deux ne figure dans la liste de Gabrielle (§6.7).
   - Correction : les y ajouter.
9. **Preuve de niveau 2 non acquise.**
   - Problème : sur iPad, le tap à `dx 0.9` tombe sur le libellé et dépend de l'`onTapGesture` de ToggleRow.
   - Correction : CI trois formats relue avant le merge.

#### Points de fusion à conserver
- Au merge de T11 : garder `profile-preferences-notifications` et ne jamais ajouter de seconde carte.
- T3b doit mapper `.parametresNotifications` : onglet Profil, puis `PreferencesScreen(session:snapshot:push:permission:)`. Il doit aussi ajouter le cas de tap vers `prefs-screen` prévu au §3 T5 du blueprint.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-08, vague 2 bis)

- `git merge --no-ff origin/lot3/l3-t6-v2` (`e83a9b74`) → `0ce5f398`, après L3-T5. Conflits résolus en gardant les
  deux côtés :
  - `DemoWorld.câblerLot3` et `SupabaseGateways.câblerLot3` : notifications (T5) et préférences (T6) câblées ;
  - `DemoWorldTests.portsEnAttenteLot3` : `notifications` et `preferences` retirés ;
  - `DestinationLienTests` : les deux écrans sortent des renvois Safari, `ecranNatifLivre` vrai pour les deux ;
  - `export-demo-fixtures.mjs` : `buildDemoNotifications` et `buildDemoPreferences` ;
  - `DemoPushTests` : tests d'autorisation de T6 (carte dans les préférences) + taps et pré-prompt de T5 ; l'absence
    du pré-prompt en 1re session (T5) est affirmée dans le test « jamais demandé » de T6, avant « Activer sur cet
    appareil » ; les deux tests du pré-prompt lisent la carte dans l'écran des préférences (« Plus tard » : l.349 et
    « Activer sur cet appareil » toujours proposés, au lieu de l'absence de carte au hub) ;
  - `project.pbxproj` régénéré par `xcodegen generate` (groupe vide `Jolene/Resources` recréé localement pour un
    diff limité aux fichiers de T6).
- **Correctif d'intégration `9a869e8d`** (garde de T5 rouge sans lui, comme prévu par `DECISIONS_LOT3.md`) :
  - `CibleNotification.preferences`, onglet Profil, présentable depuis le centre ;
  - `MainTabView` : pile du Profil en `NavigationStack(path:)`, destination `PreferencesNotificationsRoute`, cas
    `.preferences` de `presenter` ;
  - `ProfileScreen` : entrée « Réglages › Notifications » en lien par valeur (**mineur 5 levé**), même identifiant ;
  - point de fusion « cas de tap vers `prefs-screen` » **fait** : `DemoPushTests.testTapLienExpliciteOuvreLesPreferences` ;
    `DemoNotificationsTests.testLigneLueVersLesPreferencesOuvreLEcranNatif` (ligne 005 : bouton « Voir », écran natif) ;
  - test changé, et pourquoi : `PushTapIntentTests.testCiblesDesTypesPrincipaux` attendait le renvoi web des
    préférences, état d'avant T6 ; il attend désormais `.preferences`. `DemoNotificationsTests` sort la ligne 005 de la
    boucle des lignes sans action, puisqu'elle en a une, et la vérifie dans son propre test.
- Mineurs 1 à 4 et 6 à 9 ouverts. Condition de merge inchangée : CI trois formats verte, `xcresult` relu
  (`DemoPreferencesTests`, `DemoPushTests`, `DemoNotificationsTests`), `skipped = 0`.
- Vérifications : sur la pointe finale, voir la section L3-T9.

## L3-T9

### Revue fraîche B8 — L3-T9 (branche `lot3/l3-t9-v2`, 08/11/2026)

Verdict : aucun bloquant ; un majeur ; dix mineurs. Synthèse (détail et corrections ci-dessous) :

- **Majeur** — `SupabaseProfilGateway.modifier` appelait `fn_modifier_mon_profil` sans `exceptionsMetier` : 23514
  `chk_telephone_format`, 23505 `soignants_numero_rpps_key` et P0001 `dec_verifier_age_minimum` étaient réduits à
  « Votre profil n'a pas pu être enregistré. Réessayez. » (correction 12 et §2.4 du blueprint non respectés).
- **Mineurs** — (1) commentaire de revalidation d'Explorer inexact ; (2) date par défaut écrite à l'ouverture du
  sélecteur ; (3) relecture seulement après `.network` ; (4) `sessionExpiree` non lu par la vue ; (5) identifiants des
  champs en lecture seule posés sur un enfant fondu ; (6) `NavigationLink` à fermeture non poussable par T3b ;
  (7) description par réflexion de `ProfilComplet` (position GPS, téléphone) ; (8) effacement du prénom instable dans
  `DemoProfilTests` ; (9) audit attendu avant la vérification des modes ; (10) état `.nonCable` à tenir en liste de
  contrôle pour T8.

### Corrections de l'auteur (tests d'abord)

- **Majeur, corrigé.** `exceptionsMetier: ["23514", "23505", "P0001"]` (`ProfilEdition.exceptionsMetier`), refus
  restitué traité avant `estSucces`, messages par `ProfilEdition.messageExceptionMetier` : textes web
  `src/lib/erreurs.ts` l.510, l.511, l.514, message serveur verbatim pour P0001 (écart avec le web consigné dans
  `DECISIONS_LOT3.md`, T9). Définitions relues en lecture seule sur la base live (contraintes, trigger, fonction),
  identiques au dump. Tests : trois cas dans `SupabaseProfilGatewayTests` (une requête, aucune relecture, message
  attendu), rouges sans la correction, plus le cas « erreur ambiguë » ; `ProfilVerbatimTests` épingle les sources.
- **Mineur 3, corrigé** avec un type de refus certain `RefusEnregistrementProfil` (JoleneCore, levé par les deux
  mondes) : relecture après toute issue ambiguë (tout sauf refus certain, `.unauthorized`, `.contract`,
  `.cancelled`). Test rouge sans la correction (`testIssueAmbigueHorsReseauRelitAussiLeProfil`). Deux tests
  existants changés de `JoleneError(.unknown, …)` en `RefusEnregistrementProfil` (gateway et démo), parce que le
  refus est désormais typé : même message, même absence de relecture, assertion de non-relecture ajoutée.
- **Mineur 9, corrigé** : modes vérifiés avant l'audit (`testUnAuditLentNeRetardePasLaVerificationDesModes`, rouge
  sans la correction).
- **Mineur 4, corrigé** : « Session à vérifier » / « Vérifier ma session » (libellés du lot 1) au chargement et sous
  le refus d'enregistrement ; `ProfilEditionModel.verifierSession` (trois tests).
- **Mineur 5, corrigé** : identifiant sur l'élément combiné ; XCUITest `testIdentiteVerrouilleeApresLeControleRppsExposeeEnLectureSeule`
  sur la variante démo DEBUG `JOLENE_DEMO_PROFIL=identite-verrouillee`.
- **Mineur 2, corrigé** : le sélecteur affiche le défaut sans l'écrire ; XCUITest
  `testDateDeNaissanceNonRenseigneeJamaisEcriteSansChoix` (variante `sans-date-naissance`).
- **Mineur 7, corrigé** : description masquée (test `testDescriptionMasqueeSansIdentiteNiCoordonneesNiPosition`).
- **Mineur 8, corrigé** : curseur placé en fin de texte par un appui sur le bord droit, effacement répété borné
  jusqu'au champ vide.
- **Mineurs 1, 6 et 10, consignés** dans `DECISIONS_LOT3.md` (T9) : manque des onglets déjà montés (point de fusion :
  lecture de `session.state.snapshot`), point de fusion T11/T3b de la navigation programmée (`JoleneRoute` non
  `Hashable`, hub de T11), liste de contrôle T8 (retrait de `.nonCable` et de l'assertion de `DemoProfilTests`,
  `feat/ios-lot3` pas sur `main` avant T8). Commentaire du modèle reformulé (mineur 1).
- **Non exécuté** : XCUITest (compilés par `build-for-testing`, jamais lancés : consigne de la tâche). Condition de
  merge : CI trois formats verte, relue dans le `xcresult`.

### Revue fraîche B8 — L3-T9 (vague 2 bis, n°2)

**Branche** `origin/lot3/l3-t9-v2` (99a38bd5), comparée à `origin/feat/ios-lot3` (847e31c6). J'ai relu le diff en entier : 37 fichiers, +3 442 / −91. Revue en lecture seule : aucun build, aucun test, aucun appel Supabase. Les définitions SQL ont été relues dans le dump versionné de la base.

#### Verdict : **CLÔTURABLE**
Aucun bloquant, aucun majeur, 10 mineurs. Une condition de merge : la CI doit être verte sur les trois formats. Les XCUITest sont compilés mais n'ont jamais été lancés.

#### Ce qui a été vérifié et tient

##### Gateway (`SupabaseProfilGateway`)
- **Exceptions métier lues avant le mapping générique.** `exceptionsMetier` vaut `["23514", "23505", "P0001"]`. Ces exceptions sont restituées avant `SupabaseErrorMapping`, et le `sqlstate` est examiné avant `estSucces`.
- **Refus HTTP 200.** Un `{error}` en HTTP 200 donne un refus certain (`RefusEnregistrementProfil`). « Non authentifié » est traité à part : session expirée.
- **Autres erreurs.** 5xx, 504 et SQLSTATE non déclarés sont des issues ambiguës : l'écran relit le profil, sans jamais renvoyer la demande.
- **Pas de faux succès.** `{}` est traité comme une erreur de contrat. Un succès est toujours suivi d'une relecture : une requête d'écriture, puis une de lecture.
- **Corps SQL relus** (`fn_modifier_mon_profil` l.43891-44018, `fn_mon_profil_soignant_complet` l.44659-44684, triggers BEFORE UPDATE de `soignants`) :
  - le `COALESCE` est respecté ;
  - aucun texte vide n'est envoyé, sauf le prénom ou le nom (refusés par le serveur) ;
  - un RPPS vérifié n'est jamais envoyé.

##### Lecture
- Décodage en liste blanche, après la garde du web `validerProfilSoignant` rejouée par les vecteurs golden.
- Aucune propriété pour une clé sensible.
- Description masquée : ni position GPS ni identité.
- L'identifiant utilisateur est comparé en minuscules dans les deux mondes.

##### Modèle (`ProfilEditionModel`)
- Lecture bornée dans le temps. Les lectures sont numérotées : une réponse plus ancienne ne publie rien.
- Epoch d'identité vérifié après chaque attente.
- Un seul audit `DONNEES_PERSO_CONSULTATION` par ouverture, best-effort, après la vérification des modes.
- Pas de double envoi : verrou et garde.
- La revalidation silencieuse de la session garde le même epoch et ne démonte pas l'espace (`SessionController.start`, `MainTabView.id(epoch)`).
- « Vérifier ma session » reprend les libellés du lot 1.

##### HARD STOP n°4
- Type d'exercice et attestation L1222-5 ne sont pas portés : `p_type_exercice` et `p_attestation_*` ne sont jamais envoyés.
- Les textes web sont repris tels quels, à leur ligne source (`ProfilVerbatimTests`).
- Les modes d'exercice sont dérivés de la table paramétrée. L'état « non câblé » reste conservateur : le libéral n'est jamais ajouté.
- Deux textes natifs non juridiques sont listés pour relecture par Gabrielle.

##### Périmètre
- `ProfileScreen` : une seule ligne ajoutée.
- `AppContainer` : un seul bloc DEBUG ajouté.
- pbxproj : ajouts seulement.
- Aucun littéral qui ressemble à un secret.
- Identifiants d'accessibilité conformes au blueprint.
- La sentinelle réseau de la démo est vérifiée dans `DemoProfilTests`.
- Lots 0 et 1 : les identifiants ne bougent pas. `DemoCompteTests` atteint toujours la suppression grâce à ses glissements bornés.

##### Tests
- Les tests ne sont pas affaiblis : les trois tests passés au type `RefusEnregistrementProfil` gagnent une assertion de non-relecture.
- Le motif de retour arrière sur iPad est le même que dans les XCUITest déjà verts (`navigationBars.buttons.firstMatch`).

#### Mineurs (détail dans la liste structurée)
1. Une saisie faite pendant un enregistrement est effacée par le succès relu, alors que la branche ambiguë la conserve.
2. Point de fusion T3b : tous les `/soignant/profil?tab=*` vont vers l'édition native, y compris `?tab=confidentialite` (RGPD et suppression du web). À consigner et à tester.
3. Les 23505 ne suivent pas l'ordre du web : l'exemple `soignants_email_key` diverge de `erreurs.ts` l.508.
4. P0001 couvre aussi `dec_valider_type_exercice_soignant` et `dec_verifier_type_exercice_profession`, dont les messages s'afficheraient tels quels. C'est la parité avec le web, mais ce n'est ni documenté ni testé.
5. Aucun test sur un changement d'epoch pendant un enregistrement.
6. `extension ValeurJSON` déclarée dans un fichier de gateway : risque de doublon avec T8.
7. `ModificationProfil` et `FormulaireProfil` gardent une description non masquée.
8. Explorer et Accueil gardent un snapshot périmé après un enregistrement. Le manque est consigné mais pas verrouillé par un test.
9. Le commentaire de la fixture démo ne correspond pas à son contenu (`specialites`).
10. Condition de merge : CI verte sur iphone, ipad-portrait et ipad-landscape (xcresult). Textes natifs à relire par Gabrielle.

#### Notes T3b
- `ProfilEntreeSection` garde un `NavigationLink` à fermeture, et la pile de l'onglet Profil n'a pas de chemin de navigation. T3b devra rendre `JoleneRoute` `Hashable`, donner un chemin à la pile et poser une `navigationDestination` sur la `List` de `ProfileScreen`. C'est consigné dans DECISIONS_LOT3 et ne pose pas de difficulté.
- Le renvoi du type d'exercice construit lui-même son `.safari`, sans passer par `DestinationLien`. C'est correct, à condition que le présentateur de L1-T10 utilise `SFSafariViewController` et jamais `openURL`, sinon le lien universel reviendrait dans l'app.

Seul nettoyage côté Claude : mes propres extractions de revue dans le scratchpad. Rien d'autre n'a été supprimé.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-08, vague 2 bis)

- `git merge --no-ff origin/lot3/l3-t9-v2` (`99a38bd5`) → `cabbf29e`, après L3-T5 et L3-T6. Conflits résolus en
  gardant les deux côtés :
  - `AppContainer.demoGateways` : surcharges DEBUG `JOLENE_FORCE_PREFERENCES_ECHEC` (T6) et `JOLENE_DEMO_PROFIL` (T9)
    dans le même monde démo ;
  - `ProfileScreen` : ligne « Mon profil » de T9 puis l'entrée « Réglages › Notifications » de T6 (la carte
    provisoire de T4, encore présente sur la base de T9, n'est plus au hub) ;
  - `DemoWorldTests.portsEnAttenteLot3` (`profil` câblé en plus), `SupabaseGatewaysTests` (assertions de T5 et T9) ;
  - `DestinationLienTests` : routes natives de T5 et T9, familles push `/soignant/notifications` et
    `/soignant/profil` natives, totaux combinés **461** destinations natives et **429** renvois web
    (448 + 6 + 7 ; 442 − 13) ;
  - `export-demo-fixtures.mjs` (notifications, préférences, profil complet), `check-rpc-contracts-lot3.node.mjs`
    (RPC consommées de T6 et T9) ;
  - `DECISIONS_LOT3.md`, `PARITE_SOIGNANT.md` (ligne tableau de bord de T5, lignes profil de T9), `REVUES_LOT3.md` :
    sections des deux côtés ; `project.pbxproj` régénéré par `xcodegen generate`.
- **Correctif d'intégration `6181cfdd`** (garde de T5 rouge sans lui : 7 vecteurs push `/soignant/profil`) :
  `CibleNotification.profil` (tout `?tab=`, alias `reputation`), destination `ProfilEditionRoute` sur la pile du
  Profil, cas `.profil` de `presenter`, « Mon profil » en lien par valeur (même identifiant `profil-ouvrir` ; la note
  T3b « pile sans chemin, lien à fermeture » est levée sans rendre `JoleneRoute` `Hashable`) ;
  `DemoPushTests.testTapLienExpliciteOuvreLEditionDuProfil` (cas de tap du §3 T5 pour l'écran de T9). **Mineur 2**
  consigné (`DECISIONS_LOT3.md`, section d'intégration) et caractérisé par `CentreNotificationsTests`
  (`?tab=confidentialite` → `.profil`) ; à trancher par T3b / T11.
- **Correctif d'intégration `10f197ca`** : `ProfilVerbatimTests.testLibelleDuRenvoiDuTypeDExerciceEpingleSansSourceWeb`
  rougissait. Il justifiait « Voir sur jolene.app » par sa présence dans `AccueilScreen.swift`, que T5 retire (centre
  natif) : test juste pour sa base, faux pour la base fusionnée. Le libellé (non juridique, sans équivalent web)
  rejoint la liste des textes à relire par Gabrielle ; le test épingle sa valeur, sa présence dans cette liste et son
  absence de la page web. Aucun texte affiché ne change.
- **Reprise de `main` et correctif `e9e11948`** : `git merge --no-ff origin/main` (`01d0be09`, PR B9 #1119, hors
  `ios-native/` et hors dump) → `9f89723b`. La reprise du 1er merge apporte B3 (#1118) : la garde T0
  `check-rpc-contracts-lot3.node.mjs` (« contestation cassée », témoin du dump) rougissait, comme prévu, en demandant
  de relire la fiche. Fiche `fn_contester_paiement_soignant` réécrite depuis le dump (l.25741-25839 : huit
  `error_code`, verrou `FOR UPDATE`, 23505 restituée en `LITIGE_DEJA_OUVERT`, plus d'INSERT `CONTESTATION_PAIEMENT`) ;
  le test garde le contrat d'après B3 avec la même force. T13 (B9) reste à livrer.
- **Vérifications exécutées sur la pointe poussée** (Xcode 16.4, Swift 6.1.2 ; disque libre ≈ 30 Go) :
  - `swift build --build-tests -Xswiftc -strict-concurrency=complete` puis `swift test -Xswiftc
    -strict-concurrency=complete` : **JoleneCore 625 tests, 0 échec**, 0 avertissement ; **JoleneSupabase 258 tests,
    0 échec**, 0 avertissement hors `.build/checkouts/` (« CoreData: error: Failed to create NSXPCConnection » : bruit
    du bac à sable du runner xctest, sans échec associé). `.build` supprimé après chaque package.
  - `xcodegen generate` : aucun diff ; `xcodebuild build-for-testing -scheme Jolene -configuration Debug
    -destination 'generic/platform=iOS Simulator'`, `-derivedDataPath` dans le worktree, `CODE_SIGNING_ALLOWED=NO` :
    **TEST BUILD SUCCEEDED**, 0 erreur, 0 avertissement de nos sources (seules les notes « Metadata extraction
    skipped » d'`appintentsmetadataprocessor`) ; cibles compilées : Jolene, JoleneUITests (dont `DemoPushTests` 15,
    `DemoNotificationsTests` 2, `DemoPreferencesTests` 2, `DemoProfilTests` 5), JoleneCore(Tests),
    JoleneSupabase(Tests), JoleneDesign(Tests). DerivedData supprimé.
  - Exporteurs en écriture puis en contrôle, sans diff : `export-demo-fixtures.mjs` (7 fichiers),
    `export-golden-vectors.mjs` (4 306 vecteurs), `check-rpc-contracts.mjs --update` puis contrôle (41 RPC, aucune
    dérive) ; `node --test tests/node/check-rpc-contracts.node.mjs tests/node/check-rpc-contracts-lot3.node.mjs
    tests/node/mobile-delivery-plan.node.mjs` : **137 tests, 0 échec, 0 ignoré**.
- **Non exécuté** : aucun test sur simulateur (consigne). Les XCUITest de T5, T6 et T9, et les trois ajoutés à
  l'intégration, sont compilés mais n'ont jamais tourné : **condition de merge maintenue**, CI trois formats verte
  relue dans le `xcresult` (0 échec, `skipped = 0`, `passed = total`). Mineurs 1 et 3 à 10 ouverts.

## L3-T7

### Revue fraîche B8 — L3-T7 (n°1)

**Verdict : CLÔTURABLE.** Aucun bloquant, aucun majeur, 10 mineurs. Le merge reste soumis aux conditions ci-dessous : B9, HARD STOP n°4 et préalable captcha.

Périmètre : diff complet `origin/feat/ios-lot3...origin/lot3/l3-t7-v2` (6 commits, 34 fichiers). Revue en lecture seule : aucun build ni test lancé. MCP Supabase interrogé en lecture seule sur la prod : un seul SELECT sur `fn_demarrer_inscription` et sur la politique `parcours_inscription_proprietaire`.

#### Ce qui tient
- **signUp** : adresse normalisée (trim + minuscules), intention `{type,profession,nom,cgu,cgv}` dans `user_metadata.inscription_progressive`, `redirect_to` vers `https://jolene.app/inscription/confirmer`, sans jeton captcha.
  - Compte existant détecté comme le web : message GoTrue ou `identities` vide.
  - Session déjà ouverte pour la même adresse : pas de second `signUp`.
  - Traduction des refus dans le même ordre que `mapperErreurInscription`. Les tests utilisent le format d'erreur GoTrue de l'API 2024-01-01.
- **fn_demarrer_inscription** :
  - Les `exceptionsMetier` 22023 et 23505 sont lues avant `SupabaseErrorMapping`. 42501 donne une session expirée, PGRST202 une erreur de contrat.
  - La ligne rendue est relue en liste blanche et son propriétaire est vérifié, si bien qu'aucun succès n'est supposé.
  - Le corps `{error}` en HTTP 200 est impossible d'après la définition ; s'il arrivait, il serait traité comme une erreur de contrat.
  - Vérification prod : ON CONFLICT présent, 23505 présente, GRANT `authenticated` présent et absent pour `anon`, politique identique au dump.
- **Confirmation** : trois formats acceptés ; `recovery` refusé sans appel réseau ; l'échange n'est tenté qu'une fois par lien.
- **Modèles** :
  - Contrôle d'epoch à chaque étape ; une annulation n'est jamais une erreur.
  - Un seul envoi à la fois, aucun renvoi automatique.
  - Une réponse tardive pour une identité partie est ignorée ; l'état est relu quand l'epoch change.
- **Textes** : chacun a été recoupé avec `InscriptionRapide.tsx`, `ParcoursInscription.tsx`, `ConfirmationInscription.tsx`, `erreurs.ts` et `PageConnexion.tsx` l.334. La phrase de consentement est exacte, avec ses liens `/cgu` et `/confidentialite`. Les seuls autres libellés sont repris du lot 0. Aucun texte inventé.
- **Données sensibles** : aucun journal ; mot de passe effacé à la disparition de l'écran ; aucun littéral ressemblant à un secret.
- **Démo** : `DemoNoNetworkTests` reste respecté (Foundation et Combine uniquement).
- **Non-régression** : identifiants `access-blocked`, `logout-button` et `session-loading` intacts. `SessionController` et `MobileAccess` sont inchangés. Seuls INCONNU et PROFIL_INCOMPLET sont aiguillés vers l'onboarding. Aucune notification serveur ne pointe vers `/inscription/*`.
- **XCUITest** :
  - formats iPhone, iPad portrait et iPad paysage via `JoleneUITestCase` ;
  - attentes par condition (`require`), jamais par délai fixe ;
  - défilement (`scrollTo`) avant chaque tap.

#### Mineurs (détail dans `mineurs`)
| # | Constat |
|---|---|
| m1 | « J’ai confirmé » et « Se connecter et continuer » passent par `SessionStore.signIn` : un email non confirmé donne un message trompeur, et l'intention du formulaire est perdue. L'écart est consigné ; à corriger ou à faire valider. |
| m2 | `inscription` n'est pas remis à nil quand la session quitte `.signedOut` autrement que par `suivre`. |
| m3 | « Se connecter » sur un lien refusé ferme seulement la feuille. |
| m4 | Double appui sur le chemin `.connexion` : deux `signIn`. |
| m5 | `onChange` peut lancer un second chargement en vol, donc un second `fn_demarrer_inscription` (idempotent). |
| m6 | `XCTSkip` dans la garde verbatim. |
| m7 | Erreurs de champ non annoncées à VoiceOver. |
| m8 | `Issue.connexion` affiche le mot de passe dans sa description. |
| m9 | 22023 affichée mot pour mot alors que le web affiche le message générique ; écart non consigné. |
| m10 | Délai dépassé sur `confirmer` traité comme un refus sans relecture de la session. |

#### Conditions de merge (hors code)
1. **Préalable captcha.** `PORTE_LOT0.md` 3.1 (STAGING) et 3.2 (prod, faite à la main par Gabrielle) doivent être mesurées et consignées. Le blueprint en fait un préalable de T7. En cas de refus captcha, D25 s'applique avant le merge : « Créer un compte » devient un renvoi web.
2. **B9 et HARD STOP n°4.** Il faut le go explicite de Gabrielle sur le consentement transmis par `p_cgu`, sur la phrase de consentement et ses deux liens, et sur le choix du message générique en cas de refus captcha.
3. **CI trois formats.** La CI doit être verte, xcresult relu : `DemoInscriptionTests` (5 tests × 3 formats), 0 échec, `skipped = 0`. Ces tests n'ont jamais tourné. La recette frontend sur appareil reste à faire.
4. **Dépendance L1-T10 / T3b.** Les liens `/inscription/*` restent inertes à l'exécution tant que le coordinateur de liens n'est pas là. L'XCUITest « lien démo → onboarding » arrivera avec lui. Livraison partielle consignée.

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-09, vague 3)

- `git merge --no-ff origin/lot3/l3-t7-v2` (`c7d4eef0`) → `1f38ef92`, après T3b. Conflits résolus en gardant les deux
  côtés : `AppContainer.demoGateways` (signature `arguments:` de T7, surcharges DEBUG de T3b, T6 et T9),
  `CentreNotifications.swift` (documentation de `.aucune`), `CentreNotificationsTests.sansCibleDansLEspace` (connexion
  de T3b, confirmation et pages d'inscription de T7 ; le reset, renvoi web depuis T3b, n'y est plus),
  `DECISIONS_LOT3.md` (« En attente de Gabrielle » : note captcha de T7 et signalement du reset de T3b),
  `project.pbxproj` (régénéré par `xcodegen generate`).
- **Condition 4 levée par l'intégration** (correctif `db90d362`, `DECISIONS_LOT3.md`, section « Intégration de T3b, T7
  et T11 ») : confirmation et pages `soignant` / `reprendre` présentées hors de l'espace par le coordinateur de T3b
  (`AiguillageLiens.Action.inscription` → `BoiteLiensInscription` → `RootView`), ligne `.confirmerInscription`
  rétablie à `true` ; XCUITest « lien démo → onboarding »
  (`DemoLiensLot3Tests.testLienDeConfirmationOuvreLAiguillageDOnboarding`) et lien `/inscription/soignant?profession=IDE`
  (`testLienInscriptionSoignantOuvreLeCompteRapideProfessionPreRemplie`) ajoutés. Migration (règle 8) :
  `DemoInscriptionTests.testRefusCaptchaAfficheLeMessageGeneriqueEtLeRenvoiWeb` (le présentateur existe : renvoi D25
  présent, page `/inscription/soignant` ouverte sur le double démo).
- Revue n°2 de T3b, m4, pour T7 : `SessionStore.ouvrirIdentiteInscription()` (navigateur intégré vidé avant la
  relecture d'une identité ouverte par `signUp` avec session ou par le lien de confirmation).
- **Mineur m2 réduit** : un lien d'inscription reçu pendant la restauration n'est plus écarté (il attend l'issue de la
  session) ; la remise à nil de `inscription` hors `suivre` reste ouverte. Les autres mineurs (m1, m3 à m10) restent
  ouverts pour l'auteur ; m6 suit le motif des autres gardes verbatim de la base (`XCTSkip` seulement si le fichier
  web est absent ; aucun test ignoré dans les runs locaux ni en CI).
- **Toujours requis avant tout merge sur `main`** : conditions 1 et 2 (préalable captcha `PORTE_LOT0.md` 3.1 / 3.2, go
  B9 et HARD STOP de Gabrielle) et la recette sur appareil. Condition 3 : section « Intégration de T3b, T7 et T11
  (vague 3) » ci-dessous.

## L3-T11

### Revue fraîche B8 — L3-T11 (n°2)

**Verdict : CLÔTURABLE.** Aucun bloquant, aucun majeur, 4 mineurs.

**Condition de merge (rappel de l'auteur, à respecter)** : `ios-swift-ci.yml` vert sur les trois formats, avec relecture du xcresult. Suites concernées : `DemoCompteLot3Tests`, ainsi que `DemoCompteTests`, `DemoPushTests`, `DemoPreferencesTests` et `DemoProfilTests`, dont la liste du hub s'est allongée. Exigence : skipped = 0. Les XCUITest n'ont jamais été exécutés : le niveau 2 n'est pas prouvé.

#### Périmètre relu
- Diff complet `origin/feat/ios-lot3...origin/lot3/l3-t11-v2` : 5 commits, 41 fichiers, environ 4 700 lignes.
- Sources web citées, lues sur la branche : `ChangementMotDePasse.tsx` l.26-110, `SectionConfidentialite.tsx` l.30-78, `MonCompteSoignant.tsx` l.36-60, l.108-140, l.170-215, `erreurs.ts` l.183-198 et l.418-532.
- Base relue : `SessionStore`, `SessionController`, `bounded`, `MainTabView`, `RootView` (`.id(epoch)`), `SegmentedChoice`, `PasswordCriteriaList`, `JoleneTextField`, `UITestSupport`, `DemoNoNetworkTests`, `NetworkSentinel`.
- supabase-swift 2.55.5 vérifié dans le cache SPM : `RetryRequestInterceptor` rejoue les POST et les PUT ; aucun logger n'est configuré, donc aucun mot de passe n'apparaît dans les journaux du SDK.
- MCP Supabase, lecture seule :
  - `pg_get_functiondef(fn_rgpd_exporter_rate_limited)` est identique au contrat : « Non authentifié », puis 30 exports par heure, puis l'apostrophe réelle.
  - `has_function_privilege('authenticated', …, 'EXECUTE')` vaut true.
  - La fuite de `notations_recues` est confirmée sur la définition live : filtre `masque = false` sans `publie_le IS NOT NULL`.

#### Corrections de la revue n°1 : traitées
- **M1** : une seule fin, par `completionWithItemsHandler` ; la `.sheet` est retirée ; présentation par UIKit, en popover centré sur iPad. La logique du modèle est saine : fin idempotente, fin tardive sans effet, fermeture forcée en fin de session. Il n'y a pas de cycle de rétention : contrôleur → handler → feuille, et la feuille ne tient le contrôleur qu'en `weak`.
- **m1** :
  - `same_password` avec un nouveau distinct de l'ancien vérifié (octets UTF-8, 72 premiers) donne `.modifie`. Le raisonnement est juste : GoTrue ne répond `same_password` que si le nouveau correspond au hachage courant, alors que l'ancien vient d'y correspondre.
  - Un 5xx ou un 408 sur le PUT donne une issue inconnue ; un 5xx sur la vérification reste le refus générique du web.
  - Les tests épinglent le rejeu du SDK (2 envois, corps identique).
- **m2** : la garde d'identité est consultée une fois, entre `signIn` et `update`. `signOut(scope: .local)` ne part que si le jeton de la vérification est encore celui du SDK. La course résiduelle est consignée.
- **m3, m4, m5, m7, m8** : traités. Points vérifiés :
  - la feuille n'est présentée que hub à l'écran ;
  - le CSV est doublé scalaire par scalaire et les clés sont comparées octet pour octet ;
  - les refus serveur sont localisés dans le corps de la fonction ;
  - « Réglages » n'a qu'une source ;
  - la purge a lieu au lancement, à la création du hub et en fin de session.
- La suppression de `PreferencesTextes.sectionHub` est sans conflit : `lot3/l3-t3b-v2` et `lot3/l3-t7-v2` le citent, mais sans toucher ces fichiers.
- **m6, m9** : consignés dans DECISIONS_LOT3.md. Les écarts au blueprint v2 restent à acter par l'intégrateur :
  - pas d'entrée `.notifications` ;
  - pas d'entrées Paiements ni Coordonnées bancaires ;
  - « Aide & légal » masqué sans L1-T10 ;
  - bloc du lot 0 en tête du hub.

#### Points contrôlés sans défaut
- **Concurrence et identité** :
  - chaque réponse est relue contre l'epoch ; l'état de session est publié après l'avancée de l'epoch, donc `verifierIdentite` voit bien le changement ;
  - `bounded` annule le travail perdant ;
  - double appui bloqué (`enCours`, `peutExporter`) ;
  - aucune réponse tardive publiée pour une identité partie ;
  - `.session(même id)` émis par `signIn` et `update` n'avance pas l'epoch (test présent).
- **Décodage** :
  - `{error}` « vrai » en HTTP 200 (ToBoolean du JavaScript) donne un refus verbatim et aucun fichier ;
  - « Non authentifié » donne une session expirée ;
  - un corps non objet est un refus de contrat ;
  - les erreurs PostgREST et de transport passent par `SupabaseErrorMapping` avant l'analyse du corps ;
  - le corps est lu en `Data`, octet pour octet.
- **JSONOrdonne et nombres** : l'ordre `OrdinaryOwnPropertyKeys`, la règle des doublons, l'analyse stricte, `QuoteJSONString` et `Number::toString` (seuils 1e21 et 1e-7, -0) sont exacts. Les attendus viennent du code web exécuté sous Node.
- **Fichier** :
  - écrit avec `NSFileProtectionComplete` et `withoutOverwriting` ;
  - dossier propre à chaque export ;
  - suppression limitée à la racine et au préfixe ;
  - nom de fichier à la date UTC, comme `toISOString`.
- **Parité mot de passe** :
  - `calculerForce` porté avec les unités UTF-16 et les plages ASCII ;
  - égalité `===` sans normalisation ;
  - `invalid_credentials` donne « Ancien mot de passe incorrect. » ;
  - table `traductions` puis repli `weak_password`, conformes à `extraireMessageErreur` ;
  - aucune branche `CODES_CONNUS` atteignable (codes en majuscules) ;
  - audit best-effort après l'annonce.
- **Thème** : jetons de couleur dynamiques, donc lisibles en mode sombre. Mémoire vive en démo, sans pollution d'un test à l'autre ; UserDefaults par appareil ailleurs, hors purge de compte.
- **HARD STOP n°4** :
  - aucun texte juridique nouveau ni reformulé ;
  - textes RGPD de l'export en tutoiement verbatim ;
  - textes natifs non juridiques listés pour Gabrielle : réauthentification, « non confirmé », Thème, Système, Clair, Sombre.
- **Données sensibles et secrets** :
  - aucun mot de passe, aucun contenu d'export et aucun jeton dans les journaux ou les messages ;
  - les doubles de test ne comptent que des longueurs ;
  - aucun littéral ressemblant à un secret : les mots de passe de test sont assemblés par `joined()` ou suivent un motif déjà présent dans la base (`motdepasse-test`).
- **Régressions** :
  - aucun identifiant du lot 0, de T6, de T8 ou de T9 déplacé ;
  - `DemoNoNetworkTests` reste satisfait (lecture de fixture par URL de fichier) ;
  - la sentinelle est relue en fin de chaque XCUITest ;
  - `openDeletion` (6 glissements au plus) et `scrollTo` (20 au plus) sont suffisants pour la liste allongée, sous réserve de la CI ;
  - `MainTabView` et les fichiers de T3 ne sont pas modifiés.
- **XCUITest** :
  - aucune attente à délai fixe ;
  - même code pour les trois formats ;
  - iPad couvert : popover fermé par `PopoverDismissRegion` ;
  - contrôles système en anglais ou en français.

#### Mineurs
Non bloquants, à traiter en suivi ou avant le merge.
- **m1** : `assumeIsolated` dans le handler de fin de la feuille de partage plante si l'appel arrive hors du fil principal. Passer par un saut gardé vers le fil principal (CompteSections.swift l.154).
- **m2** : un refus de présentation de la feuille laisse les boutons d'export inactifs pour tout l'epoch, sans aucune fin (CompteSections.swift l.146-166 et l.189).
- **m3** : le retrait de `MotDePasseScreen` ne dépend que du `deinit` d'un `@StateObject`, dont SwiftUI ne garantit pas le moment (cible iOS 16). Ajouter l'`onAppear` du hub comme signal de retrait définitif.
- **m4** : après une demande terminée écran dépilé et en erreur, les mots de passe saisis restent dans le modèle du hub et réapparaissent à la réouverture. Les vider en gardant seulement l'issue.

#### Hors périmètre, à suivre
- Fuite `notations_recues` (double-aveugle D8) : confirmée en live. Elle passe par le fichier exporté, sur le web comme en natif. C'est un arbitrage juridique pour Gabrielle (droit d'accès RGPD contre double-aveugle) : déjà inscrit dans « En attente de Gabrielle », à trancher avant le lancement national.
- B9 : non concerné (D18).

### Intégration sur `feat/ios-lot3` (intégrateur, 2026-11-09, vague 3)

- `git merge --no-ff origin/lot3/l3-t11-v2` (`62fbe95d`) → `5299c708`, après T3b et T7. Conflits résolus en gardant les
  deux côtés : `AppContainer` (`liensInscription` de T7 et `theme` de T11 ; coordinateur de T3b, puis thème et purge
  des résidus d'export ; `demoGateways(arguments:…)` avec la surcharge `JOLENE_FORCE_EXPORT_ECHEC`), `JoleneApp`
  (`PointDEntreeLiens` puis `ThemeRacine`, qui règle aussi le style des fenêtres, donc des feuilles de la racine),
  `DemoWorldTests.portsEnAttenteLot3` (`inscription`, `motDePasse` et `exportRGPD` câblés),
  `check-rpc-contracts-lot3.node.mjs` (RPC consommées de T7 et T11), `project.pbxproj` (régénéré).
- Correctif `db90d362` (`DECISIONS_LOT3.md`, section « Intégration de T3b, T7 et T11 ») : `?tab=confidentialite` → hub
  (garde de T3b rouge à la fusion) ; « Aide & légal » monté avec le présentateur de T3b, `DemoCompteLot3Tests` migré
  (règle 8 : `testAideEtLegalOuvreLesPagesPubliquesParLeRenvoiWeb`, quatre pages sur le double démo) ; écarts m9 au
  blueprint actés.
- Mineurs m1 à m4 ouverts (suivi de l'auteur). Recette CI : section suivante.

## L3-T8

### Consignes de l'auteur pour l'intégration (branche `lot3/l3-t8-v2`, 09/11/2026)

- **Base** : `origin/feat/ios-lot3` (`01473089`). Détail, écarts et décisions déléguées T8-J1 à T8-J5 :
  `DECISIONS_LOT3.md`, sections « T8 » et « Décisions déléguées du 8 novembre 2026 ».
- **Fichiers partagés (ajouts localisés)** : `DemoWorld.swift` (commentaire de `câblerLot3`), `AppContainer.swift`
  (surcharge DEBUG de l'inscription démo : refus et `JOLENE_DEMO_BROUILLON`), `DestinationLien.swift` (ligne
  `.completer`), `CentreNotifications.swift` et `DeepLinkIntent.swift` (commentaires), `Lot3Ports.swift` (documentation de
  `completionLivree`), `export-demo-fixtures.mjs` (`demo-types-exercice.json`), `check-rpc-contracts.mjs` et
  `check-rpc-contracts-lot3.node.mjs` (deux RPC `consommee`), `rpc-contracts.json` (`--update`), `CONTRATS_RPC_SOIGNANT.md`,
  `PARITE_SOIGNANT.md`, `RECETTE_DEVICE_LOT3.md`, `DECISIONS_LOT3.md`, `ios-swift-ci.yml` (éclat « lot3-inscription »,
  job à 170 min), `project.pbxproj` (`xcodegen generate`). `RootView.swift` et `OnboardingRootView.swift` : propriétaire
  T8 dans cette vague.
- **Tests changés parce que faux pour la base T8 (jamais affaiblis)** : `DestinationLienTests` (ligne `.completer` à
  `true`, cas déplacé vers les routes natives), `DeepLinkIntentTests` (complétion présentée hors de l'espace, liste nommée
  inchangée), `CentreNotificationsTests` (exclusion nommée `inscriptionCompleter`, cible `.aucune`),
  `InscriptionModelsTests` (la boîte consomme `/inscription/completer`), `DemoInscriptionGatewayTests` et
  `SupabaseInscriptionGatewayTests` (verrou « livré par la tranche T8 » remplacé par les tests de la complétion),
  `ProfilEditionModelTests` (référentiel démo servi), `InscriptionVerbatimTests` (52 annotations : + 8 messages serveur
  de la démo), XCUITest `DemoInscriptionTests`, `DemoLiensLot3Tests` (`onboarding-completion` → `completion-screen`,
  règle 8) et `DemoProfilTests` (modes autorisés au lieu du référentiel non câblé).
- **Point de fusion avec le lot 2** : la garde `check-textes-juridiques-ios.mjs` (L2-TL, `feat/ios-lot2`) n'est pas sur la
  base du lot 3 ; les textes T8 sont gardés localement (`CompletionVerbatimTests`, annotations `// source:`). À la fusion
  des lots, rattacher `CompletionTextes` (et `InscriptionTextes`) à la garde ou l'étendre, sans reformuler. CI : garder
  les éclats des deux lots et unir les `-skip-testing` de l'éclat socle (`DemoCompletionInscriptionTests` compris).
- **Conditions de merge** : go B9 de Gabrielle (D18) ; CI trois formats verte, `DemoCompletionInscriptionTests` (6 × 3)
  jamais lancé localement ; recette appareil (`RECETTE_DEVICE_LOT3.md`, section 3) ; preuve STAGING au dispatch de T16.

### Corrections de la revue fraîche B8 n°1 (auteur, branche `lot3/l3-t8-v2`, 09/11/2026)

- **Traité** : B1 (brouillon étudiant verrouillé, option a : complétion web seule, aucun texte nouveau, verrou aussi sur
  le brouillon relu par le serveur), M1 (5xx, 2xx illisible et 409 d'un profil possible = issue inconnue, rôle relu ;
  relecture au retour du renvoi web), m1, m2, m4, m5, m6, m7, m8 ; **m3 consigné** (mission choisie pendant
  l'exploration web non rouverte après la complétion). Détail, sources et tests : `DECISIONS_LOT3.md`, section « T8 —
  corrections de la revue fraîche B8 » ; T8-J2 corrigée, T8-J5 complétée.
- **Fichiers partagés touchés en plus** : `SessionController.swift` (accesseur en lecture seule `epoch(identite:)`),
  `PresentationsRacine.swift` (compteur `fermetures`), `PresentateurRenvoiWeb.swift` (clé d'environnement
  `fermeturesRenvoiWeb`), `DeepLinkCoordinator.swift` (une ligne d'injection), `Lot3Results.swift`
  (`FormulaireInscription.estSalarieEtablissement` / `estEtudiant`, `ResultatFinalisation.indeterminee` /
  `.parcoursEtudiant`), `PARITE_SOIGNANT.md`, `RECETTE_DEVICE_LOT3.md`.
- **Conditions de merge inchangées** : go B9 ; `DemoCompletionInscriptionTests` passe à 8 XCUITest × 3 formats (éclat
  « lot3-inscription »), compilés, jamais lancés localement — run CI vert préalable au merge.

### Revue fraîche B8 — L3-T8 (n°2)

**Verdict : CLÔTURABLE.** Aucun bloquant, aucun majeur, six mineurs.

Le merge reste soumis à quatre conditions :
- un run CI vert de l'éclat « lot3-inscription » sur les trois formats (les 8 XCUITest n'ont jamais tourné) ;
- le go B9 de Gabrielle ;
- la preuve STAGING au dispatch de T16 ;
- la recette sur appareil.

#### Ce que j'ai relu
- Le diff complet `origin/feat/ios-lot3...origin/lot3/l3-t8-v2` : 4 commits, 51 fichiers, +3689/−168, base `01473089`.
- Les sources web : `InscriptionSoignant.tsx`, `inscriptionProgressive.ts`, `ChoixModesExercice.tsx`, `DeclarationEtudiant.tsx`, `useTypesExerciceAutorises.ts`, `preferencesModesExercice.ts`, `constantes.ts`.
- Côté serveur : `register-soignant/index.ts`, ainsi que `fn_enregistrer_parcours_inscription`, `fn_types_exercice_autorises`, `fn_get_my_role`, `dec_verifier_type_exercice_profession` et `dec_verifier_profession_etudiant` dans `public.sql`, et le seed `20260714084802`.
- Le blueprint v2 (§3 T8).
- Lecture seule : aucun build, aucun test, aucun appel MCP.

#### Vérifié sans constat
- **B1 (brouillon étudiant).**
  - `estEtudiant` est lu en booléen seulement, comme `restaurerFormulaire`.
  - Il y a deux verrous : à l'ouverture (`parcoursEtudiant` masque le formulaire et les deux boutons d'envoi) et dans `finaliser` des deux gateways, sur le brouillon relu par le serveur. Avec ce second verrou, `register-soignant` n'est jamais appelée. Sans lui, elle écrirait `est_etudiant = false` (l.309).
  - Le natif n'écrit jamais `estEtudiant` ni `scolarite*` : les listes `clesBrouillon` et `clesFinalisation` sont testées.
  - Aucun texte nouveau.
- **M1 (issues inconnues).**
  - `issueIndeterminee` couvre tout statut ≥ 500, tout 2xx illisible et les 409 ALREADY, IN_PROGRESS et USER_ALREADY. J'ai vérifié chaque cas contre index.ts (l.205-212, l.329-332, l.404-407).
  - `fn_get_my_role` ne rend SOIGNANT qu'avec une ligne `soignants` dont `supprime_le` est nul : la relecture est donc saine.
  - Le RLS soignant repose sur `auth.uid()` et non sur `app_metadata` : ouvrir l'espace après un 409 sans `refreshSession` est sans risque.
  - Un 401 est une session expirée, et le 503 FINALIZATION_PENDING donne une déconnexion locale avec le message affiché à la connexion.
  - Une erreur de contrat ou un dépassement de délai (`bounded` lève `.network`, jamais une annulation) mène à une relecture, jamais à un renvoi.
- **Concurrence.**
  - Un seul envoi à la fois : `enCours`, `enregistrementEnCours` et `relectureEnCours` sont posés avant la première suspension.
  - L'epoch n'est capturé que pour l'identité du parcours (`epoch(identite:)`, comparaison sans casse), et une réponse arrivée pour une identité partie est ignorée.
  - Les générations de `verifierModes` sont gérées. m2 est corrigé : une lecture annulée revient à `.inactif`.
  - `refreshSession` pour le même utilisateur ne fait pas avancer l'epoch.
  - `.id(userId|modifieLe)` recrée le modèle à chaque relecture du parcours.
- **Parité web.**
  - Téléphone (l.228), majorité 18 × 365,25 j (l.214-220), borne du sélecteur calculée en UTC, comme le contrôle `UNDERAGE` du runtime.
  - Liste des informations manquantes dans l'ordre l.355, RPPS par profession (l.221-225), phrase du type unique (l.68).
  - Retrait du libéral (l.191-199), conforme à T8-J1 ; ChoixModes l.15-16 et l.29.
  - `rayon` transmis seulement s'il vient du brouillon.
- **Textes verbatim.** J'ai relu par sondage les 46 annotations : le fichier et la ligne sont exacts. Les messages serveur de la démo sont exacts (l.208, 237, 241, 252, 266, 270, 328, 367 ; public.sql l.32505).
- **Décisions déléguées T8-J1 à T8-J5.** Les sources primaires sont exactes et vérifiables : ChoixModes l.12, 20-27, 43 ; DeclarationEtudiant l.105 ; ListeCandidatures l.287 ; public.sql l.4518 et l.32487 ; constantes l.55 et l.61 ; explorationInscription l.32 ; en-tête du seed. Chaque décision porte la ligne de délégation du 08/11/2026.
- **Liens, contrats et CI.**
  - `DestinationLien` : `.completer` vaut `true`.
  - L'exclusion nommée `inscriptionCompleter` est cohérente, et les identifiants (`onboarding-completion` → `completion-screen`) sont migrés partout.
  - `rpc-contracts.json`, la garde et le test lot 3 sont alignés.
  - Le fixture démo vient du seed (17 professions), et le test croise web = enum DB = natif = référentiel.
  - L'éclat CI est bien isolé (skip dans le socle, résumé à cinq éclats, plafond de 170 min, même marge qu'avant).
- **Sécurité.**
  - Aucun journal, `print`, `sleep`, ni littéral qui ressemble à un secret.
  - Le Bearer vient de `auth.session`.
  - Les données d'identité ne sont jamais journalisées.
  - Les surcharges démo restent en DEBUG.
- **Tests.**
  - Les tests modifiés épinglaient le défaut relevé à la revue n°1 ; aucun n'est affaibli.
  - Les doubles du niveau 1 discriminent bien les cas : rôle INCONNU ou SOIGNANT, profil créé avant l'erreur.
  - Les XCUITest attendent sur des conditions (pas de délai fixe), défilent jusqu'aux contrôles et tournent sur les trois formats.

#### Mineurs
1. **Retour du renvoi web sans relire le parcours** (`CompletionProfilScreen.swift:87-97`), hors brouillon étudiant. Un brouillon enregistré sur le web pendant la visite peut être écrasé par la saisie native périmée (fusion `donnees || p_donnees`) avant que le verrou serveur ne bascule l'écran. Correction : relecture silencieuse, et remontage seulement si `modifie_le` a changé.
2. **Rôle démo toujours SOIGNANT** (`DemoWorld.swift:119-125`). En démo, la relecture au retour passe par `ouvrirIdentiteInscription()` alors que la production prend la branche `.aucun`. Le XCUITest étudiant (`DemoCompletionInscriptionTests.swift:111-123`) ne prouve donc pas la relecture. Correction : rôle INCONNU pour `demo-nouveau-soignant` jusqu'à la bascule, et assertion d'un effet observable.
3. **Recette étudiant incohérente** (`RECETTE_DEVICE_LOT3.md:75`). La complétion se fait sur jolene.app (production, URL en dur) mais la preuve est demandée en SQL STAGING. Correction : préciser l'environnement.
4. **Compteurs périmés** : `DECISIONS_LOT3.md:995` et `:1002` (6 XCUITest, 52 annotations), `REVUES_LOT3.md:1641` (6 × 3). Les bons chiffres sont 8 et 53.
5. **Force de T8-J4 mal classée** (`DECISIONS_LOT3.md:1145`). Elle n'est dans aucune des trois catégories ; correction : « choix de conformité Jolene ».
6. **Garde verbatim qui se tait** (`CompletionVerbatimTests.swift:21`). Elle fait `XCTSkip` si une source est déplacée ; correction : `XCTFail`.

#### Hors périmètre, notés
- m3 (la mission choisie pendant l'exploration web n'est pas rouverte après la complétion) est consigné pour le lot 4.
- La garde `check-textes-juridiques-ios` reste à rattacher à la fusion des lots 2 et 3.

## L3-T10

### Revue fraîche B8 — L3-T10 (n°2)

**Verdict : CLOTURABLE.** Aucun bloquant, aucun majeur, 9 mineurs et 1 rappel.

**Périmètre relu :** tout le diff `origin/feat/ios-lot3...origin/lot3/l3-t10-v2` (6 commits jusqu'à `8ab5b69c`, 50 fichiers), à savoir :
- JoleneCore : sources, tests et ressources ;
- JoleneSupabase ;
- cible app et XCUITest ;
- CI et docs.

J'ai aussi relu le blueprint v2 §3 T10 et `LOTS_2_5_DECISIONS.md`. Aucune écriture, aucun build, MCP Supabase en lecture seule.

#### Vérifications faites

##### Photo de profil
- **Corrections de la revue n°1.**
  - **M1 corrigé.** `SelectionPhotoAvatar` distingue l'annulation de la lecture impossible. Côté photothèque, un fournisseur présent avec des données nil ou une erreur donne `.illisible` ; côté appareil photo, un `jpegData` nil aussi. Le message affiché est verbatim `documentUpload.ts` l.174. Les tests unitaires couvrent l'epoch, et le XCUITest les trois formats.
  - **m4 à m13** : corrections constatées dans le code ou la doc.
- **Enchaînement de l'envoi.**
  - Reçu durable : prepared → started → stored, puis refused ou not_sent, écrit et relu avant toute requête.
  - Une réponse 4xx du stockage est un refus certain : aucune URL signée, aucun `p_avatar_url`.
  - Le succès n'est annoncé que si `avatar_url` relue est l'URL envoyée.
  - Jamais de second dépôt ni de RPC rejouée. Le registre protège les essais encore en cours et empêche deux réconciliations simultanées.
  - Le magasin en panne reste fail-closed. Un reçu illisible n'est retiré qu'à la réconciliation d'ouverture.
  - L'espion des phases (m9) fait échouer les tests si une phase terminale n'est pas journalisée avant l'effacement.
- **Conversion.** HEIC vers JPEG 256 px par vignette ImageIO, orientation EXIF appliquée, aucune métadonnée recopiée, fond blanc sous la transparence. Le HEIC démo ne porte aucun EXIF ; la fixture de test porte un GPS fictif rond (45 N, 4 E).
- **Concurrence et identité.** Swift 6 : MainActor et Sendable cohérents. L'epoch est vérifié avant chaque publication, y compris pendant l'envoi et pendant la réconciliation. Rien n'est journalisé : description du reçu masquée, octets et position jamais affichés dans un message.
- **Session de lecture de l'image** : éphémère, sans cache HTTP ni cookie ni identifiant mémorisé.

##### Position
- `p_adresse_lat` / `p_adresse_lng` partent toujours en paire, jamais pour effacer. La garde « 29 paramètres » reste verte et aucun test T9 n'est affaibli.
- La localisation et l'enregistrement se verrouillent mutuellement, dans le modèle et pas seulement sur les boutons.
- Dans `LocalisationProfilProvisoire`, chaque continuation est reprise une seule fois et toutes les attentes sont bornées (autorisation 60 s, position 15 s). L'écran ne peut donc pas rester bloqué avec « Enregistrer » inactif.

##### Contrat serveur (lecture seule en production)
- Paramètres `p_adresse_lat` / `p_adresse_lng` de type `numeric`, colonnes `numeric`.
- `COALESCE` confirmé sur la position et sur `avatar_url`.
- **Aucun des 23 triggers de `soignants` ne touche `adresse_lat` ni `avatar_url`.** Le serveur n'annule donc ni la position ni la photo en silence.
- Migration `20260713222000` : l.1342 (types autorisés, dont `image/jpeg`) et l.1395-1412 (politiques Storage) sont exactes.

##### Textes et sources web
- Lignes web vérifiées sur le dépôt :
  - `AvatarUpload.tsx` l.119-171, l.179, l.209 ;
  - `SectionProfilPrincipal.tsx` l.625-643 et l.859-877 ;
  - `geocodage.ts` l.16-34 ;
  - `ProfilSoignant.tsx` l.318-326.
- Vouvoiements non juridiques conformes. Aucun texte juridique nouveau. Textes sans équivalent web listés : « Choisir dans la photothèque », « Prendre une photo ».

##### Décision juridique déléguée (géocodage)
- Sources primaires exactes : RGPD art. 4 points 1 et 9, art. 13 §1 e).
- Références du dépôt exactes, sauf une citation (m5) : §3.2 l.92-108, tbody l.97-107, ligne APNs l.106.
- La ligne « décision prise par Claude sur délégation explicite de Gabrielle du 08/11/2026 » est présente. Le flux est identique au web, sans blocage.

##### Démo, tests, CI, régressions
- Démo sans réseau, compteur de la sentinelle à 0 vérifié. Variantes DEBUG uniquement.
- XCUITest : 6 tests × 3 formats dans un éclat dédié, ajouté au résumé et à l'artefact, et exclu de l'éclat socle. Aucune attente par délai fixe.
- Aucune régression des identifiants T9, aucune route modifiée, aucun littéral ressemblant à un secret, rien hors périmètre.

#### Mineurs (détail dans `mineurs`)
1. **m1** — L'image de l'avatar n'est jamais chargée si `.task` est annulé pendant l'ouverture (changement d'onglet) : le garde `demarre` empêche toute reprise.
2. **m2** — Après un délai dépassé, la relecture « juste après l'erreur » rend presque toujours `.aucune`, car l'essai est encore réservé. C'est sûr, mais la doc est inexacte.
3. **m3** — La lecture photothèque/iCloud n'a ni borne ni annulation : le bouton peut rester bloqué.
4. **m4** — `jpegData(compressionQuality: 1)` de la prise de vue pleine résolution tourne sur le fil principal.
5. **m5** — La décision cite « localisation volontaire du profil » à la l.51 ; l'expression est à la l.65.
6. **m6** — La PR web B9 sur `PageConfidentialite.tsx` §3.2 n'est inscrite dans aucune porte.
7. **m7** — L'écart au blueprint v2 sur la localisation est acceptable car consigné et verrouillé. Il faut néanmoins faire de la recette appareil (CoreLocation sans test unitaire) une condition du merge.
8. **m8** — « En-tête Accept seul » est inexact : URLSession ajoute `User-Agent`, `Accept-Language` et `Accept-Encoding`.
9. **m9** — `UIImage(data:)` est recalculé à chaque rendu.
10. **Rappel** — `NSCameraUsageDescription` reste un prérequis bloquant de soumission (`PORTE_LOT3` 6.7).

#### Reste à faire hors revue
- **Recette appareil de Gabrielle** (`RECETTE_DEVICE_LOT3.md` §6) :
  - HEIC réel, photothèque et appareil photo ;
  - photo iCloud en mode Avion ;
  - appareil photo en plein écran sur iPad ;
  - autorisation de position accordée, refusée, en précision réduite ;
  - géocodage réel.
- **Run CI vert** des trois formats pour passer la ligne de parité à « natif ».

## Intégration de T3b, T7 et T11 (vague 3, 09/11/2026) — vérifications et recette CI

### Fusions et correctifs

- Base `origin/feat/ios-lot3` (`14fe31fa`), branche d'intégration `int-lot3-v3`, fusions `--no-ff` dans l'ordre :
  `origin/main` (`b2e75eb6`, #1120 et #1122, hors `ios-native/`) → `546c1036` ; `origin/fix/ios-tests-instables`
  (`be551b66`) → `575e7e48` ; `lot3/l3-t3b-v2` (`992d768b`) → `b668686a`, sans conflit ; `lot3/l3-t7-v2` (`c7d4eef0`)
  → `1f38ef92` ; `lot3/l3-t11-v2` (`62fbe95d`) → `5299c708`. Conflits et résolutions : sections L3-T7 et L3-T11
  ci-dessus.
- Correctifs d'intégration (tests d'abord ; détail dans `DECISIONS_LOT3.md`, section « Intégration de T3b, T7 et
  T11 ») :
  - `db90d362` : liens d'inscription présentés hors de l'espace (`AiguillageLiens.Action.inscription`), ligne
    `.confirmerInscription` rétablie, lien de lancement gardé jusqu'à l'issue de la session,
    `SessionStore.ouvrirIdentiteInscription()` (revue n°2 de T3b, m4), `?tab=confidentialite` → hub, « Aide & légal »
    monté ; XCUITest migrés (règle 8) et quatre liens universels ajoutés. Défauts révélés par les gardes à la fusion :
    `testToutLienHorsEspaceAppartientALaListeNommee`, `testToutEcranNatifLivreAUneCibleNativePresentable`,
    `testOngletConfidentialiteSuitLExportRGPDDuHub`, `InscriptionModelsTests.testLiensDInscriptionConsommesHorsDeLEspace`
    (défauts du code fusionné) ; `testRoutesSansEcranOuExternesSontDesRenvoisWebCanoniques` (cas devenus faux pour la
    base fusionnée, déplacés vers les tests des routes natives, jamais retirés).
  - `d37e03de` : CI UI en éclats ; `DemoCompteLot3Tests` : fermeture de la feuille de partage sur iPhone (défaut du
    test : geste sous la feuille ; assertion inchangée).
  - `beed5fb0` : `InscriptionPort.completionLivree` (défaut du code T7 × T9 : « Réessayer la vérification » sans
    effet dans l'édition du profil, `DemoProfilTests` rouge) ; éclat `lot3-push` séparé, job à 140 min.

### Vérifications locales (pointe `beed5fb0`, Xcode 16.4, Swift 6.1.2)

- `swift build --build-tests -Xswiftc -strict-concurrency=complete` puis `swift test` : **JoleneCore 810 tests,
  0 échec, 0 ignoré**, 0 avertissement (construction complète) ; **JoleneSupabase 309 tests, 0 échec**, 0
  avertissement hors `.build/checkouts/` (« CoreData: error: Failed to create NSXPCConnection » : bruit du bac à sable,
  sans échec). `.build` supprimé après chaque package.
- `xcodegen generate` : aucun diff après la régénération des fusions ; `xcodebuild build-for-testing` (Debug,
  `generic/platform=iOS Simulator`, `-derivedDataPath` dans le worktree, sans signature) : **TEST BUILD SUCCEEDED**,
  cibles de tests UI comprises, 0 avertissement de nos sources (seules les notes d'`appintentsmetadataprocessor`).
  DerivedData supprimé.
- Exporteurs sans diff : `export-golden-vectors.mjs` (4 306 vecteurs), `export-demo-fixtures.mjs`,
  `check-rpc-contracts.mjs --update` puis contrôle (41 RPC, aucune dérive ; `fn_demarrer_inscription` (T7) et
  `fn_rgpd_exporter_rate_limited` (T11) en `consommee`). `node --test` : `check-rpc-contracts.node.mjs` et
  `check-rpc-contracts-lot3.node.mjs` **60 tests**, `mobile-delivery-plan.node.mjs` **77 tests**,
  `allouer-capacite-sms-signature-staging.node.mjs` (apporté par `main`) **31 tests** : 0 échec, 0 ignoré. La garde
  `check-textes-juridiques-ios.mjs` (L2-TL) n'est pas sur la base du lot 3 : gardes verbatim locales
  (`InscriptionVerbatimTests`, `CompteVerbatimTests`, `ProfilVerbatimTests`) vertes.
- Aucun simulateur lancé localement.

### Recette d'interface (`ios-swift-ci.yml`, `workflow_dispatch` sur `feat/ios-lot3`)

- Run [42536888984](https://github.com/Gabpcd/JJJJJ/actions/runs/42536888984) (`db90d362`) : Cœur et Packages verts ;
  **UI iphone et ipad-portrait : étape unique de tests interrompue à 30 min** (ipad-portrait : 35 XCUITest sur 58
  exécutés, tous réussis) ; iphone : `DemoCompteLot3Tests.testExportJSONFeuilleFermeeSansPartageAucunSucces` rouge
  (feuille de partage iPhone jamais fermée par le geste du test). Run annulé avant la fin d'ipad-landscape (même
  délai attendu). Essai 1 : `d37e03de`.
- Run [42541548740](https://github.com/Gabpcd/JJJJJ/actions/runs/42541548740) (`d37e03de`, trois éclats) : iphone et
  ipad-portrait **934 réussis, 1 échoué** (`DemoProfilTests.testTypeDExerciceEnRenvoiEtModesSansReferentiel`, défaut du
  code T7 × T9) ; ipad-landscape : éclat push + centre + préférences + profil interrompu à 30 min. Essai 2 :
  `beed5fb0`.
- Run [42549855710](https://github.com/Gabpcd/JJJJJ/actions/runs/42549855710) (`beed5fb0`) : **vert, 5 jobs sur 5**.
  - Cœur — golden et contrats : succès. Packages — swift test macOS : succès (JoleneCore 810, JoleneSupabase 309).
  - **UI — iphone** : Passed, **935 réussis, 0 échoué, 0 ignoré** (socle 888, lot3-compte 23, lot3-push 15,
    lot3-notifications 9), 98 captures en portrait ; éclats 16,1 / 16,1 / 14,4 / 19,1 min.
  - **UI — ipad-portrait** : Passed, **935 réussis, 0 échoué, 0 ignoré**, 98 captures en portrait ; éclats 11,7 /
    12,7 / 9,3 / 11,7 min.
  - **UI — ipad-landscape** : Passed, **935 réussis, 0 échoué, 0 ignoré**, 98 captures en paysage ; éclats 13,9 /
    19,1 / 11,4 / 15,6 min.
  - Toutes les classes des éclats de lot ont démarré ; les XCUITest de T3b (`DemoLiensLot3Tests` 12), T7
    (`DemoInscriptionTests` 5), T11 (`DemoCompteLot3Tests` 6), T5/T6/T9 (`DemoPushTests` 15, `DemoNotificationsTests` 2,
    `DemoPreferencesTests` 2, `DemoProfilTests` 5) et des lots 0-1 ont tourné sur les trois formats : **condition « CI
    trois formats » des trois revues remplie** (xcresult relu par le résumé : 0 échec, `skipped = 0`,
    `passed = total`).

### Ce qui reste avant tout merge sur `main`

- **T7 (B9, HARD STOP n°4)** : go explicite de Gabrielle sur le consentement transmis par `p_cgu`, la phrase de
  consentement et ses deux liens (`/cgu`, `/confidentialite`), et le message générique d'un refus captcha ; préalable
  captcha `PORTE_LOT0.md` 3.1 (STAGING) et 3.2 (production, à la main) mesuré et consigné (D25 sinon).
- **Textes à faire relire par Gabrielle** (aucun nouveau texte apporté par l'intégration) : T7 — phrase de
  consentement et choix du message générique captcha ; T11 — « Ce changement exige une nouvelle vérification de votre
  identité. Utilisez « Mot de passe oublié ? » pour choisir un nouveau mot de passe. », « Le changement de votre mot de
  passe n'a pas pu être confirmé. Vérifiez votre connexion puis réessayez. », « Thème », « Système », « Clair »,
  « Sombre », textes RGPD de l'export en tutoiement ; T3b — refus du reset (décision 7 du lot 1, déjà décidé) et
  « Fermer » (repris).
- Recette sur appareil (`RECETTE_DEVICE_LOT3.md`) : liens universels réels, effacement du magasin
  `SFSafariViewController`, feuille de partage.
- Mineurs ouverts : T3b m1-m3 ; T7 m1, m3-m10 (m2 réduit) ; T11 m1-m4. Arbitrage `notations_recues` de l'export
  RGPD (« En attente de Gabrielle »).

## L3-T12

### Consignes de l'auteur pour l'intégration (branche `lot3/l3-t12-v2`, 09/11/2026)

Revenus en lecture, **B9** (paiements, escrow) : PR préparée, jamais mergée sans le go explicite de Gabrielle. Base
`origin/feat/ios-lot3` (`01473089`). Décisions, écarts et textes : `DECISIONS_LOT3.md`, section T12.

- **Fichiers partagés touchés (ajouts localisés)** : `Ports/Lot3Ports.swift` (`RevenusPort.totaux` rend
  `TotauxRevenus?`, stub aligné), `Models/Lot3Results.swift` (`MissionTerminee` : durée, taux, service, statut, nom
  d'établissement, dernière déclaration), `Demo/DemoWorld.swift` et `SupabaseGateways.swift` (une ligne chacun),
  `AppContainer.swift` (variante `JOLENE_FORCE_REVENUS_ECHEC`), `MainTabView.swift` (onglet Revenus, pile
  `cheminRevenus`, cas `.revenus` de `presenter`), `DemoWorldTests.portsEnAttenteLot3` (« revenus » retiré),
  `DestinationLienTests` (libellé seul), `check-rpc-contracts.mjs` + `rpc-contracts.json` + `CONTRATS_RPC_SOIGNANT.md`
  + `check-rpc-contracts-lot3.node.mjs` (deux RPC consommées), `export-demo-fixtures.mjs` (trois fixtures),
  `PARITE_SOIGNANT.md`, `ios-swift-ci.yml` (cinquième éclat).
- **Au conflit avec T13** (paiements déclarés, même onglet) : garder les deux côtés dans `MainTabView` ; T13 ajoute sa
  section dans `RevenusScreen` (au-dessus des paiements rapides, ordre du web l.384-386), rend
  `.revenus(section: .paiementsAConfirmer)` présentable et range `DemoPaiementsTests` dans l'éclat `lot3-revenus`.
- **Au conflit avec le lot 2** (`ios-swift-ci.yml`) : garder les éclats des deux lots, unir les `-skip-testing` du socle.
- **Vérifications de l'auteur** (Xcode 16.4 local) : `swift build --build-tests` puis `swift test` avec
  `-strict-concurrency=complete` : JoleneCore 858 tests, JoleneSupabase 323 tests, 0 échec, 0 ignoré, 0 avertissement ;
  `xcodegen generate` ; `xcodebuild build-for-testing` → `TEST BUILD SUCCEEDED`, 0 avertissement dans nos sources ;
  exporteurs golden et démo sans diff non voulu ; `check-rpc-contracts.mjs` à jour ; `node --test` des gardes RPC et du
  plan de livraison : 137 réussis. XCUITest `DemoRevenusTests` (7 tests, trois formats) compilés, **jamais lancés** :
  la preuve est la CI (éclat `lot3-revenus`, `xcresult` relu, `skipped = 0`).

### Corrections de la revue fraîche B8 n°1 (auteur, branche `lot3/l3-t12-v2`, 09/11/2026)

Détail et sources : `DECISIONS_LOT3.md`, section « T12 — corrections de la revue fraîche B8 ». Tests d'abord (commit
séparé), puis correction ; aucun test sauté, désactivé ni affaibli.

- **M1** (défaut du code ; test `("SALARIE", "ACTIF", true)` faux, corrigé) : totaux affichés seulement là où le web
  rend ses cartes — `LIBERAL`/`MIXTE` (l.178, l.300), hors compte de test (l.302, l.367), `stripe_connect_actif` vrai
  (`statut === 'COMPLET'`, l.367) ; lecture `soignants(type_exercice, est_compte_test)` ; résidus non juridiques
  consignés (écart 10). Lecture seule sur la production : `fn_soignant_stripe_connect_actif` live identique au dump,
  `est_compte_test` lisible par `authenticated`.
- **m1** péremption 60 s à l'apparition et au premier plan + jeton sur `presenter(.revenus)` ; **m2** audit en tâche non
  structurée (test rouge vérifié sur l'ancien code : spinner retenu, audit « annulé ») ; **m3** « Charger plus » masqué
  sur erreur, page en échec relue ; **m4** `require` avant lecture des cartes ; **m5** bouton « Voir mission … » dans
  la ligne (`revenus-mission-ouvrir-<id>`) ; **m6** `SuiviVersementsConnect` consigné (T14a) ; **m7** sources corrigées.
- **Tests existants adaptés (sans affaiblissement)** : trois tests de `RevenusModelTests` lisaient le journal d'audit
  aussitôt après `charger()`, ce que seule l'attente bloquante (le défaut m2) permettait ; ils attendent désormais
  l'issue de l'écriture (`auditEnCours`) avant la même assertion.
- **Fichiers partagés touchés** : `MainTabView.swift` (jeton `presentationsRevenus`, commentaire de pile corrigé),
  `Lot3Ports.swift` (commentaire), `export-demo-fixtures.mjs` + `demo-revenus.json` (`est_compte_test: false`),
  `CONTRATS_RPC_SOIGNANT.md`, `PARITE_SOIGNANT.md`.
- **Vérifications de l'auteur** (Xcode 16.4 local) : `swift build --build-tests` puis `swift test` avec
  `-strict-concurrency=complete` : JoleneCore 864 tests, JoleneSupabase 324 tests, 0 échec, 0 ignoré, 0 avertissement ;
  `xcodebuild build-for-testing` → `TEST BUILD SUCCEEDED`, 0 avertissement dans nos sources (aucun fichier ajouté ni
  retiré : pas de `xcodegen`) ; exporteurs démo et golden et `check-rpc-contracts.mjs --check` sans diff ; `node --test`
  des gardes RPC et du plan de livraison : 137 réussis. XCUITest `DemoRevenusTests` (7 tests, trois formats) compilés,
  **jamais lancés** : la preuve reste la CI (éclat `lot3-revenus`).

### Corrections de la revue fraîche B8 n°2 (auteur, branche `lot3/l3-t12-v2`, 09/11/2026)

Détail et sources : `DECISIONS_LOT3.md`, section « T12 — corrections de la revue fraîche B8 n°2 ». Tests d'abord
(commit séparé), puis correction ; aucun test sauté, désactivé ni affaibli. Aucun texte nouveau, aucune RPC, aucune
écriture serveur.

- **M1** (défaut du code ; XCUITest qui figeait l'impasse : test faux, remplacé) : option (a). Le paiement rapide en
  litige ouvre la page web canonique de la mission (`/soignant/missions/<id>`, destination exacte du `Link` web,
  `PaiementsEscrowAVenir.tsx` l.152-155) par le présentateur `.safari`, jamais le détail natif, qui ne porte pas le bloc
  litige (`DetailMissionSoignant.tsx` l.444-458, l.1241-1271). Page de la mission plutôt que `/soignant/litiges` :
  `fn_mes_paiements_escrow` ne donne pas `litige_id`, la liste n'ouvrirait pas le litige ciblé ; le serveur choisit sur
  la page le litige de cette mission et son état. Écart 12 et lignes `PARITE_SOIGNANT.md` ; bloc litige natif au lot 4.
- **m1** commentaire de `DestinationLien` corrigé ; **m2** (défaut du code, test rouge vérifié sur l'ancien code :
  quatre assertions) `PageMissionsTerminees.derniersPaiements` + `RevenusModel.appliquer` : toutes les lignes affichées
  suivent les déclarations de la dernière lecture ; **m3** (documentation) audit « une fois par session (epoch) »,
  écart 11, test d'épinglage.
- **Fichiers partagés touchés** : `Models/Lot3Results.swift` (`PageMissionsTerminees.derniersPaiements`, paramètre
  d'init requis : un constructeur de T13 devra le fournir), `Links/DestinationLien.swift` (commentaire), `MainTabView.swift`
  (commentaires de la pile `cheminRevenus`, gardée pour T13/T14), `PARITE_SOIGNANT.md` (ligne
  `/soignant/missions/:id` › litige ajoutée).
- **Vérifications de l'auteur** (Xcode 16.4 local) : `swift build --build-tests` (depuis un `.build` vide) puis
  `swift test` avec `-strict-concurrency=complete` : JoleneCore 868 tests, JoleneSupabase 324 tests, 0 échec, 0 ignoré,
  0 avertissement ; `xcodebuild build-for-testing` → `TEST BUILD SUCCEEDED`, 0 avertissement dans nos sources (aucun
  fichier ajouté ni retiré : pas de `xcodegen`) ; exporteurs golden et démo `--check` et `check-rpc-contracts.mjs`
  sans diff ; `node --test` des gardes RPC (base et lot 3) et du plan de livraison : 137 réussis. XCUITest
  `DemoRevenusTests` (7 tests, trois formats) compilés, **jamais lancés** : la preuve reste la CI (éclat
  `lot3-revenus`).

### Revue fraîche B8 — L3-T12 (n°3)

**Verdict : CLÔTURABLE.** Aucun bloquant ni majeur. Deux mineurs restent ouverts : une documentation périmée et des lectures en double possibles.

La branche reste **B9** (paiements et escrow). Le merge exige toujours le go explicite de Gabrielle et l'éclat CI `lot3-revenus` vert sur les trois formats. Les 7 tests `DemoRevenusTests` sont compilés mais n'ont jamais été lancés.

#### Ce que j'ai relu
- `git diff origin/feat/ios-lot3...origin/lot3/l3-t12-v2`, en entier : 36 fichiers, 7 commits jusqu'à `e2c54698`. La base `01473089` est bien le merge-base.
- Les sources web aux lignes citées, toutes vérifiées sur la branche :
  - `MesGains.tsx` : l.56-59, 72, 92-163, 243-244, 564-565, 663-667, 698-805, 837, 918, 937, 943 ;
  - `PageStripeConnect.tsx` : l.45-115, 178, 300, 302, 367, 387-418 ;
  - `PaiementsEscrowAVenir.tsx` : l.37-187 ;
  - `DetailMissionSoignant.tsx` : l.444-458, 1241-1271 ;
  - `NoteNetEstime.tsx` : l.13-16 ;
  - `pushNative.ts` : l.291-293.
- Le dump `public.sql` : l.42233 et 42396 (définitions), 42254, 42269-42297, 42460-42465 (réponse), 57303-57326 (`fn_soignant_stripe_connect_actif`), 68108 (`est_compte_test boolean NOT NULL`), 73209 (`paiements_escrow.mission_id` UNIQUE, donc pas de doublon d'identifiant dans les `ForEach`).
- **MCP Supabase, lecture seule** :
  - `prosrc` live de `fn_mes_paiements_escrow` et de `fn_soignant_stripe_connect_actif` : identiques au dump ;
  - EXECUTE `authenticated` = vrai et `anon` = faux pour les quatre RPC lues (dont `fn_etablissements_safe`) ;
  - droit SELECT `authenticated` vrai sur les colonnes lues de `soignants`, `missions`, `paiements_soignant` et `presences`.

#### Corrections des revues n°1 et n°2 : vérifiées
- **M1 n°1, visibilité des totaux.** Les totaux suivent les conditions d'affichage du web : `LIBERAL` ou `MIXTE` (l.178, l.300), hors compte de test (l.302, l.367), avec `stripe_connect_actif` vrai (substitut de `statut === 'COMPLET'`, l.367).
  - La RPC n'est pas appelée hors de ces cas.
  - Le test faux `SALARIE + statut_liberal ACTIF` est corrigé.
  - Le résidu, l'edge `stripe-connect-status`, est consigné en écart 10.
- **M1 n°2, litige.** Le `Link` web vers `/soignant/missions/${l.mission_id}` (l.153-154) est rendu par un renvoi `.safari` vers la page canonique de la mission.
  - Le bouton n'existe qu'avec le présentateur `.safari`.
  - L'identifiant est encodé comme un segment de chemin.
  - Aucun autre état n'est cliquable, comme sur le web (l.156).
  - Le test d'épinglage des sources rougit si le web change de destination.
  - Le choix de la page de la mission plutôt que `/soignant/litiges` est justifié : la RPC ne fournit pas `litige_id`.
- **m2 n°2, état des lignes.** `derniersPaiements` est réappliqué à toutes les lignes affichées à chaque lecture, comme `setPaiementsMap` (l.140-142). Le test reproduit l'exemple de la revue.
- **m3 n°2, audit.** L'audit est écrit une fois par epoch, ce qui correspond au plan v2 (« audit consultation une fois »). L'écart 11 est consigné. C'est une trace interne, sans règle exposée à l'utilisateur : aucune décision juridique n'était requise.
- **Corrections n°1 m1 à m7.** Péremption de 60 s, jeton, audit non bloquant qui survit à l'annulation, page jamais sautée, `require` avant lecture, vrai bouton « Voir mission … » : présents et testés.

#### Correction et robustesse
- **Décodage tolérant :**
  - nombres finis exigés (l.74-76) ;
  - `{error}` en HTTP 200 → « indisponible » pour les totaux, refus de contrat pour l'escrow ;
  - `numeric` accepté en texte ;
  - colonnes Rist ignorées (témoin 280 €, jamais 320 €) ;
  - la `select` reprend mot pour mot l.95 et l.102, avec test-garde.
- **Erreurs PostgREST :** elles passent toutes par `SupabaseErrorMapping`. `.unauthorized` et `.cancelled` sont relevés avant le repli. Un échec de `fn_etablissements_safe` laisse les noms absents, comme `enrichirEtablissements` du web.
- **Concurrence (Swift 6) :** modèle `@MainActor`. Compteurs de génération par section. Contrôle d'epoch après chaque `await`. L'annulation n'est jamais affichée comme une erreur. Une réponse tardive après déconnexion n'est pas publiée (test).
- **Régime et montants :** le régime vient du contrat de la mission (`type_contrat_applique ?? type_contrat_recherche`, l.56-59). Les notes de bas de page ne regardent que `type_contrat_applique` (l.243-244). `soignants.type_exercice` ne sert qu'à décider si la section des totaux existe, comme sur le web. Aucun montant n'est recalculé : les `honoraires_cents` sont seulement divisés par 100 (règle #11).
- **Parité des états :** vide, erreur, chargement et reprise suivent le web. Les écarts 1 à 12 sont consignés et non juridiques.
- **Textes :** les sept libellés escrow et les notes « net estimé » sont verbatim, tutoiement compris, et épinglés ligne par ligne. Les cinq textes adaptés sont listés pour relecture. Ni « garanti » ni « stationne ».
- **Routes et coordinateur :** aucune nouvelle route ni cible. `revenus(.apercu)` était déjà livrée. Les sections `factures`, `bulletins` et `avances` restent des renvois web. Pile `cheminRevenus` et jeton dans `presenter(.revenus)`.
- **Données sensibles et secrets :** rien n'est journalisé, aucun littéral ne ressemble à un secret, aucun fichier hors périmètre.
- **Régressions :** identifiants migrés (`placeholder-revenus` → `revenus-screen`). `DemoWorldTests.portsEnAttenteLot3` est mis à jour. Le monde démo n'utilise que des fixtures et `DemoAuditGateway`, donc aucun réseau.
- **XCUITests :**
  - 7 tests, trois formats via la matrice ;
  - aucune attente par délai fixe (`require` partout) ;
  - éclat `lot3-revenus` bien rangé dans `-skip-testing` du socle, le résumé et les artefacts ;
  - plafond du job à 175 min, au-dessus de 5 × 30 min plus le build.

#### Mineurs
1. **m1, documentation périmée** (correctif M1 n°2) :
   - `docs/mobile-swift/CONTRATS_RPC_SOIGNANT.md` l.1310-1311 : « le litige mène au détail natif de la mission » ;
   - `DemoRevenusGatewayTests.swift` l.32 : message « (détail natif) » ;
   - `scripts/mobile/export-demo-fixtures.mjs` l.388 : « (détail natif ouvrable) ».

   À remplacer par « page web de la mission (`/soignant/missions/:id`, `.safari`, écart 12) ».
2. **m2, lectures en double possibles.** `chargerSiNecessaire` n'ignore pas une section déjà en vol. Au retour au premier plan par un lien universel ou un tap, onglet Revenus affiché, `.task(id:)` (RevenusScreen.swift l.61) et la tâche `scenePhase` (l.64-67) relisent toutes les sections. La génération jette la première réponse : rien de faux n'est affiché et l'audit reste unique. Correction possible : un marqueur de lecture en cours par section.

#### Avant le merge
- Le go explicite de Gabrielle (B9).
- L'éclat CI `lot3-revenus` vert sur iphone, ipad-portrait et ipad-landscape, avec `skipped = 0`, dont `testLigneEnLitigeOuvreLaPageWebDeLaMission`.
- La relecture par Gabrielle des cinq textes adaptés ou nouveaux.


## L3-TJ

### Corrections de l'auteur (revue fraîche B8 n°1, 09/11/2026, tests d'abord)

Branche `lot3/l3-tj-v2`. Revue : aucun bloquant, deux majeurs, cinq mineurs. Chaque test ajouté était rouge avant la
correction, pour un défaut du document ou du code (aucun test faux, aucun test affaibli) ; décisions reprises sous
« Décisions déléguées du 8 novembre 2026 » de `DECISIONS_LOT3.md`, avec la ligne de délégation.

- **Majeur 1 — TJ6, règle 2.** `RIB_COURANT_REQUIS` et `RIB_NON_CONCORDANT` reprennent le texte serveur verbatim du
  refus voisin `RIB_VERIFIE_REQUIS`, « Téléversez puis faites vérifier le RIB correspondant. » (`public.sql`
  l.32351), sous le titre « RIB vérifié requis » (l.306) avec « Téléverser mon RIB » (l.316). Le texte de l.308
  (état `iban_renseigne && !iban_verifie`, l.302) n'est plus donné à un refus : chaque refus de
  `fn_lier_iban_verifie_document` sort avant l'UPDATE (l.39526 avant l.39533). Garde Node : règle 2 citée, l.308
  absente de la règle, témoins SQL (ordre refus / UPDATE) et web (l.302, l.306, l.308, l.316).
- **Majeur 2 — TJ2 contre TJ8.** Option (a) : le critère de TJ8 s'applique à T11 ; la description de l'export
  (`SectionConfidentialite.tsx` l.114, « l'intégralité ») n'est plus affichée en natif (titre et boutons
  conservés ; `ExportRGPD.Textes.description` et `compte-export-info` retirés). TJ8 énonce le critère unique, sans
  exception de gravité (aucune doctrine sourçable pour en séparer deux), et le rattache à TJ2 et TJ6. Gardes :
  `CompteVerbatimTests.testTitreRGPDVerbatimEtDescriptionInexacteNonPortee` (titre, absence dans les sources de
  l'app, témoin de l.114 qui rougira à la PR web), `DemoCompteLot3Tests` (absence à l'écran, trois formats),
  garde Node (TJ2, TJ8, témoins Swift et web).
- **Mineur 1 — TJ4, audit des lecteurs.** L'affirmation « aucun autre lecteur d'export à corriger » est retirée :
  `evaluations_recues` (l.55334) lit `evaluations` sans filtre `visible`, contre `pol_eval_select` (l.79230). Relu sur
  la définition live (lecture seule : `pg_get_functiondef`, `pg_policy`, 09/11/2026). Ajouté à l'observation hors
  arbitrage (une seule règle pour les deux lecteurs) et à la fiche `fn_rgpd_exporter_rate_limited`.
- **Mineur 2 — TJ2, « Mot de passe oublié ? ».** Qualifié de renvoi sans effet accepté jusqu'à L1-T10, avec trois
  motifs et la différence avec TJ7 ; préalable inscrit au §6.10 (TestFlight externe), verrou gardé par
  `CompteVerbatimTests` et la garde Node tant que `login-forgot` manque à `LoginScreen.swift`.
- **Mineur 3 — renvois périmés.** Fiche `fn_enregistrer_mon_iban` de `CONTRATS_RPC_SOIGNANT.md` : règle TJ6 au lieu
  de « à relire, §6.7 » ; `AmountRow.swift` et `PasswordCriteriaList.swift` : renvoi à TJ5. Gardés par la garde Node.
- **Mineur 4 — session ouverte et durée de l'éclat.** Nouvel XCUITest
  `DemoInscriptionTests.testLienCGUDepuisLAiguillageSessionOuverteOuvreLeDoubleDemoSansReseau` (trois formats,
  compilé, non lancé) : lien de confirmation démo `token_hash=demo-sans-intention`
  (`DemoInscriptionGateway.tokenHashSansIntention`, `DemoInscriptionGatewayTests`) → « Choisissez votre espace… » →
  « Je suis soignant » en feuille → « CGU » → double démo → « Fermer ». `DemoInscriptionTests` sort de « lot3-compte »
  (19,1 min sur ipad-landscape avant les deux XCUITest de L3-TJ) vers un éclat « lot3-inscription » ; job UI à
  170 min ; structure des éclats gardée par la garde Node.
- **Mineur 5 — TJ4, date de publication.** Clé proposée renommée `publication_automatique_au_plus_tot_le` et
  documentée (premier passage du cron 05:30 UTC après `cree_le + N jours`, jusqu'à 24 h plus tard, l.51292 relue live).

#### Vérifications locales

- `swift build --build-tests -Xswiftc -strict-concurrency=complete` (build propre) puis `swift test` : JoleneCore
  812 tests, 0 échec ; JoleneSupabase 309 tests, 0 échec ; 0 avertissement dans nos sources. JoleneDesign n'a qu'un
  commentaire modifié : compilé et testé par `xcodebuild` (cible macOS non prise en charge par `swift build`).
- `xcodebuild build-for-testing` (schéma Jolene, simulateur générique) : **TEST BUILD SUCCEEDED**, cibles de tests
  UI comprises, 0 avertissement dans nos sources. Aucun fichier d'app ajouté ni retiré (pas de `xcodegen`).
- `node --test tests/node/check-rpc-contracts-lot3.node.mjs tests/node/check-rpc-contracts.node.mjs` : 62/62 ;
  `export-golden-vectors.mjs`, `export-demo-fixtures.mjs`, `check-rpc-contracts.mjs` : aucun diff. La garde
  `textes-juridiques-ios` vit sur `feat/ios-lot2` (absente de cette base) : textes du lot 3 à y ajouter à la fusion.
- Aucun simulateur lancé, aucune écriture serveur, aucun dispatch.

#### Conditions avant de clore

- **CI UI verte sur les trois formats** (`ios-swift-ci.yml`, `workflow_dispatch` par l'intégrateur) : cinq éclats
  verts, `DemoInscriptionTests` (7 XCUITest, dont les deux de L3-TJ) et `DemoCompteLot3Tests` démarrés, 0 échec,
  `skipped = 0`. Si « lot3-compte » ou « lot3-inscription » dépasse encore 20 min sur un format, découper à nouveau
  (décision 22).

### Revue fraîche B8 — L3-TJ (n°2)

**Verdict : CLÔTURABLE.** Aucun bloquant, aucun majeur, quatre mineurs.

Diff relu en entier : `origin/feat/ios-lot3...origin/lot3/l3-tj-v2`, quatre commits, 28 fichiers. Revue en lecture seule : aucun build, aucun test, aucune requête MCP.

#### Corrections de la revue n°1 : vérifiées
- **Majeur 1 (TJ6, règle 2) : corrigé.**
  - `RIB_COURANT_REQUIS` et `RIB_NON_CONCORDANT` reprennent le texte serveur de `RIB_VERIFIE_REQUIS` (public.sql l.32351).
  - Le titre (l.306) et l'action (l.316) de `SectionPaiements.tsx` sont exacts.
  - Chaque refus de `fn_lier_iban_verifie_document` sort bien avant l'UPDATE : refus de l.39470 à l.39526, UPDATE à l.39533.
  - La garde Node vérifie l'ordre « refus avant UPDATE » et l'absence du texte de l.308.
- **Majeur 2 (TJ2 contre TJ8) : corrigé.**
  - `ExportRGPD.Textes.description` et `compte-export-info` sont retirés.
  - Il ne reste aucune référence dans les sources ni dans les tests UI (vérifié par grep). Aucun autre texte de l'app ne contient « intégralité », donc l'assertion de `DemoCompteLot3Tests` ne peut pas échouer à tort.
  - Le témoin de la ligne web l.114 est en place.
- **Mineurs 1 à 5 : corrigés.**
  - `evaluations_recues` (l.55334) contre `pol_eval_select` (l.79230) : constaté dans le dump.
  - Condition de publication de l.51292 : exacte.
  - Renvois périmés : remplacés.
  - Éclat « lot3-inscription » :
    - cohérent sur les cinq points de la CI : étape, `-skip-testing` du socle, résumé, boucle des xcresult, artefact ;
    - plafond du job à 170 min, soit 5 × 30 + 20, même marge qu'avant.

#### Sources vérifiées
- **Code web**, toutes exactes à la ligne :
  - `InscriptionRapide.tsx` l.68, 264-284, 267, 276 ;
  - `erreurs.ts` l.132-137, 178, 532 ;
  - `SectionConfidentialite.tsx` l.33, 44-45, 73, 111, 114, 123, 131 ;
  - `PageConfidentialite.tsx` l.57-58, 62, 196, 200, 208-209 ;
  - `SectionPaiements.tsx` l.259-262, 280, 302, 306, 308, 316, 339 ;
  - `PageConnexion.tsx` l.345 ;
  - `BandeauPaiementDeclare.tsx` l.51, 55, 61, 62, 64, 190, 397, 407 ;
  - `inscriptionProgressive.ts` l.33-34 et l.50-51.
- **Serveur**, exact à la ligne :
  - `public.sql` l.30161-30163, 71018 (`parcours_inscription`), 55300-55364 (32 clés aujourd'hui, donc 33 après la PR), 55321, 55349, 55388, 27445-27455, 51281-51296, 69564-69584, 79426, 79230, 32300-32356, 39451-39568, 25619-25686 ;
  - `register-soignant/index.ts` l.216-226 et l.376-387 ;
  - migration D8, l.5-6, l.24 et l.398-399.
- **Droit**, citations conformes au texte :
  - RGPD art. 4, 1) ; 5, § 1, a) ; 7, § 2 ; 12, § 1 et § 3 ; 13, § 1 ; 15, § 1, § 3 et § 4 ; 20, § 1 ; 23, § 1, i) ;
  - considérants 59 et 63 ;
  - Code civil art. 1119, al. 1.
- **Ligne de délégation** : présente dans TJ1 à TJ8, et nulle part il ne reste « à relire par Gabrielle » dans le mémo.

#### Code de TJ3
- `PageWebLocale` reprend exactement le contenu du coordinateur :
  - le double démo en démo ;
  - ailleurs, `RenvoiWebSafari` avec lecteur désactivé, bouton `.close` et délégué qui appelle `fermer`.
- La valeur `presentationPageWeb` est posée sur la racine (`JoleneApp` → `RootView`). Elle atteint donc `OnboardingRootView`, sa feuille et la feuille locale, par le même héritage que `presentateurRenvoiWeb`.
- Concurrence et Sendable : rien à signaler.
- Côté démo :
  - le jeton `token_hash=demo-sans-intention` n'existe que dans la passerelle démo ;
  - `DeepLinkIntent` n'impose aucun format au `token_hash` ;
  - la session est relue après la confirmation.
- Aucun littéral qui ressemble à un secret, aucun fichier hors périmètre.
- Tests UI :
  - le repli par coordonnées de `toucherLienCGU` tient, que la marge haute soit comptée dans le cadre ou non ;
  - toutes les attentes sont bornées, aucune n'est un délai fixe ;
  - les deux XCUITest tournent sur les trois formats.

#### Mineurs
- **m1 — Date proposée par TJ4** (`DECISIONS_LOT3.md` l.1209-1218).
  - La date `publication_automatique_au_plus_tot_le` contredit le plafond d'un mois dès que `notation_publication_jours` dépasse 30.
  - Correction attendue : la borner à `LEAST(…, cree_le + 1 mois)`, ou documenter qu'elle ne vaut que pour la voie cron.
- **m2 — Raisonnement juridique de TJ4** (l.1178-1193).
  - L'art. 12, § 4 n'est pas instruit : motifs de la non-suite et droit de réclamation auprès de la CNIL pour la part différée.
  - « Fixe le moment de la communication » est inexact : l'export libre-service ne transmet jamais le contenu plus tard, c'est à la personne de réexporter.
  - Correction attendue : compléter TJ4 avant d'écrire la PR backend B9.
- **m3 — Quatre incohérences dans des lignes éditées du mémo.**
  - §6.6 (l.1368) liste encore B3 parmi les go B9 en attente, alors que B3 est mergé (#1118).
  - l.1031 annonce « une seule lecture » live, alors que TJ4 en cite trois, dont `pg_policy`.
  - l.1396 annonce « aucun délai serveur » décidé, alors que TJ4 fixe un plafond d'un mois.
  - l.730 (T7) ne mentionne pas le double démo de TJ3.
- **m4 — Garde vide possible** (`CompteVerbatimTests.swift` l.106).
  - Le parcours des dossiers sources réussit sans rien vérifier si un dossier manque.
  - Correction attendue : exiger que chaque dossier existe et qu'au moins `ExportRGPD.swift` et `CompteSections.swift` soient lus.

#### Conditions avant de clore (rien à corriger dans la branche)
- **CI UI sur les trois formats**, lancée par l'intégrateur par `workflow_dispatch` :
  - les cinq éclats verts ;
  - `DemoInscriptionTests` (7 tests) et `DemoCompteLot3Tests` démarrés ;
  - 0 échec et `skipped = 0`.
- **Ce que cette CI tranchera** : les deux XCUITest de L3-TJ n'ont jamais tourné. Elle dira si `presentationPageWeb` atteint bien la feuille ouverte depuis la feuille d'onboarding.
- **Go B9** : il reste dû au merge du lot, puisque ces textes touchent au consentement et aux CGU.

Note : pendant la lecture, j'ai écrit trois fichiers temporaires dans le scratchpad partagé : `diff_code.txt`, `diff_docs.txt` et `public.sql`, copie du dump de la branche. Ils ont pu écraser des fichiers du même nom. Rien n'a été écrit dans le dépôt.

## Intégration de T8, T10, T12 et L3-TJ (vague 4, 09/11/2026) — vérifications et recette CI

### Fusions et correctifs

- Base `origin/feat/ios-lot3` (`01473089`), branche d'intégration `int-lot3-v4`, fusions `--no-ff` dans l'ordre :
  `origin/main` (`f9a8c236`, #1115, hors `ios-native/`) → `480a92f7` ; `origin/fix/ios-tests-instables` (`454c88ec`,
  PR #1125 : ses deux derniers commits seulement, `be551b66` étant déjà intégré en vague 3) → `ba49eaf4` (conflit
  `project.pbxproj`, régénéré) ; `lot3/l3-t8-v2` (`beea994e`) → `2d4f9d40`, sans conflit ; `lot3/l3-t10-v2`
  (`8ab5b69c`) → `f5ac86cb` ; `lot3/l3-t12-v2` (`e2c54698`) → `c93278a7` ; `lot3/l3-tj-v2` (`dc71c33b`) → `48425fe6`.
- Conflits résolus en gardant les deux côtés (détail : `DECISIONS_LOT3.md`, section « Intégration de T8, T10, T12 et
  L3-TJ ») :
  - `ios-swift-ci.yml` (T10, T12, L3-TJ) : chaque tranche ajoutait son éclat au même endroit ; T8 et L3-TJ créaient
    tous deux « lot3-inscription » → un seul éclat avec `DemoInscriptionTests` et `DemoCompletionInscriptionTests` ;
    « lot3-profil-photo » (T10), « lot3-revenus » (T12) ; sept éclats, job à 230 min ;
  - `DemoWorldTests.portsEnAttenteLot3` (T10, T12) : restent `paiements`, `iban`, `stripeConnect` ;
  - `AppContainer` (T12 : commentaire des surcharges démo), `DeepLinkCoordinator` (L3-TJ : `fermeturesRenvoiWeb` de
    T8 et `presentationPageWeb` de TJ3 injectés tous deux), `DemoInscriptionGateway` (L3-TJ : documentation de la
    complétion de T8 et du jeton `demo-sans-intention`), `export-demo-fixtures.mjs` (T12 : générateurs de T8 et de
    T12) ;
  - `PARITE_SOIGNANT.md` (T10), `DECISIONS_LOT3.md` (T10, T12, L3-TJ : sections des tranches, HARD STOP, section
    déléguée unique, §6.6, §6.7, §6.10), `REVUES_LOT3.md` (L3-TJ : sections L3-T12 et L3-TJ) ;
  - `project.pbxproj` : régénéré par `xcodegen generate` après chaque fusion.
- Correctif `85ea5968` (« fix(ios-native): intégration lot 3 … ») :
  - **relevé des attentes bloquées par éclat** (défaut révélé par la fusion de #1125 avec l'éclatement de la
    vague 3) : l'étape lisait `attachments/manifest.json`, que l'éclatement n'exporte plus ; elle lit le manifest de
    chaque éclat (`ECLATS`) ;
  - **gardes Node fausses pour la base fusionnée**, étendues et jamais affaiblies : « décisions déléguées » (TJ1 à
    TJ8 d'abord, puis T8-J1 à T8-J5, T10, T12, chacune avec sa ligne de délégation ; témoins `PageCGU.tsx` l.115 et
    `PaiementsEscrowAVenir.tsx` l.56) et « éclats UI du lot 3 » (sept éclats, liste `ECLATS` du relevé) ;
  - **décisions déléguées prises à l'intégration** (`DECISIONS_LOT3.md`, « Décisions déléguées du 8 novembre
    2026 ») : textes non juridiques de la photo de profil (T10) ; instruction selon TJ8 des libellés escrow, de la
    note « net estimé » et des cinq textes adaptés de T12 — ce qui remplace la condition « relecture par Gabrielle
    des cinq textes » de la revue n°3 de T12.
- Correctifs de la recette CI (tests d'abord, défauts de TEST révélés par la base fusionnée, aucun test affaibli,
  aucun budget relevé ; détail : `DECISIONS_LOT3.md`, section « Intégration de T8, T10, T12 et L3-TJ ») :
  - `22052edb` (tests, rouges) puis `4aaa18a1` : `scrollTo` ramène vers le centre une cible déjà dans le cadre du
    conteneur au lieu de reprendre la direction de recherche (`PartageUITests/PasDeDefilement.swift`, partagé avec
    JoleneCoreTests) ; `focus` redescend un champ recouvert par une barre de navigation atteignable avant de le
    toucher ; `DemoRevenusTests.testErreurPuisReprise` défile jusqu'à « Réessayer » avant le tap ;
  - `948150a0` (tests, rouges) puis `738b10c6` : un glissement de `drag` ne part jamais d'un curseur (zone tactile
    comprise), couloir latéral sinon (`PasDeDefilement.abscisseDeGlissement`).

### Vérifications locales (pointe `738b10c6`, Xcode 16.4, Swift 6.1.2)

- `swift build --build-tests -Xswiftc -strict-concurrency=complete` puis `swift test` : **JoleneCore 1 010 tests,
  0 échec, 0 ignoré** (810 en vague 3 ; 999 à la fusion, plus les 11 `PasDeDefilementTests`), 0 avertissement ;
  **JoleneSupabase 355 tests, 0 échec** (309 en vague 3),
  0 avertissement hors `.build/checkouts/` (« CoreData: error: Failed to create NSXPCConnection » : bruit du bac à
  sable, sans échec). `.build` supprimé après chaque package.
- `xcodegen generate` : aucun diff après les régénérations des fusions ; `xcodebuild build-for-testing` (Debug,
  `generic/platform=iOS Simulator`, `-derivedDataPath` dans le worktree, sans signature) : **TEST BUILD SUCCEEDED**,
  cibles de tests UI comprises, 0 avertissement de nos sources (seules les notes d'`appintentsmetadataprocessor`).
  DerivedData supprimé.
- Exporteurs sans diff : `export-golden-vectors.mjs` (4 306 vecteurs), `export-demo-fixtures.mjs` (dont les
  fixtures de T8 et T12), `check-rpc-contracts.mjs` (41 RPC, aucune dérive ; `fn_enregistrer_parcours_inscription`,
  `fn_types_exercice_autorises` (T8), `fn_mes_revenus_connect`, `fn_mes_paiements_escrow` (T12) en `consommee`).
  `node --test` : `check-rpc-contracts.node.mjs` et `check-rpc-contracts-lot3.node.mjs` **62 tests**,
  `mobile-delivery-plan.node.mjs` **77 tests** : 0 échec, 0 ignoré. La garde `check-textes-juridiques-ios.mjs`
  (L2-TL) n'est pas sur la base du lot 3 : gardes verbatim locales (`InscriptionVerbatimTests`,
  `CompletionVerbatimTests`, `CompteVerbatimTests`, `ProfilVerbatimTests`, `AvatarLocalisationVerbatimTests`,
  `RevenusPresentationTests`) vertes.
- Aucun simulateur lancé localement ; aucune écriture en production ni sur STAGING ; aucun appel MCP.

### Recette d'interface (`ios-swift-ci.yml`, `workflow_dispatch` sur `feat/ios-lot3`, sept éclats)

- Run [42579729412](https://github.com/Gabpcd/JJJJJ/actions/runs/42579729412) (`85ea5968`, recette initiale) :
  Cœur et Packages verts. **UI — ipad-portrait vert** : 1 147 réussis, 0 échoué, 0 ignoré (socle 1 077,
  lot3-compte 18, lot3-push 15, lot3-notifications 9, lot3-inscription 15, lot3-profil-photo 6, lot3-revenus 7),
  126 captures en portrait ; éclats 11,4 / 14,7 / 10,4 / 14,3 / 7,3 / 7,9 / 4,8 min ; relevé des attentes bloquées
  par éclat opérationnel (9 attentes absorbées relevées). **UI — ipad-landscape** : 1 144 / 1 147, rouges
  `DemoPreferencesTests.testPreferencesDemoModifieesEnregistreesPuisRelues`,
  `DemoProfilTests.testEditionDeLaVilleDeRechercheEnregistreeRelueEtRetrouvee`,
  `DemoRevenusTests.testErreurPuisReprise`. **UI — iphone** : 1 145 / 1 147, rouges la même attente de la ville
  (blocage unique de 20,9 s, budget de 15 s, runner surchargé : 44 attentes absorbées) et
  `DemoRevenusTests.testErreurPuisReprise`. Essai 1 : `4aaa18a1`.
- Run [42593592247](https://github.com/Gabpcd/JJJJJ/actions/runs/42593592247) (`4aaa18a1`) : Cœur et Packages
  verts. **UI — iphone vert** : 1 154 réussis, 0 échoué, 0 ignoré ; éclats 11,9 / 15,5 / 13,8 / 16,5 / 6,1 / 5,4 /
  4,8 min ; les trois tests corrigés passent (préférences 282 s, ville 147 s, reprise des revenus 42 s). **UI —
  ipad-landscape** : 1 153 / 1 154, rouge `DemoProfilTests.testPrenomVideRefuseAvecLeMessageServeur` (glissements
  partis du curseur `profil-rayon`). UI — ipad-portrait annulé par le lancement de l'essai 2 (même groupe de
  concurrence). Essai 2 : `738b10c6`.
- Run [42606279978](https://github.com/Gabpcd/JJJJJ/actions/runs/42606279978) (`738b10c6`, essai 2, dernier
  autorisé) : Cœur — golden et contrats : succès ; Packages — swift test macOS : succès.
  - **UI — iphone : vert**, 1 158 réussis, 0 échoué, 0 ignoré (socle 1 088, lot3-compte 18, lot3-push 15,
    lot3-notifications 9, lot3-inscription 15, lot3-profil-photo 6, lot3-revenus 7), 126 captures en portrait ;
    éclats 12,6 / 12,1 / 11,8 / 17,8 / 8,1 / 8,3 / 5,1 min ; 4 attentes absorbées relevées.
  - **UI — ipad-landscape : vert**, 1 158 réussis, 0 échoué, 0 ignoré, 126 captures en paysage ; éclats 14,2 /
    19,5 / 16,6 / 19,3 / 8,1 / 8,1 / 6,8 min (« lot3-compte » et « lot3-notifications » sous le seuil de 20 min, de
    peu) ; les quatre tests corrigés passent (préférences 322 s, ville 183 s, prénom vide 90 s, reprise des revenus
    50 s) ; 9 attentes absorbées relevées.
  - **UI — ipad-portrait : rouge**, 1 156 / 1 158, 0 ignoré, éclat « lot3-compte » seul en échec (les six autres
    verts) : `DemoCompteLot3Tests.testExportJSONFeuilleFermeeSansPartageAucunSucces` (l.167, « La feuille de partage
    est fermée » : le tap unique sur `PopoverDismissRegion` en (0,03 ; 0,97), soit (24,6 ; 1 144,6), tombe dans le
    cadre du bouton source « Exporter JSON » (20…800 × 1 119…1 167) et le popover reste ouvert ; même cadre et même
    tap verts au run 42579729412) et `DemoLiensLot3Tests.testRouteNonLivreeRenvoiWebAussitotSansSession` (l.316,
    session jamais prête : « Se connecter » touché en son centre, clavier ouvert, mot de passe saisi, ni chargement
    ni erreur affichés ; vert sur iphone et ipad-landscape au même run, et sur les trois formats au run
    42579729412). Deux défauts de TEST d'un seul geste non confirmé (aucun code de l'app ni aucun test touché par
    l'intégration n'y intervient) ; corrections proposées, non poussées faute d'essai restant : sur iPad, retoucher
    la zone hors popover loin du bouton source tant que la feuille reste ouverte (borné), comme la branche iPhone
    glisse la feuille ; à la connexion, constater le chargement ou l'erreur après le tap et, sans l'un ni l'autre,
    retoucher une fois.
- **Bilan** : classes de tous les éclats démarrées sur les trois formats ; iphone et ipad-landscape verts sur la tête
  poussée ; ipad-portrait rouge sur deux tests instables de l'éclat « lot3-compte ». Les XCUITest de T8
  (`DemoCompletionInscriptionTests`, 8), T10 (`DemoPhotoPositionTests`, 6), T12 (`DemoRevenusTests`, 7) et L3-TJ
  (`DemoInscriptionTests`, 7 dont 2 nouveaux) ont tous tourné et passé sur les trois formats (éclats
  « lot3-inscription », « lot3-profil-photo », « lot3-revenus » verts partout au run 42606279978) : conditions « CI
  trois formats » des revues de T8, T10, T12 et L3-TJ remplies pour leurs propres tests ; la recette du lot reste à
  reprendre sur ipad-portrait (deux essais épuisés).

### Ce qui reste avant tout merge sur `main`

- Recette CI verte des trois formats sur une tête qui corrige les deux tests instables d'ipad-portrait
  (`DemoCompteLot3Tests`, `DemoLiensLot3Tests`).
- **Go B9 de Gabrielle** : T7, T8 (inscription, consentement), T12 (paiements, escrow), et les textes de
  consentement et de CGU de L3-TJ ; PR backend de l'export RGPD (TJ4) à préparer.
- Recette sur appareil (`RECETTE_DEVICE_LOT3.md`) : complétion (T8 : sélecteur de date, clavier, VoiceOver, parcours
  étudiant), photo et position (T10 : HEIC réel, photothèque, appareil photo, iCloud en mode Avion, iPad,
  autorisation de position, géocodage réel), revenus (T12), liens universels réels, feuille de partage.
- Preuves STAGING au dispatch de T16 (complétion relue, objet Storage et `avatar_url` relus).
- Prérequis de soumission (lot 6) : `NSCameraUsageDescription` (T10, m3) ; « Mot de passe oublié ? » natif avant
  TestFlight externe (TJ2).
- Mineurs ouverts : T8 m1-m6, T10 m1-m9, T12 m1-m2, L3-TJ m1-m4 (revues ci-dessus), plus ceux des vagues
  précédentes.

## L3-T13

### Consignes de l'auteur pour l'intégration (branche `lot3/l3-t13-v3`, 16/11/2026)

**B9 paiements : go humain requis avant merge.** Paiements déclarés (confirmation, contestation ouverte après B3,
#1118) : PR préparée, jamais mergée sans le go explicite de Gabrielle ; « CI verte + revue fraîche » ne le remplace pas.
Base `origin/feat/ios-lot2` (`bc533bcf`, identique à `main` après #1131 sur les chemins touchés). Décisions, écarts et
textes : `DECISIONS_LOT3.md`, section T13.

- **À faire avant le go** : relire en lecture seule la définition **live** de `fn_contester_paiement_soignant`
  (`pg_get_functiondef`, TJ7) et de `fn_confirmer_paiement_soignant` ; la tranche n'a eu aucun accès backend et s'est
  fondée sur la migration B3 et le dump (corps identiques). Si la définition live diffère de la fiche, refermer
  « Contester » sans texte nouveau (TJ7). **Fait le 16/11/2026** (coordinateur, lecture seule ; conforme, consigné dans
  `DECISIONS_LOT3.md`, section T13 ; voir la revue B8 n°1 ci-dessous, m7).
- **Fichiers partagés touchés (ajouts localisés)** : `Models/Lot3Results.swift` (`PaiementDeclare` : mission, présences,
  créneaux ; trois structures de détail), `Revenus/RevenusModel.swift` (`relireApresDeclaration`), `Demo/DemoWorld.swift`
  et `Demo/DemoRevenusGateway.swift` (un seul serveur simulé relu par l'onglet), `SupabaseGateways.swift` (une ligne),
  `AppContainer.swift` (variante `JOLENE_DEMO_PAIEMENTS`), `MainTabView.swift` (`sectionRevenus`, cas `.revenus(section)`
  de `presenter`), `Screens/Revenus/RevenusScreen.swift` (section montée au-dessus des paiements rapides, défilement,
  `scrollDismissesKeyboard`), `Links/DestinationLien.swift` et `Notifications/CentreNotifications.swift` (section
  livrée et présentable), tests de routage (`DestinationLienTests`, `CentreNotificationsTests`, `DeepLinkIntentTests`,
  `PushTapIntentTests` : `?tab=paiements` natif, 493 natifs / 397 renvois), `DemoWorldTests.portsEnAttenteLot3`
  (« paiements » retiré), `export-demo-fixtures.mjs` (seconde déclaration `demo-paiement-004` dans
  `demo-missions-terminees.json`, nouvelle fixture `demo-paiements-declares.json`), `check-rpc-contracts.mjs` +
  `rpc-contracts.json` + `CONTRATS_RPC_SOIGNANT.md` + `check-rpc-contracts-lot3.node.mjs` (deux RPC consommées, éclat
  `lot3-revenus`), `ios-swift-ci.yml` (`DemoPaiementsTests` dans `lot3-revenus`, sauté par le socle), `project.pbxproj`
  (`xcodegen generate`), `PARITE_SOIGNANT.md`, `DECISIONS_LOT3.md`.
- **Au conflit avec T14a / T14b** (même onglet, même éclat) : garder les deux côtés dans `RevenusScreen`, `MainTabView`
  (`cheminRevenus`, `sectionRevenus`), `DemoWorld.câblerLot3`, `SupabaseGateways.câblerLot3`, `portsEnAttenteLot3`,
  `LOT3_CONSOMMEES` et les classes de l'éclat `lot3-revenus` (relire la durée de l'éclat, 30 min).
- **Vérifications de l'auteur** (Xcode 16.4 local, Swift 6.1.2, `-strict-concurrency=complete` des paquets) :
  `swift test` JoleneCore 1 668 tests, JoleneSupabase 487 tests, 0 échec, 0 ignoré, aucun avertissement sur les
  fichiers recompilés ; tests ajoutés : `PaiementsDeclaresTests` (11), `PaiementsDeclaresModelTests` (11),
  `DemoPaiementsGatewayTests` (7), `SupabasePaiementsGatewayTests` (12) ; contrôle par mutation (garde `enCours`
  retirée, relecture `CONTESTE` relâchée) : 6 échecs, code restauré. `xcodegen generate` (pbxproj : deux fichiers) ;
  `xcodebuild build-for-testing` sur un simulateur dédié iPhone 16 / iOS 18.6 → `TEST BUILD SUCCEEDED`, aucun
  avertissement dans nos sources. XCUITest (iphone portrait seulement, machine très chargée) : `DemoPaiementsTests`
  4/4 (second passage, après correction d'un défilement manquant avant la saisie du motif dans le test ; premier
  passage : 1 échec du test, 1 échec d'environnement `kAXErrorServerNotFound` au lancement) ; `DemoRevenusTests`
  7/7 (deux passages, le second sur la tête finale). Gardes Node : étape « Garde de livraison mobile » de `validate-pr.yml` 245/245, `ios-swift-ci-eclats` et
  `check-rpc-contracts-lot3` verts, `check-rpc-contracts.mjs` sans dérive, `export-demo-fixtures.mjs --check`
  identique (19 fichiers). **Non mesuré localement** : iPad portrait et paysage (CI), STAGING (T16), appareil.

#### Avant le merge
- Le go explicite de Gabrielle (**B9 paiements : go humain requis avant merge**).
- Relecture live en lecture seule des deux RPC (ci-dessus) — **faite le 16/11/2026, conforme** (m7 ci-dessous).
- L'éclat CI `lot3-revenus` vert sur iphone, ipad-portrait et ipad-landscape, avec `skipped = 0`, `DemoPaiementsTests`
  compris, et sa durée sous 30 min.
- Revue fraîche B8 — **n°1 : CLÔTURABLE** (0 bloquant, 0 majeur, 7 mineurs traités ci-dessous).

### Revue B8 n°1 L3-T13 : CLÔTURABLE, mineurs traités (auteur, branche `lot3/l3-t13-v3`, 16/11/2026)

Verdict de la revue fraîche : **CLÔTURABLE** (0 bloquant, 0 majeur, 7 mineurs). Les sept mineurs sont traités sur la
branche, sans merge (**B9 paiements : go humain requis avant merge**). Détail et sources : `DECISIONS_LOT3.md`,
section T13 et sous-section « T13 — corrections de la revue fraîche B8 n°1 ». Test d'abord pour m1 (commit séparé,
rouge vérifié sur la tête `3627b4b5`). Aucun texte affiché nouveau, aucune RPC nouvelle, aucun appel backend depuis la
tranche.

- **m1** (preuve de la contestation) : la justification « une ligne relue `CONTESTE` prouve le litige » est remplacée
  par « `success:true` de B3 + relecture `CONTESTE` » (`PaiementsDeclares.swift`, `PaiementsDeclaresRelecture` ;
  fiche `fn_contester_paiement_soignant` ; `DECISIONS_LOT3.md`) : `CONTESTE` s'écrit aussi sans litige de B3 (UPDATE
  direct sous `pol_paie_soig_update`, établissement compris ; `fn_ouvrir_litige_rate_limited`). Le gateway Supabase
  exige `litige_id` non vide dans la réponse, sinon erreur de contrat, jamais un succès, sans relecture.
  Test `SupabasePaiementsGatewayTests.testSuccesSansLitigeIdEstUneErreurDeContratMemeAvecRelectureCONTESTE` (cinq
  corps : absent, `null`, vide, blanc, nombre ; relecture `CONTESTE` en place) : **rouge avant la correction**
  (2 échecs : `conteste(…, litigeId: nil)` rendu comme succès, relecture faite), vert après.
- **m2** : vouvoiement de l.259 (« déclare vous avoir payé ») rattaché à « décision 9 du lot 1, TJ8 » (TJ7 ne nomme
  que l.55) : `PaiementsDeclares.swift` (en-tête des textes, constante), `PaiementsDeclaresTests`, `DECISIONS_LOT3.md`,
  et les mêmes mentions dans `PaiementsDeclaresSection.swift`, `DemoPaiementsTests.swift`, `PARITE_SOIGNANT.md`.
- **m3** : `DECISIONS_LOT3.md` documente que `PAIEMENT_RECLAME` mène aussi à la section native (même chemin
  `?tab=paiements`, `PushRouting`) : les 32 vecteurs de la famille sont 16 `PAIEMENT_RECU` + 16 `PAIEMENT_RECLAME`
  (décompte relu sur `golden/push-routing.json`).
- **m4** : `demo-paiement-004` (`DECLARE` libéral sans facture, refusé par le serveur depuis `20261001122318`) est lié
  à une facture cohérente (`demo-facture-honoraires-002`, `EMISE`, 256 € TTC, même mission et mêmes parties ;
  `montant_du_reference` et `source_montant_du` posés comme par `trg_paiement_liberal_facture`). Aucune mission
  salariée de la démo ne pouvait la porter (missions 1 et 4 déjà déclarées, mission 3 sans contrat figé ; une mission
  ajoutée changerait l'onglet). Garde à l'export (`verifierDeclarationsDemo` : l'ancienne ligne lève
  `LIBERAL_FACTURE_REQUISE`). Fixtures régénérées : seul `demo-missions-terminees.json` change (paiement 004 et
  `factures_honoraires`) ; `demo-paiements-declares.json` identique ; `--check` identique (19 fichiers) ; T12 inchangé
  (mission 2 « Paiement suivi dans Factures », `DemoRevenusTests` ci-dessous).
- **m5** : `CartePaiementDeclare` expose `prefixe` et `montant`, `titre` en est la concaténation ; la vue rend
  `Text(verbatim: prefixe) + Text(verbatim: montant)` (une seule source avec le libellé d'accessibilité) ; assertions
  ajoutées à `PaiementsDeclaresTests.testCarteCompleteCommeLeBandeauDuWeb`.
- **m6** : `DemoPaiementsTests.testTapPushPaiementRecuOuvreLesPaiementsDeclares` vérifie sur iPhone que l'onglet a
  défilé (`revenus-sous-titre` entièrement au-dessus du bas des barres de navigation) ; sur iPad, l'assertion actuelle
  est gardée.
- **m7** : vérification de la production faite par le coordinateur le 16/11/2026 (lecture seule ; empreintes `md5`
  des deux RPC, `SECURITY DEFINER`, `search_path`, droits, migration `20261102205808` au registre,
  `notifications_type_check`, index `uq_litige_mission_type_ouvert_legacy`, triggers `BEFORE INSERT` de `litiges`,
  inventaire `SECURITY DEFINER`) consignée dans `DECISIONS_LOT3.md` (section T13) comme levée de la condition TJ7
  « définition live relue avant d'ouvrir Contester » ; fiches des deux RPC et commentaire du gateway mis à jour.
- **Fichiers touchés** : `SupabasePaiementsGateway.swift` et ses tests, `PaiementsDeclares.swift`,
  `PaiementsDeclaresTests.swift`, `PaiementsDeclaresSection.swift`, `DemoPaiementsTests.swift`,
  `DemoRevenusGateway.swift` (commentaire), `export-demo-fixtures.mjs` + `demo-missions-terminees.json`,
  `CONTRATS_RPC_SOIGNANT.md`, `DECISIONS_LOT3.md`, `PARITE_SOIGNANT.md`, ce fichier. Aucun fichier ajouté ni retiré
  (`xcodegen generate` sans diff du pbxproj).
- **Vérifications de l'auteur** (Xcode 16.4 local, Swift 6.1.2) : `swift test -Xswiftc
  -strict-concurrency=complete` : JoleneCore 1 668 tests, JoleneSupabase 488 tests (487 + le test m1), 0 échec, aucun
  avertissement ; `xcodegen generate --spec project.yml` sans diff ; `xcodebuild build-for-testing` sur un simulateur
  dédié iPhone 16 / iOS 18.6 (`-derivedDataPath` dans le worktree) → `TEST BUILD SUCCEEDED`, aucun avertissement dans
  nos sources ; étape « Garde de livraison mobile » de `validate-pr.yml` 245/245 ; `check-rpc-contracts-lot3` +
  `ios-swift-ci-eclats` 35/35 ; `check-rpc-contracts.mjs --check` sans dérive (47 RPC) ; `export-demo-fixtures.mjs
  --check` identique (19 fichiers). **XCUITest non mesurés localement** (machine saturée, charge de 130 à 310, disque
  descendu à 634 Mo libres par d'autres sessions) : 1er passage, installation refusée (disque plein) ; relance, « Timed
  out waiting for AX loaded notification » ; dernier passage sur simulateur démarré au préalable : 8 échecs
  d'environnement, aucun sur une assertion (`kAXErrorServerNotFound` ×3, `kAXErrorIPCTimeout` sur le test m6 avant son
  assertion, délai d'orientation, budget de blocage dépassé avec « condition vraie à la dernière » ×3), run arrêté
  avant les trois derniers `DemoRevenusTests` (jusqu'à 55 min par test). Affichage T12 de la démo prouvé au niveau 1
  par `DemoRevenusGatewayTests` (mission 2 « Paiement suivi dans Factures », lignes 1, 3, 4 inchangées).
  **À prouver en CI** : éclat `lot3-revenus` (`DemoPaiementsTests` 4 tests, dont m6, et `DemoRevenusTests` 7 tests)
  vert sur iphone, ipad-portrait et ipad-landscape, `skipped = 0`.

#### Avant le merge (après la revue n°1)
- Le go explicite de Gabrielle (**B9 paiements : go humain requis avant merge**).
- L'éclat CI `lot3-revenus` vert sur les trois formats (ci-dessus), XCUITest de m6 compris.

## L3-T15

### Consignes de l'auteur pour l'intégration (branche `lot3/l3-t15-v3`, 16/11/2026)

Sentry Cocoa (D21), **non B9** (D18). Base : `origin/feat/ios-lot2` (`bc533bcf`), c'est-à-dire `main` avec les lots 3
et 2. Décisions et écarts : `DECISIONS_LOT3.md`, section T15. Mode d'emploi, réglages et recette :
`docs/mobile-swift/SENTRY_IOS.md`.

- **Version** : `sentry-cocoa` 9.32.0 (`exactVersion`), produit `Sentry` (xcframework statique), importé par
  `Jolene/Composition/CrashReporting.swift` seul.
- **Fichiers partagés touchés** (à résoudre au conflit en gardant les deux côtés) :
  - `project.yml` : paquet `Sentry` et dépendance de la cible app ;
  - `Jolene.xcodeproj/project.pbxproj` : à régénérer par `xcodegen generate`, jamais fusionné à la main ;
  - `Package.resolved` de l'app : ajout de la ligne `sentry-cocoa`, plus `originHash` ;
  - `JoleneApp.swift` : `init()` et `@StateObject` sans valeur initiale ;
  - `AppContainer.swift` : extraction de `environnementDeLancement` et paramètre `crashReporting` ;
  - `SessionStore.swift` : paramètre `crashReporting` et deux appels dans `suivreIdentite` et `oublierIdentiteSuivie` ;
  - `Info.plist` et `Base.xcconfig` (`JOLENE_SENTRY_DSN`) ;
  - `ios-native-testflight.yml` : environnement de l'étape d'archive et une ligne `xcodebuild` ;
  - `tests/node/ios-native-testflight.node.mjs` : test des secrets étendu, plus deux tests ;
  - `TESTFLIGHT.md`, `DECISIONS_LOT3.md` (section T15 et §6.5), `RECETTE_DEVICE_LOT3.md` §5.
- **Matrice de parité** : aucune ligne concernée, Sentry n'a ni route ni écran. `PrivacyInfo.xcprivacy` n'est pas modifié : le
  manifeste de Sentry est embarqué et déjà couvert (`SENTRY_IOS.md` §8).
- **Vérifications de l'auteur** (Xcode 16.4, Swift 6.1.2) :
  - `swift build --build-tests -Xswiftc -strict-concurrency=complete` puis `swift test` dans JoleneCore :
    **1 675 tests, 0 échec, 0 ignoré**, 0 avertissement (dont `CrashScrubberTests` 16 et `CrashReportingTests` 21) ;
  - même commande dans JoleneSupabase : **475 tests, 0 échec, 0 ignoré** (paquet non modifié, compilé contre le
    nouveau `SessionStore`) ;
  - `xcodegen generate` ;
  - `xcodebuild build-for-testing` (Debug, simulateur dédié iPhone 16 / iOS 18.6, `-derivedDataPath` dans le
    worktree) : **TEST BUILD SUCCEEDED**, 0 avertissement de nos sources ;
  - `xcodebuild build` **Release**, simulateur, sans signature, `-onlyUsePackageVersionsFromResolvedFile` : **BUILD
    SUCCEEDED**, 0 avertissement de nos sources. `JoleneSentryDSN` est vide dans le binaire et le crash de test n'y est
    pas compilé ; `Frameworks/Sentry.framework/PrivacyInfo.xcprivacy` est embarqué ;
  - XCUITest `DemoAccueilTests` (3) et `DemoConsultationTests` (1, sentinelle « 0 requête ») : **4 réussis, 0 échec,
    0 ignoré**. Le démarrage de l'app n'a pas régressé et la démo ne fait aucune requête ;
  - gardes Node de « Garde de livraison mobile » : **247 réussis, 0 échec** ;
  - `ios-swift-ci-eclats.node.mjs` : 5 réussis ;
  - `ios-native-testflight.mjs depot` : vert.
- **Non prouvé ici** :
  - build Xcode 26.4.1, à prouver par la CI ;
  - XCUITest sur les trois formats, à prouver par la CI ;
  - réception réelle d'un événement : aucun DSN, aucun appel à Sentry ; T17, après §6.5.
- **Points d'attention pour la revue** :
  - le premier run CI de chaque clé `Package.resolved` télécharge les sept xcframeworks du paquet (environ 3,3 Go)
    avant que le cache ne les absorbe ;
  - les artefacts TestFlight (IPA, `archive.log`) contiendront le DSN dès que `SENTRY_DSN_IOS` existera. C'est une clé
    d'envoi seulement, déjà présente dans toute IPA livrée (`SENTRY_IOS.md` §5).

### Revue fraîche B8 — L3-T15 (n°1)

**Revue B8 n°1 L3-T15 : A_CORRIGER, M1/M2/m1-m6 traités** (pointe revue `9bdccbc9`, corrections ci-dessous).

Constats du relecteur :

- **M1** : `exceptions[].mechanism.data` (où Sentry 9.32.0 range `crash_info_messages`) et `mechanism.desc` ne passaient
  pas par `CrashScrubber`.
- **M2** : l'identifiant de A restait posé quand une identité B ouvrait un espace bloqué.
- **m1** : expressions recompilées à chaque texte, adresse e-mail non bornée, longueur non plafonnée.
- **m2** : faux négatifs (`provider_refresh_token`, camelCase, JSON échappé, double encodage, `token`, `password`,
  valeurs non textuelles des clés sensibles, IBAN à espaces insécables ou tirets).
- **m3** : la sélection des champs de `nettoyer(Event)` et `nettoyer(Breadcrumb)` n'était pas testée.
- **m4** : `Package.resolved` non vérifié après la résolution SPM en CI.
- **m5** : `SENTRY_IOS.md` proposait d'écrire le DSN dans `Staging.xcconfig`, qui est versionnée.
- **m6** : un DSN à mot de passe était accepté, et la région n'était pas mentionnée.

### Corrections de la revue fraîche B8 n°1 (auteur, branche `lot3/l3-t15-v3`, 16/11/2026)

Détail et justifications : `DECISIONS_LOT3.md`, section « T15 — corrections de la revue fraîche B8 n°1 ». Mode d'emploi :
`SENTRY_IOS.md` §1 à §7 et §9. Tests d'abord, dans un commit séparé (`581ff96f`), puis les corrections (`620e7467`).
Aucun test n'est sauté, désactivé ni affaibli. Seul le décompte des règles compilées est passé de 8 à 9 dans le commit de
correction : la règle des paramètres a été coupée en deux pour le coût.

- **Preuve rouge** sur le code de `9bdccbc9`, avec une cale de compilation temporaire non commitée (trois symboles
  nouveaux de `CrashScrubber`) :
  - `CrashReportingTests` : 30 tests, **20 échecs** (recensement des propriétés, identifiant de A après B bloqué, DSN à mot
    de passe) ;
  - `CrashScrubberTests` : 26 tests, **68 échecs**, dont 8 000 caractères traités en 1,56 s, 1,56 s, 2,13 s et 1,63 s
    pour un seuil de 100 ms ;
  - `ios-swift-ci-eclats.node.mjs` : 1 échec sur 6 (aucune vérification de `Package.resolved`) ;
  - `ios-native-testflight.node.mjs` : 1 échec sur 55 (consigne d'écrire le DSN dans un xcconfig).
- **M1** : `nettoyer(_ exception: Exception)` nettoie `value`, `type`, `mechanism.desc` (`CrashScrubber.texte`) et
  `mechanism.data` (`CrashScrubber.dictionnaire`) ; `event.logger` est nettoyé lui aussi. La garde statique recense les
  27 propriétés d'`Event`, les 3 de `SentryMessage`, les 6 d'`Exception`, les 7 de `Mechanism` et les 7 de `Breadcrumb`
  (en-têtes 9.32.0 relus dans le cache SPM).
- **M2** : `.blocked` et `.signedOut` retirent l'identifiant, et `signIn` comme `ouvrirIdentiteInscription` le retirent
  avant d'ouvrir une identité. **Au-delà de la proposition** : la fin transitoire le retire aussi, car depuis un espace
  prêt elle n'arrive qu'avec une autre identité. Tests : A prêt puis B bloqué par un lien de confirmation, puis par
  `.session(B)` : `["u-a", nil]` ; fin transitoire puis `signIn(B)` vers un espace bloqué : `["u-a", nil]` ; connexion
  refusée puis reconnexion : `["u-a", nil, "u-a"]`.
- **m1** : expressions compilées une fois et texte tronqué au-delà de 8 192 caractères (`…[tronqué]`). L'adresse est
  cherchée à partir de son arobase, avec une partie locale de 64 caractères au plus. Les motifs sont ancrés, et leurs
  bornes sont des classes ASCII plutôt que `\b`. Le test porte sur six textes adverses et un texte réaliste, chacun sous
  100 ms (le plus court de trois passages). Mesures par texte, en Debug : de 0,7 à 8,6 ms en `swift test` macOS ; de
  1,1 à 3,3 ms sur le simulateur iPhone 16 (iOS 18.6).
- **m2** : couverts par sept tests nouveaux, dont un de non-régression sur les identifiants techniques. Seule exception
  au masquage de toute valeur d'une clé sensible : un nombre sous `code`, conservé par un test existant.
- **m3** : **garde statique** retenue, plutôt qu'un déplacement dans JoleneCore. L'app n'a pas de cible de tests
  unitaires, et un modèle miroir aurait laissé la correspondance avec Sentry sans test. Justification complète dans
  `DECISIONS_LOT3.md`.
- **m4** : étape « Package.resolved de l'app inchangé après la résolution SPM », placée juste après `build-for-testing`
  (2 min, hors éclats, plafond du job tenu, délais d'éclats inchangés). Garde node dans `ios-swift-ci-eclats.node.mjs`.
  **À prouver par la CI** : Xcode 26.4.1 pourrait réécrire `originHash`.
- **m5** : DSN en ligne de commande seulement (`SENTRY_IOS.md` §5 et §6), garde node.
- **m6** : DSN à mot de passe refusé, avec test ; région de données à confirmer par Gabrielle (UE recommandée), la
  restriction d'hôte suivra (`SENTRY_IOS.md` §5 et §7, `DECISIONS_LOT3.md` §6.5).
- **Fichiers partagés touchés en plus** : `SessionStore.swift` (deux appels dans `signIn` et
  `ouvrirIdentiteInscription`, deux dans `suivreIdentite`, un retiré d'`oublierIdentiteSuivie`) et `ios-swift-ci.yml`
  (une étape après le build). `tests/node/ios-swift-ci-eclats.node.mjs` et `tests/node/ios-native-testflight.node.mjs`
  gagnent un test chacun.
- **Vérifications de l'auteur** (Xcode 16.4, Swift 6.1.2, sur `620e7467`) :
  - `swift build --build-tests -Xswiftc -strict-concurrency=complete` puis `swift test` dans JoleneCore :
    **1 694 tests, 0 échec, 0 ignoré**, 0 avertissement (dont `CrashScrubberTests` 26 et `CrashReportingTests` 30) ;
  - même commande dans JoleneSupabase : **475 tests, 0 échec, 0 ignoré**, 0 avertissement (paquet non modifié,
    compilé contre le nouveau `SessionStore`) ;
  - `xcodebuild build-for-testing` (Debug, simulateur dédié iPhone 16 / iOS 18.6) : **TEST BUILD SUCCEEDED**, 0
    avertissement de nos sources ; `Package.resolved` de l'app inchangé après la résolution SPM d'Xcode 16.4 ;
  - sur ce simulateur, `CrashReportingTests` et `CrashScrubberTests` : **56 réussis, 0 échec** ;
  - `xcodebuild build` **Release**, simulateur, sans signature, `-onlyUsePackageVersionsFromResolvedFile` : **BUILD
    SUCCEEDED**, 0 avertissement de nos sources ; `JoleneSentryDSN` vide dans l'Info.plist,
    `Sentry.framework/PrivacyInfo.xcprivacy` embarqué ;
  - XCUITest `DemoAccueilTests` (3) et `DemoConsultationTests` (1, sentinelle « 0 requête ») : **4 réussis**. Machine
    partagée très chargée (charge moyenne de 200 à 670) : `testOubliDePointageOuvreLesPresencesNatives` et
    `testDemoConsultation` ont d'abord échoué sur le budget de blocage du harnais (thread bloqué de 18 à 61 s pour un
    budget de 15 s, condition vraie à la dernière évaluation). Relancés seuls, à charge plus basse, ils réussissent
    (104 s et 35 s). Aucun test modifié ;
  - gardes Node de « Garde de livraison mobile » : **248 réussis, 0 échec**. Le DerivedData local de l'auteur
    (`ios-native/build/DerivedData-l3t15b`, hors dépôt) était sorti du worktree pendant ce passage : la garde
    double-aveugle n'exclut que les dossiers nommés `DerivedData`, et rougit sur deux sources de `sentry-cocoa` qu'il
    contient ;
  - `ios-swift-ci-eclats.node.mjs` : **6 réussis**, dont la garde m4.
- **Non prouvé ici** : build Xcode 26.4.1 et étape `Package.resolved` en CI ; XCUITest sur les trois formats ; aucune
  réception réelle d'événement (aucun DSN, aucun appel à Sentry).

### Revue fraîche B8 — L3-T15 (n°2)

_À compléter par le relecteur (contexte vierge) : verdict, ce qui a été vérifié, constats, conditions avant merge._

## Intégration de L3-T13, L3-T15 et L2-T10 (vague 5, 16/11/2026) — fusions et vérifications locales

### Fusions

- Branche `feat/ios-vague5` depuis `origin/main` (`dc4131e8`, dont #1132 hors `ios-native/`), fusions `--no-ff`, sans
  rebase ni squash, dans l'ordre : `lot3/l3-t13-v3` (`0a462e05`) → `26e509f4` ; `lot3/l3-t15-v3` (`7fda4df3`) →
  `2ee0830b` ; `lot2/l2-t10-v3` (`7fb0479a`) → `0da9b1f7`.
- Base commune réelle des trois tranches : le lot 2 (`bc533bcf`), squash-mergé dans `main` en `7e451e7d` avec un arbre
  identique. Pour T13, git a pris `6242af3b` comme base, d'où deux conflits artificiels (`ios-swift-ci.yml`,
  `project.pbxproj`) résolus par le côté T13 ; contrôle : l'arbre fusionné diffère de T13 par les seuls cinq fichiers de
  #1132 et de `main` par les seuls 37 fichiers de T13. T15 et T10 fusionnent ensuite sur la base `bc533bcf`.
- Conflits résolus en gardant les deux côtés :
  - `DECISIONS_LOT3.md`, `REVUES_LOT3.md` (T15) : sections T13 et T15 ajoutées au même endroit, gardées toutes deux ;
  - `ios-swift-ci.yml` (T10) : commentaire des éclats du lot 3 réunissant `DemoLiensLot2Tests` (« lot3-inscription »,
    revue B8 n°1 de L2-T10, M1) et `DemoPaiementsTests` (« lot3-revenus », T13) ; `-only-testing`, `-skip-testing` du
    socle et classes du résumé fusionnés sans conflit, chacun avec ses deux classes ;
  - `MainTabView.swift` (T10) : documentation des deux tranches ; code fusionné sans conflit (`sectionRevenus` de T13,
    `destinationsMonEspace` et jetons de présentation de T10, deux branches de `presenter`) ;
  - `CentreNotifications.swift` (T10, `estPresentable`) : écrans du lot 2 présentables (T10) et Revenus « Paiements à
    confirmer » présentable (T13) ;
  - `DestinationLienTests.swift` (T10) : décomptes du corpus recalculés sur les deux tranches (natifs 461 + 32 (T13) +
    127 (T10) = 620 ; renvois 429 − 32 − 127 = 270 ; total 890 inchangé) ;
  - `project.pbxproj` : jamais fusionné à la main, régénéré par `xcodegen generate --spec project.yml` après chaque
    fusion (identique à la fusion après T13 et T15).
- Tables de routage : `PAIEMENT_RECU` et `PAIEMENT_RECLAME` (même chemin `?tab=paiements`, `PushRouting`) mènent à la
  section native de T13 ; `CONTRAT_*`, `DPAE_*`, `/contrat/*`, `/soignant/presences*` et `/soignant/mes-documents` aux
  écrans de « Mon espace » de T10 (`DestinationLien.ecranNatifLivre`, `CibleNotification`, `PushTapIntentTests`,
  `DeepLinkIntentTests`, `CentreNotificationsTests`, `DestinationLienTests`).
- B9 paiements (T13) : go humain écrit de Gabrielle du 16/11/2026, transmis par le coordinateur : « continue, tu as mon
  go pour les paiements ». Définitions live des deux RPC relues en lecture seule le même jour (`DECISIONS_LOT3.md`,
  section T13). Aucun texte juridique nouveau dans la vague.

### Vérifications locales (pointe `0da9b1f7`, Xcode 16.4, Swift 6.1.2 ; la CI tourne Xcode 26.4.1, iOS 26.2)

- `swift test -Xswiftc -strict-concurrency=complete` : **JoleneCore 1 743 tests, 0 échec, 0 ignoré**, 0 avertissement ;
  **JoleneSupabase 488 tests, 0 échec, 0 ignoré**, 0 avertissement (« CoreData: error: Failed to create
  NSXPCConnection » : bruit du bac à sable, sans échec). `.build` supprimé.
- `xcodegen generate --spec project.yml` : aucun diff. `xcodebuild build-for-testing` (schéma `Jolene`, Debug,
  simulateur dédié `jolene-v5` iPhone 16 / iOS 18.6, `-derivedDataPath` dans le worktree, sans signature) : **TEST BUILD
  SUCCEEDED**, 0 avertissement de nos sources (seules les notes d'`appintentsmetadataprocessor`) ; `Package.resolved` de
  l'app inchangé après la résolution SPM d'Xcode 16.4.
- XCUITest ciblés, iPhone portrait (`-parallel-testing-enabled NO`, comme la CI) : **38 tests, 35 réussis, 3 échecs,
  0 ignoré** — `DemoLiensLot2Tests` 8/8, `DemoPaiementsTests` 4/4, `DemoRevenusTests` 8/8, `DemoAccueilTests` 3/3,
  `DemoPushTests` 12/15. Durées locales (indicatives) : `DemoLiensLot2Tests` 104 s, `DemoPaiementsTests` 112 s,
  `DemoRevenusTests` 156 s.
  - Les trois échecs (`testAppareilAutoriseTokenEnregistrePuisDeconnexion`, `testAppareilNonDemandeCarteEtActivationAuTap`,
    `testPrePromptPlusTard`) sont **antérieurs à la vague** : contre-épreuve sur `main` (`dc4131e8`, mêmes sources
    `ios-native/` que `bc533bcf`), même simulateur, les trois mêmes tests échouent de la même façon (3/3) ; ils étaient
    verts en CI sur `bc533bcf` (run 43400770161, iOS 26.2). Mécanisme : `aucuneCarteDansLeHub` amène le hub en bas
    (`compte-suppression-info`), puis `prefsOuvrirEntree` touche de nouveau l'onglet Profil et `scrollTo` cherche
    `profile-preferences-notifications` vers le bas ; sur iOS 18.6, l'entrée, restée au-dessus, n'apparaît jamais dans
    l'arbre d'accessibilité (cellules hors écran d'une `List`) pendant les 40 glissements vers le bas. Seuls
    les tests qui enchaînent ces deux étapes échouent (`testAppareilRefuse`, sans l'étape du bas, réussit). Défaut de
    TEST, hors du périmètre de la vague, non corrigé ici ; suivi proposé : remonter le hub (ou chercher vers le haut)
    avant `prefsOuvrirEntree`.
- Gardes Node : étape « Garde de livraison mobile » de `validate-pr.yml` (six fichiers) **248 réussis, 0 échec** ;
  `ios-swift-ci-eclats.node.mjs` 6/6 ; `ios-native-testflight.node.mjs` 55/55 ; `check-rpc-contracts.node.mjs` 57/57 ;
  `check-rpc-contracts-lot3.node.mjs` 30/30. `check-rpc-contracts.mjs` : 47 RPC, aucune dérive.
  `export-demo-fixtures.mjs --check` : identique (19 fichiers).
- Hors `ios-native/` : `tsc -b` (TypeScript 5.8.3 du dépôt) sans erreur ; `npm run test:guards` : 17/17.
- Éclats de `ios-swift-ci.yml` : onze éclats à 30 min chacun, build 25 min, étape `Package.resolved` 2 min :
  25 + 2 + 11 × 30 = 357 ≤ 360 (plafond du job). « lot3-inscription » mesurait 4,9 / 9,0 / 8,7 min au run 43400770161
  avant `DemoLiensLot2Tests` ; « lot3-revenus » porte maintenant `DemoRevenusTests` (8) et `DemoPaiementsTests` (4).
- Simulateur `jolene-v5`, DerivedData et `.build` supprimés à la fin. Aucun appel backend, aucun secret, aucun workflow
  déclenché à la main.

### Reste à prouver

- CI iOS trois formats (iphone, ipad-portrait, ipad-landscape), `skipped = 0`, dont les éclats « lot3-revenus »
  (`DemoPaiementsTests`) et « lot3-inscription » (`DemoLiensLot2Tests`) sous 20 min. Le dernier run de `main`
  (43889328109, `7e451e7d`) avait UI — iphone rouge à partir de l'éclat « pointage » (chaque éclat arrêté à 30 min, aucun
  xcresult), ipad verts.
- Premier build Sentry sous Xcode 26.4.1 et étape « Package.resolved de l'app inchangé » en CI.
- Revue fraîche B8 n°2 de L3-T15 (sur la PR).
- Recette appareil (T12, T17) ; STAGING (T16).

### Revue fraîche B8 de la vague 5 (L3-T15 n°2 comprise) : A_CORRIGER, corrections (16/11/2026)

Verdict du relecteur à contexte vierge, sur la tête `9191d779` (commentaire 6928639814 de la PR #1133) : **A_CORRIGER**.
Constats : 0 bloquant, 1 majeur, 3 mineurs. Les corrections sont des commits locaux de `feat/ios-vague5`, poussés avec le
correctif du gel iPhone en CI (`fix/ios-gel-iphone-ci`) pour n'occuper les machines macOS qu'une fois.

- **M1 — l'étape « Package.resolved de l'app inchangé » échouait sous Xcode 26.4.1.** Cela touchait iPad portrait et
  paysage au run 43948577842, dont les journaux ont été perdus à l'annulation. Cause, relue dans les manifestes de
  sentry-cocoa `4e1e4ba9` : `Package@swift-6.2.swift` et `Package@swift-6.1.swift` déclarent sans condition KSCrash
  (`18a633de…`), utilisé seulement sous le trait `V10`. SwiftPM 6.2 l'épingle quand même, SwiftPM 6.1 (Xcode 16.4) non
  (hypothèse RÉFUTÉE au 3ᵉ tour par l'artefact du run 43959073553 : aucun des deux n'épingle KSCrash).
  Corrections :
  - pin `kscrash` ajouté au `Package.resolved` de l'app, `originHash` inchangé (retiré au 3ᵉ tour : pin ajouté à la
    main, sur l'hypothèse réfutée) ;
  - l'étape se diagnostique seule : diff imprimé, fichier résolu, diff et version d'Xcode copiés, puis échec dans tous
    les cas. L'étape suivante publie, sur échec seulement, l'artefact `package-resolved-<format>-<sha>`. Correctif
    documenté : committer ce fichier ;
  - TestFlight : même toolchain, même clé de cache, `-onlyUsePackageVersionsFromResolvedFile` sur les deux résolutions
    (nouvelle garde dans `ios-native-testflight.node.mjs`) ;
  - `SENTRY_IOS.md` §1 : KSCrash est épinglé mais jamais lié à l'app (« épinglé » réfuté au 3ᵉ tour). Le produit `Sentry` est le binaire plus
    `SentryCppHelper`, et seule la variable `SDK_V10=1` lierait KSCrash. Le fichier de référence est celui d'Xcode
    26.4.1.

  **Non prouvé localement** : que la CI ne réécrive plus `originHash`, ni qu'Xcode 16.4 ne retire pas le pin en local.
  L'étape le dira, artefact à l'appui.
- **m1 — socle** : il porte maintenant `if: always() && steps.build.outcome == 'success'`, comme les dix autres
  éclats. Délais : 25 + 1 (vérification) + 1 (artefact) + 11 × 30 = 357 ≤ 360, marge inchangée.
- **m2 — retrait de l'identifiant au début de `signIn`** : `TemoinConnexion` relève les identifiants au moment même de
  l'appel `AuthPort.signIn`. Le test de la connexion refusée l'exige désormais, et un nouveau test couvre la connexion
  depuis un espace prêt (même compte, puis compte bloqué). Contre-épreuve : avec la ligne 119 de `SessionStore.swift`
  commentée, 6 assertions échouent dans ces deux tests ; avec la ligne restaurée, les 31 `CrashReportingTests` passent.
- **m3 — `CrashScrubber`** (tests d'abord : 4 tests, 60 assertions rouges) :
  - adresses à partie locale ou domaine non ASCII ;
  - noms `otp` et `otp_code` (dont `p_otp_code`) ;
  - `p_code` (code QR de pointage) ;
  - nombre sous un nom sensible en JSON et en description Swift. Dans un dictionnaire, un nombre sous la clé exacte
    `code` reste conservé ;
  - mot coupé par la troncature, retiré en entier.

  Test de durée vert : de 0,6 à 6,0 ms par texte, avec quatre textes adverses de plus.

Vérifications locales (Xcode 16.4, Swift 6.1.2 ; aucun build Xcode, la machine étant occupée par un autre agent) :

- `swift test -Xswiftc -strict-concurrency=complete` : JoleneCore **1 748 tests, 0 échec**, 0 avertissement ;
  JoleneSupabase **488 tests, 0 échec**, 0 avertissement ;
- « Garde de livraison mobile » (six fichiers de `validate-pr.yml`) : **249 réussis, 0 échec** (248 + la garde
  TestFlight de M1) ;
- `ios-swift-ci-eclats.node.mjs` **8/8** (6 + 2), `ios-native-testflight.node.mjs` **56/56** ;
- dix mutations du workflow et du `Package.resolved`, toutes tuées par `ios-swift-ci-eclats.node.mjs` : socle sans
  condition, `exit 1` retiré, `continue-on-error`, artefact toujours publié, mal nommé ou déplacé, copie retirée, délai
  de 5 min, pin `kscrash` retiré ou changé ;
- étape de vérification rejouée en local, sans dérive puis avec : code 0, puis code 1 avec diff imprimé et trois
  fichiers copiés ;
- `Package.resolved` : JSON valide, identités dans l'ordre alphabétique, format d'Xcode. `.build` supprimés.

Reste à prouver : CI trois formats sur la tête poussée (étape `Package.resolved` verte, `skipped = 0`), puis revue B8
limitée à ce delta.

### Revue fraîche B8 de la vague 5, 3ᵉ tour (delta 9191d779..6a145748) : A_CORRIGER, correction de M1 (16/11/2026)

- Verdict : A_CORRIGER, 1 majeur, 1 mineur (issuecomment-6930121681). Branche `fix/ios-gel-iphone-ci` (gel iPhone) jugée
  conforme : aucun masquage d'échec, script borné et sans secret, plafond 357/360 min, bouton « OK » sans effet métier
  ni texte juridique, flux de signature OTP inchangé.
- **M1 (corrigé)** : l'hypothèse « SwiftPM 6.2 épingle KSCrash » était fausse. L'artefact `package-resolved-*-6a145748…`
  du run 43959073553 (Xcode 26.4.1, 17E202) montre l'inverse : Xcode 26.4.1 élague `opentelemetry-swift-core` (trait
  `OpenTelemetry` de supabase-swift, désactivé) et `swift-atomics` (sa dépendance), qu'Xcode 16.4 épingle, et il
  recalcule `originHash` (`97a49726…`) ; aucune des deux versions d'Xcode n'épingle `kscrash` (pin ajouté à la main au
  2ᵉ tour). Le `Package.resolved` versionné est désormais copié tel quel de l'artefact ; les gardes
  `ios-swift-ci-eclats.node.mjs` et `ios-native-testflight.node.mjs` exigent l'absence des trois pins et cet
  `originHash` ; `SENTRY_IOS.md` §1 est corrigé.
- **m1 (suivi, non bloquant)** : `CrashScrubber` laisse passer un jeton nu non numérique après `code:` (`code: ABC123`,
  `code: 12AB34` → partiellement masqué). Impact faible (codes OTP et de pointage à six chiffres). À traiter dans une
  prochaine tranche : masquer le jeton nu entier après `:` sous un nom sensible.
- Reste à prouver : CI UI verte sur les trois formats avec `skipped = 0`, puis revue B8 n°4 limitée à ce delta.

### Revue fraîche B8 de la vague 5, 4ᵉ tour (delta 6a145748..950214f6) : A_CORRIGER, textes corrigés (17/11/2026)

- Verdict : A_CORRIGER, 0 bloquant, 1 majeur, 1 mineur, tous de texte (issuecomment-6930436937). `Package.resolved`
  identique octet pour octet à l'artefact CI (3 formats identiques), gardes justes (elles rougissent sur les deux
  anciennes versions).
- **M1-bis (corrigé)** : l'ancienne hypothèse « SwiftPM 6.2 épingle KSCrash » subsistait dans `SENTRY_IOS.md` (§ version,
  titre KSCrash, paragraphe « Package.resolved de référence », vérifications), le commentaire de l'étape de
  `ios-swift-ci.yml` et celui du test TestFlight. Réécrits selon le constat de l'artefact.
- **m2 (corrigé)** : Xcode 16.4 n'a jamais épinglé KSCrash (10 pins en `149035c9`, sans `kscrash`) : le pin avait été
  ajouté à la main. L'écart réel porte sur `opentelemetry-swift-core` (trait `OpenTelemetry` de supabase-swift) et
  `swift-atomics` (sa dépendance). Textes alignés (`SENTRY_IOS.md`, commentaire et message du test des éclats, cette
  revue).
- Aucun changement du `Package.resolved` ni des assertions : delta de texte uniquement. Preuve CI iOS portée par le run
  du commit précédent (`950214f6`), code identique.

### CI iOS du commit 950214f6 (run 43962293492) : iPhone vert, deux gestes perdus sur iPad (17/11/2026)

- **UI — iphone : vert** (11 éclats, `skipped = 0`) : premier run iPhone vert depuis le gel du 16/11 ; le correctif
  (« OK » du pavé numérique, veilleur du simulateur) tient.
- **UI — ipad-landscape** : 1 échec sur 1 964, `DemoPushTests.testPrePromptDeuxiemeSessionPuisActiver` (éclat
  lot3-push). Journal d'activité du xcresult : « Se connecter » touché (événement synthétisé sur le bouton
  entièrement visible, 5 s après le dernier défilement), puis 30 s sans envoi ni erreur ; capture d'échec : mot de
  passe saisi, focus toujours sur le champ. Aucun gel constaté par le veilleur. Test vert sur iPhone et iPad portrait,
  vert en paysage sur `main` (run 43889328109) et sur la PR #1121 (run 43935117534).
- **UI — ipad-portrait** : 1 échec sur 1 964, `DemoExplorerTests.testEtatVideGardeActualiserACoteDeLActionSecondaire`
  (éclat socle) : curseur du rayon parti de 50 km, resté à « Rayon : 15 km » au lieu de 5 km après le glissement.
  Vert sur les deux autres formats et sur `main`.
- Aucun des deux tests ni leurs écrans ne sont modifiés par la vague 5 : gestes synthétisés perdus par le simulateur.
  Rattrapage borné dans `UITestSupport.swift`, la preuve restant l'assertion :
  - `toucherSeConnecter(_:_:sessionPrete:)` (20 aides de connexion des tests démo) : un toucher resté sans effet
    (écran de connexion inchangé, bouton toujours actif — il se désactive dès l'envoi —, aucune erreur) est rejoué
    une seule fois après 8 s, et consigné ; un formulaire envoyé n'est jamais renvoyé ;
  - `dragSliderPastMinimum(_:)` : glissement rejoué depuis la nouvelle position du pouce, trois au plus, tant que le
    curseur n'est pas à sa borne basse ; chaque reprise est consignée ; la valeur reste exigée par l'appelant.
- Attente avant rejeu : `attendreSansEchec` (5ᵉ tour, M1 ; remplace `devientVrai`, qui passait par un `XCTWaiter`
  brut), réservée au choix de rejouer un geste.

### Revue fraîche B8 de la vague 5, 5ᵉ tour (delta 950214f6..b37b8d95) : A_CORRIGER, corrigé (17/11/2026)

- Verdict : A_CORRIGER, 0 bloquant, 2 majeurs, 5 mineurs (issuecomment-6934874992). Textes de a3cc0963 conformes ;
  pas de double envoi possible (`LoginScreen` désactive le bouton pendant l'envoi) ; 20 appels inchangés en description
  et en condition.
- **M1 (corrigé)** : `devientVrai` (attente `XCTNSPredicateExpectation` brute) sortait la transition connexion → session
  du décompte, des budgets de blocage (15 s, 60 s à froid) et de la trace de `require` : un gel de plus de 15 s juste
  après la connexion aurait pu passer. `require` repose désormais sur un corps commun `attendre` ; `attendreSansEchec`
  en est la variante qui rend `false` sur condition fausse, mais échoue toujours sur budget de blocage dépassé, trace
  comprise (issue « condition fausse au terme du délai, sans échec (l'appelant décide de la suite) », libellé neutre
  depuis le 6ᵉ tour, m1), avec le fichier et la ligne de l'appelant. `devientVrai` est supprimé.
- **M2 (corrigé)** : chaque rejeu est consigné par `consignerRejeu`, qui joint
  `<préfixe>-attente-bloquee-<Fichier>-<ligne>.txt` (lignes « Attente », « Appelant », « Issue »), relevé par la section « Attentes bloquées absorbées » de la CI avec une
  annotation par appelant, même dans un job vert, comme `DemoPointageUITestCase.basculer`.
- **m1 (corrigé)** : `toucherSeConnecter` garde 30 s décomptées au total (8 s de fenêtre, puis 22 s de `require`).
- **m2 (corrigé)** : en-tête de `UITestSupport.swift` aligné (`require` ou `attendreSansEchec`).
- **m3, m4, m5 (corrigés)** : phrase sur `originHash` de ce journal, message du test TestFlight (« kscrash jamais
  épinglé »), mentions « réfutée » dans la section du 2ᵉ tour.

### Revue fraîche B8 de la vague 5, 6ᵉ tour (delta b37b8d95..8bef3499) : CLÔTURABLE (17/11/2026)

- Verdict : CLÔTURABLE, 0 bloquant, 0 majeur, 4 mineurs (issuecomment-6935051890). M1 et M2 du 5ᵉ tour corrigés ;
  `require` inchangé pour ses appelants ; aucun double envoi de connexion possible.
- Mineurs traités dans la PR de suivi (pas de poussée sur #1133, qui aurait relancé sa CI) :
  - **m1** : issue neutre « condition fausse au terme du délai, sans échec (l'appelant décide de la suite) »
    (`traceUncharged`) : aucun geste n'est rejoué quand le bouton est désactivé, qu'une erreur est affichée, ou au
    3ᵉ glissement.
  - **m2** : le budget de blocage vaut pour chaque attente (15 s, 60 s à froid), écrit dans le doc de
    `toucherSeConnecter` : un gel au-delà du budget échoue toujours ; deux blocages absorbés peuvent cumuler deux budgets.
  - **m3** : relevé CI. Ligne « Nature : geste rejoué » jointe par `consignerRejeu` ; l'étape annonce « Geste rejoué »
    sans temps non décompté ni budget, compte rejeux et attentes à part, et signale une trace sans champ lisible.
    `DemoPointageUITestCase.basculer` passe par `attendreSansEchec` et `consignerRejeu`, au nom de l'appelant : sa
    trace en texte libre sortait en « « ? », ? non décomptées » au run 43995728137.
  - **m4** : « chaque rejeu est consigné par `consignerRejeu`, qui joint … » (section du 5ᵉ tour).
- Suivi du 3ᵉ tour, m1 (`CrashScrubber`), dans la même PR : dans une description Swift, le jeton nu qui suit un nom
  sensible est masqué en entier (`code: ABC123`, `code: 12AB34`, `code: Optional(A1B2C3)`, lettres non ASCII
  comprises), jusqu'au premier blanc ou signe hors jeton ; noms voisins inchangés (`errorCode`, `status_code`,
  `error_code`, `codePostal`, `p_code_postal`). Test d'abord (15 assertions rouges), puis `CrashScrubberTests` 31/31 et
  JoleneCore 1 749 tests, 0 échec, en concurrence stricte ; test de durée sur 8 000 caractères adverses toujours vert.

### CI iOS de 8bef3499 (run 43995728137) : course du bandeau « vérification en cours », relance ciblée (17/11/2026)

- Tentative 1 : iPad portrait et paysage verts ; iPhone 1963 réussis, 1 échoué, 0 ignoré.
  `DemoDocumentsTests.testEnvoiIncertainReconcilieSansSecondEnvoi` (l.136) : « La ligne relue donne la vérification en
  cours — condition fausse à chacune des 7 évaluations sur 15,0 s décomptées ».
- Cause : course du test, pas de l'app. Le bandeau `documents-envoi-issue` est masqué dès le verdict relu
  (`issueAffichee`) ; en démo le verdict arrive à la relecture de suivi suivante (5 s). La fermeture de la feuille sur
  un simulateur lent a couvert la fenêtre. Course présente depuis le lot 2 (#1131) ; #1133 ne touche ni le suivi ni le
  bandeau, et le même test passe sur les deux iPad.
- Décision : relance du seul job iPhone (tentative 2, issuecomment-6939136875) ; correction dans la PR de suivi :
  `attendreIssueVerificationOuVerdict` attend le bandeau OU le verdict, exige le texte du bandeau quand il est observé
  (lu dans le même instantané que sa présence) et laisse la preuve du texte et du masquage à
  `PresentationJustificatifsTests`. Même correction pour `testTeleverserLeDiplomeHeicPuisVerifie`, exposé à la même
  fenêtre. Les preuves « 1 envoi · 1 vérification » et « Vérifié ✅ » restent exigées.
- Tentative 2 (iPhone seul) : 1964 réussis, 0 échoué, 0 ignoré sur les trois formats ; #1133 mergée le 17/11.

### Revue B8 de #1136 (suivi vague 5, 17/11/2026) : NON CLÔTURABLE, deux bloquants corrigés

- **B1** (`CrashScrubber`, régression du suivi du 3ᵉ tour) : la règle des descriptions Swift passait avant les règles
  d'adresse e-mail et d'IBAN. Son jeton nu s'arrête au premier blanc ou à l'arobase : `iban: FR76 1732 8844 …` laissait
  `1732 8844 …` en clair, `email: jane.doe@example.com` laissait `@example.com`. Correction : adresses et IBAN sont
  masqués avant la règle Swift, dont le jeton nu ne reprend pas `[masqué]`. Tests d'abord (12 échecs sur l'ancienne
  version), puis `CrashScrubberTests` 33/33.
- **B2** (`attendreIssueVerificationOuVerdict`) : pour le diplôme remplacé, déjà « Vérifié ✅ », la branche « verdict »
  pouvait être vraie sur l'état d'avant (dossier pas encore relu) : l'aide ne prouvait rien. L'appelant fournit
  désormais `verdictFrais`, preuve d'un verdict rendu après cet envoi : pour le diplôme, l'ouverture de la feuille
  suivante (que seul le verdict VERIFIE de cet envoi déclenche, la feuille du diplôme étant fermée) ; pour la pièce
  d'identité, « Vérifié ✅ » après un état d'avant « Rejeté », désormais vérifié avant l'envoi.
- Mineurs : **m1** `nil` seul reste lisible (`code: nil`) ; **m2** `%` fait partie du jeton nu (`abc%2Bdef`).
  `:` reste hors du jeton (`code: 12:34:56` garde `:34:56`, une heure, pas un secret). **m3** non retenu : le test du
  diplôme exige bien « 1 envoi · 1 vérification » (`DemoDocumentsTests`, après la feuille suivante).
- Revue delta (commit 174a535f) : B2 et la régression B1 confirmés corrigés ; **B1bis** : la règle IBAN, désormais
  avant la règle Swift, masquait le seul début d'un jeton qui ressemble à un IBAN (`tokenHash: Ab12cdEFghIJkl+/xyz==`
  → `[masqué]+/xyz==`). Le jeton nu reprend maintenant le marqueur déjà posé et sa suite (`tokenHash: "[masqué]"`).
  Test d'abord (4 échecs), puis `CrashScrubberTests` 34/34 et JoleneCore 1 752 tests, 0 échec.
