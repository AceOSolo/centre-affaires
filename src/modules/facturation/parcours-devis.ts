import { addDaysToIsoDate, toIsoDate } from '../../lib/dates.ts'
import type { BookingStatus } from '../reservations/schema.ts'
import type { ProposalStatus } from './schema-devis.ts'

/**
 * Parcours d'une demande chiffrée (ADR 089), règles pures :
 *
 *   Demande reçue → Prévalidée → Devis envoyé → Devis accepté
 *                                   (+ Refusée, Annulée)
 *
 * - « Demande reçue » : le devis existe (dans Dolibarr d'office, ADR 086),
 *   l'accueil ne l'a pas encore relu ;
 * - « Prévalidée » : l'accueil a donné son accord, le devis attend d'être
 *   repris par Dolibarr pour paraître chez le client ;
 * - « Devis envoyé » : le client le voit dans son espace et l'a reçu par
 *   courriel ; le créneau reste bloqué ;
 * - « Devis accepté » : réservation confirmée, service ouvert.
 *
 * Le même vocabulaire sert au back-office, à l'espace client, aux courriels
 * et aux cloches. « Confirmée » reste le mot d'une réservation sans devis
 * (enregistrée par l'équipe, ou confirmée d'emblée).
 */

export const requestStages = ['recue', 'prevalidee', 'devis_envoye', 'devis_accepte', 'confirmee', 'refusee', 'annulee'] as const
export type RequestStage = (typeof requestStages)[number]

export const requestStageLabels: Record<RequestStage, string> = {
  recue: 'Demande reçue',
  prevalidee: 'Prévalidée',
  devis_envoye: 'Devis envoyé',
  devis_accepte: 'Devis accepté',
  confirmee: 'Confirmée',
  refusee: 'Refusée',
  annulee: 'Annulée',
}

/**
 * Ce que le client lit de l'étape : la même étape, dite de son côté. Avant la
 * remise du devis, rien ne lui parle de prévalidation.
 */
export const requestStageClientLabels: Record<RequestStage, string> = {
  recue: 'Demande reçue, en cours d’étude',
  prevalidee: 'Demande reçue, en cours d’étude',
  devis_envoye: 'Devis envoyé, à accepter',
  devis_accepte: 'Devis accepté',
  confirmee: 'Confirmée',
  refusee: 'Refusée',
  annulee: 'Annulée',
}

export type ProposalFacts = {
  status: ProposalStatus
  prevalidatedAt: Date | null
  /** Remis au client sans attendre le CRM (ADR 106). */
  remittedAt?: Date | null
}

/**
 * Remis au client sans attendre le CRM (ADR 106) : prévalidé, encore « prêt »,
 * mais déjà dans l'espace client et parti par courriel.
 */
export function remittedWithoutCrm(proposal: ProposalFacts): boolean {
  return proposal.status === 'ready' && Boolean(proposal.prevalidatedAt && proposal.remittedAt)
}

/** Devis entre les mains du client, à accepter : envoyé par le CRM, ou remis sans lui. */
export function awaitingClient(proposal: ProposalFacts): boolean {
  return (proposal.status === 'sent' && Boolean(proposal.prevalidatedAt)) || remittedWithoutCrm(proposal)
}

/** Libellé d'un devis à l'accueil : « À compléter » tant qu'il est brouillon, l'étape ensuite. */
export function proposalBadgeLabel(proposal: ProposalFacts): string {
  return proposal.status === 'draft' ? 'À compléter' : requestStageLabels[proposalStage(proposal)]
}

/** Étape d'une demande en attente vue du client : celle de son devis remis, sinon « reçue ». */
export function proposalStageOf(
  remitted: readonly (ProposalFacts & { bookingId: string | null })[],
  bookingId: string,
): RequestStage {
  const proposal = remitted.find((candidate) => candidate.bookingId === bookingId)
  return proposal ? proposalStage(proposal) : 'recue'
}

/** Étape d'un devis seul (domiciliation, ou devis lu sans sa réservation). */
export function proposalStage(proposal: ProposalFacts): RequestStage {
  switch (proposal.status) {
    case 'accepted':
      return 'devis_accepte'
    case 'refused':
      return 'refusee'
    case 'cancelled':
      return 'annulee'
    case 'sent':
      return proposal.prevalidatedAt ? 'devis_envoye' : 'recue'
    default:
      if (remittedWithoutCrm(proposal)) return 'devis_envoye'
      return proposal.prevalidatedAt ? 'prevalidee' : 'recue'
  }
}

export type BookingFacts = {
  status: BookingStatus
  confirmedAt: Date | null
  cancelledByStaffId: string | null
}

/**
 * Étape d'une demande de réservation : la réservation et son devis vivant
 * (ou le dernier, annulé). Sans devis, la réservation dit seule où elle en est.
 */
export function requestStage(booking: BookingFacts, proposal: ProposalFacts | null | undefined): RequestStage {
  if (booking.status === 'cancelled') {
    if (proposal?.status === 'refused') return 'refusee'
    // Refusée par l'accueil avant toute confirmation ; annulée sinon.
    return !booking.confirmedAt && booking.cancelledByStaffId ? 'refusee' : 'annulee'
  }
  if (booking.status === 'confirmed') return proposal?.status === 'accepted' ? 'devis_accepte' : 'confirmee'
  if (!proposal || proposal.status === 'cancelled') return 'recue'
  return proposalStage(proposal)
}

