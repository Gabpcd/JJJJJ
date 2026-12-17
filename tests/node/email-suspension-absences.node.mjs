// E-mail COMPTE_SUSPENDU de la suspension automatique (migration 20261217100000) : contrôles statiques, sans base.
//
// La migration ne change, dans fn_trg_compteur_absences_sans_prevenir(), que la lecture de l'URL et de la clé (même
// mécanisme que fn_envoyer_rappels_notation_j1 dans le relevé de production) et le traitement d'un envoi impossible
// (RAISE WARNING sans donnée personnelle au lieu de NULL) ; en-tête, nombre de lignes, charge de l'e-mail, texte de la
// notification et paire apikey + Bearer sont ceux d'avant. La charge est celle que le modèle COMPTE_SUSPENDU de
// send-email sait rendre en clair. L'exécution est prouvée par tests/postgres/email-suspension-absences.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');
const occurrences = (texte, motif) => texte.split(motif).length - 1;

const VERSION = '20261217100000';
const MIGRATION = `supabase/migrations/${VERSION}_email_suspension_absences_sans_prevenir.sql`;
const AVANT = 'db/email-suspension-absences/avant/fn_trg_compteur_absences_sans_prevenir.sql';
const BANC = 'tests/postgres/email-suspension-absences.pg17.mjs';
const CORPS_AVANT = 'd40ef473e3a16e00ee4d446f0dc3dc9d';
const CORPS_APRES = 'fba1dc0d4525f53bc6615b34b8ad82b6';
const INVITATION_CORPS = 'd79e4637db7aa6d0f80b8e3ed38b0691';
const migration = lire(MIGRATION);
const avant = lire(AVANT);

/** Définition de la migration : en-tête (jusqu'à `AS`) et corps entre ses étiquettes. */
function definition(sql, etiquette) {
  const debut = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_trg_compteur_absences_sans_prevenir()');
  assert.ok(debut >= 0, 'définition absente');
  const ouverture = sql.indexOf(`\nAS ${etiquette}`, debut);
  const corps = ouverture + `\nAS ${etiquette}`.length;
  return { entete: sql.slice(debut, ouverture), corps: sql.slice(corps, sql.indexOf(etiquette, corps)) };
}

/** Corps d'une fonction de `public` dans le relevé pg_dump ; null si absente. */
function corpsDuDump(dump, nom) {
  const i = dump.indexOf(`CREATE OR REPLACE FUNCTION "public"."${nom}"(`);
  if (i < 0) return null;
  const suite = dump.slice(i);
  const ouverture = /\bAS\s+(\$[A-Za-z0-9_]*\$)/.exec(suite);
  const debut = ouverture.index + ouverture[0].length;
  return suite.slice(debut, suite.indexOf(ouverture[1], debut));
}

const apres = definition(migration, '$email_suspension_fn$');
const avantDef = definition(avant, '$function$');

/** Seules lignes changées, dans l'ordre : lecture de l'URL et de la clé, puis traitement d'un envoi impossible. */
const ECARTS = [
  ["        v_url := public.fn_lire_secret_cron('supabase_url');",
    "        SELECT NULLIF(btrim(ds.decrypted_secret), '') INTO v_url FROM vault.decrypted_secrets ds WHERE ds.name = 'supabase_url' LIMIT 1;"],
  ["        v_token := public.fn_lire_secret_cron('service_role_key');",
    '        v_token := public.fn_lire_secret_cron();'],
  ['        END IF;',
    "        ELSE RAISE WARNING 'fn_trg_compteur_absences_sans_prevenir : e-mail COMPTE_SUSPENDU non envoyé (URL ou clé absente du Vault)'; END IF;"],
  ['      EXCEPTION WHEN OTHERS THEN NULL;',
    "      EXCEPTION WHEN OTHERS THEN RAISE WARNING 'fn_trg_compteur_absences_sans_prevenir : e-mail COMPTE_SUSPENDU non envoyé (SQLSTATE %)', SQLSTATE;"],
];

