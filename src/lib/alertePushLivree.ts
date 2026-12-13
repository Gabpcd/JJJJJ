/**
 * Une réponse 2xx de send-push peut signaler une alerte non délivrée
 * (préférence désactivée, aucun appareil inscrit, compte de test) ou dont
 * l'issue est inconnue : seule une livraison confirmée compte comme envoyée.
 */
export function alerteLivree(data: unknown, error: unknown): boolean {
  const r = data as { success?: unknown; skipped?: unknown; pending?: unknown } | null;
  return !error && r?.success === true && !r.skipped && !r.pending;
}
