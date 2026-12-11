import { productOf, type ProductKey } from '../ressources/produits.ts'
import type { ResourceType } from '../ressources/schema.ts'

/**
 * Les mots du début et de la fin d'une réservation, selon le produit
 * (recette du 11/12, lot 1). « Arrivée » et « Départ » se lisaient à l'envers
 * pour un véhicule : on part avec lui au début, on le rend à la fin.
 *
 * - `start` / `end` : le titre du groupe (« Arrivée », « Départ ») ;
 * - `startShort` / `endShort` : la même chose en un mot, devant une date ;
 * - `ofStart` / `ofEnd` : le complément (« Jour d’arrivée », « Heure de retour ») ;
 * - `theStart` / `theEnd` : le nom avec son article (« l’arrivée », « le retour »).
 */
export type PeriodWords = {
  start: string
  end: string
  startShort: string
  endShort: string
  ofStart: string
  ofEnd: string
  theStart: string
  theEnd: string
  /** « un départ », « une fin » : ce qu'on choisit plus tôt. */
  anEnd: string
}

const spaceWords: PeriodWords = {
  start: 'Arrivée',
  end: 'Départ',
  startShort: 'Arrivée',
  endShort: 'Départ',
  ofStart: 'd’arrivée',
  ofEnd: 'de départ',
  theStart: 'l’arrivée',
  theEnd: 'le départ',
  anEnd: 'un départ',
}

/** Un jeu de mots par produit ; la domiciliation n'a pas de période et garde ceux des espaces. */
export const periodWordsByProduct: Record<ProductKey, PeriodWords> = {
  salles: spaceWords,
  bureaux: spaceWords,
  domiciliation: spaceWords,
  vehicules: {
    start: 'Départ',
    end: 'Retour',
    startShort: 'Départ',
    endShort: 'Retour',
    ofStart: 'de départ',
    ofEnd: 'de retour',
    theStart: 'le départ',
    theEnd: 'le retour',
    anEnd: 'un retour',
  },
  materiel: {
    start: 'Début de la location',
    end: 'Fin de la location',
    startShort: 'Début',
    endShort: 'Fin',
    ofStart: 'de début',
    ofEnd: 'de fin',
    theStart: 'le début',
    theEnd: 'la fin',
    anEnd: 'une fin',
  },
}

/** Les mots des espaces : la valeur par défaut, quand le produit n'est pas connu. */
export const DEFAULT_PERIOD_WORDS = spaceWords

export function periodWordsFor(type: ResourceType | undefined): PeriodWords {
  return type ? periodWordsByProduct[productOf(type).key] : DEFAULT_PERIOD_WORDS
}

/** Une phrase commence par une majuscule : « L’arrivée », « Le retour ». */
export function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase('fr-FR') + text.slice(1)
}

/** Noms des champs de la période, pour le résumé des erreurs : « Heure de retour »… */
export function periodFieldLabels(words: PeriodWords): Record<'startTime' | 'endDate' | 'endTime' | 'count', string> {
  return {
    startTime: `Heure ${words.ofStart}`,
    endDate: `Jour ${words.ofEnd}`,
    endTime: `Heure ${words.ofEnd}`,
    count: `Jour ${words.ofEnd}`,
  }
}
