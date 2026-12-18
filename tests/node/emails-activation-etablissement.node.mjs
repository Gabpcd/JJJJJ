// E-mails de l'activation d'un établissement (validés par la fondatrice le 18/12/2026) : contrôles sans base.
//
// Textes exacts des quatre e-mails (bienvenue, établissement vérifié, dossier à compléter, J1 option A), aucune
// promesse de délai ni règle de droit ; SERIE_ETAB_J0 retiré (modèle, types, cron) ; types de décision réservés au
// service et rendus côté serveur (nom et statut relus, destinataire vérifié) ; déclencheurs de la migration
// 20261222090000 (condition de publication, refus désactivable seul, charge réduite à l'identifiant) ; contrainte et
// retour arrière ; banc branché. L'exécution SQL est prouvée par tests/postgres/emails-activation-etablissement.pg17.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const modeles = await import(pathToFileURL(join(RACINE, 'supabase/functions/send-email/activation-etablissement.ts')).href);

const SEND = lire('supabase/functions/send-email/index.ts');
const CRON = lire('supabase/functions/email-cron/index.ts');
const MIGRATION = lire('supabase/migrations/20261222090000_emails_activation_etablissement.sql');
const RETOUR = lire('db/emails-activation-etablissement/retour-arriere.sql');

const BRIQUES = {
  appUrl: 'https://app.example',
  bouton: (texte, url) => `[BOUTON ${texte} | ${url}]`,
  encadre: contenu => `[ENCADRE ${contenu}]`,
};
/** Texte lu par le destinataire : balises retirées, espaces réduits. */
const texte = html => html.replace(/<br\/>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const NOM = 'EHPAD Les Tilleuls';

const ATTENDUS = {
  bienvenue: {
    modele: () => modeles.modeleBienvenueEtablissement(NOM, BRIQUES, true),
    subject: 'Bienvenue sur Jolene',
    texte: 'Bienvenue EHPAD Les Tilleuls ! Votre compte est créé. Pour publier votre première mission, trois étapes : '
      + '[ENCADRE 1. Signer le contrat de service Jolene. 2. Faire vérifier votre établissement (FINESS) et la personne qui '
      + 'le représente (pièce d’identité, habilitation). 3. Attendre la validation du dossier par l’équipe Jolene. ] '
      + 'Vous pouvez déjà préparer votre mission : elle reste en brouillon jusqu’à la fin de l’activation. '
      + '[BOUTON Terminer mon activation → | https://app.example/etablissement/activer]',
  },
  verifie: {
    modele: () => modeles.modeleEtablissementVerifie(NOM, BRIQUES),
    subject: 'Votre établissement est vérifié sur Jolene',
    texte: 'Bonjour, L’équipe Jolene a validé le dossier de EHPAD Les Tilleuls. Vous pouvez maintenant publier vos missions. '
      + 'Si vous aviez préparé une mission pendant l’activation, vous la retrouverez sur la page de création. '
      + '[BOUTON Publier une mission → | https://app.example/etablissement/missions/creer] '
      + 'Une question ? Répondez à cet e-mail ou écrivez à support@jolene.app.',
  },
  refus: {
    modele: () => modeles.modeleDossierACompleter(NOM, BRIQUES),
    subject: 'Votre dossier Jolene doit être complété',
    texte: 'Bonjour, L’équipe Jolene n’a pas pu valider le dossier de EHPAD Les Tilleuls. Le motif et la marche à suivre '
      + 'sont indiqués sur votre page d’activation. [BOUTON Voir mon dossier → | https://app.example/etablissement/activer] '
      + 'Une question ? Répondez à cet e-mail ou écrivez à support@jolene.app.',
  },
  j1: {
    modele: () => modeles.modeleSerieEtabJ1(BRIQUES),
    subject: 'Conseils pour attirer les meilleurs soignants',
    texte: 'Publier une mission attractive Pour maximiser vos chances de recevoir des candidatures de qualité rapidement : '
      + '[ENCADRE 1. Description précise — Service, équipe, matériel, contexte. Plus vous êtes clair, plus vos candidatures '
      + 'sont pertinentes. 2. Taux horaire compétitif — Comparez avec votre convention collective (FHP, FEHAP, CCU, FPH...) '
      + 'et le marché local. 3. Majorations de nuit, de dimanche et de jour férié — Renseignez celles de votre convention '
      + 'collective dans les paramètres de votre établissement. Jolene applique en plus des seuils minimums dans '
      + 'l’application. ] Les missions urgentes (cochez la case lors de la création) bénéficient d\'alertes push et SMS '
      + 'auprès des soignants disponibles dans le rayon. [BOUTON Publier ma première mission → | '
      + 'https://app.example/etablissement/missions/creer] 📖 Article complet : Publier ma première mission',
  },
};

test('textes validés, exacts', () => {
  for (const [nom, a] of Object.entries(ATTENDUS)) {
    const m = a.modele();
    assert.equal(m.subject, a.subject, `${nom} : objet`);
    assert.equal(texte(m.contenu), a.texte, `${nom} : corps`);
  }
  assert.equal(texte(modeles.modeleBienvenueEtablissement('', BRIQUES).contenu).slice(0, 12), 'Bienvenue ! ', 'bienvenue sans nom');
  // Sans parcours d'inscription établi par le serveur : la phrase du brouillon disparaît, le reste est inchangé.
  const phrase = 'Vous pouvez déjà préparer votre mission : elle reste en brouillon jusqu’à la fin de l’activation. ';
  assert.equal(texte(modeles.modeleBienvenueEtablissement(NOM, BRIQUES).contenu), ATTENDUS.bienvenue.texte.replace(phrase, ''),
    'bienvenue sans brouillon possible');
  assert.equal(texte(modeles.modeleBienvenueEtablissement(NOM, BRIQUES, false).contenu).includes('brouillon'), false);
});

test('bienvenue : brouillon possible établi par le serveur (ligne parcours_inscription ETABLISSEMENT)', async () => {
  const lectures = [];
  const client = (lignes, erreur = null) => ({
    from: table => {
      const filtres = [];
      const q = {
        select: () => q,
        eq: (c, v) => { filtres.push([c, v]); return q; },
        limit: () => { lectures.push([table, filtres]); return Promise.resolve(erreur ? { data: null, error: erreur }
          : { data: lignes.filter(l => filtres.every(([c, v]) => l[c] === v)), error: null }); },
      };
      return q;
    },
  });
  const U = '7e540000-0000-4000-8000-000000000001';
  const f = modeles.brouillonMissionPossible;
  assert.equal(await f(client([{ user_id: U, type_compte: 'ETABLISSEMENT' }]), U), true);
  assert.deepEqual(lectures.at(-1), ['parcours_inscription', [['user_id', U], ['type_compte', 'ETABLISSEMENT']]]);
  assert.equal(await f(client([{ user_id: U, type_compte: 'SOIGNANT' }]), U), false, 'parcours soignant');
  assert.equal(await f(client([]), U), false, 'aucune ligne (inscription sans parcours)');
  assert.equal(await f(client([], { message: 'panne' }), U), false, 'lecture en échec');
  assert.equal(await f(client([{ user_id: 'x', type_compte: 'ETABLISSEMENT' }]), 'x'), false, 'identifiant invalide');
  // send-email écrase toute valeur de l'appelant avec la lecture serveur, avant le rendu.
  assert.ok(SEND.includes("brouillon_mission_serveur: await brouillonMissionPossible(supabaseService, destinataire_id),"));
  assert.ok(SEND.includes("data.brouillon_mission_serveur === 'true');"));
});

test('aucune promesse de délai, aucune règle de droit, aucun chiffre de majoration, aucun motif', () => {
  const corps = Object.values(ATTENDUS).map(a => a.modele()).map(m => `${m.subject} ${m.contenu}`).join('\n');
  for (const interdit of [/en quelques heures/i, /légaux/i, /légal/i, /\+\s?\d+\s?%/, /21h/, /\bloi\b|article L\d/i, /motif_rejet/]) {
    assert.doesNotMatch(corps, interdit, String(interdit));
  }
  assert.doesNotMatch(SEND, /en quelques heures|majoration légaux/i, 'send-email : plus aucune occurrence');
});

test('send-email : modèles branchés, nom lu dans nom_etablissement, SERIE_ETAB_J0 retiré', () => {
  assert.ok(SEND.includes("const modele = modeleBienvenueEtablissement(data.nom_etablissement || '', BRIQUES,"));
  assert.ok(SEND.includes("const modele = modeleEtablissementVerifie(data.nom_etablissement || 'votre établissement', BRIQUES);"));
  assert.ok(SEND.includes("const modele = modeleDossierACompleter(data.nom_etablissement || 'votre établissement', BRIQUES);"));
  assert.ok(SEND.includes("case 'SERIE_ETAB_J1': {\n      const modele = modeleSerieEtabJ1(BRIQUES);"));
  assert.doesNotMatch(SEND, /SERIE_ETAB_J0|data\.nom \|\|/);
  const allowed = SEND.slice(SEND.indexOf('const ALLOWED_TYPES'), SEND.indexOf(']);', SEND.indexOf('const ALLOWED_TYPES')));
  assert.ok(allowed.includes("'ETABLISSEMENT_VERIFIE', 'ETABLISSEMENT_DOSSIER_A_COMPLETER'"));
  for (const liste of ['TYPES_OUVERTS_AUX_CLIENTS', 'TYPES_OUVERTS_ADMIN']) {
    const i = SEND.indexOf(`const ${liste}`);
    assert.doesNotMatch(SEND.slice(i, SEND.indexOf(']);', i)), /ETABLISSEMENT_VERIFIE|DOSSIER_A_COMPLETER/, `${liste} : service seulement`);
  }
  // Pas de type d'événement : la préférence e-mail globale (canal_email) s'applique ; pas d'envoi forcé.
  const map = SEND.slice(SEND.indexOf('const TYPE_TO_EVENT'), SEND.indexOf('};', SEND.indexOf('const TYPE_TO_EVENT')));
  assert.doesNotMatch(map, /ETABLISSEMENT_VERIFIE|DOSSIER_A_COMPLETER/);
  const toujours = SEND.slice(SEND.indexOf('const ALWAYS_SEND_TRANSACTIONAL_TYPES'), SEND.indexOf(']);', SEND.indexOf('const ALWAYS_SEND_TRANSACTIONAL_TYPES')));
  assert.doesNotMatch(toujours, /ETABLISSEMENT_VERIFIE|DOSSIER_A_COMPLETER/);
  // Rendu serveur avant le contrôle des comptes de test, des préférences et de l'adresse.
  const i = SEND.indexOf('if (TYPES_DECISION_ETABLISSEMENT.has(type)) {');
  assert.ok(i > 0 && i < SEND.indexOf('resolveOperationalTestAccount(\n') && i < SEND.indexOf('const TYPE_TO_EVENT'));
  assert.ok(SEND.slice(i, i + 900).includes('templateData = decision.data;'));
});

test('email-cron : J0 établissement écarté explicitement, jamais envoyé', () => {
  const i = CRON.indexOf("if (envoi.serie !== 'SOIGNANT_ONBOARDING' && envoi.etape === 'J0') {");
  assert.ok(i > 0 && i < CRON.indexOf('const emailType = `SERIE_${audience}_${envoi.etape}`;'));
  assert.ok(CRON.slice(i, i + 700).includes("statut: 'SKIPPED', skip_raison: 'J0_ETABLISSEMENT_RETIRE'"));
});

/** Client PostgREST simulé : `etablissements` et `membres_etablissement`. */
function client({ statut = 'VERIFIE', membre = true, supprime = null } = {}) {
  const requete = table => {
    const filtres = {};
    const q = {
      select: () => q, in: () => q, limit: () => q,
      eq: (c, v) => { filtres[c] = v; return q; },
      maybeSingle: async () => ({ data: table === 'etablissements'
        ? { id: filtres.id, nom: '  Résidence <Les Pins>  ', statut_verification: statut, supprime_le: supprime } : null, error: null }),
      then: (ok, ko) => Promise.resolve({ data: membre ? [{ user_id: filtres.user_id }] : [], error: null }).then(ok, ko),
    };
    return q;
  };
  return { from: requete };
}
const ETAB = '7e510000-0000-4000-8000-0000000000e1';
const MEMBRE = '7e510000-0000-4000-8000-0000000000e2';

test('rendu serveur des décisions : nom relu, statut et destinataire vérifiés, charge de l’appelant ignorée', async () => {
  const f = modeles.donneesDecisionEtablissement;
  assert.deepEqual(await f(client(), { type: 'ETABLISSEMENT_VERIFIE', destinataire: ETAB,
    data: { etablissement_id: ETAB, nom_etablissement: 'Nom forgé' } }),
  { ok: true, data: { etablissement_id: ETAB, nom_etablissement: 'Résidence <Les Pins>' } });
  assert.equal((await f(client({ statut: 'REJETE' }), { type: 'ETABLISSEMENT_DOSSIER_A_COMPLETER', destinataire: MEMBRE,
    data: { etablissement_id: ETAB } })).ok, true, 'membre responsable');
  const refus = async (c, ctx, code, status) => {
    const r = await f(c, ctx);
    assert.equal(r.ok, false);
    assert.equal(r.code, code);
    assert.equal(r.status, status);
  };
  await refus(client({ statut: 'REJETE' }), { type: 'ETABLISSEMENT_VERIFIE', destinataire: ETAB, data: { etablissement_id: ETAB } },
    'ENVOI_NON_JUSTIFIE', 409);
  await refus(client({ statut: 'VERIFIE' }), { type: 'ETABLISSEMENT_DOSSIER_A_COMPLETER', destinataire: ETAB, data: { etablissement_id: ETAB } },
    'ENVOI_NON_JUSTIFIE', 409);
  await refus(client({ supprime: '2026-12-01' }), { type: 'ETABLISSEMENT_VERIFIE', destinataire: ETAB, data: { etablissement_id: ETAB } },
    'ENVOI_NON_JUSTIFIE', 409);
  await refus(client({ membre: false }), { type: 'ETABLISSEMENT_VERIFIE', destinataire: MEMBRE, data: { etablissement_id: ETAB } },
    'DESTINATAIRE_NON_AUTORISE', 403);
  await refus(client(), { type: 'ETABLISSEMENT_VERIFIE', destinataire: ETAB, data: { etablissement_id: 'pas-un-uuid' } },
    'DONNEES_INVALIDES', 400);
});

test('migration : « vérifié » sous condition de publication, refus à part, charge réduite, contrainte', () => {
  const verifie = MIGRATION.slice(MIGRATION.indexOf('CREATE OR REPLACE FUNCTION private.fn_trg_email_etablissement_verifie()'));
  assert.ok(verifie.includes("    IF private.fn_etablissement_peut_publier(NEW.id) THEN\n      PERFORM private.fn_envoyer_email_activation_etablissement('ETABLISSEMENT_VERIFIE', NEW.id);"));
  assert.match(MIGRATION, /CREATE TRIGGER trg_zzz_email_etablissement_verifie\n  AFTER UPDATE OF statut_verification ON public\.etablissements\n  FOR EACH ROW\n  WHEN \(OLD\.statut_verification IS DISTINCT FROM NEW\.statut_verification\n        AND NEW\.statut_verification = 'VERIFIE'\)/);
  // Déclencheur du refus : pas dans cette migration ; son instruction exacte est dans le LISEZMOI.
  assert.match(lire('db/emails-activation-etablissement/LISEZMOI.md'), /CREATE TRIGGER trg_zzz_email_dossier_etablissement_a_completer\n  AFTER UPDATE OF statut_verification ON public\.etablissements\n  FOR EACH ROW\n  WHEN \(OLD\.statut_verification IS DISTINCT FROM NEW\.statut_verification\n        AND NEW\.statut_verification = 'REJETE'\)\n  EXECUTE FUNCTION private\.fn_trg_email_dossier_etablissement_a_completer\(\);/);
  assert.ok(MIGRATION.includes("'data', pg_catalog.jsonb_build_object('etablissement_id', p_etablissement_id)"), 'identifiant seul');
  assert.doesNotMatch(MIGRATION.slice(MIGRATION.indexOf('-- ── 2.')), /NEW\.nom|motif_rejet|NEW\.siret/);
  assert.ok(MIGRATION.includes("AND me.role IN ('PROPRIETAIRE', 'ADMIN_GROUPE') AND me.user_id IS NOT NULL"));
  assert.ok(MIGRATION.includes("v_token := public.fn_lire_secret_cron();"));
  assert.ok(MIGRATION.includes("WHERE ds.name = 'supabase_url'"));
  assert.equal(MIGRATION.split('net.http_post(').length - 1, 1, 'un seul point d’envoi');
  const check = MIGRATION.slice(MIGRATION.indexOf('ADD CONSTRAINT emails_envoyes_type_check'));
  assert.ok(check.includes("'ETABLISSEMENT_VERIFIE', 'ETABLISSEMENT_DOSSIER_A_COMPLETER'"));
  assert.doesNotMatch(check.slice(0, check.indexOf(';')), /SERIE_ETAB_J0/);
  // Chaque type admis par send-email peut être journalisé.
  const allowed = SEND.slice(SEND.indexOf('const ALLOWED_TYPES'), SEND.indexOf(']);', SEND.indexOf('const ALLOWED_TYPES')));
  const admis = new Set([...check.slice(0, check.indexOf(';')).matchAll(/'([A-Z0-9_]+)'/g)].map(m => m[1]));
  for (const t of ['BIENVENUE_ETABLISSEMENT', 'ETABLISSEMENT_VERIFIE', 'ETABLISSEMENT_DOSSIER_A_COMPLETER', 'SERIE_ETAB_J1', 'SERIE_ETAB_J3', 'SERIE_ETAB_J7']) {
    assert.ok(allowed.includes(`'${t}'`) && admis.has(t), t);
  }
  for (const nom of ['fn_envoyer_email_activation_etablissement(text, uuid)', 'fn_trg_email_etablissement_verifie()',
    'fn_trg_email_dossier_etablissement_a_completer()']) {
    assert.ok(MIGRATION.includes(`REVOKE ALL ON FUNCTION private.${nom} FROM PUBLIC, anon, authenticated;`), nom);
    assert.ok(MIGRATION.includes(`GRANT EXECUTE ON FUNCTION private.${nom} TO service_role;`), nom);
  }
  assert.doesNotMatch(MIGRATION, /\b(DROP TABLE|TRUNCATE|DELETE FROM|DROP COLUMN|DROP FUNCTION)\b/i);
});

test('retour arrière, déclencheur du refus non créé, banc branché', () => {
  for (const ligne of ['DROP TRIGGER IF EXISTS trg_zzz_email_etablissement_verifie ON public.etablissements;',
    'DROP TRIGGER IF EXISTS trg_zzz_email_dossier_etablissement_a_completer ON public.etablissements;',
    'DROP FUNCTION IF EXISTS private.fn_envoyer_email_activation_etablissement(text, uuid);',
    "'SERIE_ETAB_J0'", ']::text[])) NOT VALID;']) {
    assert.ok(RETOUR.includes(ligne), ligne);
  }
  const code = MIGRATION.replace(/^--.*$/gm, '');
  assert.doesNotMatch(code, /CREATE TRIGGER trg_zzz_email_dossier_etablissement_a_completer/, 'refus : déclencheur non créé');
  assert.doesNotMatch(code, /(ENABLE|DISABLE) TRIGGER/, 'ni activation ni désactivation (ENABLE TRIGGER USER le réactiverait)');
  assert.ok(MIGRATION.includes('CREATE OR REPLACE FUNCTION private.fn_trg_email_dossier_etablissement_a_completer()'),
    'refus : la fonction reste');
  assert.ok(MIGRATION.includes("  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t\n              WHERE t.tgrelid = 'public.etablissements'::regclass\n                AND t.tgname = 'trg_zzz_email_dossier_etablissement_a_completer') THEN"),
    'post-condition : absence du déclencheur du refus');
  assert.ok(MIGRATION.includes("OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'"), 'post-condition : propriétaire');
  const lisez = lire('db/emails-activation-etablissement/LISEZMOI.md');
  for (const mot of ['ENABLE TRIGGER USER', 'ADRESSE_MEMBRE_INTROUVABLE',
    'ne reçoit pas l’e-mail plus tard']) assert.ok(lisez.includes(mot), mot);
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.ok(ci.includes('node --test tests/node/emails-activation-etablissement.node.mjs'));
  assert.ok(ci.includes('PGDATABASE=emails_activation_banc node --test tests/postgres/emails-activation-etablissement.pg17.mjs'));
});
