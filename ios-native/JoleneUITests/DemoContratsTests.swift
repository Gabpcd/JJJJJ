import XCTest

/// Contrats en démonstration (lot 2, T9a ; `LOT2_PLAN.md` §3 T9a, décisions 17 à 19) : Profil › Mes contrats →
/// liste filtrée comme le web (`ListeContrats.tsx`) → lecture d'un contrat dont l'original est contrôlé par son
/// empreinte (fixtures `demo-contrat-00N.html`, horloge démo `2026-11-02T00:00:00Z`) → certificat, partage du fichier
/// original, CDD à préparer. La zone « Votre signature » est la signature OTP native depuis T9b (ce fichier n'en
/// vérifie que la présence ; parcours : `DemoSignatureContratTests`). Aucune requête réseau (sentinelle).
///
/// Identifiants : `profil-contrats` (ligne de `EspaceSoignantSection` depuis l'intégration de T4a), `contrats-liste`,
/// `contrats-filtre-<statut>`, `contrat-carte-<id>`, `contrats-vide`, `contrat-screen`, `contrat-countdown`,
/// `contrat-titre`, `contrat-statut`, `contrat-lecteur`, `contrat-empreinte`, `contrat-partager`, `contrat-imprimer`,
/// `contrat-certificat` (+ `-<signature>`), `contrat-certificat-ouvrir`, `certificat-screen`, `certificat-signatures-<signature>`,
/// `certificat-empreinte`, `certificat-export`,
/// `contrat-signatures` (+ `-etablissement`, `-soignant`), `contrat-zone-signature`, `contrat-signature-otp`, `contrat-otp-envoyer`, `contrat-renvoi-web`, `contrat-deja-signe`,
/// `contrat-cdd-a-preparer`, `contrat-contenu-indisponible`, `contrat-pied-de-page` ; coupe-circuit `ios_natif_contrats_actif`
/// (L2-T10) : `contrats-desactive-renvoi`, `contrats-desactive-web`.
final class DemoContratsTests: JoleneUITestCase {
    /// `TextesWeb.CompteARebours.texte` à 62 h (contrat créé 10 h avant l'horloge démo).
    static let compteARebours = "Signature à finaliser sous 62h 00m 00s"
    /// `TextesWeb.Contrat.cddAPreparer` (`ContratMission.tsx` l.603).
    static let cddAPreparer = "Le contrat doit être préparé et confirmé par un représentant autorisé de l’employeur avant les signatures."
    /// `TextesWeb.Contrat.contenuPasDisponible` (l.637).
    static let contenuPasDisponible = "Le contenu du contrat n'est pas encore disponible."
    /// `LibellesWeb.SignatureOtp.signatureNonDisponible` (`SignerContratOtp.tsx` l.230), absent hors erreur bloquante.
    static let signatureNonDisponible = "Signature non disponible pour le moment"

