import { randomUUID } from 'node:crypto'

import { and, eq, inArray } from 'drizzle-orm'

import { withTenant, type Database, type Transaction } from '../../db/index.ts'
import { tenants } from '../../db/tenants.ts'
import { DocumentIntegrityError, DocumentKeyError, openDocument, sealDocument } from '../../lib/chiffrement-documents.ts'
import { deleteObject, putObject, readObjectBytes } from '../../lib/stockage.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { isUuid, uuidv7 } from '../../lib/uuid.ts'
import { inClientSpace, type ClientAccount } from '../clients/comptes.ts'
import { scanExtensions, type ScanFile } from './fichiers.ts'
import { resolveForwardModes, type ForwardModeSetting } from './reexpedition-regles.ts'
import { mailForwardModeSettings, mailRequests, type MailForwardMode } from './schema.ts'

/**
 * Réexpédition (ADR 092) : les modes d'envoi réglés par le centre, et la
 * preuve d'envoi (bordereau, preuve de dépôt) déposée par l'accueil.
 */

async function readModes(tx: Transaction): Promise<ForwardModeSetting[]> {
  const tenantId = currentTenantId()
  const [rows, [tenant]] = await Promise.all([
    tx
      .select({
        mode: mailForwardModeSettings.mode,
        enabled: mailForwardModeSettings.enabled,
        indicativePriceCents: mailForwardModeSettings.indicativePriceCents,
        currency: mailForwardModeSettings.currency,
      })
      .from(mailForwardModeSettings)
      .where(eq(mailForwardModeSettings.tenantId, tenantId)),
    tx.select({ currency: tenants.currency }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
  ])
  return resolveForwardModes(rows, tenant?.currency ?? 'EUR')
}

/** Le réglage des modes, pour l'écran de réglage et l'accueil. */
export function loadForwardModes(database?: Database): Promise<ForwardModeSetting[]> {
  return withTenant(currentTenantId(), readModes, database)
}

/** Le même réglage, lu depuis l'espace client : ce que le client peut choisir. */
export function loadForwardModesForClient(accounts: ClientAccount[], database?: Database): Promise<ForwardModeSetting[]> {
  return inClientSpace(accounts, readModes, database)
}

/** Enregistre le réglage des trois modes : une ligne par mode, créée ou mise à jour. */
export async function saveForwardModes(
  settings: readonly { mode: MailForwardMode; enabled: boolean; indicativePriceCents: number | null }[],
  database?: Database,
): Promise<void> {
  const tenantId = currentTenantId()
  await withTenant(
    tenantId,
    async (tx) => {
      const [tenant] = await tx.select({ currency: tenants.currency }).from(tenants).where(eq(tenants.id, tenantId)).limit(1)
      const currency = tenant?.currency ?? 'EUR'
      for (const setting of settings) {
        await tx
          .insert(mailForwardModeSettings)
          .values({ id: uuidv7(), mode: setting.mode, enabled: setting.enabled, indicativePriceCents: setting.indicativePriceCents, currency })
          .onDuplicateKeyUpdate({
            set: { enabled: setting.enabled, indicativePriceCents: setting.indicativePriceCents, currency },
          })
      }
    },
    database,
  )
}

/* -------------------------------------------------------------------------- */
/* Preuve d'envoi                                                             */
/* -------------------------------------------------------------------------- */

/** Où se dépose un fichier : le stockage objet, remplacé dans les tests. */
export type ProofStorage = {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>
  remove(key: string): Promise<void>
}

const objectStorage: ProofStorage = { put: putObject, remove: deleteObject }

export type StoredProof = {
  storageKey: string
  contentType: string
  byteSize: number
  keyVersion: number
}

/**
 * Chiffre (ADR 020) et dépose une preuve d'envoi, avant de l'inscrire sur la
 * demande. La clé ne dit rien de lisible : ni client ni pli au stockage.
 */
export async function uploadForwardProof(file: ScanFile, storage: ProofStorage = objectStorage): Promise<StoredProof> {
  const storageKey = `reexpeditions/${currentTenantId()}/${randomUUID()}.${scanExtensions[file.contentType]}`
  const sealed = sealDocument(file.bytes, storageKey)
  await storage.put(storageKey, sealed.bytes, 'application/octet-stream')
  return { storageKey, contentType: file.contentType, byteSize: file.bytes.byteLength, keyVersion: sealed.keyVersion }
}

/** Les colonnes d'une preuve, à écrire avec la demande. */
export const proofColumns = (proof: StoredProof) => ({
  forwardProofStorageKey: proof.storageKey,
  forwardProofContentType: proof.contentType,
  forwardProofByteSize: proof.byteSize,
  forwardProofKeyVersion: proof.keyVersion,
})

/** Efface un objet déposé que la base n'a pas retenu, ou que la nouvelle preuve remplace. */
export async function discardProofObject(storageKey: string, storage: ProofStorage = objectStorage): Promise<void> {
  await storage.remove(storageKey).catch((error: unknown) => console.error('Preuve d’envoi non effacée du stockage', error))
}

export type ProofToServe = {
  requestId: string
  storageKey: string
  contentType: string
  keyVersion: number | null
}

const proofSelection = {
  requestId: mailRequests.id,
  storageKey: mailRequests.forwardProofStorageKey,
  contentType: mailRequests.forwardProofContentType,
  keyVersion: mailRequests.forwardProofKeyVersion,
}

const toProof = (row: { requestId: string; storageKey: string | null; contentType: string | null; keyVersion: number | null } | undefined) =>
  row?.storageKey && row.contentType
    ? { requestId: row.requestId, storageKey: row.storageKey, contentType: row.contentType, keyVersion: row.keyVersion }
    : undefined

/** La preuve d'une réexpédition, pour l'accueil. */
export async function findForwardProof(requestId: string, database?: Database): Promise<ProofToServe | undefined> {
  if (!isUuid(requestId)) return undefined
  const [row] = await withTenant(
    currentTenantId(),
    (tx) =>
      tx
        .select(proofSelection)
        .from(mailRequests)
        .where(and(eq(mailRequests.tenantId, currentTenantId()), eq(mailRequests.id, requestId)))
        .limit(1),
    database,
  )
  return toProof(row)
}

/** La preuve d'une réexpédition, pour une personne d'une entreprise du compte. */
export async function findForwardProofForAccounts(
  requestId: string,
  accounts: ClientAccount[],
  database?: Database,
): Promise<ProofToServe | undefined> {
  if (!isUuid(requestId) || accounts.length === 0) return undefined
  const [row] = await inClientSpace(
    accounts,
    (tx) =>
      tx
        .select(proofSelection)
        .from(mailRequests)
        .where(
          and(
            eq(mailRequests.tenantId, currentTenantId()),
            eq(mailRequests.id, requestId),
            inArray(
              mailRequests.clientId,
              accounts.map((account) => account.clientId),
            ),
          ),
        )
        .limit(1),
    database,
  )
  return toProof(row)
}

const refusalHeaders = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
}