test('définition d\'avant : corps LIVE du relevé (lot C), en-tête identique dans la migration', () => {
  assert.equal(md5(avantDef.corps), CORPS_AVANT);
  assert.ok(avant.endsWith('$function$;\n'));
  assert.equal(apres.entete, avantDef.entete, 'signature, retour, SECURITY DEFINER et search_path inchangés');
  assert.equal(apres.entete, "CREATE OR REPLACE FUNCTION public.fn_trg_compteur_absences_sans_prevenir()\n RETURNS trigger\n LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO 'public', 'extensions'");
  // Le relevé versionné porte le corps d'avant (migration pas encore re-baselinée) ou celui de cette migration.
  const dump = lire('supabase/schema/public.sql');
  assert.ok([CORPS_AVANT, CORPS_APRES].includes(md5(corpsDuDump(dump, 'fn_trg_compteur_absences_sans_prevenir'))), 'relevé : corps inattendu');
  assert.ok(dump.includes('REVOKE ALL ON FUNCTION "public"."fn_trg_compteur_absences_sans_prevenir"() FROM PUBLIC;\nGRANT ALL ON FUNCTION "public"."fn_trg_compteur_absences_sans_prevenir"() TO "service_role";'),
    'droits relevés : service_role seul');
});

test('nouveau corps : les quatre lignes déclarées, rien d\'autre ; même nombre de lignes', () => {
  assert.equal(md5(apres.corps), CORPS_APRES);
  const a = avantDef.corps.split('\n');
  const b = apres.corps.split('\n');
  assert.equal(b.length, a.length, 'nombre de lignes conservé (aucune citation décalée à la re-baseline)');
  const changees = a.map((l, k) => [l, b[k]]).filter(([x, y]) => x !== y);
  assert.deepEqual(changees, ECARTS);
  // Une seule lecture du Vault par l'URL, la clé par fn_lire_secret_cron() sans argument, plus aucun argument texte.
  assert.equal(occurrences(apres.corps, "fn_lire_secret_cron('"), 0);
  assert.equal(occurrences(apres.corps, 'public.fn_lire_secret_cron()'), 1);
  assert.equal(occurrences(apres.corps, "ds.name = 'supabase_url'"), 1);
  // Même paire d'en-têtes qu'avant, un seul appel.
  for (const motif of ['net.http_post(', "'apikey',v_token", "'Authorization','Bearer '||v_token"]) assert.equal(occurrences(apres.corps, motif), 1, motif);
  // Avertissements : texte fixe, SQLSTATE seul en paramètre (ni identifiant, ni adresse, ni SQLERRM).
  const avertissements = [...apres.corps.matchAll(/RAISE WARNING '([^']*)'(.*?);/g)];
  assert.equal(avertissements.length, 2);
  assert.deepEqual(avertissements.map(m => m[2].trim()), ['', ', SQLSTATE']);
  assert.doesNotMatch(apres.corps, /SQLERRM|RAISE (NOTICE|EXCEPTION|LOG|INFO)/);
});

test('lecture de l\'URL et de la clé : celle de fn_envoyer_rappels_notation_j1 dans le relevé ; fn_lire_secret_cron() sans argument', () => {
  const dump = lire('supabase/schema/public.sql');
  const rappels = corpsDuDump(dump, 'fn_envoyer_rappels_notation_j1');
  assert.ok(rappels.includes("    SELECT NULLIF(btrim(ds.decrypted_secret), '')\n    INTO v_url\n    FROM vault.decrypted_secrets ds\n    WHERE ds.name = 'supabase_url'\n    LIMIT 1;\n    v_token := public.fn_lire_secret_cron();"));
  assert.ok(rappels.includes("'apikey', v_token,\n          'Authorization', 'Bearer ' || v_token"));
  assert.deepEqual([...dump.matchAll(/CREATE OR REPLACE FUNCTION "public"\."fn_lire_secret_cron"\(([^)]*)\)/g)].map(m => m[1]), [''],
    'une seule signature, sans argument');
  assert.match(corpsDuDump(dump, 'fn_lire_secret_cron'), /WHERE name = 'service_role_key'/);
});

