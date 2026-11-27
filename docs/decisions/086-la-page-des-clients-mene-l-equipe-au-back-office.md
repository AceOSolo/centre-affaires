# ADR 086 — La page de connexion des clients mène l'équipe au back-office

**Date** : 2026-11-27
**Statut** : accepté. Amende l'ADR 083. Sans migration.

## Contexte

Depuis l'ADR 083, un membre de l'équipe sans espace client qui se connectait
par `/auth/connexion` était refusé et devait recommencer sur `/auth/equipe`.
Demande du responsable produit : « si jamais le compte est un admin il faut que
ça l'auto ouvre sur l'espace admin même s'il n'a pas d'espace client ».

## Décision

- Sur la page des clients, un **membre de l'équipe sans espace client** arrive
  au back-office (`/aujourdhui`, ou la page du back-office demandée), à la
  connexion comme s'il est déjà connecté.
- « Membre de l'équipe » : tout rôle du back-office, pas seulement la direction.
- Le reste de l'ADR 083 tient : la page de l'équipe n'ouvre jamais l'espace
  client ; un compte à la fois client et équipe reste dans l'espace de la page ;
  un compte qui n'est ni l'un ni l'autre est refusé et sa session refermée.

## Conséquences

- `espaceOuvert` (`src/app/(auth)/deja-connecte.ts`) remplace `ouvreLaPorte`, et
  `verifierPorteAction` rend l'espace ouvert.
- C'est toujours un parcours, pas une protection : les droits restent vérifiés
  par `requirePermission()` et `requireClientAccount()`.