/**
 * Le client voit son devis une fois prévalidé et repris par Dolibarr — ce
 * qu'il accepte est ce que Dolibarr a enregistré — ou remis par l'accueil sans
 * attendre le CRM (ADR 106), et le garde sous les yeux après l'issue.
 */
export function visibleToClient(proposal: ProposalFacts & { clientId: string | null }): boolean {
  if (!proposal.clientId || !proposal.prevalidatedAt) return false
  return ['sent', 'accepted', 'refused'].includes(proposal.status) || remittedWithoutCrm(proposal)
}

/**
 * Le courriel « Votre devis est prêt » part une fois (ADR 089, 106) : à la
 * remise sans le CRM, ou à l'arrivée dans le CRM d'un devis prévalidé qui
 * n'avait pas été remis.
 */
export function remittanceNoticeDue(proposal: ProposalFacts & { clientId: string | null }): boolean {
  if (!visibleToClient(proposal)) return false
  return remittedWithoutCrm(proposal) || (proposal.status === 'sent' && !proposal.remittedAt)
}

/**
 * « Remettre au client sans attendre Dolibarr » (ADR 106) : un devis prévalidé,
 * encore « prêt », pas déjà remis, d'une entreprise qui a un espace client —
 * et seulement si l'envoi au CRM a échoué ou ne peut pas se faire.
 */
export function canRemitWithoutCrm(
  proposal: ProposalFacts & { clientId: string | null },
  crm: { sendable: boolean; lastAttemptFailed: boolean },
): boolean {
  if (proposal.status !== 'ready' || !proposal.prevalidatedAt || proposal.remittedAt || !proposal.clientId) return false
  return !crm.sendable || crm.lastAttemptFailed
}

/** L'accueil peut prévalider : devis ouvert, pas encore prévalidé, chiffré. */
export function canPrevalidate(proposal: ProposalFacts & { lineCount: number }): boolean {
  return !proposal.prevalidatedAt && ['ready', 'sent'].includes(proposal.status) && proposal.lineCount > 0
}

/**
 * Durée de validité d'un devis, en jours, à partir du jour de la demande
 * (ADR 073). Ici plutôt que dans `devis-dolibarr.ts` : ce module pur sert
 * aussi au navigateur, sans le client réseau de Dolibarr.
 */
export const QUOTE_VALIDITY_DAYS = 90

/** Dernier jour de validité, au fuseau du centre : jour de la demande + 90 jours, comme dans Dolibarr (ADR 073). */
export function proposalValidUntil(createdAt: Date, timeZone: string): string {
  return addDaysToIsoDate(toIsoDate(createdAt, timeZone), QUOTE_VALIDITY_DAYS)
}

export const ACCEPTANCE_NAME_MAX = 200

export type AcceptanceRejection = 'case-non-cochee' | 'nom-manquant' | 'nom-trop-long' | 'pas-a-accepter' | 'expire'

export const acceptanceMessages: Record<AcceptanceRejection, string> = {
  'case-non-cochee': 'Cochez « J’accepte ce devis » pour l’accepter.',
  'nom-manquant': 'Écrivez votre nom et votre prénom sous l’acceptation.',
  'nom-trop-long': `Votre nom tient en ${ACCEPTANCE_NAME_MAX} caractères au plus.`,
  'pas-a-accepter': 'Ce devis n’est plus à accepter : il est déjà accepté, refusé ou retiré.',
  expire: 'Ce devis n’est plus valable. Contactez l’accueil pour en recevoir un nouveau.',
}

/**
 * Ce qui empêche d'accepter : case non cochée, nom absent, devis qui n'est
 * plus à accepter ou dont la validité est passée. `undefined` : l'acceptation
 * peut s'écrire.
 */
export function acceptanceRejection(input: {
  checked: boolean
  name: string
  proposal: ProposalFacts & { clientId: string | null; createdAt: Date }
  today: string
  timeZone: string
}): AcceptanceRejection | undefined {
  const { proposal } = input
  if (!awaitingClient(proposal) || !visibleToClient(proposal)) return 'pas-a-accepter'
  if (proposalValidUntil(proposal.createdAt, input.timeZone) < input.today) return 'expire'
  if (!input.checked) return 'case-non-cochee'
  const name = input.name.trim()
  if (!name) return 'nom-manquant'
  if (name.length > ACCEPTANCE_NAME_MAX) return 'nom-trop-long'
  return undefined
}

/**
 * Note privée posée sur la proposition close dans Dolibarr : qui a accepté, et
 * quand, au fuseau du centre. Rien pour une issue venue de Dolibarr.
 */
export function acceptanceNote(input: { name: string | null; acceptedAt: Date | null; number: string }, formatted: string): string {
  if (!input.name) return `Issue enregistrée par le site (devis ${input.number}).`
  return `Accepté dans l’espace client par ${input.name}, le ${formatted} (devis ${input.number}).`
}
