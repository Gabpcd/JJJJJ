/**
 * Banc de la fonction Edge `contact-form` : la fonction est regroupée par esbuild, `Deno`, `fetch`
 * et le client Supabase sont simulés. Aucun appel réseau. Le double du client enregistre chaque
 * appel de RPC (ce que la fonction stocke dans `rate_limits`) ; les journaux sont capturés.
 */
import path from 'node:path';
import { build } from 'esbuild';
import { vi } from 'vitest';

export const RACINE = path.resolve(__dirname, '../../../..');
export const ENTREE_CONTACT_FORM = path.join(RACINE, 'supabase/functions/contact-form/index.ts');

type Gestionnaire = (req: Request) => Promise<Response>;
const gestionnaires = new Map<string, Gestionnaire>();

/** État partagé avec le double du client Supabase (lu par le code regroupé). */
interface EtatBanc { appels: { fn: string; args: Record<string, unknown> }[]; reponse: boolean }
const etat = (): EtatBanc => (globalThis as unknown as { __bancContactForm: EtatBanc }).__bancContactForm;

async function charger(entree: string): Promise<Gestionnaire> {
  const deja = gestionnaires.get(entree);
  if (deja) return deja;
  const { outputFiles } = await build({
    entryPoints: [entree], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent',
    plugins: [{
      name: 'double-supabase',
      setup(b) {
        b.onResolve({ filter: /^npm:@supabase\/supabase-js/ }, () => ({ path: 'supabase', namespace: 'double' }));
        b.onLoad({ filter: /.*/, namespace: 'double' }, () => ({
          contents: `export function createClient(){ return { rpc: async (fn, args) => {
            const e = globalThis.__bancContactForm; e.appels.push({ fn, args }); return { data: e.reponse, error: null };
          } }; }`,
          loader: 'js',
        }));
      },
    }],
  });
  let gestionnaire: Gestionnaire | null = null;
  vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: (h: Gestionnaire) => { gestionnaire = h; } });
  await import(`data:text/javascript;base64,${Buffer.from(`${outputFiles[0].text}\n// ${entree}`).toString('base64')}`);
  gestionnaires.set(entree, gestionnaire!);
  return gestionnaire!;
}

export const ENV_BANC: Record<string, string> = {
  SUPABASE_URL: 'https://banc.invalid', SUPABASE_SERVICE_ROLE_KEY: 'cle-banc', RESEND_API_KEY: 'cle-resend-banc',
  TURNSTILE_SECRET_KEY: 'secret-banc',
};

export interface OptionsBanc {
  resendOk?: boolean;
  /** Réponse de `fn_verifier_rate_limit` (false = quota distribué atteint). */
  quotaOk?: boolean;
  /** Adresse IP de la requête ; une adresse au hasard par défaut. */
  ip?: string;
  /** Variables d'environnement remplacées (valeur `undefined` = variable absente). */
  env?: Record<string, string | undefined>;
}

export async function executerContactForm(entree: string, corps: unknown, options: OptionsBanc = {}) {
  const { resendOk = true, quotaOk = true } = options;
  const gestionnaire = await charger(entree);
  const env: Record<string, string | undefined> = { ...ENV_BANC, ...options.env };
  (globalThis as unknown as { __bancContactForm: EtatBanc }).__bancContactForm = { appels: [], reponse: quotaOk };
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] }, serve: () => undefined });
  const journaux: string[] = [];
  for (const niveau of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, niveau).mockImplementation((...args: unknown[]) => { journaux.push(args.map(String).join(' ')); });
  }
  const envois: { url: string; corps: unknown; entetes: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('turnstile')) return new Response(JSON.stringify({ success: true, hostname: 'jolene.app' }));
    envois.push({ url: String(url), corps: JSON.parse(String(init?.body)), entetes: init?.headers as Record<string, string> });
    return new Response('{}', { status: resendOk ? 200 : 500 });
  }));
  const ip = options.ip ?? `203.0.113.${Math.floor(Math.random() * 200)}`;
  const req = new Request('https://banc.invalid/functions/v1/contact-form', {
    method: 'POST', body: JSON.stringify(corps),
    headers: { 'Content-Type': 'application/json', Origin: 'https://jolene.app', 'x-forwarded-for': ip },
  });
  const reponse = await gestionnaire(req);
  return { status: reponse.status, json: await reponse.json(), envois, appels: [...etat().appels], journaux };
}
