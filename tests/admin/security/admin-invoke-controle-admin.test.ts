// admin-invoke : même contrôle d'administrateur que les cibles qu'il appelle.
//
// Exécute le VRAI handler de supabase/functions/admin-invoke/index.ts (transpilé,
// imports fermés), avec les vrais `_shared/appel-service.ts`, `admin-auth.ts` et
// `cles-supabase.ts`. Supabase Auth, la base et la cible sont simulés : aucun
// réseau.
//
// Règle : un relais serveur n'envoie pas, à la demande d'un utilisateur, ce qui
// lui serait refusé en appel direct. admin-invoke appelle sa cible avec la clé
// de service ; il exige donc le contrôle partagé verifyAdminOrServiceRole
// (e-mail confirmé, equipe_admin actif à accès complet).
import * as maskSensitive from '../../../supabase/functions/_shared/mask-sensitive';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { chargerAppelService, chargerClesSupabase } from '../../helpers/cles-supabase-modules.mjs';

const transpiler = (chemin: string) => ts.transpileModule(readFileSync(chemin, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const SOURCE = transpiler('supabase/functions/admin-invoke/index.ts');
const SOURCE_ADMIN_AUTH = transpiler('supabase/functions/_shared/admin-auth.ts');

// Valeurs factices, assemblées pour ne pas ressembler à de vraies clés aux détecteurs de secrets.
const SECRET_ENV = 'simulation-' + 'cle-secrete-environnement';
const SEL = 'simulation-' + 'sel-confirmation';
const GROUPES_COMPLETS = ['Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances',
  'Messagerie', 'Conformité & Technique', 'Fondateur'];

type Compte = {
  id: string;
  role: string;
  confirme: boolean;
  equipe: { actif: boolean; acces_groupes: string[] } | null;
};
const COMPTES: Record<string, Compte> = {
  'jeton-admin-complet': {
    id: '7e530000-0000-4000-8000-000000000001', role: 'ADMIN_PLATEFORME', confirme: true,
    equipe: { actif: true, acces_groupes: GROUPES_COMPLETS },
  },
  'jeton-admin-partiel': {
    id: '7e530000-0000-4000-8000-000000000002', role: 'ADMIN_PLATEFORME', confirme: true,
    equipe: { actif: true, acces_groupes: ['Dashboard', 'Missions'] },
  },
  'jeton-admin-inactif': {
    id: '7e530000-0000-4000-8000-000000000003', role: 'ADMIN_PLATEFORME', confirme: true,
    equipe: { actif: false, acces_groupes: GROUPES_COMPLETS },
  },
  'jeton-admin-hors-equipe': {
    id: '7e530000-0000-4000-8000-000000000004', role: 'ADMIN_PLATEFORME', confirme: true, equipe: null,
  },
  'jeton-admin-non-confirme': {
    id: '7e530000-0000-4000-8000-000000000005', role: 'ADMIN_PLATEFORME', confirme: false,
    equipe: { actif: true, acces_groupes: GROUPES_COMPLETS },
  },
  'jeton-soignant': {
    id: '7e530000-0000-4000-8000-000000000006', role: 'SOIGNANT', confirme: true, equipe: null,
  },
};

function banc(options: { sansSel?: boolean } = {}) {
  const etat = { cibles: [] as Array<{ url: string; corps: unknown }>, audits: 0 };
  const env: Record<string, string> = {
    SUPABASE_URL: 'https://invoke-banc.invalid',
    SUPABASE_SERVICE_ROLE_KEY: SECRET_ENV,
    SUPABASE_ANON_KEY: 'sb_publishable_simulation',
    ...(options.sansSel ? {} : { ADMIN_INVOKE_SALT: SEL }),
  };
  const utilisateur = (jeton: string) => {
    const c = COMPTES[jeton];
    return c && {
      id: c.id, email: `${c.role.toLowerCase()}@example.invalid`, app_metadata: { role: c.role },
      email_confirmed_at: c.confirme ? '2026-01-01T00:00:00Z' : null,
    };
  };

  const requete = (table: string) => {
    let id: unknown;
    const resultat = () => {
      if (table === 'equipe_admin') {
        const c = Object.values(COMPTES).find((x) => x.id === id);
        return { data: c?.equipe ?? null, error: null };
      }
      if (table === 'admin_invocations') return { data: { id: 'invocation-simulee' }, error: null, count: 0 };
      return { data: null, error: null };
    };
    const q: any = {
      select: () => q, gte: () => q, update: () => q,
      eq: (colonne: string, v: unknown) => { if (colonne === 'user_id') id = v; return q; },
      insert: () => { etat.audits++; return q; },
      single: async () => resultat(), maybeSingle: async () => resultat(),
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve().then(resultat).then(ok, ko),
    };
    return q;
  };
  const client = {
    auth: {
      getUser: async (jeton: string) => {
        const u = utilisateur(jeton);
        return u ? { data: { user: u }, error: null } : { data: { user: null }, error: { message: 'jeton invalide' } };
      },
    },
    from: requete,
    rpc: async () => ({ data: null, error: null }),
  };
  const supabaseJs = { createClient: () => client };

  // Le vrai admin-auth.ts, sur le même Auth et la même base simulés.
  const adminAuth: Record<string, unknown> = {};
  runInNewContext(SOURCE_ADMIN_AUTH, {
    exports: adminAuth, Date, console: { log() {}, warn() {}, error() {} },
    Deno: { env: { get: (nom: string) => env[nom] } },
    require: (nom: string) => {
      expect(nom).toBe('npm:@supabase/supabase-js@2.99.2');
      return supabaseJs;
    },
  });

  const modules: Record<string, unknown> = {
    'npm:@supabase/supabase-js@2': supabaseJs,
    '../_shared/mask-sensitive.ts': maskSensitive,
    '../_shared/cors.ts': { corsHeaders: () => ({}), preflightResponse: () => new Response(null, { status: 204 }) },
    '../_shared/cles-supabase.ts': chargerClesSupabase((nom: string) => env[nom]),
    '../_shared/appel-service.ts': chargerAppelService({ env: (nom: string) => env[nom], createClient: () => client, adminAuth }),
  };

  let handler!: (req: Request) => Promise<Response>;
  runInNewContext(SOURCE, {
    exports: {}, Request, Response, TextEncoder, Uint8Array, Date, Math, JSON, crypto: webcrypto,
    console: { log() {}, warn() {}, error() {} },
    require: (nom: string) => {
      if (!(nom in modules)) throw new Error(`Import imprévu ${nom}`);
      return modules[nom];
    },
    Deno: { env: { get: (nom: string) => env[nom] }, serve: (h: typeof handler) => { handler = h; } },
    fetch: async (url: string, options: RequestInit) => {
      etat.cibles.push({ url, corps: JSON.parse(options.body as string) });
      return Response.json({ success: true });
    },
  });

  const appeler = async (jeton: string, dryRun = false) => {
    const c = COMPTES[jeton];
    const minute = Math.floor(Date.now() / 60000);
    const confirmation = createHash('sha256').update(`${c?.id ?? 'inconnu'}:${minute}:${SEL}`).digest('hex');
    const res = await handler(new Request('https://invoke-banc.invalid/functions/v1/admin-invoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${jeton}`, 'X-Admin-Confirm': confirmation, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target_function: 'send-email', reason: 'banc', dry_run: dryRun,
        target_payload: { type: 'ADMIN_BROADCAST', destinataire_id: '7e530000-0000-4000-8000-0000000000ff' },
      }),
    }));
    return { status: res.status, corps: await res.json() as Record<string, unknown> };
  };
  return { appeler, etat };
}

