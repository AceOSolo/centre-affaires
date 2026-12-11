'use server'

import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { after } from 'next/server'

import { withTenant } from '../../db/index.ts'
import { creerCompteur, ipDuVisiteur, type Plafond } from '../../lib/anti-robot.ts'
import { CHAMP_PREUVE, champPiegeRempli } from '../../lib/champs-anti-robot.ts'
import { preuveHumaine } from '../../lib/preuve-humaine.ts'
import { toIsoDate, todayIsoDate } from '../../lib/dates.ts'
import { currentTenant, currentTenantId } from '../../lib/tenant.ts'
import { joinName, nameErrors } from '../clients/prenom-nom.ts'
import { fillMissingMemberPhone } from '../clients/mon-compte-queries.ts'
import { clientAccess } from '../clients/session.ts'
import { sendRequestReceived } from '../comptes/demandes-site.ts'
import { quote } from '../facturation/devis-queries.ts'
import { toQuoteDisplay, type QuoteDisplay } from '../facturation/devis.ts'
import { createProposalInTransaction } from '../facturation/propositions-queries.ts'
import type { ProposalProduct, ProposalStatus } from '../facturation/schema-devis.ts'
import {
  notifyBookingRequestSubmitted,
  notifyDomiciliationRequestSubmitted,
} from '../notifications/declencheurs-reservations.ts'
import { formulasOf, rentalFormulaLabels, type RentalFormula } from '../ressources/formules.ts'
import { findResource } from '../ressources/queries.ts'
import { maxRequestDaysFor } from './durees.ts'
import {
  choiceRejectionMessage,
  choiceSpanDays,
  choiceUnit,
  evaluateChoice,
  formulaLimitsOf,
  parseChosenFormula,
  readChoice,
  type FormulaLimits,
} from './formules-periode.ts'
import { dayFreeRanges, periodLabel, type PeriodAvailability } from './periode.ts'
import { loadPeriodAvailability } from './periode-queries.ts'
import { daysFromTo, unavailableDays, type DayUnavailability } from './jours-proposes.ts'
import { periodWordsFor } from './mots-periode.ts'
import { readRequestAnswers, requestTitle } from './demande-salle.ts'
import { roomLayoutsOf } from '../ressources/capacites.ts'
import {
  BookingConflictError,
  InvalidRangeError,
  countRecentRequestsByEmail,
  createBookingRequest,
} from './queries.ts'
import { describeDomiciliationPrice, domiciliationLines, parseChosenServices } from './domiciliation-tarif.ts'
import { loadDomiciliationOffer, loadFormSettings, loadQuestionnaire } from './questionnaires-queries.ts'
import {
  describeAnswers,
  DOMICILIATION_KEYS,
  errorsByField,
  formForResourceType,
  parseAnswers,
  productForResourceType,
  SERVICES_ANSWER_KEY,
} from './questionnaires.ts'
import {
  MAX_REQUESTS_PER_EMAIL,
  RATE_WINDOW_HOURS,
  contactRejections,
  rejectRequest,
  rejectionMessages,
} from './requests.ts'
import { requestableRanges, requestBounds, requestPolicyMessage } from './request-policy.ts'
import { periodSelection, publicSelection } from './public-selection.ts'
import type { TimeRange } from './availability.ts'
import { sendReadyProposalsToDolibarr } from '../facturation/devis-dolibarr-declencheur.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type PublicDayAvailability =
  | {
      status: 'ready'
      /** Plages libres du jour choisi, coupées par le préavis : les départs possibles. */
      free: TimeRange[]
      closed: boolean
      latestStart: Date
      /** La ressource sur les jours que peut couvrir une demande, à partir de ce jour (ADR 061). */
      period: PeriodAvailability
      /** Jours d'affilée qu'une demande peut couvrir pour ce produit. */
      maxDays: number
      /** Formules de location réglées sur la ressource (ADR 076) ; vide : le formulaire libre. */
      formulas: RentalFormula[]
      /** Plafonds des locations à la semaine et au mois, durée d'une demi-journée. */
      limits: FormulaLimits
      /** Premier début permis : maintenant et le préavis du centre. */
      earliest: Date
    }
  | { status: 'error'; message: string }

