# Migration des clés d'API Supabase legacy vers publishable et secret

> Rédigé le 08/12/2026. Inventaire de la production relevé le même jour, en lecture seule
> (liste des Edge Functions, catalogue Postgres, `cron.job`, noms des secrets Vault, dépôt).
> **Aucune bascule en production sans le go explicite de la fondatrice** : le sujet relève de
> l'authentification (B9). Chaque lot ci-dessous part en PR séparée et attend ce go avant merge.
>
> **Mise à jour du 10/12/2026.** Sonde exécutée (§ 2.2). Lots A et B livrés dans une même PR,
> tels que décrits au § 3.1. Points 1 et 3 du § 5 tranchés : ordre et dates acceptés, clé `default`
> unique pour ce premier passage.
>
> **Mise à jour du 14/12/2026.** Lots A et B contrôlés en production (§ 3.2, contrôle préalable).
> Lot C livré tel que décrit au § 3.2 : `apikey` ajouté à côté du Bearer, qui reste envoyé.
> Lot D livré le même jour (§ 3.3), puis lot E (§ 3.4) : aucun client relevé n'envoie la clé
> `anon`, et le préflight mobile la refuse désormais.

Source : guide Supabase « Migrating to publishable and secret API keys »
(<https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys>) et « Securing Edge
Functions » (<https://supabase.com/docs/guides/functions/auth>). Points retenus :

- `anon` est remplacée par la clé **publishable** (`sb_publishable_…`), `service_role` par la clé
  **secret** (`sb_secret_…`). Les deux types coexistent : on bascule client par client.
- Les nouvelles clés ne sont pas des JWT. Elles vont dans l'en-tête `apikey`. Envoyées en
  `Authorization: Bearer`, elles sont refusées (« Invalid JWT ») partout où la plateforme vérifie
  un JWT, en particulier le `verify_jwt` des Edge Functions, qui ne connaît que les clés legacy.
- Les Edge Functions reçoivent `SUPABASE_PUBLISHABLE_KEYS` et `SUPABASE_SECRET_KEYS` (JSON indexé
  par nom, la clé créée d'office s'appelle `default`) à côté des variables legacy
  `SUPABASE_ANON_KEY` et `SUPABASE_SERVICE_ROLE_KEY`.
- Une clé secret renvoie 401 avec un User-Agent de navigateur.
- Les clés legacy fonctionnent **jusqu'à la fin de 2026**. Leur désactivation (Dashboard → Settings →
  API Keys) est **réversible** : on peut les réactiver si un client oublié casse.
- Connexions Realtime publiques (sans session) limitées à 24 h avec les nouvelles clés.
- Les jetons de session des utilisateurs restent signés par le secret JWT du projet. Passer aux
  « JWT signing keys » est une migration séparée, hors de ce plan.

## 1. Staging — fait le 08/12/2026 (PR de cette branche)

Le projet staging (`mejpriaetwgtcstbgfid`) ne présente plus de clé `anon` ni `service_role` :
c'est l'état cible de la production, d'où le check « comptes » rouge depuis le 28/11.

- `scripts/ci/prepare-staging-api-env.mjs` lit `/v1/projects/{ref}/api-keys?reveal=true`, retient
  la clé publishable et la clé secret actives nommées `default` (`scripts/ci/cles-api-supabase.mjs`),
  les masque (`::add-mask::`) et les expose sous `STAGING_SUPABASE_PUBLISHABLE_KEY` et
  `STAGING_SUPABASE_SECRET_KEY`. Les anciens noms ne sont plus écrits : un consommateur oublié
  échoue au lieu d'envoyer une clé non-JWT en Bearer.
- Avant les clés, le script lit l'état du projet et nomme la cause d'un refus (projet en pause,
  statut inattendu, clés absentes ou désactivées, décompte par type), sans jamais imprimer de valeur.
- Les consommateurs de ces variables (fixtures Connect, F1, auth front, candidatures, tableau de
  bord, charge k6, spec Playwright `e2e/staging/comptes.spec.ts`) envoient la clé dans `apikey`
  seulement ; un Bearer ne porte plus qu'un jeton de session obtenu par Supabase Auth.
- `deploy-supabase-staging.yml` écrit dans le secret Vault `service_role_key` du staging la clé
  secret `default` (lue avec `reveal=true`), comme en production, au lieu de chercher `service_role`.
- Un statut `ACTIVE_UNHEALTHY` n'arrête pas les jobs : il est signalé par un avertissement.

Restent sur les clés legacy côté staging (hors de cette PR) :

| Outil | Dépendance | Suite |
|---|---|---|
| `scripts/ci/psc-staging-diagnostic.mjs` (`psc-staging-diagnostic.yml`, `recette-fournisseurs-preflight.yml`) | exige le JWT `service_role` legacy pour appeler une fonction Edge de diagnostic | Dépend du code Edge : lots A et B, puis bascule du script sur la clé secret en `apikey`. |
| `scripts/mobile/staging-lot5-fixture.mjs` (`ios-swift-lot5-staging.yml`) | exige `anon` et `service_role`, même pour l'action `acces` ; envoie `Bearer <clé>` à défaut de jeton | Chantier iOS du lot 5. Un témoin y envoie volontairement la clé publishable en Bearer, comme l'app sans session. |
| `ios-swift-staging.yml` (sonde d'inscription) | clé publishable en `apikey` **et** en `Authorization: Bearer`, comme supabase-swift sans session | Toléré par Auth aujourd'hui ; à garder tel quel tant que l'app fait de même. |

- Préalable constaté le 08/12 : l'hôte du staging ne résout plus (projet gratuit vraisemblablement
  mis en pause après inactivité). Le check « comptes » ne peut passer qu'une fois le projet restauré
  (Dashboard → projet staging → Restore project).

## 2. Inventaire de la production (`flripxtsyegjshnhzjkz`) au 08/12/2026

### 2.1 Clés présentes

