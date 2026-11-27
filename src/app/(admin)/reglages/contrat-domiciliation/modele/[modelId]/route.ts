import { requirePermission } from '../../../../../../lib/auth/staff.ts'
import { findModelPdf } from '../../../../../../modules/contrats/domiciliation-queries.ts'
import { serveContractPdf } from '../../../../../../modules/contrats/domiciliation-servir.ts'

/** Le modèle de contrat de domiciliation du centre (ADR 091). */
export async function GET(_request: Request, { params }: { params: Promise<{ modelId: string }> }) {
  await requirePermission('centre.configurer')
  const { modelId } = await params
  const pdf = await findModelPdf(modelId)
  if (!pdf) return new Response('Modèle introuvable.', { status: 404 })
  return serveContractPdf(pdf)
}
