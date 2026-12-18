// send-email : types fermés par défaut.
//
// Exécute le VRAI handler de supabase/functions/send-email/index.ts (transpilé,
// imports fermés), avec les vrais modules de clés et d'appel de service. Seuls
// la base, Supabase Auth et le fournisseur d'emails sont simulés : aucun réseau.
//
// Règle : un jeton d'utilisateur ne demande que les types de
// TYPES_OUVERTS_AUX_CLIENTS (ou TYPES_OUVERTS_ADMIN pour un administrateur
// plateforme) ; tout autre type est réservé aux appels de service.
import * as commissionEmail from '../../../supabase/functions/_shared/commission-email';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { chargerAppelService, chargerClesSupabase } from '../../helpers/cles-supabase-modules.mjs';
import * as renduServeur from '../../../supabase/functions/send-email/rendu-serveur';
import * as activationEtablissement from '../../../supabase/functions/send-email/activation-etablissement';

const SOURCE = readFileSync('supabase/functions/send-email/index.ts', 'utf8');

const ETABLISSEMENT = '7e510000-0000-4000-8000-000000000001';
const SOIGNANT = '7e510000-0000-4000-8000-000000000002';
const ADMIN = '7e510000-0000-4000-8000-000000000003';
const JETON_SOIGNANT = 'jeton-utilisateur-soignant-simule';
const JETON_ADMIN = 'jeton-utilisateur-admin-simule';
// Clé secrète que les crons lisent dans le Vault (format sb_secret_*), absente de
// l'environnement de la fonction, qui ne porte que la clé historique.
// Valeur factice, assemblée ici pour ne pas ressembler à une vraie clé aux détecteurs de secrets.
const SECRET_VAULT = 'sb_secret_' + 'simulation_vault_cron_000000000';
const SECRET_ENV = 'simulation-cle-secrete-environnement';

type Etat = {
  envois: Array<Record<string, unknown>>;
  lecturesTables: string[];
  lecturesVault: number;
};

