-- Prospection : une seule règle de catégorie pour l'email, la liste d'appels et le décompte (25/12/2026).
--
-- Suite de 20261224090000 (premier contact « EHPAD » réservé à la catégorie FINESS des EHPAD). La règle était écrite
-- deux fois dans l'agent email et nulle part ailleurs : la liste d'appels et le décompte des cibles ne la lisaient pas.
-- Or import-finess classe « EHPAD » (type_jolene) tout libellé FINESS qui contient « personnes âgées » : une cible
-- typée EHPAD n'est une cible de ce type que dans la catégorie FINESS des EHPAD. Principe « filtre centralisé »
-- (CLAUDE.md) : un prédicat, lu par toutes les surfaces.
--
-- Règles posées (toutes dans le schéma private, fonctions SECURITY INVOKER) :
--   a. private.fn_growth_categorie_ciblee(type_jolene, categorie_lib) : vrai quand la structure est dans la catégorie
--      FINESS ciblée par son type. Même expression que 20261224090000 : une cible typée EHPAD doit avoir
--      prospects_etablissements.categorie_lib égal, aux accents, à la casse et aux espaces près, à « Etablissement
--      d'hébergement pour personnes âgées dépendantes » (motif ancré) ; la catégorie ne restreint pas les autres
--      types. Jamais NULL. IMMUTABLE, search_path vide, aucun droit pour PUBLIC, anon ni authenticated.
--   b. private.fn_growth_agent_prospection() (email) : le décompte et la sélection appellent le prédicat au lieu de
--      recopier l'expression. Sélection et décompte inchangés ; seul le sous-objet « cibles » du résultat suit le
--      point d.
--   c. private.fn_growth_agent_appels() (liste d'appels) : une cible typée EHPAD hors de la catégorie FINESS des
--      EHPAD ne reçoit plus de fiche. Elle est écartée avant la sélection (ni place ni rang) et comptée dans le
--      résultat (exclus_categorie_sans_texte, la clé que l'agent email rend déjà). À score égal, le départage ne lit
--      plus le nom : md5(finess), puis finess, comme l'email. Le script d'appel n'est pas touché
--      (private.fn_growth_script_appel), ni les interdits, ni le quota.
--   d. private.fn_growth_cibles_prospection() (décompte lu par l'écran d'administration et par l'entonnoir) : les
--      clés existantes ne comptent que les structures de la catégorie ciblée ; les autres sont comptées à part
--      (etablissements_hors_categorie).
--   e. Fiches d'appel déjà en file : une fiche APPEL_ETABLISSEMENT au statut BROUILLON, jamais validée, dont la
--      cible est hors catégorie, passe à EXPIRE (jamais REJETE, valide_le reste NULL) avec le motif
--      private.fn_growth_motif_hors_categorie() et libère sa clé, comme une expiration ordinaire : la cible et son
--      numéro redeviennent libres (un établissement de la catégorie ciblée qui partage ce numéro peut recevoir sa
--      fiche). Ce motif ne consomme pas le quota hebdomadaire des fiches. Aucune ligne supprimée. Ne sont PAS
--      touchés : les brouillons d'email (PROSPECTION_ETABLISSEMENT), les fiches validées ou notées, les autres
--      agents, une fiche dont le prospect n'existe plus.
--   f. Rien d'autre : aucun texte destiné à un prospect ajouté ni modifié, aucun envoi, aucun cron, aucun droit ouvert.
--
-- Garde-fous 9.0 n°2 : chaque corps redéfini part de la définition LIVE, égale au dernier fichier du dépôt
-- (email : 20261224090000 ; appels : 20261218090000 ; décompte : 20261124170000 ; empreintes au préflight).
-- Préflight fail-closed : un autre corps, un droit ouvert ou une fonction neuve déjà présente sous un autre corps
-- arrêtent la migration avant toute écriture. Rejeu sans effet : les corps de cette migration sont admis au
-- préflight, les CREATE OR REPLACE réécrivent les mêmes corps, l'UPDATE ne trouve plus de fiche à expirer.
-- Base sans brouillon (branche preview) : l'UPDATE ne touche aucune ligne.
-- Retour arrière : db/prospection-fiches-appel-categorie/LISEZMOI.md (définitions d'avant dans avant/).
-- Fonctions SECURITY INVOKER : absentes de private.security_definer_inventory, rien à y réaligner.
-- Aucun BEGIN/COMMIT : la CLI ou le banc appelant possède la transaction.
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Préflight : corps LIVE attendus (ceux d'avant, ou ceux de cette migration au rejeu), attributs, droits
-- ---------------------------------------------------------------------------
DO $prospection_fiches_avant$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT v.signature, v.avant, v.apres, v.volatilite, f.prosrc, f.prosecdef, f.provolatile, f.proconfig
    FROM (VALUES
      ('private.fn_growth_agent_prospection()', '1d5e0d9d95044239fffcbd145c1ada0d', '2a7537b42f147a3e26936320bc104510', 'v'),
      ('private.fn_growth_agent_appels()', '26dbf7420f2c2eae7edadbfabeec7238', 'aa2c38742f4d9014c8f42c83fc4cd75f', 'v'),
      ('private.fn_growth_cibles_prospection()', '5b8d02f0eb7311f4619965dff5c5db3a', '9a25326c3a30a2b0d28e9645565540c7', 's')
    ) AS v(signature, avant, apres, volatilite)
    LEFT JOIN pg_catalog.pg_proc f ON f.oid = pg_catalog.to_regprocedure(v.signature)
  LOOP
    IF p.prosrc IS NULL
      OR pg_catalog.md5(p.prosrc) NOT IN (p.avant, p.apres)
      OR p.prosecdef IS DISTINCT FROM false
      OR p.provolatile::text <> p.volatilite
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
    THEN
      RAISE EXCEPTION 'PROSPECTION_FICHES_SOURCE_AVANT_DIVERGENTE : % en base (md5 %, prosecdef %, volatilité %) ne correspond plus au corps du dépôt (md5 %). Redéfinition refusée : repartir de la définition LIVE (CLAUDE.md, garde-fous 9.0 n°2).',
        p.signature, COALESCE(pg_catalog.md5(p.prosrc), 'fonction absente'), p.prosecdef, p.provolatile, p.avant;
    END IF;
    IF pg_catalog.has_function_privilege('anon', p.signature, 'EXECUTE')
      OR pg_catalog.has_function_privilege('authenticated', p.signature, 'EXECUTE')
    THEN
      RAISE EXCEPTION 'PROSPECTION_FICHES_ACL_DIVERGENTE : % exécutable par anon ou authenticated. Redéfinition refusée : repartir de la définition LIVE (CLAUDE.md, garde-fous 9.0 n°2).', p.signature;
    END IF;
  END LOOP;

  -- Fonctions neuves : absentes, ou déjà posées par cette migration (rejeu). Tout autre état arrête la migration.
  FOR p IN
    SELECT v.signature, v.apres, f.prosrc, f.prosecdef, f.provolatile, f.proconfig
    FROM (VALUES
      ('private.fn_growth_categorie_ciblee(text,text)', '29c12a825dfc2f9c44ddda1a44ad30d9'),
      ('private.fn_growth_motif_hors_categorie()', 'd6c74fac212f22855af35076305ef3fa')
    ) AS v(signature, apres)
    LEFT JOIN pg_catalog.pg_proc f ON f.oid = pg_catalog.to_regprocedure(v.signature)
  LOOP
    IF p.prosrc IS NOT NULL THEN
      IF pg_catalog.md5(p.prosrc) <> p.apres
        OR p.prosecdef IS DISTINCT FROM false
        OR p.provolatile::text <> 'i'
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR pg_catalog.has_function_privilege('anon', p.signature, 'EXECUTE')
        OR pg_catalog.has_function_privilege('authenticated', p.signature, 'EXECUTE')
      THEN
        RAISE EXCEPTION 'PROSPECTION_FICHES_HELPER_DEJA_PRESENT : % existe déjà en base sous un autre corps, d''autres attributs ou d''autres droits que ceux de cette migration.', p.signature;
      END IF;
    END IF;
  END LOOP;
  -- Aucune autre fonction du même nom (autre liste d'arguments) : le prédicat est unique.
  IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc f
      JOIN pg_catalog.pg_namespace n ON n.oid = f.pronamespace
      WHERE n.nspname = 'private'
        AND ((f.proname = 'fn_growth_categorie_ciblee' AND pg_catalog.oidvectortypes(f.proargtypes) <> 'text, text')
          OR (f.proname = 'fn_growth_motif_hors_categorie' AND pg_catalog.oidvectortypes(f.proargtypes) <> '')))
  THEN
    RAISE EXCEPTION 'PROSPECTION_FICHES_HELPER_DEJA_PRESENT : une fonction private de ce lot existe déjà sous une autre liste d''arguments.';
  END IF;

  -- Colonnes lues par le prédicat, et fonctions sur lesquelles les corps reposent.
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = 'public.prospects_etablissements'::pg_catalog.regclass
        AND a.attname IN ('type_jolene', 'categorie_lib') AND NOT a.attisdropped
        AND a.atttypid = 'text'::pg_catalog.regtype) <> 2
    OR pg_catalog.to_regprocedure('private.fn_growth_prospects_cibles()') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_script_appel(text)') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_appel_bloque(text,text,text)') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_telephone_national(text)') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_motif_texte_remplace()') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_email_source(text,text)') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_config_liste(text,text)') IS NULL
  THEN
    RAISE EXCEPTION 'PROSPECTION_FICHES_DEPENDANCE_ABSENTE : prospects_etablissements.type_jolene ou categorie_lib (text), ou une fonction private.fn_growth_* attendue, manque.';
  END IF;
END;
$prospection_fiches_avant$;

-- ---------------------------------------------------------------------------
-- 1. Prédicat unique : la structure est-elle dans la catégorie FINESS ciblée par son type ?
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.fn_growth_categorie_ciblee(p_type_jolene text, p_categorie_lib text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $body$
  -- La structure est-elle dans la catégorie FINESS ciblée par son type ? Règle unique des agents de
  -- prospection (premier contact par email, fiche d'appel, décompte des cibles), celle de 20261224090000 :
  -- une cible typée EHPAD doit être dans la catégorie FINESS des EHPAD (libellé égal, aux accents, à la
  -- casse et aux espaces près, motif ancré) ; la catégorie ne restreint pas les autres types.
  -- Jamais NULL : type absent ou catégorie absente valent « hors catégorie » (refus sûr), sauf la
  -- catégorie des EHPAD elle-même. Un libellé bordé d'une tabulation ou d'une espace insécable n'est
  -- pas reconnu (btrim n'ôte que les espaces) : refus sûr, voulu.
  SELECT COALESCE(p_type_jolene <> 'EHPAD', false)
      OR COALESCE(lower(regexp_replace(translate(btrim(p_categorie_lib),
            'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇàâäéèêëîïôöùûüç', 'AAAEEEEIIOOUUUCaaaeeeeiioouuuc'), '\s+', ' ', 'g'))
          ~ '^etablissement d.hebergement pour personnes agees dependantes$', false);
$body$;

REVOKE ALL ON FUNCTION private.fn_growth_categorie_ciblee(text, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Motif d'expiration des fiches d'appel dont la cible est hors catégorie
-- ---------------------------------------------------------------------------
-- Interne à l'administration (colonne motif_rejet) : jamais montré à un prospect.
CREATE OR REPLACE FUNCTION private.fn_growth_motif_hors_categorie()
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $body$
  SELECT 'Cible hors catégorie (migration 20261225090000) : structure classée EHPAD hors de la catégorie FINESS des EHPAD, fiche d''appel jamais validée retirée de la file'::text;
$body$;

REVOKE ALL ON FUNCTION private.fn_growth_motif_hors_categorie() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Agent 1 — prospection email : la règle se lit dans le prédicat
-- ---------------------------------------------------------------------------
-- Corps LIVE (20261224090000) repris, à deux endroits près : le décompte et la
-- sélection appellent private.fn_growth_categorie_ciblee au lieu de recopier
-- l'expression. Textes, relance, quota, départage : inchangés.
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
  v_exclus_categorie integer := 0;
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

  -- Le texte « EHPAD » ne vise que la catégorie FINESS des EHPAD (20261224090000) :
  -- une structure classée EHPAD d'une autre catégorie, ou sans catégorie connue,
  -- n'a pas de texte validé. Aucun brouillon ; comptée ici, avant la sélection.
  -- La règle est écrite une seule fois : private.fn_growth_categorie_ciblee (20261225090000).
  SELECT count(*) INTO v_exclus_categorie
  FROM private.fn_growth_prospects_cibles() p
  JOIN public.prospects_etablissements pe ON pe.finess = p.finess
  WHERE p.email_utilisable AND p.disponible
    AND NOT private.fn_growth_categorie_ciblee(p.type_jolene, pe.categorie_lib);

  -- Étape 1 : nouveaux prospects des marchés cibles, jamais contactés.
  -- Les établissements jamais proposés passent avant ceux dont un brouillon a
  -- déjà expiré sans validation (sinon les mêmes reviennent en boucle). Dans
  -- chaque groupe, les départements alternent (rang par département) : la
  -- tension BMO ne doit pas concentrer toute la file sur un seul marché.
  -- À score égal, l'ordre suit l'empreinte du FINESS, jamais le nom (20261224090000).
  FOR r IN
    SELECT q.*
    FROM (
    SELECT s.*,
           s.pts_type + s.pts_email + s.pts_tel + s.pts_signal + s.pts_tension AS score_total,
           row_number() OVER (
             PARTITION BY s.deja_proposes, s.departement
             ORDER BY s.pts_type + s.pts_email + s.pts_tel + s.pts_signal + s.pts_tension DESC, md5(s.finess), s.finess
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
      JOIN public.prospects_etablissements pe ON pe.finess = p.finess
      WHERE p.email_utilisable AND p.disponible
        -- Texte « EHPAD » : catégorie FINESS des EHPAD seulement (même prédicat que le décompte ci-dessus).
        AND private.fn_growth_categorie_ciblee(p.type_jolene, pe.categorie_lib)
    ) s
    ) q
    ORDER BY q.deja_proposes, q.rang_departement, q.score_total DESC, md5(q.finess), q.finess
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
        'Jolene démarre et j''aimerais la faire connaître aux jeunes diplômés de votre établissement. Accepteriez-vous un échange de quinze minutes pour voir comment la présenter à vos promotions ? Il suffit de répondre à ce message.',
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
      'Je me permets de revenir vers vous au sujet de Jolene, la plateforme de remplacements soignants dont je vous ai parlé. Si une absence se profile, répondez simplement à ce message : je publie la mission avec vous.',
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
    -- Structures classées EHPAD hors de la catégorie FINESS des EHPAD (ou sans catégorie) :
    -- aucun texte validé pour elles, aucun brouillon (20261224090000).
    'exclus_categorie_sans_texte', v_exclus_categorie,
    'departements', to_jsonb(v_depts),
    -- Décompte après ce passage : un zéro n'est plus muet (écran d'administration).
    'cibles', private.fn_growth_cibles_prospection());
END;
$body$;

REVOKE ALL ON FUNCTION private.fn_growth_agent_prospection() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Agent 5 — liste d'appels : même prédicat, départage sans le nom
-- ---------------------------------------------------------------------------
-- Corps LIVE (20261218090000) repris, à sept endroits près : un compteur déclaré
-- (v_exclus_categorie), le motif hors catégorie exclu du quota hebdomadaire, le
-- décompte avant la sélection, la sélection (jointure à la catégorie FINESS,
-- prédicat), les deux départages (md5(finess), finess au lieu de nom, finess)
-- et la clé exclus_categorie_sans_texte du résultat.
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
  v_exclus_categorie integer := 0;
  r record;
BEGIN
  SELECT count(*) INTO v_deja
  FROM public.growth_brouillons b
  WHERE b.agent = 'APPEL_ETABLISSEMENT' AND b.cree_le >= v_semaine
    -- Une fiche expirée par le remplacement des textes (20261218090000) ne consomme pas le quota,
    -- ni une fiche retirée de la file parce que sa cible est hors de la catégorie ciblée (20261225090000).
    AND NOT (b.statut = 'EXPIRE' AND b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_texte_remplace())
    AND NOT (b.statut = 'EXPIRE' AND b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_hors_categorie());
  SELECT count(*) INTO v_file
  FROM public.growth_brouillons b
  WHERE b.agent = 'APPEL_ETABLISSEMENT' AND b.statut = 'BROUILLON';
  v_place := greatest(0, least(v_quota - v_deja, v_file_max - v_file));

  -- Même ciblage que le premier contact par email (20261225090000) : une cible
  -- typée EHPAD doit être dans la catégorie FINESS des EHPAD
  -- (private.fn_growth_categorie_ciblee). Hors catégorie : aucune fiche. Comptée
  -- ici, avant la sélection : elle n'occupe ni place ni rang.
  SELECT count(*) INTO v_exclus_categorie
  FROM private.fn_growth_prospects_cibles() p
  JOIN public.prospects_etablissements pe ON pe.finess = p.finess
  WHERE p.telephone_utilisable AND p.disponible
    AND NOT private.fn_growth_categorie_ciblee(p.type_jolene, pe.categorie_lib);

  -- À score égal, l'ordre suit l'empreinte du FINESS, jamais le nom (20261225090000).
  FOR r IN
    SELECT q.*
    FROM (
      SELECT c.*,
             c.pts_type + c.pts_signal + c.pts_tension AS score_total,
             row_number() OVER (
               PARTITION BY c.deja_proposes, c.departement
               -- Un établissement joignable par email attend l'agent email : les fiches
               -- d'appel vont d'abord à ceux qu'aucun email ne peut joindre.
               ORDER BY c.email_utilisable, c.pts_type + c.pts_signal + c.pts_tension DESC, md5(c.finess), c.finess
             ) AS rang_departement
      FROM (
        SELECT p.*,
               -- Brouillons déjà proposés pour cette cible, tous canaux (une cible
               -- disponible n'en a que d'expirés sans validation).
               (SELECT count(*) FROM public.growth_brouillons b
                WHERE b.cible_type = 'PROSPECT_ETABLISSEMENT' AND b.cible_id = p.finess) AS deja_proposes
        FROM private.fn_growth_prospects_cibles() p
        JOIN public.prospects_etablissements pe ON pe.finess = p.finess
        WHERE p.telephone_utilisable AND p.disponible
          -- Catégorie FINESS ciblée par le type (même prédicat que le décompte ci-dessus).
          AND private.fn_growth_categorie_ciblee(p.type_jolene, pe.categorie_lib)
      ) c
    ) q
    ORDER BY q.deja_proposes, q.rang_departement, q.score_total DESC, md5(q.finess), q.finess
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
    'numeros_deja_en_file', v_numeros_deja_en_file,
    -- Cibles typées EHPAD hors de la catégorie FINESS des EHPAD : aucune fiche (20261225090000).
    'exclus_categorie_sans_texte', v_exclus_categorie);
END;
$body$;

REVOKE ALL ON FUNCTION private.fn_growth_agent_appels() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Décompte des cibles : seulement les structures de la catégorie ciblée
-- ---------------------------------------------------------------------------
-- Corps LIVE (20261124170000) repris : l'univers est joint à la catégorie FINESS,
-- chaque clé existante est filtrée par le prédicat, une clé compte le reste.
CREATE OR REPLACE FUNCTION private.fn_growth_cibles_prospection()
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO ''
AS $body$
  SELECT jsonb_build_object(
    'departements', to_jsonb(private.fn_growth_config_liste('agents_departements_cibles', '75,92,56')),
    -- Le décompte ne porte que sur les structures de la catégorie FINESS ciblée par leur type
    -- (private.fn_growth_categorie_ciblee, 20261225090000) ; les autres sont comptées à part.
    'etablissements_cibles', count(*) FILTER (WHERE c.categorie_ciblee),
    'etablissements_hors_categorie', count(*) FILTER (WHERE NOT c.categorie_ciblee),
    'adresses_fermees', count(*) FILTER (WHERE c.categorie_ciblee AND c.email_ferme),
    'adresses_utilisables', count(*) FILTER (WHERE c.categorie_ciblee AND c.email_utilisable),
    -- Dont celles qui viennent d'un annuaire public ouvert (provenance valide).
    'adresses_annuaire_public', count(*) FILTER (
      WHERE c.categorie_ciblee AND c.email_utilisable
        AND COALESCE(private.fn_growth_email_source(c.finess, c.email)->>'source_code', 'SAISIE_MANUELLE') <> 'SAISIE_MANUELLE'),
    'adresses_restantes', count(*) FILTER (WHERE c.categorie_ciblee AND c.email_utilisable AND c.disponible),
    'telephones_utilisables', count(*) FILTER (WHERE c.categorie_ciblee AND c.telephone_utilisable),
    'telephones_restants', count(*) FILTER (WHERE c.categorie_ciblee AND c.telephone_utilisable AND c.disponible))
  FROM (
    SELECT u.*, private.fn_growth_categorie_ciblee(u.type_jolene, pe.categorie_lib) AS categorie_ciblee
    FROM private.fn_growth_prospects_cibles() u
    JOIN public.prospects_etablissements pe ON pe.finess = u.finess
  ) c;
$body$;

REVOKE ALL ON FUNCTION private.fn_growth_cibles_prospection() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Fiches d'appel déjà en file pour une cible hors catégorie : expirées, jamais supprimées
-- ---------------------------------------------------------------------------
-- Seules les fiches jamais validées, et par EXPIRE, jamais REJETE : une fiche
-- rejetée fermerait la cible aux deux canaux et garderait son numéro pris, alors
-- qu'une fiche jamais validée qui expire libère la cible, sa clé et son numéro
-- (docs/AGENTS_CROISSANCE.md). Une fiche VALIDE ou notée n'est pas touchée, ni un
-- brouillon d'un autre agent (les brouillons d'email restent tels quels), ni une
-- fiche dont le prospect n'existe plus (jointure).
UPDATE public.growth_brouillons b
   SET statut = 'EXPIRE',
       maj_le = now(),
       motif_rejet = private.fn_growth_motif_hors_categorie(),
       idempotence_key = b.idempotence_key || ':expire:' || b.id
  FROM public.prospects_etablissements pe
 WHERE pe.finess = b.cible_id
   AND b.agent = 'APPEL_ETABLISSEMENT'
   AND b.cible_type = 'PROSPECT_ETABLISSEMENT'
   AND b.statut = 'BROUILLON'
   AND b.valide_le IS NULL
   AND NOT private.fn_growth_categorie_ciblee(pe.type_jolene, pe.categorie_lib);

-- ---------------------------------------------------------------------------
-- 7. Post-conditions (sinon toute la migration est annulée)
-- ---------------------------------------------------------------------------
DO $prospection_fiches_apres$
DECLARE
  p record;
  v_n integer;
BEGIN
  FOR p IN
    SELECT v.signature, v.apres, v.volatilite, v.appels_predicat, f.prosrc, f.prosecdef, f.provolatile, f.proconfig
    FROM (VALUES
      ('private.fn_growth_categorie_ciblee(text,text)', '29c12a825dfc2f9c44ddda1a44ad30d9', 'i', 0),
      ('private.fn_growth_motif_hors_categorie()', 'd6c74fac212f22855af35076305ef3fa', 'i', 0),
      ('private.fn_growth_agent_prospection()', '2a7537b42f147a3e26936320bc104510', 'v', 2),
      ('private.fn_growth_agent_appels()', 'aa2c38742f4d9014c8f42c83fc4cd75f', 'v', 2),
      ('private.fn_growth_cibles_prospection()', '9a25326c3a30a2b0d28e9645565540c7', 's', 1)
    ) AS v(signature, apres, volatilite, appels_predicat)
    LEFT JOIN pg_catalog.pg_proc f ON f.oid = pg_catalog.to_regprocedure(v.signature)
  LOOP
    IF p.prosrc IS NULL
      OR pg_catalog.md5(p.prosrc) <> p.apres
      OR p.prosecdef IS DISTINCT FROM false
      OR p.provolatile::text <> p.volatilite
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
    THEN
      RAISE EXCEPTION 'PROSPECTION_FICHES_POSTCONDITION : % (md5 %, prosecdef %) : corps ou attributs inattendus.',
        p.signature, COALESCE(pg_catalog.md5(p.prosrc), 'fonction absente'), p.prosecdef;
    END IF;
    IF pg_catalog.has_function_privilege('anon', p.signature, 'EXECUTE')
      OR pg_catalog.has_function_privilege('authenticated', p.signature, 'EXECUTE')
      OR pg_catalog.has_function_privilege('public', p.signature, 'EXECUTE')
    THEN
      RAISE EXCEPTION 'PROSPECTION_FICHES_POSTCONDITION : % exécutable par PUBLIC, anon ou authenticated.', p.signature;
    END IF;
    -- La règle n'est écrite que dans le prédicat ; chaque surface l'appelle le nombre de fois attendu.
    IF array_length(regexp_split_to_array(p.prosrc, 'private\.fn_growth_categorie_ciblee\('), 1) - 1 <> p.appels_predicat
      OR (position('personnes agees dependantes' IN p.prosrc) > 0)
         IS DISTINCT FROM (p.signature = 'private.fn_growth_categorie_ciblee(text,text)')
      -- Aucun classement ne lit le nom.
      OR p.prosrc ~ 'ORDER BY[^\n]*\.nom\M'
    THEN
      RAISE EXCEPTION 'PROSPECTION_FICHES_POSTCONDITION : % : appels du prédicat, règle recopiée ou départage inattendus.', p.signature;
    END IF;
  END LOOP;

  -- Le prédicat rend ce que la règle de 20261224090000 rendait, et jamais NULL.
  IF private.fn_growth_categorie_ciblee('EHPAD', 'Etablissement d''hébergement pour personnes âgées dépendantes') IS NOT TRUE
    OR private.fn_growth_categorie_ciblee('EHPAD', 'Centre de Jour pour Personnes Agées') IS NOT FALSE
    OR private.fn_growth_categorie_ciblee('EHPAD', NULL) IS NOT FALSE
    OR private.fn_growth_categorie_ciblee('HANDICAP', NULL) IS NOT TRUE
    OR private.fn_growth_categorie_ciblee(NULL, NULL) IS NOT FALSE
  THEN
    RAISE EXCEPTION 'PROSPECTION_FICHES_POSTCONDITION : le prédicat ne rend pas la règle attendue.';
  END IF;

  -- Plus aucune fiche d'appel jamais validée en file pour une cible hors catégorie.
  SELECT count(*) INTO v_n
  FROM public.growth_brouillons b
  JOIN public.prospects_etablissements pe ON pe.finess = b.cible_id
  WHERE b.agent = 'APPEL_ETABLISSEMENT' AND b.cible_type = 'PROSPECT_ETABLISSEMENT'
    AND b.statut = 'BROUILLON' AND b.valide_le IS NULL
    AND NOT private.fn_growth_categorie_ciblee(pe.type_jolene, pe.categorie_lib);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'PROSPECTION_FICHES_POSTCONDITION : % fiche(s) d''appel encore en file pour une cible hors catégorie.', v_n;
  END IF;

  -- Le motif ne marque que des fiches d'appel expirées, jamais validées : aucun brouillon d'un autre agent.
  SELECT count(*) INTO v_n
  FROM public.growth_brouillons b
  WHERE b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_hors_categorie()
    AND (b.agent <> 'APPEL_ETABLISSEMENT' OR b.statut <> 'EXPIRE' OR b.valide_le IS NOT NULL);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'PROSPECTION_FICHES_POSTCONDITION : % brouillon(s) portent le motif hors catégorie sans être une fiche d''appel expirée jamais validée.', v_n;
  END IF;

  -- Aucune automatisation marketing activée par ce lot.
  IF EXISTS (SELECT 1 FROM public.growth_config WHERE cle = 'automatisations_marketing_actives' AND valeur = 'true') THEN
    RAISE EXCEPTION 'PROSPECTION_FICHES_POSTCONDITION : automatisations_marketing_actives ne doit pas être activée.';
  END IF;
END;
$prospection_fiches_apres$;