    func testListeFiltresPuisContratEnAttenteLuSansRequete() throws {
        launchDemo()
        signInDemo()
        openContrats()
        let liste = element("contrats-liste")
        // Quatre contrats depuis T4b : `demo-contrat-pointage-c` (« Voir le contrat » de la mission c des présences).
        for id in ["demo-contrat-001", "demo-contrat-002", "demo-contrat-003", "demo-contrat-pointage-c"] {
            require("La carte \(id) est affichée") { self.element("contrat-carte-\(id)").exists }
        }
        record("\(proofPrefix)-contrats-liste")

        tap("contrats-filtre-SIGNE_COMPLET")
        require("Filtre « Signés » : seul le contrat signé reste") {
            self.element("contrat-carte-demo-contrat-002").exists && !self.element("contrat-carte-demo-contrat-001").exists
                && !self.element("contrat-carte-demo-contrat-003").exists && !self.element("contrat-carte-demo-contrat-pointage-c").exists
        }
        tap("contrats-filtre-ANNULE")
        require("Filtre « Annulés » : état vide du web") { self.element("contrats-vide").exists }
        XCTAssertFalse(element("contrat-carte-demo-contrat-002").exists)
        tap("contrats-filtre-EN_ATTENTE_SIGNATURES")
        require("Filtre « En attente » : les trois contrats non signés complètement (dont `SIGNE_SOIGNANT`, l.22-27)") {
            self.element("contrat-carte-demo-contrat-001").exists && self.element("contrat-carte-demo-contrat-003").exists
                && self.element("contrat-carte-demo-contrat-pointage-c").exists && !self.element("contrat-carte-demo-contrat-002").exists
        }
        tap("contrats-filtre-Tous")
        require("Filtre « Tous » : quatre contrats") { self.element("contrat-carte-demo-contrat-002").exists }

        openCarte("demo-contrat-001", in: liste)
        let ecran = element("contrat-screen")
        let rebours = element("contrat-countdown")
        require("Le compte à rebours de 72 h est affiché") { rebours.exists }
        XCTAssertEqual(rebours.label, Self.compteARebours, "dérivé de `cree_le`, horloge démo fixée")
        XCTAssertEqual(element("contrat-titre").label, "Contrat DEMO-0001")
        XCTAssertEqual(element("contrat-statut").label, "Statut : ⏳ En attente de signatures")
        XCTAssertTrue(element("contrat-empreinte").label.hasPrefix("Document officiel figé le 01/11/2026 à 15:05 — empreinte "))

        let lecteur = element("contrat-lecteur")
        require("Le lecteur isolé affiche l'original contrôlé", timeout: 30) {
            lecteur.exists && lecteur.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "DEMO-0001")).count > 0
        }
        // Lecteur pleine largeur de la colonne, sans débordement horizontal (iPad paysage compris).
        XCTAssertGreaterThanOrEqual(lecteur.frame.width, app.frame.width * 0.6, "lecteur pleine largeur")
        XCTAssertLessThanOrEqual(lecteur.frame.minX, app.frame.width)
        XCTAssertGreaterThanOrEqual(lecteur.frame.minX, app.frame.minX - 1, "aucun débordement à gauche")
        XCTAssertLessThanOrEqual(lecteur.frame.maxX, app.frame.maxX + 1, "aucun débordement à droite")
        XCTAssertTrue(element("contrat-imprimer").exists, "impression du lecteur proposée")
        record("\(proofPrefix)-contrat-en-attente")

        // Zone « Votre signature » : signature OTP native depuis T9b (parcours complet : `DemoSignatureContratTests`) ;
        // « Signature non disponible pour le moment » ne sert plus qu'aux erreurs bloquantes du serveur (l.222-236).
        let envoyer = element("contrat-otp-envoyer")
        require("La zone de signature est rendue") { envoyer.exists }
        scrollTo(envoyer, in: ecran)
        XCTAssertTrue(element("contrat-signature-otp").exists, "signature OTP native (T9b)")
        XCTAssertFalse(envoyer.isEnabled, "aucun envoi sans consentement")
        XCTAssertFalse(element("contrat-renvoi-web").exists, "compte réel : aucun renvoi web de la signature")
        XCTAssertFalse(text(Self.signatureNonDisponible).exists, "réservé aux erreurs bloquantes du serveur")
        XCTAssertFalse(element("contract-otp").exists, "aucun champ de code avant l'envoi")
        XCTAssertFalse(element("contrat-deja-signe").exists)
        XCTAssertEqual(element("contrat-signatures-etablissement").label, "Établissement : ⏳ En attente")
        XCTAssertEqual(element("contrat-signatures-soignant").label, "Soignant(e) : ⏳ En attente")
        let pied = element("contrat-pied-de-page")
        scrollTo(pied, in: ecran)
        XCTAssertTrue(pied.label.hasPrefix("Contrat salarié écrit — art. L.1242-12 du Code du travail."), "pied de page verbatim")
        record("\(proofPrefix)-contrat-renvoi-signature")

        // Retour au profil : aucune requête réseau pendant la lecture.
        goBack()
        require("La liste des contrats est de retour") { self.containerVisible(self.element("contrats-liste")) }
        goBack()
        assertNoNetworkRequest()
    }

    func testContratSigneCertificatEtPartageDuFichierOriginal() throws {
        launchDemo()
        signInDemo()
        openContrats()
        openCarte("demo-contrat-002", in: element("contrats-liste"))
        let ecran = element("contrat-screen")
        require("Le contrat signé est affiché") { self.element("contrat-statut").exists }
        XCTAssertEqual(element("contrat-statut").label, "Statut : ✅ Signé")
        XCTAssertFalse(element("contrat-countdown").exists, "aucun compte à rebours pour un contrat signé")
        XCTAssertFalse(element("contrat-zone-signature").exists, "aucune zone de signature pour un contrat signé")

        let ligneEtablissement = element("contrat-certificat-demo-signature-002-etab")
        require("Le certificat résumé est rendu") { ligneEtablissement.exists }
        scrollTo(ligneEtablissement, in: ecran)
        XCTAssertTrue(element("contrat-certificat").exists)
        XCTAssertTrue(element("contrat-certificat-demo-signature-002-soignant").exists)
        XCTAssertEqual(element("contrat-signatures-etablissement").label, "Établissement : ✅ Signé le 29/10/2026 à 02:00")
        XCTAssertEqual(element("contrat-signatures-soignant").label, "Soignant(e) : ✅ Signé le 29/10/2026 à 03:00")
        let dejaSigne = element("contrat-deja-signe")
        scrollTo(dejaSigne, in: ecran)
        XCTAssertEqual(dejaSigne.label, "✅ Vous avez déjà signé ce contrat")
        record("\(proofPrefix)-contrat-signe-certificat")

        // Page du certificat : empreinte complète, export PDF en renvoi web.
        let ouvrir = element("contrat-certificat-ouvrir")
        scrollTo(ouvrir, in: ecran)
        tap("contrat-certificat-ouvrir")
        let page = element("certificat-screen")
        require("La page du certificat est affichée") { self.containerVisible(page) }
        let empreinte = element("certificat-empreinte")
        require("L'empreinte complète du document signé est affichée") { empreinte.exists }
        XCTAssertEqual(empreinte.label.count, 64)
        XCTAssertTrue(empreinte.label.hasPrefix("1d12b5ba"), "empreinte du contrat démo signé (fixture de l'exporteur)")
        XCTAssertTrue(element("certificat-signatures-demo-signature-002-soignant").exists, "certificat résumé repris sur la page")
        record("\(proofPrefix)-certificat")
        // Export PDF (`LOT2_PLAN.md` §1.2, non porté) : migré à la fusion des lots 2 et 3 (règle 8). Le présentateur
        // `.safari` du coordinateur des liens (L3-T3b, qui remplace L1-T10) est injecté : « Télécharger PDF » est rendu et
        // présente la page web du certificat (double démo, aucune requête réseau), puis « Fermer » rend la page native.
        // Avant la fusion, ce test exigeait son absence (jamais un bouton sans effet).
        let export = element("certificat-export")
        require("L'export PDF propose son renvoi web") { export.exists }
        scrollTo(export, in: page)
        XCTAssertEqual(export.label, "Télécharger PDF", "libellé du web")
        tap("certificat-export")
        liensRenvoiWebAffiche("https://jolene.app/contrat/demo-contrat-002/certificat")
        record("\(proofPrefix)-certificat-export-web")
        liensFermerRenvoiWeb()
        require("La page du certificat est de retour") { self.containerVisible(page) && empreinte.exists }
        goBack()

        // Partage : la feuille système présente le fichier original contrôlé.
        let partager = element("contrat-partager")
        scrollTo(partager, in: ecran)
        require("Le partage est possible pour un original contrôlé") { partager.isEnabled }
        tap("contrat-partager")
        require("La feuille de partage du système est présentée", timeout: 20) {
            self.app.otherElements["ActivityListView"].exists || self.app.navigationBars["UIActivityContentView"].exists
        }
        record("\(proofPrefix)-contrat-partage")
    }

    func testCddSansOriginalAfficheLeMessageDuWebSansLecteur() throws {
        launchDemo()
        signInDemo()
        openContrats()
        openCarte("demo-contrat-003", in: element("contrats-liste"))
        let message = element("contrat-cdd-a-preparer")
        require("Le CDD à préparer affiche le message du web") { message.exists }
        XCTAssertEqual(message.label, Self.cddAPreparer)
        let contenu = element("contrat-contenu-indisponible")
        require("Le contenu indisponible est annoncé") { contenu.exists }
        XCTAssertEqual(contenu.label, Self.contenuPasDisponible)
        XCTAssertFalse(element("contrat-lecteur").exists, "aucun original : aucun lecteur, aucune reconstitution")
        XCTAssertFalse(element("contrat-partager").isEnabled, "rien à partager")
        XCTAssertFalse(element("contrat-imprimer").exists)
        XCTAssertFalse(element("contrat-zone-signature").exists, "aucune action soignant pour un CDD à préparer (décision 19)")
        XCTAssertTrue(element("contrat-countdown").exists)
        record("\(proofPrefix)-contrat-cdd-a-preparer")
    }

    /// Contrat rompu (`-JOLENE_DEMO_SCENARIO contrat-rompu` : `demo-contrat-001` servi `RUPTURE_SOIGNANT`, statut de la
    /// migration serveur `20261212121000`) : affiché clos comme sur le web (PR #1237). Liste : pastille existante
    /// « ❌ Annulé », plus d'appel « Signer », rangé sous « Annulés » et absent de « En attente ». Contrat : statut
    /// « ❌ Annulé », ni compte à rebours, ni zone « Votre signature », ni bandeau (celui de l'annulation parle de la
    /// mission). Aucune requête réseau.
    func testContratRompuAfficheClos() throws {
        launchDemo(extraArguments: ["-JOLENE_DEMO_SCENARIO", "contrat-rompu"])
        signInDemo()
        openContrats()
        let liste = element("contrats-liste")
        let carte = element("contrat-carte-demo-contrat-001")
        require("La carte du contrat rompu est affichée") { carte.exists }
        XCTAssertTrue(carte.label.contains("❌ Annulé"), carte.label)
        XCTAssertFalse(carte.label.contains("Signer le contrat"), carte.label)
        tap("contrats-filtre-ANNULE")
        require("Filtre « Annulés » : le contrat rompu seul") {
            self.element("contrat-carte-demo-contrat-001").exists && !self.element("contrat-carte-demo-contrat-003").exists
                && !self.element("contrats-vide").exists
        }
        tap("contrats-filtre-EN_ATTENTE_SIGNATURES")
        require("Filtre « En attente » : le contrat rompu n'y est plus") {
            self.element("contrat-carte-demo-contrat-003").exists && !self.element("contrat-carte-demo-contrat-001").exists
        }
        tap("contrats-filtre-Tous")
        record("\(proofPrefix)-contrat-rompu-liste")

        openCarte("demo-contrat-001", in: liste)
        let statut = element("contrat-statut")
        require("Le statut du contrat est affiché") { statut.exists }
        XCTAssertEqual(statut.label, "Statut : ❌ Annulé", "libellé existant d'un contrat annulé")
        XCTAssertFalse(element("contrat-countdown").exists, "aucun compte à rebours")
        XCTAssertFalse(element("contrat-bandeau-annule").exists, "aucun bandeau d'annulation de mission")
        XCTAssertFalse(element("contrat-bandeau-autre-partie").exists)
        let pied = element("contrat-pied-de-page")
        scrollTo(pied, in: element("contrat-screen"))
        XCTAssertFalse(element("contrat-zone-signature").exists, "aucune zone « Votre signature »")
        XCTAssertFalse(element("contrat-otp-envoyer").exists, "aucun envoi de code")
        record("\(proofPrefix)-contrat-rompu")
        goBack()
        require("La liste des contrats est de retour") { self.containerVisible(self.element("contrats-liste")) }
        goBack()
        assertNoNetworkRequest()
    }

    /// Coupe-circuit `ios_natif_contrats_actif` à faux (D-FLAGS de `DECISIONS_LOT2.md`, à la charge de L2-T10 ; surcharge
    /// DEBUG `-JOLENE_FLAG_…`) : `ContratsDestination`, seul point de construction des écrans de contrat, remplace l'écran
    /// par son renvoi web (texte du lot 0, « Voir sur jolene.app »). Lien `/contrat/<id>` → page web du contrat, jamais
    /// l'écran natif ; puis Profil › Mes contrats → onglet Contrats de « Mes documents » sur le web. Aucune requête réseau.
    func testCoupeCircuitDesContratsRenvoieLeLienEtLaListeAuWeb() throws {
        launchDemo(extraArguments: ["-JOLENE_FLAG_ios_natif_contrats_actif", "false",
                                    "-JOLENE_OPEN_URL", "https://jolene.app/contrat/demo-contrat-001"])
        signInDemo()
        let renvoi = element("contrats-desactive-renvoi")
        require("Le lien du contrat mène au renvoi du contrat désactivé", timeout: 30) { renvoi.exists }
        requireAbsence("Jamais l'écran natif du contrat") { self.element("contrat-titre").exists }
        let bouton = element("contrats-desactive-web")
        require("« Voir sur jolene.app » est proposé") { self.visible(bouton) && bouton.isEnabled }
        XCTAssertEqual(bouton.label, "Voir sur jolene.app")
        record("\(proofPrefix)-contrats-desactives-lien")
        bouton.tap()
        liensRenvoiWebAffiche("https://jolene.app/contrat/demo-contrat-001")
        liensFermerRenvoiWeb()
        require("Le renvoi du contrat est de retour") { renvoi.exists }
        goBack()

        openContrats(attendreListe: false)
        require("« Mes contrats » mène au renvoi de la liste désactivée", timeout: 30) { renvoi.exists }
        requireAbsence("Jamais la liste native") { self.element("contrats-liste").exists }
        tap("contrats-desactive-web")
        liensRenvoiWebAffiche("https://jolene.app/soignant/mes-documents?tab=contrats")
        record("\(proofPrefix)-contrats-desactives-liste")
        liensFermerRenvoiWeb()
        goBack()
        assertNoNetworkRequest()
    }

    // MARK: Étapes

    private func signInDemo() {
        let scroll = element("login-scroll")
        require("L'écran de connexion est affiché") { self.visible(scroll) }
        let email = element("login-email")
        focus(email, in: scroll)
        email.typeText(Self.demoEmail)
        let password = element("login-password")
        email.typeText("\n")
        if !hasKeyboardFocus(password) { focus(password, in: scroll) }
        require("Le mot de passe a le focus clavier") { self.hasKeyboardFocus(password) }
        password.typeText(Self.demoPassword)
        let submit = element("login-submit")
        require("Le bouton de connexion est activé") { submit.isEnabled }
        if app.keyboards.firstMatch.exists, !visible(submit) { scrollTo(submit, in: scroll) }
        toucherSeConnecter(submit, "La session est prête : la barre d'onglets est affichée") { self.tabBarExists }
    }

    /// `attendreListe: false` (coupe-circuit à faux, L2-T10) : la liste native n'est pas attendue, son renvoi la remplace.
    private func openContrats(attendreListe: Bool = true) {
        toucherOnglet("tab-profil", label: "Profil")
        require("La liste du profil est affichée") { self.containerVisible(self.element("profile-list")) }
        // « Mes contrats » est dans « Mon espace », sous « Application » (intégration de T4a) : une cellule hors écran
        // d'une `List` n'existe pas encore dans l'arbre, d'où un défilement borné vers le bas avant le tap.
        let entree = element("profil-contrats")
        if !visible(entree) { scrollTo(entree, in: element("profile-list")) }
        tap("profil-contrats")
        guard attendreListe else { return }
        require("La liste des contrats est affichée") { self.containerVisible(self.element("contrats-liste")) }
    }

    private func openCarte(_ id: String, in liste: XCUIElement) {
        let carte = element("contrat-carte-\(id)")
        require("La carte \(id) est chargée") { carte.exists }
        if !visible(carte) { scrollTo(carte, in: liste) }
        tap("contrat-carte-\(id)")
        require("L'écran du contrat \(id) est affiché") { self.containerVisible(self.element("contrat-screen")) }
    }

    /// Bouton retour de la barre de navigation (même requête que `DemoConsultationTests` et `DemoAccueilTests`).
    private func goBack() {
        let retour = app.navigationBars.buttons.firstMatch
        require("Le bouton retour est atteignable") { self.visible(retour) }
        retour.tap()
    }

    /// Sentinelle « 0 requête » du profil (DEBUG), atteinte par un défilement borné dans la liste : elle est dans
    /// « Application », au-dessus de « Mon espace » d'où la liste des contrats a été ouverte (intégration de T4a),
    /// d'où un défilement vers le haut.
    private func assertNoNetworkRequest() {
        let list = element("profile-list")
        require("Le profil est de retour") { self.containerVisible(list) }
        let sentinel = element("network-sentinel")
        if !visible(sentinel) { scrollTo(sentinel, in: list, downward: false) }
        require("La sentinelle réseau est exposée") { sentinel.exists }
        XCTAssertEqual(sentinel.label, "0 requête", "Aucune requête réseau en démonstration")
    }
}
