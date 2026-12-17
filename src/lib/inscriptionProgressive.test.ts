import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  creerCompteRapide,
  donneesFormulaire,
  enregistrerParcours,
  finaliserProfil,
  restaurerFormulaire,
} from "./inscriptionProgressive";
import { memoriserSaisie, reprendreSaisie } from "./saisieInscriptionEnCours";

const m = vi.hoisted(() => ({
  signUp: vi.fn(),
  signIn: vi.fn(),
  rpc: vi.fn(),
  invoke: vi.fn(),
  getSession: vi.fn(),
  refresh: vi.fn(),
  signOut: vi.fn(),
  native: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: m.native } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: m.rpc,
    functions: { invoke: m.invoke },
    auth: {
      signUp: m.signUp,
      signInWithPassword: m.signIn,
      getSession: m.getSession,
      refreshSession: m.refresh,
      signOut: m.signOut,
    },
  },
}));
vi.mock("@/hooks/useRole", () => ({ reinitialiserCacheRole: vi.fn() }));
const attribution = vi.hoisted(() => ({
  pourMetadonnees: vi.fn(),
  inscription: vi.fn(),
}));
vi.mock("@/lib/attribution", () => ({
  getAttribution: () => ({}),
  attributionPourMetadonnees: attribution.pourMetadonnees,
  attributionInscription: attribution.inscription,
}));
const input = {
  type: "SOIGNANT" as const,
  email: "  TEST@example.org ",
  password: "secretvalide",
  profession: "IDE",
  nom: "",
  cgu: true,
  cgv: false,
};
beforeEach(() => {
  vi.resetAllMocks();
  m.native.mockReturnValue(false);
  m.rpc.mockResolvedValue({ data: {}, error: null });
  m.getSession.mockResolvedValue({ data: { session: null } });
  m.refresh.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllGlobals());
describe("inscription progressive", () => {
  it.each(["SOIGNANT", "ETABLISSEMENT"] as const)(
    "%s revient à l’origine web courante pour confirmer son email",
    async (type) => {
      const origin = "https://recette-jolene.example.invalid";
      vi.stubGlobal("window", { location: { origin } });
      m.signUp.mockResolvedValue({ data: { session: null, user: { identities: [{}] } }, error: null });
      expect(await creerCompteRapide({ ...input, type })).toBe("confirmation");
      expect(m.signUp).toHaveBeenCalledWith(expect.objectContaining({
        options: expect.objectContaining({ emailRedirectTo: `${origin}/inscription/confirmer` }),
      }));
      expect(m.rpc).not.toHaveBeenCalled();
    },
  );
  it.each(["SOIGNANT", "ETABLISSEMENT"] as const)(
    "%s conserve l’Universal Link public dans la coquille native",
    async (type) => {
      vi.stubGlobal("window", { location: { origin: "https://localhost" } });
      m.native.mockReturnValue(true);
      m.signUp.mockResolvedValue({ data: { session: null, user: { identities: [{}] } }, error: null });
      expect(await creerCompteRapide({ ...input, type })).toBe("confirmation");
      expect(m.signUp).toHaveBeenCalledWith(expect.objectContaining({
        options: expect.objectContaining({ emailRedirectTo: "https://jolene.app/inscription/confirmer" }),
      }));
      expect(m.rpc).not.toHaveBeenCalled();
    },
  );
  it("attend la confirmation email avant de créer le brouillon", async () => {
    m.signUp.mockResolvedValue({
      data: { session: null, user: { identities: [{}] } },
      error: null,
    });
    expect(await creerCompteRapide(input)).toBe("confirmation");
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "test@example.org",
        options: expect.objectContaining({
          data: {
            inscription_progressive: expect.objectContaining({
              type: "SOIGNANT",
            }),
          },
        }),
      }),
    );
  });
  it("reprend un compte confirmé sans le recréer", async () => {
    m.signIn.mockResolvedValue({
      data: { session: { user: { id: "owner" } } },
      error: null,
    });
    expect(await creerCompteRapide(input, true)).toBe("cree");
    expect(m.signUp).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledWith(
      "fn_demarrer_inscription",
      expect.objectContaining({
        p_type_compte: "SOIGNANT",
        p_profession: "IDE",
      }),
    );
  });
  it("ne donne pas un espace au faux utilisateur anti-énumération", async () => {
    m.signUp.mockResolvedValue({
      data: { session: null, user: { id: "fake", identities: [] } },
      error: null,
    });
    m.signIn.mockResolvedValue({
      data: { session: null },
      error: new Error("Invalid login credentials"),
    });
    await expect(creerCompteRapide(input)).rejects.toMatchObject({ code: "SIGN_IN_REQUIRED" });
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.signIn).not.toHaveBeenCalled();
  });
  it("ne restaure ni secrets ni valeurs de type incorrect", () => {
    expect(
      restaurerFormulaire(
        {
          prenom: "",
          motDePasse: "",
          email: "",
          typesContrat: [] as string[],
          rayon: 30,
          estSalarieEtablissement: null,
        },
        {
          prenom: "Camille",
          motDePasse: "secret",
          email: "autre@test.fr",
          typesContrat: ["CDD"],
          rayon: "dangereux",
          estSalarieEtablissement: false,
          role: "ADMIN",
        },
      ),
    ).toEqual({
      prenom: "Camille",
      motDePasse: "",
      email: "",
      typesContrat: ["CDD"],
      rayon: 30,
      estSalarieEtablissement: false,
    });
    expect(
      donneesFormulaire({
        prenom: "Camille",
        motDePasse: "secret",
        confirmMdp: "secret",
        email: "a@b.fr",
        lat: 1,
        lng: 1,
        turnstileToken: "token",
      }),
    ).toEqual({ prenom: "Camille" });
  });
  it("un brouillon de mission enregistré par l’onglet ne valide pas une saisie dépassée (revue B8 n°3 #1137, n1)", async () => {
    const compte = { user_id: "u1", type_compte: "SOIGNANT" as const };
    const ouverture = { prenom: "", nom: "Recette" };
    reprendreSaisie({ ...compte, donnees: ouverture });
    memoriserSaisie({ ...compte, donnees: ouverture }, { prenom: "Camille", nom: "Recette" });
    // Ailleurs, le nom a été corrigé : la RPC fusionne et renvoie la ligne entière.
    const ligne = { ...compte, modifie_le: "", donnees: { prenom: "", nom: "Recette-Martin", missionChoisie: "m-42" } };
    m.rpc.mockResolvedValue({ data: ligne, error: null });
    await enregistrerParcours({ missionChoisie: "m-42" });
    expect(reprendreSaisie(ligne)).toEqual({ donnees: ligne.donnees, depuisOnglet: false });
  });

  it("enregistre la saisie et conserve la session lors d’un refus métier", async () => {
    m.getSession.mockResolvedValue({ data: { session: { access_token: "token", user: { email: "test@example.org" } } } });
    m.invoke.mockResolvedValue({
      data: {
        ok: false,
        code: "RPPS_TRAITS_MISMATCH",
        message: "Identité différente",
      },
      error: null,
    });
    await expect(
      finaliserProfil("SOIGNANT", {
        prenom: "Camille",
        profession: "IDE",
        motDePasse: "secret",
      }),
    ).rejects.toMatchObject({ code: "RPPS_TRAITS_MISMATCH" });
    expect(m.rpc).toHaveBeenCalledWith("fn_enregistrer_parcours_inscription", {
      p_donnees: { prenom: "Camille", profession: "IDE" },
    });
    expect(m.signUp).not.toHaveBeenCalled();
    expect(m.signOut).not.toHaveBeenCalled();
    expect(m.refresh).not.toHaveBeenCalled();
  });
  it("réessaie seulement le brouillon après création Auth, sans réutiliser le captcha", async () => {
    m.getSession.mockResolvedValue({ data: { session: { user: { email: "test@example.org" } } } });
    expect(await creerCompteRapide({ ...input, captchaToken: "new-token" })).toBe("cree");
    expect(m.signUp).not.toHaveBeenCalled();
    expect(m.signIn).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledWith("fn_demarrer_inscription", expect.anything());
  });
  it("joint l’attribution d’arrivée au compte créé, pour un lien de confirmation ouvert ailleurs", async () => {
    attribution.pourMetadonnees.mockReturnValue({ utm_source: "prospection", utm_medium: "email" });
    m.signUp.mockResolvedValue({ data: { session: null, user: { identities: [{}] } }, error: null });
    expect(await creerCompteRapide({ ...input, type: "ETABLISSEMENT" })).toBe("confirmation");
    expect(m.signUp.mock.calls[0][0].options.data).toEqual({
      inscription_progressive: expect.objectContaining({ type: "ETABLISSEMENT" }),
      attribution: { utm_source: "prospection", utm_medium: "email" },
    });
  });
  it("envoie au profil l’attribution reprise des métadonnées du compte", async () => {
    const user_metadata = { attribution: { utm_source: "prospection" } };
    attribution.inscription.mockReturnValue({ utm_source: "prospection" });
    m.getSession.mockResolvedValue({ data: { session: { access_token: "token", user: { email: "test@example.org", user_metadata } } } });
    m.invoke.mockResolvedValue({ data: { ok: false, code: "X", message: "refus" }, error: null });
    await expect(finaliserProfil("ETABLISSEMENT", { nom: "Résidence", siret: "1", type: "EHPAD", ville: "Lyon" })).rejects.toBeTruthy();
    expect(attribution.inscription).toHaveBeenCalledWith(user_metadata);
    expect(m.invoke.mock.calls[0][1].body.attribution).toEqual({ utm_source: "prospection" });
  });
  it("ne prétend pas finaliser sans session", async () => {
    m.getSession.mockResolvedValue({ data: { session: null } });
    await expect(
      finaliserProfil("ETABLISSEMENT", { nom: "Résidence" }),
    ).rejects.toThrow("Reconnectez-vous");
    expect(m.invoke).not.toHaveBeenCalled();
  });
});
