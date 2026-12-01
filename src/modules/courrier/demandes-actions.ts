'use server'

import { revalidatePath } from 'next/cache'
import { redirect, unstable_rethrow } from 'next/navigation'
import { after } from 'next/server'

import { sendConsumptionInvoicesToDolibarr } from '../crm/factures-brouillon-envoi.ts'

import { requirePermission } from '../../lib/auth/staff.ts'
import { isUuid } from '../../lib/uuid.ts'
import { discardRequestDrafts } from './depots.ts'
import {
  MailRequestError,
  cancelMailRequestForClient,
  completeForwardRequest,
  refuseMailRequest,
  startMailRequest,
  startMailRequests,
  updateForwardShipping,
} from './demandes-queries.ts'
import {
  readPostage,
  readRefusalReason,
  readRequestFilters,
  readTrackingNumber,
  requestFiltersQuery,
} from './demandes-regles.ts'
import { readScan, type ScanFile } from './fichiers.ts'
import { discardProofObject, findForwardProof, uploadForwardProof, type StoredProof } from './reexpedition.ts'
import { notifyMailRequestDone, notifyMailRequestRefused, notifyMailRequestStarted } from './notifications.ts'

/**
 * Traitement des demandes par l'accueil (R21, ADR 037). Chaque action se
 * protège elle-même (`requirePermission`, ADR 008, ADR 019) : le droit est
 * celui du courrier.
 *
 * Succès : retour à l'écran de traitement de la demande (ADR 079), avec une
 * confirmation annoncée (`?fait=`). Échec :
 * l'état rendu au formulaire — un refus de la base (CA008) dit pourquoi. Une
 * erreur imprévue est journalisée pour l'exploitation et dite en français,
 * jamais en page d'erreur du serveur (ADR 057).
 */
export type RequestActionState = {
  error?: string
  fieldErrors?: Record<string, string>
  values?: Record<string, string>
} | null

const text = (formData: FormData, key: string) => String(formData.get(key) ?? '').trim()

function done(requestId: string, notice: string): never {
  revalidatePath('/courrier', 'layout')
  revalidatePath('/compte/courrier', 'layout')
  revalidatePath('/demandes')
  redirect(`/courrier/demandes/${requestId}?fait=${notice}`)
}

const UNEXPECTED =
  'Le serveur n’a pas pu enregistrer cette étape : rien n’a été modifié. Réessayez ; si cela se reproduit, prévenez la personne qui administre l’application.'

/**
 * Refus métier rendu au formulaire. Une erreur imprévue — de la base ou
 * d'ailleurs — est journalisée avec son contexte (`docker compose logs app`)
 * et dite à l'écran : la transaction l'a annulée, rien n'est écrit.
 */
function refusal(error: unknown, context: string): RequestActionState {
  // Une redirection de Next (session expirée, droit manquant) n'est pas une erreur.
  unstable_rethrow(error)
  if (error instanceof MailRequestError) return { error: error.message }
  console.error(`${context} : erreur imprévue`, error)
  return { error: UNEXPECTED }
}

export async function startMailRequestAction(
  _previous: RequestActionState,
  formData: FormData,
): Promise<RequestActionState> {
  const { member } = await requirePermission('courrier.gerer')
  const id = text(formData, 'id')
  let result
  try {
    result = await startMailRequest(id, member.id)
  } catch (error) {
    return refusal(error, `Validation de la demande de courrier ${id}`)
  }
  // « Prévenir le client de la prise en charge » (ADR 092) : l'avis part après la réponse.
  after(() => notifyMailRequestStarted(result.id))
  // L'écran de traitement ne montre que ce qui sert à cette demande (ADR 079).
  done(result.id, 'validee')
}

/** Files d'où part une validation groupée, et où elle revient. */
const groupReturns = ['/courrier/demandes', '/demandes'] as const

/**
 * Validation groupée (« Prendre en charge » jusqu'à l'ADR 079), depuis la file
 * du courrier ou depuis « Demandes » (ADR 048, ADR 057) : chaque demande
 * cochée pour son compte — une demande
 * annulée entre-temps par le client est comptée à part, une panne sur l'une
 * n'arrête pas les autres. Retour à la file d'origine, filtres gardés, avec
 * le bilan.
 */
export async function startMailRequestsAction(formData: FormData): Promise<void> {
  const { member } = await requirePermission('courrier.gerer')
  const ids = [...new Set(formData.getAll('ids').map(String))].slice(0, 200)
  const startedIds: string[] = []
  const { started, skipped, failed } = await startMailRequests(ids, member.id, (id) => startedIds.push(id))
  after(async () => {
    for (const id of startedIds) await notifyMailRequestStarted(id)
  })
  const outcome = `prises=${started}&ignorees=${skipped}${failed > 0 ? `&echecs=${failed}` : ''}`
  revalidatePath('/courrier', 'layout')
  revalidatePath('/compte/courrier', 'layout')
  revalidatePath('/demandes')

  const back = groupReturns.find((path) => path === text(formData, 'retour')) ?? '/courrier/demandes'
  if (back === '/demandes') {
    const product = text(formData, 'produit') === 'domiciliation' ? 'produit=domiciliation&' : ''
    redirect(`/demandes?${product}${outcome}#courrier`)
  }
  const filters = readRequestFilters({
    etat: text(formData, 'etat'),
    nature: text(formData, 'nature'),
    page: text(formData, 'page'),
  })
  const client = text(formData, 'client')
  const query = requestFiltersQuery(
    { state: filters.state, kindSlug: filters.kindSlug, clientId: isUuid(client) ? client : undefined },
    filters.page,
  )
  redirect(`/courrier/demandes${query}${query ? '&' : '?'}${outcome}`)
}

