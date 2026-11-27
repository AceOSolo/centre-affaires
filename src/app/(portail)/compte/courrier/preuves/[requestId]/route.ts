import { requireClientAccount } from '../../../../../../modules/clients/session.ts'
import { findForwardProofForAccounts, serveForwardProof } from '../../../../../../modules/courrier/reexpedition.ts'

/**
 * Preuve d'envoi d'une réexpédition, pour une personne de l'entreprise du pli
 * (ADR 092). Une demande d'une autre entreprise est introuvable, comme une
 * demande qui n'existe pas.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ requestId: string }> }) {
  const { accounts } = await requireClientAccount()
  const { requestId } = await params
  const proof = await findForwardProofForAccounts(requestId, accounts)
  if (!proof) return new Response('Preuve d’envoi introuvable.', { status: 404 })
  return serveForwardProof(proof)
}
