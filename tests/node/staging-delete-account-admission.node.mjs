import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admettre, ADMISSION_OK } from '../../scripts/ci/staging-delete-account-admission.mjs';

const SECRET = 'PRIVATE_MANAGEMENT_CANARY';
const garde = (verify, diagnose) => () => Object.assign(verify, diagnose ? { diagnose } : {});

test('admission acceptée : code OK, aucun diagnostic', async () => {
  assert.deepEqual(await admettre({ creer: garde(async () => {}, async () => assert.fail('pas de diagnostic')) }), { code: ADMISSION_OK });
});

test('refus de la garde : son code fixe et le diagnostic contrôle par contrôle', async () => {
  const diagnostic = { metadata: { version: 57 }, body: 'OK', catalogue: 'OK' };
  for (const code of ['DELETE_ACCOUNT_SAFETY_DEPLOYMENT_DRIFT', 'DELETE_ACCOUNT_SAFETY_HTTP', 'DELETE_ACCOUNT_SAFETY_RPC_DRIFT']) {
    assert.deepEqual(await admettre({ creer: garde(async () => { throw new Error(code); }, async () => diagnostic) }), { code, diagnostic });
  }
});

test('diagnostic en échec : le code seul', async () => {
  const resultat = await admettre({ creer: garde(async () => { throw new Error('DELETE_ACCOUNT_SAFETY_HTTP'); }, async () => { throw new Error(SECRET); }) });
  assert.deepEqual(resultat, { code: 'DELETE_ACCOUNT_SAFETY_HTTP' });
});

test('refus à la création (contexte, source) : code fixe, pas de diagnostic', async () => {
  assert.deepEqual(await admettre({ creer: () => { throw new Error('DELETE_ACCOUNT_SAFETY_CONTEXT'); } }), { code: 'DELETE_ACCOUNT_SAFETY_CONTEXT' });
});

test('toute autre erreur : code inconnu, jamais le message', async () => {
  for (const error of [new Error(SECRET), new Error(`DELETE_ACCOUNT_SAFETY_X ${SECRET}`), 'DELETE_ACCOUNT_SAFETY_HTTP', null]) {
    const { code } = await admettre({ creer: garde(async () => { throw error; }) });
    assert.equal(code, 'DELETE_ACCOUNT_SAFETY_UNKNOWN');
  }
});
