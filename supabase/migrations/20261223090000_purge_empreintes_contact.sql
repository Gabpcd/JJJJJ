-- Purge des empreintes du formulaire de contact et de rappel (fonction Edge contact-form) : 22 h au plus d'âge.
--
-- La politique de confidentialité (§ 2.7, texte validé le 18/12/2026) annonce que les empreintes techniques du
-- contact et de l'adresse IP sont conservées « pendant 24 heures au plus ». Cette migration fait tenir la phrase
-- par la base, après 20261220090000 (purge générale de rate_limits portée à 25 h, tâche horaire) :
--   - lignes des deux clés du formulaire (action edge_contact_email, edge_contact_ip) : supprimées dès 22 h d'âge ;
--   - autres clés : 25 h, inchangé.
-- La fonction Edge demande pour ces deux clés une fenêtre de 22 h (79 200 s) à fn_verifier_rate_limit : le quota
-- s'applique sur toute sa fenêtre. Pire cas, tâche à l'heure : 22 h + 1 h (période de la tâche) = 23 h < 24 h.
--
-- Forme : 20261220090000 pose la purge en commande SQL en ligne dans cron.schedule ; même forme ici, même tâche
-- (nettoyage-rate-limits), même horaire ('15 * * * *'), même identifiant et même état actif (cron.alter_job).
-- Préflight : la tâche existe une seule fois, avec l'horaire et la commande posés par 20261220090000 (ou déjà ceux de
-- cette migration : rejeu sans effet) ; sinon refus explicite, avant toute écriture. Post-condition relue.
-- Garde pg_extension pg_cron : sans pg_cron (branches preview), la migration ne fait rien.
-- Banc : tests/postgres/purge-empreintes-contact.pg17.mjs ; liaison des durées : tests/node/purge-empreintes-contact.node.mjs.

DO $purge_empreintes_contact$
DECLARE
  c_tache CONSTANT text := 'nettoyage-rate-limits';
  c_horaire CONSTANT text := '15 * * * *';
  c_avant CONSTANT text := $commande_avant$DELETE FROM public.rate_limits WHERE premiere_tentative < now() - interval '25 hours'$commande_avant$;
  c_apres CONSTANT text := $commande_apres$DELETE FROM public.rate_limits WHERE premiere_tentative < now() - CASE WHEN action IN ('edge_contact_email', 'edge_contact_ip') THEN interval '22 hours' ELSE interval '25 hours' END$commande_apres$;
  v_nombre integer;
  v_job record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron') THEN
    RETURN;
  END IF;

  -- Préflight : état posé par 20261220090000 (ou par cette migration, rejeu).
  SELECT pg_catalog.count(*) INTO v_nombre FROM cron.job j WHERE j.jobname = c_tache;
  IF v_nombre <> 1 THEN
    RAISE EXCEPTION 'PURGE_EMPREINTES_CONTACT_PREFLIGHT : tâche % attendue une fois, trouvée % fois', c_tache, v_nombre;
  END IF;
  SELECT j.jobid, j.schedule, j.command, j.active INTO v_job FROM cron.job j WHERE j.jobname = c_tache;
  IF v_job.schedule IS DISTINCT FROM c_horaire THEN
    RAISE EXCEPTION 'PURGE_EMPREINTES_CONTACT_PREFLIGHT : horaire inattendu pour la tâche %', c_tache;
  END IF;
  IF v_job.command IS DISTINCT FROM c_avant AND v_job.command IS DISTINCT FROM c_apres THEN
    RAISE EXCEPTION 'PURGE_EMPREINTES_CONTACT_PREFLIGHT : commande inattendue pour la tâche % (20261220090000 attendue)', c_tache;
  END IF;

  IF v_job.command = c_avant THEN
    PERFORM cron.alter_job(job_id := v_job.jobid, command := c_apres);
  END IF;

  -- Post-condition : une seule tâche, même identifiant, même horaire, même état actif, nouvelle commande.
  IF (SELECT pg_catalog.count(*) FROM cron.job j WHERE j.jobname = c_tache) <> 1
     OR NOT EXISTS (SELECT 1 FROM cron.job j
                     WHERE j.jobname = c_tache AND j.jobid = v_job.jobid AND j.schedule = c_horaire
                       AND j.command = c_apres AND j.active = v_job.active) THEN
    RAISE EXCEPTION 'PURGE_EMPREINTES_CONTACT_POSTCONDITION : tâche % absente ou inattendue', c_tache;
  END IF;
END
$purge_empreintes_contact$;
