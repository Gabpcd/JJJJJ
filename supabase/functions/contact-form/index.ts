// Formulaire de contact public protege par Turnstile + quotas anti-spam.
// Deux formes de corps, meme circuit (captcha, quotas, e-mail au support) :
//  - message de contact : { nom, email, sujet, message } (page /contact, modale) ;
//  - demande de rappel d'un etablissement : { type: 'rappel_etablissement', etablissement, nom,
//    telephone et/ou email, ville, besoin, page, attribution } (pages publiques etablissements).
// Rien n'est stocke en base hormis les empreintes de quota (fn_verifier_rate_limit). Toute cle de
// quota (IP, e-mail, telephone), en base comme dans le quota memoire de l'instance, est une
// empreinte HMAC a cle serveur (../_shared/empreinte-quota.ts) : jamais l'identifiant en clair,
// jamais un condensat sans cle. Sans cle disponible, la demande est refusee.

import { createClient } from 'npm:@supabase/supabase-js@2.99.2';
import { jsonResponse, preflightResponse } from '../_shared/cors.ts';
import { getClientIp } from '../_shared/rate-limit.ts';
import { appliquerQuotaMemoire } from '../_shared/quota-memoire.ts';
import { verifyTurnstileToken } from '../_shared/verify-turnstile.ts';
import { cleSecrete } from '../_shared/cles-supabase.ts';
import { cleEmpreinte, empreinteQuota } from '../_shared/empreinte-quota.ts';
import {
  TYPE_RAPPEL_ETABLISSEMENT,
  cleQuotaRappel,
  corpsHtmlRappel,
  sujetRappel,
  validerDemandeRappel,
} from '../_shared/demande-rappel.ts';

/**
 * Fenêtre des quotas du contact et de l'IP, en base (fn_verifier_rate_limit) comme en mémoire : 22 h. La tâche
 * nettoyage-rate-limits purge ces lignes dès 22 h d'âge (migration 20261223090000), toutes les heures : une
 * empreinte vit au plus 23 h, sous les 24 h annoncées par la politique de confidentialité (§ 2.7,
 * DUREE_MAX_EMPREINTES_RAPPEL_HEURES). Les trois nombres sont liés par tests/node/purge-empreintes-contact.node.mjs.
 * L'appel de la RPC écrit la valeur en littéral (79200) : la garde statique des fenêtres de rate_limits ne lit que
 * des entiers littéraux ; le test vérifie qu'ils sont égaux à cette constante.
 */
const FENETRE_QUOTA_CONTACT_SECONDES = 22 * 3600;