/** Ne renvoie que les plages libres, jamais l'identité des occupants. */
export async function loadPublicDayAction(resourceId: string, date: string): Promise<PublicDayAvailability> {
  if (!UUID.test(resourceId)) return { status: 'error', message: rejectionMessages['ressource-indisponible'] }
  const tenant = await currentTenant()
  const timeZone = tenant.timezone
  const now = new Date()
  const { earliest, latest } = requestBounds(tenant, now)
  if (!publicSelection(date, '09:00', '10:00', timeZone) || date < toIsoDate(earliest, timeZone) || date > toIsoDate(latest, timeZone)) {
    return { status: 'error', message: requestPolicyMessage(tenant) }
  }
  const resource = await findResource(resourceId)
  if (!resource || resource.status !== 'active' || resource.deletedAt) {
    return { status: 'error', message: rejectionMessages['ressource-indisponible'] }
  }
  // La période couvre les jours que la demande peut atteindre — la durée
  // maximale du produit, la plus longue des formules de la ressource : le
  // moteur vérifie la ressource jusqu'au bout (ADR 061, ADR 076).
  const maxDays = maxRequestDaysFor(tenant.bookingMaxDays, resource.resourceType)
  const formulas = formulasOf(resource)
  const limits = formulaLimitsOf(tenant)
  const period = await withTenant(currentTenantId(), (tx) =>
    loadPeriodAvailability(tx, {
      resourceId,
      firstDate: date,
      dayCount: choiceSpanDays(formulas, date, maxDays, limits),
      timeZone,
      resourceType: resource.resourceType,
    }),
  )
  return {
    status: 'ready',
    free: requestableRanges(dayFreeRanges(period, date), tenant, now),
    closed: period.days[0].windows.length === 0,
    latestStart: latest,
    period,
    maxDays,
    formulas,
    limits,
    earliest,
  }
}

/**
 * Les jours fermés ou complets d'une ressource, du premier jour permis à la
 * date limite du centre (recette du 11/12) : une seule lecture de la période,
 * pas un appel par jour. Le choix du jour les saute ou les grise ; seuls les
 * jours et leur raison sortent, jamais ce qui les occupe.
 */
export async function loadPublicDaysAction(
  resourceId: string,
): Promise<{ status: 'ready'; unavailable: Record<string, DayUnavailability> } | { status: 'error' }> {
  if (!UUID.test(resourceId)) return { status: 'error' }
  const tenant = await currentTenant()
  const timeZone = tenant.timezone
  const now = new Date()
  const { earliest, latest } = requestBounds(tenant, now)
  const resource = await findResource(resourceId)
  if (!resource || resource.status !== 'active' || resource.deletedAt) return { status: 'error' }
  const firstDate = toIsoDate(earliest, timeZone)
  const period = await withTenant(currentTenantId(), (tx) =>
    loadPeriodAvailability(tx, {
      resourceId,
      firstDate,
      dayCount: daysFromTo(firstDate, toIsoDate(latest, timeZone)),
      timeZone,
      resourceType: resource.resourceType,
    }),
  )
  return { status: 'ready', unavailable: unavailableDays(period, tenant, now) }
}

/** Montant annoncé au visiteur avant sa demande (R11). */
export type PublicQuote =
  | { status: 'priced'; quote: QuoteDisplay; fromContract: boolean }
  | { status: 'unpriced'; message: string }

/**
 * Devis d'un créneau, pour la page publique : le même moteur (`quote()`) que
 * le back-office et que l'écriture de la demande, qui le figera. Un visiteur
 * connecté qui ne représente qu'une entreprise voit le prix de la grille de
 * son contrat ; l'entreprise vient de la session, jamais de la requête.
 *
 * Ne rend que ce qui s'affiche : aucun identifiant de grille ni de contrat.
 */
