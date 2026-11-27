import { requirePermission } from '../../../../../../lib/auth/staff.ts'
import { findForwardProof, serveForwardProof } from '../../../../../../modules/courrier/reexpedition.ts'

/** Preuve d'envoi d'une réexpédition (bordereau, preuve de dépôt), pour l'équipe (ADR 092). */
export async function GET(_request: Request, { params }: { params: Promise<{ requestId: string }> }) {
  // Une route ne passe pas par la coque du back-office : elle se protège seule.
  await requirePermission('courrier.gerer')
  const { requestId } = await params
  const proof = await findForwardProof(requestId)
  if (!proof) return new Response('Preuve d’envoi introuvable.', { status: 404 })
  return serveForwardProof(proof)
}
