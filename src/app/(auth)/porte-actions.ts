'use server'

import { headers } from 'next/headers'

import { getAuth } from '../../lib/auth/server.ts'
import { accesPourLaPorte } from './deja-connecte-serveur.ts'
import { espaceOuvert, type PageDeConnexion } from './deja-connecte.ts'

/**
 * Appelée par le formulaire de connexion sitôt la session ouverte (ADR 083,
 * 086) : quel espace la page ouvre-t-elle à ce compte ? S'il n'y en a aucun,
 * la session est refermée ici même, la fonction rend `null` et le formulaire
 * le dit.
 *
 * Une commodité de parcours, pas la protection : chaque page et chaque action
 * revérifient le compte (`requirePermission()`, `requireClientAccount()`).
 */
export async function verifierPorteAction(page: PageDeConnexion): Promise<PageDeConnexion | null> {
  const acces = await accesPourLaPorte(page)
  if (!acces) return null
  const espace = espaceOuvert(page, acces)
  if (!espace) await getAuth().api.signOut({ headers: await headers() })
  return espace
}
