import { createHash, randomUUID } from 'node:crypto'

import { and, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm'

import { tenantContext } from '../../db/contexte.ts'
import { dbErrorCode, dbSignalMessage, DB_DOMICILIATION_CONTRACT_REFUSED } from '../../db/errors.ts'
import { withTenant, type Database, type Transaction } from '../../db/index.ts'
import { staffMembers } from '../../db/staff.ts'
import { openDocument, sealDocument } from '../../lib/chiffrement-documents.ts'
import { deleteObject, putObject, readObjectBytes } from '../../lib/stockage.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { isUuid, uuidv7 } from '../../lib/uuid.ts'
import { inClientSpace, type ClientAccount } from '../clients/comptes.ts'
import { documentSpaceClientIds, documentStatesFor } from '../clients/pieces-queries.ts'
import type { ChecklistState } from '../clients/pieces-regles.ts'
import { clientDocuments } from '../clients/schema-pieces.ts'
import { clientMembers, clients } from '../clients/schema.ts'
import { awaitingClient } from '../facturation/parcours-devis.ts'
import { proposals } from '../facturation/schema-devis.ts'
import type { ClientBellTodo } from '../notifications/cloche-client.ts'
import { clientTodos, remitRefusal, validateRefusal, type DossierFacts } from './domiciliation-regles.ts'
import {
  domiciliationAgreements,
  domiciliationContractModels,
  type DomiciliationAgreementStatus,
} from './schema-domiciliation.ts'

/**
 * Contrat de domiciliation remis, signé en ligne, validé (ADR 091) : lectures
 * et écritures. Toute lecture porte son filtre `tenant_id` (décision 1) ;
 * celles de l'espace client filtrent aussi sur les entreprises du compte
 * (ADR 019). La base tient les passages permis (`36-contrat-domiciliation.sql`,
 * `CA033`) ; le code les dit en clair avant.
 */

const transactionTenant = () => tenantContext.getStore() ?? currentTenantId()

/** Refus lisible, montré tel quel à l'écran. */
export class DomiciliationContractRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DomiciliationContractRefusal'
  }
}

async function translating<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (dbErrorCode(error) === DB_DOMICILIATION_CONTRACT_REFUSED) {
      throw new DomiciliationContractRefusal(dbSignalMessage(error) ?? 'Contrat refusé.')
    }
    // Deux remises au même moment : l'index d'un seul contrat ouvert par entreprise tranche.
    if (dbErrorCode(error) === '23505') {
      throw new DomiciliationContractRefusal('Un contrat attend déjà la signature du client ou votre validation.')
    }
    throw error
  }
}

/** Où se dépose et se lit un fichier : le stockage objet, remplacé dans les tests. */
export type ContractStorage = {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>
  read(key: string): Promise<Uint8Array>
  remove(key: string): Promise<void>
}

const objectStorage: ContractStorage = { put: putObject, read: readObjectBytes, remove: deleteObject }

/** Une date rendue par un agrégat : objet `Date`, ou chaîne UTC selon le pilote. */
const asInstant = (value: unknown): Date =>
  value instanceof Date ? value : new Date(`${String(value).replace(' ', 'T')}Z`)

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Chiffre et dépose un PDF sous une clé neuve, sans rien de lisible. */
async function storePdf(storage: ContractStorage, folder: string, bytes: Uint8Array) {
  const key = `${folder}/${currentTenantId()}/${randomUUID()}.pdf`
  const sealed = sealDocument(bytes, key)
  await storage.put(key, sealed.bytes, 'application/octet-stream')
  return { storageKey: key, encryptionKeyVersion: sealed.keyVersion, byteSize: bytes.byteLength, sha256: sha256(bytes) }
}

/* -------------------------------------------------------------------------- */
/* Modèle de contrat (Réglages)                                               */
/* -------------------------------------------------------------------------- */

export type ContractModelInfo = {
  id: string
  fileName: string
  byteSize: number
  createdAt: Date
  uploadedByName: string | null
}

