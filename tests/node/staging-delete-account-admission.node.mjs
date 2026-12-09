import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admettre, ADMISSION_OK } from '../../scripts/ci/staging-delete-account-admission.mjs';

const SECRET = 'PRIVATE_MANAGEMENT_CANARY';

test('admission acceptée : code OK', async () => {
  assert.equal(await admettre({ creer: () => async () => {} }), ADMISSION_OK);
});

test('refus de la garde : son code fixe est publié tel quel', async () => {
  for (const code of ['DELETE_ACCOUNT_SAFETY_DEPLOYMENT_DRIFT', 'DELETE_ACCOUNT_SAFETY_HTTP', 'DELETE_ACCOUNT_SAFETY_RPC_DRIFT']) {
    assert.equal(await admettre({ creer: () => async () => { throw new Error(code); } }), code);
  }
});

test('refus à la création (contexte, source) : code fixe publié', async () => {
  assert.equal(await admettre({ creer: () => { throw new Error('DELETE_ACCOUNT_SAFETY_CONTEXT'); } }), 'DELETE_ACCOUNT_SAFETY_CONTEXT');
});

test('toute autre erreur : code inconnu, jamais le message', async () => {
  for (const error of [new Error(SECRET), new Error(`DELETE_ACCOUNT_SAFETY_X ${SECRET}`), 'DELETE_ACCOUNT_SAFETY_HTTP', null]) {
    const code = await admettre({ creer: () => async () => { throw error; } });
    assert.equal(code, 'DELETE_ACCOUNT_SAFETY_UNKNOWN');
    assert.ok(!code.includes(SECRET));
  }
});
