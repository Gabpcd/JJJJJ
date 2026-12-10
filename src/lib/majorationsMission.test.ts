import { describe, expect, it } from 'vitest';
import { infobulleMajorations, libelleBadgeMajoration, majorationsAfficheesMission } from './majorationsMission';

// Montants issus de la formule du serveur : heures × taux horaire × taux étab / 100.
const etab = { taux_majoration_nuit_pourcent: 25, taux_majoration_dimanche_pourcent: 50, taux_majoration_ferie_pourcent: 100 };

describe('majorationsAfficheesMission', () => {
  it('ne montre rien pour une mission de jour en semaine', () => {
    expect(majorationsAfficheesMission({ taux_horaire_base: 30, heures_nuit: 0, heures_dimanche: 0, heures_ferie: 0,
      montant_majoration_nuit: 0, montant_majoration_dimanche: 0, montant_majoration_ferie: 0 }, etab)).toEqual([]);
    expect(majorationsAfficheesMission(null, etab)).toEqual([]);
  });

  it('affiche le pourcentage de l’établissement quand il retrouve le montant stocké', () => {
    const m = { taux_horaire_base: 30, heures_nuit: 9, montant_majoration_nuit: 67.5, heures_dimanche: 12, montant_majoration_dimanche: 180,
      heures_ferie: 0, montant_majoration_ferie: 0 };
    expect(majorationsAfficheesMission(m, etab)).toEqual([
      { type: 'nuit', libelle: 'Nuit', pourcentage: 25, montant: 67.5 },
      { type: 'dimanche', libelle: 'Dimanche', pourcentage: 50, montant: 180 },
    ]);
  });

  it('utilise le taux plafonné Rist comme le serveur', () => {
    const m = { taux_horaire_base: 80, taux_rist_plafonne: 60, heures_ferie: 7.5, montant_majoration_ferie: 450 };
    expect(majorationsAfficheesMission(m, etab)[0]).toEqual({ type: 'ferie', libelle: 'Jour férié', pourcentage: 100, montant: 450 });
  });

  it('tolère les arrondis au centime du serveur', () => {
    // 2 h 20 stockées 2,33 h ; le serveur a stocké 2,3333 × 31,17 × 25 % = 18,18 €.
    const m = { taux_horaire_base: 31.17, heures_nuit: 2.33, montant_majoration_nuit: 18.18 };
    expect(majorationsAfficheesMission(m, etab)[0].pourcentage).toBe(25);
  });

  it('n’affiche aucun chiffre si le taux de l’établissement n’explique pas le montant (taux modifié depuis le calcul)', () => {
    const m = { taux_horaire_base: 30, heures_nuit: 9, montant_majoration_nuit: 67.5 };
    expect(majorationsAfficheesMission(m, { taux_majoration_nuit_pourcent: 40 })).toEqual([
      { type: 'nuit', libelle: 'Nuit', pourcentage: null, montant: 67.5 },
    ]);
  });

  it('n’affiche aucun chiffre sans taux lisible de l’établissement', () => {
    const m = { taux_horaire_base: 30, heures_nuit: 9, montant_majoration_nuit: 67.5 };
    expect(majorationsAfficheesMission(m, null)[0].pourcentage).toBeNull();
    expect(majorationsAfficheesMission(m, { taux_majoration_nuit_pourcent: null })[0].pourcentage).toBeNull();
  });

  it('dit seulement la nature quand les montants ne sont pas chargés', () => {
    expect(majorationsAfficheesMission({ taux_horaire_base: 30, heures_ferie: 8 }, etab)).toEqual([
      { type: 'ferie', libelle: 'Jour férié', pourcentage: null, montant: null },
    ]);
  });

  it('se rabat sur le montant stocké quand les heures ne sont pas chargées, sans chiffre', () => {
    expect(majorationsAfficheesMission({ taux_horaire_base: 30, montant_majoration_dimanche: '180.00' }, etab)).toEqual([
      { type: 'dimanche', libelle: 'Dimanche', pourcentage: null, montant: 180 },
    ]);
  });

  it('n’annonce rien quand l’établissement ne majore pas (heures majorées, montant nul)', () => {
    expect(majorationsAfficheesMission({ taux_horaire_base: 30, heures_nuit: 9, montant_majoration_nuit: 0 },
      { taux_majoration_nuit_pourcent: 0 })).toEqual([]);
  });
});

describe('textes du badge et de l’infobulle', () => {
  it('badge avec et sans pourcentage', () => {
    expect(libelleBadgeMajoration({ type: 'nuit', libelle: 'Nuit', pourcentage: 25, montant: 67.5 })).toBe('Nuit +25\u00a0%');
    expect(libelleBadgeMajoration({ type: 'ferie', libelle: 'Jour férié', pourcentage: null, montant: null })).toBe('Jour férié');
  });

  it('infobulle sans référence conventionnelle ni article', () => {
    const texte = infobulleMajorations([
      { type: 'nuit', libelle: 'Nuit', pourcentage: 25, montant: 67.5 },
      { type: 'dimanche', libelle: 'Dimanche', pourcentage: null, montant: 180 },
      { type: 'ferie', libelle: 'Jour férié', pourcentage: null, montant: null },
    ]);
    expect(texte).toBe('Majorations calculées sur les horaires prévus de cette mission :\n'
      + 'Nuit : +25\u00a0%, 67,50\u00a0€\nDimanche : 180,00\u00a0€\nJour férié');
    expect(texte).not.toMatch(/CCN|convention|art\./i);
    expect(infobulleMajorations([])).toBeUndefined();
  });
});
