// Contrat signé des deux côtés : rupture enregistrée, pointage sur le contrat du titulaire, rappel DPAE_ANNULATION
// verrouillé (migrations du 12/12/2026), contrôles sans réseau ni base :
//   * 20261212130000 : fn_pointer_arrivee et fn_scanner_code_pointage ne diffèrent du corps du dump (LIVE relu en
//     production le 12/12/2026) que par les écarts déclarés ; messages d'erreur inchangés ;
//   * 20261212130500 : paramètre à 0 par défaut, ON CONFLICT DO NOTHING, déclencheur limité à DPAE_ANNULATION, aucune
//     exception levée ;
//   * 20261212131000 : dec_proteger_signature_contrat = corps du dump + la seule branche terminale ;
//     fn_annuler_candidature_soignant = corps de 20261212123000 avec la lecture du contrat avant la libération ;
//   * règles de migration (horodatage, pas de BEGIN/COMMIT ni de $$ nu, préflight sur les empreintes LIVE) ;
//   * câblage : validate-pr (étape node, suite staging, banc PostgreSQL 17), documentation du verrou.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

const read = chemin => readFileSync(new URL(`../../${chemin}`, import.meta.url), 'utf8');
const md5 = texte => createHash('md5').update(texte).digest('hex');
const DUMP = read('supabase/schema/public.sql');
const POINTAGE = '20261212130000_pointage_contrat_du_titulaire.sql';
const VERROU = '20261212130500_verrou_rappel_dpae_annulation.sql';
const RUPTURE = '20261212131000_rupture_contrat_signe_enregistree.sql';
const ANNULATION_1236 = '20261212123000_annulation_candidature_contrat_du_soignant.sql';

/** Corps entre `AS <étiquette>` et l'étiquette fermante, à partir de l'en-tête donné. */
function corps(sql, entete, etiquette) {
  const i = sql.indexOf(entete);
  assert.ok(i >= 0, `en-tête absent : ${entete}`);
  const j = sql.indexOf(`AS ${etiquette}`, i) + `AS ${etiquette}`.length;
  return sql.slice(j, sql.indexOf(etiquette, j));
}
const corpsDump = nom => corps(DUMP, `CREATE OR REPLACE FUNCTION "public"."${nom}"(`, '$$');
function derive(source, remplacements, nom) {
  let resultat = source;
  for (const [avant, apres] of remplacements) {
    assert.equal(resultat.split(avant).length - 1, 1, `${nom} : fragment attendu une fois : ${avant}`);
    resultat = resultat.replace(avant, apres);
  }
  return resultat;
}

const EMPREINTES = {
  fn_pointer_arrivee: ['1b7f48c277e8ec53a353fb13702f6f90', '0c9abee2f3913b5bbd4b6035af786852'],
  fn_scanner_code_pointage: ['4568c8a01be5be24587cffa9bdd9c1c3', 'e7d16e35daa54ba46de82598558067f8'],
  dec_proteger_signature_contrat: ['74fc529a241273583515084a5e27a1d5', '0a9ca587f70235487c98088b19365708'],
  fn_annuler_candidature_soignant: ['fe9d0ee952b031e342fe7886cfe71115', '25b2d27564d0079592e1e3809638ed9f'],
};

test('migrations : horodatages après #1236, sans transaction interne ni $$ nu, préflights sur les empreintes', () => {
  const versions = readdirSync(new URL('../../supabase/migrations/', import.meta.url)).filter(n => /^\d{14}_/.test(n)).sort();
  const i = versions.indexOf(ANNULATION_1236);
  assert.ok(i >= 0);
  assert.deepEqual(versions.slice(i + 1, i + 4), [POINTAGE, VERROU, RUPTURE]);
  for (const nom of [POINTAGE, VERROU, RUPTURE]) {
    const sql = read(`supabase/migrations/${nom}`);
    assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im, nom);
    assert.ok(!sql.includes('$$'), `${nom} : dollar-quoting nu`);
  }
  const pointage = read(`supabase/migrations/${POINTAGE}`);
  const rupture = read(`supabase/migrations/${RUPTURE}`);
  for (const [nom, [avant, apres]] of Object.entries(EMPREINTES)) {
    const sql = ['fn_pointer_arrivee', 'fn_scanner_code_pointage'].includes(nom) ? pointage : rupture;
    assert.ok(sql.split(`'${avant}'`).length - 1 >= 1 && sql.split(`'${apres}'`).length - 1 >= 2, `${nom} : empreintes du préflight`);
  }
  assert.match(rupture, /'dec_verrou_rappel_dpae_annulation'[\s\S]*RUPTURE_SIGNEE_PREFLIGHT : verrou du rappel/);
  assert.doesNotMatch(pointage + rupture, /^\s*(GRANT|REVOKE)\b/im, 'droits inchangés : aucun GRANT ni REVOKE');
});