test('charge de l\'e-mail : inchangée, et rendue en clair par le modèle COMPTE_SUSPENDU de send-email', () => {
  const charge = "'data', jsonb_build_object('prenom', v_soignant_prenom, 'raison', 'absences_sans_prevenir', 'nb_absences', v_nb_total)";
  assert.equal(occurrences(avantDef.corps, charge), 1);
  assert.equal(occurrences(apres.corps, charge), 1);
  assert.equal(occurrences(apres.corps, "'type', 'COMPTE_SUSPENDU'"), 1);
  assert.equal(occurrences(apres.corps, "'destinataire_id', NEW.soignant_assigne_id"), 1);
  const sendEmail = lire('supabase/functions/send-email/index.ts');
  const cas = sendEmail.slice(sendEmail.indexOf("    case 'COMPTE_SUSPENDU':"), sendEmail.indexOf("    case 'COMPTE_REACTIVE':"));
  // La valeur technique n'est jamais affichée : le modèle la remplace par une phrase, avec le nombre d'absences.
  assert.ok(cas.includes("data.raison === 'absences_sans_prevenir' ? `${data.nb_absences || 3} absences sans prévenir sur les 6 derniers mois`"));
  assert.ok(cas.includes('Bonjour ${data.prenom || \'\'}'));
  const toujours = sendEmail.slice(sendEmail.indexOf('const ALWAYS_SEND_TRANSACTIONAL_TYPES'), sendEmail.indexOf(']);', sendEmail.indexOf('const ALWAYS_SEND_TRANSACTIONAL_TYPES')));
  assert.ok(toujours.includes("'COMPTE_SUSPENDU'"), 'e-mail transactionnel, envoyé quelles que soient les préférences');
  // Textes de la suspension inchangés (notification et raison enregistrée).
  for (const texte of ["suspension_raison = 'Suspension auto : 3 absences sans prévenir sur 6 mois'",
    "'Votre compte est suspendu suite à 3 absences sans prévenir sur 6 mois. Pour faire un recours, écrivez à bonjour@jolene.app.'"]) {
    assert.equal(occurrences(apres.corps, texte), 1, texte);
  }
});

test('migration : horodatage, préflight et postcondition aux bonnes empreintes, aucun droit ni autre objet', () => {
  const versions = readdirSync(join(RACINE, 'supabase/migrations')).filter(f => f.endsWith('.sql')).map(f => f.slice(0, 14)).sort();
  assert.equal(versions.filter(v => v === VERSION).length, 1, 'version unique');
  assert.ok(VERSION > '20261215150000', 'postérieure à la dernière migration du relevé du 15/12/2026');
  assert.doesNotMatch(migration, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/mi, 'pas de transaction interne');
  assert.equal(occurrences(migration, '$$'), 0, 'aucun $$ nu');
  const etiquettes = [...migration.matchAll(/\$[a-z_][a-z0-9_]*\$/g)].map(m => m[0]);
  for (const etiquette of new Set(etiquettes)) assert.equal(etiquettes.filter(e => e === etiquette).length, 2, etiquette);
  assert.ok(migration.includes(`IF pg_catalog.md5(p.prosrc) NOT IN ('${CORPS_AVANT}', '${CORPS_APRES}') THEN`), 'préflight : corps LIVE ou rejeu');
  assert.ok(migration.includes(`IF pg_catalog.md5(p.prosrc) IS DISTINCT FROM '${CORPS_APRES}' THEN`), 'postcondition : corps attendu');
  assert.ok(migration.includes(`IF NOT FOUND OR pg_catalog.md5(p.prosrc) <> '${INVITATION_CORPS}' THEN`), 'préflight : invitation sur le corps du lot C');
  const code = migration.replace(apres.corps, '').split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n');
  assert.equal(occurrences(code, 'CREATE OR REPLACE FUNCTION'), 1);
  assert.doesNotMatch(code, /\b(GRANT|REVOKE)\b|ALTER FUNCTION|OWNER TO|DROP |CREATE (TABLE|VIEW|TRIGGER|POLICY|SCHEMA)|\bTRUNCATE\b|INSERT INTO|DELETE FROM/);
  // Inventaire : deux UPDATE, bornés à la ligne de l'invitation et à celle de la fonction (si elle suivait le corps d'avant).
  const updates = [...code.matchAll(/UPDATE private\.security_definer_inventory i[\s\S]*?;/g)].map(m => m[0]);
  assert.equal(updates.length, 2);
  assert.match(updates[0], /WHERE i\.signature = 'dec_email_invitation_equipe_etab\(\)'/);
  assert.match(updates[1], new RegExp(`WHERE i\\.signature = 'fn_trg_compteur_absences_sans_prevenir\\(\\)'[\\s\\S]*AND i\\.definition_md5 = '${CORPS_AVANT}'`));
  for (const u of updates) assert.match(u, /SET definition_md5 = pg_catalog\.md5\(p\.prosrc\),\n\s+recense_le = pg_catalog\.now\(\)\n/, 'seules l\'empreinte et la date changent');
  assert.equal(occurrences(code, 'UPDATE '), 2);
});

