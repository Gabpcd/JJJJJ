import { describe, expect, it, vi } from 'vitest';
import {
  brutCreneauEnCentimes,
  CalculBrutAbandonne,
  calculerBrutsCreneaux,
  cleBrutCreneau,
  type DemandeBrutCreneau,
  estimerFraisMission,
  regimeEstimation,
} from './estimationFraisMission';

// Exemples de docs/COMMISSION_ASSIETTE_ECART.md §4 et §7, recalculés avec la
// formule LIVE de dec_calculer_finance_mission + dec_calculer_commission.
describe('estimerFraisMission', () => {
  it('salarié 10 h à 20 €/h, 15 % HT, sans majoration : base 242,00, frais 36,30', () => {
    expect(estimerFraisMission({ brutsCreneauxCents: [20000], regime: 'SALARIE', tauxPourcent: 15 })).toEqual({
      regime: 'SALARIE', brutCents: 20000, ifmCents: 2000, icpCents: 2200, baseCents: 24200,
      fraisHtCents: 3630, tvaCents: 726, totalCents: 24200 + 3630 + 726,
    });
  });

  it('salarié avec 4 h de nuit majorées de 25 % : brut 220,00, base 266,20, frais 39,93', () => {
    const e = estimerFraisMission({ brutsCreneauxCents: [22000], regime: 'SALARIE', tauxPourcent: 15 });
    expect(e).toMatchObject({ brutCents: 22000, ifmCents: 2200, icpCents: 2420, baseCents: 26620,
      fraisHtCents: 3993, tvaCents: 799 });
  });

  it('libéral : frais sur les honoraires majorations incluses, sans IFM ni ICP', () => {
    expect(estimerFraisMission({ brutsCreneauxCents: [22000], regime: 'LIBERAL', tauxPourcent: 15 })).toEqual({
      regime: 'LIBERAL', brutCents: 22000, ifmCents: 0, icpCents: 0, baseCents: 22000,
      fraisHtCents: 3300, tvaCents: 660, totalCents: 22000 + 3300 + 660,
    });
    // Banc libéral existant (e2e recette-complete-liberal-estimations) : 7,50 → 1,13 + 0,23.
    expect(estimerFraisMission({ brutsCreneauxCents: [750], regime: 'LIBERAL', tauxPourcent: 15 }))
      .toMatchObject({ fraisHtCents: 113, tvaCents: 23, totalCents: 886 });
  });

  it('additionne le brut arrondi de chaque créneau, comme la boucle serveur', () => {
    // 3 créneaux de 7,50 : brut 22,50 ; IFM ROUND(2,25)=2,25 ; ICP ROUND(2,475)=2,48.
    expect(estimerFraisMission({ brutsCreneauxCents: [750, 750, 750], regime: 'SALARIE', tauxPourcent: 15 }))
      .toMatchObject({ brutCents: 2250, ifmCents: 225, icpCents: 248, baseCents: 2723, fraisHtCents: 408, tvaCents: 82 });
  });

  it('arrondit au demi-centime supérieur comme ROUND(numeric, 2)', () => {
    // brut 12,35 : IFM 1,235 → 1,24 ; ICP (13,59 × 0,10 = 1,359) → 1,36 ; base 14,95.
    expect(estimerFraisMission({ brutsCreneauxCents: [1235], regime: 'SALARIE', tauxPourcent: 15 }))
      .toMatchObject({ ifmCents: 124, icpCents: 136, baseCents: 1495, fraisHtCents: 224, tvaCents: 45 });
  });

  it('taux négocié (12 %) et taux groupe décimal', () => {
    expect(estimerFraisMission({ brutsCreneauxCents: [36000], regime: 'SALARIE', tauxPourcent: 12 }))
      .toMatchObject({ baseCents: 43560, fraisHtCents: 5227, tvaCents: 1045 });
    expect(estimerFraisMission({ brutsCreneauxCents: [20000], regime: 'SALARIE', tauxPourcent: 12.345 }))
      .toMatchObject({ baseCents: 24200, fraisHtCents: 2987 });
  });

  it('mission sans durée : tout à zéro', () => {
    expect(estimerFraisMission({ brutsCreneauxCents: [], regime: 'SALARIE', tauxPourcent: 15 })).toEqual({
      regime: 'SALARIE', brutCents: 0, ifmCents: 0, icpCents: 0, baseCents: 0,
      fraisHtCents: 0, tvaCents: 0, totalCents: 0,
    });
  });

  it('refuse les entrées invalides', () => {
    expect(estimerFraisMission({ brutsCreneauxCents: [-1], regime: 'SALARIE', tauxPourcent: 15 })).toBeNull();
    expect(estimerFraisMission({ brutsCreneauxCents: [10.5], regime: 'SALARIE', tauxPourcent: 15 })).toBeNull();
    expect(estimerFraisMission({ brutsCreneauxCents: [100], regime: 'SALARIE', tauxPourcent: 101 })).toBeNull();
    expect(estimerFraisMission({ brutsCreneauxCents: [100], regime: 'SALARIE', tauxPourcent: Number.NaN })).toBeNull();
  });
});

describe('regimeEstimation', () => {
  it('suit dec_calculer_finance_mission avant assignation : seul LIBERAL est libéral', () => {
    expect(regimeEstimation('LIBERAL')).toBe('LIBERAL');
    expect(regimeEstimation('SALARIE')).toBe('SALARIE');
    expect(regimeEstimation('TOUS')).toBe('SALARIE');
  });
});