export async function loadPublicQuoteAction(
  resourceId: string,
  date: string,
  startTime: string,
  endTime: string,
  /** Jour de fin, pour une demande sur plusieurs jours (ADR 061) ; le jour même par défaut. */
  endDate: string = date,
  /** Formule de location choisie (ADR 076) : son unité fait le prix. */
  formula: string = '',
): Promise<PublicQuote> {
  const unpriced = (message: string): PublicQuote => ({ status: 'unpriced', message })
  if (!UUID.test(resourceId)) return unpriced(rejectionMessages['ressource-indisponible'])
  const tenant = await currentTenant()
  const selection = periodSelection(date, startTime, endDate, endTime, tenant.timezone)
  if (!selection) return unpriced(rejectionMessages['creneau-illisible'])
  const resource = await findResource(resourceId)
  if (!resource || resource.status !== 'active' || resource.deletedAt) {
    return unpriced(rejectionMessages['ressource-indisponible'])
  }
  const chosen = parseChosenFormula(formula, formulasOf(resource))
  if (!chosen) return unpriced('Choisissez une formule proposée pour cet espace.')
  const result = await quote({ resourceId, ...selection, clientId: await requesterClientId(), unit: choiceUnit(chosen) })
  // Sans prix à l'unité de la formule, rien n'est inventé (ADR 076).
  if (!result.ok) return unpriced('Tarif communiqué par l’accueil : notre équipe vous le précisera avec votre devis.')
  return {
    status: 'priced',
    quote: toQuoteDisplay(result.quote),
    fromContract: result.quote.source.kind === 'contract',
  }
}

/**
 * Dépôt d'une demande depuis la page publique (ADR 005).
 *
 * Seul point d'écriture ouvert à tous : rien de ce qui arrive ici n'a été
 * filtré en amont, et le message renvoyé ne doit jamais révéler autre chose que
 * ce que le visiteur peut déjà voir sur la page.
 */
export type PublicFormState =
  | { status: 'idle' }
  | {
      status: 'error'
      message: string
      /** Étape à corriger (salle ou véhicule : 1 à 5 ; domiciliation : 1 à 3). */
      step?: 1 | 2 | 3 | 4 | 5
      /** Erreurs par nom de champ (`q.participants`, `email`…), en ligne et dans le résumé. */
      fieldErrors?: Record<string, string>
    }
  | {
      status: 'sent'
      summary: string
      /** Devis né avec la demande (ADR 043) : `ready` part seul, `draft` passe par l'accueil. */
      proposal?: { number: string; status: ProposalStatus }
    }

function text(formData: FormData, key: string): string {
  return String(formData.get(key) ?? '').trim()
}

/** Société et précisions saisies librement : bornées comme les autres champs. */
const COMPANY_MAX_LENGTH = 200
const NOTES_MAX_LENGTH = 2000

const answersToCorrect = 'Certaines réponses sont à corriger.'

/**
 * Plafonds des demandes déposées sans compte (`lib/anti-robot.ts`), salles,
 * véhicule et domiciliation confondus : par adresse IP, et pour tout le site
 * contre des robots répartis sur beaucoup d'adresses. Au-delà, le visiteur
 * est renvoyé vers l'accueil, qui reste joignable.
 */
const PAR_ADRESSE_IP: Plafond = { fenetreSecondes: 3600, max: 5 }
const POUR_TOUT_LE_SITE: Plafond = { fenetreSecondes: 3600, max: 30 }
const compteur = creerCompteur()

const refusRobot = 'Votre demande n’a pas pu être envoyée. Contactez-nous directement.'

/**
 * Dernier contrôle avant l'écriture, après la validation : une personne qui
 * corrige ses réponses n'use ni sa preuve ALTCHA (`lib/preuve-humaine.ts`),
 * qui ne sert qu'une fois, ni son plafond. Rend le message du refus, ou null.
 */