/** Le modèle en service : le dernier déposé. */
export async function currentContractModel(database?: Database): Promise<ContractModelInfo | undefined> {
  const [row] = await withTenant(
    currentTenantId(),
    (tx) =>
      tx
        .select({
          id: domiciliationContractModels.id,
          fileName: domiciliationContractModels.fileName,
          byteSize: domiciliationContractModels.byteSize,
          createdAt: domiciliationContractModels.createdAt,
          uploadedByName: sql<string | null>`coalesce(${staffMembers.fullName}, ${staffMembers.email})`,
        })
        .from(domiciliationContractModels)
        .leftJoin(staffMembers, eq(staffMembers.id, domiciliationContractModels.uploadedBy))
        .where(eq(domiciliationContractModels.tenantId, transactionTenant()))
        .orderBy(desc(domiciliationContractModels.createdAt), desc(domiciliationContractModels.id))
        .limit(1),
    database,
  )
  return row
}

/** Dépose un nouveau modèle : il sert aux remises suivantes. */
export async function uploadContractModel(
  input: { bytes: Uint8Array; fileName: string; staffMemberId: string },
  options: { database?: Database; storage?: ContractStorage } = {},
): Promise<string> {
  const storage = options.storage ?? objectStorage
  const stored = await storePdf(storage, 'contrats-domiciliation/modeles', input.bytes)
  try {
    const id = uuidv7()
    await translating(() =>
      withTenant(
        currentTenantId(),
        (tx) =>
          tx.insert(domiciliationContractModels).values({
            id,
            fileName: input.fileName,
            ...stored,
            uploadedBy: input.staffMemberId,
          }),
        options.database,
      ),
    )
    return id
  } catch (error) {
    await storage.remove(stored.storageKey).catch((reason) => console.error('Modèle de contrat non effacé du stockage', reason))
    throw error
  }
}

/* -------------------------------------------------------------------------- */
/* Faits d'un dossier                                                         */
/* -------------------------------------------------------------------------- */

/** Le devis de domiciliation d'une entreprise, tel que le parcours le lit. */
async function proposalFacts(tx: Transaction, clientIds: readonly string[]) {
  const result = new Map<string, { id: string; number: string; facts: DossierFacts['proposal'] }>()
  if (clientIds.length === 0) return result
  const rows = await tx
    .select({
      id: proposals.id,
      number: proposals.number,
      clientId: proposals.clientId,
      status: proposals.status,
      prevalidatedAt: proposals.prevalidatedAt,
      remittedAt: proposals.remittedAt,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.tenantId, transactionTenant()),
        inArray(proposals.clientId, [...clientIds]),
        eq(proposals.product, 'domiciliation'),
        ne(proposals.status, 'cancelled'),
        ne(proposals.status, 'refused'),
      ),
    )
    .orderBy(desc(proposals.createdAt))
  for (const row of rows) {
    if (!row.clientId) continue
    const known = result.get(row.clientId)
    // Un devis accepté l'emporte ; sinon, le plus récent.
    if (known && (known.facts === 'accepted' || row.status !== 'accepted')) continue
    result.set(row.clientId, {
      id: row.id,
      number: row.number,
      facts: row.status === 'accepted' ? 'accepted' : awaitingClient(row) ? 'sent' : 'pending',
    })
  }
  return result
}

const agreementColumns = {
  id: domiciliationAgreements.id,
  clientId: domiciliationAgreements.clientId,
  status: domiciliationAgreements.status,
  fileName: domiciliationAgreements.fileName,
  byteSize: domiciliationAgreements.byteSize,
  sha256: domiciliationAgreements.sha256,
  remittedAt: domiciliationAgreements.remittedAt,
  signedAt: domiciliationAgreements.signedAt,
  signerName: domiciliationAgreements.signerName,
  signerIp: domiciliationAgreements.signerIp,
  validatedAt: domiciliationAgreements.validatedAt,
  withdrawnAt: domiciliationAgreements.withdrawnAt,
  withdrawalReason: domiciliationAgreements.withdrawalReason,
}

export type AgreementView = {
  id: string
  clientId: string
  status: DomiciliationAgreementStatus
  fileName: string
  byteSize: number
  sha256: string
  remittedAt: Date
  signedAt: Date | null
  signerName: string | null
  signerIp: string | null
  validatedAt: Date | null
  withdrawnAt: Date | null
  withdrawalReason: string | null
}

/**
 * Le contrat qui compte pour chaque entreprise : l'ouvert ou le validé le
 * plus récent ; à défaut, le dernier retiré (pour dire qu'un nouveau suit).
 */
