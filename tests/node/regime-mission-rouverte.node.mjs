// Régime d'une mission rouverte (20261212120000), contrôle hors réseau. Ne remplace pas le banc PostgreSQL 17 / PGlite
// (tests/postgres/regime-mission-rouverte.pg17.mjs) ; verrouille :
//   * la forme de la migration (horodatage, aucun BEGIN/COMMIT, délimiteurs nommés, préflight avant le DDL,
//     post-condition en dernier) ;
//   * la fonction : non SECURITY DEFINER, search_path public, sans GRANT, la remise à NULL sous le seul prédicat
//     « titulaire libéré et mission OUVERTE » ;
//   * l'ordre (route) : dans le dump courant, tout déclencheur BEFORE UPDATE de missions dont la fonction lit
//     NEW.type_contrat_applique passe entre dec_0_regime_mission_rouverte et zzzz_0_regime_mission_rouverte, et toute
//     fonction qui libère le titulaire (NEW.soignant_assigne_id := NULL) passe avant le second ; un nouveau
//     déclencheur mal nommé fait échouer ce contrôle dès la re-baseline qui l'introduit ;
//   * l'unicité de la source : aucune autre migration postérieure ne remet type_contrat_applique à NULL ;
//   * le câblage CI : ce contrôle, le banc PG17 sur dump épinglé et la suite SQL du staging ;
//   * 20261212121000 : contrainte des statuts de contrat sur-ensemble strict (RUPTURE_SOIGNANT et RUPTURE_ETAB, écrits
//     par le code), déclencheur de rupture terminale non SECURITY DEFINER et sans exception, aucune donnée modifiée ;
//     fn_finaliser_attribution_mission ne diffère du corps LIVE que par l'exclusion des contrats rompus de la
//     réutilisation (une nouvelle attribution au même soignant crée un nouveau contrat) ;
//   * 20261212122000 : fn_etab_valider_acceptation_urgence attribue par fn_finaliser_attribution_mission avec le choix
//     de la candidature, refuse le choix absent avant toute écriture, garde signature, droits et branche REFUSER ;
//   * 20261212123000 : fn_annuler_candidature_soignant ne diffère du corps LIVE que par la sélection du contrat
//     (soignant de la candidature, le plus récent).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(RACINE, path), 'utf8');

const MIGRATION = '20261212120000_regime_mission_rouverte.sql';
const PRECEDENTE = '20261210210000'; // dernière version du dépôt au 12/12/2026
const PREMIER = 'dec_0_regime_mission_rouverte';
const SECOND = 'zzzz_0_regime_mission_rouverte';
const FONCTION = 'dec_reinitialiser_regime_mission_rouverte';
const sql = read(`supabase/migrations/${MIGRATION}`);
const code = sql.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
const dump = read('supabase/schema/public.sql');
const workflow = read('.github/workflows/validate-pr.yml');
// Ordre des déclencheurs PostgreSQL : par nom, octet par octet (collation C).
const avant = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0;

/** Corps (texte entre délimiteurs) de public.<nom> dans le dump ; null si absent. */
function corps(nom) {
  const i = dump.indexOf(`CREATE OR REPLACE FUNCTION "public"."${nom}"(`);
  if (i < 0) return null;
  const tag = /AS (\$[A-Za-z0-9_]*\$)/.exec(dump.slice(i))?.[1];
  const debut = dump.indexOf(`AS ${tag}`, i) + tag.length + 3;
  return dump.slice(debut, dump.indexOf(tag, debut));
}

