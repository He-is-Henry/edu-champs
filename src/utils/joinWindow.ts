/** Students can only get a session's meeting link from 10 minutes before it starts until 20 minutes after. */
export const JOIN_OPENS_BEFORE_MIN = 10;
export const JOIN_CLOSES_AFTER_MIN = 20;

const MIN = 60_000;

export function joinWindow(startsAt: Date, now = new Date()) {
  const opensAt = new Date(startsAt.getTime() - JOIN_OPENS_BEFORE_MIN * MIN);
  const closesAt = new Date(startsAt.getTime() + JOIN_CLOSES_AFTER_MIN * MIN);
  return { opensAt, closesAt, isOpen: now >= opensAt && now <= closesAt };
}
