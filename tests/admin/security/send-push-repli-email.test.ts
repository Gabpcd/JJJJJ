// send-push : repli e-mail d'un envoi demandé par un jeton d'utilisateur.
//
// Exécute le VRAI handler de supabase/functions/send-push/index.ts (transpilé,
// imports fermés), avec les vrais modules de clés et d'appel de service. La
// base, Supabase Auth, les fournisseurs push et send-email sont simulés : aucun
// réseau.
//
// Règle : un relais serveur n'envoie pas, à la demande d'un utilisateur, un type
// qui lui est fermé. NOTIFICATION_PUSH_FALLBACK est fermé aux jetons
// d'utilisateur dans send-email ; send-push ne le relaie pour eux qu'avec un
// texte tenu côté serveur (TEXTES_REPLI_EMAIL_CLIENTS). La notification push
// elle-même reste permise.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { chargerAppelService, chargerClesSupabase } from '../../helpers/cles-supabase-modules.mjs';

const CHEMIN = 'supabase/functions/send-push/index.ts';
const SOURCE = readFileSync(CHEMIN, 'utf8');

const ETABLISSEMENT = '7e520000-0000-4000-8000-000000000001';
const SOIGNANT = '7e520000-0000-4000-8000-000000000002';
const MEMBRE_ETAB = '7e520000-0000-4000-8000-000000000003';
const ADMIN = '7e520000-0000-4000-8000-000000000004';
const JETON_ETAB = 'jeton-utilisateur-etablissement-simule';
const JETON_ADMIN = 'jeton-utilisateur-admin-simule';
// Valeur factice, assemblée pour ne pas ressembler à une vraie clé aux détecteurs de secrets.
const SECRET_ENV = 'simulation-' + 'cle-secrete-environnement';

/** Les paires (titre, corps) tenues par le serveur, lues dans le source. */
function textesServeur(): Array<[string, string]> {
  const bloc = /const TEXTES_REPLI_EMAIL_CLIENTS[^=]*=\s*Object\.freeze\(\[([\s\S]*?)\]\);/.exec(SOURCE);
  if (!bloc) throw new Error('TEXTES_REPLI_EMAIL_CLIENTS introuvable');
  return [...bloc[1].matchAll(/titre:\s*'([^']*)',\s*corps:\s*'([^']*)'/g)].map(([, t, c]) => [t, c]);
}

type Options = { jetons?: Array<'expire' | 'valide'> };

