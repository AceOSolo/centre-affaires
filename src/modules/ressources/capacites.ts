import type { Answers, DescribedAnswer, Questionnaire } from '../reservations/questionnaires.ts'

/**
 * Capacités des salles par configuration, et choix d'une salle par ses
 * critères (ADR 087).
 *
 * - Les **configurations** (réunion, théâtre, en U, debout…) sont une liste
 *   réglable par centre (`tenants.room_layouts`) ; sans réglage, la liste
 *   ci-dessous. Chacune a une clé stable, née de son premier libellé : le
 *   libellé se renomme, la clé ne change jamais.
 * - La **capacité** d'une salle se saisit par configuration sur sa fiche, dans
 *   `attributes.capacites` (`{ "reunion": 12, "theatre": 30 }`, décision 2 :
 *   pas de table par type). Une salle sans capacité pour une configuration ne
 *   l'offre pas. Une salle dont aucune capacité n'est saisie reprend sa
 *   capacité générale pour la configuration « Réunion » (choix du responsable
 *   du 27/11) : les salles restent proposées avant que leurs fiches soient
 *   remplies.
 * - Les **équipements** proposés au client sont ceux que les salles du centre
 *   déclarent sur leur fiche (`attributes.equipements`) : on ne propose que
 *   ce qui existe. Une salle convient si elle a chacun des équipements
 *   demandés, sans tenir compte de la casse.
 *
 * Module pur, éprouvé seul (`capacites.test.ts`). Le serveur refait ce tri à
 * l'envoi : un formulaire peut mentir.
 */

export type RoomLayout = { key: string; label: string }

export const defaultRoomLayouts: readonly RoomLayout[] = [
  { key: 'reunion', label: 'Réunion' },
  { key: 'theatre', label: 'Théâtre' },
  { key: 'en-u', label: 'En U' },
  { key: 'debout', label: 'Debout' },
]

/** Configuration qui reprend la capacité générale d'une salle sans capacités saisies. */
export const FALLBACK_LAYOUT_KEY = 'reunion'

export const ROOM_LAYOUT_LABEL_MAX = 40
export const ROOM_LAYOUTS_MAX = 12
export const ROOM_CAPACITY_MAX = 10_000

/** Champs des critères dans les formulaires de demande. */
export const CRITERIA_FIELDS = {
  participants: 'salle.personnes',
  layout: 'salle.configuration',
  equipment: 'salle.equipements',
} as const

/**
 * Questions du questionnaire de la salle que les critères posent déjà : elles
 * ne sont plus reposées à l'étape « Votre besoin », et leurs réponses sont
 * celles des critères (mêmes clés, pour que les devis se lisent comme avant).
 */
export const CRITERIA_QUESTION_NAMES = ['participants', 'disposition', 'equipements'] as const

export type RoomCriteria = { participants: number; layout: string; equipment: string[] }

/** Ce qu'il faut d'une salle pour la trier. */
export type RoomForCriteria = { capacity: number | null; attributes: unknown }

/** Liste réglée par le centre, relue : une valeur illisible rend la liste par défaut. */
export function roomLayoutsOf(setting: unknown): RoomLayout[] {
  if (!Array.isArray(setting)) return [...defaultRoomLayouts]
  const seen = new Set<string>()
  const layouts = setting.flatMap((item): RoomLayout[] => {
    if (!item || typeof item !== 'object') return []
    const { key, label } = item as Record<string, unknown>
    if (typeof key !== 'string' || typeof label !== 'string' || !key || !label.trim() || seen.has(key)) return []
    seen.add(key)
    return [{ key, label: label.trim() }]
  })
  return layouts.length > 0 ? layouts : [...defaultRoomLayouts]
}

const normalise = (text: string) => text.trim().toLocaleLowerCase('fr-FR')

/** Clé née d'un libellé : « En U » → `en-u`, « Théâtre » → `theatre`. */
export function layoutKey(label: string): string {
  return (
    label
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'configuration'
  )
}

function attributesOf(room: RoomForCriteria): Record<string, unknown> {
  return room.attributes && typeof room.attributes === 'object' ? (room.attributes as Record<string, unknown>) : {}
}

function validCapacity(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= ROOM_CAPACITY_MAX
}

/** Capacités saisies sur la fiche, pour les seules configurations du centre. */
export function savedCapacities(room: RoomForCriteria, layouts: readonly RoomLayout[]): Record<string, number> {
  const raw = attributesOf(room).capacites
  if (!raw || typeof raw !== 'object') return {}
  return Object.fromEntries(
    layouts.flatMap((layout) => {
      const value = (raw as Record<string, unknown>)[layout.key]
      return validCapacity(value) ? [[layout.key, value]] : []
    }),
  )
}

