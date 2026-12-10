import XCTest
@testable import JoleneCore

// Audit de session de `SessionStore` (décision 5 du lot 1, comme `AuthContext.tsx`) : `CONNEXION` et activité à la
// connexion explicite, `DECONNEXION` avant la révocation, en parallèle de la désactivation du token push (D3 de
// `DECISIONS_LOT3.md`). Constat d'origine (10/12/2026) : le port `AuditPort` et sa gateway existaient et étaient
// testés depuis T1, mais aucun code de production ne les appelait — 2.0.0 n'a journalisé ni connexion ni
// déconnexion. Ces tests portent donc sur le store, là où l'appel manquait.
// Un journal synchrone unique (`JournalPush`) reçoit l'auth, l'audit et le push : l'ordre se lit dans une liste.

/// Réglages de l'audit espion, modifiables en cours de test.
actor ReglagesAuditSession {
    private(set) var barriereConnexion: Gate?
    private(set) var barriereDeconnexion: Gate?
    private(set) var lenteurDeconnexion: UInt64 = 0
    private(set) var erreur: JoleneError?
    private(set) var resultat: AuditResultat = .enregistre

    func regler(barriereConnexion: Gate?) { self.barriereConnexion = barriereConnexion }
    func regler(barriereDeconnexion: Gate?) { self.barriereDeconnexion = barriereDeconnexion }
    func ralentirDeconnexion(secondes: Double) { lenteurDeconnexion = UInt64(secondes * 1_000_000_000) }
    func echouer(_ erreur: JoleneError?) { self.erreur = erreur }
    func repondre(_ resultat: AuditResultat) { self.resultat = resultat }
}

/// `AuditPort` espion : `audit.connexion`, `audit.deconnexion`, `audit.activite` notés à l'appel (avant toute
/// barrière), puis barrière, lenteur ou échec selon les réglages.
struct AuditSessionEspion: AuditPort {
    let journal: JournalPush
    let reglages = ReglagesAuditSession()

    func connexion() async throws -> AuditResultat {
        journal.noter("audit.connexion")
        if let barriere = await reglages.barriereConnexion { await barriere.wait() }
        return try await issue()
    }

    func deconnexion() async throws -> AuditResultat {
        journal.noter("audit.deconnexion")
        if let barriere = await reglages.barriereDeconnexion { await barriere.wait() }
        let lenteur = await reglages.lenteurDeconnexion
        if lenteur > 0 { try await Task.sleep(nanoseconds: lenteur) }
        return try await issue()
    }

    func activite() async throws -> AuditResultat {
        journal.noter("audit.activite")
        return try await issue()
    }

    func ecrire(action: AuditAction, typeRessource: String, idRessource: String, details: [String: String],
                context: MissionReadContext) async throws -> AuditResultat {
        journal.noter("audit.ecrire:\(action.rawValue)")
        return try await issue()
    }

    private func issue() async throws -> AuditResultat {
        if let erreur = await reglages.erreur { throw erreur }
        return await reglages.resultat
    }
}

/// Auth de test : session restaurée et issue de la connexion indépendantes ; `auth.signIn` et `auth.signOut` notés.
/// Ni l'adresse ni le mot de passe ne sont notés.
private struct AuthAudit: AuthPort {
    var restored: AuthenticatedUser?
    var connexion: Result<AuthenticatedUser, Error>
    let journal: JournalPush
    var events: AuthEventEmitter?

    func restoreSession() async throws -> AuthenticatedUser? { restored }
    func signIn(email: String, password: String) async throws -> AuthenticatedUser {
        journal.noter("auth.signIn")
        return try connexion.get()
    }
    func signOut() async throws { journal.noter("auth.signOut") }
    func authEvents() -> AsyncStream<AuthEvent> { events?.stream() ?? AsyncStream { $0.finish() } }
}

/// Purge locale de la suppression de compte (lot 1, T8), notée `auth.signOutLocally`.
private struct AuthAuditLocal: AuthPort, LocalSignOutPort {
    let base: AuthAudit
    func restoreSession() async throws -> AuthenticatedUser? { try await base.restoreSession() }
    func signIn(email: String, password: String) async throws -> AuthenticatedUser {
        try await base.signIn(email: email, password: password)
    }
    func signOut() async throws { try await base.signOut() }
    func authEvents() -> AsyncStream<AuthEvent> { base.authEvents() }
    func signOutLocally() async { base.journal.noter("auth.signOutLocally") }
}