| Type | Nom | État |
|---|---|---|
| legacy | `anon` | active |
| publishable | `default` | active |
| legacy | `service_role` | active (non listée par l'outil de lecture des clés publiques, présumée) |
| secret | `default` | active (le secret Vault `service_role_key` est au format `sb_secret_`) |

### 2.2 Edge Functions — point à établir avant tout

80 fonctions déployées, dont 6 en `verify_jwt = true` : `admin-invoke`, `chorus-pro-verify`,
`copies-bulletins`, `finalize-etablissement-proof-upload`, `verify-justificatif-fonction`,
`verify-piece-identite-etab` (identique à `supabase/config.toml`).

| Usage dans `supabase/functions` | Répertoires | Effet de la désactivation legacy |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` (client admin, appels internes, comparaisons) | 73 (dont `_shared`) | **Panne générale si la variable contient la clé legacy** : tout client admin créé avec elle serait refusé. |
| `SUPABASE_ANON_KEY` (clients au nom de l'utilisateur, comparaisons) | 26 (dont `_shared`) | Sans effet si la variable contient déjà la clé publishable (constat du 12/06, ci-dessous). |
| `SUPABASE_SECRET_KEYS` / `SUPABASE_PUBLISHABLE_KEYS` (variables de la plateforme) | 1 (`_shared/cron-service-auth.ts`, clés nommées `automations`, `cron` ou `default`) | — |
| `SUPABASE_SECRET_KEY` / `SUPABASE_PUBLISHABLE_KEY` (secrets posés à la main) | 8 (dont `_shared`) | Dépend de la présence de ces secrets en production, non vérifiable par les outils de lecture. |

**Contenu réel des variables legacy, à établir avant le lot A.** Deux constats du dépôt divergent :
`e2e/flows/verification-adeli-documents.spec.ts` consigne qu'au 12/06/2026, en production, le
runtime Edge injectait dans `SUPABASE_ANON_KEY` la clé **publishable** ; `CLAUDE.md` (Sprint 12-A)
dit que `SUPABASE_SERVICE_ROLE_KEY` y restait le **JWT legacy**. Si les deux variables portent déjà
les nouvelles clés, la désactivation ne touche presque pas les Edge Functions et le lot A se réduit
à lire explicitement `SUPABASE_SECRET_KEYS` / `SUPABASE_PUBLISHABLE_KEYS`. Sinon, le lot A est le
préalable de tout. Mesure : une sonde qui ne renvoie que le **préfixe** de chaque variable
(`sb_secret_`, `sb_publishable_` ou `eyJ`), jamais sa valeur, d'abord sur le staging puis en
production.

**Résultat de la sonde (10/12/2026, workflow `sonde-cles-edge.yml`).** La sonde ne déploie rien :
elle compare, par l'API de gestion, l'empreinte de chaque secret Edge à celle de chaque clé du
projet, et ne publie que des catégories. C'est la vue de l'API de gestion sur les secrets du
projet, pas une lecture faite depuis l'intérieur d'une fonction.

| Variable du runtime Edge | Staging | Production |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | clé secret `default` | clé secret `default` |
| `SUPABASE_ANON_KEY` | clé publishable `default` | clé publishable `default` |
| `SUPABASE_SECRET_KEYS` | dictionnaire, nom `default` | dictionnaire, noms `default` et `service_role_key` |
| `SUPABASE_PUBLISHABLE_KEYS` | dictionnaire, nom `default` | dictionnaire, nom `default` |
| `SB_SECRET_KEY` (posé à la main) | absent | clé legacy `service_role` |
| `SB_PUBLISHABLE_KEY` (posé à la main) | absent | clé publishable `default` |
| `SUPABASE_SECRET_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `CRON_AUTOMATIONS_SECRET`, `CRON_SECRET`, `JOLENE_CLES_LEGACY` | absents | absents |

Conséquences :

- Les deux variables d'origine portent **déjà** les nouvelles clés, sur les deux projets. L'énoncé
  de `CLAUDE.md` (Sprint 12-A) était périmé ; le constat du 12/06 était juste. La désactivation
  des clés legacy ne coupe donc pas les clients d'administration des fonctions, et le lot A ne
  change aucune valeur lue : `SUPABASE_SECRET_KEYS.default` et `SUPABASE_SERVICE_ROLE_KEY` sont
  la même clé.
- La production a **deux** clés secret (`default` et `service_role_key`). La sonde ne dit pas
  laquelle le Vault garde sous `service_role_key`. Le contrôle d'appel de service accepte donc
  tous les noms du dictionnaire et lit en plus le Vault (§ 3.1).
- En production, `SB_SECRET_KEY` porte la clé legacy `service_role`. C'est par elle que la CI
  (Playwright, clé legacy résolue par l'API de gestion) est aujourd'hui reconnue comme appel de
  service. Ce secret Edge est à retirer au lot G, après le lot D.
- Sur le staging, l'API de gestion liste encore `anon` et `service_role` sans le champ
  `disabled`, alors que le § 1 les donne pour absentes. La sonde ne lit que ce champ : elle ne
  dit pas si le réglage du projet qui coupe les clés legacy est posé. À relever avant de tenir
  « le staging n'a plus de clé legacy » pour une preuve (le staging a été restauré les 08-09/12).

Points particuliers :

- **Lecture du secret de cron** : `_shared/admin-auth.ts` et plusieurs fonctions (`notif-match`,
  `notif-candidature-acceptee`, `verify-contrat-travail`, `verify-heures-externes`, `send-email`)
  valident le Bearer des crons en lisant `fn_lire_secret_cron` **avec un client admin créé à partir
  de `SUPABASE_SERVICE_ROLE_KEY`**. Si cette variable porte la clé legacy, la lecture échoue après
  la désactivation et les crons sont refusés même s'ils envoient la bonne clé.
- **Appels entre fonctions en `Bearer <service_role legacy>`** : `admin-invoke`,
  `process-externalisation-actions` (6 appels), `register-soignant`, `send-push`;
  `generate-contrat-mission-pdf` reconnaît l'appel de service par `Bearer <service_role>`.
  `admin-invoke` peut viser une fonction en `verify_jwt = true` : une clé secret y serait refusée.
- `verify-rpps` classe un appel comme public (anonyme, limité par adresse IP) quand le Bearer est
  absent ou égal à `SUPABASE_ANON_KEY` ou à `SUPABASE_PUBLISHABLE_KEY` : déjà compatible avec la
  clé publishable. `playwright-e2e.yml` garde une variable `E2E_ANON_KEY` (JWT `anon` public) héritée
  d'une ancienne version de cette logique.
- Webhooks externes (Stripe, Stripe Connect, Swan, affacturage) : `verify_jwt = false` et signature
  du fournisseur, sans clé Supabase de l'appelant. Non concernés, sauf leur client admin interne.

### 2.3 Base : crons et appels `pg_net`

Aucun Database Webhook (`supabase_functions.hooks` absente, aucun trigger HTTP). Les appels partent
de fonctions SQL et de jobs `pg_cron`. Aucune clé n'est écrite en clair dans `cron.job`.

| Chemin | Nombre | Authentification | Après désactivation legacy |
|---|---|---|---|
| `private.fn_appeler_edge_critique`, `private.fn_lancer_purge_stockage_rgpd` (9 jobs critiques + purge RGPD) | 2 fonctions | en-tête `x-jolene-cron-secret` (secret Vault `cron_automations_key`) | Indépendant des clés d'API ; dépend seulement de la lecture côté Edge (§ 2.2). |
| Jobs `pg_cron` avec `net.http_post` en ligne (`avis-parrainage-post-mission`, `digest-hebdo-soignants`, `relance-soignants-inactifs`, `sepa-auto-charge-daily`, `sync-chorus-status-hourly`, `weekly-invoicing` ; acquisition BMO et BOAMP inactifs) | 8 | `Authorization: Bearer` + secret Vault `service_role_key` (déjà `sb_secret_`) | Fonctionne aujourd'hui vers des fonctions en `verify_jwt = false`, à condition que la fonction cible sache valider la clé secret sans client legacy. |
| Fonctions SQL appelant `send-email`, `send-push`, `send-sms`, `notify-support` (triggers de contrat, DPAE, pointage, no-show, vagues urgentes, favoris, OTP de signature…) | 26 | `Authorization: Bearer` + `service_role_key` Vault, ou secret de cron | Idem : aucune cible n'est en `verify_jwt = true` (`fn_trigger_regen_pdf_immediate` lit l'URL de `generate-invoice` dans `parametres_litiges.generate_invoice_url`). |

Secrets Vault (noms et format seulement) : `service_role_key` = `sb_secret_`,
`cron_automations_key` = jeton propre à Jolene, `supabase_url`, trois secrets e-santé.

### 2.4 Applications

| Client | Clé embarquée | Statut |
|---|---|---|
| Web (`src/integrations/supabase/*.ts`, Vercel) | `VITE_SUPABASE_PUBLISHABLE_KEY`, avec la clé publishable de production en repli dans `client.ts` et `public-client.ts` | **Confirmé le 14/12 (§ 3.4)** : le bundle servi ne contient que la clé publishable de production, aucun jeton JWT en dur. |
| iOS natif (`ios-native/`) | `JOLENE_SUPABASE_PUBLISHABLE_KEY` (`Production.xcconfig`) | **Prêt** : le code refuse toute clé non `sb_publishable_` et n'envoie en Bearer que le jeton de session. |
| Android (Capacitor, bundle web + mises à jour OTA signées) | `secrets.VITE_SUPABASE_PUBLISHABLE_KEY` au build (`mobile-delivery.yml`) | **Relevé le 14/12 (§ 3.4)** : la coquille Android n'a envoyé que la clé publishable de production sur sept jours de journaux, et `scripts/prepare-mobile-secrets.mjs` refuse désormais la clé `anon`. L'archive elle-même n'a pas été ouverte. |

### 2.5 CI et outils

| Workflow | Usage | Correction |
|---|---|---|
| `deploy-supabase.yml` (3 étapes : pause/activation des crons, santé Stripe) | jusqu'au lot D : secret GitHub `SUPABASE_SERVICE_ROLE_KEY` en `apikey` **et** `Authorization: Bearer` | **Fait (lot D, § 3.3)** : clé secret `default` résolue par l'API de gestion dans chaque job ; `apikey` seul pour les RPC, `apikey` et Bearer identiques pour `stripe-config-health` (transition). |
| `playwright-e2e.yml`, `apns-probe.yml` | jusqu'au lot D : résolution par l'API de gestion **en préférant `service_role`**, repli sur le secret GitHub | **Fait (lot D, § 3.3)** : `type = secret`, nom `default`, sans repli ; même règle pour les deux scripts de maintenance des fixtures. |
| `playwright-e2e.yml` | jusqu'au lot D : `E2E_ANON_KEY` (JWT `anon` public), Bearer « public » pour `verify-rpps` | **Fait (lot D, § 3.3)** : variable retirée ; les tests reçoivent la clé publishable (déjà acceptée par `verify-rpps`). |
| Jobs staging | migrés par la PR de cette branche, sauf les trois outils listés au § 1 | — |

## 3. Ordre de bascule

Chaque lot : PR dédiée → CI verte → revue fraîche (B8) → **go de la fondatrice (B9)** → merge →
`deploy-supabase` vert → contrôle. Le staging sert de banc : il n'a déjà plus de clé legacy, donc
toute fonction qui passe en staging passe sans legacy. Préalable : le staging restauré et son Vault
réaligné par `deploy-supabase-staging.yml` (clé secret dans `service_role_key`).

| Date visée | Lot | Contenu | Contrôle de sortie |
|---|---|---|---|
| 09/12 | 0 | Restaurer le staging ; check « comptes » vert sur la PR de cette branche ; merge. | Run « comptes » vert. |
| 10/12 (fait) | Sonde | Nature des variables de clés du runtime Edge, staging puis production (§ 2.2). | Catégories notées au § 2.2 et dans la PR, jamais de valeur. |
| 10–11/12 | A — Edge, clés | Helper `_shared/cles-supabase.ts` : `cleSecrete()` lit `SUPABASE_SECRET_KEYS.default`, `clePublique()` lit `SUPABASE_PUBLISHABLE_KEYS.default`, repli legacy tant que le levier de retour (§ 4) est posé. Tous les `createClient` admin et utilisateur, et la lecture `fn_lire_secret_cron`, passent par lui. **Livré le 10/12, § 3.1.** | Tests des helpers et gardes dans `validate-pr` ; le staging ne reçoit le code qu'après le merge (§ 3.1). |
| 10–11/12 | B — Edge, appels et contrôles | Appels entre fonctions en `apikey: <secret>` (plus de Bearer de service) ; contrôles d'appel de service par `apikey` ou `x-jolene-cron-secret` (`_shared/cron-service-auth.ts` sait déjà le faire) ; `verify-rpps` et `generate-contrat-mission-pdf` alignés ; `admin-invoke` refuse explicitement une cible en `verify_jwt = true` qu'il ne peut plus appeler en service. **Livré le 10/12 avec les précisions du § 3.1** (Bearer gardé pendant la transition ; `x-jolene-cron-secret` réservé aux fonctions de cron). | Tests unitaires des helpers ; le staging ne reçoit le code qu'après le merge (§ 3.1). |
| 14/12 | A + B en production | Merge après go. | Journaux Edge 1 h puis 24 h : aucun 401/403 nouveau ; les 9 crons critiques ont répondu (`fn_controler_crons_edge_critiques`). |
| 14–15/12 | C — Base | Migration (définitions relues **en live**, garde-fous 9.0) : les 8 jobs en ligne et 24 des 26 fonctions SQL envoient `apikey` (secret Vault) **en plus** de `Authorization: Bearer`, conservé comme aux lots A et B. Aucun appel basculé vers `fn_appeler_edge_critique`. Deux fonctions restent à traiter. **Livré le 14/12, § 3.2.** | Prochain passage de chaque job ; journal `net._http_response` borné par `created` (§ 3.2). |
| 15/12 | D — CI | `deploy-supabase`, `playwright-e2e`, `apns-probe` : résolution `type = secret` / `default` via `scripts/ci/cles-api-supabase.mjs`, `apikey` seul ; remplacer la valeur du secret GitHub `SUPABASE_SERVICE_ROLE_KEY` par la clé secret, puis le supprimer au lot G. | Un déploiement complet vert. |
| 16/12 | E — Clients | Confirmer que le bundle web servi contient une clé `sb_publishable_` ; extraire la clé de l'archive Android publiée (APK/AAB et archive OTA) ; durcir `prepare-mobile-secrets.mjs` pour refuser la clé `anon`. Si une version Android en circulation embarque `anon` : publier une mise à jour OTA avant le lot F, ou reporter le lot F. | Clé de chaque client relevée et notée dans la PR (préfixe seulement). **Livré le 14/12, archive Android non ouverte, § 3.4.** |
| 16–21/12 | Observation | Journaux API : plus aucune requête avec une clé legacy (requête de journaux du § 3.4, mise au point sur la production : la lecture du staging n'est pas ouverte). | Zéro usage legacy par un client de Jolene sur 5 jours (les requêtes de tiers se lisent comme au § 3.4). |
| **22/12 (mardi, matin)** | F — Désactivation | Après go : désactiver `anon` et `service_role` legacy, par le workflow manuel `cles-legacy-supabase.yml` (§ 3.5) ou par le Dashboard (Settings → API Keys). | Parcours soignant et établissement (connexion, recherche, candidature, pointage), un cron de chaque famille, un webhook Stripe de test, iOS et Android ; journaux 1 h puis 24 h. |
| 29/12 | Date de repli | Si le lot F a été reporté. Dernière marge avant la fin de 2026. | — |
| Janvier 2027 | G — Nettoyage | Après 30 jours sans incident : retirer les replis legacy du code, supprimer le secret GitHub `SUPABASE_SERVICE_ROLE_KEY`, retirer `E2E_ANON_KEY`. Étudier ensuite la migration des JWT signing keys (séparée). | — |

### 3.1 Lots A et B tels que livrés (10/12/2026)

Une seule PR pour les deux lots : le contrôle d'appel de service (lot B) lit ses clés par le helper
(lot A), et les mêmes fichiers portent les deux changements.

**Lot A — `_shared/cles-supabase.ts`.** `cleSecrete()` et `clePublique()` lisent la clé `default`
du dictionnaire, puis la variable d'origine. Aucune fonction ne lit plus une clé par
`Deno.env.get`, à trois exceptions tenues par une garde (`tests/node/cles-supabase-edge.node.mjs`) :

| Fichier | Raison | Effet |
|---|---|---|
| `_shared/admin-auth.ts`, `delete-account`, `send-sms` | Sources figées par empreinte : garde de suppression de compte (`tests/fixtures/staging-delete-account/`) et contrat fermé des SMS du staging. Les modifier impose de réépingler ces contrats. | Lisent encore les variables d'origine, qui portent la même clé (§ 2.2). À reprendre dans une PR dédiée avant le lot G. |
| `_shared/honoraires-staging-test.ts` | Admission de test propre au staging, lecteur d'environnement injecté. | Sans effet en production. |

**Lot B — `_shared/appel-service.ts`.** Un appel de service se prouve par une clé **secrète** du
projet, présentée dans `apikey` ou en `Authorization: Bearer`, comparée par égalité stricte en
temps constant : d'abord aux clés de l'environnement (tous les noms de `SUPABASE_SECRET_KEYS`, les
variables d'origine), puis à la clé que la base garde dans le Vault (`fn_lire_secret_cron`, cache
de cinq minutes). Tout ce qu'acceptaient `admin-auth.ts` et les contrôles écrits dans chaque
fonction reste accepté. S'ajoutent le canal `apikey` et, pour les fonctions dont le contrôle ne
connaissait qu'une partie de ces clés (`set-user-claims`, `generate-contrat-mission-pdf`,
`verify-siret` ne comparaient qu'à la variable d'origine), les autres clés secrètes du projet :
les autres noms du dictionnaire, `SUPABASE_SECRET_KEY`, `SB_SECRET_KEY` et la clé du Vault.
Chacune donne déjà tous les droits sur la base. Une clé publique n'est jamais une preuve, et un
jeton d'utilisateur ne déclenche aucune lecture du Vault. Un test différentiel exécute le vrai
`admin-auth.ts` et vérifie que tout appel de service qu'il acceptait l'est encore ; les contrôles
écrits à la main ont été comparés à la lecture, un par un, par l'auteur puis par la revue B8.

Trois précisions par rapport à l'énoncé du tableau :

1. **Le Bearer de service reste envoyé avec `apikey`** (`enTetesAppelService`, constante
   `BEARER_DE_SERVICE_EN_TRANSITION`). `deploy-supabase` déploie les fonctions une par une : un
   émetteur déjà déployé peut appeler une cible qui ne l'est pas encore, et `send-sms` (source
   figée) ne lit que le Bearer. C'est la forme qu'envoie déjà supabase-js (`functions.invoke`).
   Passage à `apikey` seul : une ligne, après le lot C et après la reprise de `send-sms`.
