// A long screen of rows (the grocery list, the pantry) drawn as a FlatList instead of a ScrollView: only the rows near
// the screen are built, so a list of a couple of hundred items opens and scrolls without stalling an older phone, which
// had to lay out every row at once. Todd OK'd it (2026-12-01, "your recommendations").
//
// The screens keep building their content as plain elements; RowList flattens fragments and arrays into one row each,
// so an aisle heading and each of its items scroll in and out separately. Wrappers to flatten must be fragments (a View
// around a group stays one row).
import { Children, cloneElement, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import { FlatList, type StyleProp, type ViewStyle } from 'react-native';

/** Every element in node, fragments and arrays opened up, each with a key unique across the whole list. */
export function flatRows(node: ReactNode, prefix = '', out: ReactElement[] = []): ReactElement[] {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue;
    const key = `${prefix}${String(child.key)}`;
    if (child.type === Fragment) flatRows((child.props as { children?: ReactNode }).children, `${key}/`, out);
    else out.push(cloneElement(child, { key }));
  }
  return out;
}

const keyOf = (row: ReactElement): string => String(row.key);
const draw = ({ item }: { item: ReactElement }): ReactElement => item;

export function RowList({ children, contentContainerStyle }: { children: ReactNode; contentContainerStyle?: StyleProp<ViewStyle> }) {
  return (
    <FlatList
      data={flatRows(children)}
      keyExtractor={keyOf}
      renderItem={draw}
      style={{ flex: 1 }}
      contentContainerStyle={contentContainerStyle}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={16}
      maxToRenderPerBatch={12}
      windowSize={9}
    />
  );
}
