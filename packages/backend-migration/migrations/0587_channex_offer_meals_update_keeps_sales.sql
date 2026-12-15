-- VAY-2675 (decision 300): a rate whose meals changed is changed in place on Channex, on the same rate
-- and so the same OTA mapping, as a new version of its target. Only that move keeps sales as they were:
-- the rate's nights were all closed before the change, and the sync opens each night again in the same
-- entry as its new price. A rate whose sales were closed stays closed. Every other move of the active
-- version still closes sales (0521), so a new rate plan never opens without a new audited open-sales
-- command.
SET LOCAL lock_timeout = '5s';

-- Exact: the same Channex rate, connection binding, property and room; a version made for exactly this
-- move and marked as a meals update; and a setting that differs from the old one in its meals only.
CREATE OR REPLACE FUNCTION pms.close_channex_offer_sales_on_version_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active_version IS DISTINCT FROM OLD.active_version AND NEW.sales_state <> 'closed'
    AND NOT EXISTS (
      SELECT 1 FROM pms.channex_offer_target_versions previous
      JOIN pms.channex_offer_target_versions next
        ON next.target_id = previous.target_id AND next.version = NEW.active_version
      JOIN pms.channex_offer_target_intents intent
        ON intent.id = next.intent_id AND intent.status = 'sealed'
      WHERE previous.target_id = NEW.id AND previous.version = OLD.active_version
        AND next.binding_generation = previous.binding_generation
        AND next.external_property_id = previous.external_property_id
        AND next.external_room_type_id = previous.external_room_type_id
        AND next.external_rate_plan_id = previous.external_rate_plan_id
        AND (next.configuration - 'meal_type') = (previous.configuration - 'meal_type')
        AND next.configuration->'meal_type' IS DISTINCT FROM previous.configuration->'meal_type'
        AND intent.proposal->>'kind' = 'meals_update'
        AND intent.proposal->>'expectedActiveVersion' = OLD.active_version::text) THEN
    NEW.sales_state := 'closed';
    NEW.sales_state_changed_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;
