-- Prospection : zones étendues, textes plus courts, file qui ne tourne plus en rond (18/12/2026).
--
-- Constat prod du 17/12 (lecture seule) : aucun établissement client ; les agents
-- préparent 60 emails et 60 fiches d'appel en brouillon sur trois départements
-- (75, 92, 56), file plafonnée à 60, quota de 20 par jour. Rien n'a jamais été
-- validé ni envoyé. Les 127 emails expirés ne portent que sur 115 établissements,
-- et 120 établissements ont reçu deux ou trois brouillons : un brouillon jamais
-- validé puis expiré libère sa cible, qui revient en tête au passage suivant (même
-- score, même rang), si bien que les mêmes établissements reviennent en boucle et
-- que le reste de la réserve n'est jamais proposé.
--
-- Ce lot, sans aucun envoi (les agents n'écrivent que des brouillons ; la
-- fondatrice valide et envoie elle-même depuis sa messagerie, ou appelle) :
--   1. Zones : Île-de-France (75, 77, 78, 91, 92, 93, 94, 95), Bretagne (22, 29,
--      35, 56) et Loire-Atlantique (44). Adresses ouvertes relevées le 17/12 :
--      866 ; téléphones : beaucoup plus. File des emails portée à 150, quota à 40
--      par jour (justification dans la PR). Liste d'appels inchangée (30 par
--      semaine, 60 en file : ce qu'une personne peut appeler).
--   2. Rotation : à chaque passage, les établissements jamais proposés passent
--      avant ceux dont un brouillon a déjà expiré (email et appel). La règle de
--      disponibilité (private.fn_growth_prospects_cibles) ne change pas : un
--      brouillon jamais validé puis expiré libère toujours la cible.
--   3. Textes : emails, relance, fiches d'appel et publications plus courts, un
--      seul appel à l'action (répondre à l'email, ou écrire à la fondatrice),
--      aucune promesse de délai ni de volume, aucune comparaison avec un autre
--      type de prestataire. La commission est décrite par UNE phrase, la même
--      partout (private.fn_growth_phrase_commission), faite de deux fragments
--      publiés mot pour mot sur /recruter-soignants (src/pages/RecruterSoignants.tsx
--      et sa FAQ, src/lib/seo-contenu/recruter-soignants.ts), sans détailler
--      l'assiette (écart décrit dans docs/COMMISSION_ASSIETTE_ECART.md).
--      Chiffres BMO : ceux que publie le baromètre du site, jamais la valeur
--      brute de acquisition_territoires (private.fn_growth_bmo_publie, § 1 bis).
--      « Nous démarrons dans votre secteur » devient « Jolene démarre et je
--      cherche les premiers établissements avec qui travailler dans votre
--      département » ; la publication LinkedIn tire ses zones de la configuration
--      (private.fn_growth_zones_libelle) au lieu de les écrire en dur.
--      Conservés : identité de l'expéditrice, provenance de l'adresse et moyen
--      de s'opposer (private.fn_growth_mention_opposition, inchangée, en dernier
--      paragraphe), mêmes contrôles cible par cible.
--   4. Relance : une seule (étape 2), au plus tôt 7 jours après l'envoi constaté
--      de l'étape 1, sans réponse ni opposition. L'étape 3 n'est plus préparée.
--   5. Les brouillons en file (jamais validés) gardent l'ancien texte : ils
--      expirent ici avec un motif dédié et leur clé est libérée, comme à
--      l'expiration ordinaire ; ces expirations ne consomment ni le quota du
--      jour (email) ni celui de la semaine (appels). Aucune suppression.
--
-- Garde-fous 9.0 n°2 : les quatre corps redéfinis sont ceux de la production
-- (md5(prosrc) relus le 17/12/2026, identiques aux derniers fichiers du dépôt :
-- fn_growth_agent_prospection et fn_growth_agent_appels de 20261124170000,
-- fn_growth_script_appel de 20261124123500, fn_growth_agent_posts de
-- 20261120150000). Préflight fail-closed ci-dessous.
-- Toutes les fonctions restent SECURITY INVOKER dans le schéma private, sans
-- droit pour anon ni authenticated. Aucun envoi, aucun cron, aucune activation
-- de automatisations_marketing_actives.
-- Aucun BEGIN/COMMIT : la CLI ou le banc appelant possède la transaction.
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Préflight : corps LIVE attendus, fonctions neuves absentes, dépendances présentes
-- ---------------------------------------------------------------------------
DO $prospection_zones_avant$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT v.signature, v.empreinte, v.volatilite, f.prosrc, f.prosecdef, f.provolatile, f.proconfig
    FROM (VALUES
      ('private.fn_growth_agent_prospection()', 'dba4b7688825812396c35d19991df2ae', 'v'),
      ('private.fn_growth_agent_appels()', 'b12d610576ddca86c5bd2ce46ff3f349', 'v'),
      ('private.fn_growth_script_appel(text)', 'fc4dac78e91d39306e4b43d469692662', 'i'),
      ('private.fn_growth_agent_posts()', '479b0910f98f647b9ce631c71efde216', 'v')
    ) AS v(signature, empreinte, volatilite)
    LEFT JOIN pg_catalog.pg_proc f ON f.oid = pg_catalog.to_regprocedure(v.signature)
  LOOP
    IF p.prosrc IS NULL
      OR pg_catalog.md5(p.prosrc) <> p.empreinte
      OR p.prosecdef IS DISTINCT FROM false
      OR p.provolatile::text <> p.volatilite
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
    THEN
      RAISE EXCEPTION 'PROSPECTION_ZONES_SOURCE_AVANT_DIVERGENTE : % en base (md5 %, prosecdef %, volatilité %) ne correspond plus au corps du dépôt (md5 %). Redéfinition refusée : repartir de la définition LIVE (CLAUDE.md, garde-fous 9.0 n°2).',
        p.signature, COALESCE(pg_catalog.md5(p.prosrc), 'fonction absente'), p.prosecdef, p.provolatile, p.empreinte;
    END IF;
  END LOOP;

  IF pg_catalog.to_regprocedure('private.fn_growth_motif_texte_remplace()') IS NOT NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_phrase_commission()') IS NOT NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_zones_libelle(text[])') IS NOT NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_bmo_publie(text,text)') IS NOT NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_bmo_phrase(text,text)') IS NOT NULL
  THEN
    RAISE EXCEPTION 'PROSPECTION_ZONES_HELPER_DEJA_PRESENT : une fonction private.fn_growth_* de ce lot existe déjà en base sans migration du dépôt.';
  END IF;

  -- Fonctions sur lesquelles reposent les nouveaux corps.
  IF pg_catalog.to_regprocedure('private.fn_growth_prospects_cibles()') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_mention_opposition(text,text)') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_email_source(text,text)') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_appel_bloque(text,text,text)') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_motif_expiration_mssante()') IS NULL
  THEN
    RAISE EXCEPTION 'PROSPECTION_ZONES_DEPENDANCE_ABSENTE : une fonction private.fn_growth_* attendue manque.';
  END IF;

