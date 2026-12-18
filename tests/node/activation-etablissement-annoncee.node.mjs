// Activation de l'établissement annoncée (migration 20261221090000) : contrôles statiques, sans base.
//
// Règles recopiées ou appelées (prédicat de publication, refus des officines, administrateurs) : empreintes du
// préflight égales au relevé ; prédicat de publication miroir de fn_blocage_publication_etab ; « en attente » égal au
// filtre de la file d'administration ; destinataires administrateurs = accès exigé par la route de la file ; types de
// notification déjà admis ; droits et search_path des fonctions neuves ; liens vers des routes montées ; ni motif ni
// SIRET annoncés ; motif du refus affiché sur la page d'activation et présenté comme tel à l'administrateur ; bancs
// branchés dans validate-pr. L'exécution est prouvée par tests/postgres/activation-etablissement-annoncee.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');

const MIGRATION = 'supabase/migrations/20261221090000_activation_etablissement_annoncee.sql';
const RETOUR = 'db/activation-etablissement-annoncee/retour-arriere.sql';
const migration = lire(MIGRATION);
const dump = lire('supabase/schema/public.sql');

function corps(sql, debutDefinition) {
  const i = sql.indexOf(debutDefinition);
  assert.ok(i >= 0, `${debutDefinition} absente`);
  const s = sql.indexOf('AS $function$', i) + 'AS $function$'.length;
  return sql.slice(s, sql.indexOf('$function$', s));
}
function corpsDuDump(nom) {
  const i = dump.indexOf(`CREATE OR REPLACE FUNCTION "public"."${nom}"(`);
  assert.ok(i >= 0, `${nom} absente du relevé`);
  const suite = dump.slice(i);
  const ouverture = /\bAS\s+(\$[A-Za-z0-9_]*\$)/.exec(suite);
  const debut = ouverture.index + ouverture[0].length;
  return suite.slice(debut, suite.indexOf(ouverture[1], debut));
}
const ANNONCER = 'CREATE OR REPLACE FUNCTION private.fn_trg_annoncer_decision_etablissement()';
const SIGNALER = 'CREATE OR REPLACE FUNCTION private.fn_trg_signaler_dossier_etablissement_complet()';
const PUBLIER = 'CREATE OR REPLACE FUNCTION private.fn_etablissement_peut_publier(p_etab_id uuid)';

