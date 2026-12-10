import { describe, expect, it } from 'vitest';
import { contratServiceEstSigne, libelleSignatureContrat } from './contratEtablissement';

describe('contratServiceEstSigne', () => {
  it('autorise un contrat de service réellement signé', () => {
    expect(contratServiceEstSigne({ contrat_service_signe: true })).toBe(true);
  });

  it("n'assimile jamais l'ancienne validation du PDF à une signature", () => {
    expect(contratServiceEstSigne({
      contrat_service_signe: false,
      contrat_valide: true,
    })).toBe(false);
  });

  it('échoue de façon sûre lorsque le champ canonique manque', () => {
    expect(contratServiceEstSigne({ contrat_valide: true })).toBe(false);
    expect(contratServiceEstSigne(undefined)).toBe(false);
  });
});

describe('libelleSignatureContrat', () => {
  it('affiche la version de la signature active, pas celle du modèle courant', () => {
    expect(libelleSignatureContrat('v1.0', '2026-06-24T10:00:00Z')).toBe('Version v1.0 — signé le 24/06/2026');
    expect(libelleSignatureContrat('v1.0.1', '2026-12-10T10:00:00Z')).toBe('Version v1.0.1 — signé le 10/12/2026');
  });

  it("n'affiche aucun numéro sans preuve de signature lisible", () => {
    expect(libelleSignatureContrat(null, '2026-06-24T10:00:00Z')).toBe('Signé le 24/06/2026');
    expect(libelleSignatureContrat('  ', null)).toBe("Signé aujourd'hui");
    expect(libelleSignatureContrat('v1.0', null)).toBe("Version v1.0 — signé aujourd'hui");
  });
});
