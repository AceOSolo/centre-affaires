import { requireClientAccount } from '../../../../../../modules/clients/session.ts'
import { findAgreementPdfForAccounts } from '../../../../../../modules/contrats/domiciliation-queries.ts'
import { serveContractPdf } from '../../../../../../modules/contrats/domiciliation-servir.ts'

/**
 * Le contrat de domiciliation ouvert depuis l'espace client (ADR 091) : ceux
 * des entreprises du compte seulement. Même réponse pour « n'existe pas » et
 * « pas à vous ».
 */
export async function GET(_request: Request, { params }: { params: Promise<{ agreementId: string }> }) {
  const { accounts } = await requireClientAccount()
  const { agreementId } = await params
  const pdf = await findAgreementPdfForAccounts(agreementId, accounts)
  if (!pdf) return new Response('Contrat introuvable.', { status: 404 })
  return serveContractPdf(pdf)
}
