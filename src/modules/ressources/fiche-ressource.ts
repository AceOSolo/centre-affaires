import { tariffUnitWords } from '../facturation/produits-dolibarr.ts'
import { rateUnits, type RateUnit } from '../facturation/schema.ts'
import { formatCents, type RateCandidate } from '../facturation/tarifs.ts'
import { formulasOf, rentalFormulaUnits } from './formules.ts'
import type { ResourceType } from './schema.ts'

/**
 * Ce que la fiche d'une ressource montre de ses prix et de sa vitrine
 * (ADR 082), sans base ni Next : la page et les tests passent par ces règles.
 *
 * **La référence Dolibarr est déduite, jamais stockée** :
 * `tarif.<type>.<code de la ressource>.<unité>`, le code en minuscules. C'est
 * la convention que la route des produits lit (ADR 049,
 * `produits-dolibarr.ts`) et la clé par laquelle elle retrouve la ressource
 * (`lower(code)`). Changer la référence, c'est changer le code de la
 * ressource à l'écran « Modifier », puis la référence des produits dans
 * Dolibarr — comme les contrats reçus de Dolibarr, qui désignent eux aussi la
 * ressource par son code (ADR 066).
 */

/** Mot de chaque unité dans une référence : `demi-journee` pour la demi-journée. */
export const tariffUnitWordOf = Object.fromEntries(
  Object.entries(tariffUnitWords).map(([word, unit]) => [unit, word]),
) as Record<RateUnit, string>

/**
 * Le code de la ressource tel qu'il s'écrit dans la référence : en
 * minuscules, comme la route met en minuscules la référence reçue.
 */
export const tariffRefSegment = (code: string) => code.trim().toLowerCase()

/** Référence d'un prix propre à la ressource : `tarif.salle.sal-mb.journee`. */
export const resourceTariffRef = (type: ResourceType, code: string, unit: RateUnit) =>
  `tarif.${type}.${tariffRefSegment(code)}.${tariffUnitWordOf[unit]}`

/** Référence d'un prix qui vaut pour tout le type : `tarif.salle.journee`. */
export const typeTariffRef = (type: ResourceType, unit: RateUnit) => `tarif.${type}.${tariffUnitWordOf[unit]}`

/**
 * Le début commun des références de la ressource : `tarif.salle.sal-mb.`.
 * Jamais de `<unité>` à l'écran (recette du 11/12) : la fiche donne la liste
 * entière, unité par unité, à copier.
 */
export const resourceTariffPrefix = (type: ResourceType, code: string) => `tarif.${type}.${tariffRefSegment(code)}.`

/**
 * Pourquoi ce code ne peut pas servir de référence Dolibarr ; `undefined`
 * s'il le peut. Un point couperait la référence en un morceau de trop : la
 * route la refuserait comme illisible.
 */
export function tariffRefProblem(code: string): string | undefined {
  if (tariffRefSegment(code).includes('.')) {
    return `Le code « ${code} » contient un point : Dolibarr ne pourra pas lui envoyer de prix propre. Choisissez un code sans point (« S-101 » plutôt que « S.101 »).`
  }
  return undefined
}

/**
 * Unités où se vend d'habitude chaque type (recette du 11/12) : celles que la
 * fiche montre même sans prix reçu, pour dire quelles références créer dans
 * Dolibarr. Un bureau réglé par formules (ADR 076) suit ses formules.
 */
export const usualTariffUnits: Record<ResourceType, readonly RateUnit[]> = {
  salle: ['hour', 'half_day', 'day'],
  bureau: ['hour', 'half_day', 'day', 'week', 'month'],
  vehicule: ['day', 'week'],
  materiel: ['day', 'week'],
  casier: ['month'],
  boite_aux_lettres: ['month'],
}

/** « toutes les salles » : ce que couvre un prix du type, dans une phrase. */
export const wholeTypeLabels: Record<ResourceType, string> = {
  salle: 'toutes les salles',
  bureau: 'tous les bureaux',
  vehicule: 'tous les véhicules',
  materiel: 'tout le matériel',
  casier: 'tous les casiers',
  boite_aux_lettres: 'toutes les boîtes aux lettres',
}

/** D'où vient le prix d'une unité : le sien, celui du type, ou aucun encore. */
export type TariffState = 'own' | 'type' | 'none'

/** Le prix d'une ressource pour une unité : le sien s'il en a un, sinon celui de son type. */
export type TariffLine = {
  unit: RateUnit
  /** Référence Dolibarr du prix propre à la ressource. */
  resourceRef: string
  /** Référence Dolibarr du prix du type. */
  typeRef: string
  /** Prix propre, en centimes HT ; nul sans prix propre. */
  resourceCents: number | null
  /** Prix du type, en centimes HT ; nul sans prix du type. */
  typeCents: number | null
  state: TariffState
}

