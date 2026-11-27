'use server'

import { revalidatePath } from 'next/cache'
import { after } from 'next/server'

import { DocumentKeyError } from '../../lib/chiffrement-documents.ts'
import { requirePermission } from '../../lib/auth/staff.ts'
import {
  notifyDomiciliationContractRemitted,
  notifyDomiciliationContractValidated,
} from '../notifications/declencheurs-domiciliation.ts'
import {
  DomiciliationContractRefusal,
  remitAgreement,
  uploadContractModel,
  validateAgreement,
  withdrawAgreement,
} from './domiciliation-queries.ts'
import { checkContractPdf, contractFileName, parseWithdrawalReason } from './domiciliation-regles.ts'

/**
 * Le contrat de domiciliation côté équipe (ADR 091) : déposer le modèle du
 * centre, remettre un contrat au client, le valider une fois signé, ou le
 * retirer. Chaque action rend un état : succès ou refus lisible.
 */

export type ContractActionState = { ok?: string; error?: string } | null

function refresh(clientId: string) {
  revalidatePath(`/pieces-et-contrats/${clientId}`)
  revalidatePath('/pieces-et-contrats')
  revalidatePath(`/clients/${clientId}`)
}

/** Le PDF joint à un formulaire, s'il y en a un ; une erreur lisible sinon. */
async function readPdf(value: FormDataEntryValue | null): Promise<{ bytes: Uint8Array; fileName: string } | { error: string } | null> {
  if (!value || typeof value === 'string' || value.size === 0) return null
  const bytes = new Uint8Array(await value.arrayBuffer())
  const problem = checkContractPdf(bytes)
  return problem ? { error: problem } : { bytes, fileName: contractFileName(value.name) }
}

const unavailable = 'Le dépôt de documents est momentanément indisponible. Réessayez plus tard.'

/** Réglages : un nouveau modèle de contrat, pour les remises suivantes. */
export async function uploadContractModelAction(_previous: ContractActionState, formData: FormData): Promise<ContractActionState> {
  const { member } = await requirePermission('centre.configurer')
  const pdf = await readPdf(formData.get('fichier'))
  if (!pdf) return { error: 'Choisissez le contrat à déposer, en PDF.' }
  if ('error' in pdf) return { error: pdf.error }
  try {
    await uploadContractModel({ ...pdf, staffMemberId: member.id })
  } catch (error) {
    if (error instanceof DomiciliationContractRefusal) return { error: error.message }
    if (error instanceof DocumentKeyError) return { error: unavailable }
    console.error('Modèle de contrat non déposé', error)
    return { error: 'Le modèle n’a pas pu être déposé. Réessayez dans un instant.' }
  }
  revalidatePath('/reglages/contrat-domiciliation')
  return { ok: `Modèle déposé : ${pdf.fileName}. Il servira aux prochains contrats remis.` }
}

/** Remettre le contrat au client : le modèle du centre, ou le PDF joint pour lui. */
export async function remitAgreementAction(_previous: ContractActionState, formData: FormData): Promise<ContractActionState> {
  const { member } = await requirePermission('pieces.valider')
  const clientId = String(formData.get('clientId') ?? '')
  const pdf = await readPdf(formData.get('fichier'))
  if (pdf && 'error' in pdf) return { error: pdf.error }
  try {
    const id = await remitAgreement({ clientId, staffMemberId: member.id, pdf: pdf ?? undefined })
    after(() => notifyDomiciliationContractRemitted(id))
  } catch (error) {
    if (error instanceof DomiciliationContractRefusal) return { error: error.message }
    if (error instanceof DocumentKeyError) return { error: unavailable }
    console.error('Contrat de domiciliation non remis', error)
    return { error: 'Le contrat n’a pas pu être remis. Réessayez dans un instant.' }
  }
  refresh(clientId)
  return { ok: 'Contrat remis : le client est prévenu et peut le signer depuis son espace.' }
}

/** Valider le contrat signé : la domiciliation s'ouvre. */
export async function validateAgreementAction(_previous: ContractActionState, formData: FormData): Promise<ContractActionState> {
  const { member } = await requirePermission('pieces.valider')
  const agreementId = String(formData.get('agreementId') ?? '')
  try {
    const clientId = await validateAgreement(agreementId, member.id)
    after(() => notifyDomiciliationContractValidated(agreementId))
    refresh(clientId)
  } catch (error) {
    if (error instanceof DomiciliationContractRefusal) return { error: error.message }
    throw error
  }
  return { ok: 'Contrat validé : la domiciliation est ouverte, le client est prévenu.' }
}

/** Retirer un contrat pas encore validé, pour en remettre un autre. */
export async function withdrawAgreementAction(_previous: ContractActionState, formData: FormData): Promise<ContractActionState> {
  const { member } = await requirePermission('pieces.valider')
  const agreementId = String(formData.get('agreementId') ?? '')
  const reason = parseWithdrawalReason(String(formData.get('reason') ?? ''))
  if (!reason.ok) return { error: reason.error }
  try {
    const clientId = await withdrawAgreement(agreementId, member.id, reason.reason)
    refresh(clientId)
  } catch (error) {
    if (error instanceof DomiciliationContractRefusal) return { error: error.message }
    throw error
  }
  return { ok: 'Contrat retiré. Vous pouvez en remettre un autre.' }
}
