import { useId } from 'react';
import { RotateCw } from 'lucide-react';

interface Props {
  /** Ce qui est indisponible tant que les droits ne sont pas relus (phrase courte, vouvoiement). */
  message: string;
  /** Relance la lecture des droits (`reessayer` de useReessaiDroitsEtab). */
  onReessayer: () => void;
  /** Relecture en cours : le bouton reste monté (le focus y reste), occupé et inactif. */
  occupe?: boolean;
}

/**
 * Message affiché à la place d'une commande réservée quand la lecture des droits de l'établissement a échoué
 * (useEtabPermissions().echecLecture). Un simple défaut de permission ne l'affiche pas : la commande est alors
 * absente, sans explication, comme avant.
 */
export function EchecLecturePermissionsEtab({ message, onReessayer, occupe = false }: Props) {
  // Le message décrit le bouton : un autre bloc de la page peut porter son propre « Réessayer ».
  const idMessage = useId();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <p id={idMessage}>{message}</p>
      <button
        type="button"
        aria-describedby={idMessage}
        // aria-disabled plutôt que disabled : un bouton désactivé perd le focus.
        aria-disabled={occupe || undefined}
        aria-busy={occupe || undefined}
        onClick={() => { if (!occupe) onReessayer(); }}
        className="inline-flex items-center gap-1 font-medium text-primary hover:underline underline-offset-2 aria-disabled:cursor-wait aria-disabled:opacity-60"
      >
        <RotateCw className={`h-3.5 w-3.5${occupe ? ' animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" /> Réessayer
      </button>
    </div>
  );
}
