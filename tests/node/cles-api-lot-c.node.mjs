// Lot C de docs/MIGRATION_CLES_API_SUPABASE.md : les appels Base → Edge Functions (fonctions SQL et jobs pg_cron
// qui appellent net.http_post) présentent la clé secrète dans `apikey`, en plus de `Authorization: Bearer`.
//
// Contrôles statiques, sans base ni réseau : la migration couvre exactement l'inventaire versionné
// (db/lot-c-cles-api/inventaire.json), chaque définition ne diffère de la définition LIVE d'avant
// (db/lot-c-cles-api/avant/) que par la paire 'apikey', <clé> ajoutée devant 'Authorization', 'Bearer ' || <clé>,
// et le dump versionné ne contient aucun autre appelant de net.http_post. L'exécution est prouvée par
// tests/postgres/cles-api-lot-c.pg17.mjs.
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

const VERSION = '20261214090000';
const MIGRATION = `supabase/migrations/${VERSION}_cles_api_lot_c_apikey_appels_base_edge.sql`;
const DOSSIER = 'db/lot-c-cles-api';
const inventaire = JSON.parse(lire(`${DOSSIER}/inventaire.json`));
const migration = lire(MIGRATION);
const nomDe = signature => signature.slice(0, signature.indexOf('('));
const EXCLUES = ['fn_envoyer_otp_signature', 'fn_pointer_arrivee'];

/** Clé admise : une variable déjà lue par la fonction, ou la sous-requête du secret Vault `service_role_key`. */
const EXPRESSION_DE_CLE = /^(?:v_token|v_key|\(\s*SELECT decrypted_secret\s+FROM vault\.decrypted_secrets\s+WHERE name = 'service_role_key'\s+LIMIT 1\s*\))$/;

/**
 * Retire chaque paire 'apikey', <clé> d'un texte SQL et en vérifie la forme : placée juste devant
 * 'Authorization', 'Bearer ' || <clé>, avec exactement la même expression de clé. Rend le texte sans les paires.
 */
export function retirerApikey(texte, objet) {
  let sortie = texte;
  let paires = 0;
  for (;;) {
    const i = sortie.indexOf("'apikey'");
    if (i < 0) return { texte: sortie, paires };
    const j = sortie.indexOf("'Authorization'", i);
    assert.ok(j > i, `${objet} : 'apikey' sans 'Authorization' à sa suite`);
    const paire = /^'apikey'\s*,\s*([\s\S]*?)\s*,\s*$/.exec(sortie.slice(i, j));
    assert.ok(paire, `${objet} : paire apikey de forme inattendue`);
    const cle = paire[1];
    assert.match(cle, EXPRESSION_DE_CLE, `${objet} : expression de clé inattendue`);
    const bearer = /^'Authorization'\s*,\s*'Bearer '\s*\|\|\s*/.exec(sortie.slice(j));
    assert.ok(bearer, `${objet} : Authorization sans 'Bearer ' ||`);
    const suite = sortie.slice(j + bearer[0].length);
    assert.ok(suite.startsWith(cle) && /^\s*[),]/.test(suite.slice(cle.length)), `${objet} : apikey et Bearer ne portent pas la même clé`);
    sortie = sortie.slice(0, i) + sortie.slice(j);
    paires += 1;
  }
}