2. **`x-jolene-cron-secret` n'ouvre que les fonctions de cron.** Cet en-tête porte le secret
   Vault `cron_automations_key`, distinct de la clé secrète et plus étroit (liste fermée de jobs
   dans `private.fn_appeler_edge_critique`). Il reste réservé aux neuf fonctions qui appellent
   `verifyCronServiceAuth` (`_shared/cron-service-auth.ts`, inchangé) : `email-cron`,
   `escrow-debit-echeance`, `escrow-release`, `generate-invoice`, `litige-escalation-cron`,
   `process-externalisation-actions`, `process-stripe-refunds`, `purge-stockage-rgpd`,
   `weekly-invoicing-cron`. L'accepter partout aurait donné à ce secret la portée d'une clé de
   service. Pour le lot C : une fonction que l'on veut atteindre par `fn_appeler_edge_critique`
   doit d'abord passer à `verifyCronServiceAuth`.
3. **`admin-invoke` répond 409 `CIBLE_VERIFY_JWT`** pour une cible en `verify_jwt = true`. La
   liste (`FONCTIONS_JETON_OBLIGATOIRE`) est tenue égale à `supabase/config.toml` par la garde, et
   a été relue en production le 10/12 (six fonctions, identiques). Aucune cible de la liste blanche
   d'`admin-invoke` n'en fait partie : aucun appel existant n'est retiré.

