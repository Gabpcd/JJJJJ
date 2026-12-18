/**
 * ActiverEtablissement — Session F item F2.
 *
 * Page unique « Activer mon établissement » qui fusionne les deux anciens
 * parcours d'activation établissement en une checklist à 3 étapes :
 *   1. Contrat plateforme (signature électronique) — logique reprise de
 *      l'ancienne FinaliserInscriptionEtab (RPC fn_signer_contrat_service).
 *   2. Vérification établissement (FINESS + représentant + justificatif) —
 *      logique reprise de l'ancienne VerificationEtablissement (edge functions
 *      verify-finess / verify-piece-identite-etab + RPC
 *      fn_demander_confirmation_email_etab).
 *   3. Coordonnées bancaires (RIB) — DIFFÉRÉ : demandé à la première
 *      facturation (just-in-time, standard Stripe). Aucune action requise ici.
 *
 * Les états done / actuel / à faire sont pilotés par l'état réel de
 * l'établissement (contrat signé ? rattachement vérifié ?). Le CTA principal
 * fait défiler / ouvre la première étape incomplète.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { messageErreurEdgeFn } from '@/lib/erreurs';
import {
  FileText, CheckCircle, CheckCircle2, Loader2, ArrowLeft, Shield, Upload,
  Building2, UserCheck, Mail, AlertTriangle, Clock, CreditCard, ChevronRight,
  Check, MessageCircle,
} from 'lucide-react';
import { usePageTitle } from '@/hooks/usePageTitle';
import { LayoutApp } from '@/components/LayoutApp';
import { BoutonY2K } from '@/components/y2k/BoutonY2K';
import { BadgeY2K } from '@/components/y2k/BadgeY2K';
import { CardY2K } from '@/components/y2k/CardY2K';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import { useEtablissementScope } from '@/hooks/useEtablissementScope';
import { verifierFichierDocument } from '@/lib/documentUpload';
import { finaliserTeleversementPreuveEtablissement } from '@/lib/etablissementProofUpload';
import { toast } from 'sonner';
import SignatureCanvas from '@/components/SignatureCanvas';
import { buildContratServiceTexte, CONTRAT_SERVICE_VERSION, hashContratTexte } from '@/constantes/contratServiceEtablissement';
import { libelleSignatureContrat } from '@/lib/contratEtablissement';
import { ModalContacterJolene } from '@/components/ModalContacterJolene';

/* ─── Markdown léger (repris de FinaliserInscriptionEtab) ─────────────────── */
function renderMarkdown(texte: string) {
  const lines = texte.split('\n');
  const elements: JSX.Element[] = [];
  let listBuffer: string[] = [];
  let key = 0;
  const flushList = () => {
    if (listBuffer.length > 0) {
      elements.push(
        <ol key={key++} className="list-decimal list-inside space-y-1.5 text-sm text-foreground ml-2 mb-3">
          {listBuffer.map((item, i) => (
            <li key={i} dangerouslySetInnerHTML={{ __html: item.replace(/[<>]/g, m => m === '<' ? '&lt;' : '&gt;').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>') }} />
          ))}
        </ol>,
      );
      listBuffer = [];
    }
  };
  for (const line of lines) {
    if (line.startsWith('# ')) { flushList(); elements.push(<h1 key={key++} className="text-xl font-bold text-foreground mb-3 mt-2">{line.substring(2)}</h1>); }
    else if (line.startsWith('## ')) { flushList(); elements.push(<h2 key={key++} className="text-base font-bold text-foreground mt-5 mb-2">{line.substring(3)}</h2>); }
    else if (line.match(/^\d+\.\s/)) { listBuffer.push(line.replace(/^\d+\.\s/, '')); }
    else if (line.startsWith('- ')) { listBuffer.push(line.substring(2)); }
    else if (line.trim() === '---') { flushList(); elements.push(<hr key={key++} className="border-border my-4" />); }
    else if (line.trim() === '') { flushList(); }
    else { flushList(); elements.push(<p key={key++} className="text-sm text-foreground mb-2 leading-relaxed" dangerouslySetInnerHTML={{ __html: line.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>') }} />); }
  }
  flushList();
  return elements;
}

/* ─── Vérification : libellés + types (repris de VerificationEtablissement) ── */
type EtabState = {
  verification_source_version: number;
  nom: string | null;
  siret?: string | null;
  siret_verifie?: boolean | null;
  statut_verification?: string | null;
  peut_publier_missions?: boolean | null;
  type?: string | null;
  adresse_rue?: string | null;
  adresse_code_postal?: string | null;
  adresse_ville?: string | null;
  email_contact: string | null;
  // Contrat
  contrat_service_signe: boolean | null;
  contrat_service_signe_le: string | null;
  // Vérification
  finess: string | null;
  finess_verifie: boolean | null;
  finess_raison_sociale: string | null;
  representant_nom: string | null;
  representant_prenom: string | null;
  representant_identite_verifiee: boolean | null;
  justificatif_fonction_verifie: boolean | null;
  email_contact_verifie: boolean | null;
  rattachement_methode: string | null;
  rattachement_verifie: boolean | null;
  // Pièces déposées en attente d'examen, motif d'un refus (affichage seul).
  representant_piece_s3_key?: string | null;
  justificatif_fonction_s3_key?: string | null;
  motif_rejet?: string | null;
  // 7c — préfinancement (mandat SEPA) + prévisibilité paie
  mode_paiement_commission?: string | null;
  stripe_sepa_payment_method_id?: string | null;
  jour_paie_habituel?: number | null;
};

const LIBELLE_METHODE: Record<string, string> = {
  AUTO_DIRIGEANT: 'Dirigeant vérifié (INSEE)',
  JUSTIFICATIF: 'Justificatif de fonction vérifié',
  EMAIL_PRO: 'E-mail professionnel confirmé',
  ADMIN: 'Validation par un administrateur Jolene',
};

type EtatEtape = 'fait' | 'actuel' | 'a_faire';

export default function ActiverEtablissement() {
  usePageTitle('Activer mon établissement');
  const navigate = useNavigate();
  const { user, etablissementId, loading: scopeLoading } = useEtablissementScope();

  const [loading, setLoading] = useState(true);
  const [etab, setEtab] = useState<EtabState | null>(null);

  // ── Étape 1 : Contrat ──────────────────────────────────────────────────────
  const [hasScrolled, setHasScrolled] = useState(false);
  const [accepte, setAccepte] = useState(false);
  const [certifie, setCertifie] = useState(false);
  const [signing, setSigning] = useState(false);
  const signLockRef = useRef(false);

  // ── Étape 2 : Vérification ─────────────────────────────────────────────────
  const [finessInput, setFinessInput] = useState('');
  const [finessLoading, setFinessLoading] = useState(false);
  const [nom, setNom] = useState('');
  const [prenom, setPrenom] = useState('');
  const [typeDoc, setTypeDoc] = useState<'CARTE_IDENTITE' | 'PASSEPORT' | 'TITRE_SEJOUR'>('CARTE_IDENTITE');
  const [pieceFile, setPieceFile] = useState<File | null>(null);
  const [pieceLoading, setPieceLoading] = useState(false);
  const pieceLockRef = useRef(false);
  const [justifType, setJustifType] = useState<'ATTESTATION_EMPLOYEUR' | 'DELEGATION_SIGNATURE' | 'FICHE_POSTE' | 'CONTRAT_TRAVAIL' | 'DECISION_NOMINATION'>('DELEGATION_SIGNATURE');
  const [justifFile, setJustifFile] = useState<File | null>(null);
  const [justifLoading, setJustifLoading] = useState(false);
  const justifLockRef = useRef(false);
  const [emailInput, setEmailInput] = useState('');
  const [emailLoading, setEmailLoading] = useState(false);

  // ── Étape 3 : Paiement (7c — SEPA opt-out + jour de paie) ─────────────────
  const [jourPaie, setJourPaie] = useState('');
  const [jourPaieSaving, setJourPaieSaving] = useState(false);
  const [sepaMasque, setSepaMasque] = useState(false);

  // Étape actuellement dépliée (1 = contrat, 2 = vérif, 3 = paiement)
  const [etapeOuverte, setEtapeOuverte] = useState<1 | 2 | 3 | null>(null);
  const [contactOuvert, setContactOuvert] = useState(false);
  // Version de la signature active (lecture RLS css_select), pas celle du modèle courant.
  const [versionSignee, setVersionSignee] = useState<string | null>(null);

  const recharger = useCallback(async () => {
    if (!etablissementId) return;
    const { data } = await supabase
      .from('etablissements')
      .select('verification_source_version, nom, siret, siret_verifie, statut_verification, peut_publier_missions, type, adresse_rue, adresse_code_postal, adresse_ville, email_contact, contrat_service_signe, contrat_service_signe_le, finess, finess_verifie, finess_raison_sociale, representant_nom, representant_prenom, representant_identite_verifiee, justificatif_fonction_verifie, email_contact_verifie, rattachement_methode, rattachement_verifie, representant_piece_s3_key, justificatif_fonction_s3_key, motif_rejet, mode_paiement_commission, stripe_sepa_payment_method_id, jour_paie_habituel')
      .eq('id', etablissementId)
      .maybeSingle();
    if (data) {
      const d = data as unknown as EtabState;
      setEtab(d);
      setFinessInput(d.finess || '');
      setNom(d.representant_nom || '');
      setPrenom(d.representant_prenom || '');
      setEmailInput(d.email_contact || '');
      setJourPaie(d.jour_paie_habituel != null ? String(d.jour_paie_habituel) : '');
      if (d.contrat_service_signe) {
        const { data: signature } = await supabase
          .from('contrats_service_signatures')
          .select('version')
          .eq('etablissement_id', etablissementId)
          .is('revoked_at', null)
          .order('signed_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        setVersionSignee(signature?.version ?? null);
      } else {
        setVersionSignee(null);
      }
    }
  }, [etablissementId]);

  useEffect(() => {
    if (scopeLoading) return;
    if (!user || !etablissementId) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    void recharger().finally(() => {
      if (!cancelled) setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [user, etablissementId, scopeLoading, recharger]);

  // ── États dérivés ──────────────────────────────────────────────────────────
  const contratSigne = !!etab?.contrat_service_signe;
  const rattachOk = !!etab?.rattachement_verifie;
  const siretOk = !!etab?.siret_verifie;
  const finessOk = !!etab?.finess_verifie;
  const identiteOk = !!etab?.representant_identite_verifiee;
  const justifOk = !!etab?.justificatif_fonction_verifie;
  const estDirigeant = etab?.rattachement_methode === 'AUTO_DIRIGEANT';
  const emailOk = !!etab?.email_contact_verifie;
  // Une pièce déposée mais non validée attend l'examen de l'équipe : le dire
  // aussi après rechargement (le toast de dépôt, lui, disparaît).
  const pieceRecue = !identiteOk && !!etab?.representant_piece_s3_key;
  const justifRecu = !justifOk && !estDirigeant && !!etab?.justificatif_fonction_s3_key;
  const dossierRefuse = etab?.statut_verification === 'REJETE';
  // Refus du FINESS en revue manuelle : le statut reste EN_COURS mais un motif est posé (fn_admin_decider_revue_manuelle).
  const PREFIXE_REFUS_FINESS = 'FINESS rejete en revue manuelle : ';
  const motifRefusFiness = !dossierRefuse && !finessOk && etab?.motif_rejet?.startsWith(PREFIXE_REFUS_FINESS)
    ? etab.motif_rejet.slice(PREFIXE_REFUS_FINESS.length).trim() : null;
  // Motif saisi par l'équipe au refus du dossier (écran d'administration : « montré tel quel à l'établissement »).
  const motifRefus = dossierRefuse ? (etab?.motif_rejet || '').trim() : '';
  // Dossier refusé : l'adresse écrite dans le message de refus tient lieu de contact. Le bouton de contact du bandeau
  // (il suivrait cette adresse) et le lien de contact du bas de l'étape de vérification ne sont pas affichés. Le bouton
  // du bloc SIRET reste : sa phrase demande de contacter l'équipe, phrase et bouton vont ensemble.
  const contactHorsBlocSiret = !dossierRefuse;
  // Même prédicat que le verrou backend de publication. Une validation FINESS
  // seule ne doit jamais afficher l'établissement comme activé.
  const verificationEtablissementOk = siretOk && finessOk && identiteOk && rattachOk;
  const toutActive = contratSigne
    && verificationEtablissementOk
    && etab?.statut_verification === 'VERIFIE'
    && etab?.peut_publier_missions === true;

  // Première étape incomplète (1 contrat → 2 vérif). Le RIB (3) est différé,
  // jamais bloquant.
  const premiereEtapeIncomplete: 1 | 2 | null = !contratSigne ? 1 : !toutActive ? 2 : null;

  // Au chargement, ouvrir automatiquement la première étape incomplète.
  useEffect(() => {
    if (loading) return;
    if (etapeOuverte !== null) return;
    setEtapeOuverte(premiereEtapeIncomplete);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  const contratTexte = useMemo(
    () => buildContratServiceTexte(etab || {}),
    [etab],
  );

  const etatEtape = (index: 1 | 2 | 3): EtatEtape => {
    if (index === 1) return contratSigne ? 'fait' : premiereEtapeIncomplete === 1 ? 'actuel' : 'a_faire';
    if (index === 2) {
      if (toutActive) return 'fait';
      return premiereEtapeIncomplete === 2 ? 'actuel' : 'a_faire';
    }
    // Étape 3 (RIB) : différée → toujours « à renseigner plus tard ».
    return 'a_faire';
  };

  // ── Étape 1 : Contrat ──────────────────────────────────────────────────────
  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 50) setHasScrolled(true);
  };

  const signerContrat = async (signatureBase64: string) => {
    if (!user) return;
    if (signLockRef.current) return; // verrou synchrone anti double-clic
    signLockRef.current = true;
    setSigning(true);
    try {
      // Upload signature image (PNG base64 → bucket jolene-documents)
      let signatureS3Key: string | null = null;
      try {
        const matches = signatureBase64.match(/^data:image\/(\w+);base64,(.+)$/);
        if (matches) {
          const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
          const binary = atob(matches[2]);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const blob = new Blob([bytes], { type: `image/${matches[1]}` });
          const path = `${user.id}/signatures/contrat-service-${Date.now()}.${ext}`;
          const { error: upErr } = await supabase.storage
            .from('jolene-documents')
            .upload(path, blob, { upsert: false, contentType: `image/${matches[1]}` });
          if (upErr) throw upErr;
          signatureS3Key = path;
        }
      } catch {
        throw new Error("La signature dessinée n'a pas pu être enregistrée. Réessayez.");
      }
      if (!signatureS3Key) throw new Error('Une signature dessinée valide est obligatoire.');

      const hash = await hashContratTexte(contratTexte);
      // L'IP réelle est récupérée côté serveur (RPC SECURITY DEFINER). Passer
      // '' depuis le frontend est safe : la RPC override avec l'IP serveur.
      const { data, error } = await supabase.rpc('fn_signer_contrat_service' as any, {
        p_version: CONTRAT_SERVICE_VERSION,
        p_ip: '',
        p_user_agent: navigator.userAgent,
        p_contenu_hash: hash,
        p_signature_s3_key: signatureS3Key,
      });
      if (error) throw error;
      if ((data as any)?.success === false) throw new Error((data as any)?.error);
      toast.success('Contrat de service signé avec succès !');
      await recharger();
      // Avancer vers l'étape de vérification.
      setEtapeOuverte(2);
    } catch (err: any) {
      toast.error(err?.message || 'Erreur lors de la signature');
    } finally {
      signLockRef.current = false;
      setSigning(false);
    }
  };

  // ── Étape 2 : FINESS ───────────────────────────────────────────────────────
  const verifierFiness = async () => {
    if (!user || !etablissementId) return;
    const finess = finessInput.replace(/\D/g, '');
    if (finess.length !== 9) {
      toast.error('Le numéro FINESS comporte 9 chiffres.');
      return;
    }
    setFinessLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke('verify-finess', {
        body: { finess, etablissement_id: etablissementId },
      });
      if (error) { toast.error(await messageErreurEdgeFn(error, 'Erreur lors de la vérification FINESS. Réessayez.')); return; }
      if (data?.fhir_indisponible) {
        toast.error('Annuaire Santé momentanément indisponible. Réessayez dans un instant.');
      } else if (data?.trouve === false) {
        toast.error("Ce numéro FINESS est introuvable dans l'Annuaire Santé.");
        await recharger();
      } else if (data?.verifie) {
        toast.success(`FINESS vérifié : ${data.raison_sociale || 'structure trouvée'}.`);
        await recharger();
      } else if (data?.revue_manuelle) {
        toast.warning(data?.motif || 'FINESS trouvé, mais le lien avec votre établissement doit être vérifié manuellement.');
        // Le candidat est conservé dans la revue sécurisée, sans promotion du
        // FINESS canonique. Ne pas effacer la saisie utile à l'utilisateur.
        setFinessInput(finess);
      } else {
        toast.error("Cet établissement n'est pas actif dans l'Annuaire Santé.");
        await recharger();
      }
    } catch (e: unknown) {
      toast.error((e as Error)?.message || 'Erreur lors de la vérification FINESS.');
    } finally {
      setFinessLoading(false);
    }
  };

  // ── Étape 2 : Représentant ─────────────────────────────────────────────────
  const verifierPiece = async () => {
    if (!user || !etablissementId || !pieceFile) return;
    if (pieceLockRef.current) return;
    if (!nom.trim() || !prenom.trim()) {
      toast.error('Veuillez renseigner le prénom et le nom du représentant.');
      return;
    }
    const validation = await verifierFichierDocument(pieceFile);
    if (validation.ok === false) {
      toast.error(validation.message);
      return;
    }
    pieceLockRef.current = true;
    setPieceLoading(true);
    try {
      const mime = validation.mime;
      const path = `${etablissementId}/representant-piece-${Date.now()}.${validation.extension}`;
      const { error: upErr } = await supabase.storage
        .from('jolene-documents')
        .upload(path, pieceFile, { upsert: false, contentType: mime });
      if (upErr) throw upErr;

      if (etab?.verification_source_version == null) {
        throw new Error('Dossier obsolète. Rechargez la page avant de téléverser.');
      }
      await finaliserTeleversementPreuveEtablissement({
        etablissementId,
        preuve: 'IDENTITE',
        nouvelleS3Key: path,
        typeMime: mime,
        typeDocument: typeDoc,
        versionAttendue: etab.verification_source_version,
        representantNom: nom.trim(),
        representantPrenom: prenom.trim(),
      });

      const { data, error } = await supabase.functions.invoke('verify-piece-identite-etab', {
        body: { etablissement_id: etablissementId },
      });
      if (error) { toast.error(await messageErreurEdgeFn(error, "Le document n'a pas pu être vérifié. Vérifiez qu'il s'agit bien d'une pièce d'identité officielle (CNI, passeport, titre de séjour), lisible et complète.")); return; }
      if (data?.ok !== true) {
        toast.error(data?.error || "Le document n'a pas pu être analysé. Il reste enregistré pour une nouvelle tentative.");
        await recharger();
        return;
      }

      if (data?.identite_verifiee) {
        toast.success('Identité du représentant vérifiée.');
      } else if (data?.verdict === 'REJETE') {
        toast.error(data?.motif || "Le document n'a pas pu être validé. Vérifiez la lisibilité et la concordance du nom.");
      } else if (data?.verdict === 'EN_ATTENTE') {
        toast('Analyse automatique non concluante. Une revue humaine est nécessaire.');
      } else if (data?.nom_correspond === false) {
        toast.error('Le nom du document ne correspond pas au représentant déclaré.');
      } else {
        toast('Document reçu, sans validation automatique. Une revue humaine est nécessaire.');
      }
      setPieceFile(null);
      await recharger();
    } catch (e: unknown) {
      toast.error((e as Error)?.message || 'Erreur lors de la vérification de la pièce.');
    } finally {
      pieceLockRef.current = false;
      setPieceLoading(false);
    }
  };

  // ── Étape 2 : justificatif de fonction (représentant non dirigeant) ────────
  const verifierJustificatif = async () => {
    if (!user || !etablissementId || !justifFile || !identiteOk || justifLockRef.current) return;
    const validation = await verifierFichierDocument(justifFile);
    if (validation.ok === false) {
      toast.error(validation.message);
      return;
    }

    justifLockRef.current = true;
    setJustifLoading(true);
    try {
      const mime = validation.mime;
      const path = `${etablissementId}/justificatif-fonction-${Date.now()}.${validation.extension}`;
      const { error: upErr } = await supabase.storage
        .from('jolene-documents')
        .upload(path, justifFile, { upsert: false, contentType: mime });
      if (upErr) throw upErr;

      if (etab?.verification_source_version == null) {
        throw new Error('Dossier obsolète. Rechargez la page avant de téléverser.');
      }
      await finaliserTeleversementPreuveEtablissement({
        etablissementId,
        preuve: 'FONCTION',
        nouvelleS3Key: path,
        typeMime: mime,
        typeDocument: justifType,
        versionAttendue: etab.verification_source_version,
      });

      const { data, error } = await supabase.functions.invoke('verify-justificatif-fonction', {
        body: { etablissement_id: etablissementId },
      });
      if (error) {
        toast.error(await messageErreurEdgeFn(error, "Le justificatif n'a pas pu être vérifié."));
        return;
      }
      if (data?.ok !== true) {
        toast.error(data?.error || "Le justificatif n'a pas pu être analysé. Il reste enregistré pour une nouvelle tentative.");
        await recharger();
        return;
      }
      if (data?.justificatif_verifie) {
        toast.success('Justificatif vérifié — rattachement confirmé.');
      } else if (data?.verdict === 'REJETE') {
        toast.error(data?.motif || "Ce document n'est pas un justificatif valide.");
      } else {
        toast('Document reçu — vérification manuelle nécessaire.');
      }
      setJustifFile(null);
      await recharger();
    } catch (e: unknown) {
      toast.error((e as Error)?.message || 'Erreur lors de la vérification du justificatif.');
    } finally {
      justifLockRef.current = false;
      setJustifLoading(false);
    }
  };

  // ── Étape 2 : E-mail professionnel ─────────────────────────────────────────
  const envoyerLienEmail = async () => {
    if (!user || !etablissementId) return;
    const email = emailInput.trim();
    if (!/^[^@]+@[^@]+\.[^@]+$/.test(email)) {
      toast.error('Adresse e-mail invalide.');
      return;
    }
    setEmailLoading(true);
    try {
      const { data, error } = await supabase.rpc('fn_demander_confirmation_email_etab' as any, {
        p_etablissement_id: etablissementId,
        p_email: email,
      } as any);
      if (error) throw error;
      if ((data as { success?: boolean })?.success === false) {
        throw new Error((data as { error?: string })?.error || 'Erreur');
      }
      toast.success(`Un lien de confirmation a été envoyé à ${email}.`);
      await recharger();
    } catch (e: unknown) {
      toast.error((e as Error)?.message || 'Erreur lors de l\'envoi du lien.');
    } finally {
      setEmailLoading(false);
    }
  };

  // CTA principal : ouvre la première étape incomplète.
  const avancerVersProchaineEtape = () => {
    if (premiereEtapeIncomplete) {
      setEtapeOuverte(premiereEtapeIncomplete);
      requestAnimationFrame(() => {
        document.getElementById(`etape-${premiereEtapeIncomplete}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    } else {
      navigate('/etablissement/tableau-de-bord');
    }
  };

  if (loading) {
    return (
      <LayoutApp role="ADMIN_ETABLISSEMENT">
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </LayoutApp>
    );
  }

  const PuceEtape = ({ index, icone }: { index: 1 | 2 | 3; icone: React.ReactNode }) => {
    const etat = etatEtape(index);
    return (
      <div
        className={
          etat === 'fait'
            ? 'flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-jolene-cyan-100 text-jolene-cyan-800 border-2 border-jolene-cyan-300'
            : etat === 'actuel'
              ? 'flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-hero text-white shadow-holographic'
              : 'flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground border border-border'
        }
      >
        {etat === 'fait' ? <CheckCircle2 className="h-5 w-5" /> : icone}
      </div>
    );
  };

  const EnTeteEtape = ({ index, etat }: { index: 1 | 2 | 3; etat: EtatEtape }) => (
    <BadgeY2K
      variant={etat === 'fait' ? 'success' : etat === 'actuel' ? 'info' : 'warning'}
      size="sm"
    >
      {etat === 'fait' ? 'Terminé' : etat === 'actuel' ? 'À compléter' : index === 3 ? 'Plus tard' : 'À faire'}
    </BadgeY2K>
  );

  return (
    <LayoutApp role="ADMIN_ETABLISSEMENT">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* En-tête */}
        <div className="flex items-center gap-3">
          <BoutonY2K variant="ghost" size="sm" className="app-inline-back" onClick={() => navigate(-1)} aria-label="Retour">
            <ArrowLeft className="h-5 w-5" />
          </BoutonY2K>
          <div>
            <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
              <Shield className="h-5 w-5 text-primary" /> Activer mon établissement
            </h1>
            <p className="text-xs text-muted-foreground">
              Signez le contrat de service et vérifiez votre établissement pour publier des missions.
            </p>
          </div>
        </div>

        {/* Statut global */}
        <div className={`rounded-xl border-2 p-4 flex items-start gap-3 ${toutActive ? 'border-jolene-cyan-300 bg-jolene-cyan-50' : 'border-amber-200 bg-amber-50'}`}>
          {toutActive ? <CheckCircle2 className="h-6 w-6 text-jolene-cyan-700 shrink-0 mt-0.5" /> : <Clock className="h-6 w-6 text-amber-600 shrink-0 mt-0.5" />}
          <div className="flex-1">
            <p className="font-semibold text-foreground">
              {toutActive ? 'Établissement activé' : dossierRefuse ? 'Dossier non validé' : 'Activation en cours'}
            </p>
            <p className="text-sm text-muted-foreground mt-1">
              {toutActive
                ? 'Votre contrat est signé et votre établissement est vérifié. Vous pouvez publier des missions. Le RIB vous sera demandé à la première facturation.'
                : dossierRefuse
                  ? 'L’équipe Jolene n’a pas pu valider votre dossier.'
                  : premiereEtapeIncomplete === 1
                    ? 'Étape 1 — contrat de service à compléter.'
                    : verificationEtablissementOk
                      ? 'Le dossier est complet. L’équipe Jolene fait la validation finale ; la publication reste bloquée jusque-là.'
                      : motifRefusFiness
                        ? `Le numéro FINESS n’a pas été validé par l’équipe Jolene : ${motifRefusFiness} Corrigez-le ci-dessous ou contactez l’équipe Jolene.`
                        : 'Étape 2 — vérification de l’établissement à compléter.'}
            </p>
            {dossierRefuse && (
              <div className="mt-2 space-y-1 text-sm text-foreground" data-testid="refus-dossier">
                {motifRefus && <p><span className="font-medium">Motif indiqué par l’équipe Jolene :</span> {motifRefus}</p>}
                <p>
                  {contratSigne && verificationEtablissementOk
                    ? 'Pour reprendre votre dossier, écrivez à '
                    : 'Reprenez les éléments à compléter ci-dessous, ou écrivez à '}
                  <a href="mailto:support@jolene.app" className="font-medium text-primary underline">support@jolene.app</a>.
                </p>
              </div>
            )}
            {/* Dossier refusé : la fin de l'activation n'est pas annoncée, la phrase n'est pas affichée. */}
            {!toutActive && !dossierRefuse && (
              <p className="text-xs text-muted-foreground mt-1">
                Vous pouvez déjà préparer votre mission : elle reste en brouillon jusqu’à la fin de l’activation.
              </p>
            )}
            {!toutActive && (
              <div className="mt-3 flex flex-wrap gap-2">
                {(!verificationEtablissementOk || dossierRefuse) && (
                  <BoutonY2K size="sm" className="gap-1" onClick={avancerVersProchaineEtape} iconeDroite={<ChevronRight className="h-4 w-4" />}>
                    {premiereEtapeIncomplete === 1 ? 'Signer le contrat' : 'Vérifier mon établissement'}
                  </BoutonY2K>
                )}
                <BoutonY2K size="sm" variant="secondary" onClick={() => navigate('/etablissement/missions/creer')}>
                  Préparer ma mission
                </BoutonY2K>
                {contactHorsBlocSiret && (
                  <BoutonY2K size="sm" variant="ghost" className="gap-1" onClick={() => setContactOuvert(true)} iconeGauche={<MessageCircle className="h-4 w-4" />}>
                    Contacter l’équipe Jolene
                  </BoutonY2K>
                )}
              </div>
            )}
            {toutActive && (
              <div className="mt-3 flex flex-wrap gap-2">
                <BoutonY2K size="sm" onClick={() => navigate('/etablissement/missions/creer')}>
                  Publier une mission
                </BoutonY2K>
                <BoutonY2K size="sm" variant="secondary" onClick={() => navigate('/etablissement/tableau-de-bord')}>
                  Aller au tableau de bord
                </BoutonY2K>
              </div>
            )}
          </div>
        </div>

        {/* ── Étape 1 : Contrat de service ──────────────────────────────────── */}
        <CardY2K id="etape-1" noPadding className="overflow-hidden">
          <div className="p-5 space-y-3">
            <div className="flex items-center gap-3">
              <PuceEtape index={1} icone={<FileText className="h-5 w-5" />} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-foreground">1. Contrat de service</p>
                <p className="text-xs text-muted-foreground">Signature électronique du contrat plateforme Jolene</p>
              </div>
              <EnTeteEtape index={1} etat={etatEtape(1)} />
            </div>

            {contratSigne ? (
              <div className="rounded-xl border border-jolene-cyan-200 bg-jolene-cyan-50 p-3 flex items-center gap-3">
                <CheckCircle className="h-5 w-5 text-jolene-cyan-700 shrink-0" />
                <div className="flex-1">
                  <p className="text-sm font-medium text-foreground">Contrat de service signé</p>
                  <p className="text-xs text-muted-foreground">
                    {libelleSignatureContrat(versionSignee, etab?.contrat_service_signe_le)}
                  </p>
                </div>
              </div>
            ) : etapeOuverte === 1 ? (
              <div className="space-y-4 pt-1">
                <div className="rounded-xl border border-border bg-card p-4">
                  <p className="text-sm font-semibold text-foreground mb-3">Contrat de service Jolene — Version {CONTRAT_SERVICE_VERSION}</p>
                  <div
                    className="max-h-[50vh] overflow-y-auto border border-border rounded-lg p-4 bg-muted/20 text-sm"
                    onScroll={handleScroll}
                  >
                    {renderMarkdown(contratTexte)}
                  </div>
                  {!hasScrolled && (
                    <p className="text-xs text-muted-foreground mt-2 animate-pulse">Veuillez lire le contrat jusqu'au bout pour pouvoir signer.</p>
                  )}
                </div>

                <div className="space-y-3">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <Checkbox checked={accepte} onCheckedChange={v => setAccepte(!!v)} disabled={!hasScrolled} />
                    <span className="text-sm text-foreground">J'ai lu et j'accepte le contrat de service Jolene</span>
                  </label>
                  <label className="flex items-start gap-3 cursor-pointer">
                    <Checkbox checked={certifie} onCheckedChange={v => setCertifie(!!v)} disabled={!hasScrolled} />
                    <span className="text-sm text-foreground">Je certifie être habilité(e) à engager mon établissement</span>
                  </label>
                </div>

                {accepte && certifie && (
                  <div className="space-y-3">
                    <p className="text-sm font-medium text-foreground">Votre signature :</p>
                    <SignatureCanvas onSave={signerContrat} />
                    {signing && (
                      <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" /> Signature en cours...
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <BoutonY2K size="sm" variant="secondary" onClick={() => setEtapeOuverte(1)}>
                Signer le contrat
              </BoutonY2K>
            )}
          </div>
        </CardY2K>

        {/* ── Étape 2 : Vérification de l'établissement ─────────────────────── */}
        <CardY2K id="etape-2" noPadding className="overflow-hidden">
          <div className="p-5 space-y-3">
            <div className="flex items-center gap-3">
              <PuceEtape index={2} icone={<Building2 className="h-5 w-5" />} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-foreground">2. Vérification de l'établissement</p>
                <p className="text-xs text-muted-foreground">FINESS, identité et habilitation du représentant</p>
              </div>
              <EnTeteEtape index={2} etat={etatEtape(2)} />
            </div>

            {toutActive ? (
              <div className="rounded-xl border border-jolene-cyan-200 bg-jolene-cyan-50 p-3 flex items-center gap-3">
                <CheckCircle2 className="h-5 w-5 text-jolene-cyan-700 shrink-0" />
                <div className="flex-1">
                  <p className="text-sm font-medium text-foreground">Établissement vérifié</p>
                  <p className="text-xs text-muted-foreground">
                    FINESS et rattachement validés — {LIBELLE_METHODE[etab?.rattachement_methode || 'ADMIN'] || 'validé'}.
                  </p>
                </div>
              </div>
            ) : verificationEtablissementOk ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 flex items-center gap-3" role="status">
                <Clock className="h-5 w-5 text-amber-700 shrink-0" />
                <div className="flex-1">
                  <p className="text-sm font-medium text-foreground">{dossierRefuse ? 'Dossier non validé' : 'Dossier complet — validation finale en cours'}</p>
                  <p className="text-xs text-muted-foreground">
                    {dossierRefuse
                      ? 'Le motif et la marche à suivre sont indiqués en haut de page.'
                      : 'Les justificatifs sont reçus. L’équipe Jolene examine le dossier ; la publication sera débloquée après sa validation.'}
                  </p>
                </div>
              </div>
            ) : !contratSigne ? (
              <p className="text-xs text-muted-foreground">
                Signez d'abord le contrat de service (étape 1) pour débloquer la vérification.
              </p>
            ) : etapeOuverte === 2 ? (
              <div className="space-y-4 pt-1">
                {/* SIRET : contrôlé à l'inscription, exigé pour publier. Rien à
                    saisir ici, mais l'écran doit dire s'il bloque. */}
                <section className="rounded-xl border border-border bg-card p-4 space-y-2" data-testid="activation-siret">
                  <p className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-primary" /> SIRET
                    {siretOk && <CheckCircle2 className="h-4 w-4 text-jolene-cyan-700" />}
                  </p>
                  {siretOk ? (
                    <p className="text-sm text-muted-foreground">Vérifié auprès de l’INSEE — SIRET {etab?.siret}.</p>
                  ) : (
                    <>
                      <p className="text-xs text-muted-foreground">
                        Le SIRET {etab?.siret} n’a pas pu être vérifié automatiquement à l’inscription (nom différent de la raison sociale, activité hors santé ou registre indisponible). Cette vérification est nécessaire pour publier : contactez l’équipe Jolene pour la faire aboutir.
                      </p>
                      <BoutonY2K size="sm" variant="secondary" onClick={() => setContactOuvert(true)}>
                        Contacter l’équipe Jolene
                      </BoutonY2K>
                    </>
                  )}
                </section>

                {/* 2a. FINESS */}
                <section className="rounded-xl border border-border bg-card p-4 space-y-3">
                  <p className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-primary" /> Numéro FINESS
                    {finessOk && <CheckCircle2 className="h-4 w-4 text-jolene-cyan-700" />}
                  </p>
                  {finessOk ? (
                    <p className="text-sm text-muted-foreground">
                      Vérifié — <strong>{etab?.finess_raison_sociale || etab?.finess}</strong> (FINESS {etab?.finess}).
                    </p>
                  ) : (
                    <>
                      {motifRefusFiness && (
                        <p className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-foreground" data-testid="motif-refus-finess">
                          Numéro FINESS non validé par l’équipe Jolene : {motifRefusFiness}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        Le numéro FINESS (9 chiffres) identifie votre structure dans l'Annuaire Santé officiel.
                      </p>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <div className="flex-1">
                          <Label htmlFor="finess-input" className="sr-only">Numéro FINESS</Label>
                          <Input
                            id="finess-input"
                            inputMode="numeric"
                            placeholder="Ex. 750100125"
                            value={finessInput}
                            onChange={e => setFinessInput(e.target.value)}
                            maxLength={11}
                          />
                        </div>
                        <BoutonY2K onClick={verifierFiness} disabled={finessLoading} className="gap-2">
                          {finessLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                          Vérifier
                        </BoutonY2K>
                      </div>
                    </>
                  )}
                </section>

                {/* 2b. Représentant */}
                <section className="rounded-xl border border-border bg-card p-4 space-y-3">
                  <p className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <UserCheck className="h-4 w-4 text-primary" /> Représentant de l'établissement
                    {identiteOk && <CheckCircle2 className="h-4 w-4 text-jolene-cyan-700" />}
                  </p>
                  {identiteOk ? (
                    <p className="text-sm text-muted-foreground">
                      Identité vérifiée — <strong>{etab?.representant_prenom} {etab?.representant_nom}</strong>.
                    </p>
                  ) : (
                    <>
                      {pieceRecue && (
                        <p className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-foreground" role="status">
                          Pièce d’identité reçue. Si l’analyse automatique n’a pas abouti, l’équipe Jolene l’examine. Vous pouvez en envoyer une autre si elle était illisible.
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        Renseignez l'identité de la personne habilitée et téléversez sa pièce d'identité (CNI, passeport ou titre de séjour). Pour les petites structures, une correspondance automatique avec le dirigeant déclaré valide le rattachement.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <Label htmlFor="rep-prenom">Prénom</Label>
                          <Input id="rep-prenom" value={prenom} onChange={e => setPrenom(e.target.value)} placeholder="Prénom" />
                        </div>
                        <div>
                          <Label htmlFor="rep-nom">Nom</Label>
                          <Input id="rep-nom" value={nom} onChange={e => setNom(e.target.value)} placeholder="Nom de famille" />
                        </div>
                      </div>
                      <div>
                        <Label htmlFor="rep-type-doc">Type de document</Label>
                        <select
                          id="rep-type-doc"
                          value={typeDoc}
                          onChange={e => setTypeDoc(e.target.value as typeof typeDoc)}
                          className="block w-full mt-1 rounded-lg border border-border bg-background px-3 py-2 text-sm"
                        >
                          <option value="CARTE_IDENTITE">Carte nationale d'identité</option>
                          <option value="PASSEPORT">Passeport</option>
                          <option value="TITRE_SEJOUR">Titre de séjour</option>
                        </select>
                      </div>
                      <div>
                        <Label htmlFor="rep-piece" className="sr-only">Pièce d'identité</Label>
                        <input
                          id="rep-piece"
                          type="file"
                          accept="application/pdf,image/jpeg,image/png,image/webp"
                          onChange={async e => {
                            const selected = e.target.files?.[0] || null;
                            if (!selected) { setPieceFile(null); return; }
                            const validation = await verifierFichierDocument(selected);
                            if (validation.ok === false) {
                              setPieceFile(null);
                              toast.error(validation.message);
                              e.target.value = '';
                              return;
                            }
                            setPieceFile(selected);
                          }}
                          className="block w-full text-sm text-foreground file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-primary/10 file:text-primary hover:file:bg-primary/20 cursor-pointer"
                        />
                        {pieceFile && (
                          <p className="text-xs text-muted-foreground mt-1">
                            {pieceFile.name} ({(pieceFile.size / 1024).toFixed(0)} Ko)
                          </p>
                        )}
                      </div>
                      <BoutonY2K onClick={verifierPiece} disabled={!pieceFile || pieceLoading} className="gap-2">
                        {pieceLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                        Vérifier la pièce d'identité
                      </BoutonY2K>
                    </>
                  )}
                </section>

                {/* 2c. Justificatif de fonction */}
                <section className="rounded-xl border border-border bg-card p-4 space-y-3">
                  <p className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <FileText className="h-4 w-4 text-primary" /> Justificatif de fonction
                    {(justifOk || estDirigeant) && <CheckCircle2 className="h-4 w-4 text-jolene-cyan-700" />}
                  </p>
                  {estDirigeant ? (
                    <p className="text-sm text-muted-foreground">Vous correspondez au dirigeant déclaré par l'INSEE : aucun justificatif supplémentaire n'est requis.</p>
                  ) : justifOk ? (
                    <p className="text-sm text-muted-foreground">Votre nom, votre fonction et l'établissement ont été vérifiés sur le justificatif.</p>
                  ) : (
                    <>
                      {justifRecu && (
                        <p className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-foreground" role="status">
                          Justificatif reçu. Si l’analyse automatique n’a pas abouti, l’équipe Jolene l’examine. Vous pouvez en envoyer un autre.
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        Si vous êtes RH, chef de service ou délégataire, ajoutez un document officiel qui mentionne votre nom et l'établissement.
                      </p>
                      <div>
                        <Label htmlFor="justif-type">Type de justificatif</Label>
                        <select id="justif-type" value={justifType} onChange={e => setJustifType(e.target.value as typeof justifType)} className="block w-full mt-1 rounded-lg border border-border bg-background px-3 py-2 text-sm">
                          <option value="DELEGATION_SIGNATURE">Délégation de signature / pouvoir</option>
                          <option value="DECISION_NOMINATION">Décision de nomination</option>
                          <option value="ATTESTATION_EMPLOYEUR">Attestation employeur (revue manuelle)</option>
                          <option value="FICHE_POSTE">Fiche de poste (revue manuelle)</option>
                          <option value="CONTRAT_TRAVAIL">Contrat de travail (revue manuelle)</option>
                        </select>
                      </div>
                      <div>
                        <Label htmlFor="justif-file" className="sr-only">Justificatif de fonction</Label>
                        <input id="justif-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={async e => {
                          const selected = e.target.files?.[0] || null;
                          if (!selected) { setJustifFile(null); return; }
                          const validation = await verifierFichierDocument(selected);
                          if (validation.ok === false) {
                            setJustifFile(null);
                            toast.error(validation.message);
                            e.target.value = '';
                            return;
                          }
                          setJustifFile(selected);
                        }} className="block w-full text-sm text-foreground file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-primary/10 file:text-primary hover:file:bg-primary/20 cursor-pointer" />
                        {justifFile && <p className="text-xs text-muted-foreground mt-1">{justifFile.name} ({(justifFile.size / 1024).toFixed(0)} Ko)</p>}
                      </div>
                      {!identiteOk && <p className="text-xs text-amber-700">Vérifiez d'abord la pièce d'identité du représentant.</p>}
                      <BoutonY2K onClick={verifierJustificatif} disabled={!justifFile || !identiteOk || justifLoading} className="gap-2">
                        {justifLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                        Vérifier le justificatif
                      </BoutonY2K>
                    </>
                  )}
                </section>

                {/* 2d. E-mail de contact */}
                <section className="rounded-xl border border-border bg-card p-4 space-y-3">
                  <p className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Mail className="h-4 w-4 text-primary" /> E-mail de contact (optionnel)
                    {emailOk && <CheckCircle2 className="h-4 w-4 text-jolene-cyan-700" />}
                  </p>
                  {emailOk ? (
                    <p className="text-sm text-muted-foreground">
                      Confirmé — <strong>{etab?.email_contact}</strong>.
                    </p>
                  ) : (
                    <>
                      <p className="text-xs text-muted-foreground">
                        Confirmez l'adresse utilisée pour les notifications. L'e-mail seul ne remplace pas la preuve d'habilitation du représentant.
                      </p>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <div className="flex-1">
                          <Label htmlFor="email-input" className="sr-only">E-mail professionnel</Label>
                          <Input
                            id="email-input"
                            type="email"
                            placeholder="prenom.nom@etablissement.fr"
                            value={emailInput}
                            onChange={e => setEmailInput(e.target.value)}
                          />
                        </div>
                        <BoutonY2K variant="secondary" onClick={envoyerLienEmail} disabled={emailLoading} className="gap-2">
                          {emailLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                          Envoyer le lien
                        </BoutonY2K>
                      </div>
                    </>
                  )}
                </section>

                <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-start gap-3">
                  <AlertTriangle className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">
                      Si aucune de ces méthodes n'aboutit, un administrateur Jolene validera manuellement votre rattachement après examen de votre dossier.
                    </p>
                    {contactHorsBlocSiret && (
                      <button type="button" className="text-xs font-medium text-primary underline" onClick={() => setContactOuvert(true)}>
                        Une question sur votre dossier ? Contacter l’équipe Jolene
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <BoutonY2K size="sm" variant="secondary" onClick={() => setEtapeOuverte(2)}>
                Vérifier mon établissement
              </BoutonY2K>
            )}
          </div>
        </CardY2K>

        {/* ── Étape 3 : Paiement — SEPA en OPT-OUT (7c, décision §11.3) ───────
            Le mandat SEPA est une étape du chemin normal avec pitch, mais
            « passer cette étape » reste possible discrètement : l'étape n'est
            pas gatante. Le flux SEPA (SetupIntent Stripe) existe déjà dans
            Paramètres → Profil — on y renvoie, on ne le duplique pas. */}
        <CardY2K id="etape-3" noPadding className="overflow-hidden">
          <div className="p-5 space-y-3">
            <div className="flex items-center gap-3">
              <PuceEtape index={3} icone={<CreditCard className="h-5 w-5" />} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-foreground">3. Paiement des commissions</p>
                <p className="text-xs text-muted-foreground">
                  {etab?.mode_paiement_commission === 'SEPA_DEBIT' && etab?.stripe_sepa_payment_method_id
                    ? <>Prélèvement SEPA actif <Check className="inline-block h-3 w-3 align-text-bottom" aria-hidden="true" /></>
                    : 'Prélèvement SEPA recommandé — 2 minutes'}
                </p>
              </div>
              <EnTeteEtape index={3} etat={etatEtape(3)} />
            </div>

            {etab?.mode_paiement_commission === 'SEPA_DEBIT' && etab?.stripe_sepa_payment_method_id ? (
              <div className="rounded-xl border border-success/30 bg-success/5 p-3 flex items-start gap-3">
                <CheckCircle className="h-4 w-4 text-success shrink-0 mt-0.5" />
                <p className="text-xs text-foreground">
                  Votre mandat de prélèvement SEPA est actif : les factures éligibles sont
                  présentées au prélèvement après leur émission, lors du prochain traitement automatique.
                </p>
              </div>
            ) : sepaMasque ? (
              <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-start gap-3">
                <Clock className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                <p className="text-xs text-muted-foreground">
                  Étape passée. Vous pourrez activer le prélèvement SEPA à tout moment
                  depuis <button type="button" className="text-primary underline" onClick={() => navigate('/etablissement/parametres?tab=facturation')}>Paramètres → Facturation</button>.
                  Vos coordonnées bancaires seront demandées à la première facturation.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="rounded-xl border border-jolene-rose-200/60 bg-gradient-soft p-3">
                  <p className="text-xs font-semibold text-foreground mb-1">
                    Signez le mandat SEPA une fois — plus aucune action ensuite.
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Les factures éligibles sont présentées automatiquement au prélèvement
                    après leur émission. Une éventuelle option de paiement accéléré reste
                    propre à chaque mission et n'est jamais garantie par le seul mandat SEPA.
                  </p>
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                  <BoutonY2K size="sm" onClick={() => navigate('/etablissement/parametres?tab=facturation')}>
                    Activer le prélèvement SEPA (2 min)
                  </BoutonY2K>
                  {/* Opt-out discret — l'étape n'est pas gatante. */}
                  <button
                    type="button"
                    onClick={() => setSepaMasque(true)}
                    className="text-xs text-muted-foreground hover:text-foreground underline"
                  >
                    Passer cette étape
                  </button>
                </div>
              </div>
            )}

            {/* §2.2 prévisibilité salariée — la date de paie habituelle est
                affichée aux soignants sur les missions salariées (« Salaire
                versé vers le X par l'établissement »). */}
            <div className="rounded-xl border border-border bg-muted/10 p-3 space-y-2">
              <Label htmlFor="jour-paie" className="text-xs font-medium text-foreground">
                Jour de paie habituel de vos salariés (optionnel)
              </Label>
              <p className="text-[11px] text-muted-foreground">
                Affiché aux soignants sur vos missions salariées : « Salaire versé vers
                le {jourPaie || 'X'} du mois ». La prévisibilité fait candidater.
              </p>
              <div className="flex items-center gap-2">
                <Input
                  id="jour-paie"
                  inputMode="numeric"
                  className="w-24"
                  placeholder="ex. 28"
                  value={jourPaie}
                  onChange={(e) => setJourPaie(e.target.value.replace(/\D/g, '').slice(0, 2))}
                />
                <BoutonY2K
                  size="sm"
                  variant="secondary"
                  disabled={jourPaieSaving || !jourPaie || Number(jourPaie) < 1 || Number(jourPaie) > 31}
                  loading={jourPaieSaving}
                  onClick={async () => {
                    if (!user || !etablissementId) return;
                    setJourPaieSaving(true);
                    const { error } = await supabase
                      .from('etablissements')
                      .update({ jour_paie_habituel: Number(jourPaie) } as any)
                      .eq('id', etablissementId);
                    setJourPaieSaving(false);
                    if (error) toast.error('Enregistrement impossible — réessayez.');
                    else toast.success(`Jour de paie enregistré : le ${jourPaie} du mois`);
                  }}
                >
                  Enregistrer
                </BoutonY2K>
              </div>
            </div>
          </div>
        </CardY2K>
      </div>
      <ModalContacterJolene open={contactOuvert} onClose={() => setContactOuvert(false)} source="activation-etablissement" />
    </LayoutApp>
  );
}
