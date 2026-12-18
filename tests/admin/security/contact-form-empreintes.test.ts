// @vitest-environment node
/**
 * contact-form : les clés de quota (IP, e-mail, téléphone) sont des empreintes HMAC à clé serveur,
 * en base (`rate_limits`, via `fn_verifier_rate_limit`) comme dans le quota mémoire de l'instance.
 * La politique de confidentialité (§ 2.7) dit que l'empreinte « ne permet pas de lire ces
 * données » : un condensat sans clé d'une IP ou d'un numéro se retrouve par essais.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleEmpreinteDepuis, empreinteQuota } from '../../../supabase/functions/_shared/empreinte-quota';
import { ENTREE_CONTACT_FORM as ENTREE, RACINE, executerContactForm } from './helpers/banc-contact-form';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const CONTACT = { nom: 'Recette Jolene', email: 'recette@example.invalid', sujet: 'Question', message: 'Bonjour, une question.', turnstileToken: 'jeton' };
const RAPPEL = { type: 'rappel_etablissement', etablissement: 'EHPAD de recette', nom: 'Recette', telephone: '06 12 34 56 78', ville: 'Lyon', page: '/tarifs', turnstileToken: 'jeton' };
let compteurIp = 0;
const ipNeuve = () => `198.51.100.${(compteurIp += 1)}`;
const sha256Tronque = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 32);

describe('empreinte à clé (module partagé)', () => {
  it('même clé et même entrée : même empreinte ; deux clés : deux empreintes', async () => {
    const a = await cleEmpreinteDepuis('', 'secret-projet-a');
    const b = await cleEmpreinteDepuis('', 'secret-projet-b');
    expect(a && b).toBeTruthy();
    const e1 = await empreinteQuota(a!, 'ip', '203.0.113.7');
    expect(await empreinteQuota(a!, 'ip', '203.0.113.7')).toBe(e1);
    expect(e1).toMatch(/^[0-9a-f]{32}$/);
    expect(await empreinteQuota(b!, 'ip', '203.0.113.7')).not.toBe(e1);
    // Ni le condensat sans clé d'avant, ni la même empreinte pour un autre type d'identifiant.
    expect(e1).not.toBe(sha256Tronque('203.0.113.7'));
    expect(await empreinteQuota(a!, 'contact', '203.0.113.7')).not.toBe(e1);
  });

  it('le secret dédié prend le pas sur la clé dérivée du projet', async () => {
    const derivee = await cleEmpreinteDepuis('', 'secret-projet');
    const dediee = await cleEmpreinteDepuis('secret-dedie', 'secret-projet');
    expect(await empreinteQuota(dediee!, 'contact', 'x')).not.toBe(await empreinteQuota(derivee!, 'contact', 'x'));
    expect(await empreinteQuota(dediee!, 'contact', 'x'))
      .toBe(await empreinteQuota((await cleEmpreinteDepuis('secret-dedie', 'autre-projet'))!, 'contact', 'x'));
  });

  it('sans aucun secret : pas de clé', async () => {
    expect(await cleEmpreinteDepuis('', '')).toBeNull();
    expect(await cleEmpreinteDepuis('  ', '  ')).toBeNull();
  });
});

describe('contact-form : ce qui est stocké et journalisé', () => {
  it('message de contact : rate_limits ne reçoit que des empreintes à clé, ni IP ni e-mail en clair, ni condensat sans clé', async () => {
    const ip = ipNeuve();
    const r = await executerContactForm(ENTREE, CONTACT, { ip });
    expect(r.status).toBe(200);
    expect(r.appels.map((a) => a.args.p_action)).toEqual(['edge_contact_email', 'edge_contact_ip']);
    for (const { args } of r.appels) {
      const cle = String(args.p_cle);
      expect(cle).toMatch(/^[0-9a-f]{32}$/);
      expect(cle).not.toContain(ip);
      expect(cle).not.toContain('recette');
      expect([sha256Tronque(ip), sha256Tronque(CONTACT.email)]).not.toContain(cle);
    }
    const texte = r.journaux.join('\n');
    expect(texte).not.toContain(ip);
    expect(texte).not.toContain(CONTACT.email);
  });

  it('demande de rappel par téléphone : le numéro n\'apparaît ni en clair ni en condensat sans clé', async () => {
    const r = await executerContactForm(ENTREE, RAPPEL, { ip: ipNeuve() });
    expect(r.status).toBe(200);
    const cle = String(r.appels.find((a) => a.args.p_action === 'edge_contact_email')!.args.p_cle);
    expect(cle).not.toContain('612345678');
    expect(cle).not.toBe(sha256Tronque('tel:+33612345678'));
    expect(r.journaux.join('\n')).not.toContain('612345678');
  });

  it('la même IP et le même contact donnent les mêmes empreintes d\'une demande à l\'autre (quota cumulé)', async () => {
    const ip = ipNeuve();
    const corps = { ...CONTACT, email: 'stable@example.invalid' };
    const r1 = await executerContactForm(ENTREE, corps, { ip });
    const r2 = await executerContactForm(ENTREE, corps, { ip });
    expect(r2.appels.map((a) => a.args.p_cle)).toEqual(r1.appels.map((a) => a.args.p_cle));
  });

  it('autre clé serveur (secret dédié posé) : autres empreintes pour la même IP et le même contact', async () => {
    const ip = ipNeuve();
    const corps = { ...CONTACT, email: 'cle@example.invalid' };
    const sans = await executerContactForm(ENTREE, corps, { ip });
    const avec = await executerContactForm(ENTREE, corps, { ip, env: { CONTACT_FORM_EMPREINTE_CLE: 'secret-dedie-banc' } });
    expect(avec.status).toBe(200);
    const parAction = (r: typeof sans) => Object.fromEntries(r.appels.map((a) => [a.args.p_action, a.args.p_cle]));
    expect(parAction(avec).edge_contact_email).not.toBe(parAction(sans).edge_contact_email);
    expect(parAction(avec).edge_contact_ip).not.toBe(parAction(sans).edge_contact_ip);
  });

  it('aucune clé disponible : refus explicite, journal sans donnée personnelle, aucun quota ni envoi', async () => {
    const ip = ipNeuve();
    const r = await executerContactForm(ENTREE, CONTACT, {
      ip, env: { SUPABASE_SERVICE_ROLE_KEY: undefined, SUPABASE_SECRET_KEYS: undefined, CONTACT_FORM_EMPREINTE_CLE: undefined },
    });
    expect([r.status, r.json]).toEqual([503, { error: 'Service temporairement indisponible.' }]);
    expect(r.appels).toHaveLength(0);
    expect(r.envois).toHaveLength(0);
    expect(r.journaux.join('\n')).toContain("cle d'empreinte de quota indisponible");
    expect(r.journaux.join('\n')).not.toContain(ip);
  });

  it('le quota mémoire de l\'instance est indexé par l\'empreinte, jamais par l\'IP ou le contact', () => {
    const source = readFileSync(path.join(RACINE, 'supabase/functions/contact-form/index.ts'), 'utf8');
    const appels = source.match(/(?:applyRateLimit|appliquerQuotaMemoire)\([^)]*\)/g) ?? [];
    expect(appels).toEqual([
      "appliquerQuotaMemoire('contact-form', ipEmpreinte, { max: 3, fenetreMs: 60 * 60_000 })",
      "appliquerQuotaMemoire('contact-form-email', contactEmpreinte, { max: 3, fenetreMs: FENETRE_QUOTA_CONTACT_SECONDES * 1000 })",
    ]);
    expect(source).not.toMatch(/crypto\.subtle\.digest/);
  });
});

describe('contact-form : quotas toujours appliqués', () => {
  it('IP : la quatrième demande de l\'heure depuis la même adresse est refusée', async () => {
    const ip = ipNeuve();
    for (let n = 1; n <= 3; n += 1) {
      expect((await executerContactForm(ENTREE, { ...CONTACT, email: `ip${n}-${ip}@example.invalid` }, { ip })).status).toBe(200);
    }
    const refus = await executerContactForm(ENTREE, { ...CONTACT, email: `ip4-${ip}@example.invalid` }, { ip });
    expect([refus.status, refus.json]).toEqual([429, { error: 'Trop de messages. Réessayez plus tard.' }]);
    expect(refus.envois).toHaveLength(0);
  });

  it('e-mail : la quatrième demande du jour pour la même adresse est refusée, depuis des IP différentes', async () => {
    const corps = { ...CONTACT, email: 'quota-mail@example.invalid' };
    for (let n = 1; n <= 3; n += 1) expect((await executerContactForm(ENTREE, corps, { ip: ipNeuve() })).status).toBe(200);
    const refus = await executerContactForm(ENTREE, corps, { ip: ipNeuve() });
    expect([refus.status, refus.json]).toEqual([429, { error: 'Trop de demandes pour cette adresse. Réessayez plus tard.' }]);
  });

  it('téléphone : même numéro écrit autrement, même quota ; message adapté au numéro', async () => {
    const ecritures = ['06 98 76 54 32', '+33 6 98 76 54 32', '0033698765432'];
    for (const telephone of ecritures) {
      expect((await executerContactForm(ENTREE, { ...RAPPEL, telephone }, { ip: ipNeuve() })).status).toBe(200);
    }
    const refus = await executerContactForm(ENTREE, { ...RAPPEL, telephone: '06.98.76.54.32' }, { ip: ipNeuve() });
    expect([refus.status, refus.json]).toEqual([429, { error: 'Trop de demandes pour ce numéro. Réessayez plus tard.' }]);
  });

  it('quota distribué atteint (rate_limits) : refus, aucun envoi', async () => {
    const r = await executerContactForm(ENTREE, { ...CONTACT, email: 'distribue@example.invalid' }, { ip: ipNeuve(), quotaOk: false });
    expect([r.status, r.json]).toEqual([429, { error: 'Trop de demandes. Réessayez plus tard.' }]);
    expect(r.envois).toHaveLength(0);
  });
});

describe('quota mémoire borné (module partagé) : aucune entrée gardée au-delà de sa fenêtre', () => {
  it('la 4e demande est refusée dans la fenêtre ; l\'entrée est retirée à la fin de la fenêtre, sans nouvel appel', async () => {
    vi.useFakeTimers();
    try {
      const { appliquerQuotaMemoire, entreesQuotaMemoire } = await import('../../../supabase/functions/_shared/quota-memoire');
      const fenetreMs = 22 * 3600 * 1000;
      const p = `banc-${Math.random()}`;
      expect([1, 2, 3].map(() => appliquerQuotaMemoire(p, 'empreinte-a', { max: 3, fenetreMs }))).toEqual([false, false, false]);
      vi.advanceTimersByTime(fenetreMs - 1);
      expect(appliquerQuotaMemoire(p, 'empreinte-a', { max: 3, fenetreMs })).toBe(true);
      expect(entreesQuotaMemoire(p)).toBe(1);
      vi.advanceTimersByTime(1);
      expect(entreesQuotaMemoire(p)).toBe(0);
      // Nouvelle fenêtre : la demande suivante repart de un.
      expect(appliquerQuotaMemoire(p, 'empreinte-a', { max: 3, fenetreMs })).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('un appel retire aussi les entrées échues du périmètre (si un minuteur n\'a pas tourné)', async () => {
    const { appliquerQuotaMemoire, entreesQuotaMemoire } = await import('../../../supabase/functions/_shared/quota-memoire');
    const p = `banc-${Math.random()}`;
    const maintenant = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(maintenant);
    const pause = vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => 0) as unknown as typeof setTimeout);
    appliquerQuotaMemoire(p, 'ancienne', { max: 3, fenetreMs: 1000 });
    spy.mockReturnValue(maintenant + 1000);
    appliquerQuotaMemoire(p, 'nouvelle', { max: 3, fenetreMs: 1000 });
    expect(entreesQuotaMemoire(p)).toBe(1);
    pause.mockRestore();
  });
});