/// Rôle soignant dont le PREMIER appel seul attend la barrière (noté `role.1`, `role.2`…) : une première connexion
/// reste en résolution pendant qu'une seconde aboutit.
private struct RolePremierAppelRetenu: RolePort {
    private actor Rang {
        private var valeur = 0
        func suivant() -> Int { valeur += 1; return valeur }
    }

    let barriere: Gate
    let journal: JournalPush
    private let rang = Rang()

    func currentRole() async throws -> RoleResult {
        let numero = await rang.suivant()
        journal.noter("role.\(numero)")
        if numero == 1 { await barriere.wait() }
        return RoleResult(role: UserRole.soignant.rawValue)
    }
}

/// Monde de test : contrôleur, audit espion et, au besoin, coordinateur push, reliés au même journal.
private struct MondeAudit {
    static let soignant = AuthenticatedUser(id: "u-audit", email: "u-audit@example.invalid",
                                            emailConfirmedAt: Date(timeIntervalSince1970: 1_700_000_000),
                                            appMetadataRole: "SOIGNANT")
    static let membre = AuthenticatedUser(id: "m-audit", email: "m-audit@example.invalid",
                                          emailConfirmedAt: Date(timeIntervalSince1970: 1_700_000_000),
                                          appMetadataRole: "ADMIN_ETABLISSEMENT")

    let journal: JournalPush
    let audit: AuditSessionEspion
    let events: AuthEventEmitter
    let controller: SessionController
    let store: SessionStore
    let pushGateway: SpyPushGateway?

    /// - Parameters:
    ///   - restaure: session rendue par la restauration (nil : aucune session au lancement).
    ///   - connexion: issue de `auth.signIn`.
    ///   - missions: `NeutralMissions()` → espace bloqué (profil incomplet) ; `MissionsHorsLigne()` → profil illisible.
    ///   - etablissement: rôle et périmètre établissement servis, espace ouvert.
    ///   - push: coordinateur push avec un token mémorisé (désactivation à la déconnexion).
    ///   - premierRoleRetenu: la première lecture du rôle attend cette barrière, les suivantes répondent aussitôt.
    @MainActor
    init(restaure: AuthenticatedUser? = nil, connexion: Result<AuthenticatedUser, Error> = .success(MondeAudit.soignant),
         missions: MissionsPort = PushMissions(), etablissement: Bool = false, push: Bool = false,
         premierRoleRetenu: Gate? = nil,
         suppressionLocale: Bool = false, delaiDesactivation: TimeInterval = PushCoordinator.delaiDesactivation,
         delaiAuditDeconnexion: TimeInterval = SessionStore.delaiAuditDeconnexion) {
        let journal = JournalPush()
        let events = AuthEventEmitter()
        self.journal = journal
        self.events = events
        let audit = AuditSessionEspion(journal: journal)
        self.audit = audit
        let auth = AuthAudit(restored: restaure, connexion: connexion, journal: journal, events: events)
        let role: RolePort
        if let premierRoleRetenu {
            role = RolePremierAppelRetenu(barriere: premierRoleRetenu, journal: journal)
        } else if etablissement {
            role = ScriptedRole(script: RoleScript([.success(RoleResult(role: "ADMIN_ETABLISSEMENT", etablissementId: "etab-1"))]),
                                log: CallLog())
        } else {
            role = NeutralRole()
        }
        var gateways = Gateways(auth: suppressionLocale ? AuthAuditLocal(base: auth) : auth, role: role, missions: missions)
        gateways.audit = audit
        if etablissement { gateways.etablissement.session = FakeEtabSession(etablissementId: "etab-1", log: CallLog()) }
        var pushGateway: SpyPushGateway?
        if push {
            let gateway = SpyPushGateway(journal: journal)
            gateways.push = gateway
            pushGateway = gateway
        }
        self.pushGateway = pushGateway
        let controller = SessionController(gateways: gateways, espaceEtablissement: etablissement ? .ouvert : .ferme)
        self.controller = controller
        var coordinator: PushCoordinator?
        if push {
            let memoire = JournalPushTokenStore(journal: journal,
                                                initial: TokenPushMemorise(token: MondeAudit.token, userId: MondeAudit.soignant.id))
            coordinator = PushCoordinator(controller: controller, permission: FakePushPermission(.refusee),
                                          registrar: FakePushRegistrar(journal: journal), memoire: memoire,
                                          delaiDesactivation: delaiDesactivation)
        }
        store = SessionStore(controller: controller, push: coordinator, delaiAuditDeconnexion: delaiAuditDeconnexion)
    }