async function latestAgreements(tx: Transaction, clientIds: readonly string[]): Promise<Map<string, AgreementView>> {
  const result = new Map<string, AgreementView>()
  if (clientIds.length === 0) return result
  const rows = (await tx
    .select(agreementColumns)
    .from(domiciliationAgreements)
    .where(
      and(eq(domiciliationAgreements.tenantId, transactionTenant()), inArray(domiciliationAgreements.clientId, [...clientIds])),
    )
    .orderBy(desc(domiciliationAgreements.remittedAt), desc(domiciliationAgreements.id))) as AgreementView[]
  for (const row of rows) {
    const known = result.get(row.clientId)
    if (!known || (known.status === 'withdrawn' && row.status !== 'withdrawn')) result.set(row.clientId, row)
  }
  return result
}

/** L'état du contrat qui compte, pour les étapes : un contrat retiré n'en est plus un. */
const agreementState = (agreement: AgreementView | undefined) =>
  agreement && agreement.status !== 'withdrawn' ? agreement.status : null

/* -------------------------------------------------------------------------- */
/* Espace client                                                              */
/* -------------------------------------------------------------------------- */

export type ClientDossier = {
  clientId: string
  clientName: string
  proposal: { id: string; number: string; facts: DossierFacts['proposal'] } | null
  pieces: ChecklistState[]
  agreement: AgreementView | null
  agreementState: DomiciliationAgreementStatus | null
}

/**
 * Le parcours de chaque entreprise du compte qui a une demande de
 * domiciliation, des pièces ou un contrat : son devis, ses pièces, son
 * contrat.
 */
export async function loadClientDossiers(
  accounts: readonly ClientAccount[],
  clientIds: readonly string[],
  database?: Database,
): Promise<ClientDossier[]> {
  const ids = clientIds.filter((id) => accounts.some((account) => account.clientId === id))
  if (ids.length === 0) return []
  return inClientSpace(
    accounts,
    async (tx) => {
      const [byProposal, states, agreements] = await Promise.all([
        proposalFacts(tx, ids),
        documentStatesFor(tx, ids),
        latestAgreements(tx, ids),
      ])
      return ids.map((clientId) => {
        const agreement = agreements.get(clientId)
        return {
          clientId,
          clientName: accounts.find((account) => account.clientId === clientId)?.clientName ?? '',
          proposal: byProposal.get(clientId) ?? null,
          pieces: states.get(clientId) ?? [],
          agreement: agreement ?? null,
          agreementState: agreementState(agreement),
        }
      })
    },
    database,
  )
}

/**
 * Les rappels de la cloche du client (ADR 091) : pièces à déposer, contrat à
 * signer, pour chaque entreprise du compte qui a un parcours de domiciliation.
 */
export async function clientBellTodos(accounts: readonly ClientAccount[], database?: Database): Promise<ClientBellTodo[]> {
  const ids = await documentSpaceClientIds(accounts, database)
  if (ids.length === 0) return []
  const dossiers = await loadClientDossiers(accounts, ids, database)
  return clientTodos(
    dossiers.map((dossier) => ({ ...dossier, agreement: dossier.agreementState })),
    accounts.length > 1,
  ).map((todo) => ({ key: `${todo.key}-${todo.clientId}`, label: todo.label, summary: todo.summary, href: todo.href }))
}

/** Une entreprise du compte a-t-elle un contrat de domiciliation validé ? Elle est alors domiciliée. */
export async function hasValidatedAgreement(accounts: readonly ClientAccount[], database?: Database): Promise<boolean> {
  if (accounts.length === 0) return false
  const [row] = await inClientSpace(
    accounts,
    (tx) =>
      tx
        .select({ id: domiciliationAgreements.id })
        .from(domiciliationAgreements)
        .where(
          and(
            eq(domiciliationAgreements.tenantId, transactionTenant()),
            inArray(
              domiciliationAgreements.clientId,
              accounts.map((account) => account.clientId),
            ),
            eq(domiciliationAgreements.status, 'validated'),
          ),
        )
        .limit(1),
    database,
  )
  return Boolean(row)
}

/**
 * Le client signe : la case cochée et son nom, l'adresse IP et le navigateur
 * lus par l'appelant ; la base horodate. Rend l'entreprise.
 */