describe('admin-invoke : contrôle d\'administrateur partagé', () => {
  it('administrateur à accès complet : la cible est appelée, comme avant', async () => {
    const { appeler, etat } = banc();
    const r = await appeler('jeton-admin-complet');
    expect(r.status).toBe(200);
    expect(etat.cibles).toEqual([{
      url: 'https://invoke-banc.invalid/functions/v1/send-email',
      corps: { type: 'ADMIN_BROADCAST', destinataire_id: '7e530000-0000-4000-8000-0000000000ff' },
    }]);
  });

  it('administrateur à accès complet : dry_run inchangé, aucun appel de la cible', async () => {
    const { appeler, etat } = banc();
    const r = await appeler('jeton-admin-complet', true);
    expect(r.status).toBe(200);
    expect(r.corps.dry_run).toBe(true);
    expect(etat.cibles).toHaveLength(0);
  });

  for (const [jeton, erreur] of [
    ['jeton-admin-partiel', 'Acces administrateur complet requis'],
    ['jeton-admin-inactif', 'Acces administrateur complet requis'],
    ['jeton-admin-hors-equipe', 'Acces administrateur complet requis'],
    ['jeton-admin-non-confirme', 'Compte administrateur non confirme'],
  ] as const) {
    it(`${jeton.replace('jeton-', '')} : refusé avant tout audit ni appel de la cible`, async () => {
      const { appeler, etat } = banc();
      const r = await appeler(jeton);
      expect(r.status).toBe(403);
      expect(r.corps.error).toBe(erreur);
      expect(etat.cibles).toHaveLength(0);
      expect(etat.audits).toBe(0);
    });
  }

  it('sel de confirmation absent : appel refusé (500), aucune valeur de repli', async () => {
    const { appeler, etat } = banc({ sansSel: true });
    const r = await appeler('jeton-admin-complet');
    expect(r.status).toBe(500);
    expect(r.corps.error).toBe('Configuration serveur incomplète : ADMIN_INVOKE_SALT absent (docs/admin-invoke.md)');
    expect(etat.cibles).toHaveLength(0);
    expect(etat.audits).toBe(0);
    // La source ne porte plus de sel de repli, et le script d'exploitation non plus.
    for (const chemin of ['supabase/functions/admin-invoke/index.ts', 'scripts/test-generate-invoice.ts']) {
      expect(readFileSync(chemin, 'utf8')).not.toMatch(/ADMIN_INVOKE_SALT['"]?\)?\s*\|\|\s*['"][^'"]+['"]/);
    }
  });

  it('non-administrateur et jeton inconnu : refus inchangés', async () => {
    const { appeler, etat } = banc();
    expect((await appeler('jeton-soignant')).status).toBe(403);
    expect((await appeler('jeton-inconnu')).status).toBe(401);
    expect(etat.cibles).toHaveLength(0);
  });
});
