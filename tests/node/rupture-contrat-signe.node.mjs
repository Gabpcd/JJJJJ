// Contrat signé des deux côtés : rupture enregistrée, pointage sur le contrat du titulaire, rappel DPAE_ANNULATION
// verrouillé (migrations du 12/12/2026), contrôles sans réseau ni base :
//   * 20261212130000 : fn_pointer_arrivee et fn_scanner_code_pointage ne diffèrent du corps du dump (LIVE relu en
//     production le 12/12/2026) que par les écarts déclarés ; messages d'erreur inchangés ;
//   * 20261212130500 : verrou inconditionnel (aucun paramètre, aucune table lue), déclencheur limité à DPAE_ANNULATION
//     et DPAE_ANNULATION_NOTIF, tout statut inséré autre que CANCELLED ou DONE, aucune exception levée ;
//   * 20261212131000 : dec_proteger_signature_contrat = corps du dump + la seule branche terminale ;
//     fn_annuler_candidature_soignant = corps de 20261212123000 avec la lecture du contrat avant la libération ;
//   * 20261212131500 : fn_mes_dpae = corps du dump + le seul filtre des contrats signés puis annulés ou rompus (sauf
//     contrat plus récent de la même mission listé, alors DPAE déclarée) ; préflight : empreinte LIVE ou finale seulement ;
//   * règles de migration (horodatage, pas de BEGIN/COMMIT ni de $$ nu, préflight sur les empreintes LIVE) ;
//   * câblage : validate-pr (étape node, suite staging, banc PostgreSQL 17), documentation du verrou.
// Après la re-baseline qui intègre ces migrations, le dump porte les corps APRÈS : le corps LIVE est alors reconstitué
// depuis la migration (écarts défaits) et vérifié par son empreinte relue en production (corpsLive).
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
const MES_DPAE = '20261212131500_mes_dpae_contrat_signe_rompu.sql';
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
  fn_mes_dpae: ['d039081ef6328df33c983199b984f240', '46073f37173b2d017e40a28f5ed1d154'],
};
// Fonction neuve (pas de corps LIVE) : empreinte du corps, la même que l'assertion A7 de la suite staging.
const EMPREINTE_VERROU = '84eaf07cad2888fe174907c7b123d73e';

/**
 * Corps LIVE d'avant la migration. Tant que le dump n'est pas re-baseliné, c'est son corps (empreinte LIVE relue en
 * production). Après la re-baseline (corps du dump = corps de la migration), il est reconstitué en défaisant les écarts
 * déclarés, chacun présent une fois, et doit retrouver l'empreinte LIVE : même preuve, sans dump d'avant.
 */
function corpsLive(nom, corpsMigration, remplacements) {
  const [live, finale] = EMPREINTES[nom];
  const duDump = corpsDump(nom);
  if (md5(duDump) === live) return duDump;
  assert.equal(md5(duDump), finale, `${nom} : dump ni LIVE ni re-baseliné`);
  assert.equal(duDump, corpsMigration, `${nom} : dump re-baseliné = corps de la migration`);
  const reconstitue = derive(corpsMigration, remplacements.map(([avant, apres]) => [apres, avant]), nom);
  assert.equal(md5(reconstitue), live, `${nom} : écarts défaits = corps LIVE relu`);
  return reconstitue;
}

test('dump courant : tout LIVE d’avant (pas encore re-baseliné) ou tout APRÈS les quatre migrations', () => {
  // fn_annuler_candidature_soignant : dans un dump d'avant #1236, corps LIVE d'avant 20261212123000 (préflight de #1236).
  const avantAussi = { fn_annuler_candidature_soignant: 'de94f91ff48fb57c98bd5e4963560452' };
  const etats = Object.entries(EMPREINTES).map(([nom, [live, finale]]) => {
    const e = md5(corpsDump(nom));
    return e === live || e === avantAussi[nom] ? 'AVANT' : e === finale ? 'APRES' : `AUTRE:${nom}`;
  });
  const verrou = DUMP.includes('CREATE OR REPLACE FUNCTION "public"."dec_verrou_rappel_dpae_annulation"(')
    ? (md5(corpsDump('dec_verrou_rappel_dpae_annulation')) === EMPREINTE_VERROU ? 'APRES' : 'AUTRE:verrou') : 'AVANT';
  assert.equal(new Set([...etats, verrou]).size, 1, `dump courant incohérent : ${[...etats, verrou].join(', ')}`);
  assert.ok(['AVANT', 'APRES'].includes(verrou));
});

