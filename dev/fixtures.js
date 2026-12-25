'use strict';
// The tables from the README.
const TABLES = {
  AssetPeople: {
    person_id: { unique: true, max: 30 }, person_name: { max: 100 }, person_role: { max: 10 }, key_hash: { unique: true, max: 64 }, person_state: { max: 10 },
  },
  AssetEvents: {
    event_key: { unique: true, max: 60 }, asset_id: { max: 40 }, event_no: { int: true }, row_token: { max: 36 }, row_state: { max: 10 }, event_kind: { max: 10 },
    asset_status: { max: 10 }, asset_name: { max: 100 }, asset_type: { max: 40 }, serial_text: { max: 100 }, details_no: { int: true }, holder_id: { max: 30 },
    loan_no: { int: true }, out_ms: { int: true }, due_on: { max: 10 }, note_text: { max: 10000 }, actor_id: { max: 30 }, client_key: { max: 36 }, created_ms: { int: true },
  },
};

module.exports = { TABLES };
