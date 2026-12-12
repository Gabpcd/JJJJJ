import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CarteMissionSoignant } from './CarteMissionSoignant';

vi.mock('@/components/BoutonSauvegarderMission', () => ({ BoutonSauvegarderMission: () => null }));
vi.mock('@/components/planning/PlanningMissionCandidat', () => ({ PlanningMissionCandidat: () => null }));

const base = {
  id: 'm1', intitule: 'Garde de nuit', cree_le: new Date().toISOString(), debut_le: new Date(Date.now() + 86400000).toISOString(),
  taux_horaire_base: 30, mode_remuneration: 'TAUX_HORAIRE', type_contrat_recherche: 'SALARIE', profession_requise: 'IDE',
  etablissements: { nom: 'Résidence simulation', taux_majoration_nuit_pourcent: 25, taux_majoration_dimanche_pourcent: 50, taux_majoration_ferie_pourcent: 100 },
};

function prixCarte() {
  return screen.getByText(/30\.00 €\/h/);
}

describe('CarteMissionSoignant — majorations', () => {
  it('affiche la nature et le taux de l’établissement qui retrouve le montant stocké, sans convention citée', () => {
    render(<CarteMissionSoignant soignant={null} onClick={() => {}} mission={{ ...base,
      heures_nuit: 9, montant_majoration_nuit: 67.5, heures_dimanche: 0, montant_majoration_dimanche: 0, heures_ferie: 0, montant_majoration_ferie: 0 }} />);
    expect(screen.getByTestId('badge-majoration-nuit').textContent).toBe('Nuit +25\u00a0%');
    expect(screen.queryByTestId('badge-majoration-dimanche')).toBeNull();
    expect(prixCarte().getAttribute('title')).toBe('Majorations calculées sur les horaires prévus de cette mission :\nNuit : +25\u00a0%, 67,50\u00a0€');
    expect(document.body.textContent).not.toMatch(/CCN|convention|art\./i);
    expect(screen.queryByText('majorations calculées', { exact: true })).toBeNull();
    // Lecteurs d'écran et écrans tactiles : le détail du `title` est aussi dans le texte, masqué visuellement.
    const detail = screen.getByTestId('detail-majorations');
    expect(detail.className).toBe('sr-only');
    expect(detail.textContent).toBe('Majorations calculées sur les horaires prévus de cette mission :\nNuit : +25\u00a0%, 67,50\u00a0€');
    // Une seule annonce : le badge visible est sorti de l'arbre d'accessibilité,
    // le texte masqué (avec le montant) reste lu.
    expect(screen.getByTestId('badge-majoration-nuit').getAttribute('aria-hidden')).toBe('true');
    expect(detail.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('sans taux vérifiable, dit seulement la nature', () => {
    render(<CarteMissionSoignant soignant={null} onClick={() => {}} mission={{ ...base,
      etablissements: { nom: 'Résidence simulation', taux_majoration_ferie_pourcent: 150 },
      heures_ferie: 8, montant_majoration_ferie: 240 }} />);
    expect(screen.getByTestId('badge-majoration-ferie').textContent).toBe('Jour férié');
    expect(screen.getByTestId('detail-majorations').textContent).toContain('Jour férié : 240,00\u00a0€');
    expect(prixCarte().getAttribute('title')).toBe('Majorations calculées sur les horaires prévus de cette mission :\nJour férié : 240,00\u00a0€');
    expect(screen.getByTestId('badge-majoration-ferie').getAttribute('aria-hidden')).toBe('true');
    expect(document.body.textContent).not.toMatch(/%\s*CCN|\+\d+\s*%/);
  });

  it('mission de jour en semaine : aucun badge ni infobulle', () => {
    render(<CarteMissionSoignant soignant={null} onClick={() => {}} mission={{ ...base,
      heures_nuit: 0, heures_dimanche: 0, heures_ferie: 0, montant_majoration_nuit: 0, montant_majoration_dimanche: 0, montant_majoration_ferie: 0 }} />);
    expect(screen.queryByTestId(/badge-majoration-/)).toBeNull();
    expect(prixCarte().getAttribute('title')).toBeNull();
    expect(screen.queryByTestId('detail-majorations')).toBeNull();
  });
});

describe('CarteMissionSoignant — montant de la mission ouverte', () => {
  const sansMajoration = { heures_nuit: 0, heures_dimanche: 0, heures_ferie: 0,
    montant_majoration_nuit: 0, montant_majoration_dimanche: 0, montant_majoration_ferie: 0 };

  it('mission salariée ouverte : affiche le net estimé stocké par le serveur', () => {
    render(<CarteMissionSoignant soignant={null} onClick={() => {}} mission={{ ...base, ...sansMajoration,
      soignant_assigne_id: null, total_brut: 270, net_a_payer: 297, net_estime: 210.6 }} />);
    expect(screen.getByText(/^Net salarié estimé\*/).textContent).toBe('Net salarié estimé* : ~210,60\u00a0€');
    expect(screen.queryByText('Calculé après assignation')).toBeNull();
  });

  it('mission libérale ouverte : honoraires stockés, régime lu sur la mission et non sur le profil', () => {
    render(<CarteMissionSoignant soignant={{ type_exercice: 'SALARIE' }} onClick={() => {}} mission={{ ...base, ...sansMajoration,
      type_contrat_recherche: 'LIBERAL', soignant_assigne_id: null, total_brut: 240, net_a_payer: 240, net_estime: null }} />);
    expect(screen.getByText(/^Honoraires bruts/).textContent).toBe('Honoraires bruts : 240,00\u00a0€');
  });

  it('contrat au choix : brut indicatif stocké', () => {
    render(<CarteMissionSoignant soignant={null} onClick={() => {}} mission={{ ...base, ...sansMajoration,
      type_contrat_recherche: 'TOUS', soignant_assigne_id: null, total_brut: 270, net_a_payer: 297, net_estime: 210.6 }} />);
    expect(screen.getByText(/^Rémunération brute indicative/).textContent).toBe('Rémunération brute indicative : ~270,00\u00a0€');
  });

  it('sans aucun montant stocké : « Calculé après assignation »', () => {
    render(<CarteMissionSoignant soignant={null} onClick={() => {}} mission={{ ...base, ...sansMajoration,
      soignant_assigne_id: null, total_brut: null, net_a_payer: null, net_estime: null }} />);
    expect(screen.getByText('Calculé après assignation')).toBeTruthy();
  });
});