Une garde signale les **formes courantes** d'une comparaison à la clé secrète écrite dans une
fonction : `===`, `includes` et voisins, comparaison en temps constant, sur une variable qui
reçoit `cleSecrete()` ou qui porte un nom usuel de clé de service, y compris en paramètre. Deux
comparaisons connues restent, nommées dans la garde, et toutes deux **refusent** une clé de
service présentée à la place d'une session : `register-etablissement/index.ts` et
`copies-bulletins/auth.ts`. La garde ne voit pas une clé rangée dans un objet ou passée sous un
nom neutre, ni un nom de variable d'environnement assemblé par concaténation : elle arrête un
retour en arrière par habitude, pas un contournement voulu, et la relecture reste nécessaire.
Chaque garde est appliquée, dans le test, à des témoins fautifs et à des témoins légitimes. La
sonde ne tourne plus qu'à la demande (`workflow_dispatch`) : elle lit les clés du projet avec le
jeton de gestion.

**Ce qui est prouvé, ce qui ne l'est pas.** Prouvé hors ligne : tests des deux helpers, test
différentiel, gardes statiques, bancs des fonctions (node et vitest), typage. Prouvé en lecture
seule sur les deux projets : la nature des variables (sonde) et le `verify_jwt` vivant de la
production. **Non prouvé avant le merge : le nouveau code tournant dans le runtime Edge.** Aucun
workflow du dépôt ne déploie une branche sur le staging sans le reconstruire, et le plan interdit
tout déploiement à la main. Le staging et la production reçoivent le code au merge ; le contrôle
de sortie est celui de la ligne « A + B en production ».

### 3.2 Lot C tel que livré (14/12/2026)

Migration `supabase/migrations/20261214090000_cles_api_lot_c_apikey_appels_base_edge.sql`.
Inventaire versionné et définitions d'avant : `db/lot-c-cles-api/` (`inventaire.json`, `avant/`).

**Contrôle préalable (lots A et B en production, lecture seule, 14/12 vers 06:30 UTC).** Depuis le
déploiement du 10/12 à 14:14 UTC : passages `pg_cron` des jobs en ligne tous réussis
(`avis-parrainage-post-mission` 4 sur 4, `sepa-auto-charge-daily` 5 sur 5,
`sync-chorus-status-hourly` 32 sur 32, `weekly-invoicing` 5 sur 5 ; un passage réussi dit que
l'appel est parti, pas que la fonction l'a accepté) ; `net._http_response` borné par `created` sur
la fenêtre gardée par `pg_net` (6 h) : 562 réponses, aucune en 401 ni en 403, une en 503 ; journal
des crons critiques : aucun 401 ni 403 ; journaux Edge : aucun 401 ni 403. Deux jobs n'avaient pas
encore tourné depuis ce déploiement (`digest-hebdo-soignants`, le jeudi ;
`relance-soignants-inactifs`, le lundi à 10:00 UTC), et aucun appel `pg_net` des fonctions SQL n'a
été observé sur la fenêtre.

**Forme.** Chaque appel `net.http_post` reçoit la paire `'apikey', <clé>` devant
`'Authorization', 'Bearer ' || <clé>`. C'est la forme de transition des lots A et B
(`enTetesAppelService`) : `send-sms`, source figée, ne lit que le Bearer. La clé est celle que
l'appel lisait déjà, au même endroit : l'expression qui suivait `'Bearer '` est reprise telle
quelle, soit une variable déjà lue (`fn_lire_secret_cron()` ou secret Vault `service_role_key`),
soit la même sous-requête sur le Vault, alors évaluée une seconde fois dans la même instruction.
Aucun helper, aucune variable, aucune lecture d'un autre secret.

Le guide de migration de Supabase donne cette lecture du Vault dans `apikey` pour les appels
`pg_net`, et vise à terme `apikey` seul : une clé secrète en Bearer n'est pas un JWT, la
vérification de la plateforme la refuse quand `verify_jwt` est actif. Aucune cible n'est dans ce
cas, et les appels entre fonctions envoient `apikey` et le Bearer de même valeur en production
depuis le 10/12 sans refus. Le retrait du Bearer reste le pas suivant (§ 3.1, précision 1).

Rien d'autre ne change : logique, signature, `search_path`, propriétaire, `SECURITY DEFINER` et
droits sont ceux d'avant (aucun `GRANT`, aucun `REVOKE`). Toutes les cibles sont en
`verify_jwt = false` (relu en production le 14/12) et leur contrôle accepte la clé par `apikey` ou
par le Bearer : `_shared/appel-service.ts` pour douze d'entre elles, `verifyCronServiceAuth` pour
`generate-invoice` et `weekly-invoicing-cron`, `_shared/admin-auth.ts` (Bearer seul) pour `send-sms`.