test('migrations : horodatages après #1236, sans transaction interne ni $$ nu, préflights sur les empreintes', () => {
  const versions = readdirSync(new URL('../../supabase/migrations/', import.meta.url)).filter(n => /^\d{14}_/.test(n)).sort();
  const i = versions.indexOf(ANNULATION_1236);
  assert.ok(i >= 0);
  assert.deepEqual(versions.slice(i + 1, i + 5), [POINTAGE, VERROU, RUPTURE, MES_DPAE]);
  for (const nom of [POINTAGE, VERROU, RUPTURE, MES_DPAE]) {
    const sql = read(`supabase/migrations/${nom}`);
    assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im, nom);
    assert.ok(!sql.includes('$$'), `${nom} : dollar-quoting nu`);
  }
  const pointage = read(`supabase/migrations/${POINTAGE}`);
  const rupture = read(`supabase/migrations/${RUPTURE}`);
  const mesDpae = read(`supabase/migrations/${MES_DPAE}`);
  for (const [nom, [avant, apres]] of Object.entries(EMPREINTES)) {
    const sql = ['fn_pointer_arrivee', 'fn_scanner_code_pointage'].includes(nom) ? pointage
      : nom === 'fn_mes_dpae' ? mesDpae : rupture;
    assert.ok(sql.split(`'${avant}'`).length - 1 >= 1 && sql.split(`'${apres}'`).length - 1 >= 2, `${nom} : empreintes du préflight`);
  }
  assert.match(rupture, /'dec_verrou_rappel_dpae_annulation'[\s\S]*RUPTURE_SIGNEE_PREFLIGHT : verrou du rappel/);
  assert.doesNotMatch(pointage + rupture + mesDpae, /^\s*(GRANT|REVOKE)\b/im, 'droits inchangés : aucun GRANT ni REVOKE');
});

test('pointage : contrat du titulaire exigé, messages inchangés, deux écarts seulement', () => {
  const sql = read(`supabase/migrations/${POINTAGE}`);
  const pointer = corps(sql, 'CREATE OR REPLACE FUNCTION public.fn_pointer_arrivee(', '$fn_pointer_arrivee_titulaire$');
  const ecartsPointer = [
    [`  IF v_mission.soignant_assigne_id != auth.uid() THEN RETURN '{"error":"Accès refusé"}'::JSONB; END IF;\n`,
     `  IF auth.uid() IS NOT NULL AND v_mission.soignant_assigne_id IS DISTINCT FROM auth.uid() THEN RETURN '{"error":"Accès refusé"}'::JSONB; END IF;\n`],
    [`  SELECT * INTO v_contrat FROM contrats_mission WHERE mission_id = p_mission_id AND statut = 'SIGNE_COMPLET';\n`,
     `  -- Contrat signé du titulaire actuel (le plus récent), jamais celui d'un ancien titulaire de la mission.\n`
     + `  SELECT * INTO v_contrat FROM contrats_mission\n   WHERE mission_id = p_mission_id\n`
     + `     AND soignant_id = v_mission.soignant_assigne_id\n     AND statut = 'SIGNE_COMPLET'\n`
     + `   ORDER BY cree_le DESC, id DESC\n   LIMIT 1;\n`],
  ];
  const attenduPointer = derive(corpsLive('fn_pointer_arrivee', pointer, ecartsPointer), ecartsPointer, 'fn_pointer_arrivee');
  assert.equal(pointer, attenduPointer);
  assert.equal(md5(pointer), EMPREINTES.fn_pointer_arrivee[1]);
  assert.match(pointer, /RETURN '\{"error":"Le contrat doit être signé avant le pointage\."\}'::JSONB;/);

  const scanner = corps(sql, 'CREATE OR REPLACE FUNCTION public.fn_scanner_code_pointage(', '$fn_scanner_code_titulaire$');
  assert.equal(md5(scanner), EMPREINTES.fn_scanner_code_pointage[1]);
  assert.match(scanner, /RAISE EXCEPTION 'Le contrat doit être signé avant le pointage\.' USING ERRCODE = 'check_violation';/);
  // Dump : corps LIVE relu, ou (re-baseline) corps de la migration.
  assert.ok([EMPREINTES.fn_scanner_code_pointage[0], md5(scanner)].includes(md5(corpsDump('fn_scanner_code_pointage'))),
    'dump : fn_scanner_code_pointage LIVE ou re-baseliné');
});

