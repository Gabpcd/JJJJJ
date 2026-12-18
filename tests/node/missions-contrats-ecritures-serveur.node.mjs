// Missions, contrats de travail et nouvelle proposition (migration 20261220090000).
//
// Contrôles statiques, sans base ni réseau : la migration retire à authenticated le droit UPDATE sur missions et le
// droit d'exécution de fn_ecrire_audit, borne la politique ctm_insert à une mission de l'établissement et à son soignant
// attribué sans résultat de vérification, admet PROPOSEE dans le contexte de transition des candidatures et redéfinit
// fn_protect_candidature_statut et fn_proposer_mission_soignant ; rien d'autre (aucun GRANT, aucune suppression
// d'objet). Le retour arrière rend exactement l'état d'avant ; le dump versionné porte l'un des deux états.
// Clients (web, et toute l'application iOS hors tests) : aucune écriture directe dans missions ni dans
// contrats_travail_missions, aucun appel de fn_ecrire_audit ; la nouvelle proposition de l'écran de mission passe par
// fn_proposer_mission_soignant. Tests de bout en bout : la mission change d'état par fn_test_update_mission.
// L'exécution est prouvée par tests/postgres/missions-contrats-ecritures-serveur.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');

const VERSION = '20261220090000';
const MIGRATION = `supabase/migrations/${VERSION}_missions_contrats_ecritures_serveur.sql`;
const RETOUR = 'db/missions-contrats-ecritures-serveur/avant/missions_contrats.sql';
const BANC = 'tests/postgres/missions-contrats-ecritures-serveur.pg17.mjs';
const AUDIT = 'public.fn_ecrire_audit(uuid, text, text, text, uuid, text, jsonb, inet, text)';
const REVOCATION_MISSIONS = 'REVOKE UPDATE ON TABLE public.missions FROM authenticated;';
const REVOCATION_AUDIT = `REVOKE EXECUTE ON FUNCTION ${AUDIT} FROM authenticated;`;
/** Empreintes md5(prosrc) : [corps relu en production, corps de la migration]. */
const EMPREINTES = Object.freeze({
  fn_protect_candidature_statut: ['891fa1fdd9a8100f401c6dc09d33bd79', '461ff5413523858f081c745247c1e455'],
  fn_proposer_mission_soignant: ['635d795122b1d1797248255613b4237a', 'cf006379de50dbdf0e6cb0c961106154'],
});
/** fn_creer_mission_multi_jours_v3 (appelée par les versions mobiles publiées) : [corps relu, corps de la migration]. */
const CREATION_V3 = Object.freeze(['e3fff2cbe1c8f8041d99a87f86da9774', '94b841958fd029f4b3f0092f1e03c312']);
const SIGNATURE_V3 = 'fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)';
const POLITIQUE = Object.freeze(['763ca1bd199ce00b34ee89346aafbc39', '04a93effc63f2acb2466bdf896228e81']);

const migration = lire(MIGRATION);
const retour = lire(RETOUR);
const sansCommentaires = sql => sql.replace(/--[^\n]*/g, '');
const corps = sql => Object.fromEntries([...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\([\s\S]*?AS \$function\$([\s\S]*?)\$function\$;/g)]
  .map(m => [m[1], m[2]]));

