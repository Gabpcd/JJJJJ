// Statut d'une proposition changé par les fonctions serveur seulement (migration 20261220100000).
//
// Contrôles statiques, sans base ni réseau : la migration redéfinit fn_protect_candidature_statut (la branche
// établissement n'admet aucune transition depuis PROPOSEE), fn_proposer_mission_soignant et
// fn_etab_valider_acceptation_urgence (contexte de transition canonique autour des lignes qu'elles modifient) ;
// rien d'autre (aucun GRANT ni REVOKE, aucune suppression d'objet). Le retour arrière rend les corps de départ.
// Clients (web, application iOS hors tests, fonctions Edge) : aucune modification directe d'une candidature.
// L'exécution est prouvée par tests/postgres/propositions-statut-serveur.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');

const VERSION = '20261220100000';
const MIGRATION = `supabase/migrations/${VERSION}_propositions_statut_serveur.sql`;
const RETOUR = 'db/propositions-statut-serveur/avant/propositions_statut.sql';
const BANC = 'tests/postgres/propositions-statut-serveur.pg17.mjs';
/** Empreintes md5(prosrc) : [corps de départ, corps de la migration]. */
const EMPREINTES = Object.freeze({
  fn_protect_candidature_statut: ['461ff5413523858f081c745247c1e455', 'd47217ee145d5fc132b3beb6532f7659'],
  fn_proposer_mission_soignant: ['cf006379de50dbdf0e6cb0c961106154', '002e87200c9e0dc0c389b53a7c4509af'],
  fn_etab_valider_acceptation_urgence: ['09110a0bc8eb8c8ed39b93d359049a83', '4be35cf65450a3eec4dc75276c226590'],
});
/** Liste fermée des fonctions qui modifient les candidatures (préflight). */
const ECRIVAINS = ['private.fn_retirer_missions_revue_store', 'public.fn_annuler_candidature_soignant',
  'public.fn_auto_transitions_missions', 'public.fn_etab_valider_acceptation_urgence',
  'public.fn_expirer_candidatures_missions_demarrees', 'public.fn_proposer_mission_soignant',
  'public.fn_repondre_proposition', 'public.fn_supprimer_mon_compte', 'public.fn_traiter_candidature'];

const migration = lire(MIGRATION);
const retour = lire(RETOUR);
const sansCommentaires = sql => sql.replace(/--[^\n]*/g, '');
const corps = sql => Object.fromEntries([...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\([\s\S]*?AS \$function\$([\s\S]*?)\$function\$;/g)]
  .map(m => [m[1], m[2]]));
const horsCorps = sql => sansCommentaires(sql).replace(/AS \$function\$[\s\S]*?\$function\$;/g, '');

