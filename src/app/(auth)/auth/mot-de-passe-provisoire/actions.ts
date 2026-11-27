'use server'

import { redirect } from 'next/navigation'

import { provisionalPasswordError, replaceProvisionalPassword } from '../../../../lib/auth/mot-de-passe-provisoire.ts'
import { sessionUser } from '../../../../lib/auth/session.ts'

export type ProvisionalFormState = {
  fieldErrors?: { password?: string; confirmation?: string }
  message?: string
} | null

/**
 * Remplace le mot de passe provisoire (ADR 090). Réservé au compte connecté
 * qui en a un : la session prouve qu'il le connaît. Le mot de passe n'est
 * rendu dans aucune réponse ni écrit dans aucun journal.
 */
export async function replaceProvisionalPasswordAction(
  _previous: ProvisionalFormState,
  formData: FormData,
): Promise<ProvisionalFormState> {
  const session = await sessionUser()
  if (!session) redirect('/auth/equipe')
  if (!session.passwordChangeRequired) redirect('/')

  const password = String(formData.get('password') ?? '')
  const confirmation = String(formData.get('confirmation') ?? '')
  const refus = provisionalPasswordError(password)
  if (refus) return { fieldErrors: { password: refus } }
  if (password !== confirmation) return { fieldErrors: { confirmation: 'Les deux saisies ne correspondent pas.' } }

  try {
    const outcome = await replaceProvisionalPassword({
      userId: session.user.id,
      password,
      keepSessionToken: session.sessionToken,
    })
    if (outcome === 'identique') {
      return { fieldErrors: { password: 'Choisissez un mot de passe différent du mot de passe provisoire.' } }
    }
  } catch (error) {
    console.error('Mot de passe provisoire non remplacé', error instanceof Error ? error.message : 'erreur inconnue')
    return { message: 'Le mot de passe n’a pas pu être enregistré. Réessayez dans un instant.' }
  }
  // Hors de tout try : `redirect` interrompt par une exception.
  redirect('/')
}