test('migration : préflight, deux REVOKE, politique, contrainte, trois fonctions, inventaire, post-condition, tâche de nettoyage ; rien d\'autre', () => {
  assert.ok(VERSION > '20261219090000', 'horodatage après la migration 20261219090000');
  const sql = sansCommentaires(migration);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT)\s*;/im, 'pas de BEGIN/COMMIT internes');
  const horsCorps = sql.replace(/AS \$function\$[\s\S]*?\$function\$;/g, '').replace(/\$job\$[\s\S]*?\$job\$/g, '');
  assert.doesNotMatch(horsCorps, /\b(GRANT|TRUNCATE|DELETE\s+FROM|CREATE\s+(OR\s+REPLACE\s+)?(POLICY|TABLE|TRIGGER)|DROP\s+(TABLE|FUNCTION|POLICY|TRIGGER))\b/i);
  assert.ok(sql.includes(REVOCATION_MISSIONS) && sql.includes(REVOCATION_AUDIT));
  assert.equal(sql.split('REVOKE').length - 1, 2);
  assert.equal(sql.split('ALTER POLICY').length - 1, 1);
  assert.equal(sql.split('DROP CONSTRAINT candidature_transition_context_status_check').length - 1, 1, 'seule suppression : la contrainte remplacée');
  assert.match(sql, /ADD CONSTRAINT candidature_transition_context_status_check\n\s+CHECK \(allowed_status IN \('ACCEPTEE', 'REFUSEE', 'EXPIREE', 'PROPOSEE'\)\);/);
  const ordre = ['DO $missions_contrats_preflight$', REVOCATION_MISSIONS, REVOCATION_AUDIT, 'ALTER POLICY ctm_insert',
    'DROP CONSTRAINT', 'CREATE OR REPLACE FUNCTION public.fn_protect_candidature_statut()',
    'CREATE OR REPLACE FUNCTION public.fn_proposer_mission_soignant(', 'UPDATE private.security_definer_inventory',
    'CREATE OR REPLACE FUNCTION public.fn_creer_mission_multi_jours_v3(', 'INSERT INTO private.security_definer_inventory',
    'DO $missions_contrats_postcondition$', 'DO $nettoyage_rate_limits_cron$'].map(m => sql.indexOf(m));
  assert.ok(ordre.every(p => p >= 0), JSON.stringify(ordre));
  assert.deepEqual([...ordre].sort((a, b) => a - b), ordre);
});

test('politique ctm_insert : mission de l\'établissement, soignant attribué, aucun résultat, habilitation contrats', () => {
  const politique = /ALTER POLICY ctm_insert ON public\.contrats_travail_missions\n\s+WITH CHECK \(([\s\S]*?)\n\s{2}\);/.exec(migration)?.[1];
  assert.ok(politique);
  assert.match(politique, /ia_resultat IS NULL AND ia_coherent IS NULL AND ia_verifie_le IS NULL/);
  assert.match(politique, /m\.id = contrats_travail_missions\.mission_id\n\s+AND m\.etablissement_id = contrats_travail_missions\.etablissement_id\n\s+AND m\.soignant_assigne_id = contrats_travail_missions\.soignant_id/);
  assert.match(politique, /fn_a_permission_etablissement\('contrats'::text, contrats_travail_missions\.etablissement_id\)/);
  for (const e of POLITIQUE) assert.equal(migration.split(`'${e}'`).length - 1, e === POLITIQUE[1] ? 2 : 1, `empreinte ${e} : préflight (et post-condition)`);
});