    static let token = JetonsTest.hex(JetonsTest.a)

    /// Entrées de l'audit seul, dans l'ordre.
    var audits: [String] { journal.entrees(prefixe: "audit.") }

    @MainActor
    func connecter() async {
        await store.signIn(email: "u-audit@example.invalid", password: "fictif")
    }
}

@MainActor
final class SessionStoreAuditTests: XCTestCase {

    // MARK: - Connexion explicite

    func testConnexionExpliciteJournaliseLaConnexionPuisLActivite() async throws {
        let monde = MondeAudit()
        await monde.connecter()
        XCTAssertTrue(monde.store.state.isReady, "obtenu \(monde.store.state)")
        await monde.store.auditEnCours?.value
        XCTAssertEqual(monde.journal.entrees, ["auth.signIn", "audit.connexion", "audit.activite"],
                       "une connexion par mot de passe : CONNEXION puis activité, une fois chacune, après l'auth")
    }

    func testRestaurationEtRevalidationNeJournalisentRien() async throws {
        // Comme le web : seule la connexion par mot de passe est journalisée, jamais une session restaurée.
        let monde = MondeAudit(restaure: MondeAudit.soignant)
        await monde.store.start()
        XCTAssertTrue(monde.store.state.isReady)
        await monde.store.start() // reprise après 30 minutes
        await monde.store.ouvrirIdentiteInscription() // identité relue hors de `signIn`
        XCTAssertNil(monde.store.auditEnCours, "aucun audit lancé hors d'une connexion explicite")
        XCTAssertEqual(monde.audits, [])
    }

    func testConnexionRefuseeNeJournaliseRien() async throws {
        let monde = MondeAudit(connexion: .failure(JoleneError(.invalidCredentials, "refusé")))
        await monde.connecter()
        XCTAssertEqual(monde.store.state, .signedOut(message: SessionController.genericSignInMessage))
        XCTAssertNil(monde.store.auditEnCours, "aucune session ouverte : aucun audit")
        XCTAssertEqual(monde.audits, [])
    }

    func testEchecDeLAuditNeChangeNiLEtatNiLeMessage() async throws {
        // Best-effort : transport en échec, contrat refusé ou « Non authentifié » — la connexion reste acquise, rien
        // n'est affiché, et l'activité est quand même tentée (deux écritures indépendantes, comme le web).
        let monde = MondeAudit()
        await monde.audit.reglages.echouer(JoleneError(.unauthorized, "Votre session a expiré. Reconnectez-vous."))
        await monde.connecter()
        await monde.store.auditEnCours?.value
        XCTAssertTrue(monde.store.state.isReady, "obtenu \(monde.store.state)")
        XCTAssertNil(monde.store.state.message)
        XCTAssertEqual(monde.audits, ["audit.connexion", "audit.activite"])
    }

    func testAuditNonEnregistreNEstPasUneErreur() async throws {
        // `{success:false}` : la fonction SQL avale ses exceptions, la gateway rend `.nonEnregistre`.
        let monde = MondeAudit()
        await monde.audit.reglages.repondre(.nonEnregistre)
        await monde.connecter()
        await monde.store.auditEnCours?.value
        XCTAssertTrue(monde.store.state.isReady)
        XCTAssertEqual(monde.audits, ["audit.connexion", "audit.activite"], "aucun renvoi : une tentative par écriture")
    }

    func testAuditRetenuNeRetientPasLaConnexion() async throws {
        // Tâche non attendue : `signIn` rend l'espace prêt alors que l'audit n'a pas encore répondu.
        let barriere = Gate()
        let monde = MondeAudit()
        await monde.audit.reglages.regler(barriereConnexion: barriere)
        await monde.connecter()
        XCTAssertTrue(monde.store.state.isReady, "l'espace s'ouvre sans attendre l'audit")
        await waitUntil { monde.journal.entrees.contains("audit.connexion") }
        XCTAssertEqual(monde.audits, ["audit.connexion"], "audit commencé, retenu")
        await barriere.open()
        await monde.store.auditEnCours?.value
        XCTAssertEqual(monde.audits, ["audit.connexion", "audit.activite"])
    }

