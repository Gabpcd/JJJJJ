// B9 : dernières écritures directes des clients dans public.notifications (20261210110000), contrôle hors réseau.
// Ne remplace ni la suite SQL du staging (tests/security/notifications-ecritures-serveur-b9.test.sql, ROLLBACK) ni le
// banc PostgreSQL 17 / PGlite (tests/postgres/notifications-ecritures-serveur-b9.pg17.mjs) ; verrouille :
//   * la forme de la migration (horodatage, aucun BEGIN/COMMIT, délimiteurs nommés, préflight, post-condition) ;
//   * notifications_type_check : la liste relue en production, un seul type ajouté, aucun perdu (dump AVANT ou APRÈS) ;
//   * fn_creer_notification : ni redéfinie ni rouverte, aucun droit d'écriture rendu sur la table ;
//   * le déclencheur du dépôt et la RPC de relance : gardes, destinataire, texte et lien posés par le serveur, droits ;
//   * les clients : aucune insertion dans notifications (web, natif), liste fermée des écritures restantes
//     (marquer lue, supprimer les lues), les deux écrans rebranchés ;
//   * le câblage CI : suite dans SQL_TESTS, banc PG17 sur dump épinglé, ce contrôle.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(RACINE, path), 'utf8');
const md5 = body => createHash('md5').update(body, 'utf8').digest('hex');

const MIGRATION = '20261210110000_notifications_depot_contrat_et_relance_facture.sql';
const PRECEDENTE = '20261128150000'; // dernière version appliquée en production au 10/12/2026 (#1206)
const sql = read(`supabase/migrations/${MIGRATION}`);
const suite = read('tests/security/notifications-ecritures-serveur-b9.test.sql');
const banc = read('tests/postgres/notifications-ecritures-serveur-b9.pg17.mjs');
const workflow = read('.github/workflows/validate-pr.yml');
const schema = read('supabase/schema/public.sql');

const NOTIF_LIVE = 'bc337810f500768fed6748fac74265e8';
const DEPOT_LIVE = '635242c48d4ce5ec9da8a9288671dfb1';
const NOUVEAU_TYPE = 'CONTRAT_TRAVAIL_DEPOSE';

/** Corps (texte entre délimiteurs, comme pg_proc.prosrc) de la définition de `nom` dans `texte` (migration ou dump). */
function corps(texte, nom) {
  let i = texte.indexOf(`FUNCTION public.${nom}(`);
  if (i < 0) i = texte.indexOf(`CREATE OR REPLACE FUNCTION "public"."${nom}"(`);
  assert.ok(i >= 0, `${nom} : définition absente`);
  const tail = texte.slice(i);
  const ouverture = /\bAS\s+(\$[a-zA-Z_0-9]*\$)/.exec(tail);
  const debut = ouverture.index + ouverture[0].length;
  return tail.slice(debut, tail.indexOf(ouverture[1], debut));
}

/** Code sans les commentaires SQL de fin de ligne (les en-têtes citent les objets qu'ils décrivent). */
const sansCommentaires = texte => texte.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
const code = sansCommentaires(sql);

test('migration : horodatage, transaction possédée par l’appelant, délimiteurs nommés', () => {
  const versions = readdirSync(join(RACINE, 'supabase/migrations')).filter(f => f.endsWith('.sql')).map(f => f.slice(0, 14)).sort();
  assert.match(MIGRATION, /^\d{14}_[a-z0-9_]+\.sql$/);
  assert.ok(versions.includes(PRECEDENTE));
  assert.ok(versions.indexOf(MIGRATION.slice(0, 14)) > versions.indexOf(PRECEDENTE), 'version postérieure à la précédente');
  assert.equal(new Set(versions).size, versions.length, 'version unique');
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  assert.doesNotMatch(sql, /AS \$\$/, 'délimiteurs nommés seulement');
  const premierDdl = Math.min(...['ALTER TABLE ', 'CREATE FUNCTION ', 'CREATE TRIGGER ', 'REVOKE ', 'GRANT ', 'INSERT INTO ']
    .map(mot => code.indexOf(mot)).filter(i => i >= 0));
  assert.ok(code.indexOf('$b9_ecritures_avant$;') > 0 && code.indexOf('$b9_ecritures_avant$;') < premierDdl, 'préflight avant tout DDL');
  assert.ok(sql.lastIndexOf('$b9_ecritures_apres$') > sql.lastIndexOf('INSERT INTO private.security_definer_inventory'), 'post-condition en dernier');
  assert.match(sql, /go écrit de Gabrielle du 24\/11\/2026/);
  // Définitions LIVE relues, vérifiées au préflight (garde-fous 9.0 n°2).
  assert.ok(sql.includes(`('public.fn_creer_notification(uuid,text,text,text,text,text,text,uuid)', '${NOTIF_LIVE}')`));
  assert.ok(sql.includes(`('public.fn_uploader_contrat_travail_mission(uuid,text,text,bigint)', '${DEPOT_LIVE}')`));
  assert.equal(md5(corps(schema, 'fn_creer_notification')), NOTIF_LIVE, 'dump : corps LIVE de fn_creer_notification');
  assert.equal(md5(corps(schema, 'fn_uploader_contrat_travail_mission')), DEPOT_LIVE, 'dump : corps LIVE du dépôt');
});