END;
$prospection_zones_avant$;

-- ---------------------------------------------------------------------------
-- 1. Sources uniques : motif d'expiration, phrase de commission, zones
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.fn_growth_motif_texte_remplace()
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $body$
  SELECT 'Texte remplacé le 18/12/2026 (zones et textes de prospection) : brouillon jamais validé, régénéré par l''agent avec le nouveau texte'::text;
$body$;

-- La phrase de commission, la même dans l'email, la fiche d'appel et la
-- publication, faite de deux fragments publiés sur /recruter-soignants :
-- « Une commission de 15 % HT, soit 18 % TTC avec la TVA de 20 %, » (page,
-- src/pages/RecruterSoignants.tsx) et « sans abonnement ni frais d'entrée. Vous
-- ne payez que lorsque vous recrutez. » (FAQ, src/lib/seo-contenu/recruter-soignants.ts).
-- L'assiette n'est pas détaillée : l'écart entre les pages publiques est décrit
-- dans docs/COMMISSION_ASSIETTE_ECART.md et relève de la décision de la
-- fondatrice. Mot pour mot : garde tests/node/prospection-zones-textes.node.mjs.
-- La modifier, c'est modifier un texte à portée contractuelle (CLAUDE.md, HARD STOP n°4).
CREATE OR REPLACE FUNCTION private.fn_growth_phrase_commission()
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $body$
  SELECT 'Une commission de 15 % HT, soit 18 % TTC avec la TVA de 20 %, sans abonnement ni frais d''entrée. Vous ne payez que lorsque vous recrutez.'::text;
$body$;

-- Zones de démarrage, lues dans la configuration : « en Île-de-France, en
-- Bretagne et en Loire-Atlantique ». Une région n'est nommée que si tous ses
-- départements sont ciblés ; sinon chaque département l'est. Un département
-- que cette table ne connaît pas rend NULL : la phrase est alors omise plutôt
-- que fausse (verrou explicite, pas de libellé deviné).
CREATE OR REPLACE FUNCTION private.fn_growth_zones_libelle(p_depts text[])
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $body$
DECLARE
  v_idf text[] := ARRAY['75', '77', '78', '91', '92', '93', '94', '95'];
  v_bzh text[] := ARRAY['22', '29', '35', '56'];
  v_noms jsonb := jsonb_build_object(
    '75', 'à Paris', '77', 'en Seine-et-Marne', '78', 'dans les Yvelines', '91', 'dans l''Essonne',
    '92', 'dans les Hauts-de-Seine', '93', 'en Seine-Saint-Denis', '94', 'dans le Val-de-Marne',
    '95', 'dans le Val-d''Oise', '22', 'dans les Côtes-d''Armor', '29', 'dans le Finistère',
    '35', 'en Ille-et-Vilaine', '56', 'dans le Morbihan', '44', 'en Loire-Atlantique');
  v_depts text[];
  v_parts text[] := ARRAY[]::text[];
  v_d text;
  v_n integer;
BEGIN
  SELECT array_agg(DISTINCT btrim(d)) INTO v_depts
  FROM unnest(COALESCE(p_depts, ARRAY[]::text[])) AS d
  WHERE NULLIF(btrim(d), '') IS NOT NULL;
  IF v_depts IS NULL THEN
    RETURN NULL;
  END IF;
  FOREACH v_d IN ARRAY v_depts LOOP
    IF NOT v_noms ? v_d THEN
      RETURN NULL;
    END IF;
  END LOOP;

  IF v_depts @> v_idf THEN
    v_parts := v_parts || 'en Île-de-France'::text;
  ELSE
    FOREACH v_d IN ARRAY v_idf LOOP
      IF v_d = ANY (v_depts) THEN v_parts := v_parts || (v_noms->>v_d); END IF;
    END LOOP;
  END IF;
  IF v_depts @> v_bzh THEN
    v_parts := v_parts || 'en Bretagne'::text;
  ELSE
    FOREACH v_d IN ARRAY v_bzh LOOP
      IF v_d = ANY (v_depts) THEN v_parts := v_parts || (v_noms->>v_d); END IF;
    END LOOP;
  END IF;
  IF '44' = ANY (v_depts) THEN
    v_parts := v_parts || (v_noms->>'44');
  END IF;

  v_n := cardinality(v_parts);
  IF v_n = 1 THEN
    RETURN v_parts[1];
  END IF;
  RETURN array_to_string(v_parts[1:v_n - 1], ', ') || ' et ' || v_parts[v_n];
END;
$body$;

-- ---------------------------------------------------------------------------
-- 1 bis. Chiffres BMO : ce que publie le baromètre du site, rien d'autre
-- ---------------------------------------------------------------------------
-- Constat prod du 17/12 : 21 emails et 1 publication du Morbihan citaient
-- « 971 projets d'aides-soignants, dont 74 % jugés difficiles ». Le baromètre dit
-- « au moins 971 » et ne donne aucune part : une valeur de bassin y est masquée.
-- acquisition_territoires suit l'ancienne méthode (bassins masqués retirés du
-- dénominateur, aucun total « au moins ») et son bmo_precision = 'EXACT' dit
-- seulement que le code métier de l'enquête est exact, pas qu'aucune valeur
-- n'est masquée. La règle du site (CLAUDE.md, Pages publiques n° 7,
-- scripts/seo/extraire-bmo.mjs) : total « au moins » dès qu'une valeur est
-- masquée, part seulement si aucune ne l'est.
-- Valeurs : src/lib/seo-bmo-2026.json (entrée AS, aides-soignants, seule
-- catégorie exacte que les agents citent), pour les treize départements ciblés ;
-- égalité gardée par tests/node/prospection-zones-textes.node.mjs. Hors de cette
-- table (autre département, autre métier) : NULL, donc aucun chiffre cité.
CREATE OR REPLACE FUNCTION private.fn_growth_bmo_publie(p_departement text, p_profession text)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $body$
  SELECT jsonb_build_object(
    'annee', 2026,
    'projets', v.projets,
    'partiel', v.partiel,
    'difficulte_pct', CASE WHEN v.part IS NULL THEN NULL ELSE round(v.part) END,
    'source', 'Enquête BMO 2026, France Travail')
  FROM (VALUES
    ('75', 1104, false, 28.08), ('77', 814, false, NULL), ('78', 654, false, 65.44),
    ('91', 746, false, 38.74), ('92', 1860, false, 22.15), ('93', 653, false, 41.5),
    ('94', 762, false, 37.66), ('95', 546, false, NULL), ('22', 657, true, NULL),
    ('29', 1587, false, 50.28), ('35', 1752, false, NULL), ('56', 971, true, NULL),
    ('44', 1649, true, NULL)
  ) AS v(departement, projets, partiel, part)
  WHERE p_profession = 'AS' AND v.departement = btrim(p_departement);
$body$;

