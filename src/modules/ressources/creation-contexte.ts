import { parseProduct, productOf, typesOf } from './produits.ts'
import { resourceTypes, type ResourceType } from './schema.ts'

/**
 * « Nouvelle ressource » part du rayon où l'on est (recette du 01/12, ADR 096) :
 * ouverte depuis le parc d'un produit (`?type=` ou `?produit=`), elle ne
 * propose que les types de ce produit, celui du parc déjà choisi, et y ramène.
 * Sans contexte, ou avec un contexte illisible, tous les types et le parc
 * complet, comme avant.
 */
export type CreationContext = {
  /** Types proposés ; un seul : le formulaire le dit en clair, sans liste. */
  types: ResourceType[]
  /** Type choisi à l'arrivée. */
  initialType: ResourceType
  /** Le parc où l'on revient : « Annuler », et le retour de la fiche créée. */
  retour: string
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export function creationContext(params: {
  type?: string | string[]
  produit?: string | string[]
}): CreationContext {
  const type = resourceTypes.find((candidate) => candidate === first(params.type))
  if (type) return { types: typesOf(productOf(type)), initialType: type, retour: `/ressources?type=${type}` }

  const product = parseProduct(params.produit)
  if (product) {
    const types = typesOf(product)
    // Le parc se filtre par type : on revient sur celui du premier type du produit.
    return { types, initialType: types[0], retour: `/ressources?type=${types[0]}` }
  }

  return { types: [...resourceTypes], initialType: 'salle', retour: '/ressources' }
}

/** Le lien « Nouvelle ressource » d'un parc, filtré ou non. */
export function newResourceHref(type: ResourceType | undefined): string {
  return type ? `/ressources/nouvelle?type=${type}` : '/ressources/nouvelle'
}
