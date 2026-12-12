import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Search } from 'lucide-react';
import { EmptyState } from './EmptyState';

describe('EmptyState — accessibilité du visuel', () => {
  it.each([
    ['warning', 'thinking'],
    ['info', 'empty'],
    ['success', 'happy'],
  ] as const)(
    'variant %s : la mascotte (%s) est rendue mais cachée, seuls titre et description sont annoncés',
    (variant, etat) => {
      const { container } = render(
        <EmptyState variant={variant} titre="Aucune mission prévue" description="Vos missions confirmées apparaîtront ici." />,
      );
      const zone = screen.getByRole('status');
      expect(zone).toHaveAttribute('aria-live', 'polite');
      // Aucune image nommée dans la zone de statut.
      expect(within(zone).queryAllByRole('img')).toHaveLength(0);
      expect(zone.querySelector('[role="img"], [aria-label]')).toBeNull();
      // Titre et description présents.
      expect(within(zone).getByRole('heading', { name: 'Aucune mission prévue' })).toBeInTheDocument();
      expect(within(zone).getByText('Vos missions confirmées apparaîtront ici.')).toBeInTheDocument();
      // Mascotte toujours dans le DOM, cachée aux technologies d'assistance.
      const mascotte = container.querySelector(`[data-mascotte-etat="${etat}"]`);
      expect(mascotte).not.toBeNull();
      expect(mascotte).toHaveAttribute('aria-hidden', 'true');
      expect(zone.innerHTML).not.toMatch(/Logo Jolene|traitement en cours/);
    },
  );

  it('mascotte explicite (état forcé, prioritaire sur l’icône) : également décorative', () => {
    const { container } = render(<EmptyState mascotte="celebrating" icone={<Search />} titre="Tout est à jour" />);
    expect(within(screen.getByRole('status')).queryAllByRole('img')).toHaveLength(0);
    expect(container.querySelector('[data-mascotte-etat="celebrating"]')).toHaveAttribute('aria-hidden', 'true');
  });

  it('icône et illustration restent décoratives (inchangé)', () => {
    const { container, rerender } = render(<EmptyState icone={<Search />} titre="Aucun résultat" />);
    expect(container.querySelector('[data-mascotte-etat]')).toBeNull();
    expect(within(screen.getByRole('status')).queryAllByRole('img')).toHaveLength(0);
    rerender(<EmptyState illustration={<svg />} titre="Aucun résultat" />);
    expect(within(screen.getByRole('status')).queryAllByRole('img')).toHaveLength(0);
  });
});
