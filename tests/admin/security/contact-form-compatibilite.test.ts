// @vitest-environment node
/**
 * contact-form : l'ancien corps { nom, email, sujet, message }, envoyé par les versions déjà
 * publiées (page /contact, modale, applications), donne la même réponse et le même e-mail
 * qu'avant l'ajout de la demande de rappel (#1267). Les valeurs attendues ont été relevées en
 * exécutant la version de main d'avant (ebaaa4d17) avec ce même banc.
 *
 * Banc : `./helpers/banc-contact-form.ts` (aucun appel réseau). Seule différence voulue avec la
 * version d'avant : les messages d'erreur du serveur portent leurs accents (18/12/2026).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTREE_CONTACT_FORM as ENTREE, executerContactForm } from './helpers/banc-contact-form';

const ANCIEN = { nom: 'Recette Jolene', email: 'Recette@Example.invalid', sujet: 'Question\r\nsur les tarifs', message: 'Bonjour <b>Jolene</b>, une question.', turnstileToken: 'jeton' };

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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
    expect([invalide.status, invalide.json, invalide.envois.length]).toEqual([400, { error: 'Nom, e-mail valide et message requis.' }, 0]);
    const piege = await executerContactForm(ENTREE, { ...ANCIEN, hp: 'robot' });
    expect([piege.status, piege.json, piege.envois.length]).toEqual([200, { success: true }, 0]);
    const panne = await executerContactForm(ENTREE, ANCIEN, { resendOk: false });
    expect([panne.status, panne.json]).toEqual([502, { error: 'Envoi impossible, réessayez plus tard.' }]);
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