test('règles relues : empreintes du préflight égales au relevé, aucune fonction existante redéfinie', () => {
  for (const [nom, empreinte] of [['fn_blocage_publication_etab', 'e191bce36ffa5f78f5e964a89dcffaef'],
    ['dec_verifier_profession_etablissement', 'bb3dcb4aa1b985bd2ff8adbadac934d0'],
    ['fn_list_admin_user_ids', 'e906ed6475c6d01f125d125e734988bf']]) {
    assert.equal(md5(corpsDuDump(nom)), empreinte, `${nom} : relevé = LIVE relu`);
    assert.ok(migration.includes(`IS DISTINCT FROM '${empreinte}'`), `${nom} : préflight`);
  }
  const definitions = [...migration.matchAll(/CREATE OR REPLACE FUNCTION ([a-z_]+\.[a-z_]+)\(/g)].map(m => m[1]).sort();
  assert.deepEqual(definitions, ['private.fn_etablissement_peut_publier', 'private.fn_trg_annoncer_decision_etablissement',
    'private.fn_trg_signaler_dossier_etablissement_complet'], 'seulement des fonctions neuves');
  // Avant la re-baseline, les fonctions neuves sont absentes du relevé ; après, elles peuvent y figurer (définition
  // du schéma private, ou référence d'un déclencheur de public.etablissements) : identiques à la migration.
  for (const nom of definitions) {
    const court = nom.split('.')[1];
    const i = dump.indexOf(`CREATE OR REPLACE FUNCTION "private"."${court}"(`);
    if (i >= 0) {
      const suite = dump.slice(i);
      const ouverture = /\bAS\s+(\$[A-Za-z0-9_]*\$)/.exec(suite);
      const debut = ouverture.index + ouverture[0].length;
      const corpsMigration = migration.slice(migration.indexOf('$', migration.indexOf(`CREATE OR REPLACE FUNCTION ${nom}(`)));
      const tag = /^\$[A-Za-z0-9_]*\$/.exec(corpsMigration)[0];
      assert.equal(suite.slice(debut, suite.indexOf(ouverture[1], debut)),
        corpsMigration.slice(tag.length, corpsMigration.indexOf(tag, tag.length)), `${nom} : relevé = migration`);
    }
    for (const ligne of dump.split('\n').filter(l => l.includes(`"${court}"`) && !l.startsWith('CREATE OR REPLACE FUNCTION'))) {
      assert.match(ligne, new RegExp(`^(CREATE OR REPLACE TRIGGER "trg_zz_(annoncer_decision|signaler_dossier)_etablissement(_complet)?" AFTER UPDATE (OF [a-z_", ]+ )?ON "public"\\."etablissements" FOR EACH ROW WHEN \\(.*\\) EXECUTE FUNCTION "private"\\."${court}"\\(\\);|(REVOKE|GRANT) .*"private"\\."${court}".*|ALTER FUNCTION "private"\\."${court}".*|COMMENT ON FUNCTION "private"\\."${court}".*)$`),
        `${nom} : ligne du relevé inattendue`);
    }
  }
});

test('publication possible : mêmes contrôles que fn_blocage_publication_etab, plus le refus des officines', () => {
  const blocage = corpsDuDump('fn_blocage_publication_etab');
  const predicat = corps(migration, PUBLIER).replace(/\s+/g, ' ');
  // Chaque refus de la fonction de blocage, et sa forme positive dans le prédicat.
  for (const [refus, positif] of [
    ['v.peut_publier_missions IS NOT TRUE', 'e.peut_publier_missions IS TRUE'],
    ["v.statut_verification <> 'VERIFIE'", "e.statut_verification = 'VERIFIE'"],
    ['v.siret_verifie IS NOT TRUE', 'e.siret_verifie IS TRUE'],
    ['v.finess_verifie IS NOT TRUE', 'e.finess_verifie IS TRUE'],
    ['v.representant_identite_verifiee IS NOT TRUE', 'e.representant_identite_verifiee IS TRUE'],
    ['v.rattachement_verifie IS NOT TRUE', 'e.rattachement_verifie IS TRUE'],
    ['v.contrat_service_signe IS NOT TRUE', 'e.contrat_service_signe IS TRUE'],
    ['v.bloque_auto_le IS NOT NULL', 'e.bloque_auto_le IS NULL'],
    ["statut IN ('EMISE', 'EN_RETARD')", "f.statut IN ('EMISE', 'EN_RETARD')"],
    ["type_document IN ('FACTURE', 'FACTURE_COMPLEMENTAIRE')", "f.type_document IN ('FACTURE', 'FACTURE_COMPLEMENTAIRE')"],
    ['montant_a_payer > 0 AND NOT rapprochement_paiement_requis', 'f.montant_a_payer > 0 AND NOT f.rapprochement_paiement_requis'],
    ['date_echeance < current_date', 'f.date_echeance < CURRENT_DATE'],
    ['WHERE id = p_etab_id AND supprime_le IS NULL', 'WHERE e.id = p_etab_id AND e.supprime_le IS NULL'],
  ]) {
    assert.ok(blocage.includes(refus), `relevé : ${refus}`);
    assert.ok(predicat.includes(positif), `prédicat : ${positif}`);
  }
  assert.ok(corpsDuDump('dec_verifier_profession_etablissement').includes("IF v_type = 'PHARMACIE_OFFICINE' THEN"));
  assert.ok(predicat.includes("e.type IS DISTINCT FROM 'PHARMACIE_OFFICINE'::public.type_etablissement"));
  assert.match(migration, /REVOKE ALL ON FUNCTION private\.fn_etablissement_peut_publier\(uuid\) FROM PUBLIC, anon, authenticated;/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION private\.fn_etablissement_peut_publier\(uuid\) TO service_role;/);
});

test('annonce de la décision : textes, nom de l’établissement, « publier » seulement si vrai, ni motif ni SIRET', () => {
  const annoncer = corps(migration, ANNONCER);
  assert.ok(annoncer.includes("IF private.fn_etablissement_peut_publier(NEW.id) THEN\n"
    + "        v_corps := 'L’équipe Jolene a validé le dossier de ' || v_nom || '. Vous pouvez publier vos missions.';\n"
    + "        v_lien := '/etablissement/missions/creer';\n"
    + '      ELSE\n'
    + "        v_corps := 'L’équipe Jolene a validé le dossier de ' || v_nom || '.';\n"
    + "        v_lien := '/etablissement/tableau-de-bord';"));
  assert.equal(annoncer.split('Vous pouvez publier').length - 1, 1, 'une seule occurrence, sous la condition');
  assert.ok(annoncer.includes("v_nom := COALESCE(NULLIF(pg_catalog.btrim(NEW.nom), ''), 'votre établissement');"));
  assert.doesNotMatch(annoncer, /motif_rejet|NEW\.siret|NEW\.finess|representant_(nom|prenom)/);
  // Destinataires : compte et membres actifs PROPRIETAIRE / ADMIN_GROUPE (le nom n'est montré qu'à eux).
  assert.ok(annoncer.includes("AND me.role IN ('PROPRIETAIRE', 'ADMIN_GROUPE') AND me.user_id IS NOT NULL"));
  assert.match(migration, /WHEN \(OLD\.statut_verification IS DISTINCT FROM NEW\.statut_verification\n\s+AND NEW\.statut_verification IN \('VERIFIE', 'REJETE'\)\)/);
});

test('dossier prêt à vérifier : « en attente » = filtre de la file, destinataires = accès de la route, une alerte par cycle', () => {
  const file = corpsDuDump('fn_admin_lister_etablissements_a_verifier');
  assert.ok(file.includes("WHERE e.supprime_le IS NULL"));
  assert.ok(file.includes("COALESCE(e.statut_verification, 'EN_ATTENTE') IN ('EN_ATTENTE', 'EN_COURS')"));
  const i = migration.indexOf('CREATE TRIGGER trg_zz_signaler_dossier_etablissement_complet');
  const quand = migration.slice(i, migration.indexOf('EXECUTE FUNCTION', i));
  for (const cote of ['NEW', 'OLD']) {
    assert.ok(quand.includes(`${cote}.supprime_le IS NULL`));
    assert.ok(quand.includes(`COALESCE(${cote}.statut_verification, 'EN_ATTENTE') IN ('EN_ATTENTE', 'EN_COURS')`));
  }
  assert.match(quand, /AND NOT \(\n\s+OLD\.supprime_le IS NULL/, 'entrée dans l’état, pas présence');
  assert.doesNotMatch(migration, /CREATE UNIQUE INDEX|ON CONFLICT \(destinataire_id/, 'plus de marque « une fois pour toujours »');
  // Route de la file : groupe Utilisateurs ; le signalement filtre sur ce groupe.
  assert.ok(lire('src/App.tsx').includes('<Route path="/admin/verification-etablissements" element={<RouteAdminProtegee accesRequis={ADMIN_ACCESS.UTILISATEURS}>'));
  assert.ok(lire('src/lib/adminAccess.ts').includes("UTILISATEURS: 'Utilisateurs',"));
  const signaler = corps(migration, SIGNALER);
  assert.ok(signaler.includes("AND 'Utilisateurs' = ANY (ea.acces_groupes);"));
  assert.doesNotMatch(signaler, /NEW\.(nom|siret|finess)|motif_rejet|representant_(nom|prenom)/, 'aucune donnée de l’établissement');
});

test('annonces : types déjà admis par le relevé, aucune contrainte modifiée, aucun e-mail', () => {
  const check = dump.match(/CONSTRAINT "notifications_type_check" CHECK \(([^\n]*)\)/)[1];
  for (const type of ['DOCUMENT_VERIFIE', 'DOCUMENT_REJETE', 'SYSTEM']) {
    assert.ok(check.includes(`'${type}'::"text"`), `${type} admis`);
    assert.ok(migration.includes(`'${type}'`), `${type} utilisé`);
  }
  assert.doesNotMatch(migration, /ALTER TABLE[^;]*(DROP|ADD) CONSTRAINT/i, 'aucune contrainte touchée');
  assert.doesNotMatch(migration, /\b(DROP TABLE|TRUNCATE|DELETE FROM|DROP COLUMN|DROP FUNCTION)\b/i, 'aucune opération destructive');
  assert.doesNotMatch(migration, /send-email|net\.http_post|EMAIL_NOTIF/i, 'aucun e-mail');
});

test('annonces : liens vers des routes montées', () => {
  const app = lire('src/App.tsx');
  for (const lien of ['/etablissement/missions/creer', '/etablissement/tableau-de-bord', '/etablissement/activer',
    '/admin/verification-etablissements']) {
    assert.ok(migration.includes(`'${lien}'`), `${lien} dans la migration`);
    assert.ok(app.includes(`path="${lien}"`), `${lien} monté dans App.tsx`);
  }
});

test('fonctions de déclencheur : SECURITY DEFINER, search_path vide, droits retirés, inventaire, erreur avalée', () => {
  for (const definition of [ANNONCER, SIGNALER]) {
    const nom = definition.match(/private\.([a-z_]+)\(/)[1];
    const i = migration.indexOf(definition);
    assert.match(migration.slice(i, i + 200), /RETURNS trigger\n LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO ''\n/);
    assert.ok(migration.includes(`REVOKE ALL ON FUNCTION private.${nom}() FROM PUBLIC, anon, authenticated;`));
    assert.ok(migration.includes(`GRANT EXECUTE ON FUNCTION private.${nom}() TO service_role;`));
    assert.ok(migration.includes(`SELECT 'private.${nom}()', 'SERVICE_ONLY_REVOQUE'`), `${nom} : inventaire`);
    assert.match(corps(migration, definition), /EXCEPTION WHEN OTHERS THEN\n(?:\s*--[^\n]*\n)?\s*RAISE WARNING '[A-Z_]+ : %', SQLSTATE;/);
  }
  const i = migration.indexOf(PUBLIER);
  assert.match(migration.slice(i, i + 160), /RETURNS boolean\n LANGUAGE sql\n STABLE\n SET search_path TO ''\n/, 'prédicat sans SECURITY DEFINER');
});

test('page d’activation : motif du refus affiché, libellé lisible, consigne sans motif ; motif présenté comme tel à l’administrateur', () => {
  const page = lire('src/pages/ActiverEtablissement.tsx');
  assert.match(page, /\.select\('[^']*\bmotif_rejet\b[^']*'\)/, 'motif lu (RLS pol_etab_select : compte et membres de l’établissement)');
  assert.ok(!page.includes('Le statut final est « {etab?.statut_verification'), 'plus de code brut affiché');
  assert.ok(page.includes('support@jolene.app'));
  assert.ok(dump.includes('CREATE POLICY "pol_etab_select" ON "public"."etablissements" FOR SELECT TO "authenticated" USING (((("id" = ( SELECT "public"."mon_etablissement_id"() AS "mon_etablissement_id"))'));
  const admin = lire('src/pages/admin/AdminVerificationEtablissements.tsx');
  assert.ok(admin.includes('Ce motif sera montré tel quel à l’établissement sur sa page d’activation.'));
});

test('retour arrière et bancs branchés', () => {
  const retour = lire(RETOUR);
  for (const objet of ['DROP TRIGGER IF EXISTS trg_zz_annoncer_decision_etablissement ON public.etablissements;',
    'DROP TRIGGER IF EXISTS trg_zz_signaler_dossier_etablissement_complet ON public.etablissements;',
    'DROP FUNCTION IF EXISTS private.fn_trg_annoncer_decision_etablissement();',
    'DROP FUNCTION IF EXISTS private.fn_trg_signaler_dossier_etablissement_complet();',
    'DROP FUNCTION IF EXISTS private.fn_etablissement_peut_publier(uuid);']) {
    assert.ok(retour.includes(objet), objet);
  }
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.ok(ci.includes('node --test tests/node/activation-etablissement-annoncee.node.mjs'));
  assert.ok(ci.includes('PGDATABASE=activation_etablissement_banc node --test tests/postgres/activation-etablissement-annoncee.pg17.mjs'));
  assert.ok(ci.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE activation_etablissement_banc'"));
});
