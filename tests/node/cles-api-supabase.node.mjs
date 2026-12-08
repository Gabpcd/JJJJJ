import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MOTIF_CLE_PUBLISHABLE, MOTIF_CLE_SECRETE, choisirClesSupabase, decompterClesSupabase, enTetesProjet, fetchSansCleEnBearer,
} from '../../scripts/ci/cles-api-supabase.mjs';
import { resolveStagingApiKeys } from '../../scripts/ci/connect-test-fixture-ci.mjs';

// Valeurs fictives : aucune vraie clé n'entre dans le dépôt (public).
const PUB = 'sb_publishable_fictive-cle-publique-longue';
const SEC = 'sb_secret_fictive-cle-secrete-longue';
const JWT_UTILISATEUR = 'eyJ-jeton-session-fictif';
const pub = (extra = {}) => ({ type: 'publishable', name: 'default', api_key: PUB, ...extra });
const sec = (extra = {}) => ({ type: 'secret', name: 'default', api_key: SEC, ...extra });
const legacy = nom => ({ type: 'legacy', name: nom, api_key: 'eyJ-jeton-legacy-fictif' });

const JEUX = [
  ['nominal', [pub(), sec()], { publishable: PUB, secret: SEC }],
  ['nominal avec legacy et autres noms', [legacy('anon'), legacy('service_role'), pub({ name: 'mobile', api_key: `${PUB}-2` }), pub(), sec()], { publishable: PUB, secret: SEC }],
  ['legacy seules', [legacy('anon'), legacy('service_role')], { publishable: null, secret: null }],
  ['secret masquée sans reveal', [pub(), sec({ api_key: 'sb_secret_abcd··········' })], { publishable: PUB, secret: null }],
  ['secret désactivée', [pub(), sec({ disabled: true })], { publishable: PUB, secret: null }],
  ['publishable en double', [pub(), pub(), sec()], { publishable: null, secret: SEC }],
  ['secret non nommée default', [pub(), sec({ name: 'ci' })], { publishable: PUB, secret: null }],
  ['clé au mauvais format', [pub({ api_key: 'sb_publishable_court' }), sec({ api_key: SEC.replace('sb_secret_', 'sb_publishable_') })], { publishable: null, secret: null }],
  ['valeur non textuelle', [pub({ api_key: 42 }), sec({ api_key: null })], { publishable: null, secret: null }],
  ['lignes invalides ignorées', [null, 'texte', 7, pub(), sec()], { publishable: PUB, secret: SEC }],
  ['réponse pas un tableau', { publishable: PUB }, { publishable: null, secret: null }],
];

test('choisirClesSupabase ne retient que la clé active, unique, nommée default et au bon format', () => {
  for (const [nom, lignes, attendu] of JEUX) assert.deepEqual(choisirClesSupabase(lignes), attendu, nom);
});

test('la résolution recopiée dans le pipeline Connect (sources épinglées) suit exactement la même règle', async () => {
  for (const [nom, lignes, attendu] of JEUX) {
    const fetcher = async url => {
      const corps = String(url).endsWith('/api-keys?reveal=true') ? lignes
        : { id: 'mejpriaetwgtcstbgfid', status: 'ACTIVE_HEALTHY', database: { host: 'db.mejpriaetwgtcstbgfid.supabase.co' } };
      return new Response(JSON.stringify(corps), { status: 200 });
    };
    const resolu = await resolveStagingApiKeys({ STAGING_SUPABASE_ACCESS_TOKEN: 'sbp_jeton-de-gestion-fictif' }, fetcher)
      .then(cles => ({ publishable: cles.STAGING_SUPABASE_PUBLISHABLE_KEY, secret: cles.STAGING_SUPABASE_SECRET_KEY }))
      .catch(() => null);
    const complet = attendu.publishable !== null && attendu.secret !== null;
    assert.deepEqual(resolu, complet ? attendu : null, nom);
  }
});

