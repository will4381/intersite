// @ts-check
// Code rules for framework-specific mistakes: import each rule module here and list it.
import * as noCheckThenInsert from "./no-check-then-insert.mjs";
import * as noClientUserId from "./no-client-user-id.mjs";
import * as noFloatMoney from "./no-float-money.mjs";
import * as noFloatingWorkerPromise from "./no-floating-worker-promise.mjs";
import * as noIdentityServerFnValidator from "./no-identity-server-fn-validator.mjs";
import * as noIgnoredSupabaseError from "./no-ignored-supabase-error.mjs";
import * as noOuterClientInTransaction from "./no-outer-client-in-transaction.mjs";
import * as noQueryInLoop from "./no-query-in-loop.mjs";
import * as noSupabaseGetSessionOnServer from "./no-supabase-get-session-on-server.mjs";
import * as noUnguardedStatusWrite from "./no-unguarded-status-write.mjs";
import * as noUnsafeStripeAmount from "./no-unsafe-stripe-amount.mjs";
import * as noUnscopedWrite from "./no-unscoped-write.mjs";
import * as requireStripeIdempotencyKey from "./require-stripe-idempotency-key.mjs";

/** @type {{ id: string, pack: string, rule: unknown, bad: string[], good: string[], ext?: string }[]} */
export default [
  noCheckThenInsert,
  noClientUserId,
  noFloatMoney,
  noFloatingWorkerPromise,
  noIdentityServerFnValidator,
  noIgnoredSupabaseError,
  noOuterClientInTransaction,
  noQueryInLoop,
  noSupabaseGetSessionOnServer,
  noUnguardedStatusWrite,
  noUnsafeStripeAmount,
  noUnscopedWrite,
  requireStripeIdempotencyKey,
];
