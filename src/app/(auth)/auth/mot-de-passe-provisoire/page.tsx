import { redirect } from 'next/navigation'

import { sessionUser } from '../../../../lib/auth/session.ts'
import { SignOutButton } from '../../sign-out-button.tsx'
import { ProvisionalPasswordForm } from './provisional-password-form.tsx'

export const metadata = { title: 'Choisir votre mot de passe' }

/**
 * Première connexion avec un mot de passe provisoire fixé par l'équipe
 * (ADR 090) : `requireStaff` mène ici tant qu'il n'est pas remplacé. Sans
 * session, la page de connexion de l'équipe ; sans obligation, l'accueil.
 */
export default async function MotDePasseProvisoirePage() {
  const session = await sessionUser()
  if (!session) redirect('/auth/equipe')
  if (!session.passwordChangeRequired) redirect('/')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold text-primary">Choisissez votre mot de passe</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Vous êtes entré avec le mot de passe provisoire qu’on vous a remis. Choisissez le vôtre pour accéder au
          back-office : lui seul servira ensuite. Votre identifiant reste votre adresse,{' '}
          <strong className="font-medium text-foreground">{session.user.email}</strong>.
        </p>
      </div>
      <ProvisionalPasswordForm />
      <SignOutButton
        redirectTo="/auth/equipe"
        className="inline-flex min-h-11 items-center self-start rounded-md border border-border bg-white px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-60"
      />
    </div>
  )
}