/** Définitions de fonctions de `public` d'une migration : en-tête (jusqu'à `AS`), étiquette et corps. */
function definitions(sql) {
  const sorties = [];
  const motif = /^CREATE OR REPLACE FUNCTION public\.([a-z0-9_]+)\(/gm;
  let m;
  while ((m = motif.exec(sql)) !== null) {
    const ouverture = /\nAS (\$[A-Za-z0-9_]*\$)/.exec(sql.slice(m.index));
    if (!ouverture) continue;
    const debut = m.index + ouverture.index + ouverture[0].length;
    const fin = sql.indexOf(ouverture[1], debut);
    if (fin < 0) continue;
    sorties.push({ nom: m[1], entete: sql.slice(m.index, m.index + ouverture.index), etiquette: ouverture[1], corps: sql.slice(debut, fin),
      suite: sql.slice(fin + ouverture[1].length, fin + ouverture[1].length + 2) });
  }
  return sorties;
}

/** Commandes de jobs de la migration : nom, empreintes déclarées, commande. */
function commandes(sql) {
  const sorties = [];
  const motif = /\('([^']+)', '([0-9a-f]{32})', '([0-9a-f]{32})',\n\s+(\$lot_c_commande_\d+\$)/g;
  let m;
  while ((m = motif.exec(sql)) !== null) {
    const debut = m.index + m[0].length;
    sorties.push({ jobname: m[1], md5_avant: m[2], md5_apres: m[3], etiquette: m[4], commande: sql.slice(debut, sql.indexOf(m[4], debut)) });
  }
  return sorties;
}

