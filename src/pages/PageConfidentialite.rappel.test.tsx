import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PageConfidentialite from './PageConfidentialite';
import { DUREE_MAX_EMPREINTES_RAPPEL_HEURES, MENTION_DONNEES_RAPPEL } from '@/lib/seo-contenu/rappel';

/**
 * § 2.7 de la politique de confidentialité : demandes de rappel des établissements. Texte validé par la
 * fondatrice le 18/12/2026 (HARD STOP n°4) ; toute modification repasse par elle.
 */
function section27(): string {
  render(
    <MemoryRouter initialEntries={['/confidentialite']}>
      <PageConfidentialite />
    </MemoryRouter>,
  );
  const titre = document.getElementById('demandes-rappel');
  expect(titre?.textContent).toBe('2.7 — Demandes de rappel des établissements');
  // Le titre, son paragraphe et sa liste, jusqu'à la fin de l'article 2.
  expect(titre?.closest('section')?.id).toBe('art2');
  let texte = '';
  for (let n = titre?.nextElementSibling; n; n = n.nextElementSibling) texte += ` ${n.textContent}`;
  return texte.replace(/\s+/g, ' ').trim();
}

it('reprend la clause validée : finalité, base légale, destinataire, durée, empreintes, droits', () => {
  const t = section27();
  expect(t).toContain('nous recevons le nom de l\'établissement, votre nom, votre téléphone et/ou votre e-mail, la ville, le besoin que vous décrivez, la page d\'où vous écrivez');
  expect(t).toContain('Finalité : vous recontacter au sujet de votre demande.');
  expect(t).toContain('Base légale : mesures précontractuelles prises à votre demande (art. 6 §1 b) RGPD).');
  expect(t).toContain('sous-traitant au sens de l\'article 28 du RGPD. Resend traite ces données aux États-Unis ; ce transfert est encadré par les clauses contractuelles types de la Commission européenne.');
  expect(t).toContain('Durée : 3 ans après le dernier contact.');
  expect(t).toContain('Vos droits : accès, rectification, effacement, opposition et limitation (art. 15 à 21 RGPD), à exercer à support@jolene.app. Vous pouvez aussi saisir la CNIL.');
});

it('annonce la durée des empreintes de quota depuis la seule constante, sans autre nombre d\'heures', () => {
  // La valeur attend la réponse de la fondatrice : elle n'est écrite que dans la constante.
  expect(Number.isInteger(DUREE_MAX_EMPREINTES_RAPPEL_HEURES) && DUREE_MAX_EMPREINTES_RAPPEL_HEURES > 0).toBe(true);
  const t = section27();
  expect(t).toContain(`Prévention des abus : pour limiter les envois répétés, nous conservons pendant ${DUREE_MAX_EMPREINTES_RAPPEL_HEURES} heures au plus une empreinte technique de votre contact et de votre adresse IP, qui ne permet pas de lire ces données. Base légale : notre intérêt légitime à protéger le service (art. 6 §1 f) RGPD).`);
  expect(t.match(/\d+ heures/g)).toEqual([`${DUREE_MAX_EMPREINTES_RAPPEL_HEURES} heures`]);
  expect(t).not.toContain('condensat');
});

it('la page n\'écrit le nombre d\'heures que par la constante', () => {
  const source = readFileSync(path.resolve(__dirname, 'PageConfidentialite.tsx'), 'utf8');
  expect(source).toContain('pendant {DUREE_MAX_EMPREINTES_RAPPEL_HEURES} heures au plus');
  expect(source).not.toMatch(/pendant \d+ heures/);
});

it('la mention sous le formulaire reste celle validée, mot pour mot', () => {
  // Texte validé, apostrophes droites comme dans le fichier validé du 18/12/2026.
  expect(MENTION_DONNEES_RAPPEL).toBe("Vos coordonnées servent à vous recontacter au sujet de cette demande. Elles nous parviennent par e-mail, avec la page d'où vous écrivez et le lien ou la campagne qui vous a amené(e) sur le site.");
});
