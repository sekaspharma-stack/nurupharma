-- PharmaSys: heure du serveur calée sur Lubumbashi (Africa/Lubumbashi, UTC+2, sans heure d'été).
--
-- Avant : les mouvements de stock étaient horodatés avec to_char(now(), ...) en UTC (Supabase),
-- soit 2 h de moins que l'heure réelle de Lubumbashi, et les dates par défaut (current_date)
-- changeaient de jour à 02h00 au lieu de minuit.
-- Les colonnes timestamptz (created_at, date_controle...) restent correctes : seul l'affichage
-- et les textes formatés côté serveur changent. Les anciens textes déjà enregistrés ne sont pas modifiés.
--
-- Script rejouable sans risque. À rejouer si de nouvelles fonctions SQL sont créées plus tard.

DO $$
DECLARE
  r record;
  v_role text;
BEGIN
  -- 1) Base de données (nouvelles connexions)
  BEGIN
    EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'Africa/Lubumbashi');
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'ALTER DATABASE ignoré : %', SQLERRM;
  END;

  -- 2) Rôles utilisés par l'API (le réglage de base ne suffit pas toujours pour ces rôles)
  FOREACH v_role IN ARRAY ARRAY['authenticator','anon','authenticated','service_role'] LOOP
    BEGIN
      EXECUTE format('ALTER ROLE %I SET timezone TO %L', v_role, 'Africa/Lubumbashi');
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'ALTER ROLE % ignoré : %', v_role, SQLERRM;
    END;
  END LOOP;

  -- 3) Chaque fonction du schéma public (ventes, annulations, contrôles, rapports...)
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    BEGIN
      EXECUTE format('ALTER FUNCTION %s SET timezone TO %L', r.sig, 'Africa/Lubumbashi');
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Fonction % ignorée : %', r.sig, SQLERRM;
    END;
  END LOOP;
END $$;
