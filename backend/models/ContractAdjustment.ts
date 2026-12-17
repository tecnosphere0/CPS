import { createModel } from "../lib/model.js";

/**
 * ContractAdjustment — Module 04, CON 06 (mid-contract changes).
 * Runtime store: `app_records` with model = "ContractAdjustment" (JSON layer, as M03 children).
 * A Prisma `contract_adjustments` table defines the relation for parity.
 *
 * Shape authorised by A-pt7 [CON 06 / §10 pt7]:
 *   { type, basis, amount, startDate, endDate, reason, approvedBy, adjustedSpend }
 * ASSUMPTION — pending Sir/CPS confirmation (A-pt7 adjustment shape).
 *
 * `amount` is interpreted by `basis`: basis="value" → integer PENCE (A-money); basis="hours" →
 * a number of hours. `adjustedSpendPence` is always integer pence (the resulting spend delta).
 */

const ContractAdjustment = createModel({
  modelName: "ContractAdjustment",
  refs: {
    contract:   { model: "Contract" },
    approvedBy: { model: "User" },     // director approves escalations (§10 pt13)
    createdBy:  { model: "User" },
  },
  defaults: {
    contract:           null,          // Contract ref

    type:               "increase",    // increase | decrease (CONTRACT_ADJUSTMENT_TYPES)
    basis:              "value",       // hours | value (CONTRACT_ADJUSTMENT_BASES)
    amount:             0,             // pence when basis="value"; hours when basis="hours"
    adjustedSpendPence: 0,             // resulting spend change, integer pence (A-money)

    startDate:          null,          // ISO date the adjustment takes effect
    endDate:            null,          // ISO date it ends (or null = open-ended)
    reason:             "",
    approvedBy:         null,          // User ref (approver)

    createdBy:          null,
  },
});

export default ContractAdjustment;