test('pointage : contrat du titulaire exigé, messages inchangés, deux écarts seulement', () => {
  const sql = read(`supabase/migrations/${POINTAGE}`);
  const pointer = corps(sql, 'CREATE OR REPLACE FUNCTION public.fn_pointer_arrivee(', '$fn_pointer_arrivee_titulaire$');
  const attenduPointer = derive(corpsDump('fn_pointer_arrivee'), [
    [`  IF v_mission.soignant_assigne_id != auth.uid() THEN RETURN '{"error":"Accès refusé"}'::JSONB; END IF;\n`,
     `  IF auth.uid() IS NOT NULL AND v_mission.soignant_assigne_id IS DISTINCT FROM auth.uid() THEN RETURN '{"error":"Accès refusé"}'::JSONB; END IF;\n`],
    [`  SELECT * INTO v_contrat FROM contrats_mission WHERE mission_id = p_mission_id AND statut = 'SIGNE_COMPLET';\n`,
     `  -- Contrat signé du titulaire actuel (le plus récent), jamais celui d'un ancien titulaire de la mission.\n`
     + `  SELECT * INTO v_contrat FROM contrats_mission\n   WHERE mission_id = p_mission_id\n`
     + `     AND soignant_id = v_mission.soignant_assigne_id\n     AND statut = 'SIGNE_COMPLET'\n`
     + `   ORDER BY cree_le DESC, id DESC\n   LIMIT 1;\n`],
  ], 'fn_pointer_arrivee');
  assert.equal(pointer, attenduPointer);
  assert.equal(md5(pointer), EMPREINTES.fn_pointer_arrivee[1]);
  assert.match(pointer, /RETURN '\{"error":"Le contrat doit être signé avant le pointage\."\}'::JSONB;/);

  const scanner = corps(sql, 'CREATE OR REPLACE FUNCTION public.fn_scanner_code_pointage(', '$fn_scanner_code_titulaire$');
  assert.equal(md5(scanner), EMPREINTES.fn_scanner_code_pointage[1]);
  assert.match(scanner, /RAISE EXCEPTION 'Le contrat doit être signé avant le pointage\.' USING ERRCODE = 'check_violation';/);
  assert.equal(md5(corpsDump('fn_pointer_arrivee')), EMPREINTES.fn_pointer_arrivee[0], 'dump : corps LIVE relu');
});