**Jobs `pg_cron` couverts (8 sur 8).** `cron.alter_job(job_id, command)` : seule la commande change.
Nom, planification, utilisateur, base et état sont relus après coup par la migration ; les deux jobs
d'acquisition, inactifs, le restent.

| Job | Planification (UTC) | État avant et après | Cible |
|---|---|---|---|
| `avis-parrainage-post-mission` | `0 11 * * *` | actif | `avis-parrainage` |
| `digest-hebdo-soignants` | `0 9 * * 4` | actif | `digest-hebdo` |
| `jolene_acquisition_bmo_mensuel` | `15 2 2 * *` | **inactif** | `import-bmo-acquisition` |
| `jolene_acquisition_boamp_quotidien` | `35 5,15 * * *` | **inactif** | `import-boamp-acquisition` |
| `relance-soignants-inactifs` | `0 10 * * 1` | actif | `relance-inactifs` |
| `sepa-auto-charge-daily` | `0 6 * * *` | actif | `sepa-auto-charge` |
| `sync-chorus-status-hourly` | `0 7-22/2 * * *` | actif | `sync-chorus-status` |
| `weekly-invoicing` | `0 4 * * *` | actif | `weekly-invoicing-cron` |

**Fonctions SQL couvertes (24 sur 26, 32 appels).**

| Cible | Fonctions | Noms |
|---|---|---|
| `send-push` | 9 | `dec_push_contrat_a_signer`, `dec_push_contrat_signe_complet`, `fn_demander_confirmations_presence`, `fn_detecter_noshow_et_remplacer`, `fn_escalade_remplacement_non_pourvu`, `fn_matching_inverse_dispos`, `fn_rappel_dpae_quotidien`, `fn_rappel_pointage_arrivee`, `fn_vagues_notification_urgentes` |
| `send-email` | 8 | `dec_email_contrat_a_signer`, `dec_email_contrat_signe_complet`, `dec_email_invitation_equipe_etab`, `fn_admin_lever_suspension`, `fn_enregistrer_numero_dpae`, `fn_envoyer_rappels_notation_j1`, `fn_trg_compteur_absences_sans_prevenir`, `fn_trg_favori_nouvelle_mission` |
| `notify-support` | 3 | `fn_envoyer_message_contact`, `fn_trg_litige_notify_support`, `fn_tripwire_alerte` |
| `generate-invoice` | 1 | `fn_trigger_regen_pdf_immediate` |
| `import-annuaire-rpps`, `import-finess` | 1 | `fn_sourcing_lancer_import` |
| `send-email`, `send-push` | 1 | `dec_notif_signature_soignant_recue` |
| `send-push`, `send-email`, `send-sms` | 1 | `fn_trg_auto_notify_mission_urgente` |

`fn_sourcing_lancer_import` choisit sa cible entre `import-annuaire-rpps` et `import-finess` ;
`fn_trigger_regen_pdf_immediate` lit l'URL de `generate-invoice` dans `parametres_litiges`.
L'inventaire `private.security_definer_inventory` suit quatre de ces fonctions avec une ligne à
jour (`fn_admin_lever_suspension`, `fn_enregistrer_numero_dpae`, `fn_envoyer_message_contact`,
`fn_sourcing_lancer_import`) : leur empreinte est mise à jour, catégorie et justification
inchangées.

**Restes, traités à part.**

