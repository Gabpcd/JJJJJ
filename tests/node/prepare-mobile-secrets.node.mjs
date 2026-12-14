import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  EXPECTED_ANDROID_PACKAGE,
  EXPECTED_FIREBASE_PROJECT_ID,
  EXPECTED_SUPABASE_PROJECT_REF,
  EXPECTED_SUPABASE_URL,
  validateGoogleServices,
  validatePublicMobileConfiguration,
  validateStripeConfiguration,
  validateSupabaseConfiguration,
} from '../../scripts/prepare-mobile-secrets.mjs';

function jwt(payload) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;
}

// Forme de la clé anon legacy du projet de production (signature factice) : admise jusqu'au
// lot E des clés d'API, refusée depuis (docs/MIGRATION_CLES_API_SUPABASE.md § 3.4).
const legacyAnonKey = jwt({
  iss: 'supabase',
  role: 'anon',
  ref: EXPECTED_SUPABASE_PROJECT_REF,
  exp: Math.floor(Date.now() / 1000) + 3600,
});

const runtimeClientWithModernKey = readFileSync(
  new URL('../../src/integrations/supabase/client.ts', import.meta.url),
  'utf8',
);
const publicRuntimeClientWithModernKey = readFileSync(
  new URL('../../src/integrations/supabase/public-client.ts', import.meta.url),
  'utf8',
);
const productionModernKey = runtimeClientWithModernKey.match(
  /sb_publishable_[A-Za-z0-9_-]{16,}/,
)?.[0];
assert.ok(productionModernKey, 'la clé publique moderne de production doit exister dans le fallback du client');

const validEnvironment = {
  MOBILE_BUILD_PROFILE: 'store',
  VITE_ENV: 'production',
  VITE_STRIPE_PUBLISHABLE_KEY: `pk_live_${'a'.repeat(24)}`,
  VITE_SUPABASE_URL: EXPECTED_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: productionModernKey,
  VITE_SENTRY_DSN: 'https://public@o123.ingest.sentry.io/456',
};

const validRuntimeClient = `
  const SUPABASE_URL = "${EXPECTED_SUPABASE_URL}";
  const SUPABASE_PUBLISHABLE_KEY = "${productionModernKey}";
`;

const validGoogleServices = {
  project_info: {
    project_number: '123456789',
    project_id: EXPECTED_FIREBASE_PROJECT_ID,
  },
  client: [
    {
      client_info: {
        mobilesdk_app_id: '1:123456789:android:abcdef0123456789',
        android_client_info: { package_name: EXPECTED_ANDROID_PACKAGE },
      },
      api_key: [{ current_key: 'public-firebase-api-key' }],
    },
  ],
};

test('accepte une configuration publique de production complète', () => {
  assert.equal(validatePublicMobileConfiguration(validEnvironment, validRuntimeClient), true);
  assert.equal(validateGoogleServices(validGoogleServices), true);
});

test('un build mobile ne dépend pas de Cloudflare Turnstile', () => {
  assert.equal(validatePublicMobileConfiguration({
    ...validEnvironment,
    VITE_TURNSTILE_SITE_KEY: undefined,
  }, validRuntimeClient), true);

  const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.match(packageJson.scripts['build:mobile'], /VITE_NATIVE_BUILD=true/);
  assert.match(packageJson.scripts['build:mobile'], /VITE_TURNSTILE_SITE_KEY=/);
});

test('refuse une clé Stripe absente ou de test dans un build store', () => {
  assert.throws(
    () => validateStripeConfiguration({ MOBILE_BUILD_PROFILE: 'store' }),
    /VITE_STRIPE_PUBLISHABLE_KEY manquante/,
  );
  assert.throws(
    () => validateStripeConfiguration({
      MOBILE_BUILD_PROFILE: 'store',
      ALLOW_NON_LIVE_STRIPE_KEY: '1',
      VITE_STRIPE_PUBLISHABLE_KEY: `pk_test_${'b'.repeat(24)}`,
    }),
    /clé publiable Stripe live/,
  );
});

