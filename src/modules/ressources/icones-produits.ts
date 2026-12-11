import { BuildingIcon, CarIcon, MapPinIcon, TvIcon, UsersIcon } from '../../components/ui/icons.tsx'
import { productOf, type ProductKey } from './produits.ts'
import type { ResourceType } from './schema.ts'

/**
 * L'icône de chaque service vendu (recette du 11/12, lot 2) : une seule table,
 * reprise partout où un service se reconnaît d'un coup d'œil — le choix du
 * service sur la page publique, « Mes réservations ». Décorative : le nom du
 * type ou du service est toujours écrit à côté.
 */
export const productIcons = {
  salles: UsersIcon,
  bureaux: BuildingIcon,
  domiciliation: MapPinIcon,
  vehicules: CarIcon,
  materiel: TvIcon,
} as const satisfies Record<ProductKey, typeof BuildingIcon>

/** Icône du service auquel appartient un type de ressource. */
export function resourceTypeIcon(type: ResourceType): typeof BuildingIcon {
  return productIcons[productOf(type).key]
}
