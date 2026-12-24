/**
 * orderNumberSearch.ts: finds an order by the number people see ("#1001") on Haravan and Sapo.
 *
 * Their API only opens an order by its internal id and has no filter for the number, but the order list is newest first and
 * the number grows by one with every order. So the page is worked out from the numbers on the page just read instead of
 * reading the whole list: an order from two years ago takes 2-3 calls. Pure: the caller brings the page reader.
 */

const PAGES_MAX = 6;

/** "#DH-1001 " -> "dh-1001": how two order numbers are compared. */
export function orderCodeKey(value: unknown): string {
  return String(value ?? '').trim().replace(/^#+/, '').trim().toLowerCase();
}

/** The number inside a code with a prefix or suffix ("DH1001-HN" -> 1001): its longest run of digits. */
function numberIn(code: string): number {
  const runs: string[] = code.match(/\d+/g) || [];
  const longest = runs.reduce((best, run) => (run.length > best.length ? run : best), '');
  return longest ? Number(longest) : NaN;
}

export interface OrderNumberSearch<T> {
  /** What the person typed, with or without "#". */
  wanted: string;
  pageSize: number;
  /** One page of the shop's orders, newest first; page 1 is the newest. */
  fetchPage: (page: number) => Promise<T[]>;
  /** The numbers an order is known by (name, order_number). */
  codesOf: (order: T) => unknown[];
  /** Pages read at most (default 6). */
  pagesMax?: number;
}

export async function findOrderByNumber<T>(search: OrderNumberSearch<T>): Promise<T | null> {
  const wanted = orderCodeKey(search.wanted);
  if (!wanted) return null;
  const wantedNumber = numberIn(wanted);
  const read = new Set<number>();
  let page = 1;
  /** Last page known to hold orders: a guess past the end of the list comes back between the two. */
  let lastFilled = 0;

  for (let i = 0; i < (search.pagesMax ?? PAGES_MAX); i++) {
    if (page < 1 || read.has(page)) return null;
    read.add(page);
    const rows = await search.fetchPage(page);
    const hit = rows.find((order) => search.codesOf(order).some((code) => orderCodeKey(code) === wanted));
    if (hit) return hit;

    if (rows.length === 0) {
      if (page === 1 || page - lastFilled <= 1) return null;
      page = Math.floor((page + lastFilled) / 2);
      continue;
    }
    lastFilled = Math.max(lastFilled, page);
    const numbers = rows.map((order) => numberIn(orderCodeKey(search.codesOf(order).find((code) => orderCodeKey(code)))))
      .filter((n) => Number.isFinite(n));
    if (!Number.isFinite(wantedNumber) || numbers.length === 0) {
      // Codes without a number: nothing to work the page out from, read on
      if (rows.length < search.pageSize) return null;
      page += 1;
      continue;
    }
    const newest = Math.max(...numbers);
    const oldest = Math.min(...numbers);
    if (wantedNumber > newest) page -= Math.ceil((wantedNumber - newest) / search.pageSize);
    else if (wantedNumber < oldest) {
      if (rows.length < search.pageSize) return null;
      page += Math.ceil((oldest - wantedNumber) / search.pageSize);
    } else {
      // Between the numbers of this page but not on it: that order was deleted
      return null;
    }
  }
  return null;
}