test('notifications_type_check : liste LIVE, un type ajouté, aucun perdu', () => {
  const preflight = sql.slice(sql.indexOf('v_types_attendus CONSTANT text[] := ARRAY['), sql.indexOf('v_types_live text[];'));
  const attendus = [...preflight.matchAll(/'([A-Z0-9_]+)'/g)].map(m => m[1]);
  const ajout = sql.slice(sql.indexOf('ADD CONSTRAINT notifications_type_check CHECK'), sql.indexOf('-- ── 2.'));
  const poses = [...ajout.matchAll(/'([A-Z0-9_]+)'::text/g)].map(m => m[1]);
  assert.equal(attendus.length, 57);
  assert.equal(new Set(attendus).size, 57);
  assert.deepEqual(poses, [...attendus, NOUVEAU_TYPE], 'contrainte posée = liste du préflight + le nouveau type, même ordre');
  assert.ok(!attendus.includes('CONTRAT_GENERE'), 'le type envoyé par l’ancien écran n’a jamais existé');
  assert.match(code, /ALTER TABLE public\.notifications\s+DROP CONSTRAINT notifications_type_check,\s+ADD CONSTRAINT notifications_type_check CHECK/,
    'une seule instruction : jamais de table sans contrainte');
  // Dump courant : la liste d'avant (migration pas encore re-baselinée) ou la liste posée, rien d'autre.
  const ligne = schema.split('\n').find(l => l.includes('CONSTRAINT "notifications_type_check" CHECK'));
  const dump = [...ligne.matchAll(/'([A-Z0-9_]+)'::"text"/g)].map(m => m[1]);
  assert.ok(JSON.stringify(dump) === JSON.stringify(attendus) || JSON.stringify(dump) === JSON.stringify(poses),
    'dump : notifications_type_check ne correspond ni à la liste relue ni à la liste posée');
  assert.ok(sql.includes(`LIKE '%''PRESENCE_VALIDEE''::text, ''${NOUVEAU_TYPE}''::text]%'`) && sql.includes(') = 58)'), 'post-condition sur la liste');
  // Le type existe déjà côté clients : préférences (enum), icône du web, gabarit d'email.
  assert.ok(schema.includes(`'${NOUVEAU_TYPE}'`), 'événement connu de l’enum type_evenement_notification');
  assert.ok(read('src/lib/iconesNotifications.ts').includes(`${NOUVEAU_TYPE}:`));
});