/** Fonctions de `public` d'un dump pg_dump, avec leur corps (toutes les surcharges). */
function fonctionsDuDump(dump) {
  const sorties = [];
  const motif = /CREATE OR REPLACE FUNCTION "public"\."([a-z0-9_]+)"\(/g;
  let m;
  while ((m = motif.exec(dump)) !== null) {
    // pg_dump fait suivre chaque fonction de son ALTER FUNCTION … OWNER TO : borne de la définition.
    const borne = dump.indexOf(`\nALTER FUNCTION "public"."${m[1]}"(`, m.index);
    const suite = dump.slice(m.index, borne < 0 ? undefined : borne);
    const ouverture = /\bAS\s+(\$[A-Za-z0-9_]*\$)/.exec(suite);
    if (!ouverture) { sorties.push({ nom: m[1], corps: suite }); continue; }
    const debut = ouverture.index + ouverture[0].length;
    sorties.push({ nom: m[1], corps: suite.slice(debut, suite.indexOf(ouverture[1], debut)) });
  }
  return sorties;
}

test('inventaire versionné : 24 fonctions, 8 jobs, 2 exclusions ; chaque définition d\'avant a l\'empreinte relue en production', () => {
  assert.equal(inventaire.migration, MIGRATION);
  assert.equal(inventaire.fonctions.length, 24);
  assert.equal(inventaire.jobs.length, 8);
  assert.deepEqual(inventaire.exclus.map(e => nomDe(e.objet.replace(/^public\./, ''))), EXCLUES);
  for (const e of inventaire.exclus) assert.ok(e.raison.length > 40 && e.cible, `raison de l'exclusion : ${e.objet}`);
  assert.equal(inventaire.fonctions.reduce((n, f) => n + f.appels, 0), 32);
  for (const f of inventaire.fonctions) {
    const definition = lire(`${DOSSIER}/${f.avant}`);
    assert.equal(md5(definition), f.md5_definition_avant, `pg_get_functiondef d'avant : ${f.signature}`);
    assert.ok(definition.startsWith(`CREATE OR REPLACE FUNCTION public.${nomDe(f.signature)}(`) && definition.endsWith('$function$\n'));
    const corps = definition.slice(definition.indexOf('\nAS $function$') + '\nAS $function$'.length, -'$function$\n'.length);
    assert.equal(md5(corps), f.md5_avant, `corps d'avant : ${f.signature}`);
    assert.equal(occurrences(corps, "'apikey'"), 0);
    assert.equal(occurrences(corps, 'net.http_post('), f.appels);
    assert.equal(occurrences(corps, "'Authorization'"), f.appels);
    assert.ok(f.cibles.length >= 1, `cibles : ${f.signature}`);
  }
  for (const j of inventaire.jobs) {
    const commande = lire(`${DOSSIER}/${j.avant}`);
    assert.equal(md5(commande), j.md5_avant, `commande d'avant : ${j.jobname}`);
    assert.equal(occurrences(commande, "'apikey'"), 0);
    assert.ok(commande.includes(`/functions/v1/${j.cible}'`), `cible : ${j.jobname}`);
  }
  assert.deepEqual(readdirSync(join(RACINE, DOSSIER, 'avant/fonctions')).sort(), inventaire.fonctions.map(f => `${nomDe(f.signature)}.sql`).sort());
  assert.deepEqual(readdirSync(join(RACINE, DOSSIER, 'avant/jobs')).sort(), inventaire.jobs.map(j => `${j.jobname}.sql`).sort());
  // Aucune valeur de clé dans les fichiers versionnés du lot (dépôt public).
  const fichiers = [MIGRATION, `${DOSSIER}/inventaire.json`, ...inventaire.fonctions.map(f => `${DOSSIER}/${f.avant}`), ...inventaire.jobs.map(j => `${DOSSIER}/${j.avant}`)];
  for (const fichier of fichiers) assert.doesNotMatch(lire(fichier), /sb_secret_|sb_publishable_|eyJ[A-Za-z0-9_-]{10,}/, fichier);
});

test('fonctions : la migration couvre exactement l\'inventaire ; chaque définition est celle d\'avant, la paire apikey en plus', () => {
  const defs = definitions(migration);
  assert.deepEqual(defs.map(d => d.nom), inventaire.fonctions.map(f => nomDe(f.signature)), 'une définition par fonction de l\'inventaire, dans l\'ordre');
  assert.equal(new Set(defs.map(d => d.etiquette)).size, defs.length, 'une étiquette distincte par fonction');
  for (const d of defs) assert.equal(d.suite, ';\n', `définition terminée : ${d.nom}`);
  for (const [k, d] of defs.entries()) {
    const f = inventaire.fonctions[k];
    const avant = lire(`${DOSSIER}/${f.avant}`);
    assert.equal(occurrences(migration, `CREATE OR REPLACE FUNCTION public.${d.nom}(`), 1, `une seule définition : ${d.nom}`);
    assert.equal(d.entete, avant.slice(0, avant.indexOf('\nAS $function$')), `en-tête identique (signature, retour, SECURITY DEFINER, search_path) : ${d.nom}`);
    assert.equal(md5(d.corps), f.md5_apres, `empreinte du corps installé : ${d.nom}`);
    const sans = retirerApikey(d.corps, d.nom);
    assert.equal(sans.paires, f.appels, `une paire apikey par appel : ${d.nom}`);
    assert.equal(md5(sans.texte), f.md5_avant, `apikey retiré, le corps est celui d'avant : ${d.nom}`);
    for (const motif of ['net.http_post(', "'apikey'", "'Authorization'", "'Bearer '"]) {
      assert.equal(occurrences(d.corps, motif), f.appels, `${motif} par appel : ${d.nom}`);
    }
    // Préflight et postcondition portent les mêmes empreintes que l'inventaire.
    assert.ok(migration.includes(`('${f.signature}', '${f.md5_avant}', '${f.md5_apres}', '${f.proconfig}', '${f.retour}', ${f.execute_authenticated}, ${f.categorie_inventaire ? `'${f.categorie_inventaire}'` : 'NULL'})`), `préflight : ${d.nom}`);
    assert.ok(migration.includes(`('${f.signature}', '${f.md5_apres}', '${f.proconfig}', '${f.retour}', ${f.execute_authenticated}, ${f.categorie_inventaire ? `'${f.categorie_inventaire}'` : 'NULL'}, ${f.appels})`), `postcondition : ${d.nom}`);
  }
  const suivies = inventaire.fonctions.filter(f => f.categorie_inventaire).map(f => `'${f.signature}'`);
  assert.equal(suivies.length, 4);
  assert.ok(migration.includes(` WHERE i.signature IN (${suivies.join(', ')})`), 'inventaire SECURITY DEFINER : les 4 lignes suivies, pas une de plus');
  assert.equal(occurrences(migration, 'UPDATE private.security_definer_inventory'), 1);
  assert.doesNotMatch(migration, /INSERT INTO private\.security_definer_inventory|DELETE FROM private\.security_definer_inventory/);
});

test('jobs : même nom, commande d\'avant et paire apikey en plus ; seule la commande est modifiée', () => {
  const cmds = commandes(migration);
  assert.deepEqual(cmds.map(c => [c.jobname, c.md5_avant, c.md5_apres]), inventaire.jobs.map(j => [j.jobname, j.md5_avant, j.md5_apres]));
  assert.equal(new Set(cmds.map(c => c.etiquette)).size, 8, 'une étiquette distincte par commande');
  for (const [k, c] of cmds.entries()) {
    const j = inventaire.jobs[k];
    assert.equal(md5(c.commande), j.md5_apres, `empreinte de la commande : ${c.jobname}`);
    const sans = retirerApikey(c.commande, c.jobname);
    assert.equal(sans.paires, 1, `une paire apikey : ${c.jobname}`);
    assert.equal(sans.texte, lire(`${DOSSIER}/${j.avant}`), `apikey retiré, la commande est celle d'avant : ${c.jobname}`);
  }
  assert.deepEqual(inventaire.jobs.filter(j => !j.actif_avant).map(j => j.jobname), ['jolene_acquisition_bmo_mensuel', 'jolene_acquisition_boamp_quotidien']);
  const bloc = migration.slice(migration.indexOf('DO $lot_c_jobs$'), migration.indexOf('$lot_c_jobs$;') + 13);
  assert.ok(bloc.includes("IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron') THEN"), 'garde pg_cron (branches de préversion)');
  assert.equal(occurrences(bloc, 'cron.alter_job('), 1);
  assert.ok(bloc.includes('PERFORM cron.alter_job(job_id := j.jobid, command := r.commande);'), 'seule la commande est fournie à cron.alter_job');
  // Ni recréation ni changement d'état : un job inactif le reste, un job actif aussi.
  assert.doesNotMatch(migration, /cron\.schedule\(|cron\.unschedule\(|active\s*:=|schedule\s*:=|UPDATE cron\.job|DELETE FROM cron\.job|INSERT INTO cron\.job/);
  for (const controle of ['v_apres.schedule IS DISTINCT FROM j.schedule', 'v_apres.active IS DISTINCT FROM j.active',
    'v_apres.username IS DISTINCT FROM j.username', 'v_apres.database IS DISTINCT FROM j.database']) {
    assert.ok(bloc.includes(controle), `relecture après modification : ${controle}`);
  }
});

test('migration : horodatage, pas de transaction interne, étiquettes distinctes, aucun droit ni attribut modifié', () => {
  const versions = readdirSync(join(RACINE, 'supabase/migrations')).filter(f => f.endsWith('.sql')).map(f => f.slice(0, 14)).sort();
  assert.match(VERSION, /^\d{14}$/);
  assert.ok(versions.includes(VERSION) && versions.filter(v => v === VERSION).length === 1);
  assert.ok(VERSION > '20261212131500', 'postérieure à la dernière migration appliquée en production le 14/12/2026');
  // Instructions de la migration, hors corps des 24 fonctions, commandes des 8 jobs et commentaires.
  let code = migration;
  for (const d of definitions(migration)) code = code.replace(d.corps, '');
  for (const c of commandes(migration)) code = code.replace(c.commande, '');
  code = code.split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n');
  assert.ok(code.length > 5000 && code.length < migration.length / 4, 'corps et commandes retirés');
  assert.doesNotMatch(migration, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/mi, 'pas de transaction interne');
  assert.equal(occurrences(migration, '$$'), 0, 'aucun $$ nu');
  const etiquettes = [...migration.matchAll(/\$[a-z_][a-z0-9_]*\$/g)].map(m => m[0]);
  for (const etiquette of new Set(etiquettes)) assert.equal(etiquettes.filter(e => e === etiquette).length, 2, `étiquette ouverte et fermée une fois : ${etiquette}`);
  assert.doesNotMatch(code, /\b(GRANT|REVOKE)\b|ALTER FUNCTION|OWNER TO|DROP (FUNCTION|TRIGGER|TABLE)|CREATE TRIGGER|\bTRUNCATE\b|journaux_audit\s*\(/,
    'ni droit, ni propriétaire, ni déclencheur, ni suppression');
  // Aucun helper qui rendrait une clé, aucun autre objet créé : 24 CREATE OR REPLACE FUNCTION, tous de l'inventaire.
  assert.equal(occurrences(code, 'CREATE OR REPLACE FUNCTION'), 24);
  assert.doesNotMatch(code, /CREATE (TABLE|VIEW|SCHEMA|EXTENSION|POLICY)/);
  // Hors lot : aucun appel basculé vers le chemin des crons critiques.
  assert.doesNotMatch(code, /fn_appeler_edge_critique|x-jolene-cron-secret/);
  for (const nom of EXCLUES) assert.equal(occurrences(code, `public.${nom}(`), 0, `fonction exclue non redéfinie : ${nom}`);
});

test('dump versionné : tout appelant de net.http_post est du lot ou exclu ; un corps du lot est celui d\'avant ou porte apikey à chaque appel', () => {
  const appelants = fonctionsDuDump(lire('supabase/schema/public.sql')).filter(f => f.corps.includes('net.http_post('));
  const lot = new Map(inventaire.fonctions.map(f => [nomDe(f.signature), f]));
  assert.deepEqual(appelants.map(f => f.nom).sort(), [...lot.keys(), ...EXCLUES].sort(),
    'nouvel appelant de net.http_post : lui faire présenter apikey et Authorization, puis le déclarer dans db/lot-c-cles-api/inventaire.json');
  // Redéfinitions postérieures déclarées (inventaire.redefinitions) : corps admis dans le dump, en plus de celui du lot.
  const redefinies = new Map();
  for (const r of inventaire.redefinitions ?? []) {
    const nom = nomDe(r.signature);
    assert.ok(lot.has(nom), `redéfinition déclarée hors du lot : ${r.signature}`);
    const precedent = redefinies.get(nom)?.at(-1)?.md5_apres ?? lot.get(nom).md5_apres;
    assert.equal(r.md5_avant, precedent, `${r.signature} : la redéfinition part du corps précédent (lot C ou redéfinition déclarée avant)`);
    redefinies.set(nom, [...(redefinies.get(nom) ?? []), r]);
  }
  for (const { nom, corps } of appelants) {
    if (EXCLUES.includes(nom)) continue; // restes déclarés, traités à part (docs/MIGRATION_CLES_API_SUPABASE.md § 3.2)
    const appels = occurrences(corps, 'net.http_post(');
    if (md5(corps) === lot.get(nom).md5_avant) continue; // dump pas encore re-baseliné après le déploiement
    const admis = [lot.get(nom).md5_apres, ...(redefinies.get(nom) ?? []).map(r => r.md5_apres)];
    assert.ok(admis.includes(md5(corps)), `${nom} : corps du dump ni celui du lot C ni celui d'une redéfinition déclarée dans db/lot-c-cles-api/inventaire.json`);
    assert.equal(occurrences(corps, "'apikey'"), appels, `${nom} : en-tête apikey perdu par une redéfinition (repartir de la définition LIVE)`);
    assert.equal(retirerApikey(corps, nom).paires, appels, nom);
  }
  // Une migration postérieure qui redéfinit une fonction du lot garde l'en-tête, et est déclarée avec son empreinte.
  const trouvees = [];
  for (const fichier of readdirSync(join(RACINE, 'supabase/migrations')).filter(f => f.endsWith('.sql') && f.slice(0, 14) > VERSION).sort()) {
    const sql = lire(`supabase/migrations/${fichier}`);
    for (const nom of lot.keys()) {
      for (const d of definitions(sql).filter(x => x.nom === nom)) {
        assert.equal(occurrences(d.corps, "'apikey'"), occurrences(d.corps, 'net.http_post('), `${fichier} : ${nom} sans en-tête apikey`);
        assert.equal(retirerApikey(d.corps, `${fichier} : ${nom}`).paires, occurrences(d.corps, 'net.http_post('));
        trouvees.push({ signature: lot.get(nom).signature, migration: `supabase/migrations/${fichier}`, md5_apres: md5(d.corps) });
      }
    }
  }
  assert.deepEqual(trouvees, (inventaire.redefinitions ?? []).map(({ signature, migration, md5_apres }) => ({ signature, migration, md5_apres })),
    'redéfinitions postérieures des fonctions du lot : à déclarer dans db/lot-c-cles-api/inventaire.json (redefinitions), avec leur empreinte');
});

test('suite canvas du staging : son recalage, appliqué aux corps de la migration, redonne les empreintes qu\'elle épingle', () => {
  const canvas = lire('tests/security/signature-canvas-controles.test.sql');
  const repere = canvas.indexOf('-- Successeur 20261214090000');
  assert.ok(repere > 0, 'recalage du lot C absent');
  const bloc = canvas.slice(repere, canvas.indexOf("'');", repere));
  const fragment = [...bloc.matchAll(/E'((?:[^']|'')*)'/g)].map(m => m[1].replaceAll("''", "'").replaceAll('\\n', '\n')).join('');
  assert.equal(occurrences(fragment, "'apikey'"), 1);
  assert.equal(occurrences(fragment, '\n'), 6);
  const dec = ['dec_email_contrat_a_signer', 'dec_email_contrat_signe_complet', 'dec_notif_signature_soignant_recue',
    'dec_push_contrat_a_signer', 'dec_push_contrat_signe_complet'];
  for (const nom of dec) assert.ok(bloc.includes(`'public.${nom}()'`), `recalage appliqué à ${nom}`);
  assert.equal(occurrences(bloc, "'public."), dec.length, 'recalage limité aux cinq déclencheurs de contrat');
  const defs = definitions(migration);
  for (const nom of dec) {
    const epingle = new RegExp(`\\('public\\.${nom}\\(\\)','([0-9a-f]{32})'\\)`).exec(canvas)?.[1];
    assert.ok(epingle, `empreinte épinglée : ${nom}`);
    let corps = defs.find(d => d.nom === nom).corps.replaceAll(fragment, '');
    // Successeur 20261108223500, déjà dans la suite : même remplacement qu'elle.
    if (nom === 'dec_email_contrat_signe_complet') {
      corps = corps.replaceAll('public.fn_type_contrat_salarie(NEW.type_contrat)', "(NEW.type_contrat IN ('CDD', 'CDD'))");
    }
    assert.equal(md5(corps), epingle, `corps épinglé retrouvé : ${nom}`);
  }
});

test('validate-pr lance ce test et le banc PostgreSQL 17 sur le dump épinglé ; le document décrit le lot livré', () => {
  const workflow = lire('.github/workflows/validate-pr.yml');
  assert.ok(workflow.includes('run: node --test tests/node/cles-api-lot-c.node.mjs'));
  const epingle = /DUMP_AVANT_LOT_C_CLES_API = Object\.freeze\(\{\s+commit: '([0-9a-f]{40})'/.exec(lire('tests/postgres/schema-avant-migration.mjs'))?.[1];
  assert.ok(epingle && workflow.includes(`git fetch --no-tags --depth=1 origin ${epingle}`), 'dump épinglé récupéré par la CI');
  assert.ok(workflow.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE cles_api_lot_c_banc'"));
  assert.ok(workflow.includes('PGDATABASE=cles_api_lot_c_banc node --test tests/postgres/cles-api-lot-c.pg17.mjs'));
  const banc = lire('tests/postgres/cles-api-lot-c.pg17.mjs');
  assert.ok(banc.includes('racineAvant(DUMP_AVANT_LOT_C_CLES_API)') && banc.includes(`'${MIGRATION}'`));
  const doc = lire('docs/MIGRATION_CLES_API_SUPABASE.md');
  for (const mention of [MIGRATION, 'db/lot-c-cles-api/', ...EXCLUES, ...inventaire.jobs.map(j => j.jobname)]) {
    assert.ok(doc.includes(mention), `document : ${mention}`);
  }
});
