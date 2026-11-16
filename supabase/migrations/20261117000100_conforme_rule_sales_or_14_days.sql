-- PharmaSys: un produit "Conforme" redevient "Non inspecté" dès qu'une vente a eu lieu après son contrôle,
-- ou automatiquement 14 jours après le contrôle s'il n'y a eu aucune vente (les 14 jours sont calculés par l'application).
--
-- La vue des derniers contrôles (un seul contrôle par produit) expose maintenant l'indicateur
-- vente_apres_controle : vrai s'il existe une ligne de ticket VALIDE pour ce produit créée après le contrôle.

-- Index pour que la recherche de ventes reste rapide, même avec beaucoup de tickets
CREATE INDEX IF NOT EXISTS idx_ticket_lignes_produit_date_valide
  ON public.ticket_lignes (tenant_id, produit_id, created_at DESC)
  WHERE statut = 'VALIDE';

DROP VIEW IF EXISTS public.controles_inventaire_derniers;
CREATE VIEW public.controles_inventaire_derniers
WITH (security_invoker = true) AS
SELECT d.*,
       EXISTS (
         SELECT 1
         FROM public.ticket_lignes tl
         WHERE tl.tenant_id = d.tenant_id
           AND tl.produit_id = d.produit_id
           AND tl.statut = 'VALIDE'
           AND tl.created_at > d.date_controle
       ) AS vente_apres_controle
FROM (
  SELECT DISTINCT ON (c.tenant_id, c.produit_id) c.*
  FROM public.controles_inventaire c
  WHERE COALESCE(c.source,'INVENTAIRE') <> 'VENTE'
    AND c.remplace_par IS NULL
  ORDER BY c.tenant_id, c.produit_id, c.date_controle DESC, c.id DESC
) d
UNION ALL
SELECT v.*, false AS vente_apres_controle
FROM public.controles_inventaire v
WHERE v.source = 'VENTE';

GRANT SELECT ON public.controles_inventaire_derniers TO anon, authenticated;
