// Suppression de son compte par un soignant : message de ses candidatures effacé quel que soit leur statut
// (migration 20261220110000).
//
// Contrôles statiques, sans base ni réseau : la migration redéfinit fn_protect_candidature_statut seulement (effacement
// du message admis pour le soignant appelant dans la transaction qui anonymise son profil), rien d'autre (aucun GRANT ni
// REVOKE, aucune suppression d'objet, fn_supprimer_mon_compte non modifiée et vérifiée au préflight). Le retour arrière
// rend le corps de départ. L'exécution est prouvée par tests/postgres/suppression-compte-message-candidature.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');

const VERSION = '20261220110000';
const MIGRATION = `supabase/migrations/${VERSION}_suppression_compte_message_candidature.sql`;
const RETOUR = 'db/suppression-compte-message-candidature/avant/suppression_compte_message.sql';
const BANC = 'tests/postgres/suppression-compte-message-candidature.pg17.mjs';
const PRECEDENTE = 'supabase/migrations/20261220103000_candidatures_decisions_serveur.sql';
const DEPART = '64546018e75e1b6ae64c65454a5b1b11';
const APRES = '323eb797c159db5d0d5e80f09ff1da77';
/** Corps de fn_supprimer_mon_compte sur lequel la règle repose (épinglé aussi par les suites du staging). */
const SUPPRIMER = 'bd8df04463ed3b683de237d78b6ecea3';

const migration = lire(MIGRATION);
const retour = lire(RETOUR);
const sansCommentaires = sql => sql.replace(/--[^\n]*/g, '');
const corps = sql => Object.fromEntries([...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\([\s\S]*?AS \$function\$([\s\S]*?)\$function\$;/g)]
  .map(m => [m[1], m[2]]));
const horsCorps = sql => sansCommentaires(sql).replace(/AS \$function\$[\s\S]*?\$function\$;/g, '');

test('migration : préflight, déclencheur, inventaire, post-condition ; rien d\'autre', () => {
  assert.ok(VERSION > '20261220103000', 'horodatage après la migration 20261220103000');
  const sql = sansCommentaires(migration);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT)\s*;/im, 'pas de BEGIN/COMMIT internes');
  assert.doesNotMatch(horsCorps(migration),
    /\b(GRANT|REVOKE|TRUNCATE|DELETE\s+FROM|ALTER\s+(TABLE|POLICY|FUNCTION)|CREATE\s+(OR\s+REPLACE\s+)?(POLICY|TABLE|TRIGGER)|DROP\s+\w+)\b/i);
  assert.deepEqual(Object.keys(corps(migration)), ['fn_protect_candidature_statut']);
  assert.equal(sql.split('CREATE OR REPLACE FUNCTION').length - 1, 1, 'fn_supprimer_mon_compte n\'est pas redéfinie');
  const ordre = ['DO $suppression_message_preflight$', 'CREATE OR REPLACE FUNCTION public.fn_protect_candidature_statut()',
    'UPDATE private.security_definer_inventory', 'DO $suppression_message_postcondition$'].map(m => sql.indexOf(m));
  assert.ok(ordre.every(p => p >= 0), JSON.stringify(ordre));
  assert.deepEqual([...ordre].sort((a, b) => a - b), ordre);
  assert.equal(migration.split(`'${SUPPRIMER}'`).length - 1, 2, 'corps de la suppression vérifié au préflight et à la post-condition');
});

test('déclencheur : corps de départ (migration précédente), corps de la migration, empreintes', () => {
  const avant = corps(retour).fn_protect_candidature_statut;
  const apres = corps(migration).fn_protect_candidature_statut;
  assert.equal(avant, corps(lire(PRECEDENTE)).fn_protect_candidature_statut, 'départ : corps de la migration 20261220103000');
  assert.equal(md5(avant), DEPART);
  assert.equal(md5(apres), APRES);
  assert.equal(migration.split(`'${DEPART}'`).length - 1, 2, 'empreinte de départ : préflight (corps et inventaire)');
  assert.equal(migration.split(`'${APRES}'`).length - 1, 4, 'empreinte de la migration : préflight et post-condition');
  const banc = lire(BANC);
  assert.ok(banc.includes(`'${DEPART}'`) && banc.includes(`'${APRES}'`) && banc.includes(`'${SUPPRIMER}'`));
  // Même empreinte que les suites du staging pour la suppression de compte.
  assert.ok(lire('tests/security/suppression-compte-soignant-effacement.test.sql').includes(`'${SUPPRIMER}'`));
});

test('déclencheur : seule différence, l\'effacement du message dans la transaction qui anonymise le profil du soignant appelant', () => {
  const avant = corps(retour).fn_protect_candidature_statut;
  const apres = corps(migration).fn_protect_candidature_statut;
  const depart = `    IF NEW.message IS DISTINCT FROM OLD.message AND OLD.statut <> 'EN_ATTENTE' THEN
      RAISE EXCEPTION 'Vous ne pouvez plus modifier votre message';`;
  const regle = `    IF NEW.message IS DISTINCT FROM OLD.message AND OLD.statut <> 'EN_ATTENTE'
       AND NOT (
         -- Suppression du compte (fn_supprimer_mon_compte) : effacement du message seulement, dans la transaction qui
         -- anonymise le profil du soignant appelant.
         NEW.message IS NULL
         AND EXISTS (SELECT 1
                       FROM public.soignants s
                      WHERE s.id = auth.uid()
                        AND s.supprime_le = now()
                        AND s.email ~ '^[a-f0-9]{64}@supprime[.]jolene[.]app$')
       ) THEN
      RAISE EXCEPTION 'Vous ne pouvez plus modifier votre message';`;
  assert.equal(avant.split(depart).length - 1, 1);
  assert.equal(apres, avant.replace(depart, () => regle), 'rien d\'autre ne change');
  // La règle est dans la branche du soignant appelant (après auth.uid() = OLD.soignant_id), après le contrôle du statut.
  const position = apres.indexOf(regle);
  assert.ok(apres.lastIndexOf('IF auth.uid() = OLD.soignant_id THEN', position) > apres.lastIndexOf('candidature_transition_context', position));
  assert.ok(apres.lastIndexOf("RAISE EXCEPTION 'Vous ne pouvez pas modifier le statut de votre candidature", position) > 0);
});

test('retour arrière : corps de départ et inventaire ; rien d\'autre', () => {
  assert.doesNotMatch(horsCorps(retour), /\b(GRANT|REVOKE|TRUNCATE|DELETE\s+FROM|DROP\s+\w+|ALTER\s+\w+)\b/i);
  assert.equal(sansCommentaires(retour).split('CREATE OR REPLACE FUNCTION').length - 1, 1);
  assert.match(retour, /UPDATE private\.security_definer_inventory/);
});

test('câblage : test statique et banc lancés par validate-pr', () => {
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.ok(ci.includes('run: node --test tests/node/suppression-compte-message-candidature.node.mjs'));
  assert.ok(ci.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE suppression_message_banc'"));
  assert.ok(ci.includes('PGDATABASE=suppression_message_banc node --test tests/postgres/suppression-compte-message-candidature.pg17.mjs'));
  const banc = lire(BANC);
  assert.ok(banc.includes(`'${MIGRATION}'`) && banc.includes(`'${RETOUR}'`) && banc.includes(`'${PRECEDENTE}'`));
  assert.ok(banc.includes("racineAvant(DUMP_AVANT_MISSIONS_CONTRATS, { avantVersion: '20261217230000' })"));
  assert.ok(banc.includes("public.fn_supprimer_compte_rate_limited()"), 'suppression par le chemin de la fonction Edge delete-account');
});