/** Déclencheurs BEFORE … UPDATE … ON missions du dump : nom, colonnes ciblées, fonction. */
function declencheursAvantMiseAJour() {
  const re = /^CREATE OR REPLACE TRIGGER "([^"]+)" BEFORE ([^\n]*?) ON "public"\."missions" FOR EACH ROW (?:WHEN \([^\n]*\) )?EXECUTE FUNCTION "([a-z]+)"\."([^"]+)"\(\);$/gm;
  return [...dump.matchAll(re)].filter(m => /\bUPDATE\b/.test(m[2]))
    .map(m => ({ nom: m[1], evenements: m[2], schema: m[3], fonction: m[4] }));
}

test('migration : horodatage, transaction possédée par l’appelant, délimiteurs nommés', () => {
  const versions = readdirSync(join(RACINE, 'supabase/migrations')).filter(f => f.endsWith('.sql')).map(f => f.slice(0, 14)).sort();
  assert.match(MIGRATION, /^\d{14}_[a-z0-9_]+\.sql$/);
  assert.ok(versions.includes(PRECEDENTE));
  assert.ok(versions.indexOf(MIGRATION.slice(0, 14)) > versions.indexOf(PRECEDENTE), 'version postérieure à la précédente');
  assert.equal(new Set(versions).size, versions.length, 'version unique');
  assert.doesNotMatch(code, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  assert.doesNotMatch(code, /\$\$/, 'délimiteurs nommés seulement');
  const premierDdl = code.indexOf('CREATE OR REPLACE FUNCTION ');
  assert.ok(code.indexOf('$preflight$;') > 0 && code.indexOf('$preflight$;') < premierDdl, 'préflight avant tout DDL');
  assert.ok(code.lastIndexOf('$postcondition$;') > code.lastIndexOf('CREATE TRIGGER'), 'post-condition en dernier');
  assert.doesNotMatch(code, /\bUPDATE public\.missions\b|\bDELETE FROM\b|\bINSERT INTO\b/, 'aucune réparation de données');
});

test('fonction : non SECURITY DEFINER, search_path public, aucun droit accordé, prédicat de libération', () => {
  const definition = code.slice(code.indexOf(`CREATE OR REPLACE FUNCTION public.${FONCTION}()`), code.indexOf('$fn_regime_rouverte$;'));
  assert.ok(definition.length > 0);
  assert.doesNotMatch(definition, /SECURITY DEFINER/);
  assert.match(definition, /SET search_path TO 'public'/);
  assert.match(definition, /RETURNS trigger/);
  assert.doesNotMatch(code, /\bGRANT\b/);
  assert.match(code, new RegExp(`REVOKE ALL ON FUNCTION public\\.${FONCTION}\\(\\) FROM PUBLIC, anon, authenticated;`));
  assert.match(definition,
    /IF OLD\.soignant_assigne_id IS NOT NULL\s+AND NEW\.soignant_assigne_id IS NULL\s+AND NEW\.statut = 'OUVERTE' THEN\s+(?:--[^\n]*\n\s*)?NEW\.type_contrat_applique := NULL;/);
  assert.equal((definition.match(/NEW\.type_contrat_applique := NULL/g) ?? []).length, 1);
  assert.doesNotMatch(definition, /\b(UPDATE|INSERT|DELETE|SELECT|PERFORM)\b|(?<!DISTINCT )\bFROM\b/, 'ne lit ni n’écrit aucune table');
  for (const nom of [PREMIER, SECOND]) {
    assert.match(code, new RegExp(`DROP TRIGGER IF EXISTS ${nom} ON public\\.missions;\\nCREATE TRIGGER ${nom}\\n\\s+BEFORE UPDATE ON public\\.missions\\n\\s+FOR EACH ROW EXECUTE FUNCTION public\\.${FONCTION}\\(\\);`));
  }
});

test('route : lecteurs du régime entre les deux points d’accroche, libérations avant le second (dump courant)', () => {
  const liste = declencheursAvantMiseAJour();
  assert.ok(liste.length > 30, `déclencheurs BEFORE UPDATE de missions lus dans le dump : ${liste.length}`);
  const lecteurs = [];
  const liberateurs = [];
  for (const d of liste) {
    if (d.fonction === FONCTION) continue;
    const texte = d.schema === 'public' ? corps(d.fonction) : null;
    if (d.schema === 'public') assert.ok(texte !== null, `corps introuvable : ${d.fonction}`);
    if (!texte) continue; // fonctions private : aucune ne lit le régime ni ne libère le titulaire au 12/12/2026
    if (/NEW\.type_contrat_applique/.test(texte)) lecteurs.push(d);
    if (/NEW\.soignant_assigne_id\s*:=\s*NULL/.test(texte)) liberateurs.push(d);
  }
  assert.ok(lecteurs.some(d => d.nom === 'dec_mission_z_finance'), 'lecteur attendu absent : dec_mission_z_finance');
  assert.ok(liberateurs.some(d => d.nom === 'dec_penalite_annulation'), 'libération attendue absente : dec_penalite_annulation');
  for (const d of lecteurs) {
    // zzzz_calculer_financier (UPDATE OF colonnes financières) est trié après le second point d'accroche ('c' > '0') :
    // il lit toujours la valeur finale du régime, hors fenêtre sans dommage (même exception dans la post-condition).
    if (d.nom === 'zzzz_calculer_financier') {
      assert.match(d.evenements, /UPDATE OF /);
      continue;
    }
    assert.ok(avant(PREMIER, d.nom) && avant(d.nom, SECOND), `lecteur du régime hors fenêtre : ${d.nom}`);
  }
  for (const d of liberateurs) assert.ok(avant(d.nom, SECOND), `libération après le second point d'accroche : ${d.nom}`);
  // Une fois la migration re-baselinée, les deux déclencheurs apparaissent dans le dump, sans colonne ciblée.
  const nos = liste.filter(d => d.fonction === FONCTION).map(d => [d.nom, d.evenements]);
  assert.ok(nos.length === 0 || JSON.stringify(nos) === JSON.stringify([[PREMIER, 'UPDATE'], [SECOND, 'UPDATE']]),
    `déclencheurs du dump inattendus : ${JSON.stringify(nos)}`);
});

test('source unique : aucune migration postérieure ne remet le régime à NULL ailleurs', () => {
  const posterieures = readdirSync(join(RACINE, 'supabase/migrations'))
    .filter(f => f.endsWith('.sql') && f.slice(0, 14) > MIGRATION.slice(0, 14));
  for (const f of posterieures) {
    const texte = read(`supabase/migrations/${f}`).split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
    assert.doesNotMatch(texte, /type_contrat_applique\s*(:=|=)\s*NULL/i, `${f} : remise à NULL hors de la source unique`);
    if (/DROP TRIGGER[^;]*(dec_0|zzzz_0)_regime_mission_rouverte/.test(texte)) {
      assert.match(texte, new RegExp(`CREATE TRIGGER (${PREMIER}|${SECOND})`), `${f} : déclencheur retiré sans être recréé`);
    }
  }
});

test('CI : ce contrôle, le banc PG17 sur dump épinglé et la suite SQL du staging', () => {
  assert.match(workflow, /node --test tests\/node\/regime-mission-rouverte\.node\.mjs/);
  assert.match(workflow, /PGDATABASE=regime_mission_rouverte_banc node --test tests\/postgres\/regime-mission-rouverte\.pg17\.mjs/);
  assert.match(workflow, /CREATE DATABASE regime_mission_rouverte_banc/);
  assert.match(workflow, /git fetch --no-tags --depth=1 origin 9cd7096e6825f0c60c9259bd71da90929c9436a9/);
  assert.match(workflow, /tests\/security\/regime-mission-rouverte\.test\.sql/);
});

// ── Statuts de rupture des contrats (20261212121000) et validation du pool d'urgence (20261212122000) ──────────────
const RUPTURE = '20261212121000_contrats_mission_statuts_rupture.sql';
const POOL = '20261212122000_pool_urgence_validation_attribution.sql';
const sansCommentaires = texte => texte.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
const rupture = sansCommentaires(read(`supabase/migrations/${RUPTURE}`));
const pool = sansCommentaires(read(`supabase/migrations/${POOL}`));
const ANNULATION = '20261212123000_annulation_candidature_contrat_du_soignant.sql';
const annulation = sansCommentaires(read(`supabase/migrations/${ANNULATION}`));
const STATUTS_AVANT = ['BROUILLON', 'EN_ATTENTE_SIGNATURES', 'SIGNE_ETABLISSEMENT', 'SIGNE_SOIGNANT', 'SIGNE_COMPLET', 'ANNULE', 'EXPIRE'];

test('migrations 121000, 122000 et 123000 : ordre, forme, préflight avant le DDL, post-condition en dernier', () => {
  const versions = readdirSync(join(RACINE, 'supabase/migrations')).filter(f => f.endsWith('.sql')).sort();
  assert.deepEqual(versions.slice(versions.indexOf(MIGRATION), versions.indexOf(MIGRATION) + 4), [MIGRATION, RUPTURE, POOL, ANNULATION]);
  for (const [texte, prefixe, premierDdl] of [
    [rupture, 'statuts_contrat', 'ALTER TABLE public.contrats_mission'],
    [pool, 'pool_urgence', 'CREATE OR REPLACE FUNCTION public.fn_etab_valider_acceptation_urgence('],
    [annulation, 'annulation_candidature', 'CREATE OR REPLACE FUNCTION public.fn_annuler_candidature_soignant('],
  ]) {
    assert.doesNotMatch(texte, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
    assert.doesNotMatch(texte, /\$\$/, 'délimiteurs nommés seulement');
    assert.doesNotMatch(texte, /\bGRANT\b/, 'aucun droit accordé');
    const preflight = texte.indexOf(`$${prefixe}_preflight$;`);
    assert.ok(preflight > 0 && preflight < texte.indexOf(premierDdl), `${prefixe} : préflight avant tout DDL`);
    assert.ok(texte.trimEnd().endsWith(`$${prefixe}_postcondition$;`), `${prefixe} : post-condition en dernier`);
  }
});

test('contrainte des statuts de contrat : sur-ensemble strict, deux ajouts écrits par le code, statut de rupture terminal', () => {
  const lire = texte => [...texte.matchAll(/'([A-Z_]+)'::text/g)].map(m => m[1]);
  const ajout = /ADD CONSTRAINT contrats_mission_statut_check CHECK \(statut = ANY \(ARRAY\[([^\]]+)\]\)\);/.exec(rupture);
  assert.ok(ajout, 'nouvelle contrainte');
  const apres = lire(ajout[1]);
  assert.deepEqual(apres, [...STATUTS_AVANT, 'RUPTURE_SOIGNANT', 'RUPTURE_ETAB']);
  // Contrainte du dump (d'avant tant que la re-baseline n'a pas eu lieu, identique ensuite) : rien n'est retiré.
  const contrainte = /CONSTRAINT "contrats_mission_statut_check" CHECK \(\("statut" = ANY \(ARRAY\[([^\]]+)\]\)\)\)/.exec(dump)?.[1];
  assert.ok(contrainte, 'contrainte lue dans le dump');
  for (const statut of lire(contrainte)) assert.ok(apres.includes(statut), `statut retiré : ${statut}`);
  // Les deux ajouts sont écrits par une fonction du dump.
  for (const [statut, fonction] of [['RUPTURE_SOIGNANT', 'fn_annuler_candidature_soignant'], ['RUPTURE_ETAB', 'fn_annuler_mission_etab']]) {
    assert.match(corps(fonction) ?? '', new RegExp(`statut\\s*=\\s*'${statut}'`), `${fonction} n'écrit plus ${statut}`);
  }
  // Hors du corps de fn_finaliser_attribution_mission (son INSERT crée le contrat d'une attribution, à l'exécution).
  const finaliserDebut = rupture.indexOf('AS $fn_finaliser_attribution$');
  const finaliserFin = rupture.indexOf('$fn_finaliser_attribution$;');
  assert.ok(finaliserDebut > 0 && finaliserFin > finaliserDebut, 'redéfinition de fn_finaliser_attribution_mission');
  assert.doesNotMatch(rupture.slice(0, finaliserDebut) + rupture.slice(finaliserFin), /\bUPDATE public\.|\bDELETE FROM\b|\bINSERT INTO\b/,
    'aucune donnée modifiée');
  const fonction = rupture.slice(rupture.indexOf('CREATE OR REPLACE FUNCTION public.dec_contrat_rupture_terminale()'),
    rupture.indexOf('$fn_rupture_terminale$;'));
  assert.doesNotMatch(fonction, /SECURITY DEFINER/);
  assert.match(fonction, /SET search_path TO 'public'/);
  assert.match(fonction, /IF OLD\.statut IN \('RUPTURE_SOIGNANT', 'RUPTURE_ETAB'\) THEN/);
  assert.match(fonction, /RAISE EXCEPTION 'Ce contrat ne peut plus être signé\.' USING ERRCODE = 'check_violation';/);
  assert.doesNotMatch(fonction, /missions|soignant_assigne_id/, 'rupture terminale sans exception « même soignant »');
  assert.match(rupture, /REVOKE ALL ON FUNCTION public\.dec_contrat_rupture_terminale\(\) FROM PUBLIC, anon, authenticated;/);
  assert.match(rupture, /CREATE TRIGGER dec_contrat_rupture_terminale\n\s+BEFORE UPDATE ON public\.contrats_mission\n\s+FOR EACH ROW EXECUTE FUNCTION public\.dec_contrat_rupture_terminale\(\);/);
});

test('attribution : un contrat rompu n’est jamais réutilisé, rien d’autre ne change dans fn_finaliser_attribution_mission', () => {
  const brut = read(`supabase/migrations/${RUPTURE}`);
  const ouverture = 'AS $fn_finaliser_attribution$';
  const nouveau = brut.slice(brut.indexOf(ouverture) + ouverture.length, brut.indexOf('$fn_finaliser_attribution$;'));
  assert.match(brut.slice(0, brut.indexOf(ouverture)),
    /CREATE OR REPLACE FUNCTION public\.fn_finaliser_attribution_mission\(p_mission_id uuid, p_soignant_id uuid, p_choix_contrat text DEFAULT NULL::text\)\nRETURNS jsonb\nLANGUAGE plpgsql\nSECURITY DEFINER\nSET search_path TO 'public'\n$/);
  const ancien = "     AND statut <> 'ANNULE'\n   ORDER BY cree_le DESC";
  const remplacement = "     AND statut NOT IN ('ANNULE', 'RUPTURE_SOIGNANT', 'RUPTURE_ETAB')\n   ORDER BY cree_le DESC";
  // Tant que la re-baseline n'a pas eu lieu, le corps du dump est le corps LIVE : un seul remplacement.
  const live = corps('fn_finaliser_attribution_mission');
  assert.ok(live, 'corps lu dans le dump');
  if (live.includes(ancien)) {
    assert.equal(live.split(ancien).length, 2, 'réutilisation unique dans le corps LIVE');
    assert.equal(nouveau, live.replace(ancien, remplacement));
  } else assert.equal(live, nouveau, 'dump re-baseliné : corps de la migration');
  assert.match(rupture, /IS DISTINCT FROM 'eac4a3061cd95566b49de8f460fdb848'\n\s+AND [\s\S]*IS DISTINCT FROM '0fdc6af4eaa5c39a32aa2917651da864' THEN/,
    'préflight : corps LIVE relu ou rejeu');
  assert.match(rupture, /IS DISTINCT FROM '0fdc6af4eaa5c39a32aa2917651da864' THEN\n\s+RAISE EXCEPTION 'STATUTS_CONTRAT_POSTCONDITION : fn_finaliser_attribution_mission : corps inattendu/,
    'post-condition : empreinte du nouveau corps');
  assert.ok(rupture.indexOf('$statuts_contrat_preflight$;') < rupture.indexOf('CREATE OR REPLACE FUNCTION public.fn_finaliser_attribution_mission('));
  assert.doesNotMatch(rupture, /security_definer_inventory/, 'hors inventaire, comme en production');
});

test('validation du pool d’urgence : attribution par fn_finaliser_attribution_mission, refus sans écriture, reste inchangé', () => {
  const definition = pool.slice(pool.indexOf('CREATE OR REPLACE FUNCTION public.fn_etab_valider_acceptation_urgence('),
    pool.indexOf('$fn_valider_urgence$;'));
  assert.match(definition, /^CREATE OR REPLACE FUNCTION public\.fn_etab_valider_acceptation_urgence\(p_candidature_id uuid, p_action text, p_motif_refus text DEFAULT NULL::text\)\nRETURNS jsonb\nLANGUAGE plpgsql\nSECURITY DEFINER\nSET search_path TO 'public', 'extensions'/);
  assert.doesNotMatch(definition, /UPDATE (public\.)?missions\b/, 'plus aucune écriture directe de la mission');
  const valider = definition.slice(definition.indexOf("IF p_action = 'VALIDER' THEN"), definition.indexOf('  ELSE\n'));
  const appel = valider.indexOf('public.fn_finaliser_attribution_mission(');
  assert.ok(appel > 0, 'attribution par fn_finaliser_attribution_mission');
  assert.match(valider, /fn_finaliser_attribution_mission\(\s*v_cand\.mission_id, v_cand\.soignant_id, v_cand\.type_contrat_choisi\s*\)/);
  assert.ok(valider.indexOf("'CHOIX_CONTRAT_ABSENT'") < appel, 'choix absent refusé avant l’attribution');
  for (const ecriture of ["SET statut = 'ACCEPTEE'", "SET statut = 'REFUSEE'", 'INSERT INTO notifications', 'fn_ecrire_audit_safe']) {
    assert.ok(valider.indexOf(ecriture) > appel, `${ecriture} après le contrôle du résultat de l’attribution`);
  }
  // Branche REFUSER : identique au corps LIVE du dump d'avant (tant que la re-baseline n'a pas eu lieu).
  const live = corps('fn_etab_valider_acceptation_urgence');
  assert.ok(live, 'corps lu dans le dump');
  if (!live.includes('fn_finaliser_attribution_mission')) {
    const refuser = t => t.slice(t.indexOf('  ELSE\n'));
    const nouveau = definition.slice(definition.indexOf('AS $fn_valider_urgence$') + 'AS $fn_valider_urgence$'.length);
    assert.equal(refuser(nouveau).trimEnd(), refuser(live).trimEnd(), 'branche REFUSER modifiée');
  }
  assert.match(pool, /INSERT INTO private\.security_definer_inventory[\s\S]*'MIXTE_TENANT_ADMIN', pg_catalog\.md5\(p\.prosrc\)/);
  assert.match(pool, /'e6612d5b3bb4f8e838d2fe7b6d5926e9', '09110a0bc8eb8c8ed39b93d359049a83'/, 'préflight : corps LIVE relu ou rejeu');
});

test('annulation de candidature : contrat du soignant de la candidature, garde titulaire, rien d’autre', () => {
  const ouverture = 'AS $fn_annuler_candidature$';
  const brut = read(`supabase/migrations/${ANNULATION}`);
  const nouveau = brut.slice(brut.indexOf(ouverture) + ouverture.length, brut.indexOf('$fn_annuler_candidature$;'));
  assert.match(brut.slice(0, brut.indexOf(ouverture)),
    /CREATE OR REPLACE FUNCTION public\.fn_annuler_candidature_soignant\(p_candidature_id uuid, p_motif_categorie text, p_texte_libre text, p_justificatif_storage_path text DEFAULT NULL::text\)\nRETURNS jsonb\nLANGUAGE plpgsql\nSECURITY DEFINER\nSET search_path TO 'public'\n$/);
  const ancienneSelection = `  SELECT * INTO v_contrat FROM public.contrats_mission
  WHERE mission_id = v_candidature.mission_id LIMIT 1;`;
  const nouvelleSelection = `  -- Contrat du soignant qui annule (le plus récent), jamais celui d'un ancien titulaire de la mission.
  SELECT * INTO v_contrat FROM public.contrats_mission
  WHERE mission_id = v_candidature.mission_id
    AND soignant_id = v_candidature.soignant_id
  ORDER BY cree_le DESC, id DESC
  LIMIT 1;`;
  // Seule réécriture en plus, sans effet : garde d'identité NULL-sûre (soignant_id NOT NULL, v_uid NULL renvoyé avant),
  // exigée par tests/node/gardes-null-security-definer.node.mjs pour toute nouvelle migration.
  const ancienneGarde = '  IF v_candidature.soignant_id != v_uid THEN';
  const nouvelleGarde = '  IF v_candidature.soignant_id IS DISTINCT FROM v_uid THEN';
  // Garde titulaire (revue B8 de #1236, B1) : candidature ACCEPTEE annulable seulement par le titulaire en cours, refus
  // avant toute écriture (avant le contexte d'annulation, donc avant la branche EN_ATTENTE laissée telle quelle).
  const ancrage = "  PERFORM set_config('jolene.annulation_soignant_ctx', 'true', true);";
  const garde = `  -- Candidature acceptée : la mission doit encore être attribuée à ce soignant (ASSIGNEE ou EN_COURS), sinon refus
  -- avant toute écriture. La ligne est verrouillée jusqu'à la libération plus bas.
  IF v_candidature.statut = 'ACCEPTEE' THEN
    PERFORM 1 FROM public.missions
     WHERE id = v_candidature.mission_id
       AND soignant_assigne_id = v_candidature.soignant_id
       AND statut IN ('ASSIGNEE', 'EN_COURS')
     FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error_code', 'STATUT_INVALIDE',
                                  'error', 'Cette mission ne vous est plus attribuée : la candidature ne peut plus être annulée.');
    END IF;
  END IF;

${ancrage}`;
  // Tant que la re-baseline n'a pas eu lieu, le corps du dump est le corps LIVE : la redéfinition n'en diffère que par
  // ces trois remplacements.
  const live = corps('fn_annuler_candidature_soignant');
  assert.ok(live, 'corps lu dans le dump');
  if (live.includes(ancienneSelection)) {
    assert.equal(live.split(ancrage).length, 2, 'ancrage unique dans le corps LIVE');
    assert.equal(nouveau, live.replace(ancienneSelection, nouvelleSelection).replace(ancienneGarde, nouvelleGarde)
      .replace(ancrage, garde));
  } else if (live !== nouveau) {
    // Re-baseline postérieure à 20261212131000 (#1239), qui redéfinit la fonction depuis ce corps (contrat lu avant la
    // libération ; dérivation vérifiée par tests/node/rupture-contrat-signe.node.mjs) : le dump porte ce dernier corps.
    const suivante = read('supabase/migrations/20261212131000_rupture_contrat_signe_enregistree.sql');
    const ouvertureSuivante = 'AS $fn_annuler_candidature_rupture$';
    const debut = suivante.indexOf(ouvertureSuivante) + ouvertureSuivante.length;
    assert.equal(live, suivante.slice(debut, suivante.indexOf('$fn_annuler_candidature_rupture$;', debut)),
      'dump re-baseliné : corps de la migration ou de sa redéfinition 20261212131000');
  }
  assert.match(annulation, /'de94f91ff48fb57c98bd5e4963560452', 'fe9d0ee952b031e342fe7886cfe71115'/, 'préflight : corps LIVE relu ou rejeu');
  assert.match(annulation, /INSERT INTO private\.security_definer_inventory[\s\S]*'RPC_UTILISATEUR_AUTH_INTERNE', pg_catalog\.md5\(p\.prosrc\)/);
  assert.match(annulation, /garde titulaire absente/, 'post-condition : garde titulaire vérifiée');
});
