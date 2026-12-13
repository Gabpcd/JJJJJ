import { describe, expect, it } from 'vitest';
import {
  MESSAGE_REFUS_CONTRAT_CLOS,
  contratAttendSignatures,
  estStatutContratTerminal,
  messageRefusContratClos,
  statutContratAffiche,
} from './contratMissionUi';
import { choisirContratPointage, estStatutContratRompu } from './disponibilite-pointage';

// Statuts de la contrainte contrats_mission_statut_check après la migration 20261212121000, plus REFUSE (lu par les
// fonctions de signature, jamais écrit).
const OUVERTS = ['BROUILLON', 'EN_ATTENTE_SIGNATURES', 'SIGNE_SOIGNANT', 'SIGNE_ETABLISSEMENT'] as const;
const ROMPUS = ['RUPTURE_SOIGNANT', 'RUPTURE_ETAB'] as const;
const TERMINAUX = ['ANNULE', 'EXPIRE', 'REFUSE', ...ROMPUS] as const;

describe('statuts de contrat : source unique terminal / signable', () => {
  it.each(TERMINAUX)('%s est terminal et n’attend plus de signature', statut => {
    expect(estStatutContratTerminal(statut)).toBe(true);
    expect(contratAttendSignatures(statut)).toBe(false);
  });

  it.each(OUVERTS)('%s attend encore des signatures', statut => {
    expect(estStatutContratTerminal(statut)).toBe(false);
    expect(contratAttendSignatures(statut)).toBe(true);
  });

  it('un contrat signé des deux côtés n’est ni terminal ni à signer', () => {
    expect(estStatutContratTerminal('SIGNE_COMPLET')).toBe(false);
    expect(contratAttendSignatures('SIGNE_COMPLET')).toBe(false);
  });

  it('seuls les deux statuts de rupture sont « rompus »', () => {
    expect(ROMPUS.every(estStatutContratRompu)).toBe(true);
    expect([...OUVERTS, 'SIGNE_COMPLET', 'ANNULE', 'EXPIRE', 'REFUSE', null, undefined, ''].some(estStatutContratRompu)).toBe(false);
  });

  it('le pointage et les pages du contrat lisent le même prédicat', () => {
    expect(choisirContratPointage([
      { id: 'rompu-soignant', statut: 'RUPTURE_SOIGNANT', cree_le: '2026-12-12T10:00:00Z' },
      { id: 'rompu-etab', statut: 'RUPTURE_ETAB', cree_le: '2026-12-12T09:00:00Z' },
    ])).toBeUndefined();
  });
});

describe('statut affiché (en-tête du contrat, pastille et filtre de la liste)', () => {
  it.each(ROMPUS)('%s reprend le libellé existant d’un contrat annulé', statut => {
    expect(statutContratAffiche(statut)).toBe('ANNULE');
  });

  it('les autres statuts gardent leur libellé actuel', () => {
    expect(statutContratAffiche('SIGNE_COMPLET')).toBe('SIGNE_COMPLET');
    expect(statutContratAffiche('ANNULE')).toBe('ANNULE');
    for (const statut of [...OUVERTS, 'EXPIRE', 'REFUSE', null, undefined]) {
      expect(statutContratAffiche(statut)).toBe('EN_ATTENTE');
    }
  });
});

describe('refus serveur d’un contrat clos', () => {
  it('rend tel quel le message du déclencheur dec_contrat_rupture_terminale', () => {
    expect(MESSAGE_REFUS_CONTRAT_CLOS).toBe('Ce contrat ne peut plus être signé.');
    expect(messageRefusContratClos({ code: '23514', message: 'Ce contrat ne peut plus être signé.', details: null, hint: null }))
      .toBe('Ce contrat ne peut plus être signé.');
  });

  it('ne reprend aucun autre message serveur', () => {
    for (const erreur of [null, undefined, {}, { message: 42 }, new Error('violates check constraint'),
      { message: 'Ce contrat ne peut plus être signé. Autre chose' }, { message: 'Contrat introuvable' }]) {
      expect(messageRefusContratClos(erreur)).toBeNull();
    }
  });
});