export async function signAgreement(
  input: { account: ClientAccount; agreementId: string; name: string; ip: string | null; userAgent: string | null },
  database?: Database,
): Promise<void> {
  if (!isUuid(input.agreementId)) throw new DomiciliationContractRefusal('Contrat introuvable.')
  await translating(() =>
    inClientSpace(
      [input.account],
      async (tx) => {
        const tenantId = transactionTenant()
        const [agreement] = await tx
          .select({ status: domiciliationAgreements.status })
          .from(domiciliationAgreements)
          .where(
            and(
              eq(domiciliationAgreements.tenantId, tenantId),
              eq(domiciliationAgreements.id, input.agreementId),
              eq(domiciliationAgreements.clientId, input.account.clientId),
            ),
          )
          .for('update')
        if (!agreement) throw new DomiciliationContractRefusal('Contrat introuvable.')
        if (agreement.status !== 'remitted') {
          throw new DomiciliationContractRefusal(
            agreement.status === 'withdrawn' ? 'Ce contrat a été retiré par le centre.' : 'Ce contrat est déjà signé.',
          )
        }
        await tx
          .update(domiciliationAgreements)
          .set({
            status: 'signed',
            signedByMemberId: input.account.memberId,
            signerName: input.name,
            signerIp: input.ip,
            signerUserAgent: input.userAgent,
          })
          .where(and(eq(domiciliationAgreements.tenantId, tenantId), eq(domiciliationAgreements.id, input.agreementId)))
      },
      database,
    ),
  )
}

/* -------------------------------------------------------------------------- */
/* Côté équipe                                                                */
/* -------------------------------------------------------------------------- */

export type StaffDossier = {
  clientId: string
  clientName: string
  proposal: { id: string; number: string; facts: DossierFacts['proposal'] } | null
  pieces: ChecklistState[]
  agreement: AgreementView | null
  agreementState: DomiciliationAgreementStatus | null
}

/** Entreprises du centre qui ont un parcours de domiciliation : demande, pièces ou contrat. */
async function dossierClientIds(tx: Transaction): Promise<string[]> {
  const tenantId = transactionTenant()
  const [withProposal, withDocument, withAgreement] = await Promise.all([
    tx
      .selectDistinct({ id: proposals.clientId })
      .from(proposals)
      .where(
        and(
          eq(proposals.tenantId, tenantId),
          isNotNull(proposals.clientId),
          eq(proposals.product, 'domiciliation'),
          ne(proposals.status, 'cancelled'),
          ne(proposals.status, 'refused'),
        ),
      ),
    tx.selectDistinct({ id: clientDocuments.clientId }).from(clientDocuments).where(eq(clientDocuments.tenantId, tenantId)),
    tx
      .selectDistinct({ id: domiciliationAgreements.clientId })
      .from(domiciliationAgreements)
      .where(eq(domiciliationAgreements.tenantId, tenantId)),
  ])
  return [...new Set([...withProposal, ...withDocument, ...withAgreement].map((row) => row.id).filter((id): id is string => Boolean(id)))]
}

async function staffDossiers(tx: Transaction, clientIds: readonly string[]): Promise<StaffDossier[]> {
  if (clientIds.length === 0) return []
  const [names, byProposal, states, agreements] = await Promise.all([
    tx
      .select({ id: clients.id, name: clients.name })
      .from(clients)
      .where(and(eq(clients.tenantId, transactionTenant()), inArray(clients.id, [...clientIds]))),
    proposalFacts(tx, clientIds),
    documentStatesFor(tx, clientIds),
    latestAgreements(tx, clientIds),
  ])
  const nameOf = new Map(names.map((row) => [row.id, row.name]))
  return clientIds.map((clientId) => {
    const agreement = agreements.get(clientId)
    return {
      clientId,
      clientName: nameOf.get(clientId) ?? '',
      proposal: byProposal.get(clientId) ?? null,
      pieces: states.get(clientId) ?? [],
      agreement: agreement ?? null,
      agreementState: agreementState(agreement),
    }
  })
}

/** Un dossier attend-il l'accueil ? Pièces à vérifier, ou contrat signé à valider. */
export function dossierAwaitsStaff(dossier: Pick<StaffDossier, 'pieces' | 'agreementState'>): boolean {
  return dossier.pieces.includes('received') || dossier.agreementState === 'signed'
}