test('fonctions : corps relus dans le retour arrière, corps de la migration ; empreintes du préflight, de la post-condition et du banc', () => {
  const apres = corps(migration);
  const avant = corps(retour);
  delete apres.fn_creer_mission_multi_jours_v3;
  delete avant.fn_creer_mission_multi_jours_v3;
  assert.deepEqual(Object.keys(apres).sort(), Object.keys(EMPREINTES).sort());
  assert.deepEqual(Object.keys(avant).sort(), Object.keys(EMPREINTES).sort());
  const banc = lire(BANC);
  for (const [nom, [relu, nouveau]] of Object.entries(EMPREINTES)) {
    assert.equal(md5(avant[nom]), relu, `${nom} : corps du retour arrière`);
    assert.equal(md5(apres[nom]), nouveau, `${nom} : corps de la migration`);
    assert.equal(migration.split(`'${relu}'`).length - 1, 1, `${nom} : empreinte relue au préflight`);
    assert.equal(migration.split(`'${nouveau}'`).length - 1, 3, `${nom} : empreinte au préflight et à la post-condition`);
    assert.ok(banc.includes(`'${relu}'`) && banc.includes(nouveau), `${nom} : empreintes du banc`);
  }
  // fn_protect_candidature_statut : une seule branche ajoutée, sous le contexte de transition.
  const protegerAvant = avant.fn_protect_candidature_statut;
  const protegerApres = apres.fn_protect_candidature_statut;
  const ajout = /\n\s+IF OLD\.statut IN \('REFUSEE', 'EXPIREE'\)\n\s+AND NEW\.statut = 'PROPOSEE' THEN\n\s+NEW\.message := OLD\.message;\n\s+RETURN NEW;\n\s+END IF;/.exec(protegerApres);
  assert.ok(ajout, 'branche REFUSEE/EXPIREE → PROPOSEE');
  assert.equal(protegerApres.replace(ajout[0], ''), protegerAvant, 'rien d\'autre ne change dans le déclencheur');
  const contexte = protegerApres.slice(0, ajout.index);
  assert.match(contexte, /candidature_transition_context/);
  // fn_proposer_mission_soignant : contexte canonique posé puis retiré autour de la réactivation, date du serveur.
  const proposer = apres.fn_proposer_mission_soignant;
  assert.doesNotMatch(proposer, /set_config/);
  assert.match(proposer, /INSERT INTO private\.candidature_transition_context[\s\S]*'PROPOSEE'[\s\S]*cree_le = now\(\)[\s\S]*DELETE FROM private\.candidature_transition_context/);
  assert.match(avant.fn_proposer_mission_soignant, /set_config\('jolene\.candidature_reactivation_ctx'/);
  // Habilitation candidatures (même réponse que fn_traiter_candidature), avant toute écriture et avant le contexte.
  const habilitation = /IF public\.fn_a_permission_etablissement\('candidatures', v_mission\.etablissement_id\) IS NOT TRUE THEN\n\s+RETURN jsonb_build_object\('error', 'Non autorisé'\);/;
  const posHabilitation = proposer.search(habilitation);
  assert.ok(posHabilitation > 0, 'fn_proposer_mission_soignant : habilitation candidatures');
  for (const ecriture of [/\bUPDATE public\.candidatures\b/, /\bINSERT INTO public\.candidatures\b/, /INSERT INTO private\.candidature_transition_context/, /INSERT INTO public\.notifications\b/, /fn_ecrire_audit_safe\(/]) {
    assert.ok(proposer.search(ecriture) > posHabilitation, `habilitation avant ${ecriture}`);
  }
  assert.doesNotMatch(proposer, /mon_etablissement_id\(\)/);
});

test('fn_creer_mission_multi_jours_v3 : même signature et même corps, droits du serveur, contrôle de compte de la v4, inventaire', () => {
  const [relu, nouveau] = CREATION_V3;
  const avant = corps(retour).fn_creer_mission_multi_jours_v3;
  const apres = corps(migration).fn_creer_mission_multi_jours_v3;
  assert.equal(md5(avant), relu, 'corps du retour arrière');
  assert.equal(md5(apres), nouveau, 'corps de la migration');
  const controle = "\n  IF auth.uid() IS NULL OR public.fn_compte_auth_actif() IS NOT TRUE THEN\n    RAISE EXCEPTION 'Non authentifié' USING ERRCODE='28000';\n  END IF;";
  assert.equal(apres.replace(controle, ''), avant, 'seul ajout : le contrôle de compte actif, au début');
  assert.ok(apres.indexOf(controle) < apres.indexOf('fn_creer_mission_multi_jours_v2'));
  const entete = sql => /CREATE OR REPLACE FUNCTION public\.fn_creer_mission_multi_jours_v3\(([^)]*)\)\n RETURNS jsonb\n LANGUAGE plpgsql\n SECURITY (DEFINER|INVOKER)\n SET search_path TO ''\nAS/.exec(sql);
  assert.equal(entete(migration)?.[2], 'DEFINER');
  assert.equal(entete(retour)?.[2], 'INVOKER');
  assert.equal(entete(migration)[1], entete(retour)[1], 'même signature');
  // Préflight : corps relu ou de la migration ; post-condition : corps, droits et inventaire de la migration.
  assert.ok(migration.includes(`(v_md5 = '${relu}' AND NOT v_v3_definer) OR (v_md5 = '${nouveau}' AND v_v3_definer)`), 'préflight');
  assert.ok(migration.includes(`pg_catalog.md5(p.prosrc) = '${nouveau}' AND p.prosecdef`), 'post-condition');
  assert.equal(migration.split(`'${SIGNATURE_V3}'`).length - 1, 3, 'inventaire : préflight, ligne posée, post-condition');
  assert.match(migration, /INSERT INTO private\.security_definer_inventory[\s\S]*'RPC_UTILISATEUR_AUTH_INTERNE'[\s\S]*ON CONFLICT \(signature\) DO UPDATE/);
  assert.ok(retour.includes(`DELETE FROM private.security_definer_inventory WHERE signature = '${SIGNATURE_V3}';`));
  const banc = lire(BANC);
  assert.ok(banc.includes(`creation_v3: '${relu}', creation_v3_definer: false`) && banc.includes(`creation_v3: '${nouveau}',`), 'empreintes du banc');
});

test('retour arrière : droits, politique, contrainte, corps et inventaire d\'avant ; rien d\'autre', () => {
  const sql = sansCommentaires(retour);
  assert.ok(sql.includes(REVOCATION_MISSIONS.replace('REVOKE', 'GRANT').replace('FROM', 'TO')));
  assert.ok(sql.includes(REVOCATION_AUDIT.replace('REVOKE', 'GRANT').replace('FROM', 'TO')));
  assert.equal(sql.split('GRANT').length - 1, 2);
  assert.doesNotMatch(sql, /\bREVOKE\b|DROP\s+(TABLE|FUNCTION|POLICY|TRIGGER)|TRUNCATE/i);
  assert.match(sql, /DELETE FROM private\.candidature_transition_context WHERE allowed_status = 'PROPOSEE';/);
  assert.match(sql, /CHECK \(allowed_status IN \('ACCEPTEE', 'REFUSEE', 'EXPIREE'\)\)/);
  assert.equal(sql.split('ALTER POLICY ctm_insert').length - 1, 1);
  assert.match(sql, /UPDATE private\.security_definer_inventory/);
});

test('dump versionné : droits sur missions et fn_ecrire_audit, politique et contrainte d\'un même état', () => {
  const dump = lire('supabase/schema/public.sql');
  const missions = dump.split('\n').filter(l => l.endsWith('ON TABLE "public"."missions" TO "authenticated";'));
  assert.equal(missions.length, 1);
  const droits = /^GRANT ([A-Z,]+) ON/.exec(missions[0])[1].split(',').sort();
  const audit = dump.includes('ON FUNCTION "public"."fn_ecrire_audit"("p_acteur_id" "uuid"') &&
    dump.split('\n').some(l => l.startsWith('GRANT ALL ON FUNCTION "public"."fn_ecrire_audit"("p_acteur_id"') && l.endsWith('TO "authenticated";'));
  const ctm = dump.includes('"m"."soignant_assigne_id" = "contrats_travail_missions"."soignant_id"');
  if (droits.includes('UPDATE')) {
    assert.deepEqual(droits, ['DELETE', 'INSERT', 'SELECT', 'UPDATE'], 'dump d\'avant');
    assert.ok(audit && !ctm, 'dump d\'avant : fn_ecrire_audit exécutable, politique d\'avant');
  } else {
    assert.deepEqual(droits, ['DELETE', 'INSERT', 'SELECT'], 'dump d\'après');
    assert.ok(!audit && ctm, 'dump d\'après : fn_ecrire_audit retirée, politique bornée');
  }
});

// ── Écritures des clients ────────────────────────────────────────────────────

/**
 * Écritures Supabase d'un fichier source (JS/TS ou Swift) : chaque `.insert(`, `.upsert(`, `.update(`, `.delete(` chaîné
 * (après `)` ou en début de ligne) est rattaché au dernier `.from(...)` qui le précède. La table est le littéral, ou la
 * constante du même fichier (`static let table = "x"`, `const TABLE = 'x'`) ; `table: null` si elle n'est pas résolue.
 * `.storage.from(...)` (fichiers) est ignoré.
 */
function ecrituresClients(texte) {
  const constantes = new Map();
  for (const c of texte.matchAll(/\b(?:let|var|const)\s+([A-Za-z_]\w*)\s*(?::\s*[\w.]+)?\s*=\s*["'`]([a-z_]+)["'`]/g)) {
    if (!constantes.has(c[1])) constantes.set(c[1], c[2]);
    else if (constantes.get(c[1]) !== c[2]) constantes.set(c[1], null);
  }
  const froms = [];
  for (const f of texte.matchAll(/\.from\(\s*([^()]*?)\s*\)/g)) {
    if (/storage\s*$/.test(texte.slice(Math.max(0, f.index - 40), f.index))) continue;
    const arg = f[1];
    const litteral = /^["'`]([a-z_]+)["'`](?:\s+as\s+\w+)?$/.exec(arg);
    const ident = /^(?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*)$/.exec(arg);
    froms.push({ fin: f.index + f[0].length, table: litteral ? litteral[1] : ident ? constantes.get(ident[1]) ?? null : null, arg });
  }
  const sortie = [];
  for (const e of texte.matchAll(/(?:\)|\n)\s*\.(insert|upsert|update|delete)\(/g)) {
    const position = e.index + e[0].length;
    const from = froms.filter(f => f.fin <= position).at(-1);
    if (!from || position - from.fin > 700) continue;
    sortie.push({ table: from.table, arg: from.arg, op: e[1], ligne: texte.slice(0, position).split('\n').length });
  }
  return sortie;
}

// ── Conservation de rate_limits = plus longue fenêtre de fn_verifier_rate_limit + 1 h ──────────────────────────
const TACHE = 'nettoyage-rate-limits';
const HORAIRE = '15 * * * *';
const UNE_HEURE = 3600;
const FENETRE_PAR_DEFAUT = 60; // défaut de p_fenetre_secondes dans la signature de fn_verifier_rate_limit

/** Découpe une liste d'arguments au premier niveau (parenthèses, crochets, accolades, chaînes). */
const argumentsDe = texte => {
  const sortie = [];
  let niveau = 0;
  let courant = '';
  let chaine = null;
  for (const c of texte) {
    if (chaine) { courant += c; if (c === chaine) chaine = null; continue; }
    if (c === "'" || c === '"' || c === '`') { chaine = c; courant += c; continue; }
    if ('([{'.includes(c)) niveau += 1;
    if (')]}'.includes(c)) niveau -= 1;
    if (c === ',' && niveau === 0) { sortie.push(courant.trim()); courant = ''; continue; }
    courant += c;
  }
  if (courant.trim()) sortie.push(courant.trim());
  return sortie;
};
/** Texte entre la parenthèse ouvrante à l'indice donné et sa fermante. */
const entreParentheses = (texte, ouvrante) => {
  let niveau = 0;
  for (let i = ouvrante; i < texte.length; i += 1) {
    if (texte[i] === '(') niveau += 1;
    if (texte[i] === ')') { niveau -= 1; if (niveau === 0) return texte.slice(ouvrante + 1, i); }
  }
  throw new Error(`parenthèse non fermée à ${ouvrante}`);
};

const conservationSecondes = () => {
  const sql = sansCommentaires(migration);
  const bloc = sql.slice(sql.indexOf('DO $nettoyage_rate_limits_cron$'));
  const commande = [...bloc.matchAll(/cron\.schedule\('([^']+)', '([^']+)',\s*\$job\$([\s\S]*?)\$job\$\)/g)];
  assert.equal(commande.length, 1, 'une seule tâche planifiée posée');
  const [, nom, horaire, texte] = commande[0];
  assert.equal(nom, TACHE);
  assert.equal(horaire, HORAIRE);
  const m = texte.match(/^DELETE FROM public\.rate_limits WHERE premiere_tentative < now\(\) - interval '(\d+) hours'$/);
  assert.ok(m, `commande inattendue : ${texte}`);
  return Number(m[1]) * UNE_HEURE;
};

const fenetresEdge = () => {
  const sortie = [];
  for (const chemin of fichiers('supabase/functions', c => /\.(ts|js|mjs)$/.test(c))) {
    const texte = readFileSync(chemin, 'utf8');
    for (const m of texte.matchAll(/fn_verifier_rate_limit['"`]/g)) {
      const objet = texte.slice(m.index).match(/^fn_verifier_rate_limit['"`]\s*,\s*\{([\s\S]*?)\}\s*\)/);
      const ou = `${relative(RACINE, chemin)}:${texte.slice(0, m.index).split('\n').length}`;
      assert.ok(objet, `${ou} : arguments de fn_verifier_rate_limit non lisibles statiquement`);
      const sansCommentaire = objet[1].replace(/\/\/[^\n]*/g, '');
      const fenetre = sansCommentaire.match(/p_fenetre_secondes\s*:\s*([^,\n}]+)/);
      const valeur = fenetre ? fenetre[1].trim() : String(FENETRE_PAR_DEFAUT);
      assert.match(valeur, /^\d+$/, `${ou} : p_fenetre_secondes doit être un entier littéral (${valeur})`);
      sortie.push({ ou, fenetre: Number(valeur) });
    }
  }
  return sortie;
};

const fenetresSql = () => {
  const sortie = [];
  const sources = ['supabase/schema/public.sql',
    ...readdirSync(join(RACINE, 'supabase/migrations')).filter(n => n.endsWith('.sql')).map(n => `supabase/migrations/${n}`)];
  for (const source of sources) {
    const texte = sansCommentaires(lire(source));
    for (const m of texte.matchAll(/fn_verifier_rate_limit"?\s*\(/g)) {
      const avant = texte.slice(Math.max(0, m.index - 40), m.index);
      if (/FUNCTION\s+("?public"?\.)?"?$/i.test(avant)) continue; // définition, droits, propriétaire
      const args = argumentsDe(entreParentheses(texte, m.index + m[0].length - 1));
      const ou = `${source}:${texte.slice(0, m.index).split('\n').length}`;
      const nomme = args.find(a => /^p_fenetre_secondes\s*:?=>/.test(a));
      const valeur = nomme ? nomme.replace(/^p_fenetre_secondes\s*:?=>\s*/, '') : (args[3] ?? String(FENETRE_PAR_DEFAUT));
      assert.match(valeur, /^\d+$/, `${ou} : fenêtre de fn_verifier_rate_limit non littérale (${valeur})`);
      sortie.push({ ou, fenetre: Number(valeur) });
    }
  }
  return sortie;
};

test('rate_limits : tâche planifiée nettoyage-rate-limits, garde pg_cron, table qualifiée, post-condition', () => {
  const sql = sansCommentaires(migration);
  const bloc = sql.slice(sql.indexOf('DO $nettoyage_rate_limits_cron$'));
  assert.match(bloc, /IF NOT EXISTS \(SELECT 1 FROM pg_catalog\.pg_extension WHERE extname = 'pg_cron'\) THEN\s+RETURN;/);
  assert.match(bloc, /cron\.unschedule\(v_job\.jobid\)/);
  assert.match(bloc, /cron\.alter_job\(job_id := v_jobid, active := v_actif\)/);
  assert.match(bloc, /NETTOYAGE_RATE_LIMITS_POSTCONDITION/);
  assert.equal(conservationSecondes(), 25 * UNE_HEURE);
  assert.equal(sql.split('cron.schedule(').length - 1, 1, 'aucune autre tâche planifiée');
  const avant = sansCommentaires(retour);
  assert.match(avant, /cron\.schedule\('nettoyage-rate-limits', '15 \* \* \* \*',/);
});

test('rate_limits : conservation = plus longue fenêtre demandée (Edge et SQL) + 1 h', () => {
  const conservation = conservationSecondes();
  const edge = fenetresEdge();
  const sqlAppels = fenetresSql();
  assert.ok(edge.length >= 12, `appels Edge relevés : ${edge.length}`);
  assert.ok(sqlAppels.length >= 5, `appels SQL relevés : ${sqlAppels.length}`);
  const tous = [...edge, ...sqlAppels];
  const plusLongue = Math.max(...tous.map(a => a.fenetre));
  const trop = tous.filter(a => a.fenetre + UNE_HEURE > conservation);
  assert.deepEqual(trop, [], `fenêtre plus longue que la conservation (${conservation} s) moins 1 h`);
  assert.equal(conservation, plusLongue + UNE_HEURE, `conservation alignée sur la plus longue fenêtre (${plusLongue} s) + 1 h`);
});

test('rate_limits : lecture statique des appels (objet nommé, positionnel, défaut)', () => {
  assert.deepEqual(argumentsDe("a, f(b, c), 'x,y', 3"), ['a', 'f(b, c)', "'x,y'", '3']);
  assert.equal(entreParentheses('g(a, (b), c) d', 1), 'a, (b), c');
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
const horsTests = chemin => !/\/(Tests|[A-Za-z]+Tests|[A-Za-z]+UITests)\//.test(chemin) && !/Tests?\.swift$/.test(chemin);

test('analyse des clients : littéraux, constantes, fichiers ignorés', () => {
  const ts = `const TABLE = 'missions';
await supabase.from(TABLE).update({ statut: 'EN_COURS' }).eq('id', id);
await supabase.from('contrats_travail_missions' as any).insert({ mission_id: id });
await supabase.storage.from('contrats').upload(p, f);`;
  assert.deepEqual(ecrituresClients(ts).map(({ table, op }) => [table, op]), [['missions', 'update'], ['contrats_travail_missions', 'insert']]);
});

test('clients : aucune écriture directe dans missions ni contrats_travail_missions, aucun appel de fn_ecrire_audit', () => {
  const sources = [...fichiers('src', c => /\.(ts|tsx)$/.test(c) && !/\.test\.tsx?$/.test(c) && !c.endsWith('/types.ts')),
    ...fichiers('ios-native', c => c.endsWith('.swift') && horsTests(relative(RACINE, c)))];
  assert.ok(sources.some(c => c.includes('/ios-native/Jolene/')) && sources.some(c => c.includes('/ios-native/Packages/')),
    'toute l\'application iOS est lue, pas seulement les paquets');
  const ecritures = [];
  const audit = [];
  for (const f of sources) {
    const texte = readFileSync(f, 'utf8');
    for (const e of ecrituresClients(texte)) {
      if (e.table === 'missions' || e.table === 'contrats_travail_missions' || e.table === null) {
        ecritures.push(`${relative(RACINE, f)}:${e.ligne} from(${e.arg}).${e.op}`);
      }
    }
    if (/["'`]fn_ecrire_audit["'`]/.test(texte)) audit.push(relative(RACINE, f));
  }
  assert.deepEqual(ecritures, [], 'écriture directe d\'un client dans missions ou contrats_travail_missions');
  assert.deepEqual(audit, [], 'appel client de fn_ecrire_audit');
});

test('écran de mission : nouvelle proposition par fn_proposer_mission_soignant, aucune écriture directe de candidature', () => {
  const ecran = lire('src/pages/DetailMission.tsx');
  assert.deepEqual(ecrituresClients(ecran).filter(e => e.table === 'candidatures'), []);
  assert.match(ecran, /supabase\.rpc\('fn_proposer_mission_soignant'/);
  assert.match(ecran, /\{ p_mission_id: id as string, p_soignant_id: soignantId \}/);
  assert.match(ecran, /choix_requis/, 'choix du contrat demandé par le serveur pris en charge');
  assert.match(ecran, /<ChoixContratDialog/);
});

test('tests de bout en bout : la mission change d\'état par fn_test_update_mission, jamais par un compte connecté', () => {
  for (const f of ['e2e/flows/notation.spec.ts', 'e2e/flows/pointage.spec.ts']) {
    const texte = lire(f);
    const etats = [...texte.matchAll(/= await adminClient\(\)\.rpc\('fn_test_update_mission' as any, \{\n\s+p_mission_id: [\w.!]+,\n\s+p_data: \{ statut: '(\w+)' \},\n\s+\}\);/g)].map(m => m[1]);
    assert.deepEqual(etats, ['EN_COURS', 'TERMINEE'], `${f} : transitions par le client service`);
  }
  const ecritures = [];
  for (const f of fichiers('e2e', c => c.endsWith('.ts'))) {
    const texte = readFileSync(f, 'utf8');
    for (const e of ecrituresClients(texte)) {
      if (e.table !== 'missions' || e.op === 'delete') continue;
      const avant = texte.split('\n').slice(Math.max(0, e.ligne - 6), e.ligne).join('\n');
      if (!/\b(admin|adminClient\(\)|supabaseAdmin|sbAdmin)\b/.test(avant)) ecritures.push(`${relative(RACINE, f)}:${e.ligne} ${e.op}`);
    }
  }
  assert.deepEqual(ecritures, [], 'écriture de missions dans les tests de bout en bout hors client service');
});

test('câblage : test statique et banc lancés par validate-pr, dump d\'avant épinglé', () => {
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.ok(ci.includes('run: node --test tests/node/missions-contrats-ecritures-serveur.node.mjs'));
  assert.ok(ci.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE missions_contrats_banc'"));
  assert.ok(ci.includes('PGDATABASE=missions_contrats_banc node --test tests/postgres/missions-contrats-ecritures-serveur.pg17.mjs'));
  const epingle = /export const DUMP_AVANT_MISSIONS_CONTRATS = Object\.freeze\(\{\s*commit: '([0-9a-f]{40})'/.exec(lire('tests/postgres/schema-avant-migration.mjs'));
  assert.ok(epingle, 'dump d\'avant épinglé');
  assert.ok(ci.includes(`git fetch --no-tags --depth=1 origin ${epingle[1]}`), 'la CI récupère le commit épinglé');
  const banc = lire(BANC);
  assert.ok(banc.includes("racineAvant(DUMP_AVANT_MISSIONS_CONTRATS, { avantVersion: '20261217230000' })") && banc.includes(`'${MIGRATION}'`) && banc.includes(`'${RETOUR}'`));
  // La suite du staging qui prouve la règle des lignes de contrat tourne après cette migration dans son banc.
  assert.ok(lire('tests/postgres/notifications-ecritures-serveur-b9.pg17.mjs').includes(`'${MIGRATION}'`));
});
