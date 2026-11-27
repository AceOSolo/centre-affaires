'use server'

import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { after } from 'next/server'

import { ipDuVisiteur } from '../../lib/anti-robot.ts'
import { requireClientAccount } from '../clients/session.ts'
import { notifyDomiciliationContractSigned } from '../notifications/declencheurs-domiciliation.ts'
import { DomiciliationContractRefusal, signAgreement } from './domiciliation-queries.ts'
import { parseSignature, signerUserAgent, type SignatureErrors } from './domiciliation-regles.ts'

export type SignatureState = { ok?: string; error?: string; errors?: SignatureErrors; name?: string } | null

/**
 * Signature du contrat de domiciliation depuis l'espace client (ADR 091) :
 * la case cochée et le nom ; la base horodate, le site garde l'adresse IP
 * (lue derrière le relais) et le navigateur. L'accueil est prévenu.
 */
export async function signAgreementAction(_previous: SignatureState, formData: FormData): Promise<SignatureState> {
  const { accounts } = await requireClientAccount()
  const clientId = String(formData.get('clientId') ?? '')
  const agreementId = String(formData.get('agreementId') ?? '')
  const account = accounts.find((candidate) => candidate.clientId === clientId)
  if (!account) return { error: 'Cette société n’est pas rattachée à votre compte.' }

  const parsed = parseSignature({ consent: formData.get('consent'), name: formData.get('name') })
  if (!parsed.ok) return { errors: parsed.errors, name: String(formData.get('name') ?? '') }

  const incoming = await headers()
  try {
    await signAgreement({
      account,
      agreementId,
      name: parsed.name,
      ip: ipDuVisiteur(incoming),
      userAgent: signerUserAgent(incoming.get('user-agent')),
    })
  } catch (error) {
    if (error instanceof DomiciliationContractRefusal) return { error: error.message }
    console.error('Contrat de domiciliation non signé', error)
    return { error: 'La signature n’a pas pu être enregistrée. Réessayez dans un instant.' }
  }
  after(() => notifyDomiciliationContractSigned(agreementId))
  revalidatePath('/compte/pieces')
  revalidatePath('/compte')
  return { ok: 'Contrat signé. L’équipe du centre le valide ; vous serez prévenu de l’ouverture de votre domiciliation.' }
}