/**
 * Capacités de la salle par configuration : celles de sa fiche, ou, faute
 * d'en avoir aucune, sa capacité générale pour « Réunion » (la première
 * configuration si le centre l'a retirée).
 */
export function roomCapacities(room: RoomForCriteria, layouts: readonly RoomLayout[]): Record<string, number> {
  const saved = savedCapacities(room, layouts)
  if (Object.keys(saved).length > 0) return saved
  const fallback = layouts.find((layout) => layout.key === FALLBACK_LAYOUT_KEY) ?? layouts[0]
  return fallback && validCapacity(room.capacity) ? { [fallback.key]: room.capacity } : {}
}

/** Équipements déclarés sur la fiche de la salle. */
export function roomEquipment(room: RoomForCriteria): string[] {
  const raw = attributesOf(room).equipements
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []
}

/** Équipements proposés au client : ceux des salles, sans doublon (casse ignorée), dans l'ordre des fiches. */
export function equipmentOptions(rooms: readonly RoomForCriteria[]): string[] {
  const seen = new Set<string>()
  const options: string[] = []
  for (const item of rooms.flatMap(roomEquipment)) {
    const key = normalise(item)
    if (seen.has(key)) continue
    seen.add(key)
    options.push(item.trim())
  }
  return options
}

/** Pourquoi une salle ne convient pas, ou `undefined` : elle convient. */
export type RoomMismatch = 'configuration' | 'capacite' | 'equipement'

export function roomMismatch(room: RoomForCriteria, criteria: RoomCriteria, layouts: readonly RoomLayout[]): RoomMismatch | undefined {
  const capacity = roomCapacities(room, layouts)[criteria.layout]
  if (capacity === undefined) return 'configuration'
  if (capacity < criteria.participants) return 'capacite'
  const own = new Set(roomEquipment(room).map(normalise))
  if (criteria.equipment.some((item) => !own.has(normalise(item)))) return 'equipement'
  return undefined
}

export function roomMatches(room: RoomForCriteria, criteria: RoomCriteria, layouts: readonly RoomLayout[]): boolean {
  return roomMismatch(room, criteria, layouts) === undefined
}

/** Les salles qui conviennent, dans leur ordre. */
export function matchingRooms<Room extends RoomForCriteria>(rooms: readonly Room[], criteria: RoomCriteria, layouts: readonly RoomLayout[]): Room[] {
  return rooms.filter((room) => roomMatches(room, criteria, layouts))
}

export type ParsedCriteria = { ok: true; criteria: RoomCriteria } | { ok: false; errors: Record<string, string> }

/**
 * Critères envoyés par un formulaire, relus : un nombre de personnes, une
 * configuration du centre, des équipements parmi ceux proposés. Erreurs
 * rangées par nom de champ (`CRITERIA_FIELDS`).
 */
export function parseRoomCriteria(
  source: { get(name: string): unknown; getAll(name: string): unknown[] },
  layouts: readonly RoomLayout[],
  options: readonly string[],
): ParsedCriteria {
  const errors: Record<string, string> = {}
  const rawCount = String(source.get(CRITERIA_FIELDS.participants) ?? '').trim()
  const participants = Number(rawCount)
  if (!rawCount) errors[CRITERIA_FIELDS.participants] = 'Indiquez le nombre de personnes.'
  else if (!Number.isInteger(participants) || participants < 1 || participants > ROOM_CAPACITY_MAX) {
    errors[CRITERIA_FIELDS.participants] = `Un nombre entier de personnes, de 1 à ${ROOM_CAPACITY_MAX.toLocaleString('fr-FR')}.`
  }
  const layout = String(source.get(CRITERIA_FIELDS.layout) ?? '').trim()
  if (!layouts.some((candidate) => candidate.key === layout)) errors[CRITERIA_FIELDS.layout] = 'Choisissez une configuration.'
  const byKey = new Map(options.map((option) => [normalise(option), option]))
  const equipment: string[] = []
  for (const raw of source.getAll(CRITERIA_FIELDS.equipment)) {
    const option = byKey.get(normalise(String(raw ?? '')))
    if (!option) {
      errors[CRITERIA_FIELDS.equipment] = 'Choisissez parmi les équipements proposés.'
      break
    }
    if (!equipment.includes(option)) equipment.push(option)
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, criteria: { participants, layout, equipment } }
}

/** Les critères en clair, comme les autres réponses figées sur le devis (ADR 074). */
export function describeRoomCriteria(criteria: RoomCriteria, layouts: readonly RoomLayout[]): DescribedAnswer[] {
  const layout = layouts.find((candidate) => candidate.key === criteria.layout)?.label ?? criteria.layout
  return [
    { name: 'participants', label: 'Nombre de personnes', value: criteria.participants.toLocaleString('fr-FR') },
    { name: 'disposition', label: 'Configuration', value: layout },
    ...(criteria.equipment.length > 0 ? [{ name: 'equipements', label: 'Équipements', value: criteria.equipment.join(', ') }] : []),
  ]
}

