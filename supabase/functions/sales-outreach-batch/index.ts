// Envoi EN MASSE du template de prospection (Resend) — étabs ou soignants.
// Cible : prospects avec email renseigné ET jamais emailés (email_envoye_le NULL).
// Garde anti-doublon : email_envoye_le posé après chaque envoi réussi.
// Rythme : 1 envoi / 600 ms (limite Resend), max 100 par exécution — relancer
// le bouton pour la tranche suivante. Réservé ADMIN_PLATEFORME.

import { createClient } from "npm:@supabase/supabase-js@2.99.2";
import { verifyAdminOrServiceRole } from "../_shared/appel-service.ts";
import { corsHeaders } from "../_shared/cors.ts";
import { cleSecrete } from "../_shared/cles-supabase.ts";

/** Enrobe le corps texte dans un email HTML chaleureux : bandeau marque dégradé,
 *  liens https cliquables soulignés, footer légal/STOP. Inline-CSS only. */
function emailHtmlProspection(corps: string): string {
  const esc = String(corps).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const lie = esc.replace(/(https?:\/\/[^\s<]+)/g,
    '<a href="$1" style="color:#E84393;font-weight:600;text-decoration:underline">$1</a>');
  const body = lie.replace(/\n/g, "<br/>");
  return `<div style="margin:0;padding:24px 12px;background:#f5f3f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #efe9f5">
    <div style="background:#FF6BBE;background:linear-gradient(135deg,#FF6BBE 0%,#A66BFF 60%,#6BC5FF 100%);padding:22px 28px">
      <span style="color:#ffffff;font-size:24px;font-weight:800;letter-spacing:-.5px">Jolene</span>
      <span style="color:rgba(255,255,255,.88);font-size:13px;margin-left:8px">soignants vérifiés, sur demande</span>
    </div>
    <div style="padding:26px 28px;color:#1E293B;font-size:15px;line-height:1.65">${body}</div>
    <div style="padding:16px 28px;border-top:1px solid #f0ecf6;color:#9aa0ad;font-size:11px;line-height:1.5">
      Jolene SASU · <a href="https://jolene.app" style="color:#9aa0ad;text-decoration:underline">jolene.app</a><br/>
      Pour ne plus recevoir nos messages, répondez simplement « STOP » à cet email.
    </div>
  </div>
</div>`;
}

