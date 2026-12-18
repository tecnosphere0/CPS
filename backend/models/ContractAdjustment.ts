import { createModel } from "../lib/model.js";

/**
 * ContractAdjustment — Module 04, CON 06 (mid-contract changes).
 * Runtime store: `app_records` with model = "ContractAdjustment" (JSON layer, as M03 children).
 * A Prisma `contract_adjustments` table defines the relation for parity.
 *
 * Shape (CONFIRMED §10 pt7, 16 Dec):
 *   { type, startDate, endDate, hoursPerWeekChange | valueChangePence, adjustedSpendPence,
 *     reason, approvedBy, createdBy }
 * An adjustment records a change in HOURS PER WEEK or in VALUE (one or the other). Module 09
 * checks each invoice period against the adjustments active in that period — NOT here.
 *
 * Money is integer PENCE internally (valueChangePence, adjustedSpendPence); the API states the
 * unit and accepts pounds at the boundary (§10 Q2).
 */

const ContractAdjustment = createModel({
  modelName: "ContractAdjustment",
  refs: {
    contract:   { model: "Contract" },
    approvedBy: { model: "User" },     // director approves escalations (§10 pt13)
    createdBy:  { model: "User" },     // who recorded the adjustment (§10 pt7)
  },
  defaults: {
    contract:           null,          // Contract ref

    type:               "increase",    // increase | decrease (CONTRACT_ADJUSTMENT_TYPES)
    hoursPerWeekChange: null,          // change in hours per week (signed number) or null
    valueChangePence:   null,          // change in value, integer pence (signed) or null
    adjustedSpendPence: 0,             // resulting spend change, integer pence

    startDate:          null,          // ISO date the adjustment takes effect
    endDate:            null,          // ISO date it ends (or null = open-ended)
    reason:             "",
    approvedBy:         null,          // User ref (approver)

    createdBy:          null,          // User ref (recorder)
  },
});

export default ContractAdjustment;
