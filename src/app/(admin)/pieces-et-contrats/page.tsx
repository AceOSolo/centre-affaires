import Link from 'next/link'

import { CheckIcon, ClockIcon, FileTextIcon } from '../../../components/ui/icons.tsx'
import { requirePermission } from '../../../lib/auth/staff.ts'
import { formatDateTime } from '../../../lib/dates.ts'
import { currentTimeZone } from '../../../lib/tenant.ts'
import { dossierAwaitsStaff, listDomiciliationDossiers, type StaffDossier } from '../../../modules/contrats/domiciliation-queries.ts'
import { agreementStaffLabels } from '../../../modules/contrats/domiciliation-regles.ts'

export const metadata = { title: 'Pièces et contrats — Domiciliation' }

const proposalLabels = {
  accepted: 'Accepté',
  sent: 'Envoyé, à accepter',
  pending: 'À prévalider',
  none: 'Aucun',
} as const

function piecesSummary(dossier: StaffDossier): string {
  const total = dossier.pieces.length
  if (total === 0) return 'Aucune demandée'
  const received = dossier.pieces.filter((state) => state === 'received').length
  const missing = dossier.pieces.filter((state) => state === 'missing' || state === 'refused').length
  const accepted = dossier.pieces.filter((state) => state === 'accepted').length
  return [
    received > 0 && `${received} à vérifier`,
    missing > 0 && `${missing} attendue${missing > 1 ? 's' : ''} du client`,
    `${accepted} validée${accepted > 1 ? 's' : ''} sur ${total}`,
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * Domiciliation > Pièces et contrats (ADR 091) : les dossiers de
 * domiciliation en cours, ceux qui attendent l'accueil d'abord — pièces à
 * vérifier, contrat signé à valider. Chaque ligne mène au dossier, où l'on
 * valide ou refuse chaque pièce et où l'on remet, puis valide, le contrat.
 */
export default async function DossiersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requirePermission('pieces.valider')
  const all = [(await searchParams).tous].flat()[0] === '1'
  const [dossiers, timeZone] = await Promise.all([listDomiciliationDossiers({ all }), currentTimeZone()])
  const waiting = dossiers.filter(dossierAwaitsStaff).length

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Pièces et contrats</h1>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">
          Domiciliation : après le devis accepté, le client dépose ses pièces justificatives ; vous les validez ou les
          refusez, vous lui remettez le contrat, il le signe en ligne, vous le validez — son espace courrier s’ouvre
          alors.
        </p>
        <p className="mt-2 text-sm font-medium" aria-live="polite">
          {waiting === 0
            ? 'Aucun dossier ne vous attend.'
            : `${waiting} dossier${waiting > 1 ? 's vous attendent' : ' vous attend'} : pièces à vérifier ou contrat à valider.`}
        </p>
      </div>

      {dossiers.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center">
          <FileTextIcon size={24} className="mx-auto text-muted-foreground" />
          <p className="mx-auto mt-3 max-w-prose text-sm text-muted-foreground">
            Aucun dossier de domiciliation en cours. Une demande de domiciliation du site en ouvre un ; elle arrive dans
            Domiciliation &gt; Demandes.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-white">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Dossiers de domiciliation, ceux qui vous attendent d’abord</caption>
            <thead className="border-b border-border bg-muted text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2">Client</th>
                <th scope="col" className="px-4 py-2">Devis</th>
                <th scope="col" className="px-4 py-2">Pièces justificatives</th>
                <th scope="col" className="px-4 py-2">Contrat</th>
                <th scope="col" className="px-4 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {dossiers.map((dossier) => {
                const awaits = dossierAwaitsStaff(dossier)
                return (
                  <tr key={dossier.clientId} className="border-b border-border align-top last:border-0">
                    <td className="px-4 py-2 font-medium">
                      {dossier.clientName}
                      {awaits && (
                        <span className="ml-2 inline-flex items-center gap-1 rounded-full border border-primary px-2 text-xs font-medium text-primary">
                          <ClockIcon size={14} />À traiter
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      {dossier.proposal ? `${dossier.proposal.number} · ${proposalLabels[dossier.proposal.facts]}` : proposalLabels.none}
                    </td>
                    <td className="px-4 py-2">{piecesSummary(dossier)}</td>
                    <td className="px-4 py-2">
                      {dossier.agreementState ? (
                        <span className="inline-flex items-center gap-1">
                          {dossier.agreementState === 'validated' && <CheckIcon size={14} />}
                          {agreementStaffLabels[dossier.agreementState]}
                          {dossier.agreement?.signedAt && dossier.agreementState === 'signed' && (
                            <span className="text-muted-foreground tabular">
                              {' '}· le {formatDateTime(dossier.agreement.signedAt, timeZone)}
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">Pas encore remis</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Link
                        href={`/pieces-et-contrats/${dossier.clientId}`}
                        className="inline-flex min-h-8 items-center font-medium text-primary underline-offset-2 hover:underline"
                      >
                        Ouvrir le dossier<span className="sr-only"> de {dossier.clientName}</span>
                      </Link>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-sm">
        {all ? (
          <Link href="/pieces-et-contrats" className="font-medium text-primary underline-offset-2 hover:underline">
            Ne montrer que les dossiers en cours
          </Link>
        ) : (
          <Link href="/pieces-et-contrats?tous=1" className="font-medium text-primary underline-offset-2 hover:underline">
            Voir aussi les dossiers terminés (domiciliation ouverte)
          </Link>
        )}
      </p>
    </div>
  )
}