test('autorise une clé Stripe test uniquement avec le double opt-in développement', () => {
  const key = `pk_test_${'c'.repeat(24)}`;
  assert.throws(
    () => validateStripeConfiguration({ MOBILE_BUILD_PROFILE: 'development', VITE_STRIPE_PUBLISHABLE_KEY: key }),
    /ALLOW_NON_LIVE_STRIPE_KEY=1/,
  );
  assert.equal(validateStripeConfiguration({
    MOBILE_BUILD_PROFILE: 'development',
    ALLOW_NON_LIVE_STRIPE_KEY: '1',
    VITE_STRIPE_PUBLISHABLE_KEY: key,
  }), true);
});

test('refuse une URL, une clé ou un client Supabase d’un autre projet', () => {
  assert.throws(
    () => validateSupabaseConfiguration({
      VITE_SUPABASE_URL: 'https://example.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: productionModernKey,
    }, validRuntimeClient),
    /projet Supabase de production/,
  );

  const wrongProjectModernKey = `sb_publishable_${'other_project'.padEnd(32, '_')}`;
  assert.throws(
    () => validateSupabaseConfiguration(
      validEnvironment,
      validRuntimeClient.replace(productionModernKey, wrongProjectModernKey),
    ),
    /configuration Supabase embarquée/,
  );

  assert.throws(
    () => validateSupabaseConfiguration({
      VITE_SUPABASE_URL: EXPECTED_SUPABASE_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: wrongProjectModernKey,
    }, runtimeClientWithModernKey),
    (error) => {
      assert.match(error.message, /clé publique du projet de production/);
      assert.equal(error.message.includes(wrongProjectModernKey), false);
      return true;
    },
  );
});

test('accepte uniquement la clé sb_publishable exacte de production', () => {
  assert.equal(validateSupabaseConfiguration({
    VITE_SUPABASE_URL: EXPECTED_SUPABASE_URL,
    VITE_SUPABASE_PUBLISHABLE_KEY: productionModernKey,
  }, runtimeClientWithModernKey), true);
  assert.equal(validateSupabaseConfiguration({
    VITE_SUPABASE_URL: EXPECTED_SUPABASE_URL,
    VITE_SUPABASE_PUBLISHABLE_KEY: productionModernKey,
  }, publicRuntimeClientWithModernKey), true);
});

test('refuse la clé anon legacy, même celle du projet de production', () => {
  const autreProjet = jwt({ iss: 'supabase', role: 'anon', ref: 'anotherprojectref1234', exp: 4_000_000_000 });
  const issuerFalsifie = jwt({ iss: 'supaabase', role: 'anon', ref: EXPECTED_SUPABASE_PROJECT_REF, exp: 4_000_000_000 });
  const expiree = jwt({ iss: 'supabase', role: 'anon', ref: EXPECTED_SUPABASE_PROJECT_REF, exp: 1 });

  for (const key of [legacyAnonKey, autreProjet, issuerFalsifie, expiree]) {
    for (const runtimeClient of [
      validRuntimeClient.replace(productionModernKey, key),
      runtimeClientWithModernKey,
      publicRuntimeClientWithModernKey,
    ]) {
      assert.throws(
        () => validateSupabaseConfiguration({
          VITE_SUPABASE_URL: EXPECTED_SUPABASE_URL,
          VITE_SUPABASE_PUBLISHABLE_KEY: key,
        }, runtimeClient),
        (error) => {
          assert.match(error.message, /clé anon legacy, refusée dans une archive mobile/);
          assert.match(error.message, /docs\/MIGRATION_CLES_API_SUPABASE\.md § 3\.4/);
          assert.match(error.message, /sb_publishable_…/);
          assert.equal(error.message.includes(key), false);
          return true;
        },
      );
    }
  }

  // Le refus vaut pour le build complet, pas seulement pour la fonction isolée.
  assert.throws(
    () => validatePublicMobileConfiguration(
      { ...validEnvironment, VITE_SUPABASE_PUBLISHABLE_KEY: legacyAnonKey },
      validRuntimeClient.replace(productionModernKey, legacyAnonKey),
    ),
    /clé anon legacy/,
  );
});