function banc() {
  const etat: Etat = { envois: [], lecturesTables: [], lecturesVault: 0 };
  const env: Record<string, string> = {
    SUPABASE_URL: 'https://example.invalid',
    SUPABASE_SERVICE_ROLE_KEY: SECRET_ENV,
    SUPABASE_ANON_KEY: 'sb_publishable_simulation',
    RESEND_API_KEY: 'simulation-fournisseur',
  };

  const utilisateurs: Record<string, { id: string; email: string; app_metadata: Record<string, unknown> }> = {
    [JETON_SOIGNANT]: { id: SOIGNANT, email: 'soignant@example.invalid', app_metadata: { role: 'SOIGNANT' } },
    [JETON_ADMIN]: { id: ADMIN, email: 'admin@example.invalid', app_metadata: { role: 'ADMIN_PLATEFORME' } },
  };

  // Requête PostgREST minimale : chaînable, puis awaitable ou maybeSingle().
  const requete = (table: string) => {
    etat.lecturesTables.push(table);
    let id: unknown;
    const resultat = () => {
      if (table === 'missions') return { data: null, error: null, count: 1 }; // soignant lié par mission
      if (table === 'soignants') return { data: id === SOIGNANT ? { email: 'soignant@example.invalid' } : null, error: null };
      if (table === 'etablissements') return { data: id === ETABLISSEMENT ? { email_contact: 'etablissement@example.invalid' } : null, error: null };
      if (table === 'preferences_notifications') return { data: { canal_email: true }, error: null };
      return { data: null, error: null };
    };
    const q: any = {
      select: () => q, or: () => q, in: () => q, limit: () => q, gte: () => q, order: () => q,
      eq: (_c: string, v: unknown) => { id = v; return q; },
      maybeSingle: async () => resultat(),
      single: async () => resultat(),
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve().then(resultat).then(ok, ko),
      insert: async () => ({ error: null }),
      upsert: async () => ({ error: null }),
    };
    return q;
  };

  const clientHandler = {
    auth: {
      getUser: async (jeton: string) => utilisateurs[jeton]
        ? { data: { user: utilisateurs[jeton] }, error: null }
        : { data: { user: null }, error: { message: 'jeton invalide' } },
    },
    from: requete,
    rpc: async () => ({ data: null, error: null }),
  };

  const appelService = chargerAppelService({
    env: (nom: string) => env[nom],
    // Client du Vault : `fn_lire_secret_cron` rend la clé sb_secret_* des crons.
    createClient: () => ({
      rpc: async (nom: string) => {
        if (nom !== 'fn_lire_secret_cron') throw new Error(`RPC inattendue ${nom}`);
        etat.lecturesVault++;
        return { data: SECRET_VAULT, error: null };
      },
    }),
    // Juge des jetons d'utilisateur simulé : l'admin plateforme est actif.
    adminAuth: {
      verifyAdminOrServiceRole: async (req: Request) => (req.headers.get('Authorization') || '').endsWith(JETON_ADMIN)
        ? { ok: true, isServiceRole: false, userId: ADMIN, userEmail: 'admin@example.invalid' }
        : { ok: false, status: 403, error: 'Admin requis' },
      verifyUserOrServiceRole: async () => ({ ok: false, status: 401, error: 'non utilisé' }),
    },
  });

  const modules: Record<string, unknown> = {
    'npm:@supabase/supabase-js@2.99.2': { createClient: () => clientHandler },
    '../_shared/commission-email.ts': commissionEmail,
    '../_shared/preferences-alertes-email.ts': { verifierPreferencesEvenementsEmail: async () => true },
    '../_shared/rate-limit.ts': { applyRateLimit: () => false, getClientIp: () => '127.0.0.1' },
    '../_shared/appel-service.ts': appelService,
    '../_shared/facturation-email-source.ts': { resolveFacturationEmailSource: async () => ({ ok: true, isTest: false }) },
    '../_shared/invoice-email-staging-test.ts': { admitStagingInvoiceEmail: async () => null },
    '../_shared/test-account.ts': {
      resolveOperationalTestAccount: async () => ({ ok: true, isTest: false }),
      resolveOperationalTestSource: async () => ({ ok: true, isTest: false }),
    },
    '../_shared/cles-supabase.ts': chargerClesSupabase((nom: string) => env[nom]),
    './rendu-serveur.ts': renduServeur,
    './activation-etablissement.ts': activationEtablissement,
  };

  let handler!: (req: Request) => Promise<Response>;
  const code = ts.transpileModule(SOURCE, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, {
    exports: {}, Request, Response, TextEncoder, crypto: webcrypto, atob, btoa,
    console: { log() {}, warn() {}, error() {} },
    require: (nom: string) => {
      if (!(nom in modules)) throw new Error(`Import imprévu ${nom}`);
      return modules[nom];
    },
    Deno: { env: { get: (nom: string) => env[nom] }, serve: (h: typeof handler) => { handler = h; } },
    fetch: async (url: string, options: RequestInit) => {
      expect(url).toBe('https://api.resend.com/emails');
      etat.envois.push(JSON.parse(options.body as string));
      return Response.json({ id: 'envoi-simule' });
    },
  });

  const appeler = (
    type: string,
    entetes: Record<string, string>,
    destinataire = ETABLISSEMENT,
    data: Record<string, unknown> = { numero_contrat: 'CTR-SIMULE', type_contrat: 'CDD', dpae_numero: 'SIMULE0001' },
  ) => handler(
    new Request('https://example.invalid/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...entetes },
      body: JSON.stringify({ type, destinataire_id: destinataire, data }),
    }),
  );
  return { etat, appeler };
}

// Listes lues dans le source de l'Edge (une seule copie).
const liste = (nom: string): string[] => {
  const debut = SOURCE.indexOf(`const ${nom} = new Set([`);
  if (debut < 0) return [];
  return [...SOURCE.slice(debut, SOURCE.indexOf(']);', debut)).matchAll(/'([A-Z0-9_]+)'/g)].map(m => m[1]);
};
const TYPES_CONNUS = liste('ALLOWED_TYPES');
const OUVERTS_CLIENTS = liste('TYPES_OUVERTS_AUX_CLIENTS');
const OUVERTS_ADMIN = liste('TYPES_OUVERTS_ADMIN');
const FERMES = TYPES_CONNUS.filter(t => !OUVERTS_CLIENTS.includes(t) && !OUVERTS_ADMIN.includes(t));

