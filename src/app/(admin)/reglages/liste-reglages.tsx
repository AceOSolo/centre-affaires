'use client'

import Link from 'next/link'
import { useId, useRef, useState } from 'react'

import { chercherReglages } from './recherche.ts'

export type ReglagesGroupe = {
  key: string
  title: string
  links: readonly { href: string; label: string; description: string; motsCles?: readonly string[] }[]
}

/**
 * Les réglages de la page, avec la barre de recherche en tête (ADR 100) : le
 * filtre s'applique à la frappe, le nombre trouvé est annoncé aux lecteurs
 * d'écran, et une recherche sans résultat dit quoi essayer.
 *
 * `titresMasques` : la page filtrée sur un produit ne répète pas le titre de
 * son seul groupe, que le titre de la page dit déjà.
 */
export function ListeReglages({
  groupes,
  titresMasques = false,
}: {
  groupes: readonly ReglagesGroupe[]
  titresMasques?: boolean
}) {
  const [recherche, setRecherche] = useState('')
  const champ = useRef<HTMLInputElement>(null)
  const id = useId()
  const trouves = chercherReglages(groupes, recherche)
  const total = trouves.reduce((somme, groupe) => somme + groupe.links.length, 0)
  const cherche = recherche.trim() !== ''

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-q`} className="text-sm font-medium">
          Chercher un réglage
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={champ}
            id={`${id}-q`}
            type="search"
            value={recherche}
            onChange={(event) => setRecherche(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setRecherche('')
            }}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${id}-aide ${id}-resultat`}
            className="w-full max-w-md rounded-lg border border-border bg-white px-3 py-2 text-sm focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          />
          {/* Place réservée : le nombre trouvé ne fait pas sauter la page. */}
          <p id={`${id}-resultat`} role="status" aria-live="polite" className="min-h-5 text-sm text-muted-foreground">
            {cherche && total > 0 && `${total} ${total > 1 ? 'réglages trouvés' : 'réglage trouvé'}`}
          </p>
        </div>
        <p id={`${id}-aide`} className="text-xs text-muted-foreground">
          Un mot suffit : « prix », « courriel », « logo », « horaires », « TVA »…
        </p>
      </div>

      {cherche && total === 0 && (
        <div className="flex flex-col items-start gap-2 rounded-2xl border border-dashed border-border bg-white px-5 py-4 text-sm">
          <p>
            Aucun réglage ne correspond à « {recherche.trim()} ». Essayez un mot plus court ou un mot voisin
            (« mail » plutôt que « messagerie », « prix » plutôt que « tarification »).
          </p>
          <button
            type="button"
            onClick={() => {
              setRecherche('')
              champ.current?.focus()
            }}
            className="inline-flex min-h-6 items-center font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Effacer la recherche
          </button>
        </div>
      )}

      <div className="gap-4 lg:columns-2">
        {trouves.map((groupe) => (
          <section
            key={groupe.key}
            aria-labelledby={`${id}-${groupe.key}`}
            className="mb-4 break-inside-avoid rounded-2xl border border-border bg-white px-4 py-3"
          >
            <h2
              id={`${id}-${groupe.key}`}
              className={titresMasques ? 'sr-only' : 'mb-1 text-base font-semibold tracking-tight'}
            >
              {groupe.title}
            </h2>
            <ul className="divide-y divide-border">
              {groupe.links.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="-mx-2 flex flex-col rounded-lg px-2 py-1.5 transition-colors duration-150 ease-out hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <span className="text-sm font-medium text-primary">{link.label}</span>
                    <span className="text-xs text-muted-foreground">{link.description}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}