test('refuse toute clé qui n’est pas une clé publishable', () => {
  const autresFormes = [
    jwt({ iss: 'supabase', role: 'authenticated', ref: EXPECTED_SUPABASE_PROJECT_REF, exp: 4_000_000_000 }),
    'pas-une-cle-supabase',
    `SB_PUBLISHABLE_${'x'.repeat(24)}`,
    ` sb_publishable${'x'.repeat(24)}`,
    'eyJ.pas.un-jeton',
  ];

  for (const key of autresFormes) {
    assert.throws(
      () => validateSupabaseConfiguration({
        VITE_SUPABASE_URL: EXPECTED_SUPABASE_URL,
        VITE_SUPABASE_PUBLISHABLE_KEY: key,
      }, runtimeClientWithModernKey),
      (error) => {
        assert.match(error.message, /doit être la clé publishable de production/);
        assert.match(error.message, /docs\/MIGRATION_CLES_API_SUPABASE\.md § 3\.4/);
        assert.equal(error.message.includes(key.trim()), false);
        return true;
      },
    );
  }

  assert.throws(
    () => validateSupabaseConfiguration({
      VITE_SUPABASE_URL: EXPECTED_SUPABASE_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_trop-court',
    }, runtimeClientWithModernKey),
    /format invalide/,
  );
});

test('validate-pr.yml : l’étape « Garde de livraison mobile » exécute ces tests', () => {
  // Sans cette ligne, le refus de la clé anon ne serait tenu par aucune CI : le préflight ne tourne
  // que dans un build Android, lancé à la main.
  const workflow = readFileSync(new URL('../../.github/workflows/validate-pr.yml', import.meta.url), 'utf8');
  const etape = workflow.slice(workflow.indexOf('- name: Garde de livraison mobile'));
  // L'étape s'arrête à l'étape suivante ou, si elle est la dernière du job, au job suivant :
  // la commande d'une autre étape ou d'un autre job ne doit jamais satisfaire ce test.
  const finEtape = etape.indexOf('\n      - name:');
  const corpsEtape = finEtape === -1 ? etape.split(/\n {2}\S/)[0] : etape.slice(0, finEtape);
  const commande = corpsEtape.split('\n').find((ligne) => /^\s+run: node --test /.test(ligne));
  assert.ok(commande, 'la commande node --test de la garde de livraison mobile est introuvable');
  assert.ok(
    commande.split(/\s+/).includes('tests/node/prepare-mobile-secrets.node.mjs'),
    'tests/node/prepare-mobile-secrets.node.mjs doit figurer dans la commande de la garde de livraison mobile',
  );
});

test('le document cité par le refus décrit bien le lot E', () => {
  const document = readFileSync(new URL('../../docs/MIGRATION_CLES_API_SUPABASE.md', import.meta.url), 'utf8');
  assert.equal(
    /^### 3\.4 Lot E tel que livré/m.test(document),
    true,
    'le § 3.4 cité par le refus du préflight mobile doit exister dans docs/MIGRATION_CLES_API_SUPABASE.md',
  );
});

test('refuse une clé Supabase serveur dans le bundle mobile', () => {
  assert.throws(
    () => validateSupabaseConfiguration({
      VITE_SUPABASE_URL: EXPECTED_SUPABASE_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: `sb_secret_${'x'.repeat(24)}`,
    }, validRuntimeClient),
    /clé serveur interdite/,
  );
  // Une clé de service legacy (JWT) ne contient pas « service_role » en clair : son rôle est lu
  // dans la charge utile, et le refus la nomme clé serveur plutôt que clé de mauvais format.
  assert.throws(
    () => validateSupabaseConfiguration({
      VITE_SUPABASE_URL: EXPECTED_SUPABASE_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: jwt({ iss: 'supabase', role: 'service_role', ref: EXPECTED_SUPABASE_PROJECT_REF }),
    }, validRuntimeClient),
    /clé serveur interdite/,
  );
});

test('refuse un google-services.json rattaché à un autre package', () => {
  const wrongPackage = structuredClone(validGoogleServices);
  wrongPackage.client[0].client_info.android_client_info.package_name = 'app.soin.direct';
  assert.throws(() => validateGoogleServices(wrongPackage), new RegExp(EXPECTED_ANDROID_PACKAGE.replace('.', '\\.')));
});

test('les erreurs de validation ne recopient jamais la valeur fournie', () => {
  const sensitiveMarker = 'pk_test_SENSITIVE_MARKER_123456789';
  assert.throws(
    () => validateStripeConfiguration({
      MOBILE_BUILD_PROFILE: 'store',
      VITE_STRIPE_PUBLISHABLE_KEY: sensitiveMarker,
    }),
    (error) => {
      assert.equal(error.message.includes(sensitiveMarker), false);
      return true;
    },
  );
});
