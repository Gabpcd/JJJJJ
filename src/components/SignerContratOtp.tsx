import { useState, useEffect, useRef } from 'react';
import { Loader2, ShieldCheck, MessageSquare, Clock, AlertCircle, Info } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { extraireMessageErreur } from '@/lib/erreurs';
import { messageRefusContratClos } from '@/lib/contratMissionUi';
interface Props {
  contratId: string;
  /** Le document original affiché doit être disponible et figé avant tout OTP. */
  documentPret: boolean;
  /** Relecture d'admission : conserver la saisie, suspendre toute action. */
  actionsSuspendues?: boolean;
  /** Une continuation OTP valide n'autorise pas un nouveau SMS hors budget. */
  nouvelEnvoiAutorise?: boolean;
  /** Continuation relue par le serveur, bornée aussi par la capacité staging. */
  otpCourantExpireA?: number | null;
  /** Actualiser l'admission staging après un envoi réussi, sans changer de mode. */
  onOtpEnvoye?: () => void;
  /** Hash SHA-256 du contenu HTML/PDF affiché à l'utilisateur (preuve d'intégrité). */
  hashDocument?: string | null;
  /** Image base64 de la signature manuscrite (optionnel, complément). */
  signatureImage?: string | null;
  /** Callback appelé après signature réussie. */
  onSigne?: (params: { role: string; contratComplet: boolean }) => void;
}

type Etape = 'idle' | 'otp_envoye' | 'signe';

const OTP_DUREE_SEC = 10 * 60;

const MESSAGES_ERREUR: Record<string, string> = {
  NON_AUTHENTIFIE: 'Session expirée. Reconnectez-vous puis réessayez.',
  NON_AUTORISE: 'Vous n\'êtes pas autorisé(e) à signer ce contrat.',
  CONTRAT_INTROUVABLE: 'Contrat introuvable. Rechargez la page.',
  CONTRAT_INACTIF: 'Ce contrat a été annulé ou a expiré et ne peut plus être signé.',
  CONTRAT_DEJA_COMPLET: 'Ce contrat est déjà entièrement signé par les deux parties.',
  TELEPHONE_MANQUANT: 'Votre numéro de téléphone est manquant. Mettez à jour votre profil avant de signer.',
  TROP_DE_SMS: 'Trop de SMS envoyés (3 max / 24h). Réessayez plus tard ou contactez le support.',
  OTP_NON_DEMANDE: 'Demandez d\'abord un code SMS en cliquant sur le bouton.',
  OTP_EXPIRE: 'Le code SMS a expiré (10 min). Demandez un nouveau code.',
  OTP_INCORRECT: 'Code incorrect. Vérifiez votre SMS et réessayez.',
  TROP_DE_TENTATIVES: 'Trop de tentatives. Renvoyez un nouveau code SMS.',
  DEJA_SIGNE: 'Vous avez déjà signé ce contrat.',
  HASH_DOCUMENT_CHANGE: 'Le contrat a été modifié depuis votre chargement. Rechargez la page avant de signer.',
};

function messageDepuisCode(code: string | undefined, fallback: string | undefined): string {
  if (code && MESSAGES_ERREUR[code]) return MESSAGES_ERREUR[code];
  return fallback || 'Une erreur est survenue. Réessayez.';
}

/**
 * Module signature électronique sécurisée Jolene avec OTP SMS systématique
 * (PR 4 Sprint 1 + PR 1 Sprint 2).
 *
 * Sécurité : OTP SMS (max 3 / 24h, 5 tentatives), hash SHA-256 du document,
 * IP/UA capturés serveur et audit dans signatures_contrats. Les deux parties
 * peuvent signer dans l'ordre qui leur convient.
 *
 * Mention juridique art. 1366-1367 Code civil.
 */
export function SignerContratOtp(props: Props) {
  // Le consentement et le code ne concernent que cette version du document.
  return <SessionSignatureOtp key={`${props.contratId}:${props.hashDocument ?? ''}:${props.documentPret}`} {...props} />;
}

