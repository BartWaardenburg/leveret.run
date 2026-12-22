/**
 * The values that `toValue` gives for the items, in the order of the items.
 * An item for which it gives `undefined` adds no value.
 */
export const collect = <Item, Value>(
  items: Iterable<Item>,
  toValue: (item: Item, index: number) => Value | undefined,
): Array<Value> => {
  const values: Array<Value> = [];
  let index = 0;
  for (const item of items) {
    const value = toValue(item, index);
    if (value !== undefined) {
      values.push(value);
    }
    index += 1;
  }
  return values;
};
