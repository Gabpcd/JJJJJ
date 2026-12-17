import { useParams } from 'react-router-dom';
import { SEOHead } from '@/components/SEOHead';
import { SEOPageLayout } from '@/components/SEOPageLayout';
import { ContenuSEO } from '@/components/ContenuSEO';
import { PageSEOIntrouvable } from '@/components/PageSEOIntrouvable';
import { TYPES_ETABLISSEMENT_SEO } from '@/lib/seo-contenu/etablissements';
import { METIERS_RECRUTEMENT_SEO } from '@/lib/seo-contenu/recrutement-metiers';
import { ANCRE_RAPPEL, CTA_ETRE_RAPPELE, CTA_PUBLIER_MISSION } from '@/lib/seo-contenu/rappel';
import { cheminEtablissement, jsonLdPage, metaEtablissement, metaRecrutementMetier, resoudreEtablissement, resoudreRecrutementMetier, urlAbsolue } from '@/lib/seo-routes';

/**
 * /recruter-soignants/:type — une page par type d'établissement (EHPAD, clinique, hôpital
 * public, soins à domicile, handicap) ou par métier recherché (infirmier, aide-soignant).
 * Tout le texte vient de `seo-routes` : le HTML statique et la page rendue sont identiques
 * par construction.
 */
export default function RecruterTypeLanding() {
  const { type } = useParams<{ type: string }>();
  const etablissement = resoudreEtablissement(type);
  const metier = etablissement ? null : resoudreRecrutementMetier(type);

  // Slug inconnu : page noindex et liens vers les types connus (pas de soft-404 indexable).
  if (!etablissement && !metier) {
    return (
      <PageSEOIntrouvable
        titre="Page non référencée"
        liens={[
          { href: '/recruter-soignants', label: 'Recruter des soignants' },
          ...TYPES_ETABLISSEMENT_SEO.map((t) => ({ href: cheminEtablissement(t.slug), label: t.nom })),
          ...METIERS_RECRUTEMENT_SEO.map((m) => ({ href: cheminEtablissement(m.slug), label: m.h1 })),
        ]}
      />
    );
  }

  const meta = etablissement ? metaEtablissement(etablissement) : metaRecrutementMetier(metier!);
  return (
    <>
      <SEOHead title={meta.title} description={meta.description} url={urlAbsolue(meta.path)} jsonLd={jsonLdPage(meta)} />
      <SEOPageLayout heroTitle={meta.h1} heroSubtitle={meta.intro[0]} ctaText={CTA_PUBLIER_MISSION} ctaHref="/inscription/etablissement"
        ctaSecondaire={{ texte: CTA_ETRE_RAPPELE, href: `#${ANCRE_RAPPEL}` }}>
        <ContenuSEO page={meta} />
      </SEOPageLayout>
    </>
  );
}
