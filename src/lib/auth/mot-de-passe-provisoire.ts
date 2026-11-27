import { MOT_DE_PASSE_MAX, MOT_DE_PASSE_MIN } from './messages.ts'
import { getAuth, type Auth } from './server.ts'

/**
 * Mot de passe provisoire d'un membre de l'équipe (recette du 27/11,
 * ADR 090) : la direction ou un exploitant le fixe en ajoutant la personne,
 * au lieu de lui envoyer le lien d'invitation, et le lui communique
 * lui-même. Il ne part par aucun courriel et n'est écrit dans aucun journal :
 * seule son empreinte est gardée, comme pour tout mot de passe.
 *
 * À la première connexion, la personne doit en choisir un autre avant
 * d'entrer dans le back-office (`passwordChangeRequired`, `requireStaff`).
 */

/** Le mot de passe saisi est-il recevable ? Rend le refus à afficher, ou `null`. */
export function provisionalPasswordError(password: string): string | null {
  if (password.length < MOT_DE_PASSE_MIN) return `Le mot de passe compte au moins ${MOT_DE_PASSE_MIN} caractères.`
  if (password.length > MOT_DE_PASSE_MAX) return `Le mot de passe compte au plus ${MOT_DE_PASSE_MAX} caractères.`
  return null
}

export type ProvisionalOutcome = 'enregistre' | 'deja-un-mot-de-passe'

/**
 * Pose le mot de passe provisoire du compte de cette adresse, créé au besoin.
 * Un compte qui a déjà un mot de passe (la personne est aussi cliente du
 * centre) le garde : `deja-un-mot-de-passe`, rien n'est changé.
 *
 * L'adresse est tenue pour confirmée : c'est l'équipe qui l'inscrit et qui
 * remet le mot de passe en main propre ; sans cela, la connexion exigerait un
 * courriel de confirmation (`requireEmailVerification`).
 */
export async function setProvisionalPassword(
  input: { email: string; name?: string | null; password: string },
  options: { auth?: Auth } = {},
): Promise<ProvisionalOutcome> {
  const context = await (options.auth ?? getAuth()).$context
  const email = input.email.trim().toLowerCase()
  let userId = (await context.internalAdapter.findUserByEmail(email))?.user.id
  const accounts = userId ? await context.internalAdapter.findAccounts(userId) : []
  const credential = accounts.find((account) => account.providerId === 'credential')
  if (credential?.password) return 'deja-un-mot-de-passe'

  if (!userId) {
    const user = await context.internalAdapter.createUser(
      { email, name: input.name?.trim() ?? '', emailVerified: true },
      { method: 'admin' },
    )
    userId = user.id
  }
  const hash = await context.password.hash(input.password)
  if (credential) await context.internalAdapter.updatePassword(userId, hash)
  else await context.internalAdapter.linkAccount({ userId, providerId: 'credential', accountId: userId, password: hash })
  await context.internalAdapter.updateUser(userId, { emailVerified: true, passwordChangeRequired: true })
  return 'enregistre'
}

/**
 * Remplace le mot de passe provisoire par celui que la personne choisit, et
 * lève l'obligation. Les autres sessions du compte sont fermées : le
 * provisoire a pu servir ailleurs.
 */
export async function replaceProvisionalPassword(
  input: { userId: string; password: string; keepSessionToken?: string },
  options: { auth?: Auth } = {},
): Promise<'remplace' | 'identique'> {
  const context = await (options.auth ?? getAuth()).$context
  const credential = (await context.internalAdapter.findAccounts(input.userId)).find(
    (account) => account.providerId === 'credential',
  )
  if (credential?.password && (await context.password.verify({ hash: credential.password, password: input.password }))) {
    return 'identique'
  }
  const hash = await context.password.hash(input.password)
  await context.internalAdapter.updatePassword(input.userId, hash)
  await context.internalAdapter.updateUser(input.userId, { passwordChangeRequired: false })
  const sessions = await context.internalAdapter.listSessions(input.userId)
  for (const session of sessions) {
    if (session.token !== input.keepSessionToken) await context.internalAdapter.deleteSession(session.token)
  }
  return 'remplace'
}