async function refusAntiRobot(formData: FormData): Promise<string | null> {
  if (!(await preuveHumaine().verifier(formData.get(CHAMP_PREUVE)))) {
    return 'La vérification anti-robot n’a pas abouti ou a expiré : elle recommence d’elle-même. Renvoyez votre demande dès qu’elle indique « Vérification anti-robot réussie ».'
  }
  const ip = ipDuVisiteur(await headers()) ?? 'inconnue'
  const depasse = compteur.passer([
    [`demande|${ip}`, PAR_ADRESSE_IP],
    ['demande', POUR_TOUT_LE_SITE],
  ])
  if (!depasse) return null
  return depasse === 'demande'
    ? 'Notre service de demande en ligne reçoit beaucoup de demandes. Réessayez dans un moment ou contactez-nous directement.'
    : 'Plusieurs demandes sont déjà parties de votre connexion dans l’heure. Réessayez plus tard ou contactez-nous directement.'
}

/**
 * Entreprise du visiteur connecté à son espace client (ADR 015) : sa demande y
 * apparaîtra. Seulement quand il n'en représente qu'une — pour une personne qui
 * gère plusieurs sociétés, deviner laquelle réserve serait attribuer la
 * facture au hasard ; le centre la rattache à la validation.
 */
async function requesterClientId(): Promise<string | null> {
  const access = await clientAccess()
  return access.status === 'client' && access.accounts.length === 1
    ? access.accounts[0].clientId
    : null
}

/**
 * Téléphone saisi par une personne connectée à son espace : gardé sur ses
 * accès qui n'en ont pas, pour pré-remplir la prochaine demande (ADR 087).
 * Après la réponse, sans jamais faire échouer la demande.
 */
async function rememberRequesterPhone(phone: string): Promise<void> {
  try {
    const access = await clientAccess()
    if (access.status === 'client') await fillMissingMemberPhone(access.accounts, phone)
  } catch (error) {
    console.error('Téléphone du demandeur non enregistré sur son compte', error)
  }
}