/**
 * Rend une preuve d'envoi à qui a le droit de la voir — droit vérifié par
 * l'appelant, qui l'a trouvée avec ses propres filtres. Déchiffrée et
 * authentifiée comme une numérisation (ADR 020) ; une preuve altérée est
 * refusée. Pas de journal d'accès : c'est un reçu de La Poste, pas le contenu
 * d'un pli (ADR 092).
 */
export async function serveForwardProof(
  proof: ProofToServe,
  read: (key: string) => Promise<Uint8Array> = readObjectBytes,
): Promise<Response> {
  let plain: Uint8Array
  try {
    plain = openDocument(await read(proof.storageKey), proof.keyVersion, proof.storageKey)
  } catch (error) {
    if (error instanceof DocumentIntegrityError || error instanceof DocumentKeyError) {
      console.error(`Preuve d’envoi de la demande ${proof.requestId} refusée à la lecture`, error)
      return new Response('Preuve momentanément illisible. Réessayez plus tard.', { status: 500, headers: refusalHeaders })
    }
    throw error
  }
  const extension = scanExtensions[proof.contentType as keyof typeof scanExtensions] ?? 'pdf'
  return new Response(new Uint8Array(plain), {
    headers: {
      'Content-Type': proof.contentType,
      'Content-Disposition': `inline; filename="preuve-envoi.${extension}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  })
}
