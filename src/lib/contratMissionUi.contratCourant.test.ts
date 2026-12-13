import { describe, expect, it } from 'vitest';
import { choisirContratCourantMission } from './contratMissionUi';
import { choisirContratPointage } from './disponibilite-pointage';

// Contrat courant d'une mission (carte « contrat électronique » du détail de mission) et contrat de pointage, quand
// la mission porte plusieurs contrats : rompu d'un ancien titulaire, rompu seul, signé puis annulé.
const TITULAIRE = 'soignant-actuel';
const ANCIEN = 'soignant-ancien';

const contrat = (id: string, statut: string, soignant_id: string, cree_le: string) => ({ id, statut, soignant_id, cree_le });

describe('choisirContratCourantMission', () => {
  it('(a) contrat rompu seul : aucun contrat retenu, contrat clos', () => {
    for (const statut of ['RUPTURE_SOIGNANT', 'RUPTURE_ETAB']) {
      expect(choisirContratCourantMission([contrat('c1', statut, TITULAIRE, '2026-09-01T08:00:00Z')], TITULAIRE))
        .toEqual({ contrat: null, clos: true });
    }
  });

  it('(b) contrat rompu de l’ancien titulaire et contrat vivant du titulaire actuel : celui du titulaire', () => {
    const actuel = contrat('c2', 'EN_ATTENTE_SIGNATURES', TITULAIRE, '2026-09-02T08:00:00Z');
    expect(choisirContratCourantMission([
      contrat('c1', 'RUPTURE_SOIGNANT', ANCIEN, '2026-09-01T08:00:00Z'), actuel,
    ], TITULAIRE)).toEqual({ contrat: actuel, clos: false });
  });

  it('(b) contrat de l’ancien titulaire plus récent ou resté SIGNE_COMPLET : jamais retenu', () => {
    const actuel = contrat('c1', 'SIGNE_SOIGNANT', TITULAIRE, '2026-09-01T08:00:00Z');
    expect(choisirContratCourantMission([
      actuel, contrat('c2', 'SIGNE_COMPLET', ANCIEN, '2026-09-05T08:00:00Z'),
    ], TITULAIRE)).toEqual({ contrat: actuel, clos: false });
    // Titulaire sans contrat encore créé : l'ancien contrat signé n'est pas affiché comme celui de la mission.
    expect(choisirContratCourantMission([contrat('c2', 'SIGNE_COMPLET', ANCIEN, '2026-09-05T08:00:00Z')], TITULAIRE))
      .toEqual({ contrat: null, clos: false });
  });

  it('(c) contrat signé puis annulé (ou expiré, refusé) : clos, aucun contrat retenu', () => {
    for (const statut of ['ANNULE', 'EXPIRE', 'REFUSE']) {
      expect(choisirContratCourantMission([contrat('c1', statut, TITULAIRE, '2026-09-01T08:00:00Z')], TITULAIRE))
        .toEqual({ contrat: null, clos: true });
    }
  });

  it('même soignant réattribué après une rupture : le nouveau contrat est retenu', () => {
    const nouveau = contrat('c2', 'EN_ATTENTE_SIGNATURES', TITULAIRE, '2026-09-03T08:00:00Z');
    expect(choisirContratCourantMission([
      nouveau, contrat('c1', 'RUPTURE_SOIGNANT', TITULAIRE, '2026-09-01T08:00:00Z'),
    ], TITULAIRE)).toEqual({ contrat: nouveau, clos: false });
  });

  it('plusieurs contrats vivants du titulaire : le plus récent, puis l’identifiant le plus grand à date égale', () => {
    const recent = contrat('c3', 'SIGNE_COMPLET', TITULAIRE, '2026-09-04T08:00:00Z');
    expect(choisirContratCourantMission([
      contrat('c1', 'EN_ATTENTE_SIGNATURES', TITULAIRE, '2026-09-01T08:00:00Z'), recent,
    ], TITULAIRE).contrat).toBe(recent);
    const memeDate = [
      contrat('a', 'EN_ATTENTE_SIGNATURES', TITULAIRE, '2026-09-01T08:00:00Z'),
      contrat('b', 'EN_ATTENTE_SIGNATURES', TITULAIRE, '2026-09-01T08:00:00Z'),
    ];
    expect(choisirContratCourantMission(memeDate, TITULAIRE).contrat?.id).toBe('b');
    expect(choisirContratCourantMission([...memeDate].reverse(), TITULAIRE).contrat?.id).toBe('b');
  });

  it('sans titulaire ou sans contrat : ni contrat ni clôture (carte « en préparation » ou absente)', () => {
    expect(choisirContratCourantMission([contrat('c1', 'SIGNE_COMPLET', ANCIEN, '2026-09-01T08:00:00Z')], null))
      .toEqual({ contrat: null, clos: false });
    expect(choisirContratCourantMission([], TITULAIRE)).toEqual({ contrat: null, clos: false });
    expect(choisirContratCourantMission(null, TITULAIRE)).toEqual({ contrat: null, clos: false });
  });
});

describe('choisirContratPointage (contrats du soignant connecté, lus sous RLS)', () => {
  it('(a) contrat rompu seul : aucun contrat de pointage', () => {
    expect(choisirContratPointage([contrat('c1', 'RUPTURE_SOIGNANT', TITULAIRE, '2026-09-01T08:00:00Z')])).toBeUndefined();
  });

  it('(b) ancien contrat rompu et nouveau contrat signé : le nouveau', () => {
    expect(choisirContratPointage([
      contrat('c1', 'RUPTURE_SOIGNANT', TITULAIRE, '2026-09-05T08:00:00Z'),
      contrat('c2', 'SIGNE_COMPLET', TITULAIRE, '2026-09-06T08:00:00Z'),
    ])?.id).toBe('c2');
  });

  it('(c) contrat signé puis annulé : aucun contrat de pointage', () => {
    expect(choisirContratPointage([contrat('c1', 'ANNULE', TITULAIRE, '2026-09-01T08:00:00Z')])).toBeUndefined();
  });
});
