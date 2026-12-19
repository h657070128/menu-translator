"use strict";
const C = require("./v15-contract");

const slots = [
  { id: "active_call_id", until: "call_lease_expires_at", live: "lease_live" },
  { id: "parallel_call_id", until: "parallel_call_lease_expires_at", live: "parallel_lease_live" }
];
const slotFor = (account, callID) => slots.find(slot => account[slot.id] === callID);
const liveLeaseForCall = (account, callID) => Boolean(Number(account[slotFor(account, callID)?.live]));
const occupied = account => slots.map(slot => account[slot.id]).filter(Boolean);

async function releaseSlot(db, account, callID) {
  const slot = slotFor(account, callID);
  if (!slot) return;
  await db.query(`UPDATE menu_account_settings SET ${slot.id}=NULL,${slot.until}=NULL
    WHERE member_id=? AND ${slot.id}=?`, [account.member_id, callID]);
  account[slot.id] = null;
  account[slot.live] = false;
}

async function expire(db, account) {
  for (const callID of occupied(account)) {
    if (liveLeaseForCall(account, callID)) continue;
    // Expiry is evidence about the lease. Supplier terminal facts can arrive later.
    await db.query(`UPDATE menu_recognition_calls
      SET dispatch_state='dispatch_unknown',transport_outcome='unknown',safe_error_code='LEASE_EXPIRED'
      WHERE id=? AND dispatch_state<>'ended'`, [callID]);
    await releaseSlot(db, account, callID);
  }
}

async function reserveSlot(db, account, callID, dispatch) {
  const slot = slotFor(account, callID) ?? slots.find(slot => !account[slot.id]);
  if (!slot) C.fail("CALL_IN_PROGRESS", 409);
  // Check the shared dispatch window at the database clock in the same write.
  const expired = "dispatch_window_started_at IS NULL OR dispatch_window_started_at<=DATE_SUB(NOW(3),INTERVAL 60 SECOND)";
  const budget = dispatch ? `,
    dispatch_window_count=IF(${expired},1,dispatch_window_count+1),
    dispatch_window_started_at=IF(${expired},NOW(3),dispatch_window_started_at)` : "";
  const [updated] = await db.query(`UPDATE menu_account_settings SET ${slot.id}=?,
    ${slot.until}=DATE_ADD(NOW(3),INTERVAL 540 SECOND)${budget}
    WHERE member_id=? AND (${slot.id} IS NULL OR ${slot.id}=?)${dispatch ? ` AND (${expired} OR dispatch_window_count<30)` : ""}`,
    [callID, account.member_id, callID]);
  if (updated.affectedRows !== 1) C.fail(dispatch ? "DISPATCH_RATE_LIMIT" : "CALL_IN_PROGRESS", dispatch ? 429 : 409);
  account[slot.id] = callID;
  account[slot.live] = true;
}

module.exports = { liveLeaseForCall, occupied, expire, releaseSlot, reserveSlot };
