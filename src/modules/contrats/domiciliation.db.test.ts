import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, it } from 'node:test'

import { eq, sql } from 'drizzle-orm'

import { DB_DOMICILIATION_CONTRACT_REFUSED, DB_INSUFFICIENT_PRIVILEGE, dbErrorCode } from '../../db/errors.ts'
import { withClientScope, withTenant, type Transaction } from '../../db/index.ts'
import { ouvrirBasesDeTest, raisonDeSaut, viderTables, type TestDatabases } from '../../db/test-support.ts'
import { DEFAULT_TENANT_ID } from '../../db/tenants.ts'
import type { ClientAccount } from '../clients/comptes.ts'
import { setDocumentKindActive } from '../clients/pieces-queries.ts'
import { defaultDocumentKinds } from '../clients/pieces-regles.ts'
import type { LineDraft } from '../facturation/propositions.ts'
import { addProposalLine, createProposalInTransaction, markProposalSent, recordProposalOutcome } from '../facturation/propositions-queries.ts'
import { proposals } from '../facturation/schema-devis.ts'
import {
  DomiciliationContractRefusal,
  clientBellTodos,
  hasValidatedAgreement,
  listDomiciliationFilesToHandle,
  loadDomiciliationDossier,
  remitAgreement,
  signAgreement,
  uploadContractModel,
  validateAgreement,
  withdrawAgreement,
  type ContractStorage,
} from './domiciliation-queries.ts'

/**
 * Contrat de domiciliation remis, signé en ligne, validé (ADR 091), contre une
 * vraie base : remise après le devis accepté (copie chiffrée du modèle), un
 * seul contrat ouvert, signature sous portée client horodatée par la base,
 * validation par l'équipe une fois les pièces validées, et les règles `CA033`
 * (`36-contrat-domiciliation.sql`). Le stockage est un faux en mémoire.
 *
 *   TEST_DB_NAME=ca_test_r3_lot5 node --test src/modules/contrats/domiciliation.db.test.ts
 */