function banc({ jetons = ['expire'] }: Options = {}) {
  const etat = {
    relais: [] as Array<{ entetes: Record<string, string>; corps: Record<string, unknown> }>,
    pushs: [] as Array<{ title: string; body: string }>,
    finalisations: [] as string[],
    reservations: [] as string[],
  };
  const env: Record<string, string> = {
    SUPABASE_URL: 'https://push-banc.invalid',
    SUPABASE_SERVICE_ROLE_KEY: SECRET_ENV,
    SUPABASE_ANON_KEY: 'sb_publishable_simulation',
  };
  const utilisateurs: Record<string, { userId: string; role: string }> = {
    [JETON_ETAB]: { userId: MEMBRE_ETAB, role: 'ADMIN_ETABLISSEMENT' },
    [JETON_ADMIN]: { userId: ADMIN, role: 'ADMIN_PLATEFORME' },
  };
  const jetonDe = (req: Request) => (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');

  const lignesJetons = jetons.map((statut, i) => ({
    id: `jeton-${i}`, plateforme: 'IOS', token: statut, endpoint: null, p256dh: null, auth_key: null,
  }));
  const requete = (table: string) => {
    const resultat = () => ({ data: table === 'tokens_push' ? lignesJetons : null, error: null });
    const q: any = {
      select: () => q, eq: () => q, in: () => q, update: () => q,
      insert: () => q, maybeSingle: async () => resultat(),
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve().then(resultat).then(ok, ko),
    };
    return q;
  };
  const client = {
    from: requete,
    rpc: async (nom: string, args: Record<string, unknown>) => {
      if (nom === 'fn_mes_permissions_etab') return { data: { etablissement_id: ETABLISSEMENT, permissions: { missions: true } }, error: null };
      if (nom === 'fn_pool_urgence_etablissement') return { data: [{ soignant_id: SOIGNANT }], error: null };
      if (nom === 'fn_verifier_rate_limit' || nom === 'fn_doit_notifier') return { data: true, error: null };
      if (nom === 'fn_reserver_envoi_push_idempotent') etat.reservations.push(String(args.p_idempotency_key));
      if (nom === 'fn_reserver_envoi_push_idempotent') return { data: { statut: 'RESERVE' }, error: null };
      if (nom === 'fn_finaliser_envoi_push_idempotent') { etat.finalisations.push(String(args.p_statut)); return { data: null, error: null }; }
      throw new Error(`RPC inattendue ${nom}`);
    },
  };

  const appelService = chargerAppelService({
    env: (nom: string) => env[nom],
    adminAuth: {
      verifyUserOrServiceRole: async (req: Request) => {
        const u = utilisateurs[jetonDe(req)];
        return u
          ? { ok: true, isServiceRole: false, userId: u.userId, userEmail: null, emailConfirmedAt: 'confirme', role: u.role }
          : { ok: false, status: 401, error: 'Token invalide ou expiré' };
      },
      verifyAdminOrServiceRole: async (req: Request) => jetonDe(req) === JETON_ADMIN
        ? { ok: true, isServiceRole: false, userId: ADMIN, userEmail: null }
        : { ok: false, status: 403, error: 'Admin requis' },
    },
  });

  const modules: Record<string, unknown> = {
    'npm:@supabase/supabase-js@2.99.2': { createClient: () => client },
    'npm:web-push@3.6.7': { default: { setVapidDetails() {}, sendNotification: async () => { throw new Error('non utilisé'); } } },
    '../_shared/apns-client.ts': {
      apnsConfigured: () => true,
      sendApns: async (p: { deviceToken: string; title: string; body: string }) => {
        etat.pushs.push({ title: p.title, body: p.body });
        return p.deviceToken === 'valide' ? { ok: true } : { ok: false, expired: true };
      },
    },
    '../_shared/cors.ts': {
      corsHeaders: () => ({}),
      preflightResponse: () => new Response(null, { status: 204 }),
      jsonResponse: (_req: Request, corps: unknown, status = 200) => Response.json(corps, { status }),
    },
    '../_shared/appel-service.ts': appelService,
    '../_shared/rate-limit.ts': { applyRateLimit: () => false, getClientIp: () => '127.0.0.1' },
    '../_shared/test-account.ts': {
      resolveOperationalTestAccount: async () => ({ ok: true, isTest: false }),
      resolveOperationalTestSource: async () => ({ ok: true, isTest: false }),
    },
    '../_shared/cles-supabase.ts': chargerClesSupabase((nom: string) => env[nom]),
  };

  let handler!: (req: Request) => Promise<Response>;
  const code = ts.transpileModule(SOURCE, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, {
    exports: {}, Request, Response, URL, TextEncoder, Uint8Array, crypto: webcrypto, atob, btoa,
    console: { log() {}, warn() {}, error() {} },
    require: (nom: string) => {
      if (!(nom in modules)) throw new Error(`Import imprévu ${nom}`);
      return modules[nom];
    },
    Deno: { env: { get: (nom: string) => env[nom] }, serve: (h: typeof handler) => { handler = h; } },
    fetch: async (url: string, options: RequestInit) => {
      expect(url).toBe('https://push-banc.invalid/functions/v1/send-email');
      etat.relais.push({
        entetes: Object.fromEntries(new Headers(options.headers).entries()),
        corps: JSON.parse(options.body as string),
      });
      return Response.json({ success: true });
    },
  });

  const appeler = async (bearer: string, titre: string, corps: string, extra: Record<string, unknown> = {}) => {
    const res = await handler(new Request('https://push-banc.invalid/functions/v1/send-push', {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ destinataire_id: SOIGNANT, titre, corps, lien: '/soignant/missions', ...extra }),
    }));
    return { status: res.status, corps: await res.json() as Record<string, unknown> };
  };
  return { appeler, etat };
}

const TEXTE_LIBRE: [string, string] = ['Titre choisi par le client', 'Corps choisi par le client'];

describe('send-push : repli e-mail des envois demandés par un utilisateur', () => {
  it('le serveur tient exactement deux textes', () => {
    expect(textesServeur()).toHaveLength(2);
  });

  for (const [titre, corps] of textesServeur()) {
    it(`texte tenu par le serveur « ${titre} » : repli e-mail envoyé avec ce texte`, async () => {
      const { appeler, etat } = banc();
      const r = await appeler(JETON_ETAB, titre, corps);
      expect(r.status).toBe(200);
      expect(r.corps.email_fallback).toBe(true);
      expect(etat.relais).toHaveLength(1);
      expect(etat.relais[0].corps.type).toBe('NOTIFICATION_PUSH_FALLBACK');
      expect(etat.relais[0].corps.data).toMatchObject({ titre, corps });
      expect(etat.relais[0].entetes.authorization).toBe(`Bearer ${SECRET_ENV}`);
    });
  }

  for (const [nom, jeton] of [['établissement', JETON_ETAB], ['administrateur', JETON_ADMIN]] as const) {
    it(`texte libre d'un ${nom} : push tenté, repli e-mail refusé et nommé`, async () => {
      const { appeler, etat } = banc();
      const r = await appeler(jeton, ...TEXTE_LIBRE);
      expect(r.status).toBe(403);
      expect(r.corps.code).toBe('REPLI_EMAIL_TEXTE_RESERVE');
      expect(r.corps.success).toBe(false);
      expect(etat.pushs).toEqual([{ title: TEXTE_LIBRE[0], body: TEXTE_LIBRE[1] }]);
      expect(etat.relais).toHaveLength(0);
    });
  }

  it('texte libre d\'un utilisateur avec un jeton push valide : notification push livrée', async () => {
    const { appeler, etat } = banc({ jetons: ['valide'] });
    const r = await appeler(JETON_ETAB, ...TEXTE_LIBRE);
    expect(r.status).toBe(200);
    expect(r.corps).toMatchObject({ success: true, sent: 1, email_fallback: false });
    expect(etat.relais).toHaveLength(0);
  });

  it('appel de service : repli e-mail avec le texte de l\'appelant, comme avant', async () => {
    const { appeler, etat } = banc();
    const r = await appeler(SECRET_ENV, ...TEXTE_LIBRE);
    expect(r.status).toBe(200);
    expect(r.corps.email_fallback).toBe(true);
    expect(etat.relais[0].corps.data).toMatchObject({ titre: TEXTE_LIBRE[0], corps: TEXTE_LIBRE[1] });
  });

  it('destinataire sans jeton push : aucun envoi, ni push ni e-mail (inchangé)', async () => {
    const { appeler, etat } = banc({ jetons: [] });
    const r = await appeler(JETON_ETAB, ...textesServeur()[0]);
    expect(r.status).toBe(200);
    expect(r.corps).toMatchObject({ skipped: true, reason: 'no_active_token', email_fallback: false });
    expect(etat.pushs).toHaveLength(0);
    expect(etat.relais).toHaveLength(0);
  });
});

