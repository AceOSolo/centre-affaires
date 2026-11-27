import { and, eq, inArray, isNotNull } from 'drizzle-orm'

import { withTenant, type Database, type Transaction } from '../../db/index.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { inClientSpace, type ClientAccount } from '../clients/comptes.ts'
import {
  effectiveMailBillingMode,
  resolveMailBillingSettings,
  type MailBillingSettings,
} from './facturation-regles.ts'
import { clientMailBilling, mailBillingSettings, type MailBillingMode } from './schema-facturation.ts'

/**
 * Facturation du courrier (ADR 093) : le réglage du centre et le mode de
 * chaque client, lus par le registre des consommations (ADR 066), la fiche
 * client et l'espace client.
 */

export type MailBilling = MailBillingSettings & {
  /** Le mode de chaque client qui en a un à lui. */
  clientModes: ReadonlyMap<string, MailBillingMode>
  /** Le mode effectif d'un client. */
  modeOf: (clientId: string) => MailBillingMode
}

async function readSettings(tx: Transaction, tenantId: string): Promise<MailBillingSettings> {
  const [row] = await tx
    .select({ defaultMode: mailBillingSettings.defaultMode, monthlyDay: mailBillingSettings.monthlyDay })
    .from(mailBillingSettings)
    .where(eq(mailBillingSettings.tenantId, tenantId))
    .limit(1)
  return resolveMailBillingSettings(row)
}

/** Le réglage du centre et les modes des clients, dans la transaction de l'appelant. */
export async function readMailBilling(tx: Transaction, tenantId: string, clientIds?: readonly string[]): Promise<MailBilling> {
  if (clientIds && clientIds.length === 0) clientIds = undefined
  const settings = await readSettings(tx, tenantId)
  const rows = await tx
    .select({ clientId: clientMailBilling.clientId, mode: clientMailBilling.mode })
    .from(clientMailBilling)
    .where(
      and(
        eq(clientMailBilling.tenantId, tenantId),
        isNotNull(clientMailBilling.mode),
        clientIds ? inArray(clientMailBilling.clientId, [...clientIds]) : undefined,
      ),
    )
  const clientModes = new Map(rows.map((row) => [row.clientId, row.mode!]))
  return {
    ...settings,
    clientModes,
    modeOf: (clientId) => effectiveMailBillingMode(clientModes.get(clientId), settings),
  }
}

export function loadMailBillingSettings(database?: Database): Promise<MailBillingSettings> {
  const tenantId = currentTenantId()
  return withTenant(tenantId, (tx) => readSettings(tx, tenantId), database)
}

/** Crée ou remplace le réglage du centre : une ligne par centre. */
export async function saveMailBillingSettings(
  settings: MailBillingSettings,
  staffMemberId: string | null,
  database?: Database,
): Promise<void> {
  const tenantId = currentTenantId()
  const values = { ...settings, updatedBy: staffMemberId }
  await withTenant(
    tenantId,
    (tx) => tx.insert(mailBillingSettings).values({ tenantId, ...values }).onDuplicateKeyUpdate({ set: values }),
    database,
  )
}

/** Le mode d'un client (nul : celui du centre) et le réglage du centre, pour sa fiche. */
export async function loadClientMailBilling(
  clientId: string,
  database?: Database,
): Promise<{ own: MailBillingMode | null; settings: MailBillingSettings }> {
  const tenantId = currentTenantId()
  return withTenant(
    tenantId,
    async (tx) => {
      const billing = await readMailBilling(tx, tenantId, [clientId])
      return {
        own: billing.clientModes.get(clientId) ?? null,
        settings: { defaultMode: billing.defaultMode, monthlyDay: billing.monthlyDay },
      }
    },
    database,
  )
}

/** Pose le mode d'un client ; nul : il suit le centre. Remplacé sur place. */
export async function saveClientMailBillingMode(
  clientId: string,
  mode: MailBillingMode | null,
  staffMemberId: string | null,
  database?: Database,
): Promise<void> {
  const tenantId = currentTenantId()
  const values = { mode, updatedBy: staffMemberId }
  await withTenant(
    tenantId,
    (tx) => tx.insert(clientMailBilling).values({ tenantId, clientId, ...values }).onDuplicateKeyUpdate({ set: values }),
    database,
  )
}

/** Depuis l'espace client : le mode de chaque entreprise du compte et le jour d'envoi. */
export function loadMailBillingForAccounts(
  accounts: readonly Pick<ClientAccount, 'clientId'>[],
  database?: Database,
): Promise<MailBilling> {
  return inClientSpace(
    accounts,
    (tx) =>
      readMailBilling(
        tx,
        currentTenantId(),
        accounts.map((account) => account.clientId),
      ),
    database,
  )
}
