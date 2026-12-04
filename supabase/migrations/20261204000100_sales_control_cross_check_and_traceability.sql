-- ============================================================================
-- PharmaSys — Contrôle croisé entre assistants & Traçabilité produit par période
-- Migration 100 % additive et non destructive (aucune perte de données).
-- À exécuter dans Supabase > SQL Editor > New query > Run.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Colonnes d'audit sur controles_inventaire (qui a effectué le pointage)
-- ----------------------------------------------------------------------------
ALTER TABLE public.controles_inventaire ADD COLUMN IF NOT EXISTS controleur_id bigint;
ALTER TABLE public.controles_inventaire ADD COLUMN IF NOT EXISTS controleur_nom text;

CREATE INDEX IF NOT EXISTS idx_mouvements_stock_tenant_produit_date
  ON public.mouvements_stock (tenant_id, produit_id, created_at DESC, id DESC);

-- ----------------------------------------------------------------------------
-- 2. Pointage journalier :
--    - Responsables / Admin : voient toutes les ventes + CA + actions complètes.
--    - Assistants / Caissiers : voient UNIQUEMENT les ventes de leurs collègues
--      (leurs propres ventes sont strictement exclues côté serveur) et sans CA.
--    - Rôle 'lecture' : accès refusé.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_sales_control_day(p_date date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant uuid := public.current_tenant_id();
  v_is_manager boolean := public.is_current_manager();
  v_is_writer boolean := public.is_current_writer();
  v_uid bigint := public.current_user_id();
  v_uname text := '';
  v_result jsonb;
BEGIN
  IF v_tenant IS NULL OR (NOT v_is_manager AND NOT v_is_writer) THEN
    RAISE EXCEPTION 'Accès non autorisé au pointage des ventes';
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT COALESCE(nom, '') INTO v_uname
    FROM public.utilisateurs
    WHERE id = v_uid AND tenant_id = v_tenant
    LIMIT 1;
  END IF;

  WITH rows AS (
    SELECT ms.id,
           ms.created_at,
           COALESCE(ms.assistant_id, t.assistant_id) AS assistant_id,
           COALESCE(NULLIF(btrim(ms.assistant), ''), NULLIF(btrim(t.assistant), ''), 'Système') AS assistant,
           ms.produit_id,
           ms.produit,
           ms.quantite,
           ms.stock_avant,
           ms.stock_apres,
           ms.ticket,
           t.heure AS ticket_heure,
           COALESCE(t.statut, '') AS ticket_statut,
           ci.id AS controle_id,
           ci.stock_physique,
           ci.ecart,
           COALESCE(ci.stock_corrige, false) AS stock_corrige,
           ci.controleur_id,
           ci.controleur_nom,
           ci.date_controle
    FROM public.mouvements_stock ms
    LEFT JOIN public.tickets t
      ON t.tenant_id = ms.tenant_id AND t.id = ms.ticket
    LEFT JOIN public.controles_inventaire ci
      ON ci.tenant_id = ms.tenant_id AND ci.mouvement_id = ms.id
    WHERE ms.tenant_id = v_tenant
      AND ms.type = 'VENTE'
      AND (
        (t.id IS NOT NULL AND t.date = p_date)
        OR (
          t.id IS NULL
          AND ms.created_at >= p_date::timestamptz
          AND ms.created_at < (p_date + 1)::timestamptz
        )
      )
      AND (
        v_is_manager
        OR (
          COALESCE(ms.assistant_id, t.assistant_id, -1) <> COALESCE(v_uid, -2)
          AND (
            NULLIF(lower(btrim(COALESCE(v_uname, ''))), '') IS NULL
            OR NULLIF(lower(btrim(COALESCE(ms.assistant, t.assistant, ''))), '') IS NULL
            OR lower(btrim(COALESCE(ms.assistant, t.assistant, ''))) <> lower(btrim(v_uname))
          )
        )
      )
  )
  SELECT jsonb_build_object(
    'date', p_date,
    'restricted_view', NOT v_is_manager,
    'tickets', COALESCE((SELECT COUNT(DISTINCT ticket) FROM rows), 0),
    'articles', COALESCE((SELECT SUM(quantite) FROM rows), 0),
    'ca', CASE WHEN v_is_manager THEN COALESCE((
      SELECT SUM(t.montant_total)
      FROM public.tickets t
      WHERE t.tenant_id = v_tenant AND t.date = p_date AND t.statut = 'VALIDE'
    ), 0) ELSE NULL END,
    'assistants_count', COALESCE((SELECT COUNT(DISTINCT COALESCE(assistant_id::text, assistant)) FROM rows), 0),
    'movements', COALESCE((SELECT jsonb_agg(to_jsonb(rows) ORDER BY created_at DESC, id DESC) FROM rows), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_sales_control_day(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_sales_control_day(date) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Enregistrement du pointage physique :
--    - Responsables / Admin : peuvent pointer n'importe quelle vente.
--    - Assistants / Caissiers : peuvent pointer UNIQUEMENT les ventes d'un
--      collègue (auto-pointage bloqué côté serveur). Ne modifie jamais le stock.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enregistrer_controle_vente(
  p_mouvement_id bigint,
  p_produit_id bigint,
  p_vente_date date,
  p_assistant_id bigint,
  p_assistant text,
  p_produit_nom text,
  p_quantite_vendue numeric,
  p_stock_attendu numeric,
  p_stock_physique numeric
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant uuid := public.current_tenant_id();
  v_is_manager boolean := public.is_current_manager();
  v_is_writer boolean := public.is_current_writer();
  v_uid bigint := public.current_user_id();
  v_controleur_nom text := '';
  v_id bigint;
  v_ecart numeric;
  v_assistant_id bigint;
  v_assistant text;
  v_produit_id bigint;
  v_produit text;
  v_stock numeric;
  v_qty numeric;
  v_date date;
  v_existing_corrected boolean;
BEGIN
  IF v_tenant IS NULL OR (NOT v_is_manager AND NOT v_is_writer) THEN
    RAISE EXCEPTION 'Pointage réservé au personnel habilité';
  END IF;

  IF p_stock_physique IS NULL OR p_stock_physique < 0 THEN
    RAISE EXCEPTION 'Stock physique invalide';
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT COALESCE(nom, '') INTO v_controleur_nom
    FROM public.utilisateurs
    WHERE id = v_uid AND tenant_id = v_tenant
    LIMIT 1;
  END IF;
  v_controleur_nom := COALESCE(NULLIF(btrim(v_controleur_nom), ''), 'Système');

  SELECT COALESCE(ms.assistant_id, t.assistant_id),
         COALESCE(NULLIF(btrim(ms.assistant), ''), NULLIF(btrim(t.assistant), ''), 'Système'),
         ms.produit_id,
         ms.produit,
         ms.stock_apres,
         ms.quantite,
         COALESCE(t.date, ms.created_at::date)
  INTO v_assistant_id, v_assistant, v_produit_id, v_produit, v_stock, v_qty, v_date
  FROM public.mouvements_stock ms
  LEFT JOIN public.tickets t
    ON t.tenant_id = ms.tenant_id AND t.id = ms.ticket
  WHERE ms.id = p_mouvement_id AND ms.tenant_id = v_tenant AND ms.type = 'VENTE';

  IF NOT FOUND OR v_produit_id IS NULL THEN
    RAISE EXCEPTION 'Mouvement de vente introuvable';
  END IF;

  -- Verrou anti auto-pointage pour les assistants
  IF NOT v_is_manager THEN
    IF COALESCE(v_assistant_id, -1) = COALESCE(v_uid, -2)
       OR (
         NULLIF(lower(btrim(COALESCE(v_controleur_nom, ''))), '') IS NOT NULL
         AND lower(btrim(COALESCE(v_assistant, ''))) = lower(btrim(v_controleur_nom))
       ) THEN
      RAISE EXCEPTION 'Auto-pointage interdit : vous ne pouvez pointer que les ventes d''un collègue';
    END IF;
  END IF;

  SELECT id, stock_corrige INTO v_id, v_existing_corrected
  FROM public.controles_inventaire
  WHERE tenant_id = v_tenant AND mouvement_id = p_mouvement_id
  FOR UPDATE;

  IF COALESCE(v_existing_corrected, false) THEN
    RAISE EXCEPTION 'Ce contrôle a déjà été corrigé ; créez un nouvel inventaire si un nouvel écart est constaté';
  END IF;

  v_ecart := p_stock_physique - v_stock;

  INSERT INTO public.controles_inventaire(
    produit_id, produit_nom, stock_systeme, stock_physique, ecart, valeur_ecart,
    statut, cause, observation, stock_corrige, auteur, date_controle, tenant_id,
    assistant_id, vente_date, quantite_vendue, stock_attendu, source, mouvement_id,
    controleur_id, controleur_nom
  ) VALUES (
    v_produit_id, COALESCE(v_produit, p_produit_nom, ''), v_stock, p_stock_physique,
    v_ecart, 0, CASE WHEN v_ecart = 0 THEN 'CONFORME' ELSE 'A_ANALYSER' END,
    NULL,
    'Pointage vente du ' || COALESCE(v_date, p_vente_date)::text
      || ' · Vendeur: ' || COALESCE(v_assistant, p_assistant, 'Système')
      || ' · Pointé par: ' || v_controleur_nom,
    false, COALESCE(v_assistant, p_assistant, 'Administration'), now(), v_tenant,
    COALESCE(v_assistant_id, p_assistant_id), COALESCE(v_date, p_vente_date),
    COALESCE(v_qty, p_quantite_vendue), v_stock, 'VENTE', p_mouvement_id,
    v_uid, v_controleur_nom
  )
  ON CONFLICT (tenant_id, mouvement_id) WHERE mouvement_id IS NOT NULL
  DO UPDATE SET
    stock_systeme = EXCLUDED.stock_systeme,
    stock_physique = EXCLUDED.stock_physique,
    ecart = EXCLUDED.ecart,
    valeur_ecart = EXCLUDED.valeur_ecart,
    statut = EXCLUDED.statut,
    observation = EXCLUDED.observation,
    date_controle = now(),
    controleur_id = EXCLUDED.controleur_id,
    controleur_nom = EXCLUDED.controleur_nom
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_id,
    'ecart', v_ecart,
    'controleur_nom', v_controleur_nom
  );
END;
$$;

REVOKE ALL ON FUNCTION public.enregistrer_controle_vente(bigint, bigint, date, bigint, text, text, numeric, numeric, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.enregistrer_controle_vente(bigint, bigint, date, bigint, text, text, numeric, numeric, numeric) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4. Traçabilité complète d'un produit sur une période donnée
--    STRICTEMENT réservée à l'Administrateur / Responsable (is_current_manager).
--    Les assistants ne peuvent jamais lire l'historique ou le suivi d'un produit.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_product_traceability(
  p_produit_id bigint,
  p_date_debut date DEFAULT NULL,
  p_date_fin date DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant uuid := public.current_tenant_id();
  v_prod public.inventaire%ROWTYPE;
  v_debut date := COALESCE(p_date_debut, CURRENT_DATE - 30);
  v_fin date := COALESCE(p_date_fin, CURRENT_DATE);
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_stock_debut numeric;
  v_stock_fin numeric;
  v_ventes_qte numeric := 0;
  v_ventes_ca numeric := 0;
  v_reappro_qte numeric := 0;
  v_annulations_qte numeric := 0;
  v_ajustements_net numeric := 0;
  v_anomalies int := 0;
  v_movements jsonb := '[]'::jsonb;
  v_lots jsonb := '[]'::jsonb;
  v_has_lots boolean := (to_regclass('public.produits_lots') IS NOT NULL);
  v_has_ticket_lots boolean := (to_regclass('public.ticket_lignes_lots') IS NOT NULL);
BEGIN
  IF v_tenant IS NULL OR NOT public.is_current_manager() THEN
    RAISE EXCEPTION 'Accès réservé aux responsables';
  END IF;

  IF p_produit_id IS NULL THEN
    RAISE EXCEPTION 'Produit manquant';
  END IF;

  IF v_fin < v_debut THEN
    RAISE EXCEPTION 'Période invalide : la date de fin précède la date de début';
  END IF;

  SELECT * INTO v_prod
  FROM public.inventaire
  WHERE id = p_produit_id AND tenant_id = v_tenant;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produit introuvable dans cet espace';
  END IF;

  v_start_ts := v_debut::timestamptz;
  v_end_ts := (v_fin + 1)::timestamptz;

  -- Stock en début de période : stock_avant du 1er mouvement dans la période,
  -- sinon dernier stock_apres avant la période, sinon 1er stock_avant après, sinon stock actuel.
  SELECT ms.stock_avant INTO v_stock_debut
  FROM public.mouvements_stock ms
  WHERE ms.tenant_id = v_tenant
    AND ms.produit_id = p_produit_id
    AND ms.created_at >= v_start_ts
    AND ms.created_at < v_end_ts
  ORDER BY ms.created_at ASC, ms.id ASC
  LIMIT 1;

  IF v_stock_debut IS NULL THEN
    SELECT ms.stock_apres INTO v_stock_debut
    FROM public.mouvements_stock ms
    WHERE ms.tenant_id = v_tenant
      AND ms.produit_id = p_produit_id
      AND ms.created_at < v_start_ts
    ORDER BY ms.created_at DESC, ms.id DESC
    LIMIT 1;
  END IF;

  IF v_stock_debut IS NULL THEN
    SELECT ms.stock_avant INTO v_stock_debut
    FROM public.mouvements_stock ms
    WHERE ms.tenant_id = v_tenant
      AND ms.produit_id = p_produit_id
      AND ms.created_at >= v_end_ts
    ORDER BY ms.created_at ASC, ms.id ASC
    LIMIT 1;
  END IF;

  v_stock_debut := COALESCE(v_stock_debut, v_prod.stock, 0);

  SELECT ms.stock_apres INTO v_stock_fin
  FROM public.mouvements_stock ms
  WHERE ms.tenant_id = v_tenant
    AND ms.produit_id = p_produit_id
    AND ms.created_at >= v_start_ts
    AND ms.created_at < v_end_ts
  ORDER BY ms.created_at DESC, ms.id DESC
  LIMIT 1;

  v_stock_fin := COALESCE(v_stock_fin, v_stock_debut);

  -- Totaux mouvements sur la période
  WITH m AS (
    SELECT ms.id,
           ms.created_at,
           ms.type,
           ms.quantite,
           ms.stock_avant,
           ms.stock_apres,
           (ms.stock_apres - ms.stock_avant) AS delta,
           LAG(ms.stock_apres) OVER (ORDER BY ms.created_at ASC, ms.id ASC) AS prev_stock_apres
    FROM public.mouvements_stock ms
    WHERE ms.tenant_id = v_tenant
      AND ms.produit_id = p_produit_id
      AND ms.created_at >= v_start_ts
      AND ms.created_at < v_end_ts
  )
  SELECT
    COALESCE(SUM(CASE WHEN upper(type) = 'VENTE' THEN ABS(delta) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN upper(type) IN ('REAPPRO', 'AJOUT', 'ENTREE') THEN GREATEST(0, delta) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN upper(type) LIKE 'ANNULATION%' THEN GREATEST(0, delta) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN upper(type) NOT IN ('VENTE', 'REAPPRO', 'AJOUT', 'ENTREE') AND upper(type) NOT LIKE 'ANNULATION%' THEN delta ELSE 0 END), 0),
    COALESCE(COUNT(*) FILTER (WHERE prev_stock_apres IS NOT NULL AND stock_avant <> prev_stock_apres), 0)
  INTO v_ventes_qte, v_reappro_qte, v_annulations_qte, v_ajustements_net, v_anomalies
  FROM m;

  -- Chiffre d'affaires réel des ventes valides sur la période pour ce produit
  SELECT COALESCE(SUM(hv.total), 0) INTO v_ventes_ca
  FROM public.historique_ventes hv
  WHERE hv.tenant_id = v_tenant
    AND hv.produit_id = p_produit_id
    AND hv.date BETWEEN v_debut AND v_fin
    AND hv.statut = 'VALIDE';

  -- Chronologie détaillée avec détection de rupture de séquence et info ticket/lots
  IF v_has_ticket_lots THEN
    EXECUTE $sql$
      WITH m AS (
        SELECT ms.id,
               ms.created_at,
               ms.date AS date_texte,
               ms.assistant_id,
               COALESCE(NULLIF(ms.assistant, ''), 'Système') AS assistant,
               ms.type,
               ms.quantite,
               ms.stock_avant,
               ms.stock_apres,
               (ms.stock_apres - ms.stock_avant) AS delta,
               ms.observation,
               ms.ticket,
               LAG(ms.stock_apres) OVER (ORDER BY ms.created_at ASC, ms.id ASC) AS prev_stock_apres,
               (
                 SELECT string_agg(tll.numero_lot || ' (' || tll.quantite || ' u)', ', ' ORDER BY tll.id)
                 FROM public.ticket_lignes tl
                 JOIN public.ticket_lignes_lots tll ON tll.ticket_ligne_id = tl.id
                 WHERE tl.tenant_id = ms.tenant_id
                   AND tl.ticket_id = ms.ticket
                   AND tl.produit_id = ms.produit_id
               ) AS lots_detail,
               (
                 SELECT COALESCE(t.statut, '')
                 FROM public.tickets t
                 WHERE t.tenant_id = ms.tenant_id AND t.id = ms.ticket
                 LIMIT 1
               ) AS ticket_statut
        FROM public.mouvements_stock ms
        WHERE ms.tenant_id = $1
          AND ms.produit_id = $2
          AND ms.created_at >= $3
          AND ms.created_at < $4
      )
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', id,
        'created_at', created_at,
        'date_texte', date_texte,
        'assistant_id', assistant_id,
        'assistant', assistant,
        'type', type,
        'quantite', quantite,
        'stock_avant', stock_avant,
        'stock_apres', stock_apres,
        'delta', delta,
        'observation', observation,
        'ticket', ticket,
        'ticket_statut', ticket_statut,
        'lots_detail', lots_detail,
        'rupture_chaine', (prev_stock_apres IS NOT NULL AND stock_avant <> prev_stock_apres),
        'ecart_chaine', CASE WHEN prev_stock_apres IS NOT NULL THEN stock_avant - prev_stock_apres ELSE 0 END
      ) ORDER BY created_at DESC, id DESC), '[]'::jsonb)
      FROM m
    $sql$ INTO v_movements USING v_tenant, p_produit_id, v_start_ts, v_end_ts;
  ELSE
    WITH m AS (
      SELECT ms.id,
             ms.created_at,
             ms.date AS date_texte,
             ms.assistant_id,
             COALESCE(NULLIF(ms.assistant, ''), 'Système') AS assistant,
             ms.type,
             ms.quantite,
             ms.stock_avant,
             ms.stock_apres,
             (ms.stock_apres - ms.stock_avant) AS delta,
             ms.observation,
             ms.ticket,
             LAG(ms.stock_apres) OVER (ORDER BY ms.created_at ASC, ms.id ASC) AS prev_stock_apres,
             (
               SELECT COALESCE(t.statut, '')
               FROM public.tickets t
               WHERE t.tenant_id = ms.tenant_id AND t.id = ms.ticket
               LIMIT 1
             ) AS ticket_statut
      FROM public.mouvements_stock ms
      WHERE ms.tenant_id = v_tenant
        AND ms.produit_id = p_produit_id
        AND ms.created_at >= v_start_ts
        AND ms.created_at < v_end_ts
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id,
      'created_at', created_at,
      'date_texte', date_texte,
      'assistant_id', assistant_id,
      'assistant', assistant,
      'type', type,
      'quantite', quantite,
      'stock_avant', stock_avant,
      'stock_apres', stock_apres,
      'delta', delta,
      'observation', observation,
      'ticket', ticket,
      'ticket_statut', ticket_statut,
      'lots_detail', NULL,
      'rupture_chaine', (prev_stock_apres IS NOT NULL AND stock_avant <> prev_stock_apres),
      'ecart_chaine', CASE WHEN prev_stock_apres IS NOT NULL THEN stock_avant - prev_stock_apres ELSE 0 END
    ) ORDER BY created_at DESC, id DESC), '[]'::jsonb)
    INTO v_movements
    FROM m;
  END IF;

  -- Lots actifs du produit (si module multi-lots installé)
  IF v_has_lots THEN
    EXECUTE $sql$
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', pl.id,
        'numero_lot', pl.numero_lot,
        'date_peremption', pl.date_peremption,
        'quantite_restante', pl.quantite_restante,
        'quantite_initiale', pl.quantite_initiale,
        'prix_achat_lot', pl.prix_achat_lot
      ) ORDER BY pl.date_peremption ASC NULLS LAST, pl.created_at ASC, pl.id ASC), '[]'::jsonb)
      FROM public.produits_lots pl
      WHERE pl.tenant_id = $1 AND pl.produit_id = $2 AND pl.quantite_restante > 0
    $sql$ INTO v_lots USING v_tenant, p_produit_id;
  END IF;

  RETURN jsonb_build_object(
    'produit', jsonb_build_object(
      'id', v_prod.id,
      'nom', v_prod.nom,
      'categorie', v_prod.categorie,
      'stock_actuel', COALESCE(v_prod.stock, 0),
      'pua', COALESCE(v_prod.pua, 0),
      'pvu', COALESCE(v_prod.pvu, 0),
      'peremption', v_prod.peremption
    ),
    'periode', jsonb_build_object('debut', v_debut, 'fin', v_fin),
    'bilan', jsonb_build_object(
      'stock_debut', v_stock_debut,
      'entrees_reappro', v_reappro_qte,
      'ventes_qte', v_ventes_qte,
      'ventes_ca', v_ventes_ca,
      'annulations_qte', v_annulations_qte,
      'ajustements_net', v_ajustements_net,
      'stock_fin', v_stock_fin,
      'stock_theorique_calcule', v_stock_debut + v_reappro_qte - v_ventes_qte + v_annulations_qte + v_ajustements_net,
      'anomalies_chaine', v_anomalies,
      'nb_mouvements', COALESCE(jsonb_array_length(v_movements), 0)
    ),
    'lots_actifs', v_lots,
    'movements', v_movements
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_product_traceability(bigint, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product_traceability(bigint, date, date) TO anon, authenticated;

COMMIT;