const esc = (value: string) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');


Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return preflightResponse(req);
  if (req.method !== 'POST') return jsonResponse(req, { error: 'Méthode non autorisée' }, 405);

  try {
    const contentLength = Number(req.headers.get('content-length') || '0');
    if (Number.isFinite(contentLength) && contentLength > 16_384) {
      return jsonResponse(req, { error: 'Message trop volumineux' }, 413);
    }

    const cle = await cleEmpreinte();
    if (!cle) {
      // Aucune donnee personnelle dans ce journal : ni IP, ni contact.
      console.error("[contact-form] cle d'empreinte de quota indisponible : demande refusee");
      return jsonResponse(req, { error: 'Service temporairement indisponible.' }, 503);
    }
    const ip = getClientIp(req);
    const ipEmpreinte = ip === 'unknown' ? null : await empreinteQuota(cle, 'ip', ip);
    if (ipEmpreinte && appliquerQuotaMemoire('contact-form', ipEmpreinte, { max: 3, fenetreMs: 60 * 60_000 })) {
      return jsonResponse(req, { error: 'Trop de messages. Réessayez plus tard.' }, 429);
    }

    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || Array.isArray(body)) return jsonResponse(req, { error: 'Corps JSON invalide' }, 400);

    // Honeypot : reponse neutre, mais sans appel fournisseur payant.
    if (body.hp) return jsonResponse(req, { success: true });

    const captcha = await verifyTurnstileToken(
      typeof body.turnstileToken === 'string' ? body.turnstileToken : null,
      ip,
      req.headers.get('origin'),
    );
    if (!captcha.success) return jsonResponse(req, { error: captcha.error }, 403);

    // Message a envoyer : cle de quota (email, ou telephone pour un rappel), objet, corps, reponse.
    let envoi: { cleQuota: string; subject: string; html: string; replyTo: string | null; quotaAtteint: string };
    if (body.type === TYPE_RAPPEL_ETABLISSEMENT) {
      const resultat = validerDemandeRappel(body);
      if (!resultat.ok) return jsonResponse(req, { error: resultat.erreur, champs: resultat.erreurs }, 400);
      const demande = resultat.demande;
      envoi = {
        cleQuota: cleQuotaRappel(demande),
        subject: sujetRappel(demande),
        html: corpsHtmlRappel(demande, esc),
        replyTo: demande.email || null,
        quotaAtteint: demande.email ? 'Trop de demandes pour cette adresse. Réessayez plus tard.' : 'Trop de demandes pour ce numéro. Réessayez plus tard.',
      };
    } else {
      const nom = String(body.nom || '').trim().slice(0, 120);
      const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
      const sujet = String(body.sujet || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 160)
        || 'Message via le formulaire de contact';
      const message = String(body.message || '').trim().slice(0, 4000);

      if (nom.length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || message.length < 5) {
        return jsonResponse(req, { error: 'Nom, e-mail valide et message requis.' }, 400);
      }
      envoi = {
        cleQuota: email,
        subject: `[Contact] ${sujet}`,
        html: `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:#1E293B">
          <p><strong>De :</strong> ${esc(nom)} &lt;${esc(email)}&gt;</p>
          <p><strong>Sujet :</strong> ${esc(sujet)}</p>
          <hr style="border:none;border-top:1px solid #eee"/>
          <p style="white-space:pre-wrap">${esc(message)}</p>
        </div>`,
        replyTo: email,
        quotaAtteint: 'Trop de demandes pour cette adresse. Réessayez plus tard.',
      };
    }

    const contactEmpreinte = await empreinteQuota(cle, 'contact', envoi.cleQuota);
    if (appliquerQuotaMemoire('contact-form-email', contactEmpreinte, { max: 3, fenetreMs: FENETRE_QUOTA_CONTACT_SECONDES * 1000 })) {
      return jsonResponse(req, { error: envoi.quotaAtteint }, 429);
    }

    // Le quota memoire absorbe les rafales. Le quota PostgreSQL reste fiable
    // entre plusieurs instances Edge ; il ne recoit que des empreintes a cle.
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceRoleKey = cleSecrete();
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse(req, { error: 'Service indisponible.' }, 503);
    }
    const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
    const checks = [admin.rpc('fn_verifier_rate_limit', {
      p_cle: contactEmpreinte,
      p_action: 'edge_contact_email',
      p_max_tentatives: 3,
      p_fenetre_secondes: 79200,
    })];
    if (ipEmpreinte) {
      checks.push(admin.rpc('fn_verifier_rate_limit', {
        p_cle: ipEmpreinte,
        p_action: 'edge_contact_ip',
        p_max_tentatives: 10,
        p_fenetre_secondes: 79200,
      }));
    }
    const rateChecks = await Promise.all(checks);
    if (rateChecks.some(({ error }) => error)) {
      console.error('[contact-form] quota distribue indisponible');
      return jsonResponse(req, { error: 'Service temporairement indisponible.' }, 503);
    }
    if (rateChecks.some(({ data }) => data !== true)) {
      return jsonResponse(req, { error: 'Trop de demandes. Réessayez plus tard.' }, 429);
    }

    const resendKey = Deno.env.get('RESEND_API_KEY');
    if (!resendKey) return jsonResponse(req, { error: 'Service e-mail indisponible.' }, 503);

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Formulaire Jolene <bonjour@jolene.app>',
        to: ['support@jolene.app'],
        ...(envoi.replyTo ? { reply_to: envoi.replyTo } : {}),
        subject: envoi.subject,
        html: envoi.html,
      }),
    });
    if (!response.ok) {
      console.error('[contact-form] Resend HTTP', response.status);
      return jsonResponse(req, { error: 'Envoi impossible, réessayez plus tard.' }, 502);
    }
    return jsonResponse(req, { success: true });
  } catch (error) {
    console.error('[contact-form] erreur', error);
    return jsonResponse(req, { error: 'Erreur interne' }, 500);
  }
});
