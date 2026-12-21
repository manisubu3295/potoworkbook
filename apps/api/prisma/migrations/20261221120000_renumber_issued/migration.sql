-- Issued numbers stay permanent, with one exception: inside a transaction that has said so with
-- set_config('pow.renumber', 'on', true), a row's number and place in the count may change. The app does this
-- only when a back-dated order is approved (later numbers move up one) or an Admin types a number on an order.
-- Deleting stays blocked.
CREATE OR REPLACE FUNCTION issued_number_block_changes() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."number" = OLD."number" AND NEW."seq" = OLD."seq" THEN
    RETURN NEW; -- allow linking orderId/estimateId
  END IF;
  IF TG_OP = 'UPDATE' AND current_setting('pow.renumber', true) = 'on' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'IssuedNumber rows cannot be changed or deleted (% blocked)', TG_OP;
END;
$$ LANGUAGE plpgsql;
