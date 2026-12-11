'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { after } from 'next/server'

import { todayIsoDate } from '../../lib/dates.ts'
import { requirePermission } from '../../lib/auth/staff.ts'
import { currentTenant } from '../../lib/tenant.ts'
import { isUuid } from '../../lib/uuid.ts'
import { requireClientAccount } from '../clients/session.ts'
import { notifyBookingRequestAccepted } from '../notifications/declencheurs-reservations.ts'
import { notifyProposalAccepted, notifyProposalRemitted } from '../notifications/declencheurs-devis.ts'
import { syncBookingsToGoogleCalendar } from '../reservations/agenda-google-queries.ts'
import { sendReadyProposalsToDolibarr } from './devis-dolibarr-declencheur.ts'
import { pushProposalNow } from './devis-dolibarr-envoi.ts'
import { acceptanceMessages, acceptanceRejection } from './parcours-devis.ts'
import {
  acceptProposalAsClient,
  findPortalProposal,
  prevalidateProposal,
  remitProposalWithoutCrm,
} from './parcours-devis-queries.ts'
import type { ProposalActionState } from './propositions-actions.ts'

/**
 * Actions du parcours devis (ADR 089) : la prévalidation par l'accueil, et
 * l'acceptation par le client depuis son espace.
 */

/** Retour sûr : une adresse du back-office, jamais un autre site. */
function safeReturn(value: FormDataEntryValue | null): string | null {
  const path = typeof value === 'string' ? value : ''
  return path.startsWith('/') && !path.startsWith('//') ? path : null
}

/**
 * L'accueil prévalide la demande : son devis est remis au client. Déjà dans
 * Dolibarr, il paraît tout de suite dans l'espace client et part par
 * courriel ; sinon, au prochain envoi.
 */
export async function prevalidateProposalAction(
  _previous: ProposalActionState,
  formData: FormData,
): Promise<ProposalActionState> {
  const { member } = await requirePermission('demandes.traiter')
  const proposalId = String(formData.get('proposalId') ?? '')
  if (!isUuid(proposalId)) return { error: 'Devis introuvable.' }
  const outcome = await prevalidateProposal(proposalId, member.id)
  if (outcome.result === 'refuse') return { error: outcome.message }
  if (outcome.status === 'sent') after(() => notifyProposalRemitted(proposalId))
  else after(() => sendReadyProposalsToDolibarr())
  revalidatePath('/demandes')
  revalidatePath('/devis')
  revalidatePath(`/devis/${proposalId}`)
  if (outcome.bookingId) revalidatePath(`/reservations/${outcome.bookingId}`)
  redirect(safeReturn(formData.get('retour')) ?? `/devis/${proposalId}?enregistre=prevalide`)
}

/**
 * « Envoyer maintenant à Dolibarr » (ADR 106) : le devis part tout de suite,
 * par le même chemin que l'envoi automatique, même si celui-ci est coupé. Le
 * journal des échanges garde les appels, et une ligne de plus : qui a forcé,
 * quand, avec quelle issue. Réussi, le devis prévalidé part au client comme
 * d'habitude ; échoué, l'erreur s'affiche sous le bouton.
 */
export async function sendProposalNowAction(
  _previous: ProposalActionState,
  formData: FormData,
): Promise<ProposalActionState> {
  const { member } = await requirePermission('demandes.traiter')
  const proposalId = String(formData.get('proposalId') ?? '')
  if (!isUuid(proposalId)) return { error: 'Devis introuvable.' }
  const outcome = await pushProposalNow(proposalId, { name: member.fullName ?? member.email })
  revalidatePath('/devis')
  revalidatePath(`/devis/${proposalId}`)
  revalidatePath('/compte', 'layout')
  // La fiche relit l'essai au journal : l'erreur y reste après un rechargement.
  redirect(`/devis/${proposalId}?enregistre=${outcome.result === 'ok' ? 'envoye' : 'envoi-echoue'}`)
}

/**
 * « Remettre au client sans attendre Dolibarr » (ADR 106) : le devis prévalidé
 * paraît dans l'espace client et part par courriel, avec les données du site.
 * Il garde sa place dans la file vers le CRM. Qui et quand : sur le devis.
 */
export async function remitWithoutCrmAction(
  _previous: ProposalActionState,
  formData: FormData,
): Promise<ProposalActionState> {
  const { member } = await requirePermission('demandes.traiter')
  const proposalId = String(formData.get('proposalId') ?? '')
  if (!isUuid(proposalId)) return { error: 'Devis introuvable.' }
  const outcome = await remitProposalWithoutCrm(proposalId, member.id)
  if (outcome.result === 'refuse') return { error: outcome.message }
  after(() => notifyProposalRemitted(proposalId))
  revalidatePath('/demandes')
  revalidatePath('/devis')
  revalidatePath(`/devis/${proposalId}`)
  revalidatePath('/compte', 'layout')
  if (outcome.bookingId) revalidatePath(`/reservations/${outcome.bookingId}`)
  redirect(`/devis/${proposalId}?enregistre=remis`)
}

export type AcceptanceState = {
  error?: string
  fieldErrors?: { accepte?: string; nom?: string }
  values?: { nom: string }
} | null

/**
 * Le client accepte son devis : case « J'accepte ce devis » et son nom,
 * horodatés et journalisés par la base. La demande est confirmée dans la même
 * écriture ; l'acceptation part ensuite vers Dolibarr (proposition signée).
 */
export async function acceptProposalAction(_previous: AcceptanceState, formData: FormData): Promise<AcceptanceState> {
  const { accounts } = await requireClientAccount()
  const proposalId = String(formData.get('proposalId') ?? '')
  const name = String(formData.get('nom') ?? '')
  const checked = formData.get('accepte') === 'oui'
  const values = { nom: name }
  if (!isUuid(proposalId)) return { error: 'Devis introuvable.', values }
  const proposal = await findPortalProposal(accounts, proposalId)
  if (!proposal) return { error: 'Devis introuvable.', values }
  const tenant = await currentTenant()
  const rejection = acceptanceRejection({
    checked,
    name,
    proposal,
    today: todayIsoDate(tenant.timezone),
    timeZone: tenant.timezone,
  })
  if (rejection === 'case-non-cochee') return { fieldErrors: { accepte: acceptanceMessages[rejection] }, values }
  if (rejection === 'nom-manquant' || rejection === 'nom-trop-long') {
    return { fieldErrors: { nom: acceptanceMessages[rejection] }, values }
  }
  if (rejection) return { error: acceptanceMessages[rejection], values }

  const accepted = await acceptProposalAsClient({ accounts, proposalId, name })
  if (accepted.result === 'refuse') return { error: accepted.message, values }

  after(async () => {
    await notifyProposalAccepted(proposalId)
    if (proposal.bookingId) await notifyBookingRequestAccepted(proposal.bookingId)
    await syncBookingsToGoogleCalendar(accepted.bookingIds)
    // Signée dans Dolibarr au même passage que les envois (ADR 089).
    await sendReadyProposalsToDolibarr()
  })
  revalidatePath('/compte', 'layout')
  revalidatePath('/demandes')
  revalidatePath('/devis')
  redirect(`/compte/devis/${proposalId}?accepte=1`)
}
