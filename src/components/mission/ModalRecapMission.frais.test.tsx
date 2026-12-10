import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ModalRecapMission, type RecapMissionData } from './ModalRecapMission';
import { EncartFraisMission, FournisseurCacheEstimationFrais } from '@/components/EncartCommissionDegressif';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));

// Créneau de 10 h un jeudi ; la RPC simulée renvoie le brut majorations incluses.
const creneau = { clientId: 'c1', debut: '2026-10-15T06:00:00.000Z', fin: '2026-10-15T16:00:00.000Z', dureeHeures: 10 };
const donnees = (contratPreference: RecapMissionData['contratPreference']): RecapMissionData => ({
  intitule: 'Mission de test', profession: 'IDE', debutLe: creneau.debut, finLe: creneau.fin,
  creneaux: [creneau], dureeHeures: 10, heuresNuit: 0, tauxHoraire: 20, contratPreference,
  natureTvaPrestation: contratPreference === 'SALARIE' ? null : 'PRESTATION_TAXABLE',
  modeAttribution: 'CANDIDATURE', estUrgente: false, niveauUrgence: 1, tauxCommission: 15,
  toleranceGpsMetres: null, qrAutoGenere: true, etablissementType: 'EHPAD',
  etablissementId: '79000000-0000-4000-8000-000000000001', liberalRestreint: false, modeExerciceMission: null,
});

const ligne = (scope: HTMLElement, libelle: string) => within(scope).getByText(libelle, { exact: true }).parentElement!;

// Composant réellement monté par FormulaireMission (attente de 400 ms comprise).
const Encart = ({ contratPreference }: { contratPreference: RecapMissionData['contratPreference'] }) => (
  <EncartFraisMission etablissementId="79000000-0000-4000-8000-000000000001" sansEtablissement={false}
    tauxHoraire={20} tauxActuel={15} contratPreference={contratPreference} creneaux={[creneau]} />
);

