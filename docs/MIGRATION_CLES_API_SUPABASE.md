# Migration des clés d'API Supabase legacy vers publishable et secret

> Rédigé le 08/12/2026. Inventaire de la production relevé le même jour, en lecture seule
> (liste des Edge Functions, catalogue Postgres, `cron.job`, noms des secrets Vault, dépôt).
> **Aucune bascule en production sans le go explicite de la fondatrice** : le sujet relève de
> l'authentification (B9). Chaque lot ci-dessous part en PR séparée et attend ce go avant merge.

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
| Web (`src/integrations/supabase/*.ts`, Vercel) | `VITE_SUPABASE_PUBLISHABLE_KEY`, avec la clé publishable de production en repli dans `client.ts` et `public-client.ts` | Publishable ; confirmer sur le bundle servi que la variable Vercel n'impose pas la clé `anon` (§ 3, lot E). |
| iOS natif (`ios-native/`) | `JOLENE_SUPABASE_PUBLISHABLE_KEY` (`Production.xcconfig`) | **Prêt** : le code refuse toute clé non `sb_publishable_` et n'envoie en Bearer que le jeton de session. |
| Android (Capacitor, bundle web + mises à jour OTA signées) | `secrets.VITE_SUPABASE_PUBLISHABLE_KEY` au build (`mobile-delivery.yml`) | **À vérifier** : `scripts/prepare-mobile-secrets.mjs` accepte encore la clé `anon` legacy. Les versions installées (1.0.8, 1.0.9) gardent la clé de leur build jusqu'à mise à jour. |

### 2.5 CI et outils

| Workflow | Usage | Correction |
|---|---|---|
| `deploy-supabase.yml` (3 étapes : pause/activation des crons, santé Stripe) | secret GitHub `SUPABASE_SERVICE_ROLE_KEY` en `apikey` **et** `Authorization: Bearer` | `apikey` seul, clé secret résolue par l'API de gestion. |
| `playwright-e2e.yml`, `apns-probe.yml` | résolution par l'API de gestion **en préférant `service_role`**, repli sur le secret GitHub | Préférer `type = secret`, nom `default` ; supprimer le repli legacy. |
| `playwright-e2e.yml` | `E2E_ANON_KEY` (JWT `anon` public), Bearer « public » pour `verify-rpps` | Clé publishable (déjà acceptée par `verify-rpps`). |
| Jobs staging | migrés par la PR de cette branche, sauf les trois outils listés au § 1 | — |

## 3. Ordre de bascule

Chaque lot : PR dédiée → CI verte → revue fraîche (B8) → **go de la fondatrice (B9)** → merge →
`deploy-supabase` vert → contrôle. Le staging sert de banc : il n'a déjà plus de clé legacy, donc
toute fonction qui passe en staging passe sans legacy. Préalable : le staging restauré et son Vault
réaligné par `deploy-supabase-staging.yml` (clé secret dans `service_role_key`).

