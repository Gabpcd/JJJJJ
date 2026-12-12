import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Mascotte, type EtatMascotte } from './Mascotte';

describe('Mascotte', () => {
  it('reste une image nommée par défaut', () => {
    render(<Mascotte etat="happy" />);
    expect(screen.getByRole('img', { name: 'Logo Jolene, succès' })).toBeInTheDocument();
  });

  it("n'annonce jamais de « traitement en cours » pour l'état thinking (aucun traitement associé)", () => {
    render(<Mascotte etat="thinking" />);
    expect(screen.getByRole('img', { name: 'Logo Jolene' })).toBeInTheDocument();
    expect(document.body.innerHTML).not.toMatch(/traitement en cours/i);
  });

  it('respecte un ariaLabel explicite hors mode décoratif', () => {
    render(<Mascotte etat="idle" ariaLabel="Jolene vous souhaite la bienvenue" />);
    expect(screen.getByRole('img', { name: 'Jolene vous souhaite la bienvenue' })).toBeInTheDocument();
  });

  const etats: EtatMascotte[] = ['idle', 'happy', 'thinking', 'celebrating', 'empty'];
  it.each(etats)('en mode décoratif (%s), est cachée aux technologies d’assistance sans changer le visuel', (etat) => {
    const { container } = render(<Mascotte etat={etat} decoratif ariaLabel="ignoré" />);
    const racine = container.querySelector(`[data-mascotte-etat="${etat}"]`) as HTMLElement;
    expect(racine).not.toBeNull();
    expect(racine).toHaveAttribute('aria-hidden', 'true');
    expect(racine).not.toHaveAttribute('role');
    expect(racine).not.toHaveAttribute('aria-label');
    expect(screen.queryByRole('img')).toBeNull();
    // Le visuel reste rendu : l'image du logo est toujours là.
    expect(racine.querySelector('img[src="/logo-jolene-carre.png"]')).not.toBeNull();
  });

  it('garde exactement le même rendu visuel en mode décoratif et annoncé (seuls les attributs ARIA changent)', () => {
    const { container: annonce } = render(<Mascotte etat="thinking" taille="lg" />);
    const { container: decoratif } = render(<Mascotte etat="thinking" taille="lg" decoratif />);
    const sansAria = (html: string) =>
      html.replace(/ role="img"/, '').replace(/ aria-label="[^"]*"/, '').replace(/ aria-hidden="true" data-mascotte-etat/, ' data-mascotte-etat');
    expect(sansAria(annonce.innerHTML)).toBe(sansAria(decoratif.innerHTML));
  });
});