const SOIGNANT_LIE = { Authorization: `Bearer ${JETON_SOIGNANT}` };
const ADMINISTRATEUR = { Authorization: `Bearer ${JETON_ADMIN}` };

describe('send-email : types fermés par défaut', () => {
  it('les listes existent et DPAE_ANNULATION_RAPPEL reste fermé', () => {
    expect(OUVERTS_CLIENTS.length).toBeGreaterThan(0);
    expect(OUVERTS_ADMIN.length).toBeGreaterThan(0);
    expect(FERMES).toContain('DPAE_ANNULATION_RAPPEL');
    for (const t of [...OUVERTS_CLIENTS, ...OUVERTS_ADMIN]) expect(TYPES_CONNUS).toContain(t);
  });

  it('refuse DPAE_ANNULATION_RAPPEL à un utilisateur lié, refus nommé, avant toute lecture', async () => {
    const { etat, appeler } = banc();
    const reponse = await appeler('DPAE_ANNULATION_RAPPEL', SOIGNANT_LIE);
    expect(reponse.status).toBe(403);
    const corps = await reponse.json();
    expect(corps.code).toBe('TYPE_RESERVE_SERVICE');
    expect(corps.error).toContain('DPAE_ANNULATION_RAPPEL');
    expect(etat.envois).toEqual([]);
    expect(etat.lecturesTables).toEqual([]);
  });

  it('refuse DPAE_ANNULATION_RAPPEL à un administrateur plateforme', async () => {
    const { etat, appeler } = banc();
    const reponse = await appeler('DPAE_ANNULATION_RAPPEL', ADMINISTRATEUR);
    expect(reponse.status).toBe(403);
    expect((await reponse.json()).code).toBe('TYPE_RESERVE_SERVICE');
    expect(etat.envois).toEqual([]);
  });

  it('refuse un appel anonyme', async () => {
    const { etat, appeler } = banc();
    expect((await appeler('DPAE_ANNULATION_RAPPEL', {})).status).toBe(401);
    expect(etat.envois).toEqual([]);
  });

  it.each(FERMES)('%s : refusé à un utilisateur lié, sans envoi ni lecture', async type => {
    const { etat, appeler } = banc();
    const reponse = await appeler(type, SOIGNANT_LIE);
    expect(reponse.status).toBe(403);
    expect((await reponse.json()).code).toBe('TYPE_RESERVE_SERVICE');
    expect(etat.envois).toEqual([]);
    expect(etat.lecturesTables).toEqual([]);
  });

  it.each(FERMES)('%s : refusé à un administrateur plateforme', async type => {
    const { etat, appeler } = banc();
    const reponse = await appeler(type, ADMINISTRATEUR);
    expect(reponse.status).toBe(403);
    expect(etat.envois).toEqual([]);
  });

  it.each(OUVERTS_ADMIN.filter(t => !OUVERTS_CLIENTS.includes(t)))('%s : refusé à un utilisateur non administrateur', async type => {
    const { etat, appeler } = banc();
    const reponse = await appeler(type, SOIGNANT_LIE);
    expect(reponse.status).toBe(403);
    expect((await reponse.json()).code).toBe('TYPE_RESERVE_SERVICE');
    expect(etat.envois).toEqual([]);
  });

  it.each(['ADMIN_BROADCAST', 'RAPPEL_DOCUMENTS'])('%s : accepté d\'un administrateur plateforme', async type => {
    const { etat, appeler } = banc();
    const reponse = await appeler(type, ADMINISTRATEUR, ETABLISSEMENT, { subject: 'Essai', body: 'Essai', documents_manquants: ['CNI'] });
    expect(reponse.status).toBe(200);
    expect(etat.envois).toHaveLength(1);
  });

  // Le type passe le filtre, la cible est contrôlée, puis le rendu serveur
  // décide (banc dédié : send-email-rendu-serveur.test.ts).
  it.each(OUVERTS_CLIENTS)('%s : ouvert à un utilisateur lié, cible contrôlée puis rendu serveur', async type => {
    const { etat, appeler } = banc();
    const reponse = await appeler(type, SOIGNANT_LIE, ETABLISSEMENT, { mission_id: 'mission-1', contrat_id: 'contrat-1' });
    const corps = await reponse.json();
    expect(corps.code).not.toBe('TYPE_RESERVE_SERVICE');
    expect(['IDENTIFIANT_REQUIS', 'ENVOI_NON_JUSTIFIE']).toContain(corps.code);
    expect(etat.envois).toEqual([]);
    expect(etat.lecturesTables).toContain('missions');
  });

  it('accepte le Bearer sb_secret_* des crons, reconnu par le Vault (fn_lire_secret_cron)', async () => {
    const { etat, appeler } = banc();
    const reponse = await appeler('DPAE_ANNULATION_RAPPEL', { Authorization: `Bearer ${SECRET_VAULT}` });
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ success: true });
    expect(etat.lecturesVault).toBe(1);
    expect(etat.envois).toHaveLength(1);
    expect(etat.envois[0].to).toEqual(['etablissement@example.invalid']);
  });

  it('accepte la clé secrète des autres Edge (en-têtes d\'appel de service)', async () => {
    const { etat, appeler } = banc();
    const reponse = await appeler('NOTIFICATION_PUSH_FALLBACK', { apikey: SECRET_ENV, Authorization: `Bearer ${SECRET_ENV}` });
    expect(reponse.status).toBe(200);
    expect(etat.envois).toHaveLength(1);
  });
});

