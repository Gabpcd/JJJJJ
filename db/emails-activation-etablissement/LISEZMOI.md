# E-mails des décisions d'activation d'un établissement (migration 20261222090000)

## E-mail du refus : déclencheur non créé

Le texte de « Votre dossier Jolene doit être complété » n'est pas encore validé par la fondatrice. La migration pose
la fonction `private.fn_trg_email_dossier_etablissement_a_completer()` et le modèle de send-email, mais **pas le
déclencheur** ; sa post-condition exige son absence. Un déclencheur seulement désactivé ne suffirait pas :
`scripts/purge-test-data.sql` fait `ENABLE TRIGGER USER` sur `etablissements` et le réactiverait. Aucun refus n'envoie
d'e-mail. Rien d'autre n'en dépend : l'e-mail « vérifié » et l'annonce du refus dans l'application restent.

Instruction exacte que posera la migration d'activation, après l'accord de la fondatrice sur le texte et son rendu :

```sql
DROP TRIGGER IF EXISTS trg_zzz_email_dossier_etablissement_a_completer ON public.etablissements;
CREATE TRIGGER trg_zzz_email_dossier_etablissement_a_completer
  AFTER UPDATE OF statut_verification ON public.etablissements
  FOR EACH ROW
  WHEN (OLD.statut_verification IS DISTINCT FROM NEW.statut_verification
        AND NEW.statut_verification = 'REJETE')
  EXECUTE FUNCTION private.fn_trg_email_dossier_etablissement_a_completer();
```

Pour le couper ensuite (toujours par une migration) : `DROP TRIGGER IF EXISTS
trg_zzz_email_dossier_etablissement_a_completer ON public.etablissements;`.

## E-mail « établissement vérifié »

Envoyé au passage à VERIFIE seulement si `private.fn_etablissement_peut_publier` est vrai à ce moment (son texte dit
« Vous pouvez maintenant publier vos missions »). Un dossier validé alors que la publication était impossible
(officine, publication suspendue, facture échue impayée) ne reçoit pas l’e-mail plus tard, quand la publication devient
possible : rien ne le renvoie. L'annonce dans l'application reste.

## Bienvenue

La phrase « Vous pouvez déjà préparer votre mission : elle reste en brouillon jusqu’à la fin de l’activation. » n'est
écrite que si send-email trouve une ligne `parcours_inscription` de type ETABLISSEMENT pour le destinataire (lecture
serveur, jamais une donnée de l'appelant). Sinon l'e-mail part sans elle, le reste inchangé. Elle suppose #1271
(enregistrement du brouillon avant l'activation) : ce lot part après.

## Adresse des membres

Un membre PROPRIETAIRE ou ADMIN_GROUPE distinct du compte de l'établissement n'a son adresse que par
`auth.admin.getUserById`. Si elle n'est pas trouvée (erreur, exception ou adresse vide), send-email refuse l'e-mail de
décision avec le code `ADRESSE_MEMBRE_INTROUVABLE` (422) et l'inscrit dans `journaux_audit` (`NOTIFICATION_SKIPPED`,
raison `adresse_membre_introuvable`, sans donnée personnelle) : jamais un 404 muet. La résolution sur le staging n'est
pas vérifiée.

## Retour arrière

`retour-arriere.sql` retire les deux déclencheurs, les trois fonctions et leurs lignes d'inventaire, remet la liste de
types d'avant (`NOT VALID`, aucune ligne supprimée). À passer par une migration, avec un redéploiement de `send-email`
sans les deux types.

Préflight refusé pour des lignes `SERIE_ETAB_J0` dans `emails_envoyes` : garder alors la valeur dans la liste de la
contrainte (seul le modèle est retiré de `send-email`), puis relancer.
