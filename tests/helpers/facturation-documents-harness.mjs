import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';
import * as pdfLib from 'pdf-lib';
import { createClient } from '@supabase/supabase-js';
import { DOMParser } from '@xmldom/xmldom';
import { chargerClesSupabase } from './cles-supabase-modules.mjs';
const fontkit = createRequire(import.meta.url)('@pdf-lib/fontkit');

export const ids = Object.freeze({
  mission: 'f1300003-3000-4000-8000-000000000003',
  facture: 'f1300004-4000-4000-8000-000000000004',
  avoir: 'f1300005-5000-4000-8000-000000000005',
  remplacement: 'f1300007-7000-4000-8000-000000000007',
  commission: 'f1300006-6000-4000-8000-000000000006',
  soignant: '11111111-1111-4111-8111-111111111111',
  etab: '22222222-2222-4222-8222-222222222222',
});
const root = new URL('../../', import.meta.url);
const origin = 'http://127.0.0.1:8904';
const secretFictif = 'service-role-recette-sans-acces';
const instant = '2026-09-30T10:00:00.000Z';
export const sha256 = value => createHash('sha256').update(value).digest('hex');

// Execute the whole current Edge module, never a copied/extracted renderer.
// Only Deno's host boundary and the Supabase client's HTTP transport change.
function chargerHandler(fetchFictif, logs, pannePolice) {
  let handler;
  const env = Object.freeze({ SUPABASE_URL: origin, SUPABASE_SERVICE_ROLE_KEY: secretFictif,
    SUPABASE_ANON_KEY: 'anon-recette-sans-acces', JOLENE_SIRET: '00000000000000',
    CRON_AUTOMATIONS_SECRET: undefined, CRON_SECRET: undefined, SUPABASE_SECRET_KEY: undefined,
    SB_SECRET_KEY: undefined, SUPABASE_SECRET_KEYS: undefined });
  const modules = new Map();
  class DateFixe extends Date {
    constructor(...args) { super(...(args.length ? args : [instant])); }
    static now() { return Date.parse(instant); }
  }
  const contexte = {
    Request, Response, Headers, Blob, FormData, URL, URLSearchParams, TextEncoder, TextDecoder,
    Uint8Array, ArrayBuffer, atob, crypto: webcrypto, Date: DateFixe,
    console: Object.fromEntries(['log', 'warn', 'error'].map(level => [level, (...args) => logs.push({ level, message: args.join(' ') })])),
    Deno: { env: { get(name) { assert(Object.hasOwn(env, name), `Unknown env: ${name}`); return env[name]; } },
      serve(fn) { assert.equal(handler, undefined); handler = fn; } },
    fetch() { throw new Error('Direct network forbidden'); },
  };
  function charger(relative) {
    assert(['supabase/functions/generate-invoice/index.ts', 'supabase/functions/_shared/cors.ts',
      'supabase/functions/_shared/cron-service-auth.ts',
      'supabase/functions/_shared/rate-limit.ts', 'supabase/functions/generate-invoice/fonts.ts',
      'supabase/functions/generate-invoice/fonts/noto-sans-data.ts'].includes(relative), `Unknown module: ${relative}`);
    if (modules.has(relative)) return modules.get(relative);
    const module = { exports: {} }; modules.set(relative, module.exports);
    const source = readFileSync(new URL(relative, root), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const requireFerme = name => {
      if (name === 'npm:pdf-lib@1.17.1') return pdfLib;
      if (name === 'npm:@pdf-lib/fontkit@1.1.1') return { default: fontkit };
      if (name === './fonts.ts') return charger('supabase/functions/generate-invoice/fonts.ts');
      if (name === './fonts/noto-sans-data.ts') {
        const assets = charger('supabase/functions/generate-invoice/fonts/noto-sans-data.ts');
        if (!pannePolice) return assets;
        // Fault only the asset boundary, never the real decoder or generator.
        const key = pannePolice.startsWith('gras') ? 'NOTO_BOLD_BASE64' : 'NOTO_REGULAR_BASE64';
        return { ...assets, [key]: pannePolice.endsWith('absente') ? '' : 'AA==' };
      }
      if (name === 'npm:@supabase/supabase-js@2.99.2') return { createClient(url, key, options) {
        assert.equal(url, origin); assert.equal(key, secretFictif);
        return createClient(url, key, { ...options, global: { ...options?.global, fetch: fetchFictif } });
      } };
      if (name === '../_shared/cors.ts') return charger('supabase/functions/_shared/cors.ts');
      if (name === '../_shared/cron-service-auth.ts') return charger('supabase/functions/_shared/cron-service-auth.ts');
      if (name === '../_shared/rate-limit.ts') return charger('supabase/functions/_shared/rate-limit.ts');
      if (name === '../_shared/cles-supabase.ts') return chargerClesSupabase(env);
      throw new Error(`Import forbidden: ${name}`);
    };
    // Keep one JS realm: pdf-lib checks Array with instanceof. Isolate IO via
    // lexical host arguments, without replacing Array or rewriting the source.
    new vm.Script(`(function(require,module,exports,${Object.keys(contexte).join(',')}){${compiled}\n})`, { filename: fileURLToPath(new URL(relative, root)) })
      .runInThisContext()(requireFerme, module, module.exports, ...Object.values(contexte));
    return module.exports;
  }
  charger('supabase/functions/generate-invoice/index.ts');
  assert.equal(typeof handler, 'function');
  return handler;
}

export function creerBanc({ bornesFacturation = null, erreurHistorique = false, panneXml = false, pagination = false, unicode = false, pannePolice = '', pannePrecedente = '', numeroFacture = 'F1-HONORAIRE-SEMAINE', apresReservation = null, reservationConcurrenteEmise = false, numeroAvoir = 'F1-AVOIR-PARTIEL', numeroRemplacement = 'F1-RECTIFICATIVE-SEMAINE' } = {}) {
  const documents = new Map(), factures = [], versions = [], appels = [], lecturesAuth = [], inconnus = [], logs = [];
  const baux = new Map(), emissions = [];
  const pannes = { xml: panneXml, perdreReponseFinale: false };
  const acquerir = f => { const b = { token: webcrypto.randomUUID(), actif: true, resultat: null }; baux.set(f.id, b); f.statut = 'EN_GENERATION'; return b; };
  const soignant = { id: ids.soignant, prenom: 'Élodie', nom: pagination ? "L'Été de la Vallée de Saint-Martin" : "L'Été", profession: 'IDE',
    numero_rpps: '00000000001', siret_liberal: '11111111111111', email: 'camille@example.invalid',
    adresse_rue: '1 rue Fictive', adresse_code_postal: '75001', adresse_ville: 'Paris',
    mandat_facturation_signe: true, mandat_facturation_version: '1.4', statut_tva_honoraires: 'FRANCHISE_EN_BASE' };
  const etablissement = { id: ids.etab, nom: 'Clinique fictive F1 & Santé', siret: '22222222222222',
    adresse_rue: '2 rue Fictive', adresse_code_postal: '75002', adresse_ville: 'Paris', est_secteur_public: false };
  if (unicode) {
    soignant.prenom = 'Łukasz İpek'; soignant.nom = pagination ? "D'Été de la Vallée de Saint-Martin" : "D'Été";
    soignant.adresse_rue = '1 rue Αλέξανδρος';
    etablissement.nom = 'Clinique fictive Жанна & Santé';
  }
  const mission = { id: ids.mission, intitule: 'Mission hebdomadaire fictive F1', service: 'Simulation',
    soignant_assigne_id: ids.soignant, etablissement_id: ids.etab, statut: 'EN_COURS', type_contrat_applique: 'LIBERAL',
    strategie_facturation: 'HEBDO_ET_FINALE', debut_le: '2026-09-21T08:00:00Z', fin_le: '2026-10-04T12:00:00Z',
    duree_heures: 8, taux_horaire_base: 20, total_brut: 160, net_a_payer: 160, montant_commission_ht: 24,
    nature_tva_prestation: 'SOIN_THERAPEUTIQUE_EXONERE', nature_tva_confirmee_soignant: 'SOIN_THERAPEUTIQUE_EXONERE',
    nature_tva_confirmee_par: ids.soignant, statut_validation_tva: 'CONFIRMEE' };
  if (pagination) mission.intitule += ` ${'Renfort de soins et suivi de la période fictive. '.repeat(46)}`;
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchFictif = async (input, init) => {
    const req = new Request(input, init), url = new URL(req.url), path = url.pathname;
    const appel = { method: req.method, path, query: url.search };
    appels.push(appel);
    try {
      assert.equal(url.origin, origin, 'Cloud/provider origin forbidden');
      assert.equal(req.headers.get('authorization'), `Bearer ${secretFictif}`);
      if (path.startsWith('/storage/v1/object/jolene-documents/') && req.method === 'POST') {
        const key = decodeURIComponent(path.slice('/storage/v1/object/jolene-documents/'.length));
        assert.match(key, /^(invoices|avoirs)\/[^/]+\/[^/]+\/[0-9a-f-]+\.(pdf|xml)$/);
        assert.equal(req.headers.get('x-upsert'), 'false');
        assert(!documents.has(key));
        const form = await req.formData(), file = form.get(''); assert(file instanceof Blob);
        if (pannes.xml && key.endsWith('.xml')) return json({ message: 'XML storage failure' }, 500);
        documents.set(key, { bytes: Buffer.from(await file.arrayBuffer()), contentType: file.type });
        return json({ Key: `jolene-documents/${key}` });
      }
      const body = req.method === 'GET' ? null : await req.json();
      if (body !== null) appel.body = structuredClone(body);
      if (path.startsWith('/rest/v1/rpc/') && req.method === 'POST') {
        const name = path.split('/').at(-1);
        switch (name) {
          case 'fn_lire_secret_cron_automations':
          case 'fn_lire_secret_cron': {
            assert.equal(path, `/rest/v1/rpc/${name}`); assert.equal(url.search, ''); assert.deepEqual(body, {});
            // Keep the full auth-read trace separately from business IO. Only
            // these two exact, validated read RPCs leave the business ledger;
            // a wrong origin/header/path/body stays recorded and fails closed.
            appels.splice(appels.indexOf(appel), 1); lecturesAuth.push(appel);
            return json(null);
          }
          case 'fn_verifier_pre_facturation': assert.equal(body.p_mission_id, ids.mission); return json({ success: true });
          case 'fn_reserver_facture_honoraires': {
            assert.equal(body.p_document.mission_id, ids.mission);
            assert(!Object.hasOwn(body.p_document, 'numero_facture')); assert(!Object.hasOwn(body.p_document, 'statut'));
            const old = factures.find(f => f.nature_correction === 'ORIGINALE');
            if (old) return json({ cree: false, facture_id: old.id, numero_facture: old.numero_facture, statut: old.statut, nature_correction: old.nature_correction });
            const f = { ...body.p_document, id: ids.facture, numero_facture: numeroFacture, statut: 'EN_GENERATION', type_document: 'FACTURE', nature_correction: 'ORIGINALE' };
            factures.push(f);
            if (apresReservation) apresReservation(f);
            if (reservationConcurrenteEmise) { f.statut = typeof reservationConcurrenteEmise === 'string' ? reservationConcurrenteEmise : 'EMISE'; return json({ cree: false, facture_id: f.id, numero_facture: f.numero_facture, statut: f.statut, nature_correction: f.nature_correction }); }
            const b = acquerir(f);
            return json({ cree: true, acquise: true, facture_id: f.id, numero_facture: f.numero_facture, token: b.token });
          }
          case 'fn_acquerir_generation_honoraires': {
            const f = factures.find(f => f.id === body.p_facture_id); assert(f);
            if (!['BROUILLON', 'EN_GENERATION', 'ERREUR_GENERATION'].includes(f.statut) || baux.get(f.id)?.actif) return json({ acquise: false, statut: f.statut, facture_id: f.id });
            const b = acquerir(f); return json({ acquise: true, token: b.token, facture_id: f.id, statut: f.statut });
          }
          case 'fn_terminer_generation_honoraires': {
            const f = factures.find(f => f.id === body.p_facture_id), b = baux.get(body.p_facture_id); assert(f);
            if (!b || b.token !== body.p_token) return json({ message: 'FACTURE_GENERATION_TOKEN_PERIME', code: '23514' }, 400);
            if (b.resultat) { if (body.p_documents) assert.deepEqual(body.p_documents, b.documents); return json(b.resultat); }
            assert.equal(f.statut, 'EN_GENERATION');
            if (body.p_documents === null) { f.statut = 'ERREUR_GENERATION'; b.actif = false; return json({ success: false }); }
            const d = body.p_documents; assert(documents.has(d.pdf_s3_key) && documents.has(d.facturx_xml_url));
            assert.equal(d.pdf_sha256, sha256(documents.get(d.pdf_s3_key).bytes)); assert.equal(d.xml_sha256, sha256(documents.get(d.facturx_xml_url).bytes));
            versions.push({ facture_honoraire_id: f.id, ...d, motif_generation: f.nature_correction === 'ORIGINALE' ? 'EMISSION_INITIALE' : 'EMISSION_DOCUMENT_CORRECTION' });
            Object.assign(f, { statut: 'EMISE', pdf_s3_key: d.pdf_s3_key, facturx_xml_url: d.facturx_xml_url });
            emissions.push(f.id); b.documents = d; b.resultat = { success: true, delai_verification_heures: 48 }; b.actif = false;
            if (pannes.perdreReponseFinale) { pannes.perdreReponseFinale = false; return json({ message: 'Réponse perdue après commit simulé' }, 503); }
            return json(b.resultat);
          }
          case 'fn_calculer_montant_periode': assert.equal(body.p_mission_id, ids.mission); if (body.p_periode_debut && erreurHistorique) return json({code:'23514',message:'FACTURATION_HISTORIQUE_A_RECONCILIER'},400); return json({ montant_ht_periode: 80, duree_periode_heures: 4, taux_horaire_base_fige: 20, borne_debut_facturation: String(mission.debut_le).slice(0,10), borne_fin_facturation: String(mission.fin_le).slice(0,10), ...(bornesFacturation || {}) });
          case 'fn_cumul_factures_mission': assert.equal(body.p_mission_id, ids.mission); return json({ cumul_ht: 0, nb_factures: 0 });
          case 'fn_param_num': assert.equal(body.p_cle, 'delai_paiement_prive_j'); return json(30);
          case 'fn_preparer_facture_commission_periode': assert(factures.some(f => f.id === body.p_facture_honoraire_id && f.type_document === 'FACTURE' && f.nature_correction === 'ORIGINALE')); return json({ facture_id: ids.commission });
          case 'fn_preparer_commission_remplacement_honoraires': assert.equal(body.p_facture_honoraire_id, ids.remplacement); return json({ facture_id: ids.commission });
          case 'fn_preparer_avoir_commission_honoraires': assert.equal(body.p_avoir_honoraires_id, ids.avoir); return json({ facture_id: ids.commission });
          default: throw new Error(`Unknown RPC ${name}`);
        }
      }
      if (path === '/functions/v1/send-email' && req.method === 'POST') {
        assert.equal(body.type, 'FACTURE_EMISE'); assert([ids.soignant, ids.etab].includes(body.destinataire_id));
        return json({ success: true, skipped: true, reason: 'fictional IO: no delivery' });
      }
      if (path.startsWith('/rest/v1/')) {
        const table = path.split('/').at(-1), id = url.searchParams.get('id')?.replace(/^eq\./, '');
        if (req.method === 'GET') {
          const data = { missions: mission, soignants: soignant, etablissements: etablissement }[table];
          if (data) { assert.equal(id, data.id); return json(data); }
          if (table === 'factures_honoraires') {
            // Fault only the real parent lookup transport; keep the renderer intact.
            if (id === ids.facture && ['numero_facture,date_emission',
              'id,numero_facture,date_emission,type_document,mission_id,soignant_id,etablissement_id'].includes(url.searchParams.get('select'))) {
              if (pannePrecedente === 'absente') return json(null);
              if (pannePrecedente === 'erreur') return json({ message: 'fixture: parent lookup unavailable' }, 500);
            }
            if (id) { const f = factures.find(f => f.id === id); assert(f); return json(f); }
            if (url.searchParams.has('facture_precedente_id')) {
              assert.equal(url.searchParams.get('facture_precedente_id'), `eq.${ids.facture}`);
              assert.equal(url.searchParams.get('select'), 'numero_facture,cree_le');
              assert.equal(url.searchParams.get('order'), 'cree_le.desc'); assert.equal(url.searchParams.get('limit'), '1');
              const f = factures.find(f => f.facture_precedente_id === ids.facture); assert(f);
              return json({ numero_facture: f.numero_facture, cree_le: instant });
            }
            assert.equal(url.searchParams.get('mission_id'), `eq.${ids.mission}`);
            if (url.searchParams.has('numero_semaine_iso') && factures.length) return json(factures.find(f => f.type_document === 'FACTURE' && f.nature_correction !== 'COMPLEMENT' && !['ANNULEE','REMPLACEE'].includes(f.statut)) || null);
            return json([]);
          }
        }
        if (req.method === 'POST' && table === 'factures_honoraires_documents') { versions.push(body); return json(null, 201); }
        if (req.method === 'POST' && ['invoice_audit_log', 'journaux_audit'].includes(table)) return json(null, 201);
        if (req.method === 'PATCH' && table === 'factures_honoraires') {
          const f = factures.find(f => f.id === id); assert(f); Object.assign(f, body); return json(null);
        }
      }
      throw new Error(`Unknown IO ${req.method} ${path}${url.search}`);
    } catch (error) { inconnus.push(String(error)); throw error; }
  };
  const handler = chargerHandler(fetchFictif, logs, pannePolice);
  const invoquer = body => handler(new Request(`${origin}/functions/v1/generate-invoice`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secretFictif}` },
    body: JSON.stringify({ ...body, service_role_reason: 'ops_test_octets_locaux' }),
  }));
  return { documents, factures, versions, appels, lecturesAuth, inconnus, logs, mission, soignant, etablissement, invoquer, baux, emissions, pannes,
    async genererFacture() { return invoquer({ mission_id: ids.mission, periode_debut: '2026-09-21', periode_fin: '2026-09-27', numero_semaine_iso: 39, annee_iso: 2026, est_facture_finale_mission: false }); },
    preparerRemplacement() {
      assert.equal(factures.length, 1);
      // Canonical SQL result represented at the IO boundary; this fixture does
      // not execute the resolver, financial triggers or any payment provider.
      const original = factures[0]; original.statut = 'REMPLACEE';
      const remplacement = { ...original, id: ids.remplacement, numero_facture: numeroRemplacement,
        type_document: 'FACTURE', facture_precedente_id: original.id, nature_correction: 'REMPLACEMENT', statut: 'BROUILLON',
        description_prestation_snapshot: `Rectification hebdomadaire : 4 heures au taux de 18 EUR${pagination ? ` — ${mission.intitule}` : ''}`,
        quantite_heures_snapshot: 4, taux_horaire_snapshot: 18,
        montant_ht: 72, montant_tva: 0, montant_ttc: 72, pdf_s3_key: null, facturx_xml_url: null };
      factures.push(remplacement); return remplacement;
    },
    async genererAvoir() {
      assert.equal(factures.length, 1);
      factures.push({ ...factures[0], id: ids.avoir, numero_facture: numeroAvoir, type_document: 'AVOIR',
        facture_precedente_id: ids.facture, nature_correction: 'AVOIR', statut: 'EN_GENERATION',
        description_prestation_snapshot: pagination ? `Correction fictive de 1 heure. ${mission.intitule}` : 'Correction fictive de 1 heure', quantite_heures_snapshot: 1,
        montant_ht: 20, montant_tva: 0, montant_ttc: 20, pdf_s3_key: null, facturx_xml_url: null });
      return invoquer({ facture_id: ids.avoir });
    },
  };
}

export function verifierXml(bytes, facture, original, vendeur = "Élodie L'Été", acheteur = 'Clinique fictive F1 & Santé') {
  const erreurs = [];
  const doc = new DOMParser({ errorHandler: { warning: m => erreurs.push(m), error: m => erreurs.push(m), fatalError: m => erreurs.push(m) } }).parseFromString(bytes.toString('utf8'), 'application/xml');
  assert.deepEqual(erreurs, []);
  const namespaces = { rsm: 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100',
    ram: 'urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100',
    udt: 'urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100',
    qdt: 'urn:un:unece:uncefact:data:standard:QualifiedDataType:100' };
  for (const element of Array.from(doc.getElementsByTagName('*'))) assert.equal(element.namespaceURI, namespaces[element.prefix], element.tagName);
  const all = name => Array.from(doc.getElementsByTagNameNS('*', name));
  const one = (parent, name) => { assert(parent, `Missing XML parent for ${name}`); const list = parent.getElementsByTagNameNS('*', name); assert.equal(list.length, 1, name); return list[0].textContent; };
  const exchanged = all('ExchangedDocument')[0]; assert(exchanged);
  assert.equal(doc.documentElement.localName, 'CrossIndustryInvoice');
  assert.equal(doc.documentElement.namespaceURI, 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100');
  assert.equal(one(exchanged, 'ID'), facture.numero_facture);
  assert.equal(one(exchanged, 'TypeCode'), facture.type_document === 'AVOIR' ? '381' : '380');
  assert.equal(one(exchanged, 'DateTimeString'), '20260930');
  assert.equal(all('InvoiceCurrencyCode')[0].textContent, 'EUR');
  assert.equal(one(all('GuidelineSpecifiedDocumentContextParameter')[0], 'ID'), 'urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:basic');
  assert.equal(one(all('DueDateDateTime')[0], 'DateTimeString'), '20261030');
  assert.equal(one(all('SpecifiedTradeProduct')[0], 'Name'), facture.description_prestation_snapshot);
  if (!original) assert.match(facture.description_prestation_snapshot, /Periode du 2026-09-21 au 2026-09-27/);
  assert.equal(one(all('SellerTradeParty')[0], 'Name'), vendeur);
  assert.equal(one(all('BuyerTradeParty')[0], 'Name'), acheteur);
  assert.equal(one(all('SellerTradeParty')[0].getElementsByTagNameNS('*', 'SpecifiedLegalOrganization')[0], 'ID'), '111111111');
  assert.equal(one(all('BuyerTradeParty')[0].getElementsByTagNameNS('*', 'SpecifiedLegalOrganization')[0], 'ID'), '222222222');
  assert.equal(all('BilledQuantity')[0].getAttribute('unitCode'), 'HUR');
  const sums = all('SpecifiedTradeSettlementHeaderMonetarySummation')[0]; assert(sums);
  assert.equal(Number(one(sums, 'TaxBasisTotalAmount')), facture.montant_ht);
  assert.equal(Number(one(sums, 'TaxTotalAmount')), facture.montant_tva);
  assert.equal(Number(one(sums, 'GrandTotalAmount')), facture.montant_ttc);
  assert.equal(Number(one(sums, 'DuePayableAmount')), facture.montant_ttc);
  assert.equal(Number(one(all('SpecifiedTradeSettlementLineMonetarySummation')[0], 'LineTotalAmount')), facture.montant_ht);
  assert.equal(Number(all('BilledQuantity')[0].textContent), facture.quantite_heures_snapshot);
  assert.equal(Number(all('NetPriceProductTradePrice')[0].getElementsByTagNameNS('*', 'ChargeAmount')[0].textContent), Number(facture.taux_horaire_snapshot));
  if (original) {
    assert.equal(one(all('InvoiceReferencedDocument')[0], 'IssuerAssignedID'), original.numero_facture);
    assert.equal(one(all('InvoiceReferencedDocument')[0], 'DateTimeString'), original.date_emission.replaceAll('-', ''));
  } else assert.equal(all('InvoiceReferencedDocument').length, 0);
  const mention = all('IncludedNote').map(note => one(note, 'Content')).find(value => value.startsWith('Facture emise par JOLENE SASU'));
  assert(mention);
  return { numero: facture.numero_facture, type: facture.type_document === 'AVOIR' ? '381' : '380', ht: facture.montant_ht, tva: facture.montant_tva, ttc: facture.montant_ttc, mention };
}

export async function genererDocuments(options = {}) {
  const banc = creerBanc(options);
  const correction = () => {
    if (!options.remplacement) return banc.genererAvoir();
    const facture = banc.preparerRemplacement();
    return banc.invoquer({ facture_id: facture.id });
  };
  for (const generate of [() => banc.genererFacture(), correction]) {
    const response = await generate(), body = await response.json();
    assert.deepEqual(banc.inconnus, []); assert.equal(response.status, 200, JSON.stringify(body)); assert.equal(body.success, true);
  }
  assert.equal(banc.documents.size, 4); assert.equal(banc.versions.length, 2);
  for (const [index, facture] of banc.factures.entries()) {
    const pdf = banc.documents.get(facture.pdf_s3_key), xml = banc.documents.get(facture.facturx_xml_url);
    assert.equal(pdf.contentType, 'application/pdf'); assert.equal(xml.contentType, 'application/xml');
    assert.equal(pdf.bytes.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await pdfLib.PDFDocument.load(pdf.bytes)).getPageCount(), options.pagination ? 2 : 1);
    assert.equal(banc.versions[index].facture_honoraire_id, facture.id);
    assert.equal(banc.versions[index].pdf_s3_key, facture.pdf_s3_key);
    assert.equal(banc.versions[index].facturx_xml_url, facture.facturx_xml_url);
    assert.equal(banc.versions[index].pdf_sha256, sha256(pdf.bytes));
    assert.equal(banc.versions[index].xml_sha256, sha256(xml.bytes));
    verifierXml(xml.bytes, facture, index ? banc.factures[0] : undefined, `${banc.soignant.prenom} ${banc.soignant.nom}`, banc.etablissement.nom);
  }
  return banc;
}
