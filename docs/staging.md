# Environnement Staging — Jolene

Date : 2026-05-04

## Vue d'ensemble

Le projet Supabase **`jolene-staging`** (`mejpriaetwgtcstbgfid`) est une copie
isolée du schéma prod, dédiée aux **tests de charge k6** et aux validations
non-prod. **Aucune donnée prod n'est copiée** : staging part d'un schéma
vierge + seeds de test.

| Composant | Prod | Staging |
|---|---|---|
| Project ref | `flripxtsyegjshnhzjkz` | `mejpriaetwgtcstbgfid` |
| URL | `https://flripxtsyegjshnhzjkz.supabase.co` | `https://mejpriaetwgtcstbgfid.supabase.co` |
| Frontend | `jolene.app` (Vercel prod) | Pas de Vercel staging — tests API only |
| Workflow deploy | `deploy-supabase.yml` (auto sur push main) | `deploy-supabase-staging.yml` (manuel) |
| Données | Réelles (utilisateurs, missions) | `playwright-*` + `loadtest-*` uniquement |

## Stratégie bootstrap : dump prod → apply staging

**Pourquoi pas `supabase db push` from-scratch ?** Les migrations Lovable
historiques (depuis mars 2026) ALTER des tables qui n'existent pas dans un
schéma vierge — le schéma initial a été créé hors-CLI via le dashboard
Lovable, puis seulement les modifications incrémentales ont été versionnées
en migrations. `db push` from-scratch crashe sur la 1re migration
(`20260311115120_*` : `ALTER POLICY ON public.missions...`).

**Solution** : le workflow `deploy-supabase-staging.yml` :
1. Se link à PROD avec les credentials prod
2. `supabase db dump --linked` → snapshot du schéma live (schema-only, pas de data)
3. `supabase db dump --schema supabase_migrations --data-only` → tracking versions
4. Apply les 2 dumps sur staging via `psql` direct (db.$REF.supabase.co:5432)
5. Re-exécute la migration `20260503050000_playwright_seed_test_accounts.sql`
   pour seeder les comptes test (le dump exclut le schéma `auth` par défaut)
6. Le seed historique de charge est retiré ; aucun lot F n’est créé.

**Aucune donnée prod n'est copiée** — uniquement le schéma (tables, fonctions,
RLS, triggers, types).

## Setup initial — actions Gabrielle

### 1. Ajouter les secrets GitHub

Settings → Secrets and variables → Actions → New repository secret.

**Secrets PROD (déjà présents pour `deploy-supabase.yml`)** — réutilisés en
lecture par le workflow staging pour dumper le schéma :

| Nom du secret | Valeur |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | (déjà existant) |
| `SUPABASE_PROJECT_REF` | `flripxtsyegjshnhzjkz` |
| `SUPABASE_DB_PASSWORD` | (déjà existant) |

**Secrets STAGING à ajouter** :

| Nom du secret | Valeur | Où la trouver |
|---|---|---|
| `STAGING_SUPABASE_PROJECT_REF` | `mejpriaetwgtcstbgfid` | Project ID staging |
| `STAGING_SUPABASE_ACCESS_TOKEN` | `sbp_...` | Dashboard Supabase → Account → Access Tokens → Generate |
| `STAGING_SUPABASE_DB_PASSWORD` | `********` | Dashboard staging → Project Settings → Database → Connection string |
| `STAGING_SUPABASE_URL` | `https://mejpriaetwgtcstbgfid.supabase.co` | Dashboard staging → Project Settings → API |
| *(aucun secret de clé API)* | — | Depuis le 08/12/2026, les jobs staging ne lisent plus de clé `anon` ni `service_role` en secret GitHub. `scripts/ci/prepare-staging-api-env.mjs` lit les clés **publishable** et **secret** nommées `default` du staging par l'API de gestion (`/api-keys?reveal=true`, avec `STAGING_SUPABASE_ACCESS_TOKEN`), les masque dans le journal et les expose aux étapes suivantes sous `STAGING_SUPABASE_PUBLISHABLE_KEY` et `STAGING_SUPABASE_SECRET_KEY`. Ces clés ne vont que dans l'en-tête `apikey`, jamais en `Authorization: Bearer` (seul un jeton de session utilisateur y va). Créer ou réactiver les clés : Dashboard staging → Settings → API Keys → Publishable and secret API keys. Plan de bascule de la production : `docs/MIGRATION_CLES_API_SUPABASE.md`. |
| `PLAYWRIGHT_TEST_PASSWORD` → `LOAD_TEST_PASSWORD` | Secret privé existant, jamais copié dans le dépôt | Le workflow load-tests injecte ce secret GitHub dans `LOAD_TEST_PASSWORD`. Toute rotation staging exige une synchronisation dédiée des fixtures ; le présent correctif ne le modifie pas. |

