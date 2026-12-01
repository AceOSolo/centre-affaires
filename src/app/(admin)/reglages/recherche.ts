import type { ReglagesLink } from './sections.ts'

/**
 * Forme comparable d'un texte pour la recherche : minuscules, sans accents ni
 * apostrophes (`É` comme `e`, `’` comme une espace).
 */
export function normaliserRecherche(texte: string): string {
  return texte
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('fr-FR')
    .replace(/[’'`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Filtre de la barre de recherche de Réglages (ADR 100) : chaque mot tapé doit
 * se trouver, même en morceau, dans le libellé, la phrase, les mots-clés ou le
 * titre du groupe du réglage — sans tenir compte des majuscules ni des
 * accents. Une recherche vide rend les groupes tels quels ; un groupe sans
 * réglage trouvé disparaît.
 */
export function chercherReglages<
  L extends Pick<ReglagesLink, 'label' | 'description' | 'motsCles'>,
  S extends { title: string; links: readonly L[] },
>(sections: readonly S[], recherche: string): S[] {
  const mots = normaliserRecherche(recherche).split(' ').filter(Boolean)
  if (mots.length === 0) return [...sections]
  return sections
    .map((section) => ({
      ...section,
      links: section.links.filter((link) => {
        const texte = normaliserRecherche(
          [section.title, link.label, link.description, ...(link.motsCles ?? [])].join(' '),
        )
        return mots.every((mot) => texte.includes(mot))
      }),
    }))
    .filter((section) => section.links.length > 0)
}
