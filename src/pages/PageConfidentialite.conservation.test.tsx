import { expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PageConfidentialite from './PageConfidentialite';

/**
 * Article 5 de la politique de confidentialité : la conservation des pièces du Soignant doit dire ce que fait le
 * serveur à la suppression du compte (docs/CONFORMITE.md §6.7, migrations 20261128140000 et 20261128140100).
 * La ligne est bornée au Soignant : la suppression d'un compte établissement n'efface pas ses pièces (§6.6).
 */
function lignesArticle5(): string[] {
  render(
    <MemoryRouter initialEntries={['/confidentialite']}>
      <PageConfidentialite />
    </MemoryRouter>,
  );
  const article = document.getElementById('art5');
  expect(article).not.toBeNull();
  return within(article as HTMLElement)
    .getAllByRole('row')
    .map((ligne) => Array.from(ligne.querySelectorAll('th, td'), (c) => c.textContent?.trim()).join(' | '));
}

it('décrit les pièces du Soignant comme le serveur les traite : effacées à la suppression, trace gardée cinq ans', () => {
  const lignes = lignesArticle5();

  expect(lignes).toContain(
    "Documents professionnels du Soignant (copies et informations lues sur le document, hors trace et journaux d'audit ci-dessous) | Pendant la durée du compte | Effacés à la suppression du compte",
  );
  expect(lignes).toContain(
    'Trace de la vérification de ces documents (type de document, dates, résultat, qualification vérifiée et décision motivée correspondante, sans copie) | Pendant la durée du compte | 5 ans',
  );
  // Les deux lignes se suivent, juste après les données d'identification.
  const rang = lignes.findIndex((l) => l.startsWith('Documents professionnels'));
  expect(lignes[rang - 1]).toBe("Données d'identification | Durée du compte | 3 ans après suppression");
  expect(lignes[rang + 1]).toMatch(/^Trace de la vérification /);
  expect(lignes[rang + 2]).toMatch(/^Données de géolocalisation \(pointage\) /);
});

it("ne promet plus une conservation calée sur la validité de la pièce ni un archivage des copies", () => {
  const lignes = lignesArticle5();

  expect(lignes.some((l) => l.includes('Durée de validité'))).toBe(false);
  expect(lignes).not.toContain('Documents professionnels | Durée de validité | 5 ans');
  expect(lignes.filter((l) => l.startsWith('Documents professionnels'))).toHaveLength(1);
});

it("ne promet l'effacement que pour les pièces du Soignant, et pas pour ce que gardent la trace et les journaux d'audit", () => {
  const lignes = lignesArticle5();
  const pieces = lignes.find((l) => l.startsWith('Documents professionnels')) ?? '';
  const trace = lignes.find((l) => l.startsWith('Trace de la vérification')) ?? '';

  expect(pieces).toContain('du Soignant');
  expect(pieces).toContain("hors trace et journaux d'audit ci-dessous");
  // Les deux exceptions nommées ont bien leur ligne plus bas dans le même tableau.
  const rang = lignes.indexOf(pieces);
  expect(lignes.findIndex((l) => l.startsWith('Trace de la vérification'))).toBeGreaterThan(rang);
  expect(lignes.findIndex((l) => l.startsWith("Journaux d'audit"))).toBeGreaterThan(rang);
  expect(trace).toContain('de ces documents');
  expect(trace).toContain('dates, résultat, qualification vérifiée et décision motivée correspondante');
});

it("rappelle que la purge à cinq ans de la trace reste à automatiser avant la première échéance", () => {
  // docs/CONFORMITE.md §6.6, point 2 : la page annonce « 5 ans », la purge n'est pas automatisée. Aucun compte soignant
  // n'était supprimé en production le 10/12/2026 : aucune trace ne peut avoir cinq ans avant décembre 2031. Ce test
  // échoue six mois avant ; il se retire avec la livraison de la purge, pas en repoussant la date.
  expect(
    Date.now(),
    'Purge à 5 ans de la trace de vérification des pièces non livrée (docs/CONFORMITE.md §6.6, point 2) : la livrer, puis retirer ce test.',
  ).toBeLessThan(Date.UTC(2031, 5, 1));
});

it('garde les autres lignes du tableau et date la mise à jour', () => {
  const lignes = lignesArticle5();

  expect(lignes[0]).toBe('Catégorie de données | Durée active | Archivage');
  expect(lignes).toHaveLength(10);
  expect(lignes).toContain('Contrats de mission | Durée de la mission | 5 ans');
  expect(lignes).toContain('Factures | Année fiscale | 10 ans (obligation fiscale)');
  expect(lignes).toContain("Journaux d'audit | — | 5 ans");
  expect(lignes).toContain('Données de connexion | — | 1 an');
  expect(screen.getByText(/Dernière mise à jour\s*:\s*10 décembre 2026/)).toBeInTheDocument();
});