type PricedResource = { id: string; resourceType: ResourceType; code: string; attributes?: unknown }

/**
 * Unités proposées par la ressource, de l'heure au mois : ses formules si
 * c'est un bureau qui en a (plus celles où elle a déjà un prix propre), sinon
 * les unités habituelles de son type et toute unité qui a déjà un prix pour
 * elle ou pour son type — rien de reçu n'est caché.
 */
export function offeredTariffUnits(resource: PricedResource, items: readonly RateCandidate[]): RateUnit[] {
  const formulas = formulasOf(resource)
  const ofType = items.filter((item) => item.resourceType === resource.resourceType)
  const own = ofType.filter((item) => item.resourceId === resource.id).map((item) => item.unit)
  const wanted: readonly RateUnit[] =
    formulas.length > 0
      ? [...formulas.map((formula) => rentalFormulaUnits[formula]), ...own]
      : [
          ...usualTariffUnits[resource.resourceType],
          ...own,
          ...ofType.filter((item) => item.resourceId === null).map((item) => item.unit),
        ]
  return rateUnits.filter((unit) => wanted.includes(unit))
}

/**
 * Les prix de la ressource dans la grille par défaut, une ligne par unité
 * proposée (`offeredTariffUnits`), **même sans prix** : la ligne dit alors
 * quelle référence créer. Le prix propre l'emporte, comme à la réservation
 * (`pickRateItem`).
 */
export function tariffLines(resource: PricedResource, items: readonly RateCandidate[]): TariffLine[] {
  const ofType = items.filter((item) => item.resourceType === resource.resourceType)
  return offeredTariffUnits(resource, items).map((unit) => {
    const own = ofType.find((item) => item.unit === unit && item.resourceId === resource.id)
    const shared = ofType.find((item) => item.unit === unit && item.resourceId === null)
    return {
      unit,
      resourceRef: resourceTariffRef(resource.resourceType, resource.code, unit),
      typeRef: typeTariffRef(resource.resourceType, unit),
      resourceCents: own?.amountCents ?? null,
      typeCents: shared?.amountCents ?? null,
      state: own ? 'own' : shared ? 'type' : 'none',
    }
  })
}

/** L'état d'une ligne, en clair : « Prix reçu : 130,00 € HT ». */
export function tariffStateText(line: TariffLine, currency = 'EUR'): string {
  if (line.state === 'own') return `Prix reçu : ${formatCents(line.resourceCents ?? 0, currency)} HT`
  if (line.state === 'type') return `Prix du type appliqué : ${formatCents(line.typeCents ?? 0, currency)} HT`
  return 'Pas encore de prix'
}

/** L'état du prix du type pour la même unité : « Prix reçu : 130,00 € HT ». */
export function typeTariffStateText(line: TariffLine, currency = 'EUR'): string {
  return line.typeCents === null ? 'Pas encore de prix' : `Prix reçu : ${formatCents(line.typeCents, currency)} HT`
}

/**
 * Ce que la fiche dit en tête de ses prix, sur la connexion au CRM : rien si
 * des produits arrivent ; sinon pourquoi aucun prix ne peut venir.
 */
export type TariffSourceNotice =
  | { kind: 'ok'; lastReceivedAt: Date }
  | { kind: 'not_connected' }
  | { kind: 'flow_off'; crm: string }
  | { kind: 'never'; crm: string }

export function tariffSourceNotice(input: {
  configured: boolean
  crm: string
  productsEnabled: boolean
  lastReceivedAt: Date | undefined
}): TariffSourceNotice {
  if (!input.configured) return { kind: 'not_connected' }
  if (!input.productsEnabled) return { kind: 'flow_off', crm: input.crm }
  if (!input.lastReceivedAt) return { kind: 'never', crm: input.crm }
  return { kind: 'ok', lastReceivedAt: input.lastReceivedAt }
}

/**
 * Types de ressource qui ont une vitrine sur le site : salles, bureaux,
 * camion, matériel. Un casier ne s'annonce pas (`listings`), une boîte aux
 * lettres se vend par la domiciliation.
 */
export const showcasedTypes: readonly ResourceType[] = ['salle', 'bureau', 'vehicule', 'materiel']

/**
 * La fiche gère les photos et vidéos d'une ressource vivante qui a une
 * vitrine, ou qui a déjà une annonce (créée depuis l'écran des annonces).
 */
export function showsMediaOnResource(type: ResourceType, hasListing: boolean, archived: boolean): boolean {
  return !archived && (hasListing || showcasedTypes.includes(type))
}