function remplir(tpl: string, p: Record<string, unknown>): string {
  return tpl
    .replace(/\{\{\s*nom\s*\}\}/gi, String(p.nom ?? ""))
    .replace(/\{\{\s*prenom\s*\}\}/gi, String(p.prenom ?? ""))
    .replace(/\{\{\s*ville\s*\}\}/gi, String(p.ville ?? ""))
    .replace(/\{\{\s*departement\s*\}\}/gi, String(p.departement ?? ""))
    .replace(/\{\{\s*profession\s*\}\}/gi, String(p.profession ?? ""))
    .replace(/\{\{\s*enseigne\s*\}\}/gi, String(p.enseigne ?? p.nom ?? ""))
    .replace(/\{\{\s*type\s*\}\}/gi, String(p.type_jolene ?? ""));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders(req) });
  try {
    const auth = await verifyAdminOrServiceRole(req);
    if (!auth.ok) {
      return new Response(JSON.stringify({ error: auth.error }), { status: auth.status, headers: corsHeaders(req) });
    }
    const url = Deno.env.get("SUPABASE_URL")!;
    const admin = createClient(url, cleSecrete(), { auth: { persistSession: false } });

    // Garde-fou serveur : l'interface ne peut pas être la seule barrière avant
    // un appel externe à Resend. Toute erreur de lecture échoue fermée.
    const { data: gardeFou, error: gardeFouError } = await admin
      .from("growth_config")
      .select("valeur")
      .eq("cle", "automatisations_marketing_actives")
      .maybeSingle();
    if (gardeFouError) {
      return new Response(JSON.stringify({ error: gardeFouError.message, envoyes: 0 }), { status: 500, headers: corsHeaders(req) });
    }
    if (gardeFou?.valeur !== "true") {
      return new Response(JSON.stringify({
        error: "Envois groupés désactivés avant le lancement.",
        reason: "PRELANCEMENT_AUTOMATISATIONS_MARKETING_DESACTIVEES",
        envoyes: 0,
      }), { status: 409, headers: corsHeaders(req) });
    }

    const { cible, sujet, corps, departement, limite } = await req.json().catch(() => ({}));
    if (!["ETABLISSEMENT", "SOIGNANT"].includes(cible)) {
      return new Response(JSON.stringify({ error: "cible invalide (ETABLISSEMENT|SOIGNANT)" }), { status: 400, headers: corsHeaders(req) });
    }
    if (!sujet?.trim() || !corps?.trim()) {
      return new Response(JSON.stringify({ error: "Sujet et message requis." }), { status: 400, headers: corsHeaders(req) });
    }
    const RESEND = Deno.env.get("RESEND_API_KEY");
    if (!RESEND) return new Response(JSON.stringify({ error: "RESEND_API_KEY non configurée." }), { status: 500, headers: corsHeaders(req) });

    const table = cible === "ETABLISSEMENT" ? "prospects_etablissements" : "prospects_soignants";
    const pk = cible === "ETABLISSEMENT" ? "finess" : "cle";
    const max = Math.min(Number(limite) || 100, 100);

    let q = admin.from(table).select("*")
      .not("email", "is", null).neq("email", "")
      .is("email_envoye_le", null)
      .limit(max);
    // Verrou (docs/AGENTS_CROISSANCE.md §4 ter) : une adresse d'établissement dont l'origine est
    // enregistrée (aujourd'hui : annuaire public) ne part jamais par cet envoi groupé. Son
    // message doit dire d'où vient l'adresse (private.fn_growth_mention_opposition) et le corps
    // unique d'un lot ne le peut pas : ces adresses passent par les brouillons relus un par un.
    if (cible === "ETABLISSEMENT") q = q.is("email_provenance", null);
    if (departement) q = q.eq("departement", String(departement).toUpperCase());
    const { data: prospects, error: qErr } = await q;
    if (qErr) return new Response(JSON.stringify({ error: qErr.message }), { status: 500, headers: corsHeaders(req) });
    if (!prospects?.length) {
      return new Response(JSON.stringify({ success: true, envoyes: 0, echecs: 0, message: "Aucun prospect avec email non encore contacté." }), { headers: corsHeaders(req) });
    }

    let envoyes = 0; let echecs = 0; let ignoresStop = 0;
    for (const p of prospects as any[]) {
      const dest = String(p.email).trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(dest)) { echecs++; continue; }
      const { data: contactInterdit, error: stopError } = await admin.rpc("fn_sales_outreach_est_interdit", {
        p_contact_id: null,
        p_cible: cible,
        p_prospect_id: String(p[pk] || ""),
        p_email: dest,
        p_telephone: p.telephone || null,
      });
      if (stopError) {
        return new Response(JSON.stringify({ error: stopError.message, reason: "VERIFICATION_STOP_IMPOSSIBLE", envoyes, echecs }), {
          status: 500,
          headers: corsHeaders(req),
        });
      }
      if (contactInterdit) {
        ignoresStop++;
        continue;
      }
      const sujetFinal = remplir(String(sujet), p).slice(0, 150);
      const corpsFinal = remplir(String(corps), p);
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${RESEND}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "Gabrielle de Jolene <bonjour@jolene.app>",
          to: [dest],
          reply_to: "gabrielle@jolene.app",
          subject: sujetFinal,
          html: emailHtmlProspection(corpsFinal),
        }),
      });
      if (r.ok) {
        envoyes++;
        await admin.from(table).update({ email_envoye_le: new Date().toISOString() }).eq(pk, p[pk]);
        let crmContactId: string | null = null;
        if (cible === "ETABLISSEMENT") {
          const { data: contact } = await admin.from("sales_contacts").upsert({
            type: "ETABLISSEMENT", nom: p.nom, ville: p.ville,
            telephone: p.telephone, email: dest, finess: p.finess,
            departement: p.departement, type_etab: p.type_jolene,
            statut: "CONTACTE", notes: `Sourcé automatiquement : email template envoyé en masse · FINESS ${p.finess}`,
          } as any, { onConflict: "finess", ignoreDuplicates: false }).select("id").single();
          crmContactId = (contact as any)?.id || null;
        } else {
          const { data: contact } = await admin.from("sales_contacts").insert({
            type: "SOIGNANT", nom: `${p.prenom || ""} ${p.nom || ""}`.trim() || dest, ville: p.ville,
            telephone: p.telephone, email: dest, profession: p.profession, departement: p.departement,
            statut: "CONTACTE", notes: `Sourcé automatiquement : email template envoyé en masse`,
          } as any).select("id").single();
          crmContactId = (contact as any)?.id || null;
        }
        if (crmContactId) {
          const { error: crmError } = await admin.rpc("fn_crm_enregistrer_email_envoye", {
            p_contact_id: crmContactId,
            p_automatisee: true,
            p_details: `Email de prospection groupé envoyé à ${dest}`,
          });
          if (crmError) console.error("CRM journalisation batch:", crmError.message);
        }
      } else {
        echecs++;
      }
      await new Promise((res) => setTimeout(res, 600));
    }

    let qRestants = admin.from(table)
      .select(pk, { count: "exact", head: true })
      .not("email", "is", null).neq("email", "").is("email_envoye_le", null);
    // Même verrou que la lecture des destinataires : les adresses à provenance ne sont pas « restantes ».
    if (cible === "ETABLISSEMENT") qRestants = qRestants.is("email_provenance", null);
    const { count: restants } = await qRestants;

    return new Response(JSON.stringify({
      success: true,
      envoyes,
      echecs,
      ignores_stop: ignoresStop,
      reason: ignoresStop > 0 ? "CONTACT_INTERDIT_STOP" : null,
      restants: restants ?? 0,
    }), { headers: corsHeaders(req) });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error)?.message || "Erreur interne" }), { status: 500, headers: corsHeaders(req) });
  }
});
