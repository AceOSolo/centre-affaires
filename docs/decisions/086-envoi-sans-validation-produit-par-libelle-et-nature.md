# ADR 086 — Envoi sans validation, produit par libellé, nature en note publique

**Date** : 2026-11-27
**Statut** : accepté — amende l'ADR 043 (validation par l'accueil) et l'ADR 073.

## Décision (demande de l'exploitant)

1. **Toute demande chiffrée est « prête » d'office**, domiciliation et véhicule
   compris. La prestation demandée doit avoir sa ligne (la ressource réservée,
   ou le forfait de domiciliation) : des options seules attendent l'accueil. Les
   devis créés par l'accueil se valident toujours à la main.
2. **Produit Dolibarr** : le réglage d'une salle, d'un véhicule ou d'un appareil
   accepte le rowid ou le libellé exact. Un service du catalogue ou un forfait
   sans référence reconnue est aussi cherché par son libellé. Aucun ou plusieurs
   produits du même libellé : ligne libre, signalée au journal. Propre au
   connecteur Dolibarr.
3. **Note publique** : la proposition commence par sa nature (domiciliation,
   réservation de salle, de bureau, location de véhicule, de matériel), la
   ressource, la période et le numéro de la demande.

4. **Validation dans Dolibarr** : réglage `crm_connections.validate_quotes`,
   **vrai par défaut** (Réglages > Connexion au CRM). Après la création, le site
   appelle `POST /proposals/{id}/validate` (amende l'ADR 073 § 6). Un refus laisse
   le brouillon et se lit au journal. La validation donne un numéro définitif et
   n'envoie rien au client. L'utilisateur de la clé doit avoir ce droit.

## Conséquences

- Le devis du véhicule et de la domiciliation part avant les contrôles (permis,
  caution, vérifications du domiciliataire) : avec la validation d'office, ils
  se font avant de remettre le devis au client.
- Un libellé renommé dans Dolibarr casse le lien ; le rowid le garde, mais change
  d'une instance à l'autre.
- La note publique figure sur le document remis au client.
