// Lots A et B de docs/MIGRATION_CLES_API_SUPABASE.md : le helper des clés du
// runtime Edge (`_shared/cles-supabase.ts`), le contrôle d'appel de service
// (`_shared/appel-service.ts`) et les gardes qui empêchent d'y déroger.
//
// Tout est exécuté sur le code de production transpilé ; aucune clé réelle,
// aucun réseau. Les valeurs ci-dessous sont des chaînes de banc.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { chargerAppelService, chargerClesSupabase } from '../helpers/cles-supabase-modules.mjs';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FONCTIONS = join(RACINE, 'supabase/functions');
const lire = (chemin) => readFileSync(join(RACINE, chemin), 'utf8');
// Les modules de production tournent dans un bac à sable : leurs objets ont un
// autre prototype que ceux du test. La copie structurée ramène la comparaison
// stricte à la seule valeur.
const egal = (actuel, attendu, message) => assert.deepEqual(structuredClone(actuel), attendu, message);

const b64 = (objet) => Buffer.from(JSON.stringify(objet)).toString('base64url');
/** Jeton de banc à trois segments ; la signature n'est jamais vérifiée ici. */
const jeton = (charge) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(charge)}.signature-de-banc`;

const SECRETE = 'sb_secret_banc_default';
const SECRETE_AUTRE = 'sb_secret_banc_autre_nom';
const SECRETE_VAULT = 'sb_secret_banc_vault';
const PUBLIQUE = 'sb_publishable_banc_default';
const ORIGINE_SERVICE = jeton({ role: 'service_role', iss: 'supabase' });
const ORIGINE_ANON = jeton({ role: 'anon', iss: 'supabase' });
const UTILISATEUR = jeton({ sub: '00000000-0000-4000-8000-000000000001', role: 'authenticated' });
const AUTOMATISATION = 'secret-automatisation-des-crons-de-banc';

const requete = (enTetes = {}) => new Request('https://banc.invalid/functions/v1/cible', { method: 'POST', headers: enTetes });

/** Vault simulé : compte les lectures et ne connaît que les deux RPC du projet. */
function vault({ cle = '', automatisation = AUTOMATISATION, panne = false } = {}) {
  const lectures = [];
  const client = {
    rpc: async (nom) => {
      lectures.push(nom);
      if (panne) throw new Error('Vault indisponible (banc)');
      if (nom === 'fn_lire_secret_cron') return { data: cle || null, error: null };
      if (nom === 'fn_lire_secret_cron_automations') return { data: automatisation, error: null };
      throw new Error(`RPC inattendue ${nom}`);
    },
  };
  return { lectures, client, createClient: () => client };
}

// ── Lot A : lecture des clés ────────────────────────────────────────────────

test('cleSecrete et clePublique : dictionnaire « default » d\'abord, variable d\'origine en repli', () => {
  const complet = chargerClesSupabase({
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRETE, service_role_key: SECRETE_AUTRE }),
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLIQUE }),
    SUPABASE_SERVICE_ROLE_KEY: ORIGINE_SERVICE, SUPABASE_ANON_KEY: ORIGINE_ANON,
  });
  assert.equal(complet.cleSecrete(), SECRETE);
  assert.equal(complet.clePublique(), PUBLIQUE);

  const origineSeule = chargerClesSupabase({ SUPABASE_SERVICE_ROLE_KEY: ORIGINE_SERVICE, SUPABASE_ANON_KEY: ORIGINE_ANON });
  assert.equal(origineSeule.cleSecrete(), ORIGINE_SERVICE);
  assert.equal(origineSeule.clePublique(), ORIGINE_ANON);

  // Dictionnaire présent mais sans nom « default » : jamais une autre clé au hasard.
  const sansDefaut = chargerClesSupabase({
    SUPABASE_SECRET_KEYS: JSON.stringify({ service_role_key: SECRETE_AUTRE }), SUPABASE_SERVICE_ROLE_KEY: ORIGINE_SERVICE,
  });
  assert.equal(sansDefaut.cleSecrete(), ORIGINE_SERVICE);

  const vide = chargerClesSupabase({});
  assert.equal(vide.cleSecrete(), '');
  assert.equal(vide.clePublique(), '');
  egal(vide.enTetesAppelService({ 'Content-Type': 'application/json' }), { 'Content-Type': 'application/json' });
});

test('les deux cas de la sonde donnent un helper qui fonctionne', () => {
  // Cas relevé le 10/12/2026 : la variable d'origine porte déjà la clé secrète « default ».
  const constate = chargerClesSupabase({
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRETE }), SUPABASE_SERVICE_ROLE_KEY: SECRETE,
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLIQUE }), SUPABASE_ANON_KEY: PUBLIQUE,
  });
  assert.equal(constate.cleSecrete(), SECRETE);
  egal(constate.clesSecretesConnues(), [SECRETE]);
  // Cas inverse : la variable d'origine porte encore le jeton d'origine.
  const inverse = chargerClesSupabase({
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRETE }), SUPABASE_SERVICE_ROLE_KEY: ORIGINE_SERVICE,
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLIQUE }), SUPABASE_ANON_KEY: ORIGINE_ANON,
  });
  assert.equal(inverse.cleSecrete(), SECRETE);
  assert.equal(inverse.clePublique(), PUBLIQUE);
  egal(inverse.clesSecretesConnues(), [SECRETE, ORIGINE_SERVICE]);
});

test('dictionnaire invalide : échec fermé, le contenu brut n\'est jamais pris pour une clé', () => {
  for (const brut of ['{', 'sb_secret_brut', '["sb_secret_dans_un_tableau"]', '"sb_secret_chaine"', 'null', '42',
    JSON.stringify({ default: 42 }), JSON.stringify({ default: '   ' })]) {
    const m = chargerClesSupabase({ SUPABASE_SECRET_KEYS: brut, SUPABASE_PUBLISHABLE_KEYS: brut,
      SUPABASE_SERVICE_ROLE_KEY: ORIGINE_SERVICE, SUPABASE_ANON_KEY: ORIGINE_ANON });
    assert.equal(m.cleSecrete(), ORIGINE_SERVICE, brut);
    assert.equal(m.clePublique(), ORIGINE_ANON, brut);
    egal(m.clesSecretesConnues(), [ORIGINE_SERVICE], brut);
  }
  const espaces = chargerClesSupabase({ SUPABASE_SECRET_KEYS: JSON.stringify({ default: `  ${SECRETE}\n` }) });
  assert.equal(espaces.cleSecrete(), SECRETE);
});

test('levier JOLENE_CLES_LEGACY=1 : lecture renvoyée aux variables d\'origine, rien de retiré à ce qui est accepté', () => {
  const env = {
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRETE, service_role_key: SECRETE_AUTRE }),
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLIQUE }),
    SUPABASE_SERVICE_ROLE_KEY: ORIGINE_SERVICE, SUPABASE_ANON_KEY: ORIGINE_ANON,
  };
  const actif = chargerClesSupabase({ ...env, JOLENE_CLES_LEGACY: '1' });
  assert.equal(actif.levierLegacyActif(), true);
  assert.equal(actif.cleSecrete(), ORIGINE_SERVICE);
  assert.equal(actif.clePublique(), ORIGINE_ANON);
  egal(actif.clesSecretesConnues(), [SECRETE, SECRETE_AUTRE, ORIGINE_SERVICE]);
  assert.equal(actif.enTetesAppelService().apikey, ORIGINE_SERVICE);
  // Seule la valeur exacte « 1 » pose le levier.
  for (const valeur of ['0', 'true', 'oui', '', ' 2 ']) {
    assert.equal(chargerClesSupabase({ ...env, JOLENE_CLES_LEGACY: valeur }).cleSecrete(), SECRETE, valeur);
  }
  // L'environnement est relu à chaque appel : poser le secret suffit, sans redéploiement.
  const mutable = { ...env };
  const m = chargerClesSupabase(mutable);
  assert.equal(m.cleSecrete(), SECRETE);
  mutable.JOLENE_CLES_LEGACY = '1';
  assert.equal(m.cleSecrete(), ORIGINE_SERVICE);
});

test('clesSecretesConnues : tous les noms du dictionnaire et les variables historiques, jamais une clé publique', () => {
  const m = chargerClesSupabase({
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRETE, service_role_key: SECRETE_AUTRE, piege: PUBLIQUE }),
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLIQUE }),
    SUPABASE_SERVICE_ROLE_KEY: SECRETE, SUPABASE_ANON_KEY: PUBLIQUE,
    SUPABASE_SECRET_KEY: 'sb_secret_banc_manuelle', SB_SECRET_KEY: ORIGINE_SERVICE, SB_PUBLISHABLE_KEY: PUBLIQUE,
  });
  egal(m.clesSecretesConnues(), [SECRETE, SECRETE_AUTRE, 'sb_secret_banc_manuelle', ORIGINE_SERVICE]);
  // Variable d'origine mal renseignée avec le jeton public : elle ne devient pas un secret.
  const malRenseigne = chargerClesSupabase({ SUPABASE_SERVICE_ROLE_KEY: ORIGINE_ANON, SB_SECRET_KEY: PUBLIQUE });
  egal(malRenseigne.clesSecretesConnues(), []);
});

test('estClePublique : préfixe, clé connue du runtime, jeton d\'origine au rôle anon', () => {
  const m = chargerClesSupabase({ SUPABASE_ANON_KEY: 'cle-publique-sans-prefixe', SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ web: 'autre-publique' }) });
  for (const publique of [PUBLIQUE, 'sb_publishable_inconnue', 'cle-publique-sans-prefixe', 'autre-publique', ORIGINE_ANON]) {
    assert.equal(m.estClePublique(publique), true, publique);
  }
  for (const autre of ['', SECRETE, ORIGINE_SERVICE, UTILISATEUR, 'a.b.c', 'chaine-quelconque']) {
    assert.equal(m.estClePublique(autre), false, autre);
  }
});

test('enTetesAppelService : apikey, et le Bearer tant que dure la transition du déploiement', () => {
  const m = chargerClesSupabase({ SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRETE }) });
  egal(m.enTetesAppelService(), { apikey: SECRETE, Authorization: `Bearer ${SECRETE}` });
  // Un en-tête fourni par l'appelant ne remplace jamais la clé.
  egal(
    m.enTetesAppelService({ 'Content-Type': 'application/json', apikey: 'ecrase', Authorization: 'ecrase' }),
    { 'Content-Type': 'application/json', apikey: SECRETE, Authorization: `Bearer ${SECRETE}` },
  );
  // La constante de transition est le seul interrupteur : la bascule en « apikey » seul est une ligne.
  assert.match(lire('supabase/functions/_shared/cles-supabase.ts'), /const BEARER_DE_SERVICE_EN_TRANSITION = true;/);
});

// ── Lot B : contrôle d'appel de service ─────────────────────────────────────

const ENV_PROD = Object.freeze({
  SUPABASE_URL: 'https://banc.invalid',
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRETE, service_role_key: SECRETE_AUTRE }),
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLIQUE }),
  SUPABASE_SERVICE_ROLE_KEY: SECRETE, SUPABASE_ANON_KEY: PUBLIQUE,
  SB_SECRET_KEY: ORIGINE_SERVICE, SB_PUBLISHABLE_KEY: PUBLIQUE,
});

test('appel de service : clé secrète par apikey ou en Bearer, quel que soit son nom', async () => {
  const v = vault();
  const m = chargerAppelService({ env: ENV_PROD, createClient: v.createClient });
  for (const cle of [SECRETE, SECRETE_AUTRE, ORIGINE_SERVICE]) {
    egal(await m.verifierAppelDeService(requete({ apikey: cle })), { ok: true, canal: 'apikey' });
    egal(await m.verifierAppelDeService(requete({ Authorization: `Bearer ${cle}` })), { ok: true, canal: 'authorization' });
  }
  // Format de supabase-js `functions.invoke` et d'`enTetesAppelService` : les deux en-têtes.
  egal(await m.verifierAppelDeService(requete({ apikey: SECRETE, Authorization: `Bearer ${SECRETE}` })), { ok: true, canal: 'apikey' });
  // Clé publique dans `apikey` (tout client), clé secrète en Bearer (job pg_cron actuel).
  egal(await m.verifierAppelDeService(requete({ apikey: PUBLIQUE, Authorization: `Bearer ${SECRETE}` })), { ok: true, canal: 'authorization' });
  egal(v.lectures, [], 'une clé de l\'environnement ne lit jamais le Vault');
});

test('appel de service : ce qui n\'est jamais une preuve', async () => {
  const v = vault({ cle: SECRETE_VAULT });
  const m = chargerAppelService({ env: ENV_PROD, createClient: v.createClient });
  const refus = [
    {},
    { apikey: PUBLIQUE },
    { apikey: ORIGINE_ANON },
    { apikey: 'sb_publishable_inconnue_du_runtime' },
    { apikey: PUBLIQUE, Authorization: `Bearer ${UTILISATEUR}` },
    { Authorization: `Bearer ${UTILISATEUR}` },
    { Authorization: 'Bearer ' },
    { Authorization: `Bearer ${SECRETE.slice(0, -1)}` },
    { Authorization: `Bearer ${SECRETE}x` },
    { apikey: SECRETE.toUpperCase() },
    // Jeton forgé au rôle service_role : son contenu n'accorde rien.
    { Authorization: `Bearer ${jeton({ role: 'service_role' })}x` },
    // Le secret d'automatisation des crons n'ouvre rien ici, sur aucun en-tête.
    { 'x-jolene-cron-secret': AUTOMATISATION },
    { apikey: AUTOMATISATION },
    { Authorization: `Bearer ${AUTOMATISATION}` },
    // L'en-tête des crons n'est pas un canal de ce contrôle, même avec une clé secrète.
    { 'x-jolene-cron-secret': SECRETE },
  ];
  for (const enTetes of refus) {
    egal(await m.verifierAppelDeService(requete(enTetes)), { ok: false }, JSON.stringify(Object.keys(enTetes)));
  }
  assert.equal(v.lectures.includes('fn_lire_secret_cron_automations'), false, 'le secret des crons n\'est jamais lu');
});

test('jeton d\'utilisateur et clé publique : aucune lecture du Vault', async () => {
  const v = vault({ cle: SECRETE_VAULT });
  const m = chargerAppelService({ env: ENV_PROD, createClient: v.createClient });
  for (const enTetes of [{}, { apikey: PUBLIQUE }, { apikey: PUBLIQUE, Authorization: `Bearer ${UTILISATEUR}` },
    { apikey: ORIGINE_ANON, Authorization: `Bearer ${UTILISATEUR}` }]) {
    egal(await m.verifierAppelDeService(requete(enTetes)), { ok: false });
  }
  egal(v.lectures, []);
});

test('clé du Vault : acceptée par les deux canaux, lue une fois puis gardée cinq minutes', async () => {
  const v = vault({ cle: SECRETE_VAULT });
  const m = chargerAppelService({ env: ENV_PROD, createClient: v.createClient });
  egal(await m.verifierAppelDeService(requete({ Authorization: `Bearer ${SECRETE_VAULT}` })), { ok: true, canal: 'authorization' });
  egal(await m.verifierAppelDeService(requete({ apikey: SECRETE_VAULT })), { ok: true, canal: 'apikey' });
  egal(await m.verifierAppelDeService(requete({ apikey: 'sb_secret_inconnue' })), { ok: false });
  egal(v.lectures, ['fn_lire_secret_cron']);
});

test('Vault vide, en panne ou piégé : échec fermé, et une lecture vide n\'est pas gardée', async () => {
  const videPuisRempli = vault();
  const m = chargerAppelService({ env: ENV_PROD, createClient: videPuisRempli.createClient });
  egal(await m.verifierAppelDeService(requete({ apikey: SECRETE_VAULT })), { ok: false });
  egal(await m.verifierAppelDeService(requete({ apikey: SECRETE_VAULT })), { ok: false });
  egal(videPuisRempli.lectures, ['fn_lire_secret_cron', 'fn_lire_secret_cron']);

  const panne = vault({ panne: true });
  const enPanne = chargerAppelService({ env: ENV_PROD, createClient: panne.createClient });
  egal(await enPanne.verifierAppelDeService(requete({ apikey: SECRETE_VAULT })), { ok: false });

  // Un Vault qui renverrait une clé publique ne la transforme pas en preuve.
  const piege = vault({ cle: 'cle-publique-rangee-par-erreur' });
  const piegee = chargerAppelService({
    env: { ...ENV_PROD, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLIQUE, web: 'cle-publique-rangee-par-erreur' }) },
    createClient: piege.createClient,
  });
  egal(await piegee.verifierAppelDeService(requete({ Authorization: 'Bearer cle-publique-rangee-par-erreur' })), { ok: false });

  // Sans URL ni clé, aucun client : rien n'est accepté et rien n'est lu.
  const sansClient = vault({ cle: SECRETE_VAULT });
  const nu = chargerAppelService({ env: {}, createClient: sansClient.createClient });
  egal(await nu.verifierAppelDeService(requete({ apikey: SECRETE_VAULT })), { ok: false });
  egal(sansClient.lectures, []);
});

test('le client d\'administration de l\'appelant sert à lire le Vault quand il est fourni', async () => {
  const fourni = vault({ cle: SECRETE_VAULT });
  const m = chargerAppelService({ env: ENV_PROD, createClient: () => { throw new Error('client inutile'); } });
  egal(await m.verifierAppelDeService(requete({ apikey: SECRETE_VAULT }), { admin: fourni.client }), { ok: true, canal: 'apikey' });
  egal(fourni.lectures, ['fn_lire_secret_cron']);
});

test('verifyUserOrServiceRole et verifyAdminOrServiceRole : service reconnu ici, jeton d\'utilisateur délégué à admin-auth', async () => {
  const delegues = [];
  const adminAuth = {
    verifyUserOrServiceRole: async (req) => { delegues.push(['utilisateur', req.headers.get('authorization')]); return { ok: false, status: 401, error: 'Token invalide ou expiré' }; },
    verifyAdminOrServiceRole: async (req) => { delegues.push(['admin', req.headers.get('authorization')]); return { ok: false, status: 403, error: 'Forbidden: admin only' }; },
  };
  const m = chargerAppelService({ env: ENV_PROD, createClient: vault().createClient, adminAuth });
  egal(await m.verifyUserOrServiceRole(requete({ apikey: SECRETE })),
    { ok: true, isServiceRole: true, userId: null, userEmail: null, emailConfirmedAt: null, role: 'service_role' });
  egal(await m.verifyAdminOrServiceRole(requete({ Authorization: `Bearer ${ORIGINE_SERVICE}` })),
    { ok: true, isServiceRole: true, userId: null, userEmail: null });
  egal(delegues, []);

  egal(await m.verifyUserOrServiceRole(requete({ apikey: PUBLIQUE, Authorization: `Bearer ${UTILISATEUR}` })),
    { ok: false, status: 401, error: 'Token invalide ou expiré' });
  egal(await m.verifyAdminOrServiceRole(requete({ apikey: PUBLIQUE, Authorization: `Bearer ${UTILISATEUR}` })),
    { ok: false, status: 403, error: 'Forbidden: admin only' });
  egal(delegues, [['utilisateur', `Bearer ${UTILISATEUR}`], ['admin', `Bearer ${UTILISATEUR}`]]);
});

test('getServiceRoleClient : la clé du client d\'administration vient du helper', () => {
  const cles = [];
  const m = chargerAppelService({ env: { ...ENV_PROD, SUPABASE_SERVICE_ROLE_KEY: ORIGINE_SERVICE },
    createClient: (url, cle) => { cles.push([url, cle]); return {}; } });
  m.getServiceRoleClient();
  egal(cles, [['https://banc.invalid', SECRETE]]);
});

// ── Aucun appelant existant n'est cassé : l'ancien contrôle, exécuté tel quel ──

/** Le vrai `_shared/admin-auth.ts` (fichier inchangé), avec Auth et Vault simulés. */
function ancienControle(env, cleVault) {
  const source = ts.transpileModule(lire('supabase/functions/_shared/admin-auth.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const client = {
    rpc: async (nom) => ({ data: nom === 'fn_lire_secret_cron' ? cleVault || null : null, error: null }),
    auth: { getUser: async () => ({ data: { user: null }, error: { message: 'jeton refusé (banc)' } }) },
  };
  runInNewContext(source, {
    exports, Date, Deno: { env: { get: (nom) => env[nom] } },
    require: (nom) => {
      assert.equal(nom, 'npm:@supabase/supabase-js@2.99.2');
      return { createClient: () => client };
    },
  });
  return exports;
}

test('tout appel de service accepté par l\'ancien contrôle l\'est par le nouveau', async () => {
  const environnements = {
    'origine = clé secrète default (constaté)': ENV_PROD,
    'origine = jeton d\'origine': { ...ENV_PROD, SUPABASE_SERVICE_ROLE_KEY: ORIGINE_SERVICE, SUPABASE_ANON_KEY: ORIGINE_ANON, SB_SECRET_KEY: undefined },
    'sans dictionnaire': { SUPABASE_URL: 'https://banc.invalid', SUPABASE_SERVICE_ROLE_KEY: ORIGINE_SERVICE, SUPABASE_ANON_KEY: ORIGINE_ANON },
    'clé secrète posée à la main': { ...ENV_PROD, SUPABASE_SECRET_KEY: 'sb_secret_banc_manuelle', SB_SECRET_KEY: undefined },
    'levier de retour arrière': { ...ENV_PROD, JOLENE_CLES_LEGACY: '1' },
  };
  const presentes = [SECRETE, SECRETE_AUTRE, SECRETE_VAULT, ORIGINE_SERVICE, 'sb_secret_banc_manuelle', 'sb_secret_inconnue',
    PUBLIQUE, ORIGINE_ANON, UTILISATEUR, AUTOMATISATION, 'chaine-quelconque'];
  let acceptesAvant = 0;
  for (const [nom, env] of Object.entries(environnements)) {
    for (const cleVault of ['', SECRETE_VAULT, SECRETE_AUTRE]) {
      for (const presentee of presentes) {
        // En-têtes des appelants d'aujourd'hui : Bearer seul (jobs pg_cron, fonctions
        // SQL) ou Bearer + apikey (supabase-js, CI).
        for (const enTetes of [{ Authorization: `Bearer ${presentee}` }, { Authorization: `Bearer ${presentee}`, apikey: presentee }]) {
          const avant = await ancienControle(env, cleVault).verifyUserOrServiceRole(requete(enTetes));
          const apres = await chargerAppelService({ env, createClient: vault({ cle: cleVault }).createClient })
            .verifierAppelDeService(requete(enTetes));
          const contexte = `${nom} | vault=${cleVault ? 'renseigné' : 'vide'} | ${presentes.indexOf(presentee)} | ${Object.keys(enTetes).join('+')}`;
          if (avant.ok && avant.isServiceRole) { acceptesAvant++; assert.equal(apres.ok, true, contexte); }
          // Et rien de ce qui n'est pas une clé secrète du projet ne passe.
          if ([PUBLIQUE, ORIGINE_ANON, UTILISATEUR, AUTOMATISATION, 'chaine-quelconque', 'sb_secret_inconnue'].includes(presentee)) {
            assert.equal(apres.ok, false, contexte);
          }
        }
      }
    }
  }
  assert.ok(acceptesAvant > 40, `la matrice couvre des cas acceptés (${acceptesAvant})`);
});

// ── Gardes : personne ne contourne les deux helpers ─────────────────────────

function sources() {
  const fichiers = [];
  const parcourir = (dossier) => {
    for (const nom of readdirSync(dossier)) {
      const chemin = join(dossier, nom);
      if (statSync(chemin).isDirectory()) parcourir(chemin);
      else if (nom.endsWith('.ts') && !nom.endsWith('.test.ts')) fichiers.push(relative(RACINE, chemin));
    }
  };
  parcourir(FONCTIONS);
  return fichiers.sort();
}

// Commentaires retirés d'après l'arbre syntaxique, pas par motif : une chaîne
// comme 'image/*' ou une adresse 'https://…' ne masque ainsi aucun code.
const cacheSansCommentaires = new Map();
function sansCommentaires(source) {
  if (cacheSansCommentaires.has(source)) return cacheSansCommentaires.get(source);
  const fichier = ts.createSourceFile('source.ts', source, ts.ScriptTarget.ESNext, true);
  const plages = new Map();
  const noter = (debut, fin) => { plages.set(debut, fin); };
  const visiter = (noeud) => {
    ts.forEachLeadingCommentRange(source, noeud.getFullStart(), noter);
    ts.forEachTrailingCommentRange(source, noeud.getEnd(), noter);
    for (const enfant of noeud.getChildren(fichier)) visiter(enfant);
  };
  visiter(fichier);
  let sortie = '';
  let curseur = 0;
  for (const [debut, fin] of [...plages].sort((a, b) => a[0] - b[0])) {
    if (debut < curseur) continue;
    sortie += `${source.slice(curseur, debut)} `;
    curseur = fin;
  }
  sortie += source.slice(curseur);
  cacheSansCommentaires.set(source, sortie);
  return sortie;
}

// ── Prédicats des gardes ─────────────────────────────────────────────────────
// Chaque garde est un prédicat pur sur une source sans commentaires. Il est
// appliqué aux fichiers réels, puis à des témoins écrits ici : une forme fautive
// doit être vue, une forme légitime doit passer.
//
// Ces gardes voient des FORMES COURANTES. Elles ne voient pas : une clé rangée
// dans un objet ou passée sous un nom neutre, un alias calculé, un nom de
// variable d'environnement assemblé par concaténation, un import dynamique à
// chemin calculé. Elles arrêtent un retour en arrière par habitude, pas un
// contournement voulu : la relecture reste nécessaire.

const echapper = (texte) => texte.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Variables qui reçoivent `cleSecrete()` : déclaration, typée ou non, et réaffectation. */
function porteursDeCleSecrete(source) {
  const motifs = [
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*cleSecrete\(\)/g,
    /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=\s*cleSecrete\(\)/g,
  ];
  return [...new Set(motifs.flatMap((motif) => [...source.matchAll(motif)].map(([, nom]) => nom)))];
}

/** Noms sous lesquels la clé secrète voyage d'habitude, y compris en paramètre. */
// Les clés secrètes de tiers (`STRIPE_SECRET_KEY`, `TURNSTILE_SECRET_KEY`) n'en font pas partie.
const NOM_USUEL_DE_CLE = /^(?:[\w$]*?(?:[sS]ervice_?(?:[rR]ole_?)?[kK]ey|[aA]dmin_?[kK]ey|SERVICE_(?:ROLE_)?KEY)|(?:SUPABASE|SB)_SECRET_KEY|(?:supabase|sb|new)SecretKey|cleDeService|cleService)$/;

/** Motif d'un opérande qui porte la clé secrète dans cette source. */
function operandeCle(source) {
  const usuels = (source.match(/[A-Za-z_$][\w$]*/g) ?? []).filter((nom) => NOM_USUEL_DE_CLE.test(nom));
  const noms = [...new Set([...porteursDeCleSecrete(source), ...usuels])].map(echapper);
  return `(?:${[...noms, 'cleSecrete\\(\\)'].join('|')})`;
}

/** Lecture d'une clé d'API hors du helper : nom de clé entre guillemets, ou `Deno.env` autrement que par ses accès nommés. */
function lecturesDeCle(source) {
  const motifs = [
    /['"`](?:SUPABASE_(?:SERVICE_ROLE_KEY|ANON_KEY|SECRET_KEYS?|PUBLISHABLE_KEYS?)|SB_(?:SECRET|PUBLISHABLE)_KEY)['"`]/g,
    /\bDeno\s*\.\s*env\b(?!\s*\.\s*(?:get|set|has|delete)\s*\()/g,
    /\bDeno\s*\[/g,
  ];
  return motifs.flatMap((motif) => [...source.matchAll(motif)].map(([texte]) => texte));
}

/** Import d'`admin-auth.ts` qui prend autre chose que des noms sans rapport avec le contrôle de service. */
function importsDuControleAncien(source) {
  const motif = /(?:\bimport\b|\bexport\b)([^;'"`]*?)\bfrom\s*['"][^'"]*admin-auth\.ts['"]|\bimport\s*\(\s*['"`][^'"`]*admin-auth\.ts/g;
  const fautes = [];
  for (const [texte, clause] of source.matchAll(motif)) {
    const nommes = /^\s*(?:type\s+)?\{([^}]*)\}\s*$/.exec(clause ?? '');
    if (!nommes || /verifyAdminOrServiceRole|verifyUserOrServiceRole|getServiceRoleClient/.test(nommes[1])) fautes.push(texte);
  }
  return fautes;
}

/** Adresses de fonctions plus nombreuses que les appels à `enTetesAppelService`, ou Bearer de service écrit à la main. */
function appelsSortantsFautifs(source) {
  const fautes = [];
  const adresses = (source.match(/\/functions\/v1(?![\w-])/g) ?? []).length;
  const parHelper = (source.match(/enTetesAppelService\(/g) ?? []).length;
  if (adresses > parHelper) fautes.push(`${adresses} adresse(s) de fonction pour ${parHelper} appel(s) à enTetesAppelService`);
  const cle = operandeCle(source);
  if (new RegExp(`Bearer \\$\\{\\s*${cle}\\s*\\}|['"\`]Bearer ['"\`]\\s*\\+\\s*${cle}(?![\\w$])`).test(source)) fautes.push('Bearer de service écrit à la main');
  return fautes;
}

/** Comparaison d'une valeur à la clé secrète, écrite dans la fonction. */
function comparaisonsManuelles(source) {
  const cle = operandeCle(source);
  const enveloppe = `(?:\`Bearer \\$\\{\\s*${cle}\\s*\\}\`|['"\`]Bearer ['"\`]\\s*\\+\\s*${cle}|${cle})`;
  const vide = `(?:''|""|\`\`|null\\b|undefined\\b)`;
  const formes = [
    new RegExp(`(?<![!=])(?<!${vide}\\s*)[!=]==?\\s*${enveloppe}(?![\\w$.(])`, 'g'),
    new RegExp(`(?<![\\w$.])(?<!\\btypeof\\s+)${enveloppe}\\s*[!=]==?(?!=)(?!\\s*${vide})`, 'g'),
    new RegExp(`\\.(?:includes|startsWith|endsWith|indexOf|localeCompare)\\(\\s*${enveloppe}\\s*[,)]`, 'g'),
    new RegExp(`(?<![\\w$.])${cle}\\s*\\.\\s*(?:includes|startsWith|endsWith|indexOf|localeCompare)\\(`, 'g'),
    new RegExp(`\\b[\\w$]*(?:[tT]imingSafe|[cC]onstantTime|[sS]afeEqual|[sS]ecretEqual)[\\w$]*\\([^()]*(?<![\\w$.])${cle}(?![\\w$(])`, 'g'),
    new RegExp(`\\.encode\\(\\s*${enveloppe}\\s*\\)`, 'g'),
  ];
  return formes.flatMap((forme) => [...source.matchAll(forme)].map(([texte]) => texte));
}

// Fichiers figés par une empreinte (garde « comptes » de delete-account v56,
// contrat SMS du staging) : ils gardent l'ancienne lecture et l'ancien contrôle,
// de valeur identique d'après la sonde. Les dégeler demande un redéploiement du
// staging et un nouvel épinglage (suite du lot C, docs/MIGRATION_CLES_API_SUPABASE.md).
const FIGES = ['supabase/functions/delete-account/index.ts', 'supabase/functions/send-sms/index.ts'];
const ADMIN_AUTH = 'supabase/functions/_shared/admin-auth.ts';
const CRON_AUTH = 'supabase/functions/_shared/cron-service-auth.ts';
const HELPER_CLES = 'supabase/functions/_shared/cles-supabase.ts';
const APPEL_SERVICE = 'supabase/functions/_shared/appel-service.ts';
const propre = (fichier) => sansCommentaires(lire(fichier));
/** Fichiers fautifs pour un prédicat, hors exceptions ; une exception qui ne déclenche plus rien est signalée. */
function fautifs(predicat, exceptions) {
  const liste = [];
  for (const f of sources()) {
    const fautes = predicat(propre(f));
    if (fautes.length > 0 && !exceptions.has(f)) liste.push(`${f} : ${fautes[0]}`);
    if (fautes.length === 0 && exceptions.has(f)) liste.push(`${f} : exception morte`);
  }
  for (const f of exceptions) if (!sources().includes(f)) liste.push(`${f} : exception sans fichier`);
  return liste;
}
/** Applique un prédicat à ses témoins : tout témoin fautif est vu, tout témoin légitime passe. */
function temoins(predicat, { fautifs: mauvais, legitimes }) {
  for (const source of mauvais) assert.ok(predicat(sansCommentaires(source)).length > 0, `faute non vue : ${source}`);
  for (const source of legitimes) egal(predicat(sansCommentaires(source)), [], `faux positif : ${source}`);
}

test('garde : aucune fonction ne lit une clé d\'API hors du helper', () => {
  egal(fautifs(lecturesDeCle, new Set([
    HELPER_CLES,
    // Juge des jetons d'utilisateur, figé par empreinte (voir FIGES).
    ADMIN_AUTH,
    // Contrôle des crons : il ACCEPTE des clés, il n'en choisit pas pour un client.
    CRON_AUTH,
    // Admission de test du staging, lecteur injecté, Bearer exact voulu.
    'supabase/functions/_shared/honoraires-staging-test.ts',
    ...FIGES,
  ])), []);
  temoins(lecturesDeCle, {
    fautifs: [
      "const k = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');",
      'const nom = "SUPABASE_ANON_KEY"; const k = Deno.env.get(nom);',
      "const accepte = 'image/*'; const k = Deno.env.get('SB_SECRET_KEY'); /* fin */",
      "const lien = 'https://exemple.test/a'; const k = Deno.env.get(`SUPABASE_SECRET_KEYS`);",
      'const tout = Deno.env.toObject();',
      'const env = Deno.env; const k = env.get(nom);',
      "const k = Deno['env'].get(nom);",
    ],
    legitimes: [
      "const url = Deno.env.get('SUPABASE_URL') || '';",
      "// Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')\nconst k = cleSecrete();",
      "/* 'SUPABASE_ANON_KEY' */ const k = clePublique();",
      "const lu = Deno.env.get(nom); if (Deno.env.has('APP_URL')) Deno.env.set('X', '1');",
    ],
  });
});

test('garde : le contrôle d\'appel de service vient d\'appel-service, sauf dans les fichiers figés', () => {
  // `process-externalisation-actions` n'y prend qu'une constante de groupes d'accès.
  egal(fautifs(importsDuControleAncien, new Set([APPEL_SERVICE, ...FIGES])), []);
  temoins(importsDuControleAncien, {
    fautifs: [
      "import { verifyAdminOrServiceRole } from '../_shared/admin-auth.ts';",
      "import { verifyUserOrServiceRole as v } from '../../functions/_shared/admin-auth.ts';",
      "import {\n  ADMIN_LAUNCH_ACCESS_GROUPS,\n  getServiceRoleClient,\n} from \"./admin-auth.ts\";",
      "import * as ancien from '../_shared/admin-auth.ts';",
      "import ancien from '../_shared/admin-auth.ts';",
      "export * from '../_shared/admin-auth.ts';",
      "const m = await import('../_shared/admin-auth.ts');",
    ],
    legitimes: [
      "import { ADMIN_LAUNCH_ACCESS_GROUPS } from '../_shared/admin-auth.ts';",
      "import type { AdminAuthResult } from './admin-auth.ts';",
      "import { verifyAdminOrServiceRole } from '../_shared/appel-service.ts';",
      "// import { verifyAdminOrServiceRole } from '../_shared/admin-auth.ts';\nimport { cleSecrete } from '../_shared/cles-supabase.ts';",
    ],
  });
});

test('garde : tout appel explicite d\'une fonction vers une autre passe par enTetesAppelService', () => {
  egal(fautifs(appelsSortantsFautifs, new Set([
    // Le helper lui-même : c'est lui qui écrit l'en-tête.
    HELPER_CLES,
    // Adresses attendues des webhooks Stripe, comparées à celles que Stripe déclare.
    'supabase/functions/stripe-config-health/index.ts',
    // Base des liens cliquables publics insérés dans les e-mails.
    'supabase/functions/send-email/index.ts',
    // `functions.invoke` d'un client d'administration : supabase-js pose déjà
    // `apikey` et le Bearer ; l'en-tête explicite répète la même clé.
    'supabase/functions/email-cron/index.ts',
  ])), []);
  assert.match(propre('supabase/functions/email-cron/index.ts'), /functions\s*\.invoke\([^)]*\{[\s\S]{0,200}?Bearer \$\{KEY\}/);
  assert.doesNotMatch(propre('supabase/functions/send-email/index.ts'), /fetch\([^)]*FUNCTIONS_URL/);
  temoins(appelsSortantsFautifs, {
    fautifs: [
      'const serviceRoleKey = cleSecrete(); await fetch(`${url}/functions/v1/send-email`, { headers: { Authorization: `Bearer ${serviceRoleKey}` } });',
      "const adresse = url + '/functions/v1/send-email'; await fetch(adresse, { headers: { apikey: cle } });",
      'await fetch(`${url}/functions/v1/a`, { headers: enTetesAppelService() }); await fetch(`${url}/functions/v1/b`, { headers: { apikey: k } });',
      'const maCle = cleSecrete(); const h = enTetesAppelService({ Authorization: `Bearer ${maCle}` }); await fetch(`${url}/functions/v1/a`, { headers: h });',
      'const cle: string = cleSecrete(); const h = { Authorization: "Bearer " + cle };',
      'function appeler(serviceKey: string) { return { Authorization: `Bearer ${serviceKey}` }; }',
    ],
    legitimes: [
      'await fetch(`${url}/functions/v1/send-email`, { method: "POST", headers: enTetesAppelService({ "Content-Type": "application/json" }) });',
      'const h = { Authorization: `Bearer ${STRIPE_SECRET_KEY}` }; await fetch("https://api.stripe.com/v1/x", { headers: h });',
      '// POST /functions/v1/messagerie-validate\nconst jeton = `Bearer ${accessToken}`;',
    ],
  });
  const appelants = sources().filter((f) => /enTetesAppelService\(/.test(propre(f)) && f !== HELPER_CLES);
  egal(appelants.map((f) => f.split('/').at(-2)), ['admin-invoke', 'import-annuaire-cnam', 'import-annuaire-rpps',
    'import-finess', 'process-externalisation-actions', 'register-soignant', 'send-push']);
});

test('garde : pas de comparaison à la clé secrète écrite dans une fonction, dans les formes courantes', () => {
  // Un contrôle écrit à la main ne voit ni `apikey`, ni les autres noms du
  // dictionnaire, ni la clé du Vault : il passe par `verifierAppelDeService`.
  egal(fautifs(comparaisonsManuelles, new Set([
    // Le helper lui-même : il reconnaît une clé publique parmi les clés connues.
    HELPER_CLES,
    // Juge figé des jetons d'utilisateur et de l'ancien Bearer de service.
    ADMIN_AUTH,
    // Deux comparaisons connues, qui REFUSENT une clé de service présentée à la
    // place d'une session et n'accordent rien (vérifié ci-dessous).
    'supabase/functions/register-etablissement/index.ts',
    'supabase/functions/copies-bulletins/auth.ts',
  ])), []);
  assert.match(propre('supabase/functions/register-etablissement/index.ts'),
    /if \(!token \|\| token === serviceRoleKey\) \{\s*return errorResponse\(cors, 401,/);
  assert.match(propre('supabase/functions/copies-bulletins/auth.ts'),
    /if \(!bearer \|\| bearer === serviceKey \|\| bearer\.startsWith\('sb_secret_'\)\) return null;/);
  temoins(comparaisonsManuelles, {
    fautifs: [
      'const serviceKey = cleSecrete(); if (jeton === serviceKey) autoriser();',
      'const serviceKey = cleSecrete(); if (entete !== `Bearer ${serviceKey}`) refuser();',
      "const k: string = cleSecrete(); const ok = authHeader === 'Bearer ' + k;",
      'let k = ""; k = cleSecrete(); if (k == bearer) autoriser();',
      'if (bearer === cleSecrete()) autoriser();',
      // Clé reçue en paramètre sous un nom usuel (forme de copies-bulletins/auth.ts).
      'export function f(req: Request, serviceKey: string) { return bearer === serviceKey; }',
      'function g(bearer: string, SERVICE_ROLE_KEY: string) { return SERVICE_ROLE_KEY !== bearer; }',
      // Comparaison en temps constant écrite à la main (forme de set-user-claims avant ce lot).
      'const serviceRoleKey = cleSecrete(); const b = encoder.encode(serviceRoleKey); const ok = timingSafeEqual(a, b);',
      'const cle = cleSecrete(); const ok = await timingSafeSecretEqual(bearer, cle);',
      'const adminKey = cleSecrete(); if ([adminKey].includes(bearer) || entete.includes(adminKey)) autoriser();',
      'const serviceRoleKey = cleSecrete(); if (serviceRoleKey.startsWith(bearer)) autoriser();',
    ],
    legitimes: [
      'const serviceRoleKey = cleSecrete(); if (!supabaseUrl || !serviceRoleKey) return indisponible();',
      "const serviceKey = cleSecrete(); if (serviceKey === '') return indisponible();",
      "const serviceKey = cleSecrete(); if ('' === serviceKey || typeof serviceKey !== 'string' || serviceKey == null) return indisponible();",
      'const h = { Authorization: `Bearer ${STRIPE_SECRET_KEY}` }; if (signature !== stripeSecretKey) refuser();',
      'const serviceRoleKey = cleSecrete(); const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false } });',
      'const ok = (await verifierAppelDeService(req)).ok; if (!ok) return refuser();',
      '// if (bearer === serviceRoleKey) autoriser();\nconst serviceRoleKey = cleSecrete();',
      'const estService = auth.isServiceRole === true; const cle = cleSecrete(); const h = enTetesAppelService();',
    ],
  });
});

// ── verify_jwt : la liste du helper, la configuration et admin-invoke ────────

function fonctionsJetonObligatoireDeLaConfig() {
  const config = lire('supabase/config.toml');
  // Par bloc : `verify_jwt` peut être sur n'importe quelle ligne de `[functions.<nom>]`.
  const blocs = config.split(/^(?=\[)/m).map((bloc) => /^\[functions\.([^\]]+)\]/.exec(bloc) && [/^\[functions\.([^\]]+)\]/.exec(bloc)[1], bloc]).filter(Boolean);
  assert.ok(blocs.length > 50, `blocs de fonctions lus : ${blocs.length}`);
  return blocs.filter(([, bloc]) => /^\s*verify_jwt\s*=\s*true\b/m.test(bloc.replace(/#.*$/gm, ''))).map(([nom]) => nom).sort();
}

test('verify_jwt : la liste du helper est exactement celle de supabase/config.toml', () => {
  const m = chargerClesSupabase({});
  const config = fonctionsJetonObligatoireDeLaConfig();
  assert.ok(config.length > 0);
  egal([...m.FONCTIONS_JETON_OBLIGATOIRE], config);
  for (const nom of config) assert.equal(m.cibleExigeUnJeton(nom), true, nom);
  for (const nom of ['send-email', 'generate-invoice', '', 'admin-invoke ', 'ADMIN-INVOKE']) assert.equal(m.cibleExigeUnJeton(nom), false, nom);
});

test('admin-invoke : refus explicite d\'une cible en verify_jwt, avant tout appel sortant', () => {
  const source = sansCommentaires(lire('supabase/functions/admin-invoke/index.ts'));
  const refus = source.indexOf('if (cibleExigeUnJeton(target_function))');
  const listeBlanche = source.indexOf('non autorisée');
  const appel = source.indexOf('const targetUrl =');
  assert.ok(listeBlanche > 0 && refus > listeBlanche && appel > refus, 'liste blanche, puis refus verify_jwt, puis appel');
  const bloc = source.slice(refus, refus + 700);
  assert.match(bloc, /code: 'CIBLE_VERIFY_JWT'/);
  assert.match(bloc, /docs\/MIGRATION_CLES_API_SUPABASE\.md/);
  assert.match(bloc, /\}, 409\);/);
  // Aucune cible de la liste blanche n'est concernée aujourd'hui : le refus verrouille
  // un ajout futur, il ne retire aucun appel existant.
  const m = chargerClesSupabase({});
  const listes = [...source.matchAll(/const ALLOWED_FUNCTIONS_(?:PROD|DEV_EXTRA) = \[([^\]]*)\]/g)].flatMap(([, corps]) => [...corps.matchAll(/'([^']+)'/g)].map(([, nom]) => nom));
  assert.ok(listes.includes('generate-invoice') && listes.includes('send-email'));
  egal(listes.filter((nom) => m.cibleExigeUnJeton(nom)), []);
});

test('aucun appel de service écrit en dur ne vise une fonction en verify_jwt', () => {
  const m = chargerClesSupabase({});
  const cibles = new Map();
  for (const f of sources()) {
    const source = sansCommentaires(lire(f));
    for (const [, nom] of source.matchAll(/functions\s*\.invoke\(\s*['"]([a-z0-9-]+)['"]/g)) cibles.set(`${f} → ${nom}`, nom);
    for (const [, nom] of source.matchAll(/\}\/functions\/v1\/([a-z0-9-]+)/g)) cibles.set(`${f} → ${nom}`, nom);
  }
  assert.ok(cibles.size >= 15, `appels recensés : ${cibles.size}`);
  egal([...cibles].filter(([, nom]) => m.cibleExigeUnJeton(nom)).map(([cle]) => cle), []);
});
