import { withTenant } from '../../db/index.ts'
import { appUrl } from '../../lib/courriel.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { findAgreementForMessage } from '../contrats/domiciliation-queries.ts'
import { alertAddresses } from './alertes.ts'
import { notify, type NotificationOutcome, type NotifyOptions } from './moteur.ts'

/**
 * Déclencheurs du contrat de domiciliation (ADR 091) : remis (au client),
 * signé (aux destinataires des alertes « Domiciliation »), validé (au client,
 * son courrier s'ouvre). Ne lèvent jamais ; rendent `null` quand l'événement
 * n'a pas lieu d'être. Jamais le document lui-même (ADR 015).
 */

async function guarded(
  label: string,
  run: () => Promise<NotificationOutcome | null>,
): Promise<NotificationOutcome | null> {
  try {
    return await run()
  } catch (error) {
    console.error(`Notification impossible : ${label}`, error)
    return null
  }
}

async function load(agreementId: string, options: NotifyOptions) {
  const tenantId = options.tenantId ?? currentTenantId()
  const agreement = await withTenant(tenantId, (tx) => findAgreementForMessage(tx, agreementId), options.database)
  return { tenantId, agreement }
}

/** Contrat remis : au client, pour qu'il le lise et le signe. */
export function notifyDomiciliationContractRemitted(agreementId: string, options: NotifyOptions = {}) {
  return guarded('contrat de domiciliation remis', async () => {
    const { agreement } = await load(agreementId, options)
    if (!agreement || agreement.status !== 'remitted') return null
    return notify(
      {
        event: 'domiciliation_contract_remitted',
        clientId: agreement.clientId,
        related: { type: 'domiciliation_agreement', id: agreement.id },
        values: { client: agreement.clientName, lien: appUrl('/compte/pieces') },
      },
      options,
    )
  })
}

/** Contrat signé par le client : à l'accueil, pour le valider. */
export function notifyDomiciliationContractSigned(agreementId: string, options: NotifyOptions = {}) {
  return guarded('contrat de domiciliation signé', async () => {
    const { tenantId, agreement } = await load(agreementId, options)
    if (!agreement || agreement.status !== 'signed') return null
    return notify(
      {
        event: 'domiciliation_contract_signed',
        clientId: agreement.clientId,
        related: { type: 'domiciliation_agreement', id: agreement.id },
        recipients: await alertAddresses(tenantId, 'domiciliation', options),
        values: {
          client: agreement.clientName,
          signataire: agreement.signerName ?? agreement.clientName,
          lien: appUrl(`/pieces-et-contrats/${agreement.clientId}#contrat`),
        },
      },
      options,
    )
  })
}

/** Contrat validé : au client, sa domiciliation est ouverte. */
export function notifyDomiciliationContractValidated(agreementId: string, options: NotifyOptions = {}) {
  return guarded('contrat de domiciliation validé', async () => {
    const { agreement } = await load(agreementId, options)
    if (!agreement || agreement.status !== 'validated') return null
    return notify(
      {
        event: 'domiciliation_contract_validated',
        clientId: agreement.clientId,
        related: { type: 'domiciliation_agreement', id: agreement.id },
        values: { client: agreement.clientName, lien: appUrl('/compte/courrier') },
      },
      options,
    )
  })
}