export async function refuseMailRequestAction(
  _previous: RequestActionState,
  formData: FormData,
): Promise<RequestActionState> {
  const { member } = await requirePermission('courrier.gerer')
  const values = { refusalReason: text(formData, 'refusalReason') }
  const reason = readRefusalReason(values.refusalReason)
  if (reason.error !== undefined) return { fieldErrors: { refusalReason: reason.error }, values }

  let result
  try {
    result = await refuseMailRequest(text(formData, 'id'), member.id, reason.value)
  } catch (error) {
    return { ...refusal(error, `Refus de la demande de courrier ${text(formData, 'id')}`), values }
  }
  // Un contenu déposé pour cette demande ne sera jamais validé (ADR 079) :
  // purgé tout de suite. Un échec ne revient pas sur le refus, déjà écrit.
  await discardRequestDrafts(result.id).catch((error: unknown) =>
    console.error(`Purge des dépôts de la demande refusée ${result.id} impossible`, error),
  )
  after(() => notifyMailRequestRefused(result.id))
  done(result.id, 'refus')
}

export async function cancelMailRequestForClientAction(
  _previous: RequestActionState,
  formData: FormData,
): Promise<RequestActionState> {
  const { member } = await requirePermission('courrier.gerer')
  let result
  try {
    result = await cancelMailRequestForClient(text(formData, 'id'), member.id)
  } catch (error) {
    return refusal(error, `Annulation de la demande de courrier ${text(formData, 'id')}`)
  }
  done(result.id, 'annulation')
}

/**
 * Suivi, frais et preuve d'envoi saisis : lus et vérifiés ensemble, pour un
 * résumé d'erreurs complet. La preuve (photo ou PDF, ADR 092) est lue sur ses
 * premiers octets, comme une numérisation.
 */
async function readShipping(formData: FormData) {
  const values = {
    trackingNumber: text(formData, 'trackingNumber'),
    postage: text(formData, 'postage'),
  }
  const fieldErrors: Record<string, string> = {}
  const tracking = readTrackingNumber(values.trackingNumber)
  if (tracking.error !== undefined) fieldErrors.trackingNumber = tracking.error
  const postage = readPostage(values.postage)
  if (postage.error !== undefined) fieldErrors.postage = postage.error
  const proof = await readScan(formData.get('proof'))
  if (proof.error !== undefined) fieldErrors.proof = proof.error
  if (tracking.error !== undefined || postage.error !== undefined || proof.error !== undefined) {
    return { values, fieldErrors }
  }
  return { values, shipping: { trackingNumber: tracking.value, postageCents: postage.cents }, proofFile: proof.scan }
}

/**
 * Enregistre l'envoi avec sa preuve : le fichier est déposé d'abord, la base
 * l'inscrit ensuite ; s'il n'est pas retenu, il est effacé. La preuve qu'il
 * remplace est effacée après coup.
 */
async function withProof<T>(
  proofFile: ScanFile | undefined,
  replaced: string | undefined,
  write: (proof: StoredProof | undefined) => Promise<T>,
): Promise<T> {
  const proof = proofFile ? await uploadForwardProof(proofFile) : undefined
  let result: T
  try {
    result = await write(proof)
  } catch (error) {
    if (proof) await discardProofObject(proof.storageKey)
    throw error
  }
  if (proof && replaced && replaced !== proof.storageKey) await discardProofObject(replaced)
  return result
}

export async function completeForwardRequestAction(
  _previous: RequestActionState,
  formData: FormData,
): Promise<RequestActionState> {
  const { member } = await requirePermission('courrier.gerer')
  const read = await readShipping(formData)
  if (!read.shipping) return { fieldErrors: read.fieldErrors, values: read.values }
  const shipping = read.shipping

  let result
  try {
    result = await withProof(read.proofFile, undefined, (proof) =>
      completeForwardRequest(text(formData, 'id'), member.id, { ...shipping, proof }),
    )
  } catch (error) {
    return { ...refusal(error, `Réexpédition de la demande de courrier ${text(formData, 'id')}`), values: read.values }
  }
  after(() => notifyMailRequestDone(result.id))
  after(sendConsumptionInvoicesToDolibarr)
  done(result.id, 'reexpediee')
}

export async function updateForwardShippingAction(
  _previous: RequestActionState,
  formData: FormData,
): Promise<RequestActionState> {
  await requirePermission('courrier.gerer')
  const read = await readShipping(formData)
  if (!read.shipping) return { fieldErrors: read.fieldErrors, values: read.values }
  const shipping = read.shipping
  const id = text(formData, 'id')

  let result
  try {
    const previous = read.proofFile ? await findForwardProof(id) : undefined
    result = await withProof(read.proofFile, previous?.storageKey, (proof) => updateForwardShipping(id, { ...shipping, proof }))
  } catch (error) {
    return { ...refusal(error, `Suivi de la réexpédition ${text(formData, 'id')}`), values: read.values }
  }
  // L'affranchissement relevé rend la réexpédition facturable (ADR 093, ADR 101).
  after(sendConsumptionInvoicesToDolibarr)
  done(result.id, 'envoi')
}