test('fn_creer_notification : ni redéfinie ni rouverte ; aucun droit d’écriture rendu sur la table', () => {
  assert.doesNotMatch(code, /FUNCTION public\.fn_creer_notification\(/, 'aucune redéfinition');
  assert.doesNotMatch(code, /GRANT[^;]*fn_creer_notification/, 'aucun GRANT de la primitive');
  assert.doesNotMatch(code, /GRANT[^;]*ON (TABLE )?public\.notifications/, 'aucun droit de table');
  assert.doesNotMatch(code, /POLICY/, 'aucune politique touchée');
  assert.ok(sql.includes('B9_ECRITURES_PRIMITIVE_OUVERTE'));
  assert.ok(sql.includes("has_table_privilege('authenticated', 'public.notifications', 'INSERT')"));
  assert.ok(sql.includes("has_column_privilege('authenticated', 'public.notifications', v_colonne, 'INSERT')"));
  // Dump : aucun INSERT de table pour un compte (seul le dump peut le dire hors base).
  assert.match(schema, /\nGRANT SELECT,DELETE,UPDATE ON TABLE "public"\."notifications" TO "authenticated";\n/);
  assert.doesNotMatch(schema, /\nGRANT [^\n]*ON TABLE "public"\."notifications" TO "anon";\n/);
});

test('dépôt du contrat : déclencheur serveur, destinataire lu sur la mission, texte de l’ancien écran', () => {
  const depot = corps(sql, 'dec_notifier_depot_contrat_travail');
  assert.match(code, /CREATE FUNCTION public\.dec_notifier_depot_contrat_travail\(\)\s+RETURNS trigger\s+LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path TO 'public'/);
  assert.match(depot, /SELECT m\.soignant_assigne_id, m\.etablissement_id\s+INTO v_mission\s+FROM public\.missions m\s+WHERE m\.id = NEW\.mission_id;/);
  for (const garde of ['IF NOT FOUND', 'OR v_mission.soignant_assigne_id IS NULL',
    'OR v_mission.etablissement_id IS DISTINCT FROM NEW.etablissement_id',
    'OR v_mission.soignant_assigne_id IS DISTINCT FROM NEW.soignant_id']) {
    assert.ok(depot.includes(garde), `déclencheur : ${garde}`);
  }
  assert.ok(depot.includes(`v_mission.soignant_assigne_id, 'SOIGNANT', '${NOUVEAU_TYPE}',`), 'destinataire : le soignant assigné de la mission');
  assert.doesNotMatch(depot, /fn_creer_notification\(\s*NEW\./, 'jamais un destinataire lu sur la ligne insérée');
  assert.doesNotMatch(depot, /EXCEPTION/, 'aucune exception avalée');
  // Texte et lien repris mot pour mot de l'écran retiré (aucun nouveau wording).
  assert.ok(depot.includes("'Contrat de travail déposé',"));
  assert.ok(depot.includes("'Votre établissement a déposé votre contrat de travail pour cette mission.',"));
  assert.ok(depot.includes("'/soignant/missions/' || NEW.mission_id::text, 'mission', NEW.mission_id"));
  for (const role of ['PUBLIC', 'anon', 'authenticated']) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.dec_notifier_depot_contrat_travail() FROM ${role};`), `REVOKE ${role}`);
  }
  assert.ok(sql.includes('GRANT EXECUTE ON FUNCTION public.dec_notifier_depot_contrat_travail() TO service_role;'));
  // Premier dépôt seulement : la RPC insère au dépôt et met à jour au remplacement.
  assert.match(code, /CREATE TRIGGER trg_notifier_depot_contrat_travail\s+AFTER INSERT ON public\.contrats_travail_missions\s+FOR EACH ROW EXECUTE FUNCTION public\.dec_notifier_depot_contrat_travail\(\);/);
  const rpc = corps(schema, 'fn_uploader_contrat_travail_mission');
  assert.ok(rpc.includes('INSERT INTO public.contrats_travail_missions') && rpc.includes('UPDATE public.contrats_travail_missions'));
  assert.ok(sql.includes("AND t.tgtype = 5") && sql.includes("AND t.tgenabled = 'O'"), 'post-condition : ligne par ligne, INSERT seul, actif');
});

test('relance de facture : administrateur, facture relançable, texte et montant du serveur', () => {
  const relance = corps(sql, 'fn_admin_notifier_relance_facture');
  assert.match(code, /CREATE FUNCTION public\.fn_admin_notifier_relance_facture\(p_facture_id uuid\)\s+RETURNS uuid\s+LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path TO 'public'/);
  assert.match(relance, /BEGIN\s+IF NOT public\.est_admin\(\) THEN\s+RAISE EXCEPTION 'Accès réservé aux administrateurs' USING ERRCODE = '42501';/,
    'première instruction : la garde administrateur');
  assert.ok(relance.includes('JOIN public.etablissements e ON e.id = f.etablissement_id AND e.supprime_le IS NULL'));
  assert.match(relance, /IF NOT FOUND THEN\s+RAISE EXCEPTION 'Facture introuvable' USING ERRCODE = 'P0002';/);
  // Règles de l'écran (src/lib/adminInvoiceAccounting.ts, estFactureRelancable), fermées sur NULL.
  for (const regle of ["v_facture.type_document = 'FACTURE'", "AND v_facture.statut IN ('EMISE', 'EN_RETARD')",
    'AND v_facture.rapprochement_paiement_requis IS FALSE', 'AND v_facture.montant_a_payer > 0',
    'AND (v_facture.date_echeance < v_aujourdhui', "OR (v_facture.date_echeance IS NULL AND v_facture.statut = 'EN_RETARD')),\n    false);"]) {
    assert.ok(relance.includes(regle), `relance : ${regle}`);
  }
  assert.ok(relance.includes("v_aujourdhui date := (pg_catalog.now() AT TIME ZONE 'Europe/Paris')::date;"), 'jour civil de Paris, comme l’écran');
  const ecran = read('src/lib/adminInvoiceAccounting.ts');
  for (const regle of ["if (facture.type_document !== 'FACTURE') return false;",
    'if (facture.rapprochement_paiement_requis === true || facture.montant_a_payer === 0) return false;',
    "if (facture.statut !== 'EMISE' && facture.statut !== 'EN_RETARD') return false;",
    "if (!facture.date_echeance) return facture.statut === 'EN_RETARD';", 'return echeance < aujourdhui;']) {
    assert.ok(ecran.includes(regle), `règle de l’écran déplacée : ${regle}`);
  }
  assert.match(relance, /IF NOT v_relancable THEN\s+RAISE EXCEPTION '[^']+' USING ERRCODE = '22023';/);
  assert.ok(relance.includes("v_facture.etablissement_id, 'ETABLISSEMENT', 'MESSAGE_ADMIN',"), 'destinataire : l’établissement de la facture');
  assert.ok(relance.includes("'/etablissement/facturation', 'facture', p_facture_id"));
  assert.doesNotMatch(relance, /email_envoye/, 'le serveur n’atteste pas un envoi qu’il n’a pas fait');
  // Journal lu par l'écran : mêmes type, ressource et identifiant.
  const page = read('src/pages/admin/AdminImpayees.tsx');
  assert.ok(page.includes(".in('type', ['MESSAGE_ADMIN', 'RAPPEL_FACTURE', 'RELANCE_FACTURE']);"));
  for (const ligne of ['REVOKE ALL ON FUNCTION public.fn_admin_notifier_relance_facture(uuid) FROM PUBLIC;',
    'REVOKE ALL ON FUNCTION public.fn_admin_notifier_relance_facture(uuid) FROM anon;',
    'GRANT EXECUTE ON FUNCTION public.fn_admin_notifier_relance_facture(uuid) TO authenticated;',
    'GRANT EXECUTE ON FUNCTION public.fn_admin_notifier_relance_facture(uuid) TO service_role;']) {
    assert.ok(sql.includes(ligne), ligne);
  }
});

test('empreintes : corps installé = post-condition = suite = banc ; inventaire SECURITY DEFINER', () => {
  for (const [nom, signature, authenticated, categorie] of [
    ['dec_notifier_depot_contrat_travail', 'dec_notifier_depot_contrat_travail()', false, 'SERVICE_ONLY_REVOQUE'],
    ['fn_admin_notifier_relance_facture', 'fn_admin_notifier_relance_facture(uuid)', true, 'ADMIN_EST_ADMIN_VALIDE']]) {
    const empreinte = md5(corps(sql, nom));
    assert.ok(sql.slice(sql.indexOf('$b9_ecritures_apres$')).includes(`('public.${signature}', '${empreinte}', ${authenticated}, true)`),
      `${nom} : post-condition sur l'empreinte du corps installé`);
    assert.ok(suite.includes(`('public.${signature}', '${empreinte}', ${authenticated}, '${categorie}')`), `${nom} : même empreinte dans la suite`);
    assert.ok(banc.includes(`nom: '${nom}', avant: null, apres: '${empreinte}'`), `${nom} : même empreinte dans le banc`);
    assert.ok(sql.includes(`('${signature}', '${categorie}',`), `${nom} : inventaire`);
  }
  assert.ok(suite.includes(`'${NOTIF_LIVE}', false, NULL)`), 'suite : corps LIVE de fn_creer_notification');
});

test('clients : aucune insertion dans notifications ; écritures restantes en liste fermée', () => {
  const fichiers = [];
  const parcourir = dossier => {
    for (const nom of readdirSync(join(RACINE, dossier))) {
      const chemin = join(dossier, nom);
      if (nom === 'node_modules' || nom.startsWith('.')) continue;
      if (statSync(join(RACINE, chemin)).isDirectory()) parcourir(chemin);
      else if (/\.(tsx?|jsx?|mjs|swift)$/.test(nom) && !/\.test\.[a-z]+$/.test(nom)) fichiers.push(chemin);
    }
  };
  for (const dossier of ['src', 'ios-native/Packages']) parcourir(dossier);

  // Web : verbe qui suit chaque `.from('notifications')` (les chaînes s'écrivent aussi sur plusieurs lignes).
  const acces = /\.from\(\s*['"]notifications['"](?:\s+as\s+\w+)?\s*\)\s*\.\s*(\w+)\s*\(/g;
  const ecritures = [];
  for (const f of fichiers.filter(f => f.startsWith('src/'))) {
    for (const m of read(f).matchAll(acces)) if (m[1] !== 'select') ecritures.push(`${f} ${m[1]}`);
  }
  // Marquer lue (droit du destinataire, borné par pol_notif_update et deux déclencheurs) ; supprimer les lues
  // (pol_notif_delete : administrateur seulement). Toute autre écriture directe est un retour en arrière.
  assert.deepEqual(ecritures.sort(), [
    'src/components/dashboard/NotificationsRecentes.tsx update',
    'src/hooks/useFluxNotifications.ts update',
    'src/pages/PageNotifications.tsx delete',
    'src/pages/PageNotifications.tsx update',
  ], 'écriture directe dans notifications ajoutée ou déplacée');
  // Toute référence à la table côté web passe par la forme contrôlée ci-dessus (pas de nom de table détourné).
  for (const f of fichiers.filter(f => f.startsWith('src/'))) {
    const texte = read(f);
    assert.equal([...texte.matchAll(/\.from\(\s*['"]notifications['"]/g)].length, [...texte.matchAll(acces)].length,
      `${f} : accès à notifications sous une forme que la garde ne lit pas`);
  }

  // Natif : une seule passerelle sur la table, lecture et marquage, ni insertion ni suppression.
  const swift = fichiers.filter(f => f.endsWith('.swift') && /"notifications"/.test(read(f)) && /\.from\(/.test(read(f)));
  assert.deepEqual(swift, ['ios-native/Packages/JoleneSupabase/Sources/JoleneSupabase/Notifications/SupabaseNotificationsGateway.swift']);
  assert.doesNotMatch(read(swift[0]), /\.(insert|upsert|delete)\(/);

  // Aucun appel client de la primitive (même lecture que la garde de #1206, tests/node/notifications-classement-b9.node.mjs).
  assert.deepEqual(fichiers.filter(f => /\.rpc\(\s*['"]fn_creer_notification['"]|"fn_creer_notification"\s*,/.test(read(f))), []);

  const depot = read('src/components/BlocContratTravailMission.tsx');
  assert.doesNotMatch(depot, /notifications'\)|CONTRAT_GENERE/, 'dépôt : plus d’écriture ni de type fantôme');
  assert.ok(depot.includes("supabase.rpc('fn_uploader_contrat_travail_mission', {"));
  assert.ok(depot.includes('etatEmail = getEmailDeliveryStatus(emailData, emailErr);'), 'échec de l’email lu, plus avalé');
  assert.ok(depot.includes("if (etatEmail === 'failed') {"));
  const page = read('src/pages/admin/AdminImpayees.tsx');
  assert.ok(page.includes("await supabase.rpc('fn_admin_notifier_relance_facture', {\n        p_facture_id: facture.id,\n      });"));
  assert.match(page, /if \(notificationError\) \{\s+console\.error\('journalisation relance facture error', notificationError\);\s+return 'partial';/);
  assert.match(page, /if \(deliveryStatus !== 'sent'\) return deliveryStatus;\s+\/\/[^\n]*\n(\s+\/\/[^\n]*\n)*\s+const \{ error: notificationError \} = await supabase\.rpc\(/,
    'l’email d’abord : aucune relance journalisée sans envoi');
  assert.match(read('src/integrations/supabase/types.ts'),
    /fn_admin_notifier_relance_facture: \{\s+Args: \{ p_facture_id: string \}\s+Returns: string\s+\}/);
});

test('suite SQL, banc et câblage CI', () => {
  assert.match(suite, /^(--[^\n]*\n)+BEGIN;\n/);
  assert.match(suite, /\nROLLBACK;\n$/);
  assert.doesNotMatch(suite, /^\s*COMMIT\s*;/im);
  assert.ok(suite.includes('SET LOCAL row_security = on;'), 'politiques appliquées comme pour un client');
  for (const garde of ['00', 'A1', 'A2', 'A3', 'A4', 'A5', 'B1', 'B2', 'B3', 'B5', 'B6', 'B7', 'C0', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6',
    'D1', 'D2', 'D3', 'D4', 'D5']) {
    assert.ok(suite.includes(`'B9_ECRITURES ${garde} : `), `suite : garde ${garde}`);
  }
  const run = workflow.split('name: Exécuter les migrations ajoutées et les régressions SQL sans persister')[1];
  assert.match(run, /^\s+tests\/security\/notifications-ecritures-serveur-b9\.test\.sql$/m, 'suite dans SQL_TESTS');
  assert.ok(workflow.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE notifications_ecritures_b9_banc'"));
  assert.ok(workflow.includes('PGDATABASE=notifications_ecritures_b9_banc node --test tests/postgres/notifications-ecritures-serveur-b9.pg17.mjs'));
  assert.ok(workflow.includes('node --test tests/node/notifications-ecritures-serveur-b9.node.mjs'));
  const epingle = /DUMP_AVANT_B9_ECRITURES_NOTIFICATIONS = Object\.freeze\(\{\s+commit: '([0-9a-f]{40})'/.exec(read('tests/postgres/schema-avant-migration.mjs'))?.[1];
  const recuperation = workflow.indexOf(`git fetch --no-tags --depth=1 origin ${epingle}`);
  assert.ok(epingle && recuperation > 0 && recuperation < workflow.indexOf('PGDATABASE=notifications_ecritures_b9_banc'), 'commit épinglé récupéré avant le banc');
  assert.ok(banc.includes('racineAvant(DUMP_AVANT_B9_ECRITURES_NOTIFICATIONS)'));
  assert.ok(banc.includes(`export const MIGRATION = 'supabase/migrations/${MIGRATION}';`));
  assert.ok(banc.includes("export const SUITE = 'tests/security/notifications-ecritures-serveur-b9.test.sql';"));
  assert.ok(banc.includes("export const BASE_CI = 'notifications_ecritures_b9_banc';"));
});

test('recette dans l’interface : le serveur simulé rend ce que la migration écrit', () => {
  const fichier = 'e2e/recette-complete-b9-notifications-ecritures.spec.ts';
  const recette = read(fichier);
  assert.match(read('e2e/playwright.recette-complete.config.ts'), /testMatch: '\*\*\/recette-complete-\*\.spec\.ts'/, 'scénario ramassé par la recette complète');
  assert.ok(read('.github/workflows/playwright-e2e.yml').includes('--config=e2e/playwright.recette-complete.config.ts'));
  // Dépôt : type, titre, corps et lien du déclencheur, repris mot pour mot par la simulation.
  for (const texte of [`'${NOUVEAU_TYPE}'`, "'Contrat de travail déposé'",
    "'Votre établissement a déposé votre contrat de travail pour cette mission.'", '/soignant/missions/']) {
    assert.ok(code.includes(texte), `migration : ${texte}`);
    assert.ok(recette.includes(texte), `recette : ${texte}`);
  }
  // Relance : type, titre, corps et lien de la RPC.
  for (const texte of ["'MESSAGE_ADMIN'", 'Relance facture ', 'Rappel : facture ', ', en retard de ', ' jour(s).', "'/etablissement/facturation'"]) {
    assert.ok(code.includes(texte), `migration : ${texte}`);
    assert.ok(recette.includes(texte), `recette : ${texte}`);
  }
  assert.ok(recette.includes("fn_admin_notifier_relance_facture"), 'la relance passe par la RPC');
  assert.match(recette, /rpc\\\/fn_creer_notification/, 'la primitive et la table restent interdites au client simulé');
  assert.doesNotMatch(recette, /test\.(skip|only|fixme)\(/);
});
