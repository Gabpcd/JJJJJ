// Candidatures modifiées par les fonctions serveur seulement côté établissement (migration 20261220103000).
//
// Contrôles statiques, sans base ni réseau : la migration redéfinit fn_protect_candidature_statut (un compte
// d'établissement ne modifie aucune colonne d'une candidature par une requête directe ; le contexte de transition
// admet EN_ATTENTE / EN_ATTENTE_VALIDATION_ETAB → ACCEPTEE), fn_traiter_candidature et
// fn_etab_valider_acceptation_urgence (contexte de transition canonique autour des lignes qu'elles modifient) ; rien
// d'autre (aucun GRANT ni REVOKE, aucune suppression d'objet). Le retour arrière rend les corps de départ.
// Clients (web, application iOS hors tests, fonctions Edge) : aucune modification directe d'une candidature.
// L'exécution est prouvée par tests/postgres/candidatures-decisions-serveur.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');

const VERSION = '20261220103000';
const MIGRATION = `supabase/migrations/${VERSION}_candidatures_decisions_serveur.sql`;
const RETOUR = 'db/candidatures-decisions-serveur/avant/candidatures_decisions.sql';
const BANC = 'tests/postgres/candidatures-decisions-serveur.pg17.mjs';
/** Empreintes md5(prosrc) : [corps de départ, corps de la migration]. */
const EMPREINTES = Object.freeze({
  fn_protect_candidature_statut: ['d47217ee145d5fc132b3beb6532f7659', '64546018e75e1b6ae64c65454a5b1b11'],
  fn_traiter_candidature: ['0d03cbf0615cc9953013cff666b4b107', '967d62cc360f8a4288c8242b89f8fb1b'],
  fn_etab_valider_acceptation_urgence: ['4be35cf65450a3eec4dc75276c226590', '08869826ff23f910d2da1ef0b599e5a6'],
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
const CONTEXTE = 'INSERT INTO private.candidature_transition_context';
const FIN = /\n\s*DELETE FROM private\.candidature_transition_context WHERE operation_id = v_operation;\n/g;
/** Retire les blocs de contexte ajoutés (commentaire éventuel, INSERT … ; jusqu'à l'UPDATE suivant). */
const sansContexte = (texte, declaration) => texte
  .replace(declaration, '')
  .replace(/( *-- [^\n]*contexte de transition[^\n]*\n)?( *v_operation := gen_random_uuid\(\);\n)?( *INSERT INTO private\.candidature_transition_context[\s\S]*?;\n)+/g, '')
  .replace(FIN, '\n');

test('migration : préflight, trois fonctions, inventaire, post-condition ; rien d\'autre', () => {
  assert.ok(VERSION > '20261220100000', 'horodatage après la migration 20261220100000');
  const sql = sansCommentaires(migration);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT)\s*;/im, 'pas de BEGIN/COMMIT internes');
  assert.doesNotMatch(horsCorps(migration),
    /\b(GRANT|REVOKE|TRUNCATE|DELETE\s+FROM|ALTER\s+(TABLE|POLICY|FUNCTION)|CREATE\s+(OR\s+REPLACE\s+)?(POLICY|TABLE|TRIGGER)|DROP\s+\w+)\b/i);
  const ordre = ['DO $candidatures_decisions_preflight$', 'CREATE OR REPLACE FUNCTION public.fn_protect_candidature_statut()',
    'CREATE OR REPLACE FUNCTION public.fn_traiter_candidature(', 'CREATE OR REPLACE FUNCTION public.fn_etab_valider_acceptation_urgence(',
    'UPDATE private.security_definer_inventory', 'DO $candidatures_decisions_postcondition$'].map(m => sql.indexOf(m));
  assert.ok(ordre.every(p => p >= 0), JSON.stringify(ordre));
  assert.deepEqual([...ordre].sort((a, b) => a - b), ordre);
  assert.equal(sql.split('CREATE OR REPLACE FUNCTION').length - 1, 3);
  const liste = /r\.nom = ANY \(ARRAY\[([^\]]*)\]\)/.exec(sql)?.[1];
  assert.ok(liste, 'liste fermée des fonctions qui modifient les candidatures');
  assert.deepEqual(liste.split(',').map(t => t.trim().replace(/'/g, '')), ECRIVAINS);
  assert.match(sql, /has_table_privilege\('authenticated', 'private\.candidature_transition_context', 'INSERT, UPDATE, DELETE'\)/);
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
  // Départ : corps de la migration 20261220100000 pour le déclencheur et l'acceptation urgente.
  const precedente = corps(lire('supabase/migrations/20261220100000_propositions_statut_serveur.sql'));
  assert.equal(avant.fn_protect_candidature_statut, precedente.fn_protect_candidature_statut);
  assert.equal(avant.fn_etab_valider_acceptation_urgence, precedente.fn_etab_valider_acceptation_urgence);
});

test('déclencheur : aucune modification directe par un établissement ; contexte EN_ATTENTE* → ACCEPTEE ; rien d\'autre ne change', () => {
  const avant = corps(retour).fn_protect_candidature_statut;
  const apres = corps(migration).fn_protect_candidature_statut;
  const etablissement = apres.slice(apres.indexOf('IF public.mon_etablissement_id() IS NOT NULL THEN'));
  assert.match(etablissement, /^IF public\.mon_etablissement_id\(\) IS NOT NULL THEN\n\s+RAISE EXCEPTION 'Une candidature est modifiée par les fonctions serveur seulement \(décision, proposition\)';\n\s+END IF;\n\s+RAISE EXCEPTION 'Accès refusé à cette candidature';/);
  const ajout = `    IF OLD.statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB')
       AND NEW.statut = 'ACCEPTEE' THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
`;
  assert.equal(apres.split(ajout).length - 1, 1);
  const tete = t => t.slice(0, t.indexOf('IF public.mon_etablissement_id() IS NOT NULL THEN'));
  assert.equal(tete(apres).replace(ajout, ''), tete(avant), 'seul ajout avant la branche établissement : la transition du contexte');
  // L'ajout est dans la branche du contexte de transition (après sa lecture, avant la branche soignant).
  const position = apres.indexOf(ajout);
  assert.ok(apres.lastIndexOf('candidature_transition_context', position) > apres.lastIndexOf('IF auth.uid() IS NULL', position));
  assert.ok(position < apres.indexOf('jolene.annulation_soignant_ctx'));
});

test('fonctions serveur : contexte de transition posé puis retiré autour des seules lignes modifiées ; rien d\'autre ne change', () => {
  const avant = corps(retour);
  const apres = corps(migration);
  const traiter = apres.fn_traiter_candidature;
  assert.equal(traiter.split(CONTEXTE).length - 1, 3);
  assert.equal(traiter.match(FIN)?.length, 2);
  assert.match(traiter, /'REFUSEE'\n\s+FROM public\.candidatures c\n\s+WHERE c\.id = p_candidature_id;\n\s+UPDATE public\.candidatures\n\s+SET statut = 'REFUSEE', motif_refus = p_motif,/);
  assert.match(traiter, /'ACCEPTEE'\n\s+FROM public\.candidatures c\n\s+WHERE c\.id = p_candidature_id;\n[\s\S]*?'REFUSEE'\n\s+FROM public\.candidatures c\n\s+WHERE c\.mission_id = v_candidature\.mission_id\n\s+AND c\.id <> p_candidature_id\n\s+AND c\.statut::text IN \('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB'\);\n\s+UPDATE public\.candidatures\n\s+SET statut = 'ACCEPTEE'/);
  assert.equal(sansContexte(traiter, '  v_operation uuid := pg_catalog.gen_random_uuid();\n'), avant.fn_traiter_candidature,
    'fn_traiter_candidature : rien d\'autre ne change');
  const valider = apres.fn_etab_valider_acceptation_urgence;
  assert.equal(valider.split(CONTEXTE).length - 1, 3);
  assert.equal(valider.match(FIN)?.length, 3);
  assert.match(valider, /'ACCEPTEE'\);\n\s+UPDATE candidatures\n\s+SET statut = 'ACCEPTEE', traite_le = NOW\(\)\n\s+WHERE id = p_candidature_id;\n\s+DELETE FROM private\.candidature_transition_context/);
  assert.match(valider, /'REFUSEE'\);\n\s+UPDATE candidatures\n\s+SET statut = 'REFUSEE', traite_le = NOW\(\),\n\s+motif_refus = COALESCE\(p_motif_refus/);
  const contexteDepart = avant.fn_etab_valider_acceptation_urgence;
  assert.equal(contexteDepart.split(CONTEXTE).length - 1, 1);
  // Validation : le refus des autres candidatures ne modifie que les lignes du contexte posé (aucune autre ligne).
  const lignesDuContexte = `    WHERE id IN (SELECT ctx.candidature_id
                   FROM private.candidature_transition_context ctx
                  WHERE ctx.operation_id = v_operation)
      AND statut IN ('EN_ATTENTE','EN_ATTENTE_VALIDATION_ETAB','PROPOSEE');
`;
  const predicatDepart = `    WHERE mission_id = v_cand.mission_id
      AND id <> p_candidature_id
      AND statut IN ('EN_ATTENTE','EN_ATTENTE_VALIDATION_ETAB','PROPOSEE');
`;
  // Validation ou refus : même habilitation que fn_traiter_candidature (au lieu de l'établissement courant du compte).
  const habilitation = `  -- Même habilitation que fn_traiter_candidature : permission candidatures sur l'établissement de la mission
  -- (administration comprise).
  IF public.fn_a_permission_etablissement('candidatures', v_cand.etablissement_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non autorisé');
  END IF;
`;
  const etablissementDepart = `  IF NOT est_admin() AND v_cand.etablissement_id <> v_etab_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cette candidature n''appartient pas à votre étab');
  END IF;
`;
  assert.equal(valider.split(habilitation).length - 1, 1);
  assert.equal(contexteDepart.split(etablissementDepart).length - 1, 1);
  assert.ok(valider.indexOf(habilitation) < valider.indexOf("IF v_cand.statut <> 'EN_ATTENTE_VALIDATION_ETAB' THEN"), 'habilitation avant toute décision');
  // Même réponse de refus que fn_traiter_candidature.
  assert.match(apres.fn_traiter_candidature, /fn_a_permission_etablissement\(\n\s+'candidatures',\n\s+v_mission\.etablissement_id\n\s+\) IS NOT TRUE THEN\n\s+RETURN pg_catalog\.jsonb_build_object\('error', 'Non autorisé'\);/);
  assert.equal(valider.split(lignesDuContexte).length - 1, 1);
  assert.equal(contexteDepart.split(predicatDepart).length - 1, 1);
  assert.equal(sansContexte(valider.replace(lignesDuContexte, () => predicatDepart).replace(habilitation, () => etablissementDepart), /(?!)/),
    sansContexte(contexteDepart, /(?!)/),
    'fn_etab_valider_acceptation_urgence : rien d\'autre ne change');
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
    ...fichiers('ios-native/Jolene', c => c.endsWith('.swift')),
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

/** Retire les commentaires SQL (ligne et bloc) d'un corps de fonction. */
const sansCommentairesSql = corps => corps.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, '');
/** Insertion du contexte de transition, avec ou sans guillemets, avec ou sans espaces autour du point. */
const INSERTION_CONTEXTE = /\binsert\s+into\s+"?private"?\s*\.\s*"?candidature_transition_context"?/i;
const LIMITE = 'limite de la garde : elle lit le texte des définitions dans les migrations du dépôt et ne suit pas les appels '
  + 'indirects ; la preuve de comportement est le banc tests/postgres/candidatures-decisions-serveur.pg17.mjs';
/**
 * Contrôle attendu avant la première insertion du contexte, pour chaque fonction qui le pose : condition sur le
 * résultat, puis sortie. Côté établissement, l'habilitation candidatures porte sur l'établissement de la MISSION, lu
 * dans public.missions (source) avant le contrôle.
 */
const habilitationSur = variable => new RegExp(String.raw`\bIF\s+public\.fn_a_permission_etablissement\(\s*'candidatures'\s*,\s*`
  + variable.replace('.', String.raw`\.`) + String.raw`\s*\)\s+IS\s+NOT\s+TRUE\s+THEN\s+RETURN\b`, 'i');
const CONTROLES = Object.freeze({
  'public.fn_traiter_candidature': {
    controle: habilitationSur('v_mission.etablissement_id'),
    source: /\bSELECT\s+mi\.\*\s+INTO\s+v_mission\s+FROM\s+public\.missions\s+mi\s+WHERE\s+mi\.id\s*=/i,
  },
  'public.fn_proposer_mission_soignant': {
    controle: habilitationSur('v_mission.etablissement_id'),
    source: /\bSELECT\s+\*\s+INTO\s+v_mission\s+FROM\s+public\.missions\s+WHERE\s+id\s*=\s*p_mission_id\b/i,
  },
  'public.fn_etab_valider_acceptation_urgence': {
    controle: habilitationSur('v_cand.etablissement_id'),
    source: /\bSELECT\s+c\.\*\s*,\s*m\.etablissement_id\s*,[^;]*?\bINTO\s+v_cand\s+FROM\s+(?:public\.)?candidatures\s+c\s+JOIN\s+(?:public\.)?missions\s+m\s+ON\s+m\.id\s*=\s*c\.mission_id\b/i,
  },
  // Côté soignant : il répond à sa propre proposition.
  'public.fn_repondre_proposition': {
    controle: /\bIF\s+v_candidature\.soignant_id\s+IS\s+DISTINCT\s+FROM\s+auth\.uid\(\)\s+THEN\s+RETURN\b/i,
    source: /\bSELECT\s+c\.\*\s+INTO\s+v_candidature\s+FROM\s+public\.candidatures\s+c\s+WHERE\s+c\.id\s*=\s*p_candidature_id\b/i,
  },
});
/** Tâches système : schéma private, non exposées aux comptes (liste fermée). */
const POSEURS_SYSTEME = Object.freeze(['private.fn_retirer_missions_revue_store']);
/** Liste fermée des fonctions qui posent le contexte sans l'habilitation candidatures (même liste que la post-condition). */
const POSEURS_HORS_ETABLISSEMENT = Object.freeze(['public.fn_repondre_proposition', ...POSEURS_SYSTEME]);

/** Erreurs du contrôle d'une fonction qui pose le contexte de transition (vide si conforme). */
function verifierPoseur(nom, corpsBrut) {
  const corps = sansCommentairesSql(corpsBrut);
  const insertion = corps.search(INSERTION_CONTEXTE);
  if (insertion < 0) return [];
  if (POSEURS_SYSTEME.includes(nom)) return nom.startsWith('private.') ? [] : [`${nom} : tâche système attendue dans le schéma private`];
  const attendu = CONTROLES[nom];
  if (!attendu) return [`${nom} : pose le contexte de transition hors de la liste vérifiée (${LIMITE})`];
  const controle = corps.search(attendu.controle);
  const source = corps.search(attendu.source);
  const erreurs = [];
  if (controle < 0) erreurs.push(`${nom} : contrôle attendu absent ou de forme différente (${LIMITE})`);
  else if (controle > insertion) erreurs.push(`${nom} : contrôle placé après la première insertion du contexte (${LIMITE})`);
  if (source < 0 || (controle >= 0 && source > controle)) erreurs.push(`${nom} : variable contrôlée non lue avant le contrôle à la source attendue (${LIMITE})`);
  return erreurs;
}

/** Dernière définition de chaque fonction dans les migrations du dépôt, rejouées dans l'ordre. */
function dernieresDefinitions() {
  const defs = new Map();
  const fichiers = readdirSync(join(RACINE, 'supabase/migrations')).filter(f => /^\d{14}_.*\.sql$/.test(f)).sort();
  for (const f of fichiers) {
    const sql = lire(`supabase/migrations/${f}`);
    const re = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+"?(\w+)"?\."?(\w+)"?\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\3/gi;
    for (const m of sql.matchAll(re)) defs.set(`${m[1]}.${m[2]}`, { corps: m[4], fichier: f });
  }
  return defs;
}

test('principe : une fonction qui pose le contexte de transition contrôle l\'habilitation de l\'appelant avant de le poser', () => {
  const defs = dernieresDefinitions();
  const poseurs = [...defs].filter(([, d]) => INSERTION_CONTEXTE.test(sansCommentairesSql(d.corps)));
  const noms = poseurs.map(([n]) => n).sort();
  for (const nom of [...Object.keys(CONTROLES), ...POSEURS_SYSTEME]) {
    assert.ok(noms.includes(nom), `${nom} attendue parmi les fonctions qui posent le contexte (${LIMITE})`);
  }
  for (const [nom, { corps, fichier }] of poseurs) assert.deepEqual(verifierPoseur(nom, corps), [], `${nom} (${fichier})`);
  // Même liste fermée dans la post-condition de la migration.
  for (const nom of POSEURS_HORS_ETABLISSEMENT) assert.ok(migration.includes(`'${nom}'`), `post-condition : ${nom}`);
  assert.match(migration, /pose le contexte de transition sans contrôler l''habilitation candidatures/);
});

test('principe : la garde refuse un contrôle présent mais inopérant', () => {
  const defs = dernieresDefinitions();
  const proposer = defs.get('public.fn_proposer_mission_soignant').corps;
  const valider = defs.get('public.fn_etab_valider_acceptation_urgence').corps;
  const repondre = defs.get('public.fn_repondre_proposition').corps;
  const habilitation = "IF public.fn_a_permission_etablissement('candidatures', v_mission.etablissement_id) IS NOT TRUE THEN";
  const insertion = 'INSERT INTO private.candidature_transition_context';
  assert.equal(proposer.split(habilitation).length - 1, 1, habilitation);
  assert.ok(proposer.indexOf(insertion) > proposer.indexOf(habilitation), insertion);
  const bloc = proposer.slice(proposer.indexOf(habilitation), proposer.indexOf('END IF;', proposer.indexOf(habilitation)) + 'END IF;'.length);
  const mutations = {
    resultat_ignore: ['public.fn_proposer_mission_soignant', proposer.replace(bloc,
      "PERFORM public.fn_a_permission_etablissement('candidatures', v_mission.etablissement_id);")],
    branche_morte: ['public.fn_proposer_mission_soignant', proposer.replace(habilitation,
      "IF false AND public.fn_a_permission_etablissement('candidatures', v_mission.etablissement_id) IS NOT TRUE THEN")],
    autre_etablissement: ['public.fn_proposer_mission_soignant', proposer.replace(habilitation,
      "IF public.fn_a_permission_etablissement('candidatures', public.mon_etablissement_id()) IS NOT TRUE THEN")],
    controle_en_commentaire: ['public.fn_proposer_mission_soignant', proposer.replace(bloc, bloc.split('\n').map(l => `-- ${l}`).join('\n'))],
    controle_en_commentaire_bloc: ['public.fn_proposer_mission_soignant', proposer.replace(bloc, `/* ${bloc} */`)],
    insertion_avec_espaces: ['public.fn_proposer_mission_soignant', proposer.replace(bloc, '')
      .replaceAll(insertion, 'INSERT INTO private . candidature_transition_context')],
    insertion_entre_guillemets: ['public.fn_proposer_mission_soignant', proposer.replace(bloc, '')
      .replaceAll(insertion, 'INSERT INTO "private"."candidature_transition_context"')],
    controle_apres_insertion: ['public.fn_proposer_mission_soignant', (() => {
      const sans = proposer.replace(bloc, '');
      const fin = sans.indexOf(';', sans.indexOf(insertion)) + 1;
      return `${sans.slice(0, fin)}\n  ${bloc}\n${sans.slice(fin)}`;
    })()],
    etablissement_hors_mission: ['public.fn_etab_valider_acceptation_urgence',
      valider.replace(/\bm\.etablissement_id\s*,/, 'c.soignant_id AS etablissement_id,')],
    soignant_non_controle: ['public.fn_repondre_proposition',
      repondre.replace('IF v_candidature.soignant_id IS DISTINCT FROM auth.uid() THEN', 'IF v_candidature.soignant_id IS NULL THEN')],
    fonction_hors_liste: ['public.fonction_banc', proposer],
  };
  for (const [cas, [nom, corps]] of Object.entries(mutations)) {
    assert.notEqual(corps, defs.get(nom)?.corps, `${cas} : mutation sans effet`);
    const erreurs = verifierPoseur(nom, corps);
    assert.ok(erreurs.length > 0, `${cas} : la garde aurait dû refuser (${LIMITE})`);
    assert.ok(erreurs.every(e => e.includes(LIMITE) || e.includes('schéma private')), `${cas} : message sans la limite`);
  }
});

test('câblage : test statique et banc lancés par validate-pr', () => {
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.ok(ci.includes('run: node --test tests/node/candidatures-decisions-serveur.node.mjs'));
  assert.ok(ci.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE candidatures_decisions_banc'"));
  assert.ok(ci.includes('PGDATABASE=candidatures_decisions_banc node --test tests/postgres/candidatures-decisions-serveur.pg17.mjs'));
  const banc = lire(BANC);
  assert.ok(banc.includes("racineAvant(DUMP_AVANT_MISSIONS_CONTRATS, { avantVersion: '20261217230000' })"));
  assert.ok(banc.includes(`'${MIGRATION}'`) && banc.includes(`'${RETOUR}'`));
  assert.ok(banc.includes("'supabase/migrations/20261220100000_propositions_statut_serveur.sql'"), 'état de départ : après la migration précédente');
});