describe('brutCreneauEnCentimes', () => {
  it('lit total_brut et rejette toute autre réponse', () => {
    expect(brutCreneauEnCentimes({ total_brut: 7.5, net_a_payer: 9.08 })).toBe(750);
    expect(brutCreneauEnCentimes({ total_brut: 0.07 })).toBe(7);
    expect(brutCreneauEnCentimes({ total_brut: null })).toBeNull();
    expect(brutCreneauEnCentimes([])).toBeNull();
    expect(brutCreneauEnCentimes({ total_brut: -1 })).toBeNull();
  });
});

const demandesCreneaux = (n: number, taux = 20): DemandeBrutCreneau[] => Array.from({ length: n }, (_, i) => ({
  debut: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}T06:00:${String(Math.floor(i / 28)).padStart(2, '0')}.000Z`,
  fin: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}T16:00:00.000Z`, tauxHoraire: taux, etablissementId: 'etab',
}));

/** Appel simulé : réponses résolues à la main, pour observer le parallélisme. */
function appelsManuels() {
  const enVol: Array<{ demande: DemandeBrutCreneau; resoudre: (c: number | null) => void }> = [];
  let maxEnVol = 0; let total = 0; const ordre: string[] = [];
  const appeler = (demande: DemandeBrutCreneau) => new Promise<number | null>((resoudre) => {
    total += 1; ordre.push(demande.debut);
    const entree = { demande, resoudre: (c: number | null) => { enVol.splice(enVol.indexOf(entree), 1); resoudre(c); } };
    enVol.push(entree); maxEnVol = Math.max(maxEnVol, enVol.length);
  });
  return { appeler, enVol, ordre, stats: () => ({ maxEnVol, total }) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('calculerBrutsCreneaux', () => {
  it('732 créneaux : jamais plus de 6 appels simultanés, lancés dans l ordre, résultats dans l ordre', async () => {
    const demandes = demandesCreneaux(732);
    const m = appelsManuels();
    const promesse = calculerBrutsCreneaux(demandes, m.appeler, { cache: new Map() });
    while (m.stats().total < 732 || m.enVol.length) {
      await tick();
      expect(m.enVol.length).toBeLessThanOrEqual(6);
      const premier = m.enVol[0];
      if (premier) premier.resoudre(demandes.indexOf(premier.demande));
    }
    expect(await promesse).toEqual(demandes.map((_, i) => i));
    expect(m.stats()).toEqual({ maxEnVol: 6, total: 732 });
    expect(m.ordre).toEqual(demandes.map((d) => d.debut));
  });

  it('cache partagé : seuls les créneaux changés sont redemandés', async () => {
    const cache = new Map<string, number>();
    const appeler = vi.fn(async (d: DemandeBrutCreneau) => d.tauxHoraire * 1000);
    const demandes = demandesCreneaux(10);
    await calculerBrutsCreneaux(demandes, appeler, { cache });
    expect(appeler).toHaveBeenCalledTimes(10);
    // Le récapitulatif ouvert ensuite ne rappelle rien.
    expect(await calculerBrutsCreneaux(demandes, appeler, { cache })).toEqual(Array(10).fill(20000));
    expect(appeler).toHaveBeenCalledTimes(10);
    // Un seul créneau modifié : un seul appel.
    const modifiees = demandes.map((d, i) => (i === 3 ? { ...d, fin: '2026-10-04T18:00:00.000Z' } : d));
    await calculerBrutsCreneaux(modifiees, appeler, { cache });
    expect(appeler).toHaveBeenCalledTimes(11);
    expect(appeler).toHaveBeenLastCalledWith(modifiees[3]);
    // Un taux différent est une autre clé.
    expect(cleBrutCreneau({ ...demandes[0], tauxHoraire: 21 })).not.toBe(cleBrutCreneau(demandes[0]));
  });

  it('demande dépassée : les lots restants ne sont jamais lancés', async () => {
    const demandes = demandesCreneaux(30);
    const m = appelsManuels();
    let abandonnee = false;
    const promesse = calculerBrutsCreneaux(demandes, m.appeler, { cache: new Map(), estAbandonnee: () => abandonnee });
    await tick();
    expect(m.stats().total).toBe(6);
    abandonnee = true;
    for (const appel of [...m.enVol]) appel.resoudre(100);
    await expect(promesse).rejects.toBeInstanceOf(CalculBrutAbandonne);
    await tick();
    expect(m.stats().total).toBe(6);
  });

  it('une réponse invalide arrête les lancements et rejette ; les échecs ne sont pas mis en cache', async () => {
    const demandes = demandesCreneaux(20);
    const cache = new Map<string, number>();
    const m = appelsManuels();
    const promesse = calculerBrutsCreneaux(demandes, m.appeler, { cache });
    await tick();
    m.enVol[0].resoudre(null);
    await expect(promesse).rejects.toThrow('Calcul indisponible');
    for (const appel of [...m.enVol]) appel.resoudre(100);
    await tick();
    expect(m.stats().total).toBe(6);
    expect(cache.has(cleBrutCreneau(demandes[0]))).toBe(false);
  });

  it('sans créneau : aucun appel', async () => {
    const appeler = vi.fn();
    expect(await calculerBrutsCreneaux([], appeler, { cache: new Map() })).toEqual([]);
    expect(appeler).not.toHaveBeenCalled();
  });
});
