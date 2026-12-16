// Only one detail card is open at a time, and one click opens at most one of them.
let closeCurrent: (() => void) | null = null;
let lastClick: Event | null = null;
let lastRank = 0;

// When one click lands on several things, the highest rank wins, whichever handler runs first.
export const CARD_RANK = { gauge: 1, ship: 2, train: 2.5, plane: 3, flood: 4 };

// Call before opening a card. Closes the card already open; false means this click already opened a higher one.
export function claimCard(close: () => void, rank = 0, click?: Event): boolean {
  if (click) {
    if (click === lastClick && rank <= lastRank) return false;
    lastClick = click;
    lastRank = rank;
  }
  // The same card claiming again must not close itself.
  if (closeCurrent !== close) {
    const previous = closeCurrent;
    closeCurrent = close;
    previous?.();
  }
  return true;
}
