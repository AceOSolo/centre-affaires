import Link from 'next/link'

import { CheckIcon, ClockIcon, UsersIcon } from '../../../../../components/ui/icons.tsx'
import { formatLongDate, isCalendarDate, toIsoDate } from '../../../../../lib/dates.ts'
import { currentTenant } from '../../../../../lib/tenant.ts'
import { requireClientAccount } from '../../../../../modules/clients/session.ts'
import { PortalBookingForm } from '../../../../../modules/reservations/portail-booking-form.tsx'
import { formForResourceType, productForResourceType } from '../../../../../modules/reservations/questionnaires.ts'
import { loadQuestionnaire } from '../../../../../modules/reservations/questionnaires-queries.ts'
import { serializePeriod } from '../../../../../modules/reservations/periode.ts'
import {
  listPortalDayAvailability,
  loadPortalPeriodAvailability,
  loadPortalUnavailableDays,
} from '../../../../../modules/reservations/portail-queries.ts'
import { formulaLimitsOf } from '../../../../../modules/reservations/formules-periode.ts'
import { portalModeLabels } from '../../../../../modules/reservations/portail-regles.ts'
import {
  requestableRanges,
  requestBounds,
  requestPolicyMessage,
} from '../../../../../modules/reservations/request-policy.ts'
import { resourceTypeLabels, resourceTypePluralLabels } from '../../../../../modules/ressources/labels.ts'
import { resourceTypes, type ResourceType } from '../../../../../modules/ressources/schema.ts'
import { equipmentOptions, roomLayoutsOf, roomMatches, ROOM_CAPACITY_MAX } from '../../../../../modules/ressources/capacites.ts'
import { draftCriteria, NoRoomFits, type CriteriaDraft } from '../../../../../modules/reservations/criteres-salle.tsx'
import { DAY_PLACEHOLDER } from '../../../../../modules/reservations/choix-jour.tsx'
import { nextFreeDay } from '../../../../../modules/reservations/jours-proposes.ts'
import { askedQuestionnaire, licenceQuestion } from '../../../../../modules/reservations/demande-salle.ts'
import { freshenGoogleBusySlots } from '../../../../../modules/reservations/agenda-google-queries.ts'

export const metadata = { title: 'Réserver un espace' }

const fieldClass =
  'mt-1 w-full min-h-11 rounded-sm border border-border bg-white px-3 py-2 text-base outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-accent/40'
const focusClass = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary'
const chipOn = 'border-primary bg-primary text-primary-foreground'
const chipOff = 'border-border bg-white text-foreground hover:border-primary'
const secondaryClass = `inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-border bg-white px-4 text-sm font-medium transition-colors hover:bg-muted ${focusClass}`

/**
 * Réservation depuis l'espace client (R23, ADR 036) : filtrer par type (une
 * salle par ses critères), choisir un espace, puis l'arrivée (jour et heure)
 * et le départ parmi les disponibilités réelles (le moteur de la page publique
 * et du back-office), voir le montant de son contrat avant de valider, puis
 * réserver — confirmée d'emblée ou soumise à l'accueil selon le réglage de la
 * ressource.
 *
 * Le filtre est un formulaire en GET : il marche sans JavaScript, et l'URL se
 * partage. Mobile d'abord : une colonne, des cibles de 44 px.
 */
