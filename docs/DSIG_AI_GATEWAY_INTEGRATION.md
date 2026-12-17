# DLA-07 — DSIG AI Gateway

**BLOCKED pour la qualification réelle.** Le client serveur `src/lib/dsig-gateway.ts` est isolé. Le routage existant des fournisseurs reste inchangé. Aucun secret, appel facturable ou changement de service dans ce chantier.

## Contrat observé

Source vérifiée en lecture seule le 17 décembre 2026 dans le clone local DSIG `dsig-gw-pr64`, révision `eb4d2827966d9389cba06c058887e38f4c27d060`. La version effectivement déployée reste à confirmer.

| Fichier de référence | Comportement retenu |
|---|---|
| `app/gateway/auth.py`, `contracts/common.py` | La clé Bearer détermine le tenant et l'application. Aucun tenant dans le corps. |
| `app/gateway/routers/chat.py`, `contracts/chat.py` | POST `/v1/chat`, scope `chat`, prompt de 1 à 6 000 caractères, max_tokens de 1 à 256, modèle facultatif limité à 64 caractères. |
| `app/gateway/main.py` | Corrélation par X-Request-ID, erreurs dans error.code. |
| `app/gateway/routers/models.py` | GET `/v1/models` avec `models:read` pour contrôler l'inventaire. Confirmer aussi la liste autorisée pour le chat. |
| `sdk/typescript/src/index.ts`, `docs/SDK.md`, `docs/QUOTAS.md` | Un POST sans réponse peut consommer du quota. Le request_id ne garantit aucune idempotence. Les quotas partagés dépendent de la configuration de la passerelle. |

## Branchement et contrôles

1. Confirmer l'origine HTTPS approuvée, la version du contrat et les quotas effectifs en recette. Prévoir une clé serveur par organisation, limitée à `chat`. Vérifier auprès de DSIG l'association de chaque clé à son tenant avant activation. Le contrôle local ne peut pas détecter une mauvaise attribution de clé.
2. Après authentification et contrôle RBAC, sélectionner la configuration serveur à partir de l'organisation autorisée. Conserver une instance de `createDsigChat` par clé et la remplacer à chaque rotation. Interdire toute origine, clé ou sélection de modèle fournie par le navigateur. Sans modèle configuré, la passerelle choisit. Une substitution explicite exige un modèle de secours validé dans la même passerelle.
3. Appeler la fonction retournée avec l'identifiant d'organisation autorisé, le texte minimisé et la limite de sortie. Garder la validation humaine du résultat. Transmettre à la supervision les seuls événements `observe` de transport, avec identifiant, durée, nombre de tentatives et résultat. Enregistrer les compteurs d'usage disponibles sans texte ni clé. Aucun tarif constaté, donc aucun coût monétaire déduit.
4. Tester avec deux tenants autorisés, une clé révoquée, un quota épuisé et une génération non sensible. Rapprocher les traces et compteurs de la passerelle. Qualifier séparément la persistance des métriques et les limites partagées avant tout branchement à `ai-providers.ts`.

Le délai global par défaut est de 15 secondes. Une seule nouvelle tentative est permise sur refus explicite de débit ou indisponibilité du modèle, avec attente maximale de deux secondes. Le modèle de secours ne s'applique qu'à `model_unavailable`. Les échecs réseau et délais dépassés restent sans rejeu. Une réponse `quota_exceeded` bloque localement les appels pendant Retry-After. Le circuit local s'ouvre 30 secondes après trois échecs techniques puis autorise une sonde. Ces états en mémoire sont propres à chaque instance du client.

## Preuves et limites

Huit tests dans `tests/unit/dsig-gateway.test.ts` avec transport simulé, contrôle TypeScript strict ciblé. Exécution locale sur Node 20.19.6 et Vitest 1.6.1 avec configuration de test isolée, à reprendre en CI avec les versions du dépôt via `npm test -- tests/unit/dsig-gateway.test.ts`. Aucune disponibilité de modèle, preuve de facturation, isolation distante ou génération réelle établie.
