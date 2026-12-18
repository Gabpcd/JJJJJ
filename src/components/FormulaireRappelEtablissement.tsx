import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CheckCircle, Mail, Phone, RotateCcw } from 'lucide-react';
import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { BoutonY2K } from '@/components/y2k/BoutonY2K';
import { CaptchaTurnstile, TURNSTILE_REQUIRED } from '@/components/CaptchaTurnstile';
import { getAttribution } from '@/lib/attribution';
import {
  ANCRE_RAPPEL,
  BLOC_RAPPEL,
  CTA_ETRE_RAPPELE,
  EMAIL_CONTACT,
  LIEN_CONFIDENTIALITE,
  MENTION_DONNEES_RAPPEL,
  type BlocRappel,
} from '@/lib/seo-contenu/rappel';
import {
  LONGUEURS_RAPPEL,
  TYPE_RAPPEL_ETABLISSEMENT,
  validerDemandeRappel,
  type ChampRappel,
} from '../../supabase/functions/_shared/demande-rappel';

type Etat = 'saisie' | 'envoi' | 'echec' | 'envoye';
interface Champs { etablissement: string; nom: string; telephone: string; email: string; ville: string; besoin: string }
const VIDE: Champs = { etablissement: '', nom: '', telephone: '', email: '', ville: '', besoin: '' };

const MESSAGE_ECHEC = 'L’envoi n’a pas abouti. Votre saisie est conservée : réessayez.';
const MESSAGE_RESEAU = 'L’envoi n’a pas abouti : la connexion semble interrompue. Votre saisie est conservée : réessayez.';
const MESSAGE_CAPTCHA = 'Merci de confirmer que vous n’êtes pas un robot.';

/** Message lisible d'un échec de la fonction Edge, sans jamais l'avaler en silence. */
async function messageEchec(error: unknown): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    try {
      const corps = await (error.context as Response).clone().json();
      if (typeof corps?.error === 'string' && corps.error.trim()) return corps.error;
    } catch { /* corps illisible : message générique */ }
    return MESSAGE_ECHEC;
  }
  return MESSAGE_RESEAU;
}

/**
 * Formulaire « Être rappelé(e) » des pages publiques destinées aux établissements.
 *
 * Même circuit que le formulaire de contact : fonction Edge `contact-form` (captcha Turnstile,
 * quotas, e-mail à l'adresse de support), avec `type: 'rappel_etablissement'`. Les règles de
 * validation sont celles du serveur (`supabase/functions/_shared/demande-rappel.ts`).
 *
 * Une demande ne se perd jamais en silence : en cas d'échec, le message d'erreur reste affiché
 * avec un bouton « Réessayer », la saisie est conservée et l'adresse de contact est donnée.
 */
