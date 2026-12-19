import { expect, type Request } from '@playwright/test';
import { test } from './helpers/simulation-websocket-isolee';

// Vrai bundle de production et vrai helper Vite ; seul le transport d'un chunk
// est défaillant. Aucune API, session authentifiée ou transmission fournisseur.

// Trace CI du 15/12/2026 (iphone, cible « dependance », panne persistante) :
// l'application demande bien son rechargement 32 ms après le 404 du chunk,
// Playwright laisse passer la requête du document, puis WebKit sous Linux la
// fait échouer 2,9 s plus tard avec ce texte, sans réponse du serveur. L'ancien
// document reste sur « Chargement en cours ». La panne est dans le moteur, pas
// dans l'application (environ 0,9 % des passages WebKit de la CI, jamais en
// local ni sous Chromium). Le test rejoue alors, une seule fois, la navigation
// que le moteur n'a pas menée, et le consigne. Seul le rechargement du document
// courant est rejoué : tout autre échec de navigation, vers une autre adresse
// ou avec un autre texte, reste un échec du test.
const ECHEC_MOTEUR_WEBKIT = /^WebKit encountered an internal error$/;
// Journal CI du 18/12/2026 (iphone, cible « dependance », panne temporaire),
// seconde forme de la même panne : le document de rechargement est demandé,
// puis plus rien. Aucune navigation n'échoue, aucun document n'est rendu,
// l'ancien document garde l'écran d'erreur d'origine et Playwright attend la
// fin de la navigation jusqu'au terme des 12 s. Seul le journal de l'échec a
// été lu, pas la trace : ce que fait le moteur pendant ce temps n'est pas connu.
// Sous WebKit, chaque demande de rechargement du document courant pose donc un
// délai de garde, levé dès que le cadre principal navigue (« framenavigated »,
// le signal que Playwright attendait ce jour-là sans le recevoir) ou que la
// requête échoue (« requestfailed », traité comme ci-dessus). La panne n'a été
// vue que sous ce moteur : sous Chromium aucune garde n'est posée et le test
// est celui d'avant. Le moteur est lu sur le navigateur réellement lancé pour
// la page, pas sur le nom du format. La réponse du serveur ne lève pas la
// garde : le journal ne dit pas si elle est arrivée, et une réponse sans
// document rendu serait la même panne. Une navigation interne au document la
// lève aussi : aucune n'a été observée après la demande de rechargement, et
// une levée à tort ne ferait que rendre l'échec d'avant. À l'échéance, le
// test rejoue la navigation, une seule fois par test, les deux formes
// confondues, et le consigne. Le rejeu est un goto de la même adresse : la
// promesse de reload suit n'importe quelle navigation du cadre et serait
// rejetée par l'annulation de la requête abandonnée (constaté en local sous
// Chromium, quand la garde s'y posait encore). Celle de goto ne suit que son
// propre document, mais elle est rejetée aussi si une autre navigation du
// cadre aboutit avant lui. Un échec « rejeu impossible : … interrupted by
// another navigation » veut donc dire que la navigation abandonnée a fini par
// aboutir pendant le rejeu : elle était tardive mais vivante (fenêtre d'une
// vingtaine de millisecondes à l'échéance), l'application n'est pas en cause.
// La requête abandonnée, reconnue par son identité et non par son texte, ne
// compte pas parmi les navigations échouées.
// 5 s : la première forme se déclare à 2,9 s et garde ainsi son propre
// traitement ; il reste 7 s sur les 12 de l'attente pour rétablir la page.
// Le délai se compte en pas de 250 ms : chaque requête attend que ce processus
// la laisse passer (routes de la simulation), si bien qu'un gel du processus
// retarde la navigation sans que le moteur y soit pour rien. Un gel ne vaut
// qu'un pas, et les événements en attente sont traités avant le pas suivant.
// La seconde forme ne repose sur aucun texte du moteur : son seul témoin est
// le décompte des annotations « rejeu-moteur », les deux formes confondues.
// Après chaque lot du job de simulation, scripts/ci/compter-rejeux-moteur.mjs
// le lit dans le rapport JSON, l'écrit au journal et au résumé, avertit à
// chaque rejeu et fait échouer le lot au-delà de deux. Un lot ne contient
// cette spec qu'une fois, soit six tests : trois rejeux signalent une garde
// qui se déclenche à tort ou un moteur en panne durable, pas une panne isolée.
// Journal CI du 19/12/2026 (ipad-portrait, cible « dependance », panne
// temporaire), premier rejeu consigné en CI : la première forme se déclare,
// le rejeu rétablit la page, puis le test échoue parce que la page n'a plus
// aucun des événements « vite:preloadError » qu'il rangeait dans son
// sessionStorage. Reproduit en local sous WebKit : arrêter le processus
// réseau du navigateur pendant que la demande du rechargement est en vol
// donne le même texte du moteur, le même rejeu et le même échec. Le
// sessionStorage de la page ne survit pas à ce processus : il est vide avant
// même le rejeu. Ni reload ni goto ne le vident (rejeu forcé sans arrêter le
// processus : tout y reste). Du WebKit Linux de la CI, seuls le texte du
// moteur et le stockage vide sont connus.
// Règle : rien de ce que le test prouve ou prépare ne vit dans le stockage de
// la page. Les événements sont remis à ce processus par une fonction exposée,
// au moment où ils se produisent ; le rétablissement du module est reposé à
// chaque document par un script d'initialisation.
// La panne emporte aussi le verrou de reprise de l'application
// (« jolene:chunk-recovery », dans le même stockage) : sur le rechargement
// automatique d'une panne persistante, l'application ne saurait plus qu'elle
// a déjà rechargé et rechargerait une fois de plus. Le rejeu remet donc le
// document dans l'état qu'il aurait eu sans la panne, stockage compris. À
// chaque erreur de préchargement, une fois le verrou posé par l'application
// et avant son rechargement, le test relève le sessionStorage réel de la
// page ; il n'en fabrique aucune valeur. Le rejeu, sous ses deux formes, arme
// la remise du dernier relevé ; sans relevé, il n'arme rien. Chaque document
// demande à sa création s'il a quelque chose à reprendre : ce processus ne
// répond qu'une fois, au premier document du cadre principal créé après le
// rejeu, et plus aux suivants. Ce document ne repose que les clés qui lui
// manquent et dit lesquelles : elles figurent dans la pièce jointe
// (« stockageRendu », null sans remise). Sans rejeu, rien n'est réécrit, et
// une assertion le vérifie à chaque passage.
// Cas restant, laissé en échec : un stockage perdu sans erreur du moteur,
// donc sans rejeu (constaté en local en arrêtant le processus réseau avant
// que la demande du rechargement ne l'atteigne). Rien ne dit alors au test
// que l'environnement a cassé : sur une panne persistante, l'application
// recharge une fois de plus et le test échoue sur ses décomptes de documents
// et d'appels du chunk, qui ne sont pas assouplis.
const GARDE_RECHARGEMENT_MS = 5_000;
const GARDE_PAS_MS = 250;
for (const cible of ['page', 'dependance'] as const) {
for (const panne of ['temporaire', 'persistante', 'module'] as const) {
  test(`préchargement ${cible} — ${panne}, erreur d’origine et reprise visible`, async ({ page }, info) => {
    const documents: string[] = [];
    const erreursSecondaires: string[] = [];
    // Événements « vite:preloadError » de tous les documents du test.
    const evenements: { cancelled: boolean }[] = [];
    // Dernier sessionStorage relevé à une erreur de préchargement ; remise armée par le rejeu ; clés que le
    // document rejoué dit avoir reposées (voir l'en-tête).
    let stockageReleve: [string, string][] | undefined;
    let remiseArmee = false;
    let stockageRendu: string[] | undefined;
    let appelsChunk = 0;
    let retabli = false;
    const navigationsEchouees: string[] = [];
    const rejeuxMoteur: string[] = [];
    const abandonsRejeu: string[] = [];
    const etatsGarde: string[] = [];
    let garde: { requete: Request; posee: number } | undefined;
    let minuteurGarde: ReturnType<typeof setTimeout> | undefined;
    let abandonnee: Request | undefined;
    let fini = false;
    // WebKit seulement : le moteur réellement lancé pour cette page.
    const gardeSousCeMoteur = page.context().browser()?.browserType().name() === 'webkit';
    // Un seul rejeu par test, les deux formes confondues, jamais après la fin.
    const rejeuPermis = () => !fini && rejeuxMoteur.length === 0;
    const consignerRejeu = (description: string) => {
      rejeuxMoteur.push(description);
      info.annotations.push({ type: 'rejeu-moteur', description });
      // Seul endroit où la remise s'arme : les deux formes du rejeu passent ici, juste avant de naviguer.
      remiseArmee = stockageReleve !== undefined;
    };
    const leverGarde = (motif: string) => {
      if (!garde) return;
      clearTimeout(minuteurGarde);
      etatsGarde.push(`levée après ${Date.now() - garde.posee} ms (${motif})`);
      garde = undefined;
    };
    const etatGarde = () => (garde ? [...etatsGarde, `en cours depuis ${Date.now() - garde.posee} ms`] : etatsGarde);
    // Un seul gestionnaire : le décompte des documents précède la garde, qui le lit.
    page.on('request', request => {
      if (request.resourceType() !== 'document' || !request.isNavigationRequest()
        || request.frame() !== page.mainFrame()) return;
      documents.push(new URL(request.url()).pathname);
      if (!gardeSousCeMoteur) return;
      leverGarde('autre demande de document');
      // Jamais la première navigation du test, seulement le document courant.
      if (!rejeuPermis() || documents.length < 2 || request.url() !== page.url()) return;
      etatsGarde.push('posée');
      const cetteGarde = garde = { requete: request, posee: Date.now() };
      const battre = (pasRestants: number) => {
        minuteurGarde = setTimeout(() => {
          if (garde !== cetteGarde) return;
          if (pasRestants > 1) return battre(pasRestants - 1);
          garde = undefined;
          if (!rejeuPermis()) return;
          etatsGarde.push(`échue après ${Date.now() - cetteGarde.posee} ms, navigation rejouée`);
          abandonnee = request;
          consignerRejeu(`${new URL(request.url()).pathname} : rechargement sans suite après ${GARDE_RECHARGEMENT_MS} ms`);
          void page.goto(request.url(), { waitUntil: 'commit' }).catch(erreur => {
            navigationsEchouees.push(`rejeu impossible : ${(erreur as Error).message}`);
          });
        }, GARDE_PAS_MS);
      };
      battre(GARDE_RECHARGEMENT_MS / GARDE_PAS_MS);
    });
    if (gardeSousCeMoteur) {
      page.on('framenavigated', frame => {
        if (frame === page.mainFrame()) leverGarde('navigation du cadre principal');
      });
    }
    page.on('requestfailed', request => {
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
      const texte = request.failure()?.errorText ?? '';
      const echec = `${new URL(request.url()).pathname} : ${texte}`;
      if (request === abandonnee) {
        abandonsRejeu.push(echec);
        return;
      }
      if (request === garde?.requete) leverGarde('navigation échouée');
      if (ECHEC_MOTEUR_WEBKIT.test(texte) && request.url() === page.url() && rejeuPermis()) {
        consignerRejeu(echec);
        void page.reload({ waitUntil: 'commit' }).catch(erreur => {
          navigationsEchouees.push(`rejeu impossible : ${(erreur as Error).message}`);
        });
        return;
      }
      navigationsEchouees.push(echec);
    });
    page.on('console', message => {
      if (message.type() === 'error' && /_result\.default|reading ['"]default|default.*undefined|undefined.*default/i.test(message.text())) {
        erreursSecondaires.push('module-undefined');
      }
    });
    // Chaque événement est remis à ce processus dès qu'il se produit, avec le sessionStorage de la page à cet
    // instant : la preuve ne dépend pas de ce que la page garde ensuite.
    await page.exposeFunction('consignerErreurPrechargement', (evenement: { cancelled: boolean }, stockage: [string, string][]) => {
      evenements.push(evenement);
      stockageReleve = stockage;
    });
    // Remise à usage unique : répondre la désarme, et seul un rejeu l'arme (un seul rejeu par test).
    await page.exposeBinding('prendreStockageARendre', ({ frame }) => {
      if (!remiseArmee || frame !== page.mainFrame()) return null;
      remiseArmee = false;
      return stockageReleve ?? null;
    });
    await page.exposeFunction('consignerStockageRendu', (cles: string[]) => {
      stockageRendu = cles;
    });
    await page.addInitScript(() => {
      localStorage.setItem('cookie-consent', 'refused');
      const recette = window as unknown as {
        consignerErreurPrechargement: (evenement: { cancelled: boolean }, stockage: [string, string][]) => Promise<void>;
        prendreStockageARendre: () => Promise<[string, string][] | null>;
        consignerStockageRendu: (cles: string[]) => Promise<void>;
      };
      window.addEventListener('vite:preloadError', event => {
        queueMicrotask(() => {
          void recette.consignerErreurPrechargement({ cancelled: event.defaultPrevented }, Object.entries(sessionStorage));
        });
      });
      void recette.prendreStockageARendre().then(stockage => {
        if (!stockage) return;
        const manquantes = stockage.filter(([cle]) => sessionStorage.getItem(cle) === null);
        for (const [cle, valeur] of manquantes) sessionStorage.setItem(cle, valeur);
        void recette.consignerStockageRendu(manquantes.map(([cle]) => cle));
      });
    });
    await page.route(cible === 'page' ? '**/assets/PageContact-*.js' : '**/assets/send-*.js', async route => {
      appelsChunk++;
      if (panne === 'module') {
        // Les octets restent identiques avant/après : simuler une exception
        // applicative, sans remplacer le contenu d'une URL immutable.
        const response = await route.fetch();
        return route.fulfill({ response, body: `if (sessionStorage.getItem('recette-module-retablie') !== '1') throw new Error("Erreur applicative de recette");\n${await response.text()}` });
      }
      if (retabli || (panne === 'temporaire' && appelsChunk > 1)) return route.continue();
      return route.fulfill({ status: 404, contentType: 'text/javascript', body: '' });
    });
    // Ce bloc joint l'état à tout échec du corps, sans toucher à l'erreur, et
    // lève la garde en fin de test, réussi ou non : aucun rechargement après la
    // fin. Son corps garde son indentation, comme celui des deux boucles.
    try {
    await page.goto('/contact?debug=1', { waitUntil: 'commit' });
    if (panne !== 'temporaire') {
      if (panne === 'persistante') {
        // Le second import appartient au document rechargé : ne pas inspecter
        // l'ErrorBoundary transitoire juste avant la navigation automatique.
        await expect.poll(() => appelsChunk).toBe(2);
      }
      await expect(page.getByRole('heading', { name: 'Une erreur est survenue' })).toBeVisible();
      await page.getByText('Détails techniques', { exact: true }).click();
      const details = page.locator('details');
      await expect(details).toContainText(panne === 'module'
        ? 'Erreur applicative de recette'
        : /Importing a module script failed|Failed to fetch dynamically imported module|modulepreload/i);
      await expect(details).not.toContainText(/_result\.default|undefined.*default|default.*undefined/i);
      expect(documents).toHaveLength((panne === 'module' ? 1 : 2) + rejeuxMoteur.length);
      await page.screenshot({ path: info.outputPath('panne-visible.png'), animations: 'disabled' });
      await info.attach('panne-visible-aria', { body: await page.locator('body').ariaSnapshot(), contentType: 'text/plain' });
      retabli = true;
      // Reposé à chaque document suivant, rejeu compris : posé une fois dans la page, il partirait avec son
      // stockage et le chunk lèverait de nouveau son exception.
      if (panne === 'module') await page.addInitScript(() => sessionStorage.setItem('recette-module-retablie', '1'));
      await page.getByRole('button', { name: 'Rafraîchir la page' }).click();
    }
    await expect(page.getByRole('heading', { name: 'Une question ? Écrivez-nous.' })).toBeVisible();
    try {
      await expect(page.getByLabel('Votre nom *', { exact: true })).toBeVisible();
    } catch (erreur) {
      // Dire dans l'échec ce qui s'est passé : documents demandés, navigations
      // échouées, rejeu éventuel, états de la garde et texte resté à l'écran.
      const etat = await Promise.race([
        page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 200)),
        new Promise<string>(resolve => setTimeout(() => resolve('(page illisible : navigation en cours)'), 2_000)),
      ]).catch(e => `(page illisible : ${(e as Error).message})`);
      throw new Error(`${(erreur as Error).message}\n\nDocuments demandés : ${JSON.stringify(documents)}`
        + `\nNavigations échouées : ${JSON.stringify(navigationsEchouees)}\nRejeux moteur : ${JSON.stringify(rejeuxMoteur)}`
        + `\nRequête abandonnée par le rejeu : ${JSON.stringify(abandonsRejeu)}`
        + `\nGarde du rechargement : ${JSON.stringify(etatGarde())}`
        + `\nAppels du chunk : ${appelsChunk}`
        + `\nTexte de la page : ${etat}`);
    }
    expect(navigationsEchouees).toEqual([]);
    // Le formulaire est celui du dernier document : sa navigation a levé la garde.
    expect(garde ? `posée depuis ${Date.now() - garde.posee} ms` : 'levée', 'garde du rechargement en fin de test').toBe('levée');
    expect(documents).toHaveLength((panne === 'persistante' ? 3 : 2) + rejeuxMoteur.length);
    expect(appelsChunk).toBe(panne === 'persistante' ? 3 : 2);
    expect(evenements.length).toBeGreaterThan(0);
    expect(evenements.every((e: { cancelled: boolean }) => e.cancelled === false)).toBe(true);
    expect(rejeuxMoteur.length === 0 ? stockageRendu : undefined, 'sans rejeu, aucun stockage rendu').toBeUndefined();
    expect(erreursSecondaires).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('page-retablie.png'), animations: 'disabled' });
    await info.attach('page-retablie-aria', { body: await page.locator('body').ariaSnapshot(), contentType: 'text/plain' });
    await info.attach('reprise-chunk', { body: JSON.stringify({ simulationTransport: true, cible, panne,
      documents: documents.length, appelsChunk, evenements, erreursSecondaires, rejeuxMoteur, abandonsRejeu,
      stockageRendu: stockageRendu ?? null, gardeRechargement: etatsGarde, fournisseur: false }),
      contentType: 'application/json' });
    } catch (erreur) {
      await info.attach('reprise-chunk-echec', { body: JSON.stringify({ simulationTransport: true, cible, panne,
        documents, navigationsEchouees, rejeuxMoteur, abandonsRejeu, gardeRechargement: etatGarde(), appelsChunk,
        evenements, stockageRendu: stockageRendu ?? null, fournisseur: false }),
        contentType: 'application/json' }).catch(() => undefined);
      throw erreur;
    } finally {
      fini = true;
      remiseArmee = false;
      leverGarde('fin du test');
    }
  });
}
}