-- La phrase du baromètre (src/lib/seo-routes.ts, phraseBmo), à l'identique :
-- « au moins » quand le total est un minimum, la part seulement quand elle est
-- calculable. NULL hors de la table : aucun chiffre.
CREATE OR REPLACE FUNCTION private.fn_growth_bmo_phrase(p_departement text, p_profession text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $body$
  SELECT format('Dans le département %s, les employeurs déclarent %s%s projets de recrutement d’aides-soignants en %s%s (%s).',
    btrim(p_departement),
    CASE WHEN (b->>'partiel')::boolean THEN 'au moins ' ELSE '' END,
    CASE WHEN (b->>'projets')::integer >= 1000
      THEN ((b->>'projets')::integer / 1000)::text || U&'\202F' || lpad(((b->>'projets')::integer % 1000)::text, 3, '0')
      ELSE b->>'projets' END,
    b->>'annee',
    CASE WHEN b->>'difficulte_pct' IS NOT NULL THEN format(', dont %s %% jugés difficiles', b->>'difficulte_pct') ELSE '' END,
    b->>'source')
  FROM (SELECT private.fn_growth_bmo_publie(p_departement, p_profession) AS b) x
  WHERE b IS NOT NULL;
$body$;

REVOKE ALL ON FUNCTION private.fn_growth_bmo_publie(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.fn_growth_bmo_phrase(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.fn_growth_motif_texte_remplace() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.fn_growth_phrase_commission() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.fn_growth_zones_libelle(text[]) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Script d'appel : plus court, phrase de commission unique, démarrage vrai
-- ---------------------------------------------------------------------------
-- Corps LIVE (20261124123500) repris : mêmes ouverture, présentation, origine du
-- numéro et possibilité de ne plus être rappelé ; la commission vient de la
-- source unique (même texte qu'avant) ; « Nous démarrons dans votre secteur »
-- devient une phrase vraie, sans délai proposé.
CREATE OR REPLACE FUNCTION private.fn_growth_script_appel(p_type text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $body$
  SELECT CASE WHEN p_type = 'ECOLE_SANTE' THEN concat_ws(E'\n\n',
    'Bonjour, Gabrielle, fondatrice de Jolene. Pourrais-je parler à la personne qui accompagne l''insertion professionnelle de vos étudiants et de vos jeunes diplômés ?',
    'Jolene met en relation des soignants et des établissements de santé pour des missions et remplacements ponctuels. L''inscription est gratuite pour les soignants.',
    'Jolene démarre et j''aimerais la faire connaître à vos jeunes diplômés. Seriez-vous ouvert à un échange de quinze minutes pour voir comment la présenter à vos promotions ?',
    'Je vous appelle au numéro de votre établissement, publié dans les annuaires publics des établissements de santé (répertoire FINESS et Annuaire Santé). Si vous préférez ne pas être rappelé, dites-le-moi : je le note et Jolene ne vous rappellera plus.')
  ELSE concat_ws(E'\n\n',
    'Bonjour, Gabrielle, fondatrice de Jolene. Pourrais-je parler à la personne qui organise les remplacements de soignants ?',
    'Jolene est une plateforme de mise en relation directe entre les établissements de santé et des soignants vérifiés, pour des missions et remplacements ponctuels. Vous publiez votre besoin, des soignants vérifiés candidatent, et le contrat est signé en ligne.',
    private.fn_growth_phrase_commission(),
    'Jolene démarre et je cherche les premiers établissements avec qui travailler dans votre département. Auriez-vous une absence à venir que nous pourrions publier ensemble ?',
    'Je vous appelle au numéro de votre établissement, publié dans les annuaires publics des établissements de santé (répertoire FINESS et Annuaire Santé). Si vous préférez ne pas être rappelé, dites-le-moi : je le note et Jolene ne vous rappellera plus.')
  END;
$body$;

-- ---------------------------------------------------------------------------
-- 3. Agent 1 — prospection email
-- ---------------------------------------------------------------------------
-- Corps LIVE (20261124170000) repris, à cinq endroits près :
--   * le quota du jour ignore aussi les brouillons expirés par ce lot ;
--   * sélection : les établissements jamais proposés d'abord (deja_proposes),
--     puis l'alternance par département et le score, comme avant ;
--   * textes du premier contact (établissement, école) : plus courts, un seul
--     appel à l'action (répondre), commission par la source unique ; le lien
--     suivi reste dans la colonne lien, plus dans le corps ;
--   * relance : une seule (étape 2), au plus tôt 7 jours après l'envoi constaté
--     de l'étape 1 par cet agent ; l'étape 3 n'est plus préparée ;
--   * résultat : nombre de cibles reproposées.
-- Inchangés : verrou « mention historique absente », contrôles cible par cible
-- (STOP, adresse déjà en séquence, origine sans mention), mention d'opposition
-- en dernier paragraphe, contexte et idempotence.
CREATE OR REPLACE FUNCTION private.fn_growth_agent_prospection()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $body$
DECLARE
  v_depts text[] := private.fn_growth_config_liste('agents_departements_cibles', '75,92,56');
  v_quota integer := private.fn_growth_config_int('agents_prospection_quota_jour', 20, 0, 100);
  v_file_max integer := private.fn_growth_config_int('agents_prospection_file_max', 60, 0, 500);
  v_signature text := private.fn_growth_config('prospection_signature', E'Gabrielle\nFondatrice de Jolene');
  v_mention text := private.fn_growth_config('prospection_mention_opposition', NULL);
  v_deja integer;
  v_file integer;
  v_place integer;
  v_crees integer := 0;
  v_reproposes integer := 0;
  v_relances integer := 0;
  v_exclus_stop integer := 0;
  v_n integer;
  r record;
  c record;
  v_sujet text;
  v_corps text;
  v_lien text;
  v_accroche text;
  v_tension text;
  v_etape smallint;
  v_mention_cible text;
  v_source jsonb;
  v_sans_mention integer := 0;
BEGIN
  -- Sans mention d'opposition, aucun brouillon de prospection (verrou explicite).
  IF v_mention IS NULL THEN
    RAISE EXCEPTION 'growth_config.prospection_mention_opposition absente : brouillons de prospection bloqués (docs/AGENTS_CROISSANCE.md §Conformité)';
  END IF;

  SELECT count(*) INTO v_deja
  FROM public.growth_brouillons b
  WHERE b.agent = 'PROSPECTION_ETABLISSEMENT' AND b.sequence_etape = 1
    -- Un brouillon expiré par la correction MSSanté (20261116143942) ou par le
    -- remplacement des textes (20261218090000) ne consomme pas le quota du jour.
    AND NOT (b.statut = 'EXPIRE' AND b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_expiration_mssante())
    AND NOT (b.statut = 'EXPIRE' AND b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_texte_remplace())
    AND b.cree_le >= date_trunc('day', now() AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris';
  SELECT count(*) INTO v_file
  FROM public.growth_brouillons b
  WHERE b.agent = 'PROSPECTION_ETABLISSEMENT' AND b.statut = 'BROUILLON';
  v_place := greatest(0, least(v_quota - v_deja, v_file_max - v_file));

  -- Étape 1 : nouveaux prospects des marchés cibles, jamais contactés.
  -- Les établissements jamais proposés passent avant ceux dont un brouillon a
  -- déjà expiré sans validation (sinon les mêmes reviennent en boucle). Dans
  -- chaque groupe, les départements alternent (rang par département) : la
  -- tension BMO ne doit pas concentrer toute la file sur un seul marché.
  FOR r IN
    SELECT q.*
    FROM (
    SELECT s.*,
           s.pts_type + s.pts_email + s.pts_tel + s.pts_signal + s.pts_tension AS score_total,
           row_number() OVER (
             PARTITION BY s.deja_proposes, s.departement
             ORDER BY s.pts_type + s.pts_email + s.pts_tel + s.pts_signal + s.pts_tension DESC, s.nom, s.finess
           ) AS rang_departement
    FROM (
      SELECT p.finess, p.nom, p.type_jolene, btrim(p.email) AS email, p.telephone,
             p.ville, p.departement,
             p.pts_type,
             CASE
               WHEN split_part(lower(p.email), '@', 1)
                    ~ '^(contact|accueil|direction|directeur|directrice|secretariat|info|rh|recrutement|admin|standard)'
                 THEN 10
               WHEN split_part(lower(p.email), '@', 2)
                    ~ '^(gmail|hotmail|yahoo|outlook|orange|wanadoo|free|sfr|laposte|live)\.'
                 THEN 0
               ELSE 5 END AS pts_email,
             CASE WHEN NULLIF(btrim(p.telephone), '') IS NOT NULL THEN 10 ELSE 0 END AS pts_tel,
             p.pts_signal, p.pts_tension, p.bmo,
             -- Brouillons déjà proposés pour cette cible (une cible disponible n'en
             -- a que d'expirés sans validation).
             (SELECT count(*) FROM public.growth_brouillons b
              WHERE b.cible_type = 'PROSPECT_ETABLISSEMENT' AND b.cible_id = p.finess) AS deja_proposes
      -- Univers ciblé unique (départements, types, adresse ouverte, cible libre).
      FROM private.fn_growth_prospects_cibles() p
      WHERE p.email_utilisable AND p.disponible
    ) s
    ) q
    ORDER BY q.deja_proposes, q.rang_departement, q.score_total DESC, q.nom, q.finess
  LOOP
    EXIT WHEN v_crees >= v_place;

    IF private.fn_growth_destinataire_bloque('PROSPECT_ETABLISSEMENT', r.finess, r.email, r.telephone, NULL) IS NOT NULL THEN
      v_exclus_stop := v_exclus_stop + 1;
      CONTINUE;
    END IF;
    -- Une même adresse (siège, groupe) ne reçoit qu'une séquence.
    IF EXISTS (
      SELECT 1 FROM public.growth_brouillons b
      WHERE lower(b.destinataire_email) = lower(r.email)
        AND (b.statut IN ('BROUILLON', 'VALIDE', 'ENVOYE')
             OR (b.statut = 'EXPIRE' AND b.valide_le IS NOT NULL))
    ) THEN
      CONTINUE;
    END IF;
    -- Mention d'opposition selon l'origine de l'adresse (source unique). Une
    -- origine sans mention ne reçoit aucun brouillon : comptée, puis passée.
    v_source := private.fn_growth_email_source(r.finess, r.email);
    v_mention_cible := private.fn_growth_mention_opposition(r.finess, r.email);
    IF v_mention_cible IS NULL THEN
      v_sans_mention := v_sans_mention + 1;
      CONTINUE;
    END IF;

    -- Donnée BMO gardée dans le contexte de la fiche, plus dans le texte : la
    -- phrase et les valeurs publiées par le baromètre (§ 1 bis), jamais la
    -- valeur brute de acquisition_territoires (qui ne sert plus qu'au score).
    v_tension := private.fn_growth_bmo_phrase(r.departement, 'AS');

    IF r.type_jolene = 'ECOLE_SANTE' THEN
      v_lien := private.fn_growth_lien('/devenir-soignant', 'prospection', 'email',
        'agent-prospection', 'ecole-' || r.departement);
      v_sujet := 'Missions pour vos jeunes diplômés';
      v_corps := concat_ws(E'\n\n',
        'Bonjour,',
        'Je suis Gabrielle, fondatrice de Jolene, une plateforme qui met en relation des soignants et des établissements de santé pour des vacations, des CDD courts et des remplacements. L''inscription est gratuite pour les soignants.',
        format('Jolene démarre et j''aimerais la faire connaître aux jeunes diplômés de %s. Accepteriez-vous un échange de quinze minutes pour voir comment la présenter à vos promotions ? Il suffit de répondre à ce message.', r.nom),
        'Bien cordialement,' || E'\n' || v_signature,
        v_mention_cible);
    ELSE
      v_accroche := CASE r.type_jolene
        WHEN 'EHPAD' THEN 'Pour un EHPAD, cela permet de couvrir un arrêt, un week-end ou des congés avec des aides-soignants et des infirmiers.'
        WHEN 'HANDICAP' THEN 'Pour un établissement médico-social, cela permet de trouver des aides-soignants, des AES ou des infirmiers pour une absence ou un renfort.'
        WHEN 'DOMICILE' THEN 'Pour un service de soins à domicile, cela permet de trouver des aides-soignants ou des infirmiers pour une absence ou un pic d''activité.'
        WHEN 'CENTRE_SANTE' THEN 'Pour un centre de santé, cela permet de trouver un remplaçant (médecin, infirmier, kinésithérapeute) pour une vacation ou des congés.'
        ELSE 'Pour un établissement de soins, cela permet de trouver un renfort (infirmier, aide-soignant, IBODE, IADE) pour une absence ou un pic d''activité.'
      END;
      v_lien := private.fn_growth_lien('/recruter-soignants', 'prospection', 'email',
        'agent-prospection', lower(r.type_jolene) || '-' || r.departement);
      v_sujet := 'Vos remplacements de soignants';
      v_corps := concat_ws(E'\n\n',
        'Bonjour,',
        'Je suis Gabrielle, fondatrice de Jolene, une plateforme qui met en relation directe les établissements de santé et des soignants pour des vacations, des CDD courts et des remplacements.',
        v_accroche,
        'Vous publiez le besoin, des soignants dont l''identité et les qualifications professionnelles sont contrôlées candidatent, et vous choisissez. ' || private.fn_growth_phrase_commission(),
        'Jolene démarre et je cherche les premiers établissements avec qui travailler dans votre département. Si une absence se profile, répondez simplement à ce message : je publie la mission avec vous.',
        'Bien cordialement,' || E'\n' || v_signature,
        v_mention_cible);
    END IF;

    INSERT INTO public.growth_brouillons (
      agent, canal, cible_type, cible_id, destinataire_nom, destinataire_email,
      departement, profession, sequence_etape, sujet, corps, lien, contexte,
      score, idempotence_key, expire_le
    ) VALUES (
      'PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', r.finess,
      r.nom, r.email, r.departement, NULL, 1, v_sujet, v_corps, v_lien,
      jsonb_build_object(
        'type_etablissement', r.type_jolene,
        'ville', r.ville,
        'telephone', NULLIF(btrim(r.telephone), ''),
        'source', CASE WHEN v_source IS NULL
          THEN 'FINESS (établissement) + Annuaire Santé (email)'
          ELSE 'FINESS (établissement) + annuaire pour-les-personnes-agees.gouv.fr (email, jeu ouvert data.gouv.fr)' END,
        -- Origine de l'adresse : source, page du jeu, dates. L'ancienne adresse
        -- en messagerie fermée ne suit pas le brouillon.
        'email_source', v_source - 'remplace',
        'deja_proposes', r.deja_proposes,
        'tension_bmo', v_tension,
        'texte', '20261218',
        'score', jsonb_build_object(
          'type', r.pts_type, 'email', r.pts_email, 'telephone', r.pts_tel,
          'signal_boamp_90j', r.pts_signal, 'tension_bmo_as', r.pts_tension),
        'bmo_as', private.fn_growth_bmo_publie(r.departement, 'AS')),
      r.score_total, 'prospection:' || r.finess || ':etape1', now() + interval '14 days'
    )
    ON CONFLICT (idempotence_key) DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_crees := v_crees + v_n;
    IF v_n > 0 AND r.deja_proposes > 0 THEN
      v_reproposes := v_reproposes + 1;
    END IF;
  END LOOP;

  -- Étape 2, seule relance : contacts CRM ouverts par cet agent, dont l'étape 1
  -- a été marquée envoyée il y a au moins 7 jours, sans réponse, toujours
  -- contactables. Aucune étape 3.
  FOR c IN
    SELECT sc.id, sc.nom, btrim(sc.email) AS email, sc.telephone, sc.finess,
           sc.departement, sc.type_etab, sc.sequence_etape
    FROM public.sales_contacts sc
    WHERE sc.type = 'ETABLISSEMENT'
      AND sc.sequence_active IS TRUE
      AND sc.prochaine_action_le <= now()
      AND sc.derniere_action_type = 'EMAIL_ENVOYE'
      AND sc.statut IN ('CONTACTE', 'RELANCE')
      AND COALESCE(sc.reponse, 'EN_ATTENTE') = 'EN_ATTENTE'
      AND sc.ne_plus_contacter IS NOT TRUE
      AND COALESCE(sc.archive, false) IS FALSE
      AND sc.sequence_etape = 1
      AND NULLIF(btrim(sc.email), '') IS NOT NULL
      -- MSSanté : une relance y serait rejetée comme le premier email.
      AND NOT private.fn_growth_email_mssante(sc.email)
      -- Seuls les contacts ouverts par cet agent (la mention de source reste
      -- exacte), et au plus tôt 7 jours après l'envoi constaté de l'étape 1.
      AND EXISTS (
        SELECT 1 FROM public.growth_brouillons b0
        WHERE b0.agent = 'PROSPECTION_ETABLISSEMENT' AND b0.statut = 'ENVOYE'
          AND b0.cible_type = 'PROSPECT_ETABLISSEMENT' AND b0.cible_id = sc.finess
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.growth_brouillons b0
        WHERE b0.agent = 'PROSPECTION_ETABLISSEMENT' AND b0.statut = 'ENVOYE'
          AND b0.cible_type = 'PROSPECT_ETABLISSEMENT' AND b0.cible_id = sc.finess
          AND COALESCE(b0.envoye_le, now()) > now() - interval '7 days'
      )
    ORDER BY sc.prochaine_action_le
    LIMIT 50
  LOOP
    IF private.fn_growth_destinataire_bloque('CONTACT_CRM', c.id::text, c.email, c.telephone, c.finess) IS NOT NULL THEN
      v_exclus_stop := v_exclus_stop + 1;
      CONTINUE;
    END IF;
    -- La relance porte la mention de l'adresse à laquelle elle part.
    v_mention_cible := private.fn_growth_mention_opposition(c.finess, c.email);
    IF v_mention_cible IS NULL THEN
      v_sans_mention := v_sans_mention + 1;
      CONTINUE;
    END IF;
    v_etape := 2::smallint;
    v_lien := private.fn_growth_lien('/recruter-soignants', 'prospection', 'email',
      'agent-prospection-relance', 'etape' || v_etape || '-' || COALESCE(c.departement, 'na'));
    v_sujet := 'Vos remplacements de soignants (relance)';
    v_corps := concat_ws(E'\n\n',
      'Bonjour,',
      'Je me permets de revenir vers vous au sujet de Jolene, la plateforme de remplacements soignants dont je vous ai parlé par email. Si une absence se profile, répondez simplement à ce message : je publie la mission avec vous.',
      'Bien cordialement,' || E'\n' || v_signature,
      v_mention_cible);

    INSERT INTO public.growth_brouillons (
      agent, canal, cible_type, cible_id, destinataire_nom, destinataire_email,
      departement, sequence_etape, sujet, corps, lien, contexte, idempotence_key, expire_le
    ) VALUES (
      'PROSPECTION_ETABLISSEMENT', 'EMAIL', 'CONTACT_CRM', c.id::text, c.nom, c.email,
      c.departement, v_etape, v_sujet, v_corps, v_lien,
      jsonb_build_object('finess', c.finess, 'type_etablissement', c.type_etab,
        'telephone', NULLIF(btrim(c.telephone), ''), 'relance_crm', true,
        -- Origine de l'adresse de la relance, sans l'ancienne adresse fermée.
        'email_source', private.fn_growth_email_source(c.finess, c.email) - 'remplace',
        'texte', '20261218'),
      'prospection:crm:' || c.id || ':etape' || v_etape, now() + interval '7 days'
    )
    ON CONFLICT (idempotence_key) DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_relances := v_relances + v_n;
  END LOOP;

  RETURN jsonb_build_object(
    'brouillons_crees', v_crees + v_relances,
    'premiers_contacts', v_crees,
    -- Dont des établissements déjà proposés une fois (brouillon expiré sans validation).
    'cibles_reproposees', v_reproposes,
    'relances', v_relances,
    'places_du_jour', v_place,
    -- Places restées vides alors que toutes les cibles disponibles ont été examinées.
    'places_non_pourvues', greatest(0, v_place - v_crees),
    'exclus_stop', v_exclus_stop,
    -- Adresses dont l'origine n'a pas de mention d'opposition connue : aucun brouillon.
    'exclus_sans_mention', v_sans_mention,
    'departements', to_jsonb(v_depts),
    -- Décompte après ce passage : un zéro n'est plus muet (écran d'administration).
    'cibles', private.fn_growth_cibles_prospection());
END;
$body$;

-- ---------------------------------------------------------------------------
-- 4. Agent 5 — liste d'appels : jamais proposés d'abord, quota juste
-- ---------------------------------------------------------------------------
-- Corps LIVE (20261124170000) repris, à trois endroits près : le quota de la
-- semaine ignore les fiches expirées par ce lot ; les établissements jamais
-- proposés passent avant ceux dont une fiche ou un email a déjà expiré ; le
-- résultat compte les cibles reproposées.
CREATE OR REPLACE FUNCTION private.fn_growth_agent_appels()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $body$
DECLARE
  v_quota integer := private.fn_growth_config_int('agents_appels_quota_semaine', 30, 0, 200);
  v_file_max integer := private.fn_growth_config_int('agents_appels_file_max', 60, 0, 500);
  v_semaine timestamptz := date_trunc('week', now() AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris';
  v_deja integer;
  v_file integer;
  v_place integer;
  v_crees integer := 0;
  v_reproposes integer := 0;
  v_exclus_stop integer := 0;
  v_numeros_deja_en_file integer := 0;
  v_examines integer := 0;
  v_n integer;
  v_numero text;
  r record;
BEGIN
  SELECT count(*) INTO v_deja
  FROM public.growth_brouillons b
  WHERE b.agent = 'APPEL_ETABLISSEMENT' AND b.cree_le >= v_semaine
    -- Une fiche expirée par le remplacement des textes (20261218090000) ne consomme pas le quota.
    AND NOT (b.statut = 'EXPIRE' AND b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_texte_remplace());
  SELECT count(*) INTO v_file
  FROM public.growth_brouillons b
  WHERE b.agent = 'APPEL_ETABLISSEMENT' AND b.statut = 'BROUILLON';
  v_place := greatest(0, least(v_quota - v_deja, v_file_max - v_file));

  FOR r IN
    SELECT q.*
    FROM (
      SELECT c.*,
             c.pts_type + c.pts_signal + c.pts_tension AS score_total,
             row_number() OVER (
               PARTITION BY c.deja_proposes, c.departement
               -- Un établissement joignable par email attend l'agent email : les fiches
               -- d'appel vont d'abord à ceux qu'aucun email ne peut joindre.
               ORDER BY c.email_utilisable, c.pts_type + c.pts_signal + c.pts_tension DESC, c.nom, c.finess
             ) AS rang_departement
      FROM (
        SELECT p.*,
               -- Brouillons déjà proposés pour cette cible, tous canaux (une cible
               -- disponible n'en a que d'expirés sans validation).
               (SELECT count(*) FROM public.growth_brouillons b
                WHERE b.cible_type = 'PROSPECT_ETABLISSEMENT' AND b.cible_id = p.finess) AS deja_proposes
        FROM private.fn_growth_prospects_cibles() p
        WHERE p.telephone_utilisable AND p.disponible
      ) c
    ) q
    ORDER BY q.deja_proposes, q.rang_departement, q.score_total DESC, q.nom, q.finess
  LOOP
    -- Pas de borne avant les contrôles cible par cible : la boucle s'arrête
    -- quand les places sont pourvues, sinon elle examine toutes les cibles.
    EXIT WHEN v_crees >= v_place;
    v_examines := v_examines + 1;

    IF private.fn_growth_appel_bloque(r.finess, btrim(r.email), r.telephone) IS NOT NULL THEN
      v_exclus_stop := v_exclus_stop + 1;
      CONTINUE;
    END IF;
    -- Un même numéro (standard partagé, siège) n'est proposé qu'une fois, sous
    -- la même règle que la cible : seule une fiche jamais validée puis expirée
    -- le libère.
    v_numero := private.fn_growth_telephone_national(r.telephone);
    IF EXISTS (
      SELECT 1 FROM public.growth_brouillons b
      WHERE b.canal = 'TELEPHONE'
        AND private.fn_growth_telephone_national(b.contexte->>'telephone') = v_numero
        AND NOT (b.statut = 'EXPIRE' AND b.valide_le IS NULL)
    ) THEN
      v_numeros_deja_en_file := v_numeros_deja_en_file + 1;
      CONTINUE;
    END IF;

    INSERT INTO public.growth_brouillons (
      agent, canal, cible_type, cible_id, destinataire_nom, departement,
      corps, contexte, score, idempotence_key, expire_le
    ) VALUES (
      'APPEL_ETABLISSEMENT', 'TELEPHONE', 'PROSPECT_ETABLISSEMENT', r.finess,
      r.nom, r.departement, private.fn_growth_script_appel(r.type_jolene),
      jsonb_build_object(
        'type_etablissement', r.type_jolene,
        'ville', r.ville,
        'telephone', btrim(r.telephone),
        'source', 'Annuaires publics des établissements de santé (répertoire FINESS et Annuaire Santé)',
        'semaine', to_char(now() AT TIME ZONE 'Europe/Paris', 'IYYY-"S"IW'),
        'deja_proposes', r.deja_proposes,
        'texte', '20261218',
        'score', jsonb_build_object(
          'type', r.pts_type, 'signal_boamp_90j', r.pts_signal, 'tension_bmo_as', r.pts_tension)),
      r.score_total, 'appel:' || r.finess, now() + interval '14 days'
    )
    ON CONFLICT (idempotence_key) DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_crees := v_crees + v_n;
    IF v_n > 0 AND r.deja_proposes > 0 THEN
      v_reproposes := v_reproposes + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'brouillons_crees', v_crees,
    'fiches_appel', v_crees,
    'cibles_reproposees', v_reproposes,
    'places_de_la_semaine', v_place,
    -- Places restées vides alors que toutes les cibles disponibles ont été examinées.
    'places_non_pourvues', greatest(0, v_place - v_crees),
    'quota_semaine', v_quota,
    'fiches_de_la_semaine', v_deja + v_crees,
    'file_max', v_file_max,
    'fiches_en_file', v_file + v_crees,
    'candidats_examines', v_examines,
    'exclus_stop', v_exclus_stop,
    'numeros_deja_en_file', v_numeros_deja_en_file);
END;
$body$;

-- ---------------------------------------------------------------------------
-- 5. Agent 3 — publications : textes plus courts, zones lues dans la configuration
-- ---------------------------------------------------------------------------
-- Corps LIVE (20261120150000) repris. Facebook : « contrats générés
-- automatiquement » devient « contrat signé en ligne » (phrase du site), plus de
-- délai d'inscription promis ; la phrase BMO est celle du baromètre (§ 1 bis),
-- aides-soignants seulement, aucun chiffre hors de la table. LinkedIn : trois
-- angles plus courts, un seul appel à l'action (écrire à la fondatrice), la
-- phrase de commission unique, plus de comparaison avec un autre prestataire,
-- et les zones tirées de agents_departements_cibles (phrase omise si un
-- département n'a pas de libellé connu).
CREATE OR REPLACE FUNCTION private.fn_growth_agent_posts()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $body$
DECLARE
  v_depts text[] := private.fn_growth_config_liste('agents_departements_cibles', '75,92,56');
  v_semaine text := to_char(now() AT TIME ZONE 'Europe/Paris', 'IYYY-"S"IW');
  v_angle integer := (extract(week FROM now() AT TIME ZONE 'Europe/Paris')::integer % 3);
  v_dept text;
  v_prof text;
  v_n integer;
  v_crees integer := 0;
  v_nb integer;
  v_taux numeric;
  v_bmo text;
  v_lien text;
  v_corps text;
  v_groupes jsonb;
  v_demarrage text;
BEGIN
  FOREACH v_dept IN ARRAY v_depts LOOP
    FOREACH v_prof IN ARRAY ARRAY['AS', 'IDE'] LOOP
      SELECT count(*), max(m.taux_horaire_base) INTO v_nb, v_taux
      FROM private.fn_growth_missions_reelles() m
      JOIN public.etablissements e ON e.id = m.etablissement_id
      WHERE m.statut = 'OUVERTE' AND m.debut_le > now()
        AND m.profession_requise::text = v_prof
        AND e.adresse_departement = v_dept
        AND public.fn_mission_publique(m.id) IS NOT NULL;

      v_bmo := private.fn_growth_bmo_phrase(v_dept, v_prof);

      SELECT COALESCE(jsonb_agg(jsonb_build_object('nom', g.nom, 'url', g.url, 'membres', g.membres)
               ORDER BY g.favori DESC, g.membres DESC NULLS LAST), '[]'::jsonb)
        INTO v_groupes
      FROM (
        SELECT sg.nom, sg.url, sg.membres, sg.favori
        FROM public.sales_groupes sg
        WHERE sg.plateforme = 'FACEBOOK'
          AND sg.profession IN (v_prof, 'TOUTES')
          AND COALESCE(sg.audience, 'MIXTE') IN ('SOIGNANTS', 'MIXTE')
          AND COALESCE(sg.statut, '') <> 'INACTIF'
        ORDER BY sg.favori DESC, sg.membres DESC NULLS LAST
        LIMIT 5
      ) g;

      v_lien := private.fn_growth_lien('/devenir-soignant', 'facebook', 'social',
        'agent-posts', v_dept || '-' || lower(v_prof) || '-' || v_semaine);

      IF v_nb > 0 THEN
        v_corps := concat_ws(E'\n\n',
          format('%s du %s : %s mission%s à pourvoir en ce moment sur Jolene%s.',
            private.fn_growth_majuscule(private.fn_growth_libelle_profession(v_prof, true)), v_dept, v_nb,
            CASE WHEN v_nb > 1 THEN 's' ELSE '' END,
            CASE WHEN v_taux IS NOT NULL THEN format(', jusqu''à %s €/h', trim(to_char(v_taux, 'FM999990.00'))) ELSE '' END),
          'Vacations, CDD courts et remplacements auprès d''établissements de santé. Inscription gratuite, contrat signé en ligne.',
          'Voir les missions : ' || v_lien);
      ELSE
        v_corps := concat_ws(E'\n\n',
          format('%s du %s : inscrivez-vous gratuitement sur Jolene pour être prévenu quand un établissement proche de chez vous publie une mission (vacation, CDD court, remplacement).',
            private.fn_growth_majuscule(private.fn_growth_libelle_profession(v_prof, true)), v_dept),
          v_bmo,
          'Créer son profil : ' || v_lien);
      END IF;

      INSERT INTO public.growth_brouillons (
        agent, canal, cible_type, departement, profession, corps, lien, contexte,
        idempotence_key, expire_le
      ) VALUES (
        'POST_SOCIAL', 'FACEBOOK_GROUPE', 'PUBLIC', v_dept, v_prof, v_corps, v_lien,
        jsonb_build_object('semaine', v_semaine, 'missions_ouvertes_reelles', v_nb,
          'groupes_suggeres', v_groupes,
          'regle', 'Publication manuelle uniquement : pas d''auto-post, pas de scraping des membres.'),
        'posts:' || v_semaine || ':fb:' || v_dept || ':' || v_prof,
        now() + interval '7 days'
      )
      ON CONFLICT (idempotence_key) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_crees := v_crees + v_n;
    END LOOP;
  END LOOP;

  -- Un post LinkedIn fondatrice par semaine, cible établissements.
  v_demarrage := 'Jolene démarre' || COALESCE(' ' || private.fn_growth_zones_libelle(v_depts), '') || '.';
  v_lien := private.fn_growth_lien('/recruter-soignants', 'linkedin', 'social',
    'agent-posts', 'etablissements-' || v_semaine);
  v_corps := CASE v_angle
    WHEN 0 THEN concat_ws(E'\n\n',
      'Un arrêt maladie, un week-end à couvrir, des congés qui se chevauchent : il faut souvent trouver un remplaçant au dernier moment.',
      'Avec Jolene, vous publiez le besoin, des soignants vérifiés candidatent et vous choisissez.',
      v_demarrage || ' Vous dirigez un établissement et une absence approche ? Écrivez-moi : je publie la première mission avec vous.',
      'Le fonctionnement : ' || v_lien)
    WHEN 1 THEN concat_ws(E'\n\n',
      'Une question que me posent les directeurs d''établissement : « combien ça coûte ? »',
      private.fn_growth_phrase_commission(),
      v_demarrage || ' Écrivez-moi si vous voulez publier une première mission avec moi.',
      'Le fonctionnement : ' || v_lien)
    ELSE concat_ws(E'\n\n',
      'Recruter un renfort, c''est aussi vérifier.',
      'Sur Jolene, l''identité et les qualifications professionnelles des soignants sont contrôlées, notamment via le RPPS lorsqu''il existe, et vous gardez la décision finale sur chaque candidature.',
      v_demarrage || ' Une absence à couvrir dans votre établissement ? Écrivez-moi.',
      'Le fonctionnement : ' || v_lien)
  END;
  INSERT INTO public.growth_brouillons (
    agent, canal, cible_type, corps, lien, contexte, idempotence_key, expire_le
  ) VALUES (
    'POST_SOCIAL', 'LINKEDIN', 'PUBLIC', v_corps, v_lien,
    jsonb_build_object('semaine', v_semaine, 'angle', v_angle,
      'cible', 'Directions d''établissements (profil LinkedIn de la fondatrice)'),
    'posts:' || v_semaine || ':linkedin', now() + interval '7 days'
  )
  ON CONFLICT (idempotence_key) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_crees := v_crees + v_n;

  RETURN jsonb_build_object('brouillons_crees', v_crees, 'semaine', v_semaine);
END;
$body$;

REVOKE ALL ON FUNCTION private.fn_growth_script_appel(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.fn_growth_agent_prospection() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.fn_growth_agent_appels() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.fn_growth_agent_posts() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Zones, file et quota
-- ---------------------------------------------------------------------------
-- Seule une valeur connue (celle relue en production le 17/12) est remplacée :
-- une valeur changée depuis l'écran d'administration n'est jamais écrasée en
-- silence ; elle est laissée telle quelle et signalée dans le journal du
-- déploiement (la reporter dans une migration si elle doit changer).
DO $prospection_zones_config$
DECLARE
  p record;
  v_valeur text;
BEGIN
  FOR p IN
    SELECT * FROM (VALUES
      ('agents_departements_cibles', '75,92,56', '75,77,78,91,92,93,94,95,22,29,35,56,44'),
      ('agents_prospection_quota_jour', '20', '40'),
      ('agents_prospection_file_max', '60', '150')
    ) AS c(cle, avant, apres)
  LOOP
    SELECT g.valeur INTO v_valeur FROM public.growth_config g WHERE g.cle = p.cle;
    IF v_valeur IS NOT DISTINCT FROM p.avant THEN
      UPDATE public.growth_config SET valeur = p.apres, maj_le = now() WHERE cle = p.cle;
    ELSIF v_valeur IS DISTINCT FROM p.apres THEN
      RAISE NOTICE 'PROSPECTION_ZONES_CONFIG_LAISSEE : growth_config.% vaut % (attendu % avant ce lot) : valeur laissée telle quelle, % non posé.',
        p.cle, COALESCE(v_valeur, 'absente'), p.avant, p.apres;
    END IF;
  END LOOP;
END;
$prospection_zones_config$;

-- ---------------------------------------------------------------------------
-- 7. Brouillons à l'ancien texte : expirés, jamais supprimés
-- ---------------------------------------------------------------------------
-- Seuls les brouillons jamais validés : leur clé est libérée (comme à
-- l'expiration ordinaire), l'agent les régénère avec le nouveau texte après les
-- établissements jamais proposés. Un brouillon VALIDE a pu partir : il n'est pas
-- touché. Relances, réactivations et missions : non concernés.
UPDATE public.growth_brouillons b
   SET statut = 'EXPIRE',
       maj_le = now(),
       motif_rejet = private.fn_growth_motif_texte_remplace(),
       idempotence_key = b.idempotence_key || ':expire:' || b.id
 WHERE b.statut = 'BROUILLON'
   AND b.valide_le IS NULL
   AND (b.agent IN ('APPEL_ETABLISSEMENT', 'POST_SOCIAL')
        OR (b.agent = 'PROSPECTION_ETABLISSEMENT' AND b.sequence_etape = 1));

-- ---------------------------------------------------------------------------
-- 8. Post-conditions (sinon toute la migration est annulée)
-- ---------------------------------------------------------------------------
DO $prospection_zones_apres$
DECLARE
  p record;
  v_n integer;
BEGIN
  FOR p IN
    SELECT v.signature, f.prosecdef, f.proconfig
    FROM (VALUES
      ('private.fn_growth_motif_texte_remplace()'),
      ('private.fn_growth_phrase_commission()'),
      ('private.fn_growth_zones_libelle(text[])'),
      ('private.fn_growth_bmo_publie(text,text)'),
      ('private.fn_growth_bmo_phrase(text,text)'),
      ('private.fn_growth_script_appel(text)'),
      ('private.fn_growth_agent_prospection()'),
      ('private.fn_growth_agent_appels()'),
      ('private.fn_growth_agent_posts()')
    ) AS v(signature)
    LEFT JOIN pg_catalog.pg_proc f ON f.oid = pg_catalog.to_regprocedure(v.signature)
  LOOP
    IF p.prosecdef IS NOT FALSE
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
      OR pg_catalog.has_function_privilege('anon', p.signature, 'EXECUTE')
      OR pg_catalog.has_function_privilege('authenticated', p.signature, 'EXECUTE')
    THEN
      RAISE EXCEPTION 'PROSPECTION_ZONES_POSTCONDITION : % (prosecdef %, search_path %) : attributs ou droits inattendus.',
        p.signature, p.prosecdef, p.proconfig;
    END IF;
  END LOOP;

  -- Aucune automatisation marketing activée par ce lot.
  IF EXISTS (SELECT 1 FROM public.growth_config WHERE cle = 'automatisations_marketing_actives' AND valeur = 'true') THEN
    RAISE EXCEPTION 'PROSPECTION_ZONES_POSTCONDITION : automatisations_marketing_actives ne doit pas être activée.';
  END IF;

  IF private.fn_growth_zones_libelle(ARRAY['75','77','78','91','92','93','94','95','22','29','35','56','44'])
       IS DISTINCT FROM 'en Île-de-France, en Bretagne et en Loire-Atlantique'
    OR private.fn_growth_zones_libelle(ARRAY['75','92','56']) IS DISTINCT FROM 'à Paris, dans les Hauts-de-Seine et dans le Morbihan'
    OR private.fn_growth_zones_libelle(ARRAY['75','13']) IS NOT NULL
    -- Chiffres BMO : ceux du baromètre (« au moins », part seulement si calculable).
    OR private.fn_growth_bmo_phrase('56', 'AS') IS DISTINCT FROM
       'Dans le département 56, les employeurs déclarent au moins 971 projets de recrutement d’aides-soignants en 2026 (Enquête BMO 2026, France Travail).'
    OR private.fn_growth_bmo_phrase('75', 'AS') IS DISTINCT FROM
       'Dans le département 75, les employeurs déclarent 1' || U&'\202F' || '104 projets de recrutement d’aides-soignants en 2026, dont 28 % jugés difficiles (Enquête BMO 2026, France Travail).'
    OR private.fn_growth_bmo_phrase('13', 'AS') IS NOT NULL
    OR private.fn_growth_bmo_phrase('75', 'IDE') IS NOT NULL
  THEN
    RAISE EXCEPTION 'PROSPECTION_ZONES_POSTCONDITION : libellé des zones inattendu.';
  END IF;

  -- Plus aucun brouillon à l'ancien texte en file.
  SELECT count(*) INTO v_n FROM public.growth_brouillons b
  WHERE b.statut = 'BROUILLON' AND b.valide_le IS NULL
    AND (b.agent IN ('APPEL_ETABLISSEMENT', 'POST_SOCIAL')
         OR (b.agent = 'PROSPECTION_ETABLISSEMENT' AND b.sequence_etape = 1));
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'PROSPECTION_ZONES_POSTCONDITION : % brouillon(s) à l''ancien texte encore en file.', v_n;
  END IF;

  -- Le script d'appel porte la phrase de commission unique, sans comparaison.
  IF position(private.fn_growth_phrase_commission() IN private.fn_growth_script_appel('EHPAD')) = 0
    OR private.fn_growth_script_appel('EHPAD') ~* '(intérim|agence|nous démarrons dans votre secteur)'
    OR private.fn_growth_script_appel('ECOLE_SANTE') ~ '[0-9]'
  THEN
    RAISE EXCEPTION 'PROSPECTION_ZONES_POSTCONDITION : script d''appel inattendu.';
  END IF;
END;
$prospection_zones_apres$;