| Objet | Cible | Pourquoi il n'est pas dans ce lot | Suite |
|---|---|---|---|
| `fn_envoyer_otp_signature(uuid)` | `send-sms` | Épinglée par le circuit SMS du staging (`scripts/ci/sms-signature-staging*`, `scripts/ci/install-sms-staging-closed.contract.json`, `tests/security/otp-signature-routage-projet.test.sql`). | Revue préalable exigée, avec la reprise de `send-sms`. |
| `fn_pointer_arrivee(uuid, numeric, numeric, numeric, text, text, text)` | `send-push` | Corps épinglé à deux états (avant ou après #1239) par `tests/node/rupture-contrat-signe.node.mjs` et par les bancs `tests/postgres/regime-mission-rouverte.pg17.mjs` et `tests/postgres/rupture-contrat-signe.pg17.mjs`, qui relisent le dump courant : un troisième corps les ferait échouer à la re-baseline. | À reprendre en recalant ces trois épinglages dans la même PR. |

Ces deux appels gardent la forme d'aujourd'hui, Bearer seul avec la clé secrète du Vault. D'après
le § 2.3, elle fonctionne tant que la cible est en `verify_jwt = false` et valide la clé dans son
code, ce qui est le cas de `send-sms` et de `send-push`. Ils sont à traiter avant le passage à
`apikey` seul (§ 3.1, précision 1). Constats laissés en l'état, hors de ce lot :
`fn_trg_compteur_absences_sans_prevenir` appelle `fn_lire_secret_cron` avec un argument alors que
la seule signature en production n'en prend pas (son appel HTTP ne part donc pas aujourd'hui ;
l'en-tête est ajouté quand même) ; la ligne d'inventaire de `dec_email_invitation_equipe_etab()` ne
suivait déjà plus le corps en production et n'est pas modifiée ; six des huit jobs n'ont été créés
par aucune migration de `supabase/migrations/` (un job absent d'une base est ignoré par la
migration).

**Suite des deux premiers constats (17/12/2026,
`supabase/migrations/20261217100000_email_suspension_absences_sans_prevenir.sql`).**
`fn_trg_compteur_absences_sans_prevenir` lit désormais l'URL et la clé comme
`fn_envoyer_rappels_notation_j1` (secret Vault `supabase_url`, `fn_lire_secret_cron()`), avec la
même paire `apikey` et Bearer ; un envoi impossible (URL ou clé absente, échec de `net.http_post`)
laisse un `RAISE WARNING` sans donnée personnelle au lieu d'être avalé en silence. La ligne
d'inventaire de `dec_email_invitation_equipe_etab()` est réalignée sur `md5(prosrc)` du corps du
lot C (catégorie et justification inchangées, fonction non modifiée). La redéfinition est déclarée
dans `db/lot-c-cles-api/inventaire.json` (`redefinitions`) : le test du lot refuse toute
redéfinition postérieure d'une fonction du lot qui n'y figure pas. Définition d'avant :
`db/email-suspension-absences/avant/`.

**Garde-fous de la migration.** Préflight par empreinte : chaque fonction doit porter le corps relu
en production (ou celui de la migration, pour un rejeu), ses attributs et ses droits ; sinon la
migration s'arrête avant toute écriture. Même règle pour la commande de chaque job. Sans `pg_cron`
(branche de préversion), les jobs sont ignorés. Postcondition : corps attendus, autant d'en-têtes
`apikey` que d'appels, attributs et droits inchangés, inventaire à jour.

**Ce qui est prouvé, ce qui ne l'est pas.** Prouvé sans base
(`tests/node/cles-api-lot-c.node.mjs`) : la migration couvre exactement l'inventaire ; chaque
définition, une fois la paire `apikey` retirée, est à l'octet près la définition relue en
production ; le dump versionné ne contient aucun autre appelant de `net.http_post`. Prouvé en
exécution sur PostgreSQL 17 et PGlite (`tests/postgres/cles-api-lot-c.pg17.mjs`), avec
`net.http_post`, le Vault et `pg_cron` simulés : les 40 expressions d'en-têtes rendent `apikey` et
`Authorization` avec la même clé ; trois fonctions et les huit commandes de jobs exécutées de bout
en bout ; attributs, droits, planifications et états inchangés ; rejeu sans effet ; refus du
préflight. Prouvé en lecture seule sur la production : les conditions du préflight sont réunies
pour les 24 fonctions et les 8 jobs. **Non prouvé avant le merge** : l'extension `pg_cron` réelle
(`cron.alter_job` est simulée par le banc) ; l'accueil, par les fonctions déployées, d'un appel
`pg_net` portant `apikey` (les appels entre fonctions le portent depuis le 10/12, pas encore ceux
de la base) ; l'exécution de bout en bout des 21 autres fonctions ; l'état du staging, qui n'a pas
été lu.

**Contrôle de sortie après déploiement (lecture seule).**

1. Jobs : `SELECT jobname, schedule, active, command LIKE '%''apikey''%' AS apikey FROM cron.job
   WHERE command ILIKE '%net.http_post%' ORDER BY jobname;` rend huit lignes, `apikey` vrai, états
   du tableau ci-dessus.
2. Fonctions : dans `pg_proc`, 24 des 26 fonctions de `public` qui appellent `net.http_post`
   portent autant de `'apikey'` que d'appels (empreintes `md5_apres` de `inventaire.json`).
3. Prochain passage de chaque job actif dans `cron.job_run_details` (`sync-chorus-status-hourly`
   toutes les deux heures de 7 h à 22 h, `weekly-invoicing` à 4 h, `sepa-auto-charge-daily` à 6 h,
   `avis-parrainage-post-mission` à 11 h, `digest-hebdo-soignants` le jeudi à 9 h,
   `relance-soignants-inactifs` le lundi à 10 h), puis réponses dans `net._http_response`,
   **toujours borné par `created`** : aucune en 401 ni en 403.
4. Journaux Edge sur 1 h puis 24 h : aucun 401 ni 403 nouveau sur les quinze cibles. Les appels des
   fonctions SQL (contrat à signer, rappel de pointage, alerte de support) ne se déclenchent que
   sur un événement réel : les relever quand ils surviennent, sans les provoquer.

**Après le merge.** Le dump `supabase/schema/public.sql` ne contient pas encore les nouveaux corps :
`drift-check` signalera l'écart jusqu'à la re-baseline (PR dédiée). Le témoin du seed Connect
(`scripts/ci/connect-test-fixture-rollback.mjs`, catalogue des routines) est périmé dès que la
migration atteint le staging ; il se recale à sa prochaine revue.

**Contrôles faits le 14/12/2026 (lecture seule, heures UTC).** Mergé à 10:01, déployé à 10:06.
Points 1 et 2 à 10:06 : huit jobs sur huit portent `apikey` (six actifs, les deux d'acquisition
inactifs comme avant), 24 fonctions sur 24 au corps attendu, quatre lignes d'inventaire à jour,
`statements` de la migration peuplé. Point 3 à 11:04 : `sync-chorus-status-hourly` et
`avis-parrainage-post-mission` passés à 11:00 en `succeeded` ; 102 réponses `pg_net` depuis le
déploiement, toutes en 200. Re-baseline du dump faite le même jour (`drift-check` vert). Restent à
lire, sans action attendue : `weekly-invoicing` et `sepa-auto-charge-daily` le 15/12,
`digest-hebdo-soignants` le jeudi, `relance-soignants-inactifs` le lundi ; le point 4 sur 24 h ;
l'état du staging, toujours non lu.

### 3.3 Lot D tel que livré (14/12/2026)

Numéroté 3.3 : le § 3.2 est laissé au lot C. La ligne « D — CI » du tableau ci-dessus garde
son énoncé d'origine ; ce qui suit dit ce qui a été livré.

`scripts/ci/resoudre-cle-secrete-supabase.mjs` demande les clés du projet à l'API de gestion
(`SUPABASE_ACCESS_TOKEN`, déjà secret de ces workflows), retient par `choisirClesSupabase` la clé
secrète active et unique nommée `default`, la masque puis la remet au job : dans `GITHUB_ENV` pour
Playwright (sous le nom `SUPABASE_SERVICE_ROLE_KEY`, celui que lisent les tests), en sortie d'étape
pour `deploy-supabase` et `apns-probe`, où seules les étapes qui la demandent la reçoivent. Quatre
tentatives espacées (5, 15 puis 30 s) sur une indisponibilité passagère ; refus immédiat, sans
repli, si la clé `default` manque ou si seules des clés legacy sont listées. Aucun secret ni
variable du dépôt n'est ajouté.

| Cible | En-têtes | Fondement |
|---|---|---|
| PostgREST, RPC `fn_ops_*` (`deploy-supabase` : contrôle avant migration, pause, sondes, activation) | `apikey` seul | Forme documentée par Supabase, déjà exercée par les jobs du staging (`e2e/staging/comptes.spec.ts`). |
| Auth, `/auth/v1/admin/users` (préflight Playwright) | `apikey` seul | Idem (`scripts/ci/auth-test-frontend.mjs` sur le staging). |
| Edge Functions `stripe-config-health` (`deploy-supabase`) et `apns-probe` | `apikey` **et** `Authorization: Bearer`, même clé secrète | Transition, comme `BEARER_DE_SERVICE_EN_TRANSITION` (§ 3.1) : c'est la forme que les fonctions s'envoient entre elles en production ; aucun run du dépôt n'a encore appelé une Edge Function avec la clé en `apikey` seul ; un retour arrière des lots A et B ne lirait que le Bearer ; un refus de la santé Stripe laisserait les crons en pause (d'où le contrôle de la voie Edge avant toute migration, précision 3). Passage à `apikey` seul : la ligne du Bearer de chaque étape, à prouver d'abord sur `apns-probe` (manuel, sans effet). |
| Clients supabase-js des tests Playwright | défaut de la bibliothèque (`apikey` et Bearer identiques) | Inchangé : c'est ce qu'envoie la bibliothèque, et ce que les Edge Functions envoient déjà en production avec cette même clé (§ 2.2). Le run Playwright de la PR l'exerce sur toute la suite. |

Trois précisions par rapport à l'énoncé du tableau :

1. **Le secret GitHub `SUPABASE_SERVICE_ROLE_KEY` n'a pas à être remplacé.** Plus aucun workflow
   ne le lit : la garde `tests/node/cle-secrete-ci.node.mjs` échoue si un workflow relit une clé
   d'API dans un secret GitHub, écrit un jeton JWT en dur ou choisit une clé par son nom legacy.
   Il reste en place, inutilisé, jusqu'à sa suppression au lot G ; un revert de la PR le retrouve
   intact. Ces trois workflows n'envoient plus de clé legacy : ils ne dépendent plus du secret
   Edge `SB_SECRET_KEY` (§ 2.2).
2. **`E2E_ANON_KEY` est retirée dès ce lot**, sans attendre le lot G. Les tests reçoivent la clé
   publishable déjà écrite dans le workflow, égale au repli de `client.ts` (égalité tenue par la
   garde) : une valeur publique, pas de seconde source, pas de résolution de plus.