test('decompterClesSupabase ne publie que des entiers par type', () => {
  const compte = decompterClesSupabase([legacy('anon'), legacy('service_role'), pub(), sec({ disabled: true }), { type: 'autre' }, null]);
  assert.deepEqual(compte, { legacy: 2, publishable: 1, secret: 1, autre: 2, desactivees: 1 });
  assert.deepEqual(decompterClesSupabase('pas un tableau'), { legacy: 0, publishable: 0, secret: 0, autre: 0, desactivees: 0 });
  assert.doesNotMatch(JSON.stringify(compte), /sb_|eyJ/);
});

test('enTetesProjet met la clé dans apikey seulement et réserve le Bearer au jeton de session', () => {
  assert.deepEqual(enTetesProjet(PUB), { apikey: PUB });
  assert.deepEqual(enTetesProjet(SEC, null), { apikey: SEC });
  assert.deepEqual(enTetesProjet(PUB, JWT_UTILISATEUR), { apikey: PUB, Authorization: `Bearer ${JWT_UTILISATEUR}` });
  for (const cle of [undefined, '', 'eyJ-jeton-legacy-fictif', 'sb_secret_court', `${SEC}\n`]) {
    assert.throws(() => enTetesProjet(cle), error => error.message === 'Clé de projet Supabase publishable ou secret attendue.');
  }
  for (const jeton of ['', PUB, SEC, 42]) {
    assert.throws(() => enTetesProjet(PUB, jeton), error => error.message === 'Bearer réservé au jeton de session utilisateur, jamais une clé d’API.');
  }
});

test('les messages d’erreur ne contiennent jamais la valeur refusée', () => {
  for (const essai of [() => enTetesProjet(`${SEC}!`), () => enTetesProjet(PUB, SEC)]) {
    assert.throws(essai, error => !error.message.includes('fictive'));
  }
});

test('fetchSansCleEnBearer retire le Bearer qui répète une clé et garde celui d’une session', async () => {
  const vus = [];
  const fetcher = fetchSansCleEnBearer(async (input, init) => { vus.push({ input, headers: init.headers, method: init.method }); return new Response('{}'); });
  await fetcher('https://exemple.supabase.co/rest/v1/t', { method: 'POST', headers: { apikey: SEC, Authorization: `Bearer ${SEC}` } });
  await fetcher('https://exemple.supabase.co/rest/v1/t', { headers: new Headers({ apikey: PUB, authorization: `bearer ${PUB}` }) });
  await fetcher('https://exemple.supabase.co/rest/v1/t', { headers: [['apikey', PUB], ['Authorization', `Bearer ${JWT_UTILISATEUR}`]] });
  await fetcher('https://exemple.supabase.co/rest/v1/t');
  await fetcher(new Request('https://exemple.supabase.co/rest/v1/t', { headers: { apikey: SEC, Authorization: `Bearer ${SEC}`, 'X-Trace': 'garde' } }));
  assert.equal(vus.length, 5);
  assert.equal(vus[4].headers.get('Authorization'), null);
  assert.equal(vus[4].headers.get('apikey'), SEC, 'les en-têtes d’un Request sans init sont repris');
  assert.equal(vus[4].headers.get('X-Trace'), 'garde');
  assert.equal(vus[0].method, 'POST');
  assert.equal(vus[0].headers.get('Authorization'), null);
  assert.equal(vus[0].headers.get('apikey'), SEC);
  assert.equal(vus[1].headers.get('Authorization'), null);
  assert.equal(vus[2].headers.get('Authorization'), `Bearer ${JWT_UTILISATEUR}`);
  assert.equal(vus[3].headers.get('Authorization'), null);
});

test('les motifs refusent un JWT legacy, un préfixe seul et les caractères hors alphabet', () => {
  assert.match(PUB, MOTIF_CLE_PUBLISHABLE);
  assert.match(SEC, MOTIF_CLE_SECRETE);
  for (const valeur of ['eyJ-jeton-legacy-fictif', 'sb_publishable_', 'sb_publishable_abc', `${PUB} `, `${PUB}.x`]) {
    assert.doesNotMatch(valeur, MOTIF_CLE_PUBLISHABLE);
  }
  assert.doesNotMatch(PUB, MOTIF_CLE_SECRETE);
  assert.doesNotMatch(SEC, MOTIF_CLE_PUBLISHABLE);
});
