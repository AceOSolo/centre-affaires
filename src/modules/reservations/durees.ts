import { productOf, products, type Product, type ProductKey } from '../ressources/produits.ts'
import type { ResourceType } from '../ressources/schema.ts'

/**
 * Durée maximale d'une demande en ligne, par produit (ADR 061).
 *
 * Elle remplace la limite de huit heures de la page publique, qui était une
 * défense : une demande en attente bloque le créneau (ADR 005), et personne ne
 * doit pouvoir bloquer le camion un mois depuis un formulaire anonyme. Elle
 * vaut pour la page publique et pour l'espace client ; l'équipe, au
 * back-office, n'en a pas.
 *
 * Elle se compte en **jours du centre touchés** par la période, fin exclue
 * (`periodDayCount`) : 1 = le jour même seulement, comme avant ; 3 = du lundi
 * au mercredi. Réglable par centre (`tenants.booking_max_days`, une valeur
 * par clé de produit), avec les valeurs ci-dessous par défaut.
 *
 * Module pur : il s'éprouve seul (`durees.test.ts`).
 */

/** Plus long réglage chiffré permis : trois mois, l'horizon de réservation par défaut. */
export const MAX_REQUEST_DAYS_LIMIT = 90

/**
 * « Sans limite » (ADR 087), tel que le réglage le range : `0`. Le jour de fin
 * se choisit alors librement, jusqu'à un an après le début — le moteur lit les
 * disponibilités jusque-là, comme pour une location au mois.
 */
export const UNLIMITED_SETTING = 0
export const UNLIMITED_REQUEST_DAYS = 366

export function isUnlimited(days: number): boolean {
  return days >= UNLIMITED_REQUEST_DAYS
}

/**
 * Valeurs par défaut : une semaine ouvrée pour une salle, une semaine pour le
 * matériel loué seul (ADR 062) ; **sans limite** pour un bureau et pour le
 * camion (recette du 27/11, ADR 087). `null` : le produit ne se réserve pas
 * sur une période (la domiciliation se souscrit).
 *
 * `Record` exhaustif : un produit ajouté à `produits.ts` (le matériel, lot 6)
 * doit dire ici s'il se réserve sur plusieurs jours, et jusqu'où.
 */
export const defaultMaxRequestDays: Record<ProductKey, number | null> = {
  salles: 5,
  bureaux: UNLIMITED_SETTING,
  domiciliation: null,
  vehicules: UNLIMITED_SETTING,
  materiel: 7,
}

/** Ce que le centre a réglé (`tenants.booking_max_days`) : clé de produit → jours, 0 pour « sans limite ». */
export type MaxRequestDaysSettings = Partial<Record<string, number>>

export function isValidMaxRequestDays(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= UNLIMITED_SETTING && (value as number) <= MAX_REQUEST_DAYS_LIMIT
}

/** Un réglage rangé en jours d'affilée : « sans limite » devient le plafond technique d'un an. */
function settingDays(value: number): number {
  return value === UNLIMITED_SETTING ? UNLIMITED_REQUEST_DAYS : value
}

/** Produits qui se réservent sur une période, dans l'ordre du menu. */
export function periodProducts(): Product[] {
  return products.filter((product) => defaultMaxRequestDays[product.key] !== null)
}

/**
 * Jours d'affilée qu'une demande en ligne peut couvrir pour ce produit : le
 * réglage du centre s'il est lisible, sinon la valeur par défaut. Un produit
 * qui ne se réserve pas sur une période répond 1 : le jour même.
 */
export function maxRequestDays(settings: MaxRequestDaysSettings | null | undefined, product: ProductKey): number {
  const fallback = defaultMaxRequestDays[product]
  if (fallback === null) return 1
  const set = settings?.[product]
  return settingDays(isValidMaxRequestDays(set) ? set : fallback)
}

/**
 * Bureaux et camion : dates souples (ADR 087). Une fermeture exceptionnelle
 * du centre n'interrompt pas leur location sur plusieurs jours — on ne prend
 * ni ne rend la ressource ce jour-là, mais on la garde. Une salle, elle, ne
 * se réserve pas par-dessus une fermeture.
 */
export function closuresDoNotInterrupt(type: ResourceType): boolean {
  const key = productOf(type).key
  return key === 'bureaux' || key === 'vehicules'
}

/** Même règle, à partir du type de la ressource demandée. */
export function maxRequestDaysFor(settings: MaxRequestDaysSettings | null | undefined, type: ResourceType): number {
  return maxRequestDays(settings, productOf(type).key)
}

/** « 1 jour », « 5 jours ». */
export function formatDays(days: number): string {
  return `${days} jour${days > 1 ? 's' : ''}`
}

/** « 5 jours », « sans limite » : un plafond de durée, tel que l'écran le dit. */
export function formatMaxDays(days: number): string {
  return isUnlimited(days) || days === UNLIMITED_SETTING ? 'sans limite' : formatDays(days)
}

/** Nom de la case « Sans limite » d'un produit : `maxDays.bureaux.illimite`. */
export function unlimitedFieldName(product: ProductKey): string {
  return `${maxDaysFieldName(product)}.illimite`
}

/** Nom du champ de formulaire d'un produit : `maxDays.salles`. */
export function maxDaysFieldName(product: ProductKey): string {
  return `maxDays.${product}`
}

export type ParsedMaxRequestDays =
  | { ok: true; settings: Record<string, number> }
  | { ok: false; errors: Partial<Record<ProductKey, string>> }

/**
 * Lit le réglage saisi, produit par produit. « Sans limite » coché s'enregistre
 * `0` ; un champ vide reprend la valeur par défaut (il n'est pas enregistré) ;
 * une valeur hors de 1 à 90 est refusée, champ par champ.
 */
export function parseMaxRequestDays(source: { get(name: string): unknown }): ParsedMaxRequestDays {
  const settings: Record<string, number> = {}
  const errors: Partial<Record<ProductKey, string>> = {}
  for (const product of periodProducts()) {
    if (source.get(unlimitedFieldName(product.key))) {
      settings[product.key] = UNLIMITED_SETTING
      continue
    }
    const raw = String(source.get(maxDaysFieldName(product.key)) ?? '').trim()
    if (!raw) continue
    const value = Number(raw)
    if (!isValidMaxRequestDays(value) || value === UNLIMITED_SETTING) {
      errors[product.key] = `Un nombre entier de jours, de 1 à ${MAX_REQUEST_DAYS_LIMIT}, ou « Sans limite ».`
    } else {
      settings[product.key] = value
    }
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, settings }
}