export default async function NouvelleReservationPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; date?: string; ressource?: string; personnes?: string; configuration?: string; equipements?: string | string[] }>
}) {
  const { accounts } = await requireClientAccount()
  const tenant = await currentTenant()
  const timeZone = tenant.timezone
  const now = new Date()
  const { earliest, latest } = requestBounds(tenant, now)
  const minDate = toIsoDate(earliest, timeZone)
  const maxDate = toIsoDate(latest, timeZone)
  const params = await searchParams
  // Les créneaux pris dans Google Agenda, relus au plus toutes les 5 minutes (ADR 094).
  await freshenGoogleBusySlots()

  // Les jours fermés ou complets de l'espace choisi, sur toute la fenêtre (recette du 11/12).
  const unavailable = params.ressource
    ? await loadPortalUnavailableDays(accounts, { resourceId: params.ressource, firstDate: minDate, lastDate: maxDate, timeZone, policy: tenant, now })
    : {}
  const requestedDate = isCalendarDate(params.date) ? params.date : undefined
  const outOfRange = Boolean(requestedDate && (requestedDate < minDate || requestedDate > maxDate))
  // Le jour par défaut, le premier permis, fermé ou complet : le premier jour libre.
  const defaultDate = unavailable[minDate] ? (nextFreeDay(minDate, maxDate, unavailable) ?? minDate) : minDate
  const date = requestedDate && !outOfRange && requestedDate !== minDate ? requestedDate : defaultDate

  // Seuls les produits réservés sur un créneau (ADR 043) : une boîte aux
  // lettres se loue au mois, elle n'a rien à faire dans un choix d'horaires.
  const day = (await listPortalDayAvailability(accounts, date, timeZone)).filter(
    ({ resource }) => productForResourceType(resource.resourceType) !== undefined,
  )
  const types = resourceTypes.filter((type) => day.some(({ resource }) => resource.resourceType === type))
  const type = types.find((candidate) => candidate === params.type) as ResourceType | undefined
  // Une salle se choisit par ses critères d'abord (ADR 087) : personnes,
  // configuration, équipements, lus dans l'adresse comme le reste du filtre.
  const layouts = roomLayoutsOf(tenant.roomLayouts)
  const roomOptions = equipmentOptions(day.filter(({ resource }) => resource.resourceType === 'salle').map(({ resource }) => resource))
  const requestedEquipment = [params.equipements ?? []].flat()
  const draft: CriteriaDraft = {
    participants: (params.personnes ?? '').trim(),
    layout: (params.configuration ?? '').trim(),
    equipment: roomOptions.filter((option) => requestedEquipment.includes(option)),
  }
  const criteria = draftCriteria(draft, layouts)
  const fitsCriteria = (resource: (typeof day)[number]['resource']) =>
    resource.resourceType !== 'salle' || (criteria !== undefined && roomMatches(resource, criteria, layouts))
  const shown = day
    .filter(({ resource }) => !type || resource.resourceType === type)
    // Sur « Salles », seules celles qui conviennent ; ailleurs, une salle mène au choix des critères.
    .filter(({ resource }) => type !== 'salle' || fitsCriteria(resource))
    .map((availability) => ({ ...availability, free: requestableRanges(availability.free, tenant, now) }))
  const selected = params.ressource
    ? shown.find(({ resource }) => resource.id === params.ressource && fitsCriteria(resource))
    : undefined
  // L'espace choisi, sur les jours qu'une demande peut couvrir (ADR 061).
  const selectedPeriod = selected
    ? await loadPortalPeriodAvailability(accounts, {
        resourceId: selected.resource.id,
        firstDate: date,
        timeZone,
        maxDaysSettings: tenant.bookingMaxDays,
        limits: formulaLimitsOf(tenant),
      })
    : undefined

  // Les questions du formulaire de l'espace choisi, réglées par le centre (ADR 074).
  const selectedForm = selected ? formForResourceType(selected.resource.resourceType) : undefined
  const fullQuestionnaire = selectedForm ? await loadQuestionnaire(selectedForm) : undefined
  // Sans les critères de la salle, choisis plus haut, ni le permis du camion, posé en premier (ADR 087).
  const questionnaire = selected && fullQuestionnaire ? askedQuestionnaire(selected.resource.resourceType, fullQuestionnaire) : undefined
  const licence = selected && fullQuestionnaire ? licenceQuestion(selected.resource.resourceType, fullQuestionnaire) : undefined

  const dateLabel = formatLongDate(date, timeZone)
  const href = (changes: { type?: ResourceType | null; date?: string; ressource?: string }) => {
    const query = new URLSearchParams()
    const nextType = changes.type === undefined ? type : changes.type
    if (nextType) query.set('type', nextType)
    query.set('date', changes.date ?? date)
    // Les critères de la salle suivent la navigation.
    if (criteria) {
      query.set('personnes', draft.participants)
      query.set('configuration', draft.layout)
      for (const item of draft.equipment) query.append('equipements', item)
    }
    if (changes.ressource) query.set('ressource', changes.ressource)
    return `/compte/reservations/nouvelle?${query.toString()}${changes.ressource ? '#reserver' : ''}`
  }

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href="/compte/reservations"
          className={`inline-flex min-h-11 items-center text-sm text-muted-foreground underline-offset-2 hover:underline ${focusClass}`}
        >
          ← Mes réservations
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight text-primary sm:text-3xl">
          Réserver un espace
        </h1>
        <p className="mt-2 max-w-prose text-muted-foreground">
          Choisissez un espace, puis le début et la fin de votre réservation : seuls les créneaux libres sont
          proposés, avec le tarif de votre contrat. Une réservation peut s’étendre sur plusieurs jours d’affilée ; un bureau
          se loue selon les formules que le centre propose (à la journée, à la semaine, au mois…).{' '}
          {requestPolicyMessage(tenant)}
        </p>
      </div>

      {day.length === 0 ? (
        <div className="max-w-prose rounded-lg border border-dashed border-border px-6 py-8 text-center">
          <p className="font-medium text-primary">Aucun espace ne se réserve en ligne pour le moment.</p>
          <p className="mt-2 text-sm text-muted-foreground">
            Contactez le centre{tenant.phone ? ` au ${tenant.phone}` : ''}
            {tenant.email ? ` ou à ${tenant.email}` : ''} : l’accueil réserve pour vous.
          </p>
        </div>
      ) : (
        <>
          {(types.length > 1 || type === 'salle') && (
            <div className="flex flex-col gap-5 rounded-lg border border-border bg-white p-4 sm:p-5">
              {types.length > 1 && (
                <nav aria-label="Type d’espace" className="flex flex-wrap gap-2">
                  {[undefined, ...types].map((candidate) => (
                    <Link
                      key={candidate ?? 'tous'}
                      href={href({ type: candidate ?? null })}
                      aria-current={candidate === type ? 'true' : undefined}
                      className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium transition-colors ${focusClass} ${candidate === type ? chipOn : chipOff}`}
                    >
                      {candidate ? resourceTypePluralLabels[candidate] : 'Tous les espaces'}
                    </Link>
                  ))}
                </nav>
              )}

              {type === 'salle' && (
                <form id="groupe" method="get" className="flex flex-col gap-4 rounded-md border border-border p-4">
                  <input type="hidden" name="type" value="salle" />
                  <input type="hidden" name="date" value={date} />
                  <p className="text-base font-semibold">Votre groupe</p>
                  <div>
                    <label htmlFor="personnes" className="block text-sm font-medium">
                      Nombre de personnes<span aria-hidden="true" className="ml-0.5 font-normal text-primary">*</span>
                    </label>
                    <input id="personnes" name="personnes" type="number" inputMode="numeric" min={1} max={ROOM_CAPACITY_MAX} required defaultValue={draft.participants} className={`${fieldClass} max-w-40 tabular`} />
                  </div>
                  <fieldset>
                    <legend className="text-sm font-medium">
                      Configuration<span aria-hidden="true" className="ml-0.5 font-normal text-primary">*</span>
                    </legend>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {layouts.map((layout) => (
                        <label key={layout.key} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-border bg-white px-4 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent/5">
                          <input type="radio" name="configuration" value={layout.key} required defaultChecked={draft.layout === layout.key} className="size-4 accent-primary" />
                          {layout.label}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  {roomOptions.length > 0 && (
                    <fieldset>
                      <legend className="text-sm font-medium">Équipements nécessaires</legend>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {roomOptions.map((option) => (
                          <label key={option} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-border bg-white px-4 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent/5">
                            <input type="checkbox" name="equipements" value={option} defaultChecked={draft.equipment.includes(option)} className="size-4 accent-primary" />
                            {option}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                  <div>
                    <button type="submit" className={secondaryClass}>Voir les salles qui conviennent</button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* L'espace d'abord, sans jour : l'arrivée et le départ se choisissent
              ensuite, dans « Votre réservation ». */}
          <section aria-labelledby="choix-espace" className="flex flex-col gap-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 id="choix-espace" tabIndex={-1} className={`rounded-sm text-lg font-semibold ${focusClass}`}>
                {type === 'salle' ? 'Salles qui conviennent' : 'Choisissez un espace'}
              </h2>
            </div>

            {type === 'salle' && !criteria ? (
              <p className="max-w-prose rounded-lg border border-dashed border-border px-6 py-8 text-center text-muted-foreground">
                Indiquez d’abord votre nombre de personnes et la configuration : seules les salles qui conviennent vous seront proposées.
              </p>
            ) : type === 'salle' && criteria && shown.length === 0 ? (
              <div className="max-w-prose">
                <NoRoomFits
                  reason="criteres"
                  criteria={criteria}
                  layouts={layouts}
                  email={tenant.email ?? ''}
                  phone={tenant.phone ?? ''}
                  when=""
                  linkClass={`text-primary underline ${focusClass}`}
                  buttonClass={secondaryClass}
                />
                <a href="#groupe" className={`mt-3 inline-flex min-h-11 items-center text-sm font-medium text-primary underline ${focusClass}`}>Modifier mes critères</a>
              </div>
            ) : shown.length === 0 ? (
              <p className="max-w-prose rounded-lg border border-dashed border-border px-6 py-8 text-center text-muted-foreground">
                Aucun espace de ce type ne se réserve en ligne. Choisissez « Tous les espaces ».
              </p>
            ) : (
              <ul className="grid gap-4 sm:grid-cols-2">
                {shown.map(({ resource }) => {
                  const isSelected = selected?.resource.id === resource.id
                  const ModeIcon = resource.clientBookingMode === 'instant' ? CheckIcon : ClockIcon
                  return (
                    <li
                      key={resource.id}
                      className={`flex flex-col gap-3 rounded-lg border bg-white p-4 ${isSelected ? 'border-primary' : 'border-border'}`}
                    >
                      <div>
                        <p className="text-xs text-muted-foreground">
                          {resourceTypeLabels[resource.resourceType]}
                        </p>
                        <h3 id={`espace-${resource.id}`} className="text-base font-semibold text-primary">
                          {resource.name}
                        </h3>
                        {resource.capacity ? (
                          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                            <UsersIcon size={20} />
                            Jusqu’à {resource.capacity} personne{resource.capacity > 1 ? 's' : ''}
                          </p>
                        ) : null}
                      </div>
                      <p className="inline-flex items-center gap-1.5 text-sm font-medium text-primary">
                        <ModeIcon size={20} />
                        {portalModeLabels[resource.clientBookingMode]}
                      </p>
                      {!fitsCriteria(resource) && (
                        <Link
                          href={href({ type: 'salle' })}
                          aria-describedby={`espace-${resource.id}`}
                          className={`mt-auto inline-flex min-h-11 items-center justify-center rounded-md border border-primary px-4 text-sm font-medium text-primary transition-colors hover:bg-accent/10 ${focusClass}`}
                        >
                          Indiquer votre groupe
                        </Link>
                      )}
                      {fitsCriteria(resource) && (
                        <Link
                          href={href({ ressource: resource.id })}
                          aria-describedby={`espace-${resource.id}`}
                          aria-current={isSelected ? 'true' : undefined}
                          className={`mt-auto inline-flex min-h-11 items-center justify-center rounded-md px-4 text-sm font-medium transition-colors ${focusClass} ${
                            isSelected
                              ? 'bg-primary text-primary-foreground hover:bg-primary-hover'
                              : 'border border-primary text-primary hover:bg-accent/10'
                          }`}
                        >
                          {isSelected ? 'Espace choisi' : 'Choisir cet espace'}
                        </Link>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          {selected && selectedPeriod && (
            <section
              id="reserver"
              aria-labelledby="reserver-titre"
              className="scroll-mt-6 rounded-lg border-2 border-primary bg-white p-4 sm:p-6"
            >
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 id="reserver-titre" className="text-lg font-semibold">
                  Votre réservation
                </h2>
                <Link href={href({})} className={secondaryClass}>
                  Changer d’espace
                </Link>
              </div>
              <PortalBookingForm
                // Pas remonté quand le jour change : le focus reste sur le jour choisi.
                key={selected.resource.id}
                resource={{
                  id: selected.resource.id,
                  name: selected.resource.name,
                  resourceType: selected.resource.resourceType,
                  typeLabel: resourceTypeLabels[selected.resource.resourceType],
                  mode: selected.resource.clientBookingMode,
                  questionnaire,
                }}
                date={date}
                startDay={{
                  id: 'date',
                  min: minDate,
                  max: maxDate,
                  // Sans l'ancre #reserver : le jour change sans déplacer la page.
                  hrefTemplate: href({ date: DAY_PLACEHOLDER, ressource: selected.resource.id }).split('#')[0],
                  unavailable,
                  error: outOfRange
                    ? `Cette date est hors de la période ouverte à la réservation : ${requestPolicyMessage(tenant)} Disponibilités du ${dateLabel}.`
                    : undefined,
                }}
                timeZone={timeZone}
                free={selected.free.map((range) => ({
                  startsAt: range.startsAt.toISOString(),
                  endsAt: range.endsAt.toISOString(),
                }))}
                period={serializePeriod(selectedPeriod.period)}
                maxDays={selectedPeriod.maxDays}
                formulas={selectedPeriod.formulas}
                limits={formulaLimitsOf(tenant)}
                now={now.toISOString()}
                earliest={earliest.toISOString()}
                latestStart={latest.toISOString()}
                accounts={accounts.map(({ clientId, clientName }) => ({ clientId, clientName }))}
                criteria={selected.resource.resourceType === 'salle' ? draft : undefined}
                licence={licence}
                contact={{ email: tenant.email ?? '', phone: tenant.phone ?? '' }}
              />
            </section>
          )}
        </>
      )}
    </div>
  )
}