export function FormulaireRappelEtablissement({ bloc = BLOC_RAPPEL, origine }: { bloc?: BlocRappel; origine?: string }) {
  const [champs, setChamps] = useState<Champs>(VIDE);
  const [piege, setPiege] = useState('');
  const [erreurs, setErreurs] = useState<Partial<Record<ChampRappel, string>>>({});
  const [etat, setEtat] = useState<Etat>('saisie');
  const [message, setMessage] = useState('');
  const [jeton, setJeton] = useState<string | null>(null);
  const [cleCaptcha, setCleCaptcha] = useState(0);
  const [tentative, setTentative] = useState(0);
  const refs = useRef<Partial<Record<ChampRappel, HTMLInputElement | null>>>({});
  const refConfirmation = useRef<HTMLHeadingElement>(null);
  const refAlerte = useRef<HTMLDivElement>(null);

  const maj = (champ: keyof Champs, valeur: string) => {
    setChamps((c) => ({ ...c, [champ]: valeur }));
    if (champ === 'telephone' || champ === 'email') setErreurs((e) => ({ ...e, [champ]: undefined, contact: undefined }));
    else if (champ !== 'besoin') setErreurs((e) => ({ ...e, [champ]: undefined }));
  };

  const envoyer = async (e?: FormEvent) => {
    e?.preventDefault();
    if (etat === 'envoi') return;
    const page = origine ?? (typeof window !== 'undefined' ? window.location.pathname : '');
    const corps = { type: TYPE_RAPPEL_ETABLISSEMENT, ...champs, page, attribution: getAttribution() };
    const verdict = validerDemandeRappel(corps);
    if ('erreurs' in verdict) {
      const { erreurs: trouvees } = verdict;
      setErreurs(trouvees);
      const premier = (['etablissement', 'nom', 'telephone', 'contact', 'email', 'ville'] as ChampRappel[]).find((c) => trouvees[c]);
      const cible = premier === 'contact' ? 'telephone' : premier;
      const champ = cible ? refs.current[cible] : null;
      if (champ) {
        // Défilement explicite, centré : le champ ne reste pas caché sous l'en-tête collant.
        // Pas de défilement animé (Safari iOS, CLAUDE.md).
        champ.scrollIntoView({ block: 'center' });
        champ.focus({ preventScroll: true });
      }
      return;
    }
    setErreurs({});
    // Champ piège rempli : un robot. Réponse neutre, aucun envoi (le serveur fait de même).
    if (piege) {
      setEtat('envoye');
      setTentative((t) => t + 1);
      return;
    }
    if (TURNSTILE_REQUIRED && !jeton) {
      setMessage(MESSAGE_CAPTCHA);
      setEtat('echec');
      setTentative((t) => t + 1);
      return;
    }
    setEtat('envoi');
    setMessage('');
    let ok = false;
    let texte = MESSAGE_ECHEC;
    try {
      const { data, error } = await supabase.functions.invoke('contact-form', { body: { ...corps, hp: piege, turnstileToken: jeton } });
      if (error) texte = await messageEchec(error);
      else if ((data as { error?: string } | null)?.error) texte = String((data as { error: string }).error);
      else ok = true;
    } catch {
      texte = MESSAGE_RESEAU;
    }
    // Le jeton Turnstile ne sert qu'une fois : nouveau défi pour la tentative suivante.
    setJeton(null);
    setCleCaptcha((k) => k + 1);
    if (ok) {
      setEtat('envoye');
    } else {
      setMessage(texte);
      setEtat('echec');
    }
    setTentative((t) => t + 1);
  };

  // Focus après le rendu (et non dans une image d'animation qui peut passer avant lui) : titre de
  // confirmation, ou alerte d'échec, à chaque tentative.
  useEffect(() => {
    if (tentative === 0) return;
    if (etat === 'envoye') refConfirmation.current?.focus();
    else if (etat === 'echec') refAlerte.current?.focus();
  }, [tentative, etat]);

  // Confirmation : « au 06… » pour un numéro, « à l’adresse … » pour un e-mail (le numéro d'abord,
  // comme la clé de quota du serveur quand les deux sont donnés).
  const telephoneSaisi = champs.telephone.trim();
  const emailSaisi = champs.email.trim();
  const joindre = telephoneSaisi ? ` au ${telephoneSaisi}` : emailSaisi ? ` à l’adresse ${emailSaisi}` : '';
  // Le message « un téléphone ou un e-mail » est relié aux deux champs, pas seulement au groupe.
  const decrit = (champ: ChampRappel) => [
    erreurs[champ] ? `rappel-erreur-${champ}` : null,
    (champ === 'telephone' || champ === 'email') && erreurs.contact ? 'rappel-erreur-contact' : null,
  ].filter(Boolean).join(' ') || undefined;

  // Arrivée depuis une autre page sur « …#etre-rappele » : `ScrollToTop` remet la page en haut à
  // chaque changement d'écran ; la section est donc amenée à l'écran ici, une fois montée (et
  // une seconde fois si un contenu chargé au-dessus l'a déplacée).
  const refSection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.location.hash !== `#${ANCRE_RAPPEL}`) return;
    const amener = () => refSection.current?.scrollIntoView({ block: 'start' });
    const image = requestAnimationFrame(amener);
    const relance = window.setTimeout(amener, 500);
    return () => { cancelAnimationFrame(image); clearTimeout(relance); };
  }, []);

  return (
    <section ref={refSection} id={ANCRE_RAPPEL} aria-labelledby="rappel-titre" className="py-12 md:py-16 scroll-mt-20">
      <div className="max-w-2xl mx-auto px-4">
        <div className="rounded-3xl border border-jolene-rose-200/60 bg-card p-5 sm:p-8 shadow-sm">
          {etat === 'envoye' ? (
            <div className="text-center py-6" data-testid="rappel-confirmation">
              <CheckCircle className="h-12 w-12 text-primary mx-auto mb-4" aria-hidden="true" />
              <h2 id="rappel-titre" ref={refConfirmation} tabIndex={-1} className="text-xl md:text-2xl font-bold text-foreground mb-2 focus:outline-none">
                Demande envoyée
              </h2>
              <p className="text-muted-foreground">
                Merci. L’équipe Jolene vous recontacte{joindre} au sujet de vos besoins de remplacement.
              </p>
              <a href="/inscription/etablissement" className="inline-flex items-center justify-center min-h-[44px] mt-6 text-primary font-semibold underline underline-offset-4">
                Créer mon espace établissement
              </a>
            </div>
          ) : (
            <>
              <h2 id="rappel-titre" className="text-2xl md:text-3xl font-bold text-foreground mb-3">{bloc.titre}</h2>
              <p className="text-muted-foreground mb-6">{bloc.intro}</p>
              <form onSubmit={envoyer} noValidate className="space-y-4" aria-describedby="rappel-mention">
                {/* Champ piège : invisible pour les personnes et les lecteurs d'écran, rempli par les robots. */}
                <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
                  <label htmlFor="rappel-site-web">Ne pas remplir ce champ</label>
                  <input id="rappel-site-web" name="site_web" type="text" tabIndex={-1} autoComplete="off" value={piege} onChange={(e) => setPiege(e.target.value)} />
                </div>

                <Champ id="etablissement" libelle="Nom de l’établissement" requis erreur={erreurs.etablissement}>
                  <Input id="rappel-etablissement" ref={(el) => { refs.current.etablissement = el; }} value={champs.etablissement} onChange={(e) => maj('etablissement', e.target.value)}
                    autoComplete="organization" maxLength={LONGUEURS_RAPPEL.etablissement} aria-required="true" aria-invalid={!!erreurs.etablissement} aria-describedby={decrit('etablissement')} className="md:text-base min-h-[44px]" />
                </Champ>
                <Champ id="nom" libelle="Votre nom" requis erreur={erreurs.nom}>
                  <Input id="rappel-nom" ref={(el) => { refs.current.nom = el; }} value={champs.nom} onChange={(e) => maj('nom', e.target.value)}
                    autoComplete="name" maxLength={LONGUEURS_RAPPEL.nom} aria-required="true" aria-invalid={!!erreurs.nom} aria-describedby={decrit('nom')} className="md:text-base min-h-[44px]" />
                </Champ>

                <fieldset className="space-y-3" aria-describedby={['rappel-aide-contact', erreurs.contact ? 'rappel-erreur-contact' : null].filter(Boolean).join(' ')}>
                  <legend className="text-sm font-medium text-foreground">Pour vous joindre</legend>
                  <p id="rappel-aide-contact" className="text-sm text-muted-foreground">Un numéro de téléphone ou une adresse e-mail : au moins l’un des deux.</p>
                  <div className="grid sm:grid-cols-2 gap-4">
                    <Champ id="telephone" libelle="Téléphone" erreur={erreurs.telephone}>
                      <Input id="rappel-telephone" ref={(el) => { refs.current.telephone = el; }} type="tel" inputMode="tel" value={champs.telephone} onChange={(e) => maj('telephone', e.target.value)}
                        autoComplete="tel" maxLength={LONGUEURS_RAPPEL.telephone} aria-invalid={!!(erreurs.telephone || erreurs.contact)} aria-describedby={decrit('telephone')} className="md:text-base min-h-[44px]" />
                    </Champ>
                    <Champ id="email" libelle="E-mail" erreur={erreurs.email}>
                      <Input id="rappel-email" ref={(el) => { refs.current.email = el; }} type="email" inputMode="email" value={champs.email} onChange={(e) => maj('email', e.target.value)}
                        autoComplete="email" maxLength={LONGUEURS_RAPPEL.email} aria-invalid={!!(erreurs.email || erreurs.contact)} aria-describedby={decrit('email')} className="md:text-base min-h-[44px]" />
                    </Champ>
                  </div>
                  {erreurs.contact && <p id="rappel-erreur-contact" className="text-sm font-medium text-destructive">{erreurs.contact}</p>}
                </fieldset>

                <Champ id="ville" libelle="Ville" requis erreur={erreurs.ville}>
                  <Input id="rappel-ville" ref={(el) => { refs.current.ville = el; }} value={champs.ville} onChange={(e) => maj('ville', e.target.value)}
                    autoComplete="address-level2" maxLength={LONGUEURS_RAPPEL.ville} aria-required="true" aria-invalid={!!erreurs.ville} aria-describedby={decrit('ville')} className="md:text-base min-h-[44px]" />
                </Champ>
                <div>
                  <Label htmlFor="rappel-besoin">Votre besoin <span className="font-normal text-muted-foreground">(facultatif)</span></Label>
                  <Textarea id="rappel-besoin" rows={3} value={champs.besoin} onChange={(e) => maj('besoin', e.target.value)} maxLength={LONGUEURS_RAPPEL.besoin}
                    placeholder="Par exemple : une infirmière de nuit à remplacer en février" className="mt-1 text-base md:text-base" />
                </div>

                <CaptchaTurnstile key={cleCaptcha} className="flex justify-center" onVerify={setJeton} onExpire={() => setJeton(null)} onError={() => setJeton(null)} />

                {etat === 'echec' && (
                  <div ref={refAlerte} tabIndex={-1} role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm focus:outline-none" data-testid="rappel-echec">
                    <p className="font-semibold text-destructive">{message}</p>
                    <p className="mt-2 text-foreground">
                      Si le problème persiste, écrivez-nous à{' '}
                      <a href={`mailto:${EMAIL_CONTACT}?subject=${encodeURIComponent('Demande de rappel établissement')}`} className="font-semibold text-primary underline underline-offset-4">{EMAIL_CONTACT}</a>.
                    </p>
                  </div>
                )}

                <BoutonY2K type="submit" className="w-full min-h-[48px]" loading={etat === 'envoi'}
                  iconeGauche={etat === 'echec' ? <RotateCcw className="h-4 w-4" aria-hidden="true" /> : <Phone className="h-4 w-4" aria-hidden="true" />}>
                  {etat === 'envoi' ? 'Envoi…' : etat === 'echec' ? 'Réessayer' : CTA_ETRE_RAPPELE}
                </BoutonY2K>

                <p id="rappel-mention" className="text-xs text-muted-foreground leading-relaxed">
                  {MENTION_DONNEES_RAPPEL}{' '}
                  <a href={LIEN_CONFIDENTIALITE.href} className="underline underline-offset-4 hover:text-foreground">{LIEN_CONFIDENTIALITE.label}</a>.
                </p>
              </form>
              <p className="mt-4 text-center text-sm text-muted-foreground flex items-center justify-center gap-2">
                <Mail className="h-4 w-4 text-primary" aria-hidden="true" />
                Ou par e-mail :{' '}
                <a href={`mailto:${EMAIL_CONTACT}`} className="font-medium text-primary underline-offset-4 hover:underline">{EMAIL_CONTACT}</a>
              </p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function Champ({ id, libelle, requis, erreur, children }: { id: ChampRappel; libelle: string; requis?: boolean; erreur?: string; children: ReactNode }) {
  return (
    <div>
      <Label htmlFor={`rappel-${id}`}>
        {libelle}{requis && <span aria-hidden="true" className="text-destructive"> *</span>}{requis && <span className="sr-only"> (obligatoire)</span>}
      </Label>
      <div className="mt-1">{children}</div>
      {erreur && <p id={`rappel-erreur-${id}`} className="mt-1 text-sm font-medium text-destructive">{erreur}</p>}
    </div>
  );
}
