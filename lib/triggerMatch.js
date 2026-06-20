'use strict';

/**
 * Decides whether a fired `prayer_before_after` trigger (carrying `state` = the
 * exact Flow-instance args the scheduler scheduled it for) should run a given
 * Flow card instance (`args`). Without this, a card with no run listener fires
 * ALL listening Flows on every trigger — e.g. a "10 min before Fajr" Flow would
 * also run when the "5 min after Isha" timer fires.
 */
function triggerMatches(args, state) {
  if (!args || !state) return false;
  return args.afterBefore === state.afterBefore
    && args.prayer === state.prayer
    && Number(args.number || 0) === Number(state.number || 0)
    && args.durationType === state.durationType;
}

module.exports = triggerMatches;