test('migration : préflight, trois fonctions, inventaire, post-condition ; rien d\'autre', () => {
  assert.ok(VERSION > '20261220090000', 'horodatage après la migration 20261220090000');
  const sql = sansCommentaires(migration);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT)\s*;/im, 'pas de BEGIN/COMMIT internes');
  assert.doesNotMatch(horsCorps(migration),
    /\b(GRANT|REVOKE|TRUNCATE|DELETE\s+FROM|ALTER\s+(TABLE|POLICY|FUNCTION)|CREATE\s+(OR\s+REPLACE\s+)?(POLICY|TABLE|TRIGGER)|DROP\s+\w+)\b/i);
  const ordre = ['DO $propositions_statut_preflight$', 'CREATE OR REPLACE FUNCTION public.fn_protect_candidature_statut()',
    'CREATE OR REPLACE FUNCTION public.fn_proposer_mission_soignant(', 'CREATE OR REPLACE FUNCTION public.fn_etab_valider_acceptation_urgence(',
    'UPDATE private.security_definer_inventory', 'DO $propositions_statut_postcondition$'].map(m => sql.indexOf(m));
  assert.ok(ordre.every(p => p >= 0), JSON.stringify(ordre));
  assert.deepEqual([...ordre].sort((a, b) => a - b), ordre);
  assert.equal(sql.split('CREATE OR REPLACE FUNCTION').length - 1, 3);
  const liste = /r\.nom = ANY \(ARRAY\[([^\]]*)\]\)/.exec(sql)?.[1];
  assert.ok(liste, 'liste fermée des fonctions qui modifient les candidatures');
  assert.deepEqual(liste.split(',').map(s => s.trim().replace(/'/g, '')), ECRIVAINS);
});

test('fonctions : corps de départ dans le retour arrière, corps de la migration ; empreintes du préflight, de la post-condition et du banc', () => {
  const apres = corps(migration);
  const avant = corps(retour);
  assert.deepEqual(Object.keys(apres).sort(), Object.keys(EMPREINTES).sort());
  assert.deepEqual(Object.keys(avant).sort(), Object.keys(EMPREINTES).sort());
  const banc = lire(BANC);
  for (const [nom, [depart, nouveau]] of Object.entries(EMPREINTES)) {
    assert.equal(md5(avant[nom]), depart, `${nom} : corps du retour arrière`);
    assert.equal(md5(apres[nom]), nouveau, `${nom} : corps de la migration`);
    assert.equal(migration.split(`'${depart}'`).length - 1, 1, `${nom} : empreinte de départ au préflight`);
    assert.equal(migration.split(`'${nouveau}'`).length - 1, 2, `${nom} : empreinte au préflight et à la post-condition`);
    assert.ok(banc.includes(`'${depart}'`) && banc.includes(`'${nouveau}'`), `${nom} : empreintes du banc`);
  }
});

test('déclencheur : la branche établissement n\'admet aucune transition depuis PROPOSEE ; rien d\'autre ne change', () => {
  const avant = corps(retour).fn_protect_candidature_statut;
  const apres = corps(migration).fn_protect_candidature_statut;
  const retiree = "\n         OR (OLD.statut = 'PROPOSEE' AND NEW.statut IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE'))";
  assert.equal(avant.split(retiree).length - 1, 1);
  assert.equal(apres, avant.replace(retiree, ''), 'seule différence : la transition retirée');
  const etablissement = apres.slice(apres.indexOf('IF public.mon_etablissement_id() IS NOT NULL THEN'));
  assert.ok(etablissement.length < apres.length);
  assert.doesNotMatch(etablissement, /PROPOSEE/);
  // Contexte système, administration et contexte de transition : en tête, inchangés.
  assert.ok(apres.indexOf("IF auth.uid() IS NULL OR public.est_admin() THEN RETURN NEW; END IF;") < apres.indexOf('candidature_transition_context'));
});

test('fonctions serveur : contexte de transition posé puis retiré autour des seules lignes modifiées', () => {
  const avant = corps(retour);
  const apres = corps(migration);
  // fn_proposer_mission_soignant : même corps, plus le contexte EXPIREE autour de l'expiration.
  const proposer = apres.fn_proposer_mission_soignant;
  assert.equal(proposer.split('INSERT INTO private.candidature_transition_context').length - 1, 2);
  assert.equal(avant.fn_proposer_mission_soignant.split('INSERT INTO private.candidature_transition_context').length - 1, 1);
  assert.match(proposer, /v_operation_id := gen_random_uuid\(\);\n\s+INSERT INTO private\.candidature_transition_context \([\s\S]*?'EXPIREE'[\s\S]*?AND c\.cree_le < now\(\) - interval '2 hours';\n\s+UPDATE public\.candidatures\n\s+SET statut = 'EXPIREE'[\s\S]*?interval '2 hours';\n\s+DELETE FROM private\.candidature_transition_context\n\s+WHERE operation_id = v_operation_id;/);
  assert.equal(proposer.replace(/\n {2}-- Proposition de plus de 2 h[\s\S]*?'EXPIREE'\n[\s\S]*?interval '2 hours';\n(?=\s+UPDATE public\.candidatures\n\s+SET statut = 'EXPIREE')/, '\n')
    .replace(/(interval '2 hours';)\n\s+DELETE FROM private\.candidature_transition_context\n\s+WHERE operation_id = v_operation_id;\n(\n\s+SELECT id, statut)/, '$1\n$2'),
  avant.fn_proposer_mission_soignant, 'fn_proposer_mission_soignant : rien d\'autre ne change');
  // fn_etab_valider_acceptation_urgence : contexte REFUSEE autour du refus des autres candidatures de la mission.
  const valider = apres.fn_etab_valider_acceptation_urgence;
  assert.match(valider, /v_operation := gen_random_uuid\(\);\n\s+INSERT INTO private\.candidature_transition_context[\s\S]*?'REFUSEE'[\s\S]*?AND c\.statut IN \('EN_ATTENTE','EN_ATTENTE_VALIDATION_ETAB','PROPOSEE'\);\n\s+UPDATE candidatures\n\s+SET statut = 'REFUSEE'[\s\S]*?'PROPOSEE'\);\n\s+DELETE FROM private\.candidature_transition_context WHERE operation_id = v_operation;/);
  assert.equal(valider
    .replace('  v_operation uuid;\n', '')
    .replace(/ {4}-- Autres candidatures et propositions[\s\S]*?'PROPOSEE'\);\n(?= {4}UPDATE candidatures)/, '')
    .replace(/\n {4}DELETE FROM private\.candidature_transition_context WHERE operation_id = v_operation;/, ''),
  avant.fn_etab_valider_acceptation_urgence, 'fn_etab_valider_acceptation_urgence : rien d\'autre ne change');
  // Aucun set_config, aucune exemption ajoutée.
  for (const nom of Object.keys(apres)) assert.doesNotMatch(apres[nom], /set_config\('app\.|session_replication_role/, nom);
});

test('retour arrière : corps de départ et inventaire ; rien d\'autre', () => {
  assert.doesNotMatch(horsCorps(retour), /\b(GRANT|REVOKE|TRUNCATE|DELETE\s+FROM|DROP\s+\w+|ALTER\s+\w+)\b/i);
  assert.equal(sansCommentaires(retour).split('CREATE OR REPLACE FUNCTION').length - 1, 3);
  assert.match(retour, /UPDATE private\.security_definer_inventory/);
});

const fichiers = (dossier, filtre) => {
  const sortie = [];
  const parcourir = d => {
    for (const nom of readdirSync(d)) {
      const chemin = join(d, nom);
      if (nom === 'node_modules' || nom.startsWith('.')) continue;
      if (statSync(chemin).isDirectory()) parcourir(chemin);
      else if (filtre(chemin)) sortie.push(chemin);
    }
  };
  parcourir(join(RACINE, dossier));
  return sortie;
};

test('clients : aucune modification directe d\'une candidature (web, iOS hors tests, fonctions Edge)', () => {
  const sources = [...fichiers('src', c => /\.(ts|tsx)$/.test(c) && !/\.test\.tsx?$/.test(c)),
    ...fichiers('ios-native/Packages', c => c.endsWith('.swift') && c.includes('/Sources/')),
    ...fichiers('supabase/functions', c => /\.(ts|js|mjs)$/.test(c))];
  const trouvees = [];
  for (const f of sources) {
    const texte = readFileSync(f, 'utf8');
    for (const m of texte.matchAll(/\.(update|upsert)\(/g)) {
      const avant = texte.slice(Math.max(0, m.index - 700), m.index);
      const tables = [...avant.matchAll(/(?<!storage)\.from\(\s*["'`]([a-z_]+)["'`]/g)];
      if (tables.at(-1)?.[1] === 'candidatures') trouvees.push(`${relative(RACINE, f)}:${texte.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.deepEqual(trouvees, [], 'modification directe d\'une candidature par un client');
});

test('câblage : test statique et banc lancés par validate-pr', () => {
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.ok(ci.includes('run: node --test tests/node/propositions-statut-serveur.node.mjs'));
  assert.ok(ci.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE propositions_statut_banc'"));
  assert.ok(ci.includes('PGDATABASE=propositions_statut_banc node --test tests/postgres/propositions-statut-serveur.pg17.mjs'));
  const banc = lire(BANC);
  assert.ok(banc.includes("racineAvant(DUMP_AVANT_MISSIONS_CONTRATS, { avantVersion: '20261217230000' })"));
  assert.ok(banc.includes(`'${MIGRATION}'`) && banc.includes(`'${RETOUR}'`));
  assert.ok(banc.includes("'supabase/migrations/20261220090000_missions_contrats_ecritures_serveur.sql'"), 'état de départ : après la migration précédente');
});