describe('estimation des frais avant publication', () => {
  beforeEach(() => mocks.rpc.mockReset());

  it('récapitulatif salarié sans majoration : 200,00 + IFM 20,00 + ICP 22,00, frais 36,30 (et non 30,00)', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 200, net_a_payer: 242 }, error: null });
    render(<ModalRecapMission ouvert data={donnees('SALARIE')} onModifier={vi.fn()} onConfirmer={vi.fn()} />);
    const dialogue = await screen.findByRole('dialog');
    await within(dialogue).findByText('Total brut estimé, majorations incluses');
    expect(ligne(dialogue, 'Taux de base')).toHaveTextContent(/^Taux de base20\.00 €\/h$/);
    expect(ligne(dialogue, 'Total brut estimé, majorations incluses')).toHaveTextContent(/^Total brut estimé, majorations incluses200\.00 €$/);
    expect(ligne(dialogue, 'IFM (10%)')).toHaveTextContent(/^IFM \(10%\)20\.00 €$/);
    expect(ligne(dialogue, 'ICP (10%)')).toHaveTextContent(/^ICP \(10%\)22\.00 €$/);
    expect(within(dialogue).getByText(/Frais Jolene \(15% HT\)/).parentElement).toHaveTextContent('+36.30 €');
    expect(within(dialogue).getByText('Calcul : 15% HT × 242.00 € brut total (base + IFM + ICP)')).toBeInTheDocument();
    expect(ligne(dialogue, 'TVA 20 % sur les frais Jolene')).toHaveTextContent('+7.26 €');
    expect(within(dialogue).getByText('Total estimé avant charges employeur').parentElement).toHaveTextContent('285.56 €');
    expect(dialogue).not.toHaveTextContent('+30.00 €');
    expect(dialogue).toHaveTextContent('Estimation indicative. Le bulletin employeur fera foi et ajoutera les charges applicables au CDD.');
    expect(within(dialogue).getByRole('button', { name: /Publier/ })).toBeEnabled();
    expect(mocks.rpc).toHaveBeenCalledWith('fn_calculer_remuneration_mission', {
      p_debut: creneau.debut, p_fin: creneau.fin, p_taux_base: 20,
      p_etablissement_id: '79000000-0000-4000-8000-000000000001',
    });
  });

  it('récapitulatif salarié avec 4 h de nuit à +25 % : brut 220,00, base 266,20, frais 39,93', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 220 }, error: null });
    render(<ModalRecapMission ouvert data={donnees('SALARIE')} onModifier={vi.fn()} onConfirmer={vi.fn()} />);
    const dialogue = await screen.findByRole('dialog');
    await within(dialogue).findByText('Total brut estimé, majorations incluses');
    expect(ligne(dialogue, 'Total brut estimé, majorations incluses')).toHaveTextContent('220.00 €');
    expect(within(dialogue).getByText(/Frais Jolene \(15% HT\)/).parentElement).toHaveTextContent('+39.93 €');
    expect(within(dialogue).getByText('Calcul : 15% HT × 266.20 € brut total (base + IFM + ICP)')).toBeInTheDocument();
  });

  it('récapitulatif libéral : frais sur les honoraires majorations incluses, sans IFM ni ICP', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 220, net_a_payer: 266.2 }, error: null });
    render(<ModalRecapMission ouvert data={donnees('LIBERAL')} onModifier={vi.fn()} onConfirmer={vi.fn()} />);
    const dialogue = await screen.findByRole('dialog');
    await within(dialogue).findByText('Honoraires estimés HT, majorations incluses');
    expect(ligne(dialogue, 'Honoraires estimés HT, majorations incluses')).toHaveTextContent('220.00 €');
    expect(within(dialogue).getByText(/Frais Jolene \(15% HT\)/).parentElement).toHaveTextContent('+33.00 €');
    expect(within(dialogue).getByText('Total estimé hors éventuelle TVA sur les honoraires').parentElement).toHaveTextContent('259.60 €');
    expect(within(dialogue).queryByText('IFM (10%)')).toBeNull();
    expect(within(dialogue).queryByText(/brut total \(base \+ IFM \+ ICP\)/)).toBeNull();
  });

  for (const preference of ['SALARIE', 'TOUS'] as const) {
    it(`récapitulatif ${preference} : attente bloquante, mais un échec laisse publier avec le taux et sans montant`, async () => {
      let resoudre!: (v: unknown) => void;
      mocks.rpc.mockReturnValue(new Promise(r => { resoudre = r; }));
      render(<ModalRecapMission ouvert data={donnees(preference)} onModifier={vi.fn()} onConfirmer={vi.fn()} />);
      const dialogue = await screen.findByRole('dialog');
      expect(within(dialogue).getByRole('status')).toHaveTextContent('Calcul du brut et des majorations…');
      expect(within(dialogue).getByRole('button', { name: /Publier/ })).toBeDisabled();
      resoudre({ data: { total_brut: null }, error: null });
      expect(await within(dialogue).findByRole('alert')).toHaveTextContent('Le coût avec majorations ne peut pas être calculé. Revenez au formulaire puis réessayez.');
      expect(within(dialogue).getByText('Frais Jolene : 15 % HT', { exact: true })).toBeInTheDocument();
      expect(within(dialogue).getByRole('button', { name: /Publier/ })).toBeEnabled();
      expect(within(dialogue).queryByText(/Total estimé/)).toBeNull();
      expect(dialogue).not.toHaveTextContent(/\d+\.\d{2} €(?!\/h)/);
    });
  }

  it('récapitulatif libéral : attente et échec bloquent la publication, comme sur main', async () => {
    let resoudre!: (v: unknown) => void;
    mocks.rpc.mockReturnValue(new Promise(r => { resoudre = r; }));
    render(<ModalRecapMission ouvert data={donnees('LIBERAL')} onModifier={vi.fn()} onConfirmer={vi.fn()} />);
    const dialogue = await screen.findByRole('dialog');
    expect(within(dialogue).getByRole('status')).toHaveTextContent('Calcul des honoraires et majorations…');
    expect(within(dialogue).getByRole('button', { name: /Publier/ })).toBeDisabled();
    resoudre({ data: { total_brut: null }, error: null });
    expect(await within(dialogue).findByRole('alert')).toHaveTextContent('Le coût avec majorations ne peut pas être calculé. Revenez au formulaire puis réessayez.');
    expect(within(dialogue).getByRole('button', { name: /Publier/ })).toBeDisabled();
    expect(within(dialogue).queryByText('Frais Jolene : 15 % HT')).toBeNull();
  });

  // Un montage du formulaire = un fournisseur de cache (FormulaireMission l'installe).
  const MontageFormulaire = ({ recap }: { recap: boolean }) => (
    <FournisseurCacheEstimationFrais>
      <Encart contratPreference="SALARIE" />
      {recap && <ModalRecapMission ouvert data={donnees('SALARIE')} onModifier={vi.fn()} onConfirmer={vi.fn()} />}
    </FournisseurCacheEstimationFrais>
  );

  it('même montage : le récapitulatif reprend le brut déjà calculé par l encart', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 200 }, error: null });
    const vue = render(<MontageFormulaire recap={false} />);
    await screen.findByText('Total brut estimé, majorations incluses');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    vue.rerender(<MontageFormulaire recap />);
    const dialogue = await screen.findByRole('dialog');
    expect(within(dialogue).getByText(/Frais Jolene \(15% HT\)/).parentElement).toHaveTextContent('+36.30 €');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('nouveau montage du formulaire (majorations changées dans le profil) : tout est redemandé au serveur', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 200 }, error: null });
    const premier = render(<MontageFormulaire recap={false} />);
    await screen.findByText(/~36\.30 €/);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    premier.unmount();
    // L'établissement a relevé sa majoration : la RPC renvoie un autre brut pour le même créneau.
    mocks.rpc.mockResolvedValue({ data: { total_brut: 220 }, error: null });
    render(<MontageFormulaire recap={false} />);
    expect(await screen.findByText(/~39\.93 €/)).toBeInTheDocument();
    expect(screen.queryByText(/~36\.30 €/)).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('deux montages simultanés ne partagent rien', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 200 }, error: null });
    render(<><MontageFormulaire recap={false} /><MontageFormulaire recap={false} /></>);
    expect(await screen.findAllByText(/~36\.30 €/)).toHaveLength(2);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('récapitulatif monté sans formulaire : cache local, recalcul à chaque montage', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 200 }, error: null });
    const vue = render(<ModalRecapMission ouvert data={donnees('SALARIE')} onModifier={vi.fn()} onConfirmer={vi.fn()} />);
    await screen.findByText('Total brut estimé, majorations incluses');
    vue.unmount();
    render(<ModalRecapMission ouvert data={donnees('SALARIE')} onModifier={vi.fn()} onConfirmer={vi.fn()} />);
    await screen.findByText('Total brut estimé, majorations incluses');
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('encart du formulaire salarié : mêmes montants que le récapitulatif', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 200 }, error: null });
    const { container } = render(<Encart contratPreference="SALARIE" />);
    expect(screen.getByRole('status')).toHaveTextContent('Calcul du brut et des majorations…');
    await screen.findByText('Total brut estimé, majorations incluses');
    expect(container).toHaveTextContent([
      'Frais Jolene distincts', 'Taux appliqué : 15% HT (18% TTC)',
      'Total brut estimé, majorations incluses~200.00 €', 'IFM (10%)~20.00 €', 'ICP (10%)~22.00 €',
      'Frais Jolene HT (15%)~36.30 €', 'Calcul : 15% HT × 242.00 € brut total (base + IFM + ICP)',
      'TVA (20%)~7.26 €', 'Frais Jolene TTC~43.56 €',
    ].join(''));
  });

  it('encart du formulaire libéral : majorations incluses, plus de mention « hors majorations »', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 220 }, error: null });
    const { container } = render(<Encart contratPreference="LIBERAL" />);
    await screen.findByText('Honoraires estimés HT, majorations incluses');
    expect(container).toHaveTextContent('Honoraires estimés HT, majorations incluses~220.00 €Frais Jolene HT (15%)~33.00 €TVA (20%)~6.60 €Frais Jolene TTC~39.60 €');
    expect(container).not.toHaveTextContent(/hors majorations|IFM/);
  });

  it('encart du formulaire : erreur du calcul serveur', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'refus' } });
    render(<Encart contratPreference="TOUS" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Le coût avec majorations ne peut pas être calculé.');
  });

  it('encart du formulaire TOUS : estimation salariée, frais TTC « selon le régime finalement retenu »', async () => {
    mocks.rpc.mockResolvedValue({ data: { total_brut: 200 }, error: null });
    const { container } = render(<Encart contratPreference="TOUS" />);
    await screen.findByText('Base proposée — brut salarié ou honoraires HT, majorations incluses');
    expect(container).toHaveTextContent('Frais Jolene HT (15%)~36.30 €');
    expect(container).toHaveTextContent('Frais Jolene TTC selon le régime finalement retenu~43.56 €');
  });
});