/** Les critères rangés dans les réponses du devis, sous les clés des anciennes questions. */
export function criteriaAnswers(criteria: RoomCriteria): Answers {
  return {
    participants: criteria.participants,
    disposition: criteria.layout,
    ...(criteria.equipment.length > 0 ? { equipements: criteria.equipment } : {}),
  }
}

/** Le questionnaire de la salle sans les questions que les critères posent déjà. */
export function withoutCriteriaQuestions<Q extends Pick<Questionnaire, 'questions'>>(questionnaire: Q): Q {
  const names = new Set<string>(CRITERIA_QUESTION_NAMES)
  return {
    ...questionnaire,
    questions: questionnaire.questions.filter(
      (question) => !names.has(question.name) && !(question.showWhen && names.has(question.showWhen.question)),
    ),
  }
}

/** « 12 personnes en réunion, 30 en théâtre » : ce que la fiche et l'annonce disent. */
export function describeCapacities(room: RoomForCriteria, layouts: readonly RoomLayout[]): string {
  const capacities = roomCapacities(room, layouts)
  return layouts
    .filter((layout) => capacities[layout.key] !== undefined)
    .map((layout) => `${layout.label.toLocaleLowerCase('fr-FR')} : ${capacities[layout.key]} pers.`)
    .join(', ')
}

export type ParsedLayouts = { ok: true; layouts: RoomLayout[] } | { ok: false; error: string }

/**
 * Liste des configurations saisie dans Réglages : les lignes existantes
 * (`layout.<n>.key`, `layout.<n>.label`, `layout.<n>.remove`), dans l'ordre,
 * et une nouvelle (`layout.new`). Une clé existante se garde ; une nouvelle
 * naît du libellé, rendue unique.
 */
export function parseRoomLayouts(source: { get(name: string): unknown }, count: number): ParsedLayouts {
  const layouts: RoomLayout[] = []
  const labels = new Set<string>()
  const add = (key: string, label: string): string | undefined => {
    if (label.length > ROOM_LAYOUT_LABEL_MAX) return `Un nom de configuration compte ${ROOM_LAYOUT_LABEL_MAX} caractères au plus.`
    if (labels.has(normalise(label))) return `La configuration « ${label} » figure deux fois.`
    labels.add(normalise(label))
    layouts.push({ key, label })
  }
  for (let index = 0; index < count; index += 1) {
    const key = String(source.get(`layout.${index}.key`) ?? '').trim()
    const label = String(source.get(`layout.${index}.label`) ?? '').trim()
    if (!key || source.get(`layout.${index}.remove`)) continue
    if (!label) return { ok: false, error: 'Chaque configuration a un nom ; cochez « Retirer » pour l’enlever.' }
    const error = add(key, label)
    if (error) return { ok: false, error }
  }
  const fresh = String(source.get('layout.new') ?? '').trim()
  if (fresh) {
    const base = layoutKey(fresh)
    let key = base
    for (let suffix = 2; layouts.some((layout) => layout.key === key); suffix += 1) key = `${base}-${suffix}`
    const error = add(key, fresh)
    if (error) return { ok: false, error }
  }
  if (layouts.length === 0) return { ok: false, error: 'Gardez au moins une configuration.' }
  if (layouts.length > ROOM_LAYOUTS_MAX) return { ok: false, error: `${ROOM_LAYOUTS_MAX} configurations au plus.` }
  return { ok: true, layouts }
}

export type ParsedCapacities = { ok: true; capacities: Record<string, number> } | { ok: false; errors: Record<string, string> }

/** Nom du champ de capacité d'une configuration, sur la fiche de la salle. */
export const capacityFieldName = (key: string) => `capacite.${key}`

/** Capacités saisies sur la fiche : un entier par configuration, vide pour « ne l'offre pas ». */
export function parseCapacities(source: { get(name: string): unknown }, layouts: readonly RoomLayout[]): ParsedCapacities {
  const capacities: Record<string, number> = {}
  const errors: Record<string, string> = {}
  for (const layout of layouts) {
    const raw = String(source.get(capacityFieldName(layout.key)) ?? '').trim()
    if (!raw) continue
    const value = Number(raw)
    if (!validCapacity(value)) errors[capacityFieldName(layout.key)] = `Un nombre entier de personnes, de 1 à ${ROOM_CAPACITY_MAX.toLocaleString('fr-FR')}.`
    else capacities[layout.key] = value
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, capacities }
}