test('rupture : branche terminale seule dans dec_proteger_signature_contrat, contrat lu avant la libération', () => {
  const sql = read(`supabase/migrations/${RUPTURE}`);
  const proteger = corps(sql, 'CREATE OR REPLACE FUNCTION public.dec_proteger_signature_contrat(', '$dec_proteger_signature_terminal$');
  const ecartsProteger = [[
    `    -- Auto-update du statut\n    IF NEW.signature_soignant = TRUE AND NEW.signature_etablissement = TRUE THEN\n`,
    `    -- Auto-update du statut, sauf statut terminal (annulation, rupture) : il est conservé tel qu'écrit.\n`
    + `    IF NEW.statut IN ('ANNULE', 'RUPTURE_SOIGNANT', 'RUPTURE_ETAB') THEN\n        NULL;\n`
    + `    ELSIF NEW.signature_soignant = TRUE AND NEW.signature_etablissement = TRUE THEN\n`]];
  assert.equal(proteger, derive(corpsLive('dec_proteger_signature_contrat', proteger, ecartsProteger), ecartsProteger, 'dec_proteger'));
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

test('verrou du rappel : inconditionnel, sans paramètre, sans exception, sur les deux types du rappel', () => {
  const sql = read(`supabase/migrations/${VERROU}`);
  // Aucun interrupteur d'administration : lever le verrou passe par une migration validée (HARD STOP n°4).
  assert.doesNotMatch(sql, /dpae_annulation_rappel_actif/);
  assert.doesNotMatch(sql, /INSERT INTO public\.parametres_systeme/);
  assert.match(sql, /BEFORE INSERT ON public\.externalisation_actions\s+FOR EACH ROW\s+WHEN \(NEW\.type_action IN \('DPAE_ANNULATION', 'DPAE_ANNULATION_NOTIF'\)\)/);
  const fonction = corps(sql, 'CREATE OR REPLACE FUNCTION public.dec_verrou_rappel_dpae_annulation(', '$dec_verrou_rappel_dpae$');
  assert.doesNotMatch(fonction, /RAISE/);
  assert.equal(md5(fonction), EMPREINTE_VERROU);
  assert.doesNotMatch(fonction, /parametres_systeme|SELECT/, 'le verrou ne lit aucune table');
  assert.match(fonction, /NEW\.statut := 'CANCELLED';/);
  assert.match(fonction, /NEW\.type_action IN \('DPAE_ANNULATION', 'DPAE_ANNULATION_NOTIF'\)\n\s+AND COALESCE\(NEW\.statut, 'PENDING'\) NOT IN \('CANCELLED', 'DONE'\)/);
  assert.doesNotMatch(fonction, /NEW\.statut = 'PENDING'/, 'tout statut inséré est couvert, pas seulement PENDING');
  // Les deux types du verrou sont exactement ceux que l'Edge envoie au même rappel.
  assert.match(read('supabase/functions/process-externalisation-actions/index.ts'),
    /case "DPAE_ANNULATION":\n\s+case "DPAE_ANNULATION_NOTIF":\n\s+return dispatchDpaeAnnulation\(admin, action\);/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.dec_verrou_rappel_dpae_annulation\(\) FROM PUBLIC, anon, authenticated;/);
  assert.doesNotMatch(sql, /SECURITY DEFINER\s*\n\s*SET search_path TO 'public'\s*\nAS \$dec_verrou/);
  const doc = read('docs/WORKER_EXTERNALISATION.md');
  assert.ok(!doc.includes('dpae_annulation_rappel_actif'), 'documentation : plus de paramètre');
  for (const fragment of ['inconditionnel', 'par une migration', VERROU, 'Annulez la DPAE sur Net-Entreprises sous 48h.',
    'Action requise — annuler la DPAE du contrat', 'validée par la fondatrice', 'DPAE_ANNULATION_NOTIF', '**Limite.**',
    'HARD STOP n°4', 'RUPTURE_SOIGNANT', 'l. 850-869', 'l. 857-858',
    // Périmètre : la file d'actions ; la réservation du gabarit e-mail relève d'un lot dédié.
    'Le verrou couvre la file d\'actions. La réservation du gabarit e-mail aux\nappels de service est traitée par un lot dédié.']) {
    assert.ok(doc.includes(fragment), `documentation du verrou : ${fragment}`);
  }
  // Le texte documenté est bien celui de l'Edge (aucune modification de l'Edge par ce lot).
  assert.ok(read('supabase/functions/process-externalisation-actions/index.ts')
    .includes('corps: `Contrat ${contrat.numero_contrat || ""} annulé. Annulez la DPAE sur Net-Entreprises sous 48h.`'));
});

test('« Mes DPAE » : contrat signé puis annulé ou rompu listé sans doublon par mission, un seul écart', () => {
  const sql = read(`supabase/migrations/${MES_DPAE}`);
  const fonction = corps(sql, 'CREATE OR REPLACE FUNCTION public.fn_mes_dpae(', '$fn_mes_dpae_rompu$');
  const ecartsMesDpae = [[
    "    AND cm.statut IN ('SIGNE_COMPLET', 'SIGNE_PARTIEL');\n",
    "    AND (cm.statut IN ('SIGNE_COMPLET', 'SIGNE_PARTIEL')\n"
    + "         -- Contrat signé des deux côtés puis annulé ou rompu : reste listé, comme avant que le statut terminal ne\n"
    + "         -- s'enregistre (20261212131000), sauf s'il existe pour la même mission et le même soignant un contrat plus\n"
    + "         -- récent que cette fonction liste elle-même : il n'est alors listé que si une DPAE y a été déclarée (pas\n"
    + "         -- deux lignes « à confirmer » pour la même mission).\n"
    + "         OR (cm.statut IN ('RUPTURE_SOIGNANT', 'RUPTURE_ETAB', 'ANNULE')\n"
    + "             AND cm.signature_soignant IS TRUE AND cm.signature_etablissement IS TRUE\n"
    + "             AND (cm.dpae_effectuee IS TRUE\n"
    + "                  OR NOT EXISTS (\n"
    + "                    SELECT 1 FROM public.contrats_mission cr\n"
    + "                     WHERE cr.mission_id = cm.mission_id AND cr.soignant_id = cm.soignant_id\n"
    + "                       AND (cr.cree_le, cr.id) > (cm.cree_le, cm.id)\n"
    + "                       AND public.fn_type_contrat_salarie(cr.type_contrat)\n"
    + "                       AND (cr.statut IN ('SIGNE_COMPLET', 'SIGNE_PARTIEL')\n"
    + "                            OR (cr.statut IN ('RUPTURE_SOIGNANT', 'RUPTURE_ETAB', 'ANNULE')\n"
    + "                                AND cr.signature_soignant IS TRUE AND cr.signature_etablissement IS TRUE))))));\n"]];
  assert.equal(fonction, derive(corpsLive('fn_mes_dpae', fonction, ecartsMesDpae), ecartsMesDpae, 'fn_mes_dpae'));
  // Préflight : une seule empreinte de départ (production), plus l'empreinte finale pour le rejeu, par leur valeur.
  assert.ok(sql.includes(`IF pg_catalog.md5(p.prosrc) NOT IN ('${EMPREINTES.fn_mes_dpae[0]}', '${EMPREINTES.fn_mes_dpae[1]}') THEN`),
    'préflight : empreinte LIVE ou finale seulement');
  assert.equal(sql.match(/'[0-9a-f]{32}'/g).length, 4, 'préflight (2), prérequis (1), post-condition (1) : aucune autre empreinte');
  assert.equal(md5(fonction), EMPREINTES.fn_mes_dpae[1]);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.fn_mes_dpae\(\)\nRETURNS jsonb\nLANGUAGE plpgsql\nSTABLE SECURITY DEFINER\nSET search_path TO 'public'\n/);
  // Préflight : prérequis 20261212131000 exigé (version de dec_proteger_signature_contrat).
  assert.match(sql, /<> '0a9ca587f70235487c98088b19365708' THEN\n\s+RAISE EXCEPTION 'MES_DPAE_ROMPU_PREFLIGHT : prérequis/);
  // La page web n'affiche pas statut_contrat et n'en dérive aucune action (statu quo d'affichage).
  const page = read('src/pages/MesDPAE.tsx');
  assert.equal(page.split('statut_contrat').length - 1, 1, 'statut_contrat seulement déclaré dans le type de la page');
  // Le critère retenu est celui par lequel la page sépare « Validées » de « À confirmer par l'étab ».
  assert.match(page, /const nbEnAttente = dpae\.filter\(\(d\) => !d\.dpae_effectuee\)\.length;/);
});

test('suite staging DPAE (CDDU, VACATION) : compte d\'appels au helper aligné sur les corps installés par ce lot', () => {
  // tests/security/dpae-contrats-cddu-vacation.test.sql ne tourne que sur le staging et fige, par fonction, le
  // nombre d'appels à public.fn_type_contrat_salarie(. Ce test relit ce compte dans les corps que le lot installe
  // (et dans le dump pour les deux fonctions qu'il ne touche pas) : un écart se voit ici, sans le staging.
  const staging = read('tests/security/dpae-contrats-cddu-vacation.test.sql');
  const HELPER = 'public.fn_type_contrat_salarie(';
  const attendu = signature => {
    const ligne = staging.match(new RegExp(
      `\\('${signature.replace(/[()]/g, '\\$&')}', ARRAY\\[[^\\]]*\\]::text\\[\\], (?:true|false), (?:NULL|'[A-Z_]+'), (\\d)\\)`));
    assert.ok(ligne, `suite staging : ligne absente pour ${signature}`);
    return Number(ligne[1]);
  };
  const appels = corpsFonction => corpsFonction.split(HELPER).length - 1;
  const pointage = read(`supabase/migrations/${POINTAGE}`);
  const rupture = read(`supabase/migrations/${RUPTURE}`);
  const mesDpae = read(`supabase/migrations/${MES_DPAE}`);
  assert.match(staging, /\/ length\('public\.fn_type_contrat_salarie\('\) = f\.appels_helper\n/);
  assert.equal(appels(corps(mesDpae, 'CREATE OR REPLACE FUNCTION public.fn_mes_dpae(', '$fn_mes_dpae_rompu$')),
    attendu('fn_mes_dpae()'), 'fn_mes_dpae');
  assert.equal(appels(corps(pointage, 'CREATE OR REPLACE FUNCTION public.fn_pointer_arrivee(', '$fn_pointer_arrivee_titulaire$')),
    attendu('fn_pointer_arrivee(uuid,numeric,numeric,numeric,text,text,text)'), 'fn_pointer_arrivee');
  assert.equal(appels(corps(rupture, 'CREATE OR REPLACE FUNCTION public.fn_annuler_candidature_soignant(', '$fn_annuler_candidature_rupture$')),
    attendu('fn_annuler_candidature_soignant(uuid,text,text,text)'), 'fn_annuler_candidature_soignant');
  assert.equal(appels(corpsDump('fn_rappel_dpae_quotidien')), attendu('fn_rappel_dpae_quotidien()'), 'fn_rappel_dpae_quotidien');
  assert.equal(appels(corpsDump('dec_email_contrat_signe_complet')), attendu('dec_email_contrat_signe_complet()'),
    'dec_email_contrat_signe_complet');
});

test('câblage : validate-pr (node, suite staging, banc PostgreSQL 17)', () => {
  const ci = read('.github/workflows/validate-pr.yml');
  assert.match(ci, /node --test tests\/node\/rupture-contrat-signe\.node\.mjs/);
  assert.match(ci, /tests\/security\/rupture-contrat-signe\.test\.sql/);
  assert.match(ci, /CREATE DATABASE rupture_contrat_signe_banc'\n\s+PGDATABASE=rupture_contrat_signe_banc node --test tests\/postgres\/rupture-contrat-signe\.pg17\.mjs/);
  assert.ok(ci.indexOf('tests/security/regime-mission-rouverte.test.sql') < ci.indexOf('tests/security/rupture-contrat-signe.test.sql'));
});