    func testEspaceBloqueJournaliseLaConnexionSansActivite() async throws {
        // Profil incomplet (`.blocked`) : la session Auth est ouverte, le web journalise toute connexion réussie ;
        // l'activité est réservée au soignant servi.
        let monde = MondeAudit(missions: NeutralMissions())
        await monde.connecter()
        guard case .blocked = monde.store.state else { return XCTFail("attendu : espace bloqué, obtenu \(monde.store.state)") }
        await monde.store.auditEnCours?.value
        XCTAssertEqual(monde.audits, ["audit.connexion"])
    }

    func testEspaceEtablissementJournaliseLaConnexionSansActivite() async throws {
        // Lot 5 (correction 12) : jamais d'activité soignant pour un établissement ; la connexion est journalisée
        // comme sur le web (type d'acteur posé côté serveur par `mon_role()`).
        let monde = MondeAudit(connexion: .success(MondeAudit.membre), etablissement: true)
        await monde.connecter()
        guard case .readyEtablissement = monde.store.state else {
            return XCTFail("attendu : espace établissement, obtenu \(monde.store.state)")
        }
        await monde.store.auditEnCours?.value
        XCTAssertEqual(monde.audits, ["audit.connexion"])
    }

    func testSessionOuvertePuisProfilIllisibleJournaliseQuandMemeLaConnexion() async throws {
        // Identifiants acceptés, profil illisible (réseau) : l'écran de connexion revient avec un message, mais le SDK
        // détient la session et le lancement suivant la restaure sans mot de passe — sans cet audit, cette reconnexion
        // n'apparaîtrait jamais dans le journal. Le web journalise dès `signInWithPassword` réussi.
        let monde = MondeAudit(missions: MissionsHorsLigne())
        await monde.connecter()
        XCTAssertEqual(monde.store.state, .signedOut(message: SessionController.profileLoadFailedMessage))
        await monde.store.auditEnCours?.value
        XCTAssertEqual(monde.audits, ["audit.connexion"], "connexion journalisée, aucune activité sans espace prêt")
    }

    func testIdentiteFermeePendantLAuditPasDActiviteEnsuite() async throws {
        // L'epoch de la connexion est vérifié avant chaque appel : une identité fermée pendant que CONNEXION est en
        // vol n'envoie plus l'activité (le jeton ne serait plus celui de cette connexion).
        let barriere = Gate()
        let monde = MondeAudit()
        await monde.audit.reglages.regler(barriereConnexion: barriere)
        await monde.connecter()
        await waitUntil { monde.journal.entrees.contains("audit.connexion") }
        await monde.store.signOut()
        XCTAssertEqual(monde.store.state, .signedOut(message: nil))
        await barriere.open()
        await monde.store.auditEnCours?.value
        XCTAssertFalse(monde.audits.contains("audit.activite"), "identité fermée : obtenu \(monde.audits)")
        XCTAssertEqual(monde.audits, ["audit.connexion", "audit.deconnexion"])
    }

    func testConnexionSupplanteePendantLaLectureDuRoleNeJournaliseRien() async throws {
        // Revue B8 de #1221 (m2). Une connexion dont la résolution est encore en vol est supplantée par une autre : son
        // epoch est périmé quand elle rend la main, alors que l'état courant est déjà celui de la seconde identité. La
        // garde d'epoch placée avant `CONNEXION` est seule à empêcher un audit — et une activité — écrits avec le jeton
        // de la seconde identité au nom de la première connexion.
        let barriere = Gate()
        let monde = MondeAudit(premierRoleRetenu: barriere)
        let premiere = Task { await monde.connecter() }
        await waitUntil { monde.journal.entrees.contains("role.1") }
        // Seconde connexion au niveau du contrôleur (aucun audit du store pour elle) : elle seule aboutit.
        let seconde = await monde.controller.signIn(email: "u-audit@example.invalid", password: "fictif")
        XCTAssertTrue(seconde.isReady)
        await barriere.open()
        await premiere.value
        // La tâche d'audit de la première connexion a bien été lancée (son port d'auth avait ouvert une session) :
        // c'est elle qui doit s'abstenir.
        let tache = try XCTUnwrap(monde.store.auditEnCours, "tâche d'audit de la première connexion attendue")
        await tache.value
        XCTAssertEqual(monde.journal.entrees(prefixe: "auth.signIn").count, 2)
        XCTAssertEqual(monde.audits, [], "connexion supplantée : ni CONNEXION ni activité, obtenu \(monde.audits)")
    }