export async function requestBookingAction(
  _previous: PublicFormState,
  formData: FormData,
): Promise<PublicFormState> {
  if (champPiegeRempli(formData)) return { status: 'error', message: refusRobot }
  // Aucun débit ni réservation ne doit être simulé avant le raccordement CB.
  if (text(formData, 'paymentMethod') !== 'quote') {
    return { status: 'error', step: 5, message: 'Le paiement en ligne n’est pas encore disponible. Choisissez « Recevoir un devis ».' }
  }
  const tenant = await currentTenant()
  const timeZone = tenant.timezone

  const resourceId = text(formData, 'resourceId')
  const date = text(formData, 'date')
  const email = text(formData, 'email')
  const company = text(formData, 'company')
  const notes = text(formData, 'notes')
  const product = text(formData, 'product') as ProposalProduct
  // Prénom et nom en deux champs (ADR 084) ; la demande garde la personne entière.
  const person = { firstName: text(formData, 'firstName'), lastName: text(formData, 'lastName') }
  const requesterName = joinName(person)

  // Les produits sur créneau ; la domiciliation a son propre formulaire.
  if (product !== 'espace' && product !== 'vehicule' && product !== 'materiel') {
    return { status: 'error', step: 1, message: rejectionMessages['ressource-indisponible'] }
  }
  if (!UUID.test(resourceId)) return { status: 'error', step: 1, message: rejectionMessages['ressource-indisponible'] }

  // La ressource est relue en base : l'identifiant vient d'un `<select>` que
  // n'importe qui peut réécrire avant l'envoi. Son produit aussi : on ne pose
  // pas les questions d'une salle sur un camion.
  const resource = await findResource(resourceId)
  if (!resource || productForResourceType(resource.resourceType) !== product) {
    return { status: 'error', step: 1, message: rejectionMessages['ressource-indisponible'] }
  }
  const bookable = resource.status === 'active' && !resource.deletedAt

  // La formule et la période, relues sur des disponibilités fraîches, sur
  // toute l'étendue : le formulaire a pu rester ouvert, ou mentir (ADR 061,
  // ADR 076). Le trigger anti-chevauchement reste le garde final (décision 3).
  const formulas = formulasOf(resource)
  const formula = parseChosenFormula(formData.get('formula'), formulas)
  const availability = await loadPublicDayAction(resourceId, date)
  if (availability.status === 'error') return { ...availability, step: 2 }
  if (!formula) {
    return { status: 'error', step: 2, message: choiceRejectionMessage('formule-indisponible', availability.maxDays, availability.limits, periodWordsFor(resource.resourceType)) }
  }
  const evaluation = evaluateChoice(
    readChoice(formData, formula, date),
    {
      date,
      timeZone,
      availability: availability.period,
      earliest: availability.earliest,
      maxDays: availability.maxDays,
      limits: availability.limits,
    },
    formulas,
  )
  if (!evaluation.range) {
    return { status: 'error', step: 2, message: choiceRejectionMessage(evaluation.rejection, availability.maxDays, availability.limits, periodWordsFor(resource.resourceType)) }
  }
  const { startsAt, endsAt } = evaluation.range

  // Relu par le serveur, comme la ressource : le formulaire peut mentir. Les
  // questions sont celles du formulaire de la ressource (salle, bureau…), telles
  // que le centre les a réglées (ADR 074).
  const form = formForResourceType(resource.resourceType)
  if (!form) return { status: 'error', step: 1, message: rejectionMessages['ressource-indisponible'] }
  const questionnaire = await loadQuestionnaire(form)
  // Pour une salle, ses critères d'abord, et elle doit y convenir ; pour le
  // camion, le permis (ADR 087).
  const read = readRequestAnswers({
    resource,
    questionnaire,
    formData,
    layouts: roomLayoutsOf(tenant.roomLayouts),
    today: todayIsoDate(timeZone),
  })
  if (!read.ok) {
    if (read.blocked) return { status: 'error', step: 1, message: read.blocked }
    if (read.mismatch) return { status: 'error', step: 1, message: read.mismatch }
    if (read.criteriaErrors) return { status: 'error', step: 1, message: answersToCorrect }
    return { status: 'error', step: 3, message: answersToCorrect, fieldErrors: errorsByField(read.answerErrors ?? {}) }
  }
  const { answers, describedAnswers } = read
  // L'objet ne se saisit plus : les réponses le disent (ADR 087).
  const title = requestTitle(describedAnswers, questionnaire.label, company || requesterName)
  const personErrors = nameErrors(person)
  if (Object.keys(personErrors).length > 0) {
    return { status: 'error', step: 4, message: 'Vos coordonnées sont à compléter.', fieldErrors: personErrors }
  }
  if (company.length > COMPANY_MAX_LENGTH) {
    return { status: 'error', step: 4, message: `Le nom de la société compte ${COMPANY_MAX_LENGTH} caractères au plus.` }
  }
  if (notes.length > NOTES_MAX_LENGTH) {
    return { status: 'error', step: 4, message: `Vos précisions comptent ${NOTES_MAX_LENGTH.toLocaleString('fr-FR')} caractères au plus.` }
  }

  // Le quota n'est interrogé que si l'adresse est exploitable, pour ne pas
  // lancer une requête par soumission vide.
  const recentRequestCount =
    bookable && email ? await countRecentRequestsByEmail(email, RATE_WINDOW_HOURS) : 0

  const rejection = rejectRequest({
    name: requesterName,
    email,
    phone: text(formData, 'phone'),
    title,
    range: { startsAt, endsAt },
    resourceIsBookable: bookable,
    recentRequestCount,
  }, new Date(), tenant)
  if (rejection) {
    const contactError = ['nom-manquant', 'email-invalide', 'telephone-manquant', 'objet-manquant'].includes(rejection)
    const step = contactError ? 4 : rejection === 'ressource-indisponible' ? 1 : 2
    return { status: 'error', step, message: rejection === 'preavis-insuffisant' || rejection === 'creneau-trop-lointain' ? requestPolicyMessage(tenant) : rejectionMessages[rejection] }
  }

  if (evaluation.rejection) {
    return { status: 'error', step: 2, message: choiceRejectionMessage(evaluation.rejection, availability.maxDays, availability.limits, periodWordsFor(resource.resourceType)) }
  }
  const refus = await refusAntiRobot(formData)
  if (refus) return { status: 'error', message: refus }

  let requestId: string
  let proposal: { number: string; status: ProposalStatus } | undefined
  const clientId = await requesterClientId()
  try {
    const created = await createBookingRequest({
      resourceId,
      startsAt,
      endsAt,
      title,
      notes: [
        'Demande de devis à envoyer par courriel.',
        formula !== 'libre' ? `Formule : ${rentalFormulaLabels[formula].toLocaleLowerCase('fr-FR')}.` : '',
        notes,
      ]
        .filter(Boolean)
        .join('\n\n'),
      requesterName,
      requesterEmail: email,
      requesterPhone: text(formData, 'phone'),
      clientId,
      // Le prix suit l'unité de la formule choisie (ADR 076).
      pricing: { mode: 'grid', unit: choiceUnit(formula) },
      // Le devis naît avec la demande, dans la même transaction (ADR 043), avec
      // les réponses telles que le demandeur les a lues (ADR 074).
      proposal: { product, answers, describedAnswers, message: notes, requesterCompany: company, timeZone },
    })
    requestId = created.id
    proposal = created.proposal && { number: created.proposal.number, status: created.proposal.status }
  } catch (error) {
    if (error instanceof InvalidRangeError) {
      return { status: 'error', message: rejectionMessages['duree-trop-courte'] }
    }
    if (error instanceof BookingConflictError) {
      // Le détail des réservations en conflit reste au staff : un visiteur n'a
      // pas à savoir qui occupe la salle. La page affiche déjà les créneaux
      // libres, il suffit de l'y renvoyer.
      return {
        status: 'error',
        step: 2,
        message: 'Ce créneau vient d’être pris. Choisissez-en un autre parmi les créneaux libres.',
      }
    }
    throw error
  }

  // L'accueil est prévenu à l'adresse du centre, après la réponse (ADR 038).
  after(() => notifyBookingRequestSubmitted(requestId))
  // Le devis prêt de la demande part vers Dolibarr, si le centre l'a voulu (ADR 073).
  after(() => sendReadyProposalsToDolibarr())
  // Le demandeur reçoit toujours l'accusé de réception (ADR 068, ADR 075) :
  // le lien pour créer son espace, ou celui de l'espace où il la retrouve.
  after(() => sendRequestReceived({ bookingId: requestId }))
  after(() => rememberRequesterPhone(text(formData, 'phone')))
  // Le planning du staff doit montrer la demande sans attendre.
  revalidatePath('/reservations')
  revalidatePath('/demandes')
  revalidatePath('/devis')
  revalidatePath('/')

  return {
    status: 'sent',
    summary: `${resource.name} — ${periodLabel({ startsAt, endsAt }, timeZone)}`,
    proposal,
  }
}