### 2. Lancer le bootstrap staging

Actions → **Deploy Supabase STAGING (bootstrap from prod schema dump)** → Run workflow

Inputs (1re exécution) :
- `reset_first` = `true` (DESTRUCTIF : DROP/recreate `public` + `supabase_migrations`)
- `skip_functions` = `false` (déployer aussi les 40 edge functions)
- `seed_load_test_data` = `false` (option dépréciée ; `true` interrompt le workflow avant tout accès DB)

Durée attendue : 5-10 min.

À la fin, vérifier dans le job summary + logs :
- ✅ Schéma prod dumpé (~1-3 MB de SQL)
- ✅ Apply sur staging sans erreur
- ✅ `Verify staging bootstrap` step affiche `Tables public ≥ 20`,
  `Comptes Playwright = 2`
- ✅ Edge functions déployées
- ✅ 500 missions [loadtest] (si seed activé)

### 3. Re-runs (mises à jour)

Quand le schéma prod évolue (nouvelles migrations sur main) et qu'on veut
synchroniser staging :

Actions → **Deploy Supabase STAGING** → Run workflow avec :
- `reset_first` = `true` (recommandé pour partir d'un état propre)
- `seed_load_test_data` = `false` ; aucun re-seed historique autorisé
- `skip_functions` = `false` (re-deploy edge fns)

### 3. Lancer les tests de charge

Actions → **Load tests (k6)** → Run workflow

Inputs :
- `scenario` = choisir parmi `01-inscription-bloc`, `02-login-simultane`,
  `03-recherche-missions`, `04-candidatures-simultanees`,
  `05-dashboard-concurrent`, `06-cron-weekly-invoicing`, `all`
- `vus_override` (optionnel) : forcer un VU count différent du défaut
- `duration_override` (optionnel) : forcer une durée différente

Voir `docs/tests-charge.md` pour l'interprétation des résultats.

## Re-bootstrap staging (reset complet)

Si staging part en cacahuète et qu'on veut tout reset :

**Option 1 — via le workflow** (recommandé) :

Actions → **Deploy Supabase STAGING** → Run workflow avec
`reset_first=true` + `seed_load_test_data=false` (réinitialisation distincte, jamais un prérequis d’une recette de charge). Le workflow fait :
```sql
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS supabase_migrations CASCADE;
CREATE SCHEMA public;
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
GRANT ALL ON SCHEMA public TO postgres, service_role;
```
puis ré-applique le dump prod.

**Option 2 — nuke complet du projet** :

Dashboard staging → Project Settings → Pause project → Delete project →
recréer un projet `jolene-staging`. Mettre à jour les secrets GitHub avec
les nouveaux credentials. Puis re-run le workflow.

Le reset ne constitue pas un nettoyage de campagne. Ne pas purger Auth par préfixe.

## Cleanup post-tests

Utiliser exclusivement le manifeste du run et son préparateur dédié C/E. Les
scripts historiques `seed/seed-staging.sql` et `seed/cleanup-staging.sql`
refusent explicitement toute exécution ; ils ne suppriment aucune donnée.
Le banc D minimal est distinct et reste soumis à sa revue de préflight avant
la première fixture distante. F demeure suspendu ; ni reset ni bootstrap
ne permettent de lever sa suspension.

## Sécurité

- La clé secret staging (`sb_secret_…`) **ne doit JAMAIS être commitée**, ni
  imprimée dans un journal Actions (public), ni utilisée côté navigateur
  (Supabase la refuse d'ailleurs avec un User-Agent de navigateur). Elle n'est
  lue qu'à l'exécution par l'API de gestion, puis masquée (`::add-mask::`).
- L'URL staging peut être partagée publiquement (rien de sensible) — mais
  préférer la garder discrète pour éviter le scraping.
- Pas de production data ⇒ pas de risque RGPD si une fuite arrive.

## Différences techniques avec prod

| Aspect | Prod | Staging |
|---|---|---|
| Cron pg_cron actifs | Oui (weekly-invoicing, litiges, monitoring) | À vérifier — désactiver si pollue les tests |
| Stripe webhooks | Live keys | Test keys (configurer dans secrets staging si besoin) |
| Twilio SMS | Live | Désactivé ou test sandbox (vérifier) |
| Email transactional (Resend) | Live | Désactivé recommandé pour ne pas spammer |
| Sentry DSN | Prod project | Différent project ou désactivé |

⚠️ **Action Gabrielle post-bootstrap** : vérifier dans Dashboard staging →
Database → Cron Jobs si les crons hérités du schéma sont actifs et les
désactiver/ré-écrire vers no-op pour ne pas polluer les mesures de tests.

## Troubleshooting

| Symptôme | Cause probable | Fix |
|---|---|---|
| `relation public.missions does not exist` | Bootstrap from-scratch via `db push` (mauvaise stratégie) | Utiliser le workflow `deploy-supabase-staging.yml` qui dump prod (la migration history seule ne marche pas, cf. baseline Lovable) |
| `psql: connection refused` ou `db.<ref>.supabase.co timeout` | Direct port 5432 bloqué pour ce projet | Vérifier dashboard → Project Settings → Database que "Direct connection" est ON (devrait par défaut) |
| `psql: password authentication failed` | `STAGING_SUPABASE_DB_PASSWORD` wrong | Re-copier depuis Dashboard staging → Settings → Database → Reset password si oublié |
| `supabase db dump` fail sur prod | `SUPABASE_DB_PASSWORD` (prod) erroné | Vérifier secret prod, pas staging |
| Edge fn deploy fail "permission denied" | `STAGING_SUPABASE_ACCESS_TOKEN` insuffisant | Régénérer un token avec scope full |
| k6 fail "401 Unauthorized" | Clé publishable `default` du staging absente ou désactivée | Le job « Résoudre les accès du staging » nomme la cause ; recréer ou réactiver la clé (Settings → API Keys) |
| « projet staging en pause » au job de résolution des accès | Projet gratuit mis en pause après une période d'inactivité | Dashboard Supabase → projet staging → Restore project, puis relancer le job |
| Scenario D fail "playwright-etab non seedé" | Step "Re-execute playwright seed migration" a planté | Re-run deploy-staging — vérifier que la migration 20260503050000 finit OK |
| Scénario F suspendu | Lot facturable et transports non isolés | Conserver le refus ; préparer un banc dédié, sans seed/reset/cron global |
| `duplicate key violates unique constraint` au step apply schema | Staging déjà bootstrap — re-run sans `reset_first` | Lancer avec `reset_first=true` pour partir propre |

Le secret `PLAYWRIGHT_FIXTURE_PASSWORD` des deux comptes fixes de recette PROD est distinct de ce secret staging. Une valeur historique dans une migration ou un exemple public ne doit jamais servir de nouveau mot de passe.