test('rupture : branche terminale seule dans dec_proteger_signature_contrat, contrat lu avant la libération', () => {
  const sql = read(`supabase/migrations/${RUPTURE}`);
  const proteger = corps(sql, 'CREATE OR REPLACE FUNCTION public.dec_proteger_signature_contrat(', '$dec_proteger_signature_terminal$');
  assert.equal(md5(corpsDump('dec_proteger_signature_contrat')), EMPREINTES.dec_proteger_signature_contrat[0]);
  assert.equal(proteger, derive(corpsDump('dec_proteger_signature_contrat'), [[
    `    -- Auto-update du statut\n    IF NEW.signature_soignant = TRUE AND NEW.signature_etablissement = TRUE THEN\n`,
    `    -- Auto-update du statut, sauf statut terminal (annulation, rupture) : il est conservé tel qu'écrit.\n`
    + `    IF NEW.statut IN ('ANNULE', 'RUPTURE_SOIGNANT', 'RUPTURE_ETAB') THEN\n        NULL;\n`
    + `    ELSIF NEW.signature_soignant = TRUE AND NEW.signature_etablissement = TRUE THEN\n`]], 'dec_proteger'));
  assert.equal(md5(proteger), EMPREINTES.dec_proteger_signature_contrat[1]);
  assert.doesNotMatch(sql, /CREATE OR REPLACE FUNCTION public\.dec_proteger_signature_contrat\(\)\s+RETURNS trigger\s+LANGUAGE plpgsql\s+SECURITY DEFINER/);

  const annuler = corps(sql, 'CREATE OR REPLACE FUNCTION public.fn_annuler_candidature_soignant(', '$fn_annuler_candidature_rupture$');
  const source = corps(read(`supabase/migrations/${ANNULATION_1236}`), 'CREATE OR REPLACE FUNCTION public.fn_annuler_candidature_soignant(', '$fn_annuler_candidature$');
  assert.equal(md5(source), EMPREINTES.fn_annuler_candidature_soignant[0]);
  assert.equal(md5(annuler), EMPREINTES.fn_annuler_candidature_soignant[1]);
  assert.ok(annuler.indexOf('SELECT * INTO v_contrat FROM public.contrats_mission') < annuler.indexOf('soignant_assigne_id = NULL'));
  assert.equal(annuler.split('SELECT * INTO v_contrat').length - 1, 1);
  assert.match(annuler, /IF v_contrat\.id IS NOT NULL THEN\n    UPDATE public\.contrats_mission SET\n      statut = 'RUPTURE_SOIGNANT'/);
});

test('verrou du rappel : paramètre à 0, jamais réarmé au rejeu, déclencheur sans exception limité à DPAE_ANNULATION', () => {
  const sql = read(`supabase/migrations/${VERROU}`);
  assert.match(sql, /VALUES \('dpae_annulation_rappel_actif', 0,[\s\S]*?ON CONFLICT \(cle\) DO NOTHING;/);
  assert.match(sql, /BEFORE INSERT ON public\.externalisation_actions\s+FOR EACH ROW\s+WHEN \(NEW\.type_action = 'DPAE_ANNULATION'\)/);
  const fonction = corps(sql, 'CREATE OR REPLACE FUNCTION public.dec_verrou_rappel_dpae_annulation(', '$dec_verrou_rappel_dpae$');
  assert.doesNotMatch(fonction, /RAISE/);
  assert.match(fonction, /COALESCE\(\(SELECT p\.valeur FROM public\.parametres_systeme p WHERE p\.cle = 'dpae_annulation_rappel_actif'\), 0\) <> 1/);
  assert.match(fonction, /NEW\.statut := 'CANCELLED';/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.dec_verrou_rappel_dpae_annulation\(\) FROM PUBLIC, anon, authenticated;/);
  assert.doesNotMatch(sql, /SECURITY DEFINER\s*\n\s*SET search_path TO 'public'\s*\nAS \$dec_verrou/);
  const doc = read('docs/WORKER_EXTERNALISATION.md');
  for (const fragment of ['dpae_annulation_rappel_actif', VERROU, 'Annulez la DPAE sur Net-Entreprises sous 48h.',
    'Action requise — annuler la DPAE du contrat', 'À valider par la fondatrice']) {
    assert.ok(doc.includes(fragment), `documentation du verrou : ${fragment}`);
  }
  // Le texte documenté est bien celui de l'Edge (aucune modification de l'Edge par ce lot).
  assert.ok(read('supabase/functions/process-externalisation-actions/index.ts')
    .includes('corps: `Contrat ${contrat.numero_contrat || ""} annulé. Annulez la DPAE sur Net-Entreprises sous 48h.`'));
});

test('câblage : validate-pr (node, suite staging, banc PostgreSQL 17)', () => {
  const ci = read('.github/workflows/validate-pr.yml');
  assert.match(ci, /node --test tests\/node\/rupture-contrat-signe\.node\.mjs/);
  assert.match(ci, /tests\/security\/rupture-contrat-signe\.test\.sql/);
  assert.match(ci, /CREATE DATABASE rupture_contrat_signe_banc'\n\s+PGDATABASE=rupture_contrat_signe_banc node --test tests\/postgres\/rupture-contrat-signe\.pg17\.mjs/);
  assert.ok(ci.indexOf('tests/security/regime-mission-rouverte.test.sql') < ci.indexOf('tests/security/rupture-contrat-signe.test.sql'));
});
