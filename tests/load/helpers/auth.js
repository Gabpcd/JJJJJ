// Helpers k6 — authentification Supabase API directe (pas via edge functions).
//
// On utilise les endpoints `/auth/v1/*` directement parce que :
// - register-soignant edge function a un rate limit 5 req / IP / 10min
//   (anti-abuse), incompatible avec un test 100 VUs from CI runner unique.
// - On veut mesurer la capacité brute de l'auth Supabase, pas l'edge fn wrapper.
//
// Pour les tests d'inscription massive, on utilise donc :
//   POST /auth/v1/signup            → mesure capacité auth Supabase pure
//
// Pour login : POST /auth/v1/token?grant_type=password
//
// Pour les RPCs authentifiés : on récupère le JWT via login puis on l'utilise
// dans Authorization: Bearer.
//
// La clé publishable (sb_publishable_…) n'est pas un JWT : elle va dans l'en-tête
// apikey seulement, jamais en Bearer (rejet « Invalid JWT » par la passerelle).
// Aucun scénario k6 ne reçoit la clé secret : seed et nettoyage passent par les
// scripts Node de scripts/ci.

import http from 'k6/http';
import { check } from 'k6';

export const SUPABASE_URL = __ENV.STAGING_SUPABASE_URL;
export const PUBLISHABLE_KEY = __ENV.STAGING_SUPABASE_PUBLISHABLE_KEY;

if (!SUPABASE_URL || !/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(PUBLISHABLE_KEY || '')) {
  throw new Error('STAGING_SUPABASE_URL et STAGING_SUPABASE_PUBLISHABLE_KEY (sb_publishable_…) requis dans env');
}
if (SUPABASE_URL !== 'https://mejpriaetwgtcstbgfid.supabase.co') {
  throw new Error('Tests de charge réservés au staging Jolene ; production refusée.');
}

/** Headers publics (lectures publiques + auth flows) : clé publishable, sans Bearer. */
export function anonHeaders() {
  return {
    apikey: PUBLISHABLE_KEY,
    'Content-Type': 'application/json',
  };
}

/** Headers authentifiés : clé publishable + JWT de session de l'utilisateur. */
export function authedHeaders(jwt) {
  if (typeof jwt !== 'string' || !jwt || jwt.startsWith('sb_')) throw new Error('Bearer réservé au jeton de session utilisateur.');
  return {
    apikey: PUBLISHABLE_KEY,
    Authorization: `Bearer ${jwt}`,
    'Content-Type': 'application/json',
  };
}

/**
 * Login Supabase password grant. Retourne {access_token, user} ou null.
 *
 * IMPORTANT : ne pas mettre de tags dynamiques (email) sinon explosion
 * cardinalité métriques k6. On tag par scénario uniquement.
 */
export function login(email, password) {
  const url = `${SUPABASE_URL}/auth/v1/token?grant_type=password`;
  const res = http.post(
    url,
    JSON.stringify({ email, password }),
    { headers: anonHeaders(), tags: { name: 'auth_login' } },
  );
  const ok = check(res, {
    'login 200': (r) => r.status === 200,
    'login has access_token': (r) => {
      try { return !!r.json('access_token'); } catch { return false; }
    },
  });
  if (!ok) return null;
  return res.json();
}

/**
 * Signup Supabase. Retourne {access_token, user} ou null.
 * 100 VUs simultanés : Supabase peut throttler, on accepte 429 comme info.
 */
export function signup(email, password, metadata = {}) {
  const url = `${SUPABASE_URL}/auth/v1/signup`;
  const res = http.post(
    url,
    JSON.stringify({ email, password, data: metadata }),
    { headers: anonHeaders(), tags: { name: 'auth_signup' } },
  );
  check(res, {
    'signup 200/201/429': (r) => [200, 201, 429].includes(r.status),
  });
  if (res.status === 429) return { rateLimited: true, status: 429 };
  if (res.status >= 400) return null;
  return res.json();
}

/** Récupère le JWT du compte test fixe (réutilisable entre runs). */
export function loginTestAccount(role) {
  const password = __ENV.LOAD_TEST_PASSWORD;
  if (!password) throw new Error('LOAD_TEST_PASSWORD requis dans env');
  const email = role === 'SOIGNANT'
    ? 'playwright-soignant@jolene.app'
    : 'playwright-etab@jolene.app';
  return login(email, password);
}

/** E : identité éphémère du run, sans repli vers les comptes fixes de B. */
export function loginDashboardFixture(identite = { userId: __ENV.LOAD_DASHBOARD_USER_ID, email: __ENV.LOAD_DASHBOARD_EMAIL, password: __ENV.LOAD_DASHBOARD_PASSWORD, runId: __ENV.LOAD_TEST_RUN_ID }) {
  const { userId: id, email, password, runId } = identite;
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-a[a-f0-9]{3}-[a-f0-9]{12}$/.test(id || '')
    || email !== `recette-dashboard-${id}@example.invalid` || !password
    || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(runId || '')) {
    throw new Error('Fixture dashboard dédiée au run requise ; aucun repli vers un compte fixe.');
  }
  const session = login(email, password);
  const user = session?.user;
  if (!session?.access_token || user?.id !== id || user.email !== email
    || user.app_metadata?.est_compte_test !== true || user.app_metadata?.is_test_playwright !== true
    || user.app_metadata?.role !== 'SOIGNANT' || user.app_metadata?.load_fixture_kind !== 'DASHBOARD'
    || user.app_metadata?.load_fixture_run !== runId) {
    throw new Error('Login du compte dashboard dédié non confirmé.');
  }
  return session;
}