/** Un dossier est-il terminé ? Contrat validé et plus rien à vérifier. */
export function dossierClosed(dossier: Pick<StaffDossier, 'pieces' | 'agreementState'>): boolean {
  return dossier.agreementState === 'validated' && !dossier.pieces.includes('received')
}

/**
 * « Pièces et contrats » : les dossiers de domiciliation du centre, ceux qui
 * attendent l'accueil d'abord. Les dossiers terminés ne paraissent qu'avec
 * `all`.
 */
export async function listDomiciliationDossiers(options: { all?: boolean; database?: Database } = {}): Promise<StaffDossier[]> {
  return withTenant(
    currentTenantId(),
    async (tx) => {
      const dossiers = await staffDossiers(tx, await dossierClientIds(tx))
      return dossiers
        .filter((dossier) => options.all || !dossierClosed(dossier))
        .sort(
          (a, b) =>
            Number(dossierAwaitsStaff(b)) - Number(dossierAwaitsStaff(a)) || a.clientName.localeCompare(b.clientName, 'fr'),
        )
    },
    options.database,
  )
}

/** Un dossier, pour sa page. */
export async function loadDomiciliationDossier(clientId: string, database?: Database): Promise<StaffDossier | undefined> {
  if (!isUuid(clientId)) return undefined
  return withTenant(
    currentTenantId(),
    async (tx) => {
      const [dossier] = await staffDossiers(tx, [clientId])
      return dossier?.clientName ? dossier : undefined
    },
    database,
  )
}

export type DomiciliationFile = { clientId: string; clientName: string; kind: 'pieces' | 'contract'; count: number; at: Date }

/**
 * Ce qui attend l'accueil dans les dossiers : les pièces reçues à vérifier et
 * les contrats signés à valider, une ligne par entreprise et par nature. La
 * cloche et « Demandes » les comptent (ADR 070).
 */
export async function listDomiciliationFilesToHandle(database?: Database): Promise<DomiciliationFile[]> {
  return withTenant(
    currentTenantId(),
    async (tx) => {
      const tenantId = transactionTenant()
      const [pieces, signed] = await Promise.all([
        tx
          .select({
            clientId: clientDocuments.clientId,
            clientName: clients.name,
            count: sql<number>`count(*)`.mapWith(Number),
            at: sql<Date>`max(${clientDocuments.createdAt})`.mapWith(asInstant),
          })
          .from(clientDocuments)
          .innerJoin(clients, and(eq(clients.tenantId, clientDocuments.tenantId), eq(clients.id, clientDocuments.clientId)))
          .where(
            and(
              eq(clientDocuments.tenantId, tenantId),
              eq(clientDocuments.status, 'received'),
              sql`${clientDocuments.deletedAt} is null`,
            ),
          )
          .groupBy(clientDocuments.clientId, clients.name),
        tx
          .select({ clientId: domiciliationAgreements.clientId, clientName: clients.name, at: domiciliationAgreements.signedAt })
          .from(domiciliationAgreements)
          .innerJoin(
            clients,
            and(eq(clients.tenantId, domiciliationAgreements.tenantId), eq(clients.id, domiciliationAgreements.clientId)),
          )
          .where(and(eq(domiciliationAgreements.tenantId, tenantId), eq(domiciliationAgreements.status, 'signed'))),
      ])
      return [
        ...pieces.map((row): DomiciliationFile => ({ ...row, kind: 'pieces' })),
        ...signed.map((row): DomiciliationFile => ({ ...row, kind: 'contract', count: 1, at: row.at ?? new Date(0) })),
      ]
    },
    database,
  )
}

/**
 * Remet un contrat au client : le PDF joint pour lui, ou une copie du modèle
 * du centre. Le PDF est chiffré sous une clé neuve, puis inscrit ; une ligne
 * ne désigne jamais un fichier absent. Rend le contrat créé.
 */
