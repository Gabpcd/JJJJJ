// Clés d'API Supabase publishable (sb_publishable_…) et secret (sb_secret_…).
//
// Ces clés ne sont pas des JWT : elles vont dans l'en-tête `apikey`. Envoyées en
// `Authorization: Bearer`, elles sont refusées (« Invalid JWT ») partout où la
// plateforme vérifie un JWT, en particulier le `verify_jwt` des edge functions.
// Auth et PostgREST tolèrent aujourd'hui un Bearer qui répète la clé (supabase-js le
// fait sans session), mais rien ne l'exige : ici, un Bearer ne porte qu'un JWT de
// session utilisateur obtenu par Supabase Auth.
// Source : https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys
//
// Aucune fonction d'ici n'inclut une clé ou un extrait de réponse dans un message
// d'erreur : les journaux GitHub Actions du dépôt sont publics.

export const MOTIF_CLE_PUBLISHABLE = /^sb_publishable_[A-Za-z0-9_-]{16,}$/;
export const MOTIF_CLE_SECRETE = /^sb_secret_[A-Za-z0-9_-]{16,}$/;
const PREFIXE_CLE = /^sb_(?:publishable|secret)_/;

/**
 * Retient, dans la réponse de `GET /v1/projects/{ref}/api-keys?reveal=true`, la clé
 * publishable et la clé secret actives nommées `default`. Une clé désactivée, en
 * double ou masquée (réponse lue sans `reveal=true`) n'est jamais retenue : la
 * valeur correspondante vaut alors `null`.
 */
export function choisirClesSupabase(rows) {
  const actives = Array.isArray(rows) ? rows.filter(k => k && typeof k === 'object' && k.disabled !== true) : [];
  const une = (type, motif) => {
    const trouvees = actives.filter(k => k.type === type && k.name === 'default');
    return trouvees.length === 1 && typeof trouvees[0].api_key === 'string' && motif.test(trouvees[0].api_key)
      ? trouvees[0].api_key : null;
  };
  const publishable = une('publishable', MOTIF_CLE_PUBLISHABLE);
  const secret = une('secret', MOTIF_CLE_SECRETE);
  return { publishable, secret };
}

/** Décompte publiable d'une liste de clés : des entiers par type connu, jamais un nom ni une valeur. */
export function decompterClesSupabase(rows) {
  const liste = Array.isArray(rows) ? rows : [];
  const compte = type => liste.filter(k => k?.type === type).length;
  const legacy = compte('legacy'), publishable = compte('publishable'), secret = compte('secret');
  return { legacy, publishable, secret, autre: liste.length - legacy - publishable - secret,
    desactivees: liste.filter(k => k?.disabled === true).length };
}

/**
 * En-têtes d'un appel au projet (Auth, PostgREST, Storage, edge functions) : la clé
 * dans `apikey` seulement ; un Bearer seulement pour un JWT de session utilisateur.
 */
export function enTetesProjet(cle, jetonUtilisateur) {
  if (typeof cle !== 'string' || !(MOTIF_CLE_PUBLISHABLE.test(cle) || MOTIF_CLE_SECRETE.test(cle))) {
    throw new Error('Clé de projet Supabase publishable ou secret attendue.');
  }
  if (jetonUtilisateur === undefined || jetonUtilisateur === null) return { apikey: cle };
  if (typeof jetonUtilisateur !== 'string' || !jetonUtilisateur || PREFIXE_CLE.test(jetonUtilisateur)) {
    throw new Error('Bearer réservé au jeton de session utilisateur, jamais une clé d’API.');
  }
  return { apikey: cle, Authorization: `Bearer ${jetonUtilisateur}` };
}

/**
 * `fetch` pour supabase-js : sans session, le client recopie sa clé dans
 * `Authorization: Bearer`. Ce Bearer est retiré quand il répète une clé publishable
 * ou secret ; le Bearer d'un jeton de session reste intact.
 */
export function fetchSansCleEnBearer(fetcher = (...args) => globalThis.fetch(...args)) {
  return (input, init = {}) => {
    // Un `Request` sans `init.headers` porte ses propres en-têtes : les reprendre.
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
    const autorisation = headers.get('Authorization');
    if (autorisation && PREFIXE_CLE.test(autorisation.replace(/^Bearer\s+/i, ''))) headers.delete('Authorization');
    return fetcher(input, { ...init, headers });
  };
}