describe('send-push : clé d\'idempotence réservée aux appels de service', () => {
  const CLE = 'externalisation.' + '7e520000-0000-4000-8000-0000000000aa' + '.push';

  for (const [nom, jeton] of [['établissement', JETON_ETAB], ['administrateur', JETON_ADMIN]] as const) {
    it(`jeton d'utilisateur (${nom}) avec idempotency_key : refus nommé, aucune réservation ni envoi`, async () => {
      const { appeler, etat } = banc({ jetons: ['valide'] });
      const r = await appeler(jeton, ...textesServeur()[0], { idempotency_key: CLE });
      expect(r.status).toBe(400);
      expect(r.corps.code).toBe('IDEMPOTENCY_KEY_RESERVEE_SERVICE');
      expect(etat.pushs).toHaveLength(0);
      expect(etat.reservations).toHaveLength(0);
    });
  }

  it('appel de service avec idempotency_key : réservée puis envoyée, comme avant', async () => {
    const { appeler, etat } = banc({ jetons: ['valide'] });
    const r = await appeler(SECRET_ENV, ...TEXTE_LIBRE, { idempotency_key: CLE });
    expect(r.status).toBe(200);
    expect(etat.reservations).toEqual([CLE]);
    expect(etat.pushs).toHaveLength(1);
  });
});

// ── Garde d'inventaire : les appels clients de send-push ─────────────────────

function fichiers(racine: string, extensions: RegExp): string[] {
  const sortie: string[] = [];
  const parcourir = (dossier: string) => {
    for (const nom of readdirSync(dossier)) {
      if (['node_modules', '.build', 'DerivedData', 'Tests'].includes(nom)) continue;
      const chemin = join(dossier, nom);
      if (statSync(chemin).isDirectory()) parcourir(chemin);
      else if (extensions.test(nom) && !/\.(test|spec)\./.test(nom)) sortie.push(chemin);
    }
  };
  parcourir(racine);
  return sortie;
}

const sansCommentaires = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('garde : textes des appels clients de send-push', () => {
  it('chaque appel client porte un texte littéral tenu par le serveur, et chaque texte tenu est appelé', () => {
    const appels: Array<{ fichier: string; titre?: string; corps?: string }> = [];
    for (const fichier of fichiers('src', /\.(ts|tsx)$/)) {
      const source = sansCommentaires(readFileSync(fichier, 'utf8'));
      for (const m of source.matchAll(/send-push/g)) {
        const fenetre = source.slice(m.index, m.index + 400);
        appels.push({
          fichier,
          titre: /titre:\s*'([^']*)'/.exec(fenetre)?.[1],
          corps: /corps:\s*'([^']*)'/.exec(fenetre)?.[1],
        });
      }
    }
    expect(appels.length).toBeGreaterThan(0);
    const tenus = textesServeur().map(([t, c]) => `${t}|${c}`);
    const hors = appels.filter((a) => !a.titre || a.corps === undefined || !tenus.includes(`${a.titre}|${a.corps}`));
    expect(hors).toEqual([]);
    const appeles = new Set(appels.map((a) => `${a.titre}|${a.corps}`));
    expect(tenus.filter((t) => !appeles.has(t))).toEqual([]);
  });

  it('l\'app iOS native n\'appelle pas send-push', () => {
    const appels = fichiers('ios-native', /\.swift$/)
      .filter((f) => /send-push/.test(sansCommentaires(readFileSync(f, 'utf8'))));
    expect(appels).toEqual([]);
  });
});