test('inventaire du lot C, banc, validate-pr et document : la redéfinition est déclarée et prouvée', () => {
  const inventaire = JSON.parse(lire('db/lot-c-cles-api/inventaire.json'));
  assert.deepEqual(inventaire.redefinitions.map(({ signature, migration: m, md5_avant, md5_apres }) => ({ signature, migration: m, md5_avant, md5_apres })),
    [{ signature: 'fn_trg_compteur_absences_sans_prevenir()', migration: MIGRATION, md5_avant: CORPS_AVANT, md5_apres: CORPS_APRES }]);
  assert.equal(inventaire.fonctions.find(f => f.signature === 'fn_trg_compteur_absences_sans_prevenir()').md5_apres, CORPS_AVANT,
    'le corps d\'avant est celui que le lot C a installé');
  assert.equal(inventaire.fonctions.find(f => f.signature === 'dec_email_invitation_equipe_etab()').md5_apres, INVITATION_CORPS);
  const banc = lire(BANC);
  assert.ok(banc.includes(`avant: '${CORPS_AVANT}', apres: '${CORPS_APRES}'`) && banc.includes(`'${MIGRATION}'`) && banc.includes(`'${AVANT}'`));
  assert.ok(banc.includes('racineAvant(DUMP_AVANT_EMAIL_SUSPENSION)'));
  const epingle = /DUMP_AVANT_EMAIL_SUSPENSION = Object\.freeze\(\{\s+commit: '([0-9a-f]{40})'/.exec(lire('tests/postgres/schema-avant-migration.mjs'))?.[1];
  const workflow = lire('.github/workflows/validate-pr.yml');
  assert.ok(epingle && workflow.includes(`git fetch --no-tags --depth=1 origin ${epingle}`), 'dump épinglé récupéré par la CI');
  assert.ok(workflow.includes('run: node --test tests/node/email-suspension-absences.node.mjs'));
  assert.ok(workflow.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE email_suspension_banc'"));
  assert.ok(workflow.includes(`PGDATABASE=email_suspension_banc node --test ${BANC}`));
  const doc = lire('docs/MIGRATION_CLES_API_SUPABASE.md');
  assert.ok(doc.includes(MIGRATION) && doc.includes('db/email-suspension-absences/avant/'));
  assert.ok(lire('db/email-suspension-absences/LISEZMOI.md').includes(MIGRATION));
  // Dépôt public : aucune valeur de clé dans les fichiers du lot.
  for (const fichier of [MIGRATION, AVANT, BANC, 'db/lot-c-cles-api/inventaire.json']) {
    assert.doesNotMatch(lire(fichier), /sb_secret_|sb_publishable_|eyJ[A-Za-z0-9_-]{10,}/, fichier);
  }
});