/**
 * Demande de devis de domiciliation depuis la page publique (ADR 043) : pas de
 * créneau, donc pas de réservation, seulement un devis brouillon que l'accueil
 * relit (vérifications légales du domiciliataire).
 *
 * Mêmes garde-fous que la demande de salle : coordonnées exigées, quota par
 * adresse. Le quota par adresse électronique ne compte que les demandes de
 * réservation (`bookings`) ; les plafonds par adresse IP et du site comptent
 * aussi les devis de domiciliation.
 */
export async function requestDomiciliationAction(
  _previous: PublicFormState,
  formData: FormData,
): Promise<PublicFormState> {
  if (champPiegeRempli(formData)) return { status: 'error', message: refusRobot }
  const tenant = await currentTenant()
  // Les questions et les options que le centre a réglées (ADR 074).
  const settings = await loadFormSettings('domiciliation')
  const offer = await loadDomiciliationOffer(settings.serviceCodes)
  const { answers, errors } = parseAnswers(settings.questionnaire, formData, { today: todayIsoDate(tenant.timezone) })
  const chosen = parseChosenServices(offer, formData.getAll(SERVICES_ANSWER_KEY))
  if (Object.keys(errors).length > 0 || chosen.error) {
    return {
      status: 'error',
      step: 1,
      message: answersToCorrect,
      fieldErrors: { ...errorsByField(errors), ...(chosen.error ? { [SERVICES_ANSWER_KEY]: chosen.error } : {}) },
    }
  }
  const codes = chosen.codes ?? []
  if (codes.length > 0) answers[SERVICES_ANSWER_KEY] = codes

  // Prénom et nom en deux champs (recette du 17/11) ; le devis garde la personne entière.
  const contact = contactFromNames(text(formData, 'firstName'), text(formData, 'lastName'), text(formData, 'email'), text(formData, 'phone'))
  if (contact.errors) {
    return { status: 'error', step: 2, message: 'Vos coordonnées sont à compléter.', fieldErrors: contact.errors }
  }
  const message = text(formData, 'notes')
  if (message.length > NOTES_MAX_LENGTH) {
    return { status: 'error', step: 2, message: `Vos précisions comptent ${NOTES_MAX_LENGTH.toLocaleString('fr-FR')} caractères au plus.` }
  }
  if ((await countRecentRequestsByEmail(contact.email, RATE_WINDOW_HOURS)) >= MAX_REQUESTS_PER_EMAIL) {
    return { status: 'error', step: 3, message: rejectionMessages['trop-de-demandes'] }
  }
  const refus = await refusAntiRobot(formData)
  if (refus) return { status: 'error', message: refus }

  const clientId = await requesterClientId()
  // La raison sociale d'une société immatriculée, le nom du projet d'une société en création.
  const raisonSociale = String(answers[DOMICILIATION_KEYS.companyName] ?? answers[DOMICILIATION_KEYS.projectName] ?? '')
  const proposal = await withTenant(currentTenantId(), (tx) =>
    createProposalInTransaction(tx, {
      product: 'domiciliation',
      // Rattachée à son entreprise, la demande vient d'une personne connectée
      // à son espace (ADR 015) ; sinon d'un visiteur (ADR 005).
      channel: clientId ? 'client' : 'public',
      clientId,
      requesterName: contact.name,
      requesterEmail: contact.email,
      requesterPhone: contact.phone,
      requesterCompany: raisonSociale,
      answers,
      // Ce que le demandeur a lu, options et tarif annoncé compris (ADR 074).
      describedAnswers: [...describeAnswers(settings.questionnaire, answers), ...describeDomiciliationPrice(offer, codes)],
      message,
      currency: offer.currency,
      // Le forfait et les options cochées, au prix annoncé.
      lines: domiciliationLines(offer, codes),
      // Sans tarif du forfait, le devis attend l'accueil, même avec des options chiffrées.
      validate: offer.base ? undefined : false,
    }),
  )

  // L'accueil est prévenu à l'adresse du centre, après la réponse (ADR 038).
  after(() => notifyDomiciliationRequestSubmitted(proposal.id))
  // Chiffrée, la demande part vers Dolibarr, si le centre l'a voulu (ADR 073).
  after(() => sendReadyProposalsToDolibarr())
  // Le demandeur reçoit toujours l'accusé de réception, connecté ou non, avec
  // les pièces justificatives à préparer (ADR 068, ADR 075).
  after(() => sendRequestReceived({ proposalId: proposal.id }))
  after(() => rememberRequesterPhone(contact.phone))
  revalidatePath('/devis')

  return {
    status: 'sent',
    summary: raisonSociale ? `Domiciliation de ${raisonSociale}` : 'Domiciliation',
    proposal: { number: proposal.number, status: proposal.status },
  }
}

/**
 * Coordonnées d'une demande de domiciliation : prénom et nom séparés
 * (`nameErrors`, ADR 084), puis les mêmes règles que les autres demandes pour
 * l'adresse et le téléphone. Erreurs rangées par nom de champ (`firstName`,
 * `lastName`, `email`, `phone`).
 */
function contactFromNames(firstName: string, lastName: string, email: string, phone: string):
  | { name: string; email: string; phone: string; errors?: undefined }
  | { errors: Record<string, string> } {
  const errors: Record<string, string> = { ...nameErrors({ firstName, lastName }) }
  const name = joinName({ firstName, lastName })
  for (const [field, rejection] of Object.entries(contactRejections({ name: name || '-', email, phone }))) {
    if (rejection) errors[field] = rejectionMessages[rejection]
  }
  return Object.keys(errors).length > 0 ? { errors } : { name, email, phone }
}