export async function remitAgreement(
  input: { clientId: string; staffMemberId: string; pdf?: { bytes: Uint8Array; fileName: string } },
  options: { database?: Database; storage?: ContractStorage } = {},
): Promise<string> {
  const storage = options.storage ?? objectStorage
  if (!isUuid(input.clientId)) throw new DomiciliationContractRefusal('Client introuvable.')

  const facts = await withTenant(
    currentTenantId(),
    async (tx) => {
      const tenantId = transactionTenant()
      const [byProposal, agreements, [model]] = await Promise.all([
        proposalFacts(tx, [input.clientId]),
        latestAgreements(tx, [input.clientId]),
        tx
          .select({
            id: domiciliationContractModels.id,
            fileName: domiciliationContractModels.fileName,
            storageKey: domiciliationContractModels.storageKey,
            encryptionKeyVersion: domiciliationContractModels.encryptionKeyVersion,
          })
          .from(domiciliationContractModels)
          .where(eq(domiciliationContractModels.tenantId, tenantId))
          .orderBy(desc(domiciliationContractModels.createdAt), desc(domiciliationContractModels.id))
          .limit(1),
      ])
      const state = agreementState(agreements.get(input.clientId))
      return { proposal: byProposal.get(input.clientId), open: state === 'remitted' || state === 'signed', model }
    },
    options.database,
  )
  const refusal = remitRefusal({
    proposalAccepted: facts.proposal?.facts === 'accepted',
    openAgreement: facts.open,
    hasPdf: Boolean(input.pdf || facts.model),
  })
  if (refusal) throw new DomiciliationContractRefusal(refusal)

  let bytes: Uint8Array
  let fileName: string
  let modelId: string | null = null
  if (input.pdf) {
    bytes = input.pdf.bytes
    fileName = input.pdf.fileName
  } else {
    const model = facts.model!
    bytes = openDocument(await storage.read(model.storageKey), model.encryptionKeyVersion, model.storageKey)
    fileName = model.fileName
    modelId = model.id
  }

  const stored = await storePdf(storage, 'contrats-domiciliation', bytes)
  try {
    const id = uuidv7()
    await translating(() =>
      withTenant(
        currentTenantId(),
        (tx) =>
          tx.insert(domiciliationAgreements).values({
            id,
            clientId: input.clientId,
            proposalId: facts.proposal?.id ?? null,
            modelId,
            fileName,
            ...stored,
            remittedBy: input.staffMemberId,
          }),
        options.database,
      ),
    )
    return id
  } catch (error) {
    await storage.remove(stored.storageKey).catch((reason) => console.error('Contrat non effacé du stockage', reason))
    throw error
  }
}

/** L'accueil valide un contrat signé, toutes les pièces validées : la domiciliation s'ouvre. Rend l'entreprise. */
export async function validateAgreement(agreementId: string, staffMemberId: string, database?: Database): Promise<string> {
  if (!isUuid(agreementId)) throw new DomiciliationContractRefusal('Contrat introuvable.')
  return translating(() =>
    withTenant(
      currentTenantId(),
      async (tx) => {
        const tenantId = transactionTenant()
        const [agreement] = await tx
          .select({ clientId: domiciliationAgreements.clientId, status: domiciliationAgreements.status })
          .from(domiciliationAgreements)
          .where(and(eq(domiciliationAgreements.tenantId, tenantId), eq(domiciliationAgreements.id, agreementId)))
          .for('update')
        if (!agreement) throw new DomiciliationContractRefusal('Contrat introuvable.')
        const pieces = (await documentStatesFor(tx, [agreement.clientId])).get(agreement.clientId) ?? []
        const refusal = validateRefusal({ status: agreement.status, pieces })
        if (refusal) throw new DomiciliationContractRefusal(refusal)
        await tx
          .update(domiciliationAgreements)
          .set({ status: 'validated', validatedBy: staffMemberId })
          .where(and(eq(domiciliationAgreements.tenantId, tenantId), eq(domiciliationAgreements.id, agreementId)))
        return agreement.clientId
      },
      database,
    ),
  )
}

/** L'accueil retire un contrat pas encore validé : il en remettra un autre. Rend l'entreprise. */
export async function withdrawAgreement(
  agreementId: string,
  staffMemberId: string,
  reason: string | null,
  database?: Database,
): Promise<string> {
  if (!isUuid(agreementId)) throw new DomiciliationContractRefusal('Contrat introuvable.')
  return translating(() =>
    withTenant(
      currentTenantId(),
      async (tx) => {
        const tenantId = transactionTenant()
        const [agreement] = await tx
          .select({ clientId: domiciliationAgreements.clientId })
          .from(domiciliationAgreements)
          .where(and(eq(domiciliationAgreements.tenantId, tenantId), eq(domiciliationAgreements.id, agreementId)))
          .for('update')
        if (!agreement) throw new DomiciliationContractRefusal('Contrat introuvable.')
        await tx
          .update(domiciliationAgreements)
          .set({ status: 'withdrawn', withdrawnBy: staffMemberId, withdrawalReason: reason })
          .where(and(eq(domiciliationAgreements.tenantId, tenantId), eq(domiciliationAgreements.id, agreementId)))
        return agreement.clientId
      },
      database,
    ),
  )
}