    func testDeuxConnexionsDeuxLignes() async throws {
        let monde = MondeAudit()
        await monde.connecter()
        await monde.store.auditEnCours?.value
        await monde.store.signOut()
        await monde.connecter()
        await monde.store.auditEnCours?.value
        XCTAssertEqual(monde.audits, ["audit.connexion", "audit.activite", "audit.deconnexion",
                                      "audit.connexion", "audit.activite"])
    }

    // MARK: - Déconnexion volontaire

    func testSignOutJournaliseLaDeconnexionAvantLaRevocation() async throws {
        // Le jeton doit encore être valide : DECONNEXION part avant `auth.signOut`, comme `AuthContext.tsx`.
        let monde = MondeAudit(restaure: MondeAudit.soignant)
        await monde.store.start()
        await monde.store.signOut()
        XCTAssertEqual(monde.store.state, .signedOut(message: nil))
        XCTAssertEqual(monde.journal.entrees, ["audit.deconnexion", "auth.signOut"])
    }

    func testSignOutDepuisUnEspaceBloqueJournaliseAussi() async throws {
        let monde = MondeAudit(restaure: MondeAudit.soignant, missions: NeutralMissions())
        await monde.store.start()
        guard case .blocked = monde.store.state else { return XCTFail("attendu : espace bloqué, obtenu \(monde.store.state)") }
        await monde.store.signOut()
        XCTAssertEqual(monde.journal.entrees, ["audit.deconnexion", "auth.signOut"])
    }

    func testSignOutDepuisLEspaceEtablissementJournaliseAussi() async throws {
        let monde = MondeAudit(restaure: MondeAudit.membre, etablissement: true)
        await monde.store.start()
        guard case .readyEtablissement = monde.store.state else {
            return XCTFail("attendu : espace établissement, obtenu \(monde.store.state)")
        }
        await monde.store.signOut()
        XCTAssertEqual(monde.journal.entrees, ["audit.deconnexion", "auth.signOut"])
    }

    func testSignOutSansIdentiteNeJournaliseRien() async throws {
        // Aucune identité ouverte (lancement sans session) : aucun jeton, aucun audit.
        let monde = MondeAudit()
        await monde.store.start()
        XCTAssertEqual(monde.store.state, .signedOut(message: nil))
        await monde.store.signOut()
        XCTAssertEqual(monde.audits, [])
    }

    func testEchecDeLAuditDeDeconnexionNEmpechePasLaRevocation() async throws {
        let monde = MondeAudit(restaure: MondeAudit.soignant)
        await monde.store.start()
        await monde.audit.reglages.echouer(JoleneError(.network, "hors ligne"))
        await monde.store.signOut()
        XCTAssertEqual(monde.store.state, .signedOut(message: nil), "aucun message : l'échec d'audit n'est jamais affiché")
        XCTAssertEqual(monde.journal.entrees, ["audit.deconnexion", "auth.signOut"])
    }

    func testSignOutAvecAuditMuetNAttendQueLeDelai() async throws {
        // Réseau muet : la déconnexion n'attend que la borne de l'audit (2,5 s en production, celle de la
        // désactivation du token), jamais les 15 s de `resolutionTimeout`.
        let monde = MondeAudit(restaure: MondeAudit.soignant, delaiAuditDeconnexion: 0.05)
        await monde.store.start()
        await monde.audit.reglages.ralentirDeconnexion(secondes: 10)
        let debut = Date()
        await monde.store.signOut()
        XCTAssertLessThan(Date().timeIntervalSince(debut), 2)
        XCTAssertEqual(monde.store.state, .signedOut(message: nil))
        XCTAssertEqual(monde.journal.entrees, ["audit.deconnexion", "auth.signOut"])
    }

    func testBorneDeLAuditDeDeconnexionEstCelleDeLaDesactivationDuToken() {
        XCTAssertEqual(SessionStore.delaiAuditDeconnexion, PushCoordinator.delaiDesactivation)
        XCTAssertEqual(SessionStore.delaiAuditDeconnexion, 2.5)
    }

