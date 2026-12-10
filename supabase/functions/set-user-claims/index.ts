import { createClient } from "npm:@supabase/supabase-js@2"
import { verifierAppelDeService } from "../_shared/appel-service.ts";
import { cleSecrete, estClePublique } from "../_shared/cles-supabase.ts";

function getCorsOrigin(req: Request): string {
  const origin = req.headers.get("origin") || "";
  if (
    origin === "https://jolene.app" ||
    origin === "https://app.jolene.app" ||
    origin === "https://www.jolene.app" ||
    origin === "http://localhost:5173" ||
    origin === "http://localhost:8080"
  ) {
    return origin;
  }
  return "https://jolene.app";
}

function corsHeaders(req: Request) {
  return {
    'Access-Control-Allow-Origin': getCorsOrigin(req),
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders(req) });
  }

  // Aucune preuve présentée : pas de Bearer, et dans `apikey` rien d'autre que
  // la clé publique que tout client y envoie.
  const apikeyPresentee = (req.headers.get("apikey") || "").trim();
  if (!req.headers.get("Authorization") && (!apikeyPresentee || estClePublique(apikeyPresentee))) {
    return new Response(JSON.stringify({ error: "Non autorisé" }), {
      status: 401,
      headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
    });
  }

  const serviceRoleKey = cleSecrete();
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;

  try {
    const { user_id, role, etablissement_id } = await req.json();

    if (!user_id || !role) {
      return new Response(JSON.stringify({ error: "user_id et role requis" }), {
        status: 400,
        headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
      });
    }

    // Appel de service uniquement : clé secrète du projet, par `apikey` ou en
    // Bearer, comparée en temps constant (_shared/appel-service.ts). Aucun
    // utilisateur ne peut s'attribuer un rôle ; le secret des crons n'ouvre rien.
    const isAuthorized = (await verifierAppelDeService(req)).ok;
    if (!isAuthorized) {
      return new Response(JSON.stringify({ error: "Interdit — accès service_role uniquement" }), {
        status: 403,
        headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
      });
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

    const appMetadata: Record<string, unknown> = { role };
    if (etablissement_id) appMetadata.etablissement_id = etablissement_id;

    const { error } = await supabaseAdmin.auth.admin.updateUserById(user_id, {
      app_metadata: appMetadata,
    });

    if (error) {
      return new Response(JSON.stringify({ error: "Erreur interne" }), {
        status: 500,
        headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: "Erreur interne" }), {
      status: 500,
      headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
    });
  }
});
