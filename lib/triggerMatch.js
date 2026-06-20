'use strict';

function triggerMatches(args, state) {
  if (!args || !state) return false;
  if (state.cardId === 'prayer_at') {
    return args.prayer === state.prayer;
  }
  return args.afterBefore === state.afterBefore
    && args.prayer === state.prayer
    && Number(args.number || 0) === Number(state.number || 0)
    && args.durationType === state.durationType;
}

module.exports = triggerMatches;