describe('contrat de domiciliation signé en ligne', { skip: raisonDeSaut }, () => {
  let bases: TestDatabases

  const DURAND = '01a00000-0000-7000-8000-000000091c01'
  const PETIT = '01a00000-0000-7000-8000-000000091c02'
  const CAMILLE = '01a00000-0000-7000-8000-000000091d01'
  const NOUR = '01a00000-0000-7000-8000-000000091d02'
  const ACCUEIL = '01a00000-0000-7000-8000-000000091e01'

  const durand: ClientAccount = { memberId: CAMILLE, clientId: DURAND, clientName: 'Atelier Durand' }
  const petit: ClientAccount = { memberId: NOUR, clientId: PETIT, clientName: 'Petit SAS' }

  const pdf = (text = 'Contrat') => new TextEncoder().encode(`%PDF-1.7\n${text}\n%%EOF\n`)

  let stockage: Map<string, Uint8Array>
  const storage: ContractStorage = {
    async put(key, body) {
      stockage.set(key, new Uint8Array(body))
    },
    async read(key) {
      const body = stockage.get(key)
      if (!body) throw new Error(`absent : ${key}`)
      return body
    },
    async remove(key) {
      stockage.delete(key)
    },
  }

  const db = () => bases.app.db
  const asTenant = <T>(run: (tx: Transaction) => Promise<T>) => withTenant(DEFAULT_TENANT_ID, run, db())
  const lire = async (text: string, params: unknown[] = []) =>
    (await bases.owner.client.query(text, params))[0] as Record<string, unknown>[]
  const code = async (run: () => Promise<unknown>) => {
    try {
      await run()
    } catch (error) {
      return dbErrorCode(error)
    }
    return undefined
  }
  const refus = async (run: () => Promise<unknown>) => {
    try {
      await run()
    } catch (error) {
      if (error instanceof DomiciliationContractRefusal) return error.message
      throw error
    }
    return undefined
  }

  const ligne: LineDraft = {
    source: 'manual',
    label: 'Domiciliation — forfait mensuel',
    description: null,
    unit: 'month',
    quantity: 12,
    unitPriceCents: 3_000,
    discountBp: null,
    discountAmountCents: null,
    vatRateBp: 2_000,
    resourceId: null,
    serviceId: null,
    ratePlanItemId: null,
  }

  /** Devis de domiciliation de l'entreprise, accepté (issue rapportée par Dolibarr). */
  const devisAccepte = async (clientId: string) => {
    const proposal = await asTenant((tx) =>
      createProposalInTransaction(tx, {
        product: 'domiciliation',
        channel: 'client',
        clientId,
        requesterEmail: 'camille@durand.exemple',
        answers: { situation: 'registered' },
        lines: [],
      }),
    )
    await addProposalLine(proposal.id, ligne)
    await asTenant((tx) => tx.update(proposals).set({ status: 'ready', validatedByStaffId: ACCUEIL }).where(eq(proposals.id, proposal.id)))
    await markProposalSent(proposal.id, { id: `9${proposal.number.slice(-3)}`, ref: null })
    await recordProposalOutcome(proposal.id, 'accepted')
    return proposal
  }

  /** Plus aucune pièce demandée : la validation n'attend que la signature. */
  const sansPieces = async () => {
    for (const kind of defaultDocumentKinds) await setDocumentKindActive(kind.code, false, ACCUEIL, db())
  }

  const saved: Record<string, string | undefined> = {}

  before(async () => {
    for (const name of ['DOCUMENTS_ENCRYPTION_KEY', 'DOCUMENTS_ENCRYPTION_KEY_VERSION', 'APP_URL']) saved[name] = process.env[name]
    process.env.DOCUMENTS_ENCRYPTION_KEY = randomBytes(32).toString('base64')
    process.env.DOCUMENTS_ENCRYPTION_KEY_VERSION = '1'
    process.env.APP_URL = 'https://centre.exemple'
    bases = await ouvrirBasesDeTest()
    ;(globalThis as { database?: unknown }).database = bases.app
  })

  const tables = [
    'domiciliation_agreements',
    'domiciliation_contract_models',
    'client_documents',
    'client_document_kinds',
    'notification_deliveries',
    'proposal_lines',
    'proposals',
    'document_sequences',
    'client_members',
    'clients',
    'staff_members',
  ]

  beforeEach(async () => {
    stockage = new Map()
    await viderTables(bases.owner, ...tables)
    await asTenant(async (tx) => {
      await tx.execute(sql`insert into clients (id, name, status) values (${DURAND}, 'Atelier Durand', 'prospect'), (${PETIT}, 'Petit SAS', 'active')`)
      await tx.execute(sql`
        insert into client_members (id, client_id, email, full_name)
        values (${CAMILLE}, ${DURAND}, 'camille@durand.exemple', 'Camille Durand'),
               (${NOUR}, ${PETIT}, 'nour@petit.exemple', 'Nour Petit')`)
      await tx.execute(sql`insert into staff_members (id, email, full_name, role) values (${ACCUEIL}, 'accueil@centre.exemple', 'Alix Accueil', 'staff')`)
    })
  })

  after(async () => {
    await viderTables(bases.owner, ...tables)
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    delete (globalThis as { database?: unknown }).database
    await bases.fermer()
  })

  it('remet le contrat une fois le devis accepté, en copie chiffrée du modèle, un seul à la fois', async () => {
    assert.match((await refus(() => remitAgreement({ clientId: DURAND, staffMemberId: ACCUEIL }, { database: db(), storage }))) ?? '', /devis/)

    await devisAccepte(DURAND)
    assert.match((await refus(() => remitAgreement({ clientId: DURAND, staffMemberId: ACCUEIL }, { database: db(), storage }))) ?? '', /modèle/)

    await uploadContractModel({ bytes: pdf('Modèle'), fileName: 'modele.pdf', staffMemberId: ACCUEIL }, { database: db(), storage })
    const id = await remitAgreement({ clientId: DURAND, staffMemberId: ACCUEIL }, { database: db(), storage })
    const [row] = await lire('select status, file_name, storage_key, proposal_id, model_id, remitted_at from domiciliation_agreements where id = ?', [id])
    assert.equal(row.status, 'remitted')
    assert.equal(row.file_name, 'modele.pdf')
    assert.ok(row.proposal_id && row.model_id && row.remitted_at)
    assert.equal(stockage.size, 2, 'le modèle et sa copie')
    assert.ok(!new TextDecoder().decode(stockage.get(String(row.storage_key))).includes('Modèle'), 'chiffré')

    assert.match((await refus(() => remitAgreement({ clientId: DURAND, staffMemberId: ACCUEIL }, { database: db(), storage }))) ?? '', /retirez-le/)
    // La base tient aussi la règle : deux contrats ouverts sont refusés par l'index.
    assert.equal(
      await code(() =>
        bases.owner.client.query(
          `insert into domiciliation_agreements (id, tenant_id, client_id, file_name, storage_key, encryption_key_version, byte_size, sha256, remitted_by)
           values (uuid(), ?, ?, 'x.pdf', 'k-doublon', 1, 10, repeat('a', 64), ?)`,
          [DEFAULT_TENANT_ID, DURAND, ACCUEIL],
        ),
      ),
      '23505',
    )

    assert.deepEqual(
      (await clientBellTodos([durand], db())).map((todo) => todo.label),
      ['Déposez vos pièces justificatives', 'Signez votre contrat de domiciliation'],
    )
  })

  it('fait signer le client seul, horodaté par la base, puis valider par l’accueil une fois les pièces validées', async () => {
    await devisAccepte(DURAND)
    const id = await remitAgreement(
      { clientId: DURAND, staffMemberId: ACCUEIL, pdf: { bytes: pdf(), fileName: 'contrat-durand.pdf' } },
      { database: db(), storage },
    )

    // L'équipe ne signe pas à la place du client ; une autre entreprise non plus.
    assert.equal(
      await code(() => asTenant((tx) => tx.execute(sql`update domiciliation_agreements set status = 'signed', signed_by_member_id = ${CAMILLE}, signer_name = 'X Y' where id = ${id}`))),
      DB_DOMICILIATION_CONTRACT_REFUSED,
    )
    assert.match((await refus(() => signAgreement({ account: { ...petit }, agreementId: id, name: 'Nour Petit', ip: null, userAgent: null }, db()))) ?? '', /introuvable/)
    // L'accueil ne valide pas un contrat non signé.
    assert.match((await refus(() => validateAgreement(id, ACCUEIL, db()))) ?? '', /signé/)

    await signAgreement({ account: durand, agreementId: id, name: 'Camille Durand', ip: '203.0.113.7', userAgent: 'Navigateur' }, db())
    const [signed] = await lire('select status, signed_at, signer_name, signer_ip, signed_by_member_id from domiciliation_agreements where id = ?', [id])
    assert.equal(signed.status, 'signed')
    assert.ok(signed.signed_at, 'date posée par la base')
    assert.equal(signed.signer_ip, '203.0.113.7')
    assert.equal(signed.signed_by_member_id, CAMILLE)
    assert.match((await refus(() => signAgreement({ account: durand, agreementId: id, name: 'Camille Durand', ip: null, userAgent: null }, db()))) ?? '', /déjà signé/)

    // Le PDF remis et la signature ne se réécrivent pas.
    assert.equal(await code(() => asTenant((tx) => tx.execute(sql`update domiciliation_agreements set storage_key = 'autre' where id = ${id}`))), DB_DOMICILIATION_CONTRACT_REFUSED)
    assert.equal(await code(() => asTenant((tx) => tx.execute(sql`update domiciliation_agreements set signer_name = 'Autre Nom' where id = ${id}`))), DB_DOMICILIATION_CONTRACT_REFUSED)

    assert.deepEqual((await listDomiciliationFilesToHandle(db())).map((file) => file.kind), ['contract'])

    // Pièces encore manquantes : la validation attend.
    assert.match((await refus(() => validateAgreement(id, ACCUEIL, db()))) ?? '', /pièce/)
    await sansPieces()
    assert.equal(await hasValidatedAgreement([durand], db()), false)
    await validateAgreement(id, ACCUEIL, db())
    const [validated] = await lire('select status, validated_at, validated_by from domiciliation_agreements where id = ?', [id])
    assert.equal(validated.status, 'validated')
    assert.ok(validated.validated_at)
    assert.equal(await hasValidatedAgreement([durand], db()), true)
    assert.equal(await hasValidatedAgreement([petit], db()), false)
    assert.equal((await loadDomiciliationDossier(DURAND, db()))?.agreementState, 'validated')

    // Validé : final, et rien ne se supprime.
    assert.match((await refus(() => withdrawAgreement(id, ACCUEIL, null, db()))) ?? '', /validé ou retiré/)
    assert.equal(await code(() => asTenant((tx) => tx.execute(sql`delete from domiciliation_agreements where id = ${id}`))), DB_DOMICILIATION_CONTRACT_REFUSED)
  })

  it('refuse toute remise depuis l’espace client, et laisse retirer un contrat ouvert pour en remettre un autre', async () => {
    assert.equal(
      await code(() =>
        withClientScope(DEFAULT_TENANT_ID, [DURAND], (tx) =>
          tx.execute(sql`
            insert into domiciliation_agreements (id, client_id, file_name, storage_key, encryption_key_version, byte_size, sha256, remitted_by)
            values (uuid(), ${DURAND}, 'x.pdf', 'k-client', 1, 10, repeat('a', 64), ${ACCUEIL})`),
          db(),
        ),
      ),
      DB_INSUFFICIENT_PRIVILEGE,
    )

    await devisAccepte(DURAND)
    const premier = await remitAgreement(
      { clientId: DURAND, staffMemberId: ACCUEIL, pdf: { bytes: pdf('v1'), fileName: 'v1.pdf' } },
      { database: db(), storage },
    )
    await withdrawAgreement(premier, ACCUEIL, 'Erreur de raison sociale', db())
    const [retire] = await lire('select status, withdrawn_at, withdrawal_reason from domiciliation_agreements where id = ?', [premier])
    assert.equal(retire.status, 'withdrawn')
    assert.ok(retire.withdrawn_at)
    // Retiré : le client ne le signe plus, l'accueil en remet un autre.
    assert.match((await refus(() => signAgreement({ account: durand, agreementId: premier, name: 'Camille Durand', ip: null, userAgent: null }, db()))) ?? '', /retiré/)
    const second = await remitAgreement(
      { clientId: DURAND, staffMemberId: ACCUEIL, pdf: { bytes: pdf('v2'), fileName: 'v2.pdf' } },
      { database: db(), storage },
    )
    assert.notEqual(second, premier)
    assert.equal((await loadDomiciliationDossier(DURAND, db()))?.agreementState, 'remitted')
  })
})