| Date visée | Lot | Contenu | Contrôle de sortie |
|---|---|---|---|
| 09/12 | 0 | Restaurer le staging ; check « comptes » vert sur la PR de cette branche ; merge. | Run « comptes » vert. |
| 09/12 | Sonde | Préfixe des variables `SUPABASE_SERVICE_ROLE_KEY` et `SUPABASE_ANON_KEY` du runtime Edge, staging puis production (§ 2.2). Décide de l'ampleur du lot A. | Préfixes notés dans la PR, jamais de valeur. |
| 10–11/12 | A — Edge, clés | Helper `_shared/cles-supabase.ts` : `cleSecrete()` lit `SUPABASE_SECRET_KEYS.default`, `clePublique()` lit `SUPABASE_PUBLISHABLE_KEYS.default`, repli legacy tant que le levier de retour (§ 4) est posé. Tous les `createClient` admin et utilisateur, et la lecture `fn_lire_secret_cron`, passent par lui. | Déploiement staging : suite E2E staging verte, crons staging acceptés. |
| 10–11/12 | B — Edge, appels et contrôles | Appels entre fonctions en `apikey: <secret>` (plus de Bearer de service) ; contrôles d'appel de service par `apikey` ou `x-jolene-cron-secret` (`_shared/cron-service-auth.ts` sait déjà le faire) ; `verify-rpps` et `generate-contrat-mission-pdf` alignés ; `admin-invoke` refuse explicitement une cible en `verify_jwt = true` qu'il ne peut plus appeler en service. | Tests unitaires des helpers + E2E staging. |
| 14/12 | A + B en production | Merge après go. | Journaux Edge 1 h puis 24 h : aucun 401/403 nouveau ; les 9 crons critiques ont répondu (`fn_controler_crons_edge_critiques`). |
| 14–15/12 | C — Base | Migration (définitions relues **en live**, garde-fous 9.0) : les 8 jobs en ligne et les 26 fonctions SQL envoient `apikey` (secret Vault) à la place de `Authorization: Bearer`, ou passent par `fn_appeler_edge_critique`. | Prochain passage de chaque job ; journal `net._http_response` borné par `created`. |
| 15/12 | D — CI | `deploy-supabase`, `playwright-e2e`, `apns-probe` : résolution `type = secret` / `default` via `scripts/ci/cles-api-supabase.mjs`, `apikey` seul ; remplacer la valeur du secret GitHub `SUPABASE_SERVICE_ROLE_KEY` par la clé secret, puis le supprimer au lot G. | Un déploiement complet vert. |
| 16/12 | E — Clients | Confirmer que le bundle web servi contient une clé `sb_publishable_` ; extraire la clé de l'archive Android publiée (APK/AAB et archive OTA) ; durcir `prepare-mobile-secrets.mjs` pour refuser la clé `anon`. Si une version Android en circulation embarque `anon` : publier une mise à jour OTA avant le lot F, ou reporter le lot F. | Clé de chaque client relevée et notée dans la PR (préfixe seulement). |
| 16–21/12 | Observation | Journaux API : plus aucune requête avec une clé legacy (requête de journaux mise au point sur le staging). | Zéro usage legacy sur 5 jours. |
| **22/12 (mardi, matin)** | F — Désactivation | Après go : Dashboard → Settings → API Keys → désactiver `anon` et `service_role` legacy. | Parcours soignant et établissement (connexion, recherche, candidature, pointage), un cron de chaque famille, un webhook Stripe de test, iOS et Android ; journaux 1 h puis 24 h. |
| 29/12 | Date de repli | Si le lot F a été reporté. Dernière marge avant la fin de 2026. | — |
| Janvier 2027 | G — Nettoyage | Après 30 jours sans incident : retirer les replis legacy du code, supprimer le secret GitHub `SUPABASE_SERVICE_ROLE_KEY`, retirer `E2E_ANON_KEY`. Étudier ensuite la migration des JWT signing keys (séparée). | — |

## 4. Retour arrière

| Étape | Levier | Délai |
|---|---|---|
| A, B | Le helper accepte un secret Edge `JOLENE_CLES_LEGACY=1` qui le renvoie aux variables legacy (un secret Edge s'applique sans redéploiement) ; sinon revert de la PR et redéploiement par `deploy-supabase`. | ~1 min (secret), ~15 min (revert). |
| C | Migration inverse reprenant les définitions live d'avant (conservées dans la PR) ; tant que la legacy est active, l'ancien en-tête reste valable. | Une PR. |
| D | Revert de la PR ; le secret GitHub est remplacé, pas supprimé, avant le lot G. | Une PR. |
| E | Une OTA Android se retire par la procédure de `docs/MOBILE_DELIVERY.md`. | Selon le canal. |
| **F** | **Réactiver les clés legacy** (Dashboard → Settings → API Keys). Supabase documente cette désactivation comme réversible. Les clés réactivées gardent leur valeur : aucun client à reconfigurer. | Immédiat. |

Critère de retour arrière pendant F : toute hausse de 401/403 sur l'API ou les Edge Functions, un
cron critique sans réponse, ou un parcours de la liste du lot F en échec. On réactive d'abord, on
analyse ensuite.

## 5. Ce qui reste à décider par la fondatrice

1. Go sur l'ordre et les dates ci-dessus (lots A à F), en particulier la date du lot F.
2. Si une version Android en circulation embarque la clé `anon` : mise à jour OTA forcée avant F,
   ou report de F au 29/12.
3. Clés secret nommées par composant (`edge`, `crons`, `ci`) pour pouvoir en faire tourner une sans
   toucher aux autres, ou clé `default` unique pour ce premier passage (recommandé : `default`
   d'abord, découpage au lot G).
