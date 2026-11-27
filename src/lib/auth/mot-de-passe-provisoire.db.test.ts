import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

import { hashPassword } from 'better-auth/crypto'

import { ouvrirBasesDeTest, raisonDeSaut, type TestDatabases } from '../../db/test-support.ts'
import { provisionalPasswordError, replaceProvisionalPassword, setProvisionalPassword } from './mot-de-passe-provisoire.ts'
import { createAuth, type Auth } from './server.ts'

/**
 * Mot de passe provisoire d'un membre de l'équipe (ADR 090), contre la
 * configuration réelle de Better Auth : il ouvre une session, l'obligation de
 * le changer se lit avec elle, et le remplacer la lève.
 */
describe('mot de passe provisoire de l’équipe', { skip: raisonDeSaut }, () => {
  let bases: TestDatabases
  let auth: Auth
  const pat = 'pat@provisoire.exemple'
  const provisoire = 'provisoire-de-pat-2026'
  const definitif = 'le-mot-de-passe-de-pat'

  const requete = async <T>(text: string, valeurs: unknown[] = []) =>
    ((await bases.owner.client.query(text, valeurs)) as unknown as [T[]])[0]
  const vider = () => requete("delete from auth_users where email like '%@provisoire.exemple'")

  before(async () => {
    process.env.AUTH_SKIP_EMAIL_VERIFICATION = 'false'
    process.env.AUTH_SECRET ||= 'secret-de-test-du-mot-de-passe-provisoire-0123456789'
    process.env.APP_URL ||= 'http://localhost:3000'
    bases = await ouvrirBasesDeTest()
    ;(globalThis as { database?: unknown }).database = bases.app
    auth = createAuth(bases.app.db)
  })

  beforeEach(vider)

  after(async () => {
    await vider()
    delete (globalThis as { database?: unknown }).database
    await bases.fermer()
  })

  it('refuse un mot de passe trop court', () => {
    assert.match(provisionalPasswordError('court') ?? '', /au moins 10 caractères/)
    assert.equal(provisionalPasswordError(provisoire), null)
  })

  it('ouvre une session avec le provisoire, oblige à le changer, et le remplacer lève l’obligation', async () => {
    assert.equal(await setProvisionalPassword({ email: pat, name: 'Pat', password: provisoire }, { auth }), 'enregistre')
    const [compte] = await requete<{ id: string; email_verified: number; password_change_required: number }>(
      'select id, email_verified, password_change_required from auth_users where email = ?',
      [pat],
    )
    assert.equal(Number(compte.email_verified), 1, 'adresse tenue pour confirmée : la connexion n’exige pas de courriel')
    assert.equal(Number(compte.password_change_required), 1)

    const session = await auth.api.signInEmail({ body: { email: pat, password: provisoire } })
    assert.equal((session.user as { passwordChangeRequired?: boolean }).passwordChangeRequired, true)

    // Le même que le provisoire : refusé, rien ne change.
    assert.equal(await replaceProvisionalPassword({ userId: compte.id, password: provisoire }, { auth }), 'identique')

    // Une seconde session ouverte ailleurs avec le provisoire est fermée ; celle en cours reste.
    const ailleurs = await auth.api.signInEmail({ body: { email: pat, password: provisoire } })
    assert.equal(
      await replaceProvisionalPassword({ userId: compte.id, password: definitif, keepSessionToken: session.token }, { auth }),
      'remplace',
    )
    const tokens = (await requete<{ token: string }>('select token from auth_sessions where user_id = ?', [compte.id])).map(
      (row) => row.token,
    )
    assert.deepEqual(tokens, [session.token])
    assert.notEqual(ailleurs.token, session.token)

    const [apres] = await requete<{ password_change_required: number }>(
      'select password_change_required from auth_users where id = ?',
      [compte.id],
    )
    assert.equal(Number(apres.password_change_required), 0)
    await assert.rejects(auth.api.signInEmail({ body: { email: pat, password: provisoire } }))
    assert.ok(await auth.api.signInEmail({ body: { email: pat, password: definitif } }))
  })

  it('ne touche pas au mot de passe d’un compte qui en a déjà un', async () => {
    const id = '00000000-0090-4000-8000-000000000001'
    await requete(
      `insert into auth_users (id, name, email, email_verified, created_at, updated_at)
       values (?, 'Pat', ?, true, current_timestamp(3), current_timestamp(3))`,
      [id, pat],
    )
    await requete(
      `insert into auth_accounts (id, account_id, provider_id, user_id, password, created_at, updated_at)
       values (uuid(), ?, 'credential', ?, ?, current_timestamp(3), current_timestamp(3))`,
      [id, id, await hashPassword(definitif)],
    )
    assert.equal(await setProvisionalPassword({ email: pat, password: provisoire }, { auth }), 'deja-un-mot-de-passe')
    assert.ok(await auth.api.signInEmail({ body: { email: pat, password: definitif } }))
    const [compte] = await requete<{ n: number }>('select password_change_required as n from auth_users where id = ?', [id])
    assert.equal(Number(compte.n), 0)
  })
})
