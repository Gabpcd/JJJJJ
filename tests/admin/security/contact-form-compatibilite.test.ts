// @vitest-environment node
/**
 * contact-form : l'ancien corps { nom, email, sujet, message }, envoyé par les versions déjà
 * publiées (page /contact, modale, applications), donne la même réponse et le même e-mail
 * qu'avant l'ajout de la demande de rappel (#1267). Les valeurs attendues ont été relevées en
 * exécutant la version de main d'avant (ebaaa4d17) avec ce même banc.
 *
 * Banc : la fonction est regroupée par esbuild, `Deno` et `fetch` sont simulés ; le client
 * Supabase est remplacé par un double dont la RPC de quota répond `true`. Aucun appel réseau.
 */
import path from 'node:path';
import { build } from 'esbuild';
import { afterEach, describe, expect, it, vi } from 'vitest';

const RACINE = path.resolve(__dirname, '../../..');

const gestionnaires = new Map<string, (req: Request) => Promise<Response>>();

async function charger(entree: string): Promise<(req: Request) => Promise<Response>> {
  const deja = gestionnaires.get(entree);
  if (deja) return deja;
  const { outputFiles } = await build({
    entryPoints: [entree], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent',
    plugins: [{
      name: 'double-supabase',
      setup(b) {
        b.onResolve({ filter: /^npm:@supabase\/supabase-js/ }, () => ({ path: 'supabase', namespace: 'double' }));
        b.onLoad({ filter: /.*/, namespace: 'double' }, () => ({
          contents: 'export function createClient(){ return { rpc: async () => ({ data: true, error: null }) }; }', loader: 'js',
        }));
      },
    }],
  });
  let gestionnaire: ((req: Request) => Promise<Response>) | null = null;
  vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: (h: typeof gestionnaire) => { gestionnaire = h; } });
  await import(`data:text/javascript;base64,${Buffer.from(`${outputFiles[0].text}\n// ${entree}`).toString('base64')}`);
  gestionnaires.set(entree, gestionnaire!);
  return gestionnaire!;
}

export async function executerContactForm(entree: string, corps: unknown, { resendOk = true } = {}) {
  const gestionnaire = await charger(entree);
  const env: Record<string, string> = {
    SUPABASE_URL: 'https://banc.invalid', SUPABASE_SERVICE_ROLE_KEY: 'cle-banc', RESEND_API_KEY: 'cle-resend-banc',
    TURNSTILE_SECRET_KEY: 'secret-banc',
  };
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] }, serve: () => undefined });
  const envois: { url: string; corps: unknown; entetes: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('turnstile')) return new Response(JSON.stringify({ success: true, hostname: 'jolene.app' }));
    envois.push({ url: String(url), corps: JSON.parse(String(init?.body)), entetes: init?.headers as Record<string, string> });
    return new Response('{}', { status: resendOk ? 200 : 500 });
  }));
  const req = new Request('https://banc.invalid/functions/v1/contact-form', {
    method: 'POST', body: JSON.stringify(corps),
    headers: { 'Content-Type': 'application/json', Origin: 'https://jolene.app', 'x-forwarded-for': `203.0.113.${Math.floor(Math.random() * 200)}` },
  });
  const reponse = await gestionnaire(req);
  return { status: reponse.status, json: await reponse.json(), envois };
}

const ENTREE = path.join(RACINE, 'supabase/functions/contact-form/index.ts');
const ANCIEN = { nom: 'Recette Jolene', email: 'Recette@Example.invalid', sujet: 'Question\r\nsur les tarifs', message: 'Bonjour <b>Jolene</b>, une question.', turnstileToken: 'jeton' };

afterEach(() => { vi.unstubAllGlobals(); });

describe('contact-form : compatibilité de l\'ancien corps de contact', () => {
  it('même réponse et même e-mail qu\'avant', async () => {
    const r = await executerContactForm(ENTREE, ANCIEN);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ success: true });
    expect(r.envois).toHaveLength(1);
    expect(r.envois[0].url).toBe('https://api.resend.com/emails');
    // Relevé sur la version d'avant (ebaaa4d17), clés dans le même ordre.
    expect(JSON.stringify(r.envois[0].corps)).toBe(JSON.stringify({
      from: 'Formulaire Jolene <bonjour@jolene.app>',
      to: ['support@jolene.app'],
      reply_to: 'recette@example.invalid',
      subject: '[Contact] Question sur les tarifs',
      html: `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:#1E293B">
          <p><strong>De :</strong> Recette Jolene &lt;recette@example.invalid&gt;</p>
          <p><strong>Sujet :</strong> Question sur les tarifs</p>
          <hr style="border:none;border-top:1px solid #eee"/>
          <p style="white-space:pre-wrap">Bonjour &lt;b&gt;Jolene&lt;/b&gt;, une question.</p>
        </div>`,
    }));
  });

  it('mêmes refus qu\'avant : champs invalides, champ piège, panne de l\'envoi', async () => {
    const invalide = await executerContactForm(ENTREE, { ...ANCIEN, email: 'pas-une-adresse' });
    expect([invalide.status, invalide.json, invalide.envois.length]).toEqual([400, { error: 'Nom, email valide et message requis.' }, 0]);
    const piege = await executerContactForm(ENTREE, { ...ANCIEN, hp: 'robot' });
    expect([piege.status, piege.json, piege.envois.length]).toEqual([200, { success: true }, 0]);
    const panne = await executerContactForm(ENTREE, ANCIEN, { resendOk: false });
    expect([panne.status, panne.json]).toEqual([502, { error: 'Envoi impossible, reessayez plus tard.' }]);
  });

  it('demande de rappel : même circuit, objet identifiable, refus détaillé par champ', async () => {
    const ok = await executerContactForm(ENTREE, { type: 'rappel_etablissement', etablissement: 'EHPAD de recette', nom: 'Recette', telephone: '06 12 34 56 78', ville: 'Lyon', page: '/tarifs', turnstileToken: 'jeton' });
    expect([ok.status, ok.json]).toEqual([200, { success: true }]);
    const corps = ok.envois[0].corps as Record<string, unknown>;
    expect(corps.subject).toBe('Demande de rappel établissement — EHPAD de recette (Lyon)');
    expect(corps.to).toEqual(['support@jolene.app']);
    expect(corps).not.toHaveProperty('reply_to');
    const ko = await executerContactForm(ENTREE, { type: 'rappel_etablissement', turnstileToken: 'jeton' });
    expect(ko.status).toBe(400);
    expect(Object.keys((ko.json as { champs: object }).champs).sort()).toEqual(['contact', 'etablissement', 'nom', 'ville']);
    expect(ko.envois).toHaveLength(0);
  });
});
