import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { alerteLivree } from './alertePushLivree';

describe('alerteLivree : seule une livraison confirmée par send-push compte', () => {
  it('push livré ou repli e-mail confirmé : livrée', () => {
    expect(alerteLivree({ success: true, sent: 1, total: 1 }, null)).toBe(true);
    expect(alerteLivree({ success: true, sent: 0, email_fallback: true }, null)).toBe(true);
  });

  it.each([
    ['préférence désactivée', { success: true, skipped: true, reason: 'preference_user_off' }],
    ['aucun appareil inscrit', { success: true, skipped: true, reason: 'no_active_token', sent: 0 }],
    ['compte de test', { success: true, skipped: true, reason: 'test_account' }],
    ['issue inconnue', { success: false, pending: true }],
    ['issue inconnue, succès annoncé', { success: true, pending: true }],
    ['échec explicite', { success: false, error: 'Fallback email non confirmé' }],
    ['réponse vide', null],
  ])('%s : non livrée', (_cas, data) => {
    expect(alerteLivree(data, null)).toBe(false);
  });

  it('erreur d\'appel : non livrée, même avec un corps de succès', () => {
    expect(alerteLivree({ success: true }, new Error('503'))).toBe(false);
  });

  it('le pool d\'urgence n\'annonce une alerte envoyée qu\'après une livraison confirmée', () => {
    const page = readFileSync('src/pages/PoolUrgenceEtablissement.tsx', 'utf8');
    const appels = page.match(/const \{ data, error \} = await supabase\.functions\.invoke\('send-push'/g) ?? [];
    expect(appels).toHaveLength(2);
    expect(page).toContain('if (!alerteLivree(data, error)) toast.error("Erreur lors de l\'envoi de l\'alerte");');
    expect(page).toContain('if (alerteLivree(data, error)) sent++;');
    expect(page).toContain('if (sent === 0 && disponibles.length > 0) toast.error("Erreur lors de l\'envoi de l\'alerte");');
    expect(page).not.toMatch(/if \(!error\) sent\+\+/);
  });
});
