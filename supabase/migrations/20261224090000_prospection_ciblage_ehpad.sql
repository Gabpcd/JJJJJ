-- Prospection : le premier contact « EHPAD » ne vise que les EHPAD, départage sans le nom (24/12/2026).
--
-- Constat (lot du 18/12/2026, relu en lecture seule) : une partie des premiers contacts préparés par l'agent email
-- visaient des structures qui ne sont pas des EHPAD (accueils de jour, résidences non médicalisées), avec le seul
-- texte écrit pour un EHPAD. Deux causes :
--   1. import-finess classe « EHPAD » (type_jolene) tout libellé FINESS qui contient « personnes âgées » : centre de
--      jour, résidence autonomie, EHPA et EHPAD reçoivent le même type, donc le même texte ;
--   2. à score égal, le départage se faisait par ordre alphabétique du nom : les « Accueil de jour… » passaient en tête.
--
-- Règles posées (seul changement : private.fn_growth_agent_prospection, SECURITY INVOKER) :
--   a. Le texte de premier contact « EHPAD » ne part qu'à une structure dont la catégorie FINESS est celle des EHPAD :
--      prospects_etablissements.categorie_lib (libellé libcategetab de la réexposition FINESS, écrit par import-finess)
--      égal, aux accents, à la casse et aux espaces près, à « Etablissement d'hébergement pour personnes âgées
--      dépendantes » (catégorie 500, libellé contrôlé par scripts/seo/extraire-finess.mjs). Une structure classée
--      EHPAD d'une autre catégorie, ou sans catégorie connue, ne reçoit AUCUN brouillon tant qu'aucun texte validé
--      n'existe pour elle : écartée avant la sélection (elle n'occupe ni place ni rang), comptée dans le résultat
--      (exclus_categorie_sans_texte). Aucun texte générique de remplacement. Les autres types (HANDICAP, DOMICILE,
--      CENTRE_SANTE, HOPITAL, DIALYSE, ECOLE_SANTE) gardent leur texte et leur sélection.
--   b. À score égal, le départage ne dépend plus du nom : empreinte md5 du FINESS (ordre stable, sans lien avec le
--      nom ni avec la catégorie), puis le FINESS. Inchangés : les jamais proposés d'abord, l'alternance par
--      département (rang par département), le score, le quota du jour et le plafond de file.
--   c. Rien d'autre : mêmes textes mot pour mot, même phrase de commission, même mention d'opposition, mêmes
--      contrôles cible par cible, même relance, mêmes droits. Aucune donnée touchée : les brouillons déjà créés
--      restent tels quels (ni expirés, ni modifiés, ni supprimés). Aucun envoi, aucun cron.
--
-- Garde-fous 9.0 n°2 : le corps redéfini part de la définition LIVE, égale au dernier fichier du dépôt
-- (20261218090000, md5(prosrc) 6e0c5155fec9f01cbef081ccf77e729a). Préflight fail-closed : un autre corps arrête la
-- migration. Rejeu sans effet : le corps de cette migration est aussi admis au préflight, et le CREATE OR REPLACE
-- réécrit alors le même corps.
-- Retour arrière : db/prospection-ciblage-ehpad/avant/fn_growth_agent_prospection.sql (définition d'avant).
-- Fonction SECURITY INVOKER : absente de private.security_definer_inventory, rien à y réaligner.
-- Aucun BEGIN/COMMIT : la CLI ou le banc appelant possède la transaction.
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Préflight : corps LIVE attendu (celui d'avant, ou celui de cette migration au rejeu), attributs et droits
-- ---------------------------------------------------------------------------
DO $prospection_ciblage_avant$
DECLARE
  p record;
BEGIN
  SELECT f.prosrc, f.prosecdef, f.provolatile, f.proconfig INTO p
  FROM pg_catalog.pg_proc f
  WHERE f.oid = pg_catalog.to_regprocedure('private.fn_growth_agent_prospection()');
  IF p.prosrc IS NULL
    OR pg_catalog.md5(p.prosrc) NOT IN ('6e0c5155fec9f01cbef081ccf77e729a', '1d5e0d9d95044239fffcbd145c1ada0d')
    OR p.prosecdef IS DISTINCT FROM false
    OR p.provolatile::text <> 'v'
    OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
  THEN
    RAISE EXCEPTION 'PROSPECTION_CIBLAGE_SOURCE_AVANT_DIVERGENTE : private.fn_growth_agent_prospection() en base (md5 %, prosecdef %, volatilité %) ne correspond plus au corps du dépôt (md5 6e0c5155fec9f01cbef081ccf77e729a). Redéfinition refusée : repartir de la définition LIVE (CLAUDE.md, garde-fous 9.0 n°2).',
      COALESCE(pg_catalog.md5(p.prosrc), 'fonction absente'), p.prosecdef, p.provolatile;
  END IF;
  IF pg_catalog.has_function_privilege('anon', 'private.fn_growth_agent_prospection()', 'EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated', 'private.fn_growth_agent_prospection()', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'PROSPECTION_CIBLAGE_ACL_DIVERGENTE : private.fn_growth_agent_prospection() exécutable par anon ou authenticated. Redéfinition refusée : repartir de la définition LIVE (CLAUDE.md, garde-fous 9.0 n°2).';
  END IF;
  -- Colonne lue par la nouvelle règle, et fonctions sur lesquelles le corps repose.
  IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = 'public.prospects_etablissements'::pg_catalog.regclass
        AND a.attname = 'categorie_lib' AND NOT a.attisdropped
        AND a.atttypid = 'text'::pg_catalog.regtype)
    OR pg_catalog.to_regprocedure('private.fn_growth_prospects_cibles()') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_phrase_commission()') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_mention_opposition(text,text)') IS NULL
    OR pg_catalog.to_regprocedure('private.fn_growth_motif_texte_remplace()') IS NULL
  THEN
    RAISE EXCEPTION 'PROSPECTION_CIBLAGE_DEPENDANCE_ABSENTE : prospects_etablissements.categorie_lib (text) ou une fonction private.fn_growth_* attendue manque.';
  END IF;
END;
$prospection_ciblage_avant$;

-- ---------------------------------------------------------------------------
-- 1. Agent 1 — prospection email : catégorie FINESS des EHPAD, départage sans le nom
-- ---------------------------------------------------------------------------
-- Corps LIVE (20261218090000) repris, à quatre endroits près : un compteur déclaré
-- (v_exclus_categorie), son décompte avant la sélection, la sélection (catégorie
-- FINESS lue pour les structures classées EHPAD ; départage md5(finess), finess au
-- lieu de nom, finess) et la clé exclus_categorie_sans_texte du résultat.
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
  SELECT count(*) INTO v_exclus_categorie
  FROM private.fn_growth_prospects_cibles() p
  JOIN public.prospects_etablissements pe ON pe.finess = p.finess
  WHERE p.email_utilisable AND p.disponible
    AND p.type_jolene = 'EHPAD'
    AND NOT COALESCE(lower(regexp_replace(translate(btrim(pe.categorie_lib),
          'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇàâäéèêëîïôöùûüç', 'AAAEEEEIIOOUUUCaaaeeeeiioouuuc'), '\s+', ' ', 'g'))
        ~ '^etablissement d.hebergement pour personnes agees dependantes$', false);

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
        -- Texte « EHPAD » : catégorie FINESS des EHPAD seulement (même règle que le décompte ci-dessus).
        AND (p.type_jolene <> 'EHPAD'
             OR COALESCE(lower(regexp_replace(translate(btrim(pe.categorie_lib),
                  'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇàâäéèêëîïôöùûüç', 'AAAEEEEIIOOUUUCaaaeeeeiioouuuc'), '\s+', ' ', 'g'))
                ~ '^etablissement d.hebergement pour personnes agees dependantes$', false))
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
-- 2. Post-conditions (sinon toute la migration est annulée)
-- ---------------------------------------------------------------------------
DO $prospection_ciblage_apres$
DECLARE
  p record;
BEGIN
  SELECT f.prosrc, f.prosecdef, f.provolatile, f.proconfig INTO p
  FROM pg_catalog.pg_proc f
  WHERE f.oid = pg_catalog.to_regprocedure('private.fn_growth_agent_prospection()');
  IF p.prosrc IS NULL
    OR pg_catalog.md5(p.prosrc) <> '1d5e0d9d95044239fffcbd145c1ada0d'
    OR p.prosecdef IS DISTINCT FROM false
    OR p.provolatile::text <> 'v'
    OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
    OR pg_catalog.has_function_privilege('anon', 'private.fn_growth_agent_prospection()', 'EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated', 'private.fn_growth_agent_prospection()', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'PROSPECTION_CIBLAGE_POSTCONDITION : private.fn_growth_agent_prospection() (md5 %, prosecdef %) : corps, attributs ou droits inattendus.',
      COALESCE(pg_catalog.md5(p.prosrc), 'fonction absente'), p.prosecdef;
  END IF;
  -- Le départage ne lit plus le nom ; la règle de catégorie est présente deux fois (décompte, sélection).
  IF position('s.nom' IN p.prosrc) > 0 OR position('q.nom' IN p.prosrc) > 0
    OR array_length(regexp_split_to_array(p.prosrc, 'personnes agees dependantes'), 1) <> 3
  THEN
    RAISE EXCEPTION 'PROSPECTION_CIBLAGE_POSTCONDITION : départage ou règle de catégorie inattendus.';
  END IF;
  -- Aucune automatisation marketing activée par ce lot.
  IF EXISTS (SELECT 1 FROM public.growth_config WHERE cle = 'automatisations_marketing_actives' AND valeur = 'true') THEN
    RAISE EXCEPTION 'PROSPECTION_CIBLAGE_POSTCONDITION : automatisations_marketing_actives ne doit pas être activée.';
  END IF;
END;
$prospection_ciblage_apres$;