describe('send-email : liens des types ouverts aux clients', () => {
  const envoyer = async (type: string, data: Record<string, unknown>) => {
    const { etat, appeler } = banc();
    // Appel de service : le gabarit reçoit les données telles quelles.
    const reponse = await appeler(type, { Authorization: `Bearer ${SECRET_ENV}` }, ETABLISSEMENT, data);
    expect(reponse.status).toBe(200);
    return String(etat.envois[0].html);
  };

  it('PAIEMENT_SOIGNANT_DECLARE garde le chemin relatif envoyé par l\'écran', async () => {
    const html = await envoyer('PAIEMENT_SOIGNANT_DECLARE', { deep_link: '/soignant/mes-gains' });
    expect(html).toContain('href="https://jolene.app/soignant/mes-gains"');
  });

  it.each(['https://example.invalid/page', '//example.invalid/page', 'page-sans-barre', '/chemin avec espace'])(
    'PAIEMENT_SOIGNANT_DECLARE ne garde qu\'un chemin relatif du site (%s)', async deepLink => {
      const html = await envoyer('PAIEMENT_SOIGNANT_DECLARE', { deep_link: deepLink });
      expect(html).toContain('href="https://jolene.app/soignant/mes-gains"');
      expect(html).not.toContain('example.invalid/page');
      expect(html).not.toContain('chemin avec espace');
    });

  it('un identifiant est encodé comme segment de chemin', async () => {
    const html = await envoyer('MISSION_ACCEPTEE_ETABLISSEMENT', { mission_id: 'a/b?c' });
    expect(html).toContain('href="https://jolene.app/etablissement/missions/a%2Fb%3Fc"');
  });
});

// Appels clients de send-email : écrans web (src/, embarqués tels quels dans
// Android 1.0.8 à 1.0.10) et application iOS native (ios-native/, qui n'appelle
// pas send-email). Relevé aux commits de publication : Android 1.0.8 (aafc749be),
// 1.0.9 (546828adb), 1.0.10 et iOS 2.0.1 (c4a848244) appellent les mêmes types
// que main ; aucune entrée n'est donc gardée pour une version publiée seule.
// Une entrée ouverte que plus aucun écran n'appelle doit être retirée, ou
// justifiée ici par la version publiée qui l'appelle encore.
const JUSTIFIES_PAR_VERSION_PUBLIEE: Record<string, string> = {};

