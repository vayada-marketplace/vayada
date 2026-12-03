-- VAY-2627: a booking engine booking lists its holds in inventoryReservation.receipts and has no
-- inventoryReservation.receiptId or quote session. 0157 finds a hold's canceled, declined or expired
-- booking only by those two keys, so a handed-off hold of such a booking stayed active and kept blocking
-- its room type (delete, close, remove a room). Same view as 0157, plus the booking's hold list.
-- The calendar, reconciler and room checks read this view: wait at most 5 s for them, never queue them.
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE VIEW pms.active_inventory_reservation_receipts AS
SELECT receipt.* FROM pms.inventory_reservation_receipts receipt
JOIN pms.inventory_reservation_statuses status USING (receipt_id)
WHERE status.lifecycle_state <> 'handed_off' OR (
  NOT EXISTS (SELECT 1 FROM pms.inventory_reservation_successors successor
    WHERE successor.predecessor_receipt_id=receipt.receipt_id)
  AND NOT EXISTS (SELECT 1 FROM booking.guest_bookings booking
    WHERE booking.property_id=receipt.property_id AND booking.lifecycle_status IN ('canceled','declined','expired')
      AND (booking.booking_metadata#>>'{inventoryReservation,receiptId}'=receipt.receipt_id::text
        OR (booking.booking_metadata#>>'{inventoryReservation,receiptId}' IS NULL
          AND COALESCE(booking.booking_metadata#>>'{inventoryReservation,quoteSessionId}',booking.quote_session_id::text)=receipt.quote_session_id)
        OR booking.booking_metadata#>'{inventoryReservation,receipts}' @>
          jsonb_build_array(jsonb_build_object('receiptId',receipt.receipt_id::text))))
);
