// Make owner (Todd, 2026-12-02; the website's Designate owner): a ⋮ on each other member's row, shown only to the
// current owner, whose menu has "Make owner"; then a confirm naming them; then [onConfirm] (services/groupOwner.ts
// makeOwner). Used in the action slot of MemberTable on Family, a Friend Group and a Cooking Class.
import { OwnerTransfer, type OwnedGroupKind } from '@coquina/core';
import { Alert, Pressable } from 'react-native';
import { Icon } from './icons';
import { useTheme } from './theme';

/** The ⋮ button's slot in a member row (add it to MemberTable's actionsWidth). */
export const MAKE_OWNER_MENU_WIDTH = 28;

export function MakeOwnerMenu({ kind, name, onConfirm, disabled = false }: {
  kind: OwnedGroupKind;
  /** The member's name as shown. */
  name: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const t = useTheme();
  const confirm = (): void =>
    Alert.alert(OwnerTransfer.confirmTitle(name), OwnerTransfer.confirmBody(kind), [
      { text: 'Cancel', style: 'cancel' },
      { text: OwnerTransfer.confirmButton(name), onPress: onConfirm },
    ]);
  return (
    <Pressable
      onPress={() => Alert.alert(name, undefined, [{ text: 'Make owner', onPress: confirm }, { text: 'Cancel', style: 'cancel' }])}
      accessibilityRole="button"
      accessibilityLabel={`More for ${name}`}
      accessibilityHint="Make them the owner"
      hitSlop={8}
      disabled={disabled}
      style={{ width: MAKE_OWNER_MENU_WIDTH, alignItems: 'center' }}
    >
      <Icon name="more_vert_rounded" size={22} color={t.onSurfaceVariant} />
    </Pressable>
  );
}
