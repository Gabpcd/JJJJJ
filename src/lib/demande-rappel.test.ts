import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLES_ATTRIBUTION,
  MESSAGES_RAPPEL,
  SUJET_RAPPEL_ETABLISSEMENT,
  TYPE_RAPPEL_ETABLISSEMENT,
  cleQuotaRappel,
  corpsHtmlRappel,
  normaliserTelephone,
  sujetRappel,
  validerDemandeRappel,
} from '../../supabase/functions/_shared/demande-rappel';

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const BASE = { type: TYPE_RAPPEL_ETABLISSEMENT, etablissement: 'EHPAD Les Tilleuls', nom: 'Camille Martin', telephone: '06 12 34 56 78', email: '', ville: 'Lyon', besoin: '', page: '/recruter-soignants/ehpad' };

describe('demande de rappel : validation (partagée par le formulaire et la fonction Edge)', () => {
  it('accepte une demande avec un téléphone seul, et réduit le numéro', () => {
    const r = validerDemandeRappel(BASE);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.demande).toMatchObject({ telephone: '+33612345678', email: '', page: '/recruter-soignants/ehpad' });
  });

  it('accepte une demande avec un e-mail seul, mis en minuscules', () => {
    const r = validerDemandeRappel({ ...BASE, telephone: '', email: ' Cadre@Exemple.FR ' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.demande.email).toBe('cadre@exemple.fr');
  });

  it('exige un téléphone ou un e-mail', () => {
    const r = validerDemandeRappel({ ...BASE, telephone: '', email: '' });
    expect(r.ok).toBe(false);
    if ('erreurs' in r) {
      expect(r.erreurs).toEqual({ contact: MESSAGES_RAPPEL.contact });
      expect(r.erreur).toBe(MESSAGES_RAPPEL.contact);
    }
  });

  it('signale chaque champ obligatoire manquant, avec un message général quand il y en a plusieurs', () => {
    const r = validerDemandeRappel({ type: TYPE_RAPPEL_ETABLISSEMENT });
    expect(r.ok).toBe(false);
    if ('erreurs' in r) {
      expect(Object.keys(r.erreurs).sort()).toEqual(['contact', 'etablissement', 'nom', 'ville']);
      expect(r.erreur).toBe('Certains champs sont à compléter ou à corriger.');
    }
  });

  it('refuse un téléphone ou un e-mail mal formé', () => {
    for (const telephone of ['12345', 'abc', '+33 6 12 34 56 78 90 12 34']) {
      const r = validerDemandeRappel({ ...BASE, telephone });
      expect(r.ok, telephone).toBe(false);
      if ('erreurs' in r) expect(r.erreurs.telephone).toBe(MESSAGES_RAPPEL.telephone);
    }
    const r = validerDemandeRappel({ ...BASE, email: 'pas-une-adresse' });
    expect(r.ok).toBe(false);
    if ('erreurs' in r) expect(r.erreurs.email).toBe(MESSAGES_RAPPEL.email);
  });

  it('normalise les formats de numéro courants', () => {
    for (const saisie of ['06.12.34.56.78', '06 12 34 56 78', '+33 6 12 34 56 78', '0033 6 12 34 56 78', '+33 (0)6 12-34-56-78', '0033612345678']) {
      expect(normaliserTelephone(saisie), saisie).toBe('+33612345678');
    }
    expect(normaliserTelephone('+32 470 12 34 56')).toBe('+32470123456');
    expect(normaliserTelephone('  ')).toBe('');
  });

  it('ne garde que les clés d\'attribution connues, et un chemin de page valide', () => {
    const r = validerDemandeRappel({ ...BASE, page: 'https://ailleurs.example/x', attribution: { utm_source: 'linkedin', utm_campaign: 'janvier', inconnu: 'x', referrer: 42 } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.demande.page).toBe('');
      expect(r.demande.attribution).toEqual({ utm_source: 'linkedin', utm_campaign: 'janvier' });
      for (const cle of Object.keys(r.demande.attribution)) expect(CLES_ATTRIBUTION as readonly string[]).toContain(cle);
    }
  });

  it('réduit les champs d\'une ligne : pas de retour à la ligne dans l\'objet du message', () => {
    const r = validerDemandeRappel({ ...BASE, etablissement: 'EHPAD\r\nBcc: x@y.z', ville: 'Lyon\n' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(sujetRappel(r.demande)).toBe(`${SUJET_RAPPEL_ETABLISSEMENT} — EHPAD Bcc: x@y.z (Lyon)`);
  });
});

describe('demande de rappel : message reçu par Jolene', () => {
  const r = validerDemandeRappel({ ...BASE, email: 'cadre@exemple.fr', besoin: 'Une infirmière de nuit <b>en février</b>', attribution: { utm_source: 'linkedin' } });
  if (!r.ok) throw new Error('demande de test invalide');
  const d = r.demande;

  it('porte un objet identifiable « Demande de rappel établissement »', () => {
    expect(sujetRappel(d).startsWith('Demande de rappel établissement — ')).toBe(true);
  });

  it('donne les coordonnées, la page d\'origine et l\'attribution, texte échappé', () => {
    const html = corpsHtmlRappel(d, esc);
    expect(html).toContain('EHPAD Les Tilleuls');
    expect(html).toContain('+33612345678');
    expect(html).toContain('cadre@exemple.fr');
    expect(html).toContain('/recruter-soignants/ehpad');
    expect(html).toContain('<li>utm_source : linkedin</li>');
    expect(html).toContain('&lt;b&gt;en février&lt;/b&gt;');
    expect(html).not.toContain('<b>en février</b>');
  });

  it('dit quand aucune attribution n\'a été enregistrée', () => {
    const sans = validerDemandeRappel(BASE);
    if (!sans.ok) throw new Error('demande de test invalide');
    expect(corpsHtmlRappel(sans.demande, esc)).toContain('aucune (arrivée directe ou non enregistrée)');
  });

  it('compte le quota sur l\'e-mail, ou sur le téléphone à défaut', () => {
    expect(cleQuotaRappel(d)).toBe('cadre@exemple.fr');
    const tel = validerDemandeRappel(BASE);
    if (!tel.ok) throw new Error('demande de test invalide');
    expect(cleQuotaRappel(tel.demande)).toBe('tel:+33612345678');
    // Même numéro, autres écritures : même clé de quota (pas de quota multiplié par l'écriture).
    for (const telephone of ['+33 6 12 34 56 78', '0033612345678']) {
      const autre = validerDemandeRappel({ ...BASE, telephone });
      if (!autre.ok) throw new Error('demande de test invalide');
      expect(cleQuotaRappel(autre.demande), telephone).toBe('tel:+33612345678');
    }
  });
});

describe('fonction Edge contact-form : la demande de rappel passe par les mêmes protections', () => {
  const racine = path.resolve(__dirname, '../..');
  const source = readFileSync(path.join(racine, 'supabase/functions/contact-form/index.ts'), 'utf8');

  it('vérifie le champ piège et le captcha avant de distinguer les deux formes de message', () => {
    const piege = source.indexOf('if (body.hp)');
    const captcha = source.indexOf('verifyTurnstileToken(');
    const aiguillage = source.indexOf('body.type === TYPE_RAPPEL_ETABLISSEMENT');
    expect(piege).toBeGreaterThan(0);
    expect(captcha).toBeGreaterThan(piege);
    expect(aiguillage).toBeGreaterThan(captcha);
  });

  it('applique les quotas (mémoire et base) au message de rappel comme au message de contact', () => {
    const aiguillage = source.indexOf('body.type === TYPE_RAPPEL_ETABLISSEMENT');
    for (const garde of ["appliquerQuotaMemoire('contact-form-email'", "p_action: 'edge_contact_email'", "p_action: 'edge_contact_ip'"]) {
      expect(source.indexOf(garde), garde).toBeGreaterThan(aiguillage);
    }
    expect(source).toContain("empreinteQuota(cle, 'contact', envoi.cleQuota)");
  });

  it('valide avec le module partagé et garde le message de contact inchangé', () => {
    expect(source).toContain("from '../_shared/demande-rappel.ts'");
    expect(source).toContain('validerDemandeRappel(body)');
    expect(source).toContain('subject: `[Contact] ${sujet}`');
    expect(source).toContain("'Nom, e-mail valide et message requis.'");
  });

  it('reste sans vérification de JWT (formulaire public)', () => {
    const config = readFileSync(path.join(racine, 'supabase/config.toml'), 'utf8');
    expect(config).toMatch(/\[functions\.contact-form\]\s*\nverify_jwt = false/);
  });
});
