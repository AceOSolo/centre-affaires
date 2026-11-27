import { requirePermission } from '../../../../../../lib/auth/staff.ts'
import { findAgreementPdfForStaff } from '../../../../../../modules/contrats/domiciliation-queries.ts'
import { serveContractPdf } from '../../../../../../modules/contrats/domiciliation-servir.ts'

/** Le contrat de domiciliation remis à un client, pour l'accueil (ADR 091). */
export async function GET(_request: Request, { params }: { params: Promise<{ agreementId: string }> }) {
  await requirePermission('pieces.valider')
  const { agreementId } = await params
  const pdf = await findAgreementPdfForStaff(agreementId)
  if (!pdf) return new Response('Contrat introuvable.', { status: 404 })
  return serveContractPdf(pdf)
}
