import type { ResourceStatus, ResourceType } from './schema.ts'
import { dolibarrProductFields, dolibarrQuantityFields } from './attributs.ts'
import { describeFormulas, isRentalFormula } from './formules.ts'

/**
 * Libellés d'affichage. Séparés des valeurs stockées : celles-ci sont des
 * identifiants de base, elles ne changent pas quand le vocabulaire du centre
 * change.
 */
export const resourceTypeLabels: Record<ResourceType, string> = {
  salle: 'Salle de réunion',
  bureau: 'Bureau',
  casier: 'Casier',
  vehicule: 'Véhicule',
  boite_aux_lettres: 'Boîte aux lettres',
  materiel: 'Matériel',
}

/** Le type comme famille de produits, sur le site public : « Nos bureaux ». */
export const resourceTypePluralLabels: Record<ResourceType, string> = {
  salle: 'Salles de réunion',
  bureau: 'Bureaux',
  casier: 'Casiers',
  vehicule: 'Véhicules',
  boite_aux_lettres: 'Domiciliation',
  materiel: 'Matériel en location',
}

export const resourceStatusLabels: Record<ResourceStatus, string> = {
  active: 'En service',
  maintenance: 'En maintenance',
  retired: 'Retirée du parc',
}

/**
 * La maintenance est le seul état qui sort des bleus : une ressource
 * indisponible est une alerte de fonctionnement, cas que la charte autorise
 * pour l'UI state. Retirée et en service restent sur la palette.
 */
export const resourceStatusStyles: Record<ResourceStatus, string> = {
  active: 'bg-primary text-primary-foreground',
  maintenance: 'bg-warning/15 text-warning-foreground',
  retired: 'bg-muted text-muted-foreground',
}

/** Rend les champs JSON lisibles sans connaître le type à l'avance. */
export function describeAttributes(attributes: Record<string, unknown>): string {
  const labels: Record<string, (value: unknown) => string> = {
    // Format français : une superficie de 12,5 m² ne s'écrit pas « 12.5 ».
    superficieM2: (value) => `${Number(value).toLocaleString('fr-FR')} m²`,
    postes: (value) => `${value} poste${Number(value) > 1 ? 's' : ''}`,
    numero: (value) => `n° ${value}`,
    taille: (value) => `taille ${value}`,
    immatriculation: (value) => String(value),
    kilometrage: (value) => `${Number(value).toLocaleString('fr-FR')} km`,
    places: (value) => `${value} place${Number(value) > 1 ? 's' : ''}`,
    equipements: (value) => (Array.isArray(value) ? value.join(', ') : String(value)),
    // Un appareil (ADR 062) : « Télévision · Samsung · QE55 · n° de série X ».
    nature: (value) => String(value),
    marque: (value) => String(value),
    modele: (value) => String(value),
    numeroSerie: (value) => `n° de série ${value}`,
    accessoires: (value) => `avec ${Array.isArray(value) ? value.join(', ') : String(value)}`,
    // Un bureau (ADR 076) : « Open space », « à la journée, au mois ».
    agencement: (value) => String(value),
    formules: (value) => (Array.isArray(value) ? describeFormulas(value.filter(isRentalFormula)) : ''),
    // Capacités d'une salle par configuration (ADR 087) : la plus grande.
    capacites: (value) => {
      const counts = Object.values(value && typeof value === 'object' ? value : {}).filter((count): count is number => Number.isInteger(count))
      return counts.length > 0 ? `jusqu’à ${Math.max(...counts)} pers.` : ''
    },
  }

  // Les identifiants Dolibarr sont un réglage interne : ce résumé se lit aussi en public.
  const internal = new Set<string>([...Object.values(dolibarrProductFields), ...Object.values(dolibarrQuantityFields)])

  return Object.entries(attributes)
    .filter(([key]) => !internal.has(key))
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .filter(([, value]) => !(Array.isArray(value) && value.length === 0))
    .map(([key, value]) => labels[key]?.(value) ?? `${key} : ${String(value)}`)
    .join(' · ')
}

/** Jours de la semaine, en numérotation ISO : 1 = lundi … 7 = dimanche. */
export const weekdayLabels: Record<number, string> = {
  1: 'Lundi',
  2: 'Mardi',
  3: 'Mercredi',
  4: 'Jeudi',
  5: 'Vendredi',
  6: 'Samedi',
  7: 'Dimanche',
}

export const weekdays = [1, 2, 3, 4, 5, 6, 7] as const

/** « 09:00 » — les heures sont stockées en `time`, donc « 09:00:00 ». */
export function formatWallTime(time: string): string {
  return time.slice(0, 5)
}