3. **Mode d'échec de `deploy-supabase`.** **Avant `db push`**, la clé est résolue puis contrôlée
   deux fois sans rien écrire : sur PostgREST (RPC `fn_ops_etat_activation_crons_edge_critiques`,
   STABLE, `apikey` seul) et sur la voie Edge (`stripe-config-health`, avec les en-têtes de la santé
   Stripe d'après déploiement). Ce second contrôle ne juge que l'authentification : 401 ou 403
   après deux tentatives arrête le déploiement, tout autre code le laisse continuer, et le corps de
   la réponse n'est jamais affiché. API de gestion indisponible, clé `default` absente, clé
   refusée par PostgREST ou par la fonction : le déploiement s'arrête sans migration, fonction ni
   cron touchés. La clé est redemandée au début du job des fonctions (une valeur masquée ne passe
   pas d'un job à l'autre) : un échec à ce point laisse les migrations appliquées, les fonctions
   et les crons intacts, et il suffit de relancer le job. Après la mise en pause des crons, les
   modes d'échec sont ceux d'avant : crons en pause jusqu'à un run vert. Risque résiduel : la
   version Edge déployée par ce même run pourrait refuser la clé alors que la précédente
   l'acceptait ; ce cas relève des tests du code des fonctions, pas de ce contrôle.

**Ce qui est prouvé, ce qui ne l'est pas.** Hors ligne : tests du script (choix, refus, tentatives,
masque, rien d'imprimé) et gardes des workflows, avec témoins fautifs et légitimes ; les scripts
du contrôle de la voie Edge et du préflight Playwright y sont exécutés pour de bon, transport
remplacé. Sur la PR : le run Playwright résout la clé par le script, passe le préflight
(administration Auth et RPC `fn_ops_etat_activation_crons_edge_critiques` en `apikey` seul) et
exécute la suite avec la clé secrète. **Non prouvé avant le merge** : `deploy-supabase`, qui ne
tourne que sur `main` — `stripe-config-health` y reçoit la clé secrète pour la première fois, par
le contrôle d'avant migration, donc avant que rien ne soit touché — et `apns-probe`, manuel.

**Après le merge (14/12/2026, 11:14 UTC).** Premier `deploy-supabase` par cette voie vert à 11:18 :
clé `default` résolue dans les deux jobs, acceptée par PostgREST en `apikey` seul, puis par
`stripe-config-health` (200) avant toute migration ; crons critiques mis en pause, sondés et
réactivés. Journaux de l'API (§ 3.4) : dernière requête portant la clé legacy `service_role` à
10:37:30, aucune depuis le merge, contre 8 055 avec la clé secrète jusqu'à 13:45. Toujours non
prouvés par exécution : l'arrêt sur une clé refusée, `apns-probe` et les deux scripts de
maintenance des comptes de test.

### 3.4 Lot E tel que livré (14/12/2026)

Avancé du 16 au 14/12 : le lot ne déploie rien et ne fait que lire, sauf le durcissement d'un
script de build. L'observation prévue ensuite n'en est que plus longue.

**Ce qui change.** `scripts/prepare-mobile-secrets.mjs` (préflight de tout build Android, modes
`native` et `ota` de `mobile-delivery.yml`) n'admet plus que la clé publishable de production,
reconnue par son empreinte. La clé `anon` legacy, qu'il acceptait encore si elle portait la
référence du projet, est refusée avant tout build, avec un message qui la nomme et renvoie ici ;
une clé legacy `service_role` est refusée comme clé serveur. Raison : une version installée garde
la clé de son build jusqu'à sa mise à jour, et la clé `anon` cesse de fonctionner au lot F. Le
message ne recopie jamais la valeur fournie.

**Relevés, tous en lecture seule (14/12/2026, vers 13:40 UTC).**

| Client | Relevé | Résultat |
|---|---|---|
| Web | Bundle servi par `https://jolene.app` : la page et 504 fichiers JS, lus sans rien enregistrer. | Une seule clé `sb_publishable_`, dans trois fichiers, d'empreinte égale à celle de la clé de production (`EXPECTED_SUPABASE_PUBLISHABLE_KEY_SHA256`). Aucun jeton JWT en dur, donc aucune clé `anon`. La variable Vercel n'impose pas de clé legacy. |
| Android (coquille Capacitor) | Journaux de l'API de production, requêtes dont le user-agent est une WebView Android. | Sept jours : 3 099 requêtes, dont 1 570 portant `apikey`. Ces 1 570 ont toutes l'origine `https://localhost` (celle de la coquille), le préfixe de la clé publishable de production et une seule empreinte ; aucune ne porte de clé legacy. Ce trafic arrive par passages de quelques heures après chaque livraison à Google Play (builds 26, 27 et 28, les 08, 10 et 13/12), d'un ou deux modèles d'appareil à chaque fois : vraisemblablement les tests automatiques du store. Les 1 529 autres requêtes n'ont pas d'en-tête `apikey` relevé par la passerelle ; aucune ne porte la clé `anon`, ni dans `apikey` ni en Bearer (ligne « Tous clients »). |
| iOS natif | Mêmes journaux, user-agent CFNetwork. | 32 requêtes sur 24 h, toutes avec la clé publishable. Le code refuse toute autre forme (§ 2.4). |
| Tous clients | Mêmes journaux, toute requête portant une clé legacy `anon`, dans `apikey` ou en Bearer. | Sept jours jusqu'au 14/12 à 13:45 UTC, environ 1,4 million de requêtes : deux, le 10/12, d'un analyseur de clés tiers (son user-agent se présente comme un contrôle de validité de clé), refusées en 401. Puis, le 14/12 entre 16:43 et 17:34 UTC (relevé de 21:20 UTC), 168 requêtes avec cette clé dans `apikey` et 52 en Bearer : des scripts (`curl`) et un navigateur de bureau, sans origine du site ni de la coquille, sur des comptes créés dans l'heure. Aucun client de Jolene dans les deux cas. |

Le secret GitHub `VITE_SUPABASE_PUBLISHABLE_KEY` qui alimente les builds Android n'a pas changé
depuis le 20/09/2026 (date de modification, seule donnée lue), soit avant le build 21 : les
versions en circulation, de la 1.0.7 (24) à la 1.0.11 (28), ont été construites avec la même
valeur que les builds observés. Pour la 1.0.7 (24) et la 1.0.8 (25), c'est le seul fondement :
aucune requête de ces versions n'est dans la période lue, et le trafic observé paraît venir des
seuls tests du store. Aucune mise à jour OTA n'a jamais été publiée (`docs/MOBILE_DELIVERY.md`) : il
n'y a pas d'archive OTA à contrôler.

**Ce qui est prouvé, ce qui ne l'est pas.** Prouvé : ce que le site sert ; ce que la coquille
Android et l'app iOS ont réellement envoyé à l'API ; l'absence de tout client de Jolene envoyant la clé
`anon` sur la période lue ; le refus du préflight (`tests/node/prepare-mobile-secrets.node.mjs`).
**Non prouvé** : le contenu de l'archive Android elle-même (APK ou AAB), qui n'a pas été
téléchargée ni ouverte ; la nature du secret GitHub, déduite des requêtes et jamais lue ; le
rattachement de chaque requête à un numéro de build, déduit des heures de livraison (les journaux
ne portent pas la version de l'app) ; l'attribution de ces requêtes à la coquille de Jolene, tenue
par l'origine `https://localhost` et l'empreinte unique de la clé, le user-agent d'une WebView
Android n'étant pas propre à Jolene ; un appareil qui n'aurait rien envoyé depuis le 07/12, début
de la période lue. Le préflight n'a pas tourné sur un vrai build depuis ce durcissement : il
tournera au prochain build Android, et refuserait alors un secret qui ne serait pas la clé
publishable.

**Conséquence pour le § 5, point 2.** Aucune version Android relevée n'envoie la clé `anon` : ni
mise à jour OTA forcée ni report du lot F ne sont appelés par ces relevés. La décision reste celle
de la fondatrice, à la lumière de l'observation.

**Requête d'observation (16–21/12, puis avant et après le lot F).** Sur le flux unifié des
journaux du projet, par tranche de 24 h au plus :

```sql
select
  count() as requetes,
  countIf(log_attributes['request.sb.jwt.apikey.payload.role'] = 'anon') as apikey_legacy_anon,
  countIf(log_attributes['request.sb.jwt.authorization.payload.issuer'] = 'supabase'
          and log_attributes['request.sb.jwt.authorization.payload.role'] = 'anon') as bearer_legacy_anon,
  countIf(log_attributes['request.sb.jwt.apikey.payload.role'] = 'service_role') as apikey_legacy_service_role,
  countIf(log_attributes['request.headers.user_agent'] ilike '%; wv)%') as coquille_android,
  countIf(log_attributes['request.headers.user_agent'] ilike '%; wv)%'
          and mapContains(log_attributes, 'request.sb.jwt.apikey.payload.role')) as coquille_android_legacy
from logs
where source = 'edge_logs'
```

Une clé legacy se reconnaît à `request.sb.jwt.apikey.payload.role` (la passerelle décode le JWT) ;
une clé nouvelle à `request.sb.apikey.apikey.prefix`, qui commence par `sb_publishable_` ou
`sb_secret_`. Attendu jusqu'au lot F : zéro dans les quatre colonnes de clés legacy
(`apikey_legacy_anon`, `bearer_legacy_anon`, `apikey_legacy_service_role`,
`coquille_android_legacy`), hors requêtes de tiers ; `requetes` et `coquille_android` sont
des volumes, sans attendu. La clé `anon` est publique par nature : un tiers peut la présenter,
comme le 14/12 après-midi (requêtes examinées le soir même, hors de ce document). Une requête
legacy `anon` n'est donc le signe d'un client
oublié que si son user-agent et son origine sont ceux d'un client de Jolene (navigateur avec
l'origine du site, WebView Android avec l'origine `https://localhost`, app iOS) : les détailler
avant de conclure. Une requête legacy `service_role` après le 14/12 à 11:14 UTC désignerait un outil oublié par le lot D : la
détailler par user-agent et par chemin avant de désactiver quoi que ce soit.

### 3.5 Lot F — outil (21/12/2026)

La désactivation et la réactivation passent par un workflow manuel, `.github/workflows/cles-legacy-supabase.yml`,
qui lance `scripts/ci/cles-legacy-supabase.mjs`. Le script appelle l'API de gestion Supabase avec le
jeton `SUPABASE_ACCESS_TOKEN`, déjà secret des workflows du lot D : personne n'ouvre de session dans
le Dashboard, et aucune clé d'API n'est lue (le seul point d'accès appelé rend un booléen).

| Action | Effet | Conditions |
|---|---|---|
| `etat` (défaut) | Lit l'état des clés legacy. Ne change rien. | Aucune. |
| `desactiver` | Lit l'état, désactive, relit. | Branche `main`, run neuf et phrase `DESACTIVER-CLES-LEGACY`. |
| `reactiver` | Lit l'état, réactive, relit. C'est le retour arrière du § 4. | Branche `main`, run neuf et phrase `REACTIVER-CLES-LEGACY`. |

Règles tenues par le script et par `tests/node/cles-legacy-supabase.node.mjs` (étape de `validate-pr`) :

- sans la phrase exacte de l'action, ou hors de `main`, aucun appel ne part ;
- **relancer un ancien run ne change rien** (« Re-run » rejouerait sa phrase sans nouvelle saisie) :
  un changement exige un nouveau lancement ;
- l'état est lu avant tout changement ; s'il est déjà celui demandé, rien n'est envoyé ;
- un changement n'est tenu pour acquis que relu, trois relectures espacées au plus ; un état relu
  différent fait échouer le job ;
- une indisponibilité passagère de l'API est retentée (quatre essais par appel) ; un refus durable
  (401, 403, 404) arrête aussitôt, avec un libellé qui dit quoi corriger ;
- un changement refusé net dès son premier essai n'a rien changé, et l'échec en donne le motif ;
  dans tous les autres cas, l'échec dit où l'on en est : l'état relu, ou « état incertain », auquel
  cas relancer le workflow avec `etat` avant toute autre action ;
- le journal, public, ne porte que des libellés fixes et des entiers.

À savoir avant de s'en servir :

- `etat` ne prouve que le droit de lire : Supabase sépare le droit de lire l'état et celui de le
  changer, et un jeton peut être refusé (403) au moment du changement seulement ;
- la branche et le run neuf sont des garde-fous contre l'erreur, pas un contrôle d'accès : qui peut
  écrire dans le dépôt peut déjà se servir du jeton par un autre workflow ;
- les lectures et les changements ont chacun leur file : un `etat` lancé pendant qu'un changement
  attend ne prend pas sa place ; entre deux changements en attente, le plus récent l'emporte ;
- si les runners de GitHub sont saturés, le retour arrière le plus rapide reste le Dashboard ;
- GitHub recopie au journal, public, les saisies du lancement : ne rien saisir d'autre que la phrase.

Supabase annonce que ce point d'accès sera retiré un jour : un HTTP 404 renvoie alors au Dashboard
(Settings → API Keys), qui reste la voie de repli dans les deux sens.

Après `desactiver`, les contrôles sont ceux de la ligne F du calendrier (§ 3) et le critère de retour
arrière celui du § 4 : à la moindre hausse de 401/403, relancer le workflow avec `reactiver`, puis
analyser.

## 4. Retour arrière

| Étape | Levier | Délai |
|---|---|---|
| A, B | Le helper accepte un secret Edge `JOLENE_CLES_LEGACY=1` qui renvoie `cleSecrete()` et `clePublique()` aux variables d'origine (un secret Edge s'applique sans redéploiement). Le levier ne retire rien à ce qui est accepté en entrée. D'après la sonde, les deux lectures donnent aujourd'hui la même clé : le levier ne corrige donc qu'un dictionnaire devenu faux ; pour tout autre défaut, revert de la PR et redéploiement par `deploy-supabase`. | ~1 min (secret), ~15 min (revert). |
| C | Migration inverse reprenant les définitions live d'avant, conservées dans `db/lot-c-cles-api/avant/` : chaque fichier de `fonctions/` est un `CREATE OR REPLACE FUNCTION` complet, exécutable tel quel ; chaque fichier de `jobs/` est la commande à rendre par `cron.alter_job(job_id, command)` ; remettre l'empreinte des quatre lignes d'inventaire. Le banc du lot exécute ce retour. Le Bearer n'ayant pas été retiré, l'ancien chemin d'authentification reste présent dans chaque appel. | Une PR. |
| D | Revert de la PR ; le secret GitHub n'est ni modifié ni supprimé avant le lot G (§ 3.3). | Une PR. |
| E | Une OTA Android se retire par la procédure de `docs/MOBILE_DELIVERY.md`. | Selon le canal. |
| **F** | **Réactiver les clés legacy** : workflow manuel `cles-legacy-supabase.yml`, action `reactiver` (§ 3.5), ou Dashboard → Settings → API Keys. Supabase documente cette désactivation comme réversible. Les clés réactivées gardent leur valeur : aucun client à reconfigurer. | Immédiat. |

Critère de retour arrière pendant F : toute hausse de 401/403 sur l'API ou les Edge Functions, un
cron critique sans réponse, ou un parcours de la liste du lot F en échec. On réactive d'abord, on
analyse ensuite.

## 5. Ce qui reste à décider par la fondatrice

1. ~~Go sur l'ordre et les dates ci-dessus (lots A à F), en particulier la date du lot F.~~
   Tranché le 10/12/2026 : ordre et dates acceptés.
2. Si une version Android en circulation embarque la clé `anon` : mise à jour OTA forcée avant F,
   ou report de F au 29/12.
   Relevés du 14/12/2026 (§ 3.4) : aucune version relevée n'envoie la clé `anon`. À confirmer par
   l'observation avant le go du lot F.
3. Clés secret nommées par composant (`edge`, `crons`, `ci`) pour pouvoir en faire tourner une sans
   toucher aux autres, ou clé `default` unique pour ce premier passage (recommandé : `default`
   d'abord, découpage au lot G).
   Tranché le 10/12/2026 : clé `default` unique pour ce premier passage.
