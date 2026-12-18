import { afterEach, describe, expect, it } from 'vitest';
import { attributionInscription, attributionPourMetadonnees, captureAttribution, getAttribution } from './attribution';

afterEach(() => { localStorage.clear(); window.history.replaceState(null, '', '/'); });

describe('attribution : page d\'arrivée', () => {
  it('mémorise landing_path avec la première source significative', () => {
    window.history.replaceState(null, '', '/emploi-soignant/paris/aide-soignant?utm_source=newsletter&utm_campaign=test');
    captureAttribution();
    expect(getAttribution()).toMatchObject({ utm_source: 'newsletter', utm_campaign: 'test', landing_path: '/emploi-soignant/paris/aide-soignant' });
  });

  it('ne remplace pas la première source par une navigation ultérieure', () => {
    window.history.replaceState(null, '', '/emploi-soignant/lyon?utm_source=a');
    captureAttribution();
    window.history.replaceState(null, '', '/inscription/soignant?utm_source=seo&utm_content=paris-aide-soignant');
    captureAttribution();
    expect(getAttribution()).toMatchObject({ utm_source: 'a', landing_path: '/emploi-soignant/lyon' });
  });

  it('arrivée directe sans signal : rien n\'est verrouillé', () => {
    window.history.replaceState(null, '', '/emploi-soignant/paris');
    captureAttribution();
    expect(getAttribution()).toEqual({});
  });
});

describe('attribution : lien de confirmation ouvert dans un autre navigateur', () => {
  const prospection = '/recruter-soignants?utm_source=prospection&utm_medium=email&utm_campaign=ehpad-test&utm_content=v1';

  it('la prospection capturée à l\'arrivée part dans les métadonnées du compte', () => {
    window.history.replaceState(null, '', prospection);
    captureAttribution();
    expect(attributionPourMetadonnees()).toMatchObject({
      utm_source: 'prospection', utm_medium: 'email', utm_campaign: 'ehpad-test', landing_path: '/recruter-soignants',
    });
  });

  it('contre-épreuve : arrivée directe, aucune métadonnée', () => {
    window.history.replaceState(null, '', '/recruter-soignants');
    captureAttribution();
    expect(attributionPourMetadonnees()).toBeUndefined();
  });

  it('navigateur vierge : l\'attribution notée à la création du compte est reprise', () => {
    const metadonnees = { inscription_progressive: { type: 'ETABLISSEMENT' }, attribution: { utm_source: 'prospection', utm_medium: 'email', utm_campaign: 'ehpad-test' } };
    expect(getAttribution()).toEqual({});
    expect(attributionInscription(metadonnees)).toEqual({ utm_source: 'prospection', utm_medium: 'email', utm_campaign: 'ehpad-test' });
  });

  it('premier contact : la source du compte l\'emporte sur un référent capté par le second navigateur', () => {
    localStorage.setItem('jolene.attribution', JSON.stringify({ referrer: 'https://webmail.example.invalid/' }));
    const metadonnees = { attribution: { utm_source: 'prospection', utm_medium: 'email' } };
    expect(attributionInscription(metadonnees)).toEqual({ utm_source: 'prospection', utm_medium: 'email' });
  });

  it('contre-épreuve : sans métadonnée exploitable, l\'attribution locale est gardée', () => {
    localStorage.setItem('jolene.attribution', JSON.stringify({ utm_source: 'google' }));
    expect(attributionInscription({ attribution: { utm_source: '  ', autre: 'x' } })).toEqual({ utm_source: 'google' });
    expect(attributionInscription(undefined)).toEqual({ utm_source: 'google' });
  });

  it('ne garde que les champs connus, bornés', () => {
    const long = 'x'.repeat(900);
    const a = attributionInscription({ attribution: { utm_source: 'prospection', referrer: long, injecte: 'non', utm_term: 42 } });
    expect(a).toEqual({ utm_source: 'prospection', referrer: 'x'.repeat(500) });
  });
});
