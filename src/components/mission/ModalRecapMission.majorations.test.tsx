import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModalRecapMission, type RecapMissionData } from './ModalRecapMission';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));

// Garde de nuit de 9 h : le serveur renvoie le brut majorations incluses.
const creneau = { clientId: 'c1', debut: '2026-10-15T19:00:00.000Z', fin: '2026-10-16T04:00:00.000Z', dureeHeures: 9 };
const donnees = (contratPreference: RecapMissionData['contratPreference']): RecapMissionData => ({
  intitule: 'Garde de nuit', profession: 'IDE', debutLe: creneau.debut, finLe: creneau.fin,
  creneaux: [creneau], dureeHeures: 9, heuresNuit: 9, tauxHoraire: 20, contratPreference,
  natureTvaPrestation: contratPreference === 'SALARIE' ? null : 'PRESTATION_TAXABLE',
  modeAttribution: 'CANDIDATURE', estUrgente: false, niveauUrgence: 1, tauxCommission: 15,
  toleranceGpsMetres: null, qrAutoGenere: true, etablissementType: 'EHPAD',
  etablissementId: '79000000-0000-4000-8000-000000000001', liberalRestreint: false, modeExerciceMission: null,
});

describe('récapitulatif établissement — majorations', () => {
  it.each(['SALARIE', 'TOUS'] as const)('%s : majorations dans le brut du serveur, aucune liste « CCN » ni règle en dur', async (preference) => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 225 }, error: null });
    render(<ModalRecapMission ouvert data={donnees(preference)} onModifier={vi.fn()} onConfirmer={vi.fn()} />);
    const dialogue = await screen.findByRole('dialog');
    await within(dialogue).findByText(/majorations incluses$/);
    expect(dialogue).not.toHaveTextContent(/CCN|Majorations .*potentielles|Nuit \(21h-6h\)|calculés au pointage|IFM 10% \+ ICP 10%/);
    expect(within(dialogue).getAllByText('IFM (10%)')).toHaveLength(1);
    expect(within(dialogue).getByRole('button', { name: /Publier/ })).toBeEnabled();
  });
});