/* -------------------------------------------------------------------------- */
/* Le PDF                                                                     */
/* -------------------------------------------------------------------------- */

export type PdfToServe = { id: string; fileName: string; storageKey: string; encryptionKeyVersion: number }

const pdfColumns = {
  id: domiciliationAgreements.id,
  fileName: domiciliationAgreements.fileName,
  storageKey: domiciliationAgreements.storageKey,
  encryptionKeyVersion: domiciliationAgreements.encryptionKeyVersion,
}

/** Le PDF d'un contrat, pour l'équipe. */
export async function findAgreementPdfForStaff(agreementId: string, database?: Database): Promise<PdfToServe | undefined> {
  if (!isUuid(agreementId)) return undefined
  const [row] = await withTenant(
    currentTenantId(),
    (tx) =>
      tx
        .select(pdfColumns)
        .from(domiciliationAgreements)
        .where(and(eq(domiciliationAgreements.tenantId, transactionTenant()), eq(domiciliationAgreements.id, agreementId)))
        .limit(1),
    database,
  )
  return row
}

/** Le PDF d'un contrat, pour l'espace client : ceux de ses entreprises, jamais un contrat retiré. */
export async function findAgreementPdfForAccounts(
  agreementId: string,
  accounts: readonly ClientAccount[],
  database?: Database,
): Promise<PdfToServe | undefined> {
  if (accounts.length === 0 || !isUuid(agreementId)) return undefined
  const [row] = await inClientSpace(
    accounts,
    (tx) =>
      tx
        .select(pdfColumns)
        .from(domiciliationAgreements)
        .where(
          and(
            eq(domiciliationAgreements.tenantId, transactionTenant()),
            eq(domiciliationAgreements.id, agreementId),
            inArray(
              domiciliationAgreements.clientId,
              accounts.map((account) => account.clientId),
            ),
            ne(domiciliationAgreements.status, 'withdrawn'),
          ),
        )
        .limit(1),
    database,
  )
  return row
}

/** Le modèle en service, pour l'écran de réglage. */
export async function findModelPdf(modelId: string, database?: Database): Promise<PdfToServe | undefined> {
  if (!isUuid(modelId)) return undefined
  const [row] = await withTenant(
    currentTenantId(),
    (tx) =>
      tx
        .select({
          id: domiciliationContractModels.id,
          fileName: domiciliationContractModels.fileName,
          storageKey: domiciliationContractModels.storageKey,
          encryptionKeyVersion: domiciliationContractModels.encryptionKeyVersion,
        })
        .from(domiciliationContractModels)
        .where(and(eq(domiciliationContractModels.tenantId, transactionTenant()), eq(domiciliationContractModels.id, modelId)))
        .limit(1),
    database,
  )
  return row
}

/* -------------------------------------------------------------------------- */
/* Pour les messages                                                          */
/* -------------------------------------------------------------------------- */

/** Un contrat et son contexte, pour les messages qui en parlent. */
export async function findAgreementForMessage(tx: Transaction, agreementId: string) {
  const [row] = await tx
    .select({
      id: domiciliationAgreements.id,
      clientId: domiciliationAgreements.clientId,
      clientName: clients.name,
      status: domiciliationAgreements.status,
      signerName: domiciliationAgreements.signerName,
      memberEmail: clientMembers.email,
    })
    .from(domiciliationAgreements)
    .innerJoin(
      clients,
      and(eq(clients.tenantId, domiciliationAgreements.tenantId), eq(clients.id, domiciliationAgreements.clientId)),
    )
    .leftJoin(
      clientMembers,
      and(
        eq(clientMembers.tenantId, domiciliationAgreements.tenantId),
        eq(clientMembers.id, domiciliationAgreements.signedByMemberId),
      ),
    )
    .where(and(eq(domiciliationAgreements.tenantId, transactionTenant()), eq(domiciliationAgreements.id, agreementId)))
    .limit(1)
  return row
}