function SessionSignatureOtp({ contratId, hashDocument, documentPret, actionsSuspendues = false, nouvelEnvoiAutorise = true, otpCourantExpireA, onOtpEnvoye, signatureImage, onSigne }: Props) {
  const actif = useRef(true);
  const operationEnCours = useRef(false);
  useEffect(() => {
    actif.current = true;
    return () => { actif.current = false; };
  }, []);
  const [retour, setRetour] = useState<{ type: 'succes' | 'erreur'; message: string } | null>(null);
  const [etape, setEtape] = useState<Etape>(() => otpCourantExpireA && otpCourantExpireA > Date.now() ? 'otp_envoye' : 'idle');
  const [otp, setOtp] = useState('');
  const [telMasked, setTelMasked] = useState<string | null>(null);
  const [accepte, setAccepte] = useState(false);
  const [loading, setLoading] = useState(false);
  const [tentativesRestantes, setTentativesRestantes] = useState<number | null>(null);
  const [echeanceOtpRecuperee, setEcheanceOtpRecuperee] = useState<number | null>(otpCourantExpireA ?? null);
  const [secondesRestantes, setSecondesRestantes] = useState(() => otpCourantExpireA ? Math.max(0, Math.ceil((otpCourantExpireA - Date.now()) / 1000)) : 0);
  const [smsRestants, setSmsRestants] = useState<number | null>(null);
  const [erreurBloquante, setErreurBloquante] = useState<{ code?: string; message: string } | null>(null);

  useEffect(() => {
    if (otpCourantExpireA === undefined) return;
    if (otpCourantExpireA === null) {
      setEcheanceOtpRecuperee(null);
      setSecondesRestantes(0);
      setOtp('');
      setAccepte(false);
      setEtape(current => current === 'signe' ? current : 'idle');
      return;
    }
    setEcheanceOtpRecuperee(otpCourantExpireA);
    setSecondesRestantes(Math.max(0, Math.ceil((otpCourantExpireA - Date.now()) / 1000)));
    setEtape(current => current === 'idle' && otpCourantExpireA > Date.now() ? 'otp_envoye' : current);
  }, [otpCourantExpireA]);

  useEffect(() => {
    if (etape !== 'otp_envoye' || secondesRestantes <= 0) return;
    const interval = setInterval(() => {
      setSecondesRestantes(s => echeanceOtpRecuperee === null ? Math.max(0, s - 1)
        : Math.max(0, Math.ceil((echeanceOtpRecuperee - Date.now()) / 1000)));
    }, 1000);
    return () => clearInterval(interval);
  }, [etape, secondesRestantes, echeanceOtpRecuperee]);

  const otpExpire = etape === 'otp_envoye' && secondesRestantes === 0;
  const mmss = `${String(Math.floor(secondesRestantes / 60)).padStart(2, '0')}:${String(secondesRestantes % 60).padStart(2, '0')}`;

  function gererErreur(result: any, fallback: string) {
    const code = result?.error_code;
    const msg = messageDepuisCode(code, result?.error || fallback);
    const bloquantes = new Set([
      'TELEPHONE_MANQUANT', 'TROP_DE_SMS',
      'CONTRAT_INACTIF', 'CONTRAT_DEJA_COMPLET', 'DEJA_SIGNE',
      'NON_AUTORISE', 'HASH_DOCUMENT_CHANGE',
    ]);
    if (code && bloquantes.has(code)) {
      setErreurBloquante({ code, message: msg });
    } else {
      setRetour({ type: 'erreur', message: msg });
    }
  }

  async function envoyerOtp() {
    if (actionsSuspendues || !nouvelEnvoiAutorise || !documentPret || !hashDocument || operationEnCours.current || !accepte || erreurBloquante) return;
    operationEnCours.current = true;
    setLoading(true);
    setRetour(null);
    setTentativesRestantes(null);
    setErreurBloquante(null);
    try {
      const { data, error } = await supabase.rpc('fn_envoyer_otp_signature' as any, { p_contrat_id: contratId });
      if (!actif.current) return;
      if (error) throw error;
      const result = data as any;
      if (!result?.success) {
        gererErreur(result, 'Erreur envoi OTP');
        return;
      }
      setTelMasked(result.telephone_masked || null);
      setSmsRestants(typeof result.sms_restants === 'number' ? result.sms_restants : null);
      setSecondesRestantes(OTP_DUREE_SEC);
      setEcheanceOtpRecuperee(null);
      setOtp('');
      setEtape('otp_envoye');
      setRetour({
        type: 'succes',
        message: `Code envoyé au ${result.telephone_masked}. Valide ${result.expire_dans_minutes} min.`,
      });
      onOtpEnvoye?.();
    } catch (err: any) {
      if (!actif.current) return;
      setRetour({ type: 'erreur', message: extraireMessageErreur(err) || 'Erreur réseau. Réessayez.' });
    } finally {
      operationEnCours.current = false;
      if (actif.current) setLoading(false);
    }
  }

  async function signer() {
    if (actionsSuspendues || !documentPret || !hashDocument || operationEnCours.current || erreurBloquante || otpExpire
      || (echeanceOtpRecuperee !== null && echeanceOtpRecuperee <= Date.now())) return;
    if (!/^[0-9]{6}$/.test(otp)) {
      setRetour({ type: 'erreur', message: 'Code à 6 chiffres requis.' });
      return;
    }
    if (!accepte) {
      setRetour({ type: 'erreur', message: 'Vous devez accepter les termes du contrat avant de signer.' });
      return;
    }
    operationEnCours.current = true;
    setLoading(true);
    setRetour(null);
    try {
      const { data, error } = await supabase.rpc('fn_signer_contrat_otp' as any, {
        p_contrat_id: contratId,
        p_otp_code: otp,
        p_hash_document: hashDocument || null,
        p_signature_image: signatureImage || null,
      });
      if (!actif.current) return;
      if (error) throw error;
      const result = data as any;
      if (!result?.success) {
        gererErreur(result, 'Erreur de signature');
        if (typeof result?.tentatives_restantes === 'number') {
          setTentativesRestantes(result.tentatives_restantes);
        }
        return;
      }
      setEtape('signe');
      setRetour({
        type: 'succes',
        message: `Contrat signé ✅${result.contrat_complet ? ' — Mission confirmée par les 2 parties.' : ''}`,
      });
      onSigne?.({ role: result.role, contratComplet: result.contrat_complet });
    } catch (err: any) {
      if (!actif.current) return;
      setRetour({ type: 'erreur', message: messageRefusContratClos(err) ?? (extraireMessageErreur(err) || 'Erreur réseau. Réessayez.') });
    } finally {
      operationEnCours.current = false;
      if (actif.current) setLoading(false);
    }
  }

  if (etape === 'signe') {
    return (
      <div role="status" className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30 p-4 flex items-start gap-3 animate-in fade-in duration-300">
        <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold text-emerald-900 dark:text-emerald-200">{retour?.message || 'Contrat signé ✅'}</p>
          <p className="text-xs text-emerald-800 dark:text-emerald-300 mt-1">
            Signé avec succès. Horodatage, IP et hash du document conservés (art. 1366-1367 Code civil).
          </p>
        </div>
      </div>
    );
  }

  if (erreurBloquante && (erreurBloquante.code === 'CONTRAT_INACTIF'
    || erreurBloquante.code === 'CONTRAT_DEJA_COMPLET'
    || erreurBloquante.code === 'DEJA_SIGNE')) {
    return (
      <div role="alert" className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/30 p-4 flex items-start gap-3">
        <Info className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <div className="flex-1">
          <p className="font-semibold text-amber-900 dark:text-amber-200">Signature non disponible pour le moment</p>
          <p className="text-xs text-amber-800 dark:text-amber-300 mt-1">{erreurBloquante.message}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card p-4 space-y-3">
      <div className="flex items-start gap-2">
        <MessageSquare className="h-5 w-5 text-primary shrink-0 mt-0.5" />
        <div>
          <p className="text-sm font-semibold text-foreground">Signature électronique sécurisée</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Recevez un code à 6 chiffres par SMS et saisissez-le ci-dessous pour signer.
            La signature inclut horodatage, IP et hash SHA-256 du document (art. 1366 Code civil).
          </p>
        </div>
      </div>

      {erreurBloquante && (
        <div role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 border border-destructive/30 p-3 text-xs text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{erreurBloquante.message}</span>
        </div>
      )}

      {retour && !erreurBloquante && (
        <div role={retour.type === 'erreur' ? 'alert' : 'status'}
          className={`rounded-lg border p-3 text-xs ${retour.type === 'erreur'
            ? 'bg-destructive/10 border-destructive/30 text-destructive'
            : 'bg-success/5 border-success/30 text-foreground'}`}>
          {retour.message}
        </div>
      )}
      {actionsSuspendues && <p role="status" className="text-xs text-muted-foreground">Vérification de la signature en cours…</p>}

      <label className="flex items-start gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={accepte}
          disabled={actionsSuspendues}
          onChange={e => setAccepte(e.target.checked)}
          className="mt-0.5 accent-primary"
        />
        <span className="text-xs text-foreground">
          J'ai lu l'intégralité du contrat affiché ci-dessus et j'accepte ses termes.
        </span>
      </label>

      {etape === 'idle' && (
        <button
          type="button"
          onClick={envoyerOtp}
          disabled={actionsSuspendues || !nouvelEnvoiAutorise || !documentPret || !hashDocument || !accepte || loading || !!erreurBloquante}
          className="btn-primary w-full disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
        >
          {loading && <Loader2 className="h-4 w-4 animate-spin" />}
          Recevoir le code SMS pour signer
        </button>
      )}

      {etape === 'otp_envoye' && (
        <>
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="min-w-0 text-muted-foreground">
              Code envoyé au <strong>{telMasked || 'numéro masqué'}</strong>
              {smsRestants !== null && (
                <span className="ml-2 text-[10px] text-muted-foreground/70">
                  ({smsRestants === 0 ? 'dernier envoi possible' : `${smsRestants} envoi${smsRestants > 1 ? 's' : ''} restant${smsRestants > 1 ? 's' : ''}`})
                </span>
              )}
            </span>
            <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono ${otpExpire ? 'text-destructive' : 'text-muted-foreground'}`}>
              <Clock className="h-3 w-3 shrink-0" />
              {otpExpire ? 'Expiré' : mmss}
            </span>
          </div>

          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            value={otp}
            onChange={e => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="123456"
            disabled={actionsSuspendues || otpExpire}
            className="input-base text-center text-lg tracking-widest font-mono disabled:opacity-50"
            aria-label="Code SMS à 6 chiffres"
          />

          {tentativesRestantes != null && tentativesRestantes < 5 && (
            <div className="flex items-center gap-1.5 text-xs text-warning">
              <AlertCircle className="h-3.5 w-3.5" />
              {tentativesRestantes > 0
                ? `Code incorrect. ${tentativesRestantes} tentative${tentativesRestantes > 1 ? 's' : ''} restante${tentativesRestantes > 1 ? 's' : ''}.`
                : `Trop de tentatives. Renvoyez un nouveau code SMS.`}
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={envoyerOtp}
              disabled={actionsSuspendues || !nouvelEnvoiAutorise || !documentPret || !hashDocument || loading || smsRestants === 0 || !!erreurBloquante || !accepte}
              title={!nouvelEnvoiAutorise ? 'Aucun nouvel envoi autorisé pour cette recette' : smsRestants === 0 ? '3 SMS max par 24h atteints' : undefined}
              className="btn-secondary flex-1 disabled:opacity-50"
            >
              {otpExpire ? 'Recevoir un nouveau code' : 'Renvoyer le code'}
            </button>
            <button
              type="button"
              onClick={signer}
              disabled={actionsSuspendues || !documentPret || !hashDocument || !accepte || otp.length !== 6 || loading || otpExpire || !!erreurBloquante}
              className="btn-primary flex-1 disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              Signer
            </button>
          </div>
        </>
      )}
    </div>
  );
}