    func testSignOutLanceAuditEtDesactivationEnParallele() async throws {
        // D3 (`DECISIONS_LOT3.md`) : deux appels JWT indépendants lancés ensemble, jamais en série ; la révocation
        // ne part qu'après les deux.
        let barriereAudit = Gate(), barrierePush = Gate()
        let monde = MondeAudit(restaure: MondeAudit.soignant, push: true)
        await monde.store.start()
        await monde.audit.reglages.regler(barriereDeconnexion: barriereAudit)
        await monde.pushGateway?.regler(barriereDesactivation: barrierePush)
        let deconnexion = Task { await monde.store.signOut() }
        let rpc = "desactiver:\(MondeAudit.token)"
        await waitUntil { monde.journal.entrees.contains("audit.deconnexion") && monde.journal.entrees.contains(rpc) }
        XCTAssertFalse(monde.journal.entrees.contains("auth.signOut"), "les deux appels sont en vol, aucun n'a rendu")
        XCTAssertTrue(monde.store.deconnexionEnCours)
        await barriereAudit.open()
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertFalse(monde.journal.entrees.contains("auth.signOut"), "audit rendu, désactivation retenue : pas de révocation")
        await barrierePush.open()
        await deconnexion.value
        XCTAssertEqual(monde.journal.entrees.last, "auth.signOut", "la révocation vient en dernier")
        XCTAssertEqual(monde.audits, ["audit.deconnexion"])
        XCTAssertEqual(monde.journal.entrees(prefixe: "desactiver:"), [rpc])
    }

    func testSignOutHorsLigneBorneParLePlusLongDesDeuxDelaisEtNonLeurSomme() async throws {
        // Audit muet et désactivation muette, 1 s chacun : la déconnexion dure le plus long des deux (1 s), pas leur
        // somme (2 s). Marge de 0,8 s pour un runner chargé.
        let monde = MondeAudit(restaure: MondeAudit.soignant, push: true, delaiDesactivation: 1, delaiAuditDeconnexion: 1)
        await monde.store.start()
        await monde.audit.reglages.ralentirDeconnexion(secondes: 10)
        await monde.pushGateway?.ralentirDesactivation(secondes: 10)
        let debut = Date()
        await monde.store.signOut()
        let duree = Date().timeIntervalSince(debut)
        XCTAssertGreaterThanOrEqual(duree, 0.9, "les deux délais ont bien couru")
        XCTAssertLessThan(duree, 1.8, "en parallèle : \(duree) s")
        XCTAssertEqual(monde.store.state, .signedOut(message: nil))
    }

    func testDoubleTapUneSeuleDeconnexionJournalisee() async throws {
        let barriere = Gate()
        let monde = MondeAudit(restaure: MondeAudit.soignant)
        await monde.store.start()
        await monde.audit.reglages.regler(barriereDeconnexion: barriere)
        let premiere = Task { await monde.store.signOut() }
        await waitUntil { monde.journal.entrees.contains("audit.deconnexion") }
        await monde.store.signOut() // second tap : ignoré
        await barriere.open()
        await premiere.value
        XCTAssertEqual(monde.journal.entrees, ["audit.deconnexion", "auth.signOut"])
    }

    // MARK: - Fins de session sans audit

    func testSessionEffaceeParLeSDKNeJournalisePasDeDeconnexion() async throws {
        // Fin subie : le jeton n'existe plus, rien à journaliser (le web non plus).
        let monde = MondeAudit(restaure: MondeAudit.soignant)
        monde.store.observeAuthEvents()
        await monde.store.start()
        monde.events.emit(.signedOut)
        await waitUntil { @MainActor in monde.store.state == .signedOut(message: SessionController.sessionExpiredMessage) }
        XCTAssertEqual(monde.audits, [])
    }

    func testSuppressionDeCompteSansAuditDeDeconnexion() async throws {
        // `signOutLocally` : l'edge `delete-account` a révoqué les sessions, aucun appel authentifié ne part.
        let monde = MondeAudit(restaure: MondeAudit.soignant, suppressionLocale: true)
        await monde.store.start()
        XCTAssertTrue(monde.store.state.isReady)
        await monde.store.signOutLocally()
        XCTAssertEqual(monde.store.state, .signedOut(message: nil))
        XCTAssertEqual(monde.audits, [])
        XCTAssertEqual(monde.journal.entrees, ["auth.signOutLocally"])
    }
}
