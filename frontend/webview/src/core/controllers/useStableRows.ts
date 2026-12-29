import { useLayoutEffect, useRef } from "react";

export function useStableRows<T>(rows: T[], same: (a: T, b: T) => boolean = Object.is) {
  const last = useRef(rows);
  const previous = last.current;
  const stable =
    previous.length === rows.length && rows.every((row, index) => same(row, previous[index]))
      ? previous
      : rows;
  useLayoutEffect(() => {
    last.current = stable;
  }, [stable]);
  return stable;
}