describe('send-email : garde des appels clients', () => {
  const lister = (dir: string, out: string[] = []): string[] => {
    for (const nom of readdirSync(dir)) {
      const chemin = join(dir, nom);
      if (statSync(chemin).isDirectory()) {
        if (!['node_modules', '.build', 'DerivedData', 'Tests'].includes(nom)) lister(chemin, out);
      } else if (/\.(ts|tsx|swift)$/.test(nom) && !/\.test\./.test(nom)) out.push(chemin);
    }
    return out;
  };
  const appels = new Map<string, Set<string>>();
  const noter = (type: string, chemin: string) => {
    if (!TYPES_CONNUS.includes(type)) return; // type inconnu : déjà refusé par l'Edge
    if (!appels.has(type)) appels.set(type, new Set());
    appels.get(type)!.add(chemin.slice(process.cwd().length + 1));
  };
  for (const chemin of ['src', 'ios-native'].flatMap(d => lister(resolve(process.cwd(), d)))) {
    if (chemin.endsWith('envoiEmailConfirme.ts')) continue;
    const contenu = readFileSync(chemin, 'utf8');
    const lignes = contenu.split('\n');
    lignes.forEach((ligne, i) => {
      const appel = ligne.includes('send-email') || (ligne.includes('envoyerEmailConfirme(') && !ligne.includes('import'));
      if (!appel) return;
      const fenetre = lignes.slice(Math.max(0, i - 40), i + 40).join('\n');
      for (const m of fenetre.matchAll(/type:\s*'([A-Z][A-Z0-9_]+)'/g)) noter(m[1], chemin);
    });
    // Envoi d'essai d'un modèle choisi dans une table de données fictives.
    const debut = contenu.indexOf('const DONNEES_FICTIVES');
    if (debut >= 0 && contenu.includes('envoyerEmailConfirme(')) {
      const bloc = contenu.slice(debut, contenu.indexOf('\n};', debut));
      for (const m of bloc.matchAll(/^\s+([A-Z][A-Z0-9_]+):\s*\{/gm)) noter(m[1], chemin);
    }
  }
  const estAdmin = (f: string) => /\/(pages|components)\/admin\//.test(f);

  it('relève les appels connus', () => {
    expect(appels.get('CONTRAT_SIGNE')?.size).toBeGreaterThan(0);
    expect(appels.get('ADMIN_BROADCAST')?.size).toBeGreaterThan(0);
  });

  it('tout type appelé par un écran non administrateur est ouvert aux clients', () => {
    const manquants = [...appels].filter(([t, fichiers]) => [...fichiers].some(f => !estAdmin(f)) && !OUVERTS_CLIENTS.includes(t))
      .map(([t, f]) => `${t} (${[...f].join(', ')})`);
    expect(manquants).toEqual([]);
  });

  it('tout type appelé par une page d\'administration est ouvert aux clients ou à l\'administration', () => {
    const manquants = [...appels].filter(([t]) => !OUVERTS_CLIENTS.includes(t) && !OUVERTS_ADMIN.includes(t))
      .map(([t, f]) => `${t} (${[...f].join(', ')})`);
    expect(manquants).toEqual([]);
  });

  it('aucune entrée ouverte n\'est orpheline (sauf version publiée justifiée)', () => {
    const orphelins = [...OUVERTS_CLIENTS, ...OUVERTS_ADMIN]
      .filter(t => !appels.has(t) && !JUSTIFIES_PAR_VERSION_PUBLIEE[t]);
    expect(orphelins).toEqual([]);
  });

  it('un type ouvert aux clients est appelé par un écran non administrateur', () => {
    const adminSeulement = OUVERTS_CLIENTS
      .filter(t => appels.has(t) && [...appels.get(t)!].every(estAdmin) && !JUSTIFIES_PAR_VERSION_PUBLIEE[t]);
    expect(adminSeulement).toEqual([]);
  });
});

