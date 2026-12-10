import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildContratServiceTexte,
  CONTRAT_SERVICE_TEMPLATE_FINGERPRINT,
  CONTRAT_SERVICE_TEXTE,
  CONTRAT_SERVICE_VERSION,
  hashContratTexte,
} from './contratServiceEtablissement';

// Le serveur (fn_signer_contrat_service) ne reçoit pas le texte : il lie la
// signature à une empreinte du modèle écrite en dur dans sa définition. Le
// 04/08/2026, le texte a été modifié sans changer ni la version ni cette
// empreinte : la preuve signée aurait porté sur un texte que le signataire
// n'avait pas vu. Ces tests rendent cette dérive impossible à reproduire.

const MIGRATIONS = 'supabase/migrations';

function derniereDefinitionSignature(): { fichier: string; corps: string } {
  const fichiers = readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort();
  for (const fichier of fichiers.reverse()) {
    const sql = readFileSync(join(MIGRATIONS, fichier), 'utf8');
    const creations = [...sql.matchAll(/CREATE (?:OR REPLACE )?FUNCTION public\.fn_signer_contrat_service\(/g)];
    if (creations.length === 0) continue;
    const debut = creations[creations.length - 1].index!;
    const ouverture = sql.slice(debut).match(/AS (\$[A-Za-z0-9_]*\$)/);
    expect(ouverture, `${fichier} : corps de fn_signer_contrat_service introuvable`).not.toBeNull();
    const tag = ouverture![1];
    const corpsDebut = sql.indexOf(tag, debut) + tag.length;
    const corpsFin = sql.indexOf(tag, corpsDebut);
    expect(corpsFin, `${fichier} : corps non fermé`).toBeGreaterThan(corpsDebut);
    return { fichier, corps: sql.slice(corpsDebut, corpsFin) };
  }
  throw new Error('Aucune définition de fn_signer_contrat_service dans supabase/migrations');
}

describe('contrat de service établissement — texte, version et empreinte', () => {
  it('version v1.0.1', () => {
    expect(CONTRAT_SERVICE_VERSION).toBe('v1.0.1');
    expect(CONTRAT_SERVICE_TEXTE).toContain('**Version du contrat** : v1.0.1');
    expect(CONTRAT_SERVICE_TEXTE).toContain('**Dernière mise à jour** : 10 décembre 2026');
  });

  it('l’empreinte publiée est le sha256 du texte modèle', async () => {
    expect(await hashContratTexte(CONTRAT_SERVICE_TEXTE)).toBe(CONTRAT_SERVICE_TEMPLATE_FINGERPRINT);
    expect(CONTRAT_SERVICE_TEXTE).toBe(buildContratServiceTexte({}));
  });

  it('§ 4.3 et § 4.4 : texte exact', () => {
    expect(CONTRAT_SERVICE_TEXTE).toContain(
      "\n4.3 La commission est calculée sur la base financière validée dans la Plateforme : honoraires HT pour une mission libérale, ou rémunération brute contractuelle pour une mission salariée, majorations et indemnités incluses lorsqu'elles entrent dans cette base. Les heures retenues pour cette base sont, pauses exclues, le plus élevé du total des heures prévues et du total des heures pointées, sauf lorsque la résolution d'un litige fixe les heures. La TVA au taux en vigueur s'y ajoute ; au taux de 20 %, la commission standard de 15 % HT représente 18 % TTC. Elle est due exclusivement par l'Établissement à Jolene et ne réduit jamais la rémunération du Soignant.\n\n4.4 Le taux de commission est figé au moment de l'assignation de la mission et ne peut être modifié a posteriori sauf renégociation explicite. Le montant de la commission n'est pas figé à l'assignation : il résulte de l'application de ce taux à la base définie à l'article 4.3.\n\n4.5 ",
    );
    expect(CONTRAT_SERVICE_TEXTE).not.toContain('heures travaillées multipliées par le taux horaire');
    expect(CONTRAT_SERVICE_TEXTE).not.toContain('La commission est figée au moment');
  });

  it('le § 4.3 reprend mot pour mot l’assiette de l’article 2 des CGV', () => {
    const cgv = readFileSync('src/pages/PageCGV.tsx', 'utf8');
    const assiette = "honoraires HT pour une mission libérale, ou rémunération brute contractuelle pour une mission salariée, majorations et indemnités incluses lorsqu'elles entrent dans cette base.";
    expect(cgv).toContain(`calculés sur la base financière validée dans la Plateforme : ${assiette}`);
    expect(CONTRAT_SERVICE_TEXTE).toContain(`calculée sur la base financière validée dans la Plateforme : ${assiette}`);
  });

  it('garde : la dernière définition SQL de la RPC de signature porte la même version et la même empreinte', () => {
    const { fichier, corps } = derniereDefinitionSignature();
    const empreintes = [...corps.matchAll(/'template_fingerprint',\s*'([a-f0-9]{64})'/g)].map(m => m[1]);
    expect(empreintes, fichier).toEqual([CONTRAT_SERVICE_TEMPLATE_FINGERPRINT]);
    expect(corps, fichier).toContain(`IF p_version IS DISTINCT FROM '${CONTRAT_SERVICE_VERSION}' THEN`);
    expect(corps, fichier).toContain(`'version', '${CONTRAT_SERVICE_VERSION}',`);
    expect(corps, fichier).toContain(`(v_etab_id, '${CONTRAT_SERVICE_VERSION}', v_real_ip`);
    // L'ancienne version reçoit un refus explicite, compréhensible à l'écran.
    expect(corps, fichier).toContain("IF p_version = 'v1.0' THEN");
    expect(corps, fichier).toContain("'code', 'CONTRAT_VERSION_PERIMEE'");
    expect(corps, fichier).toContain("Cette version du contrat n''est plus proposée. Rechargez la page ; depuis l''application Android, signez le contrat sur jolene.app.");
  });
});
