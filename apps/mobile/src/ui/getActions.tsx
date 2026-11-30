// Todd (2026-11-30): "add the buy more credits to Clean Up (to all the advanced features pages)". One link, the same on
// every advanced features page, that opens the existing Your actions screen (PacksScreen) where packs are bought. No
// purchase logic of its own. App.tsx registers how to open that screen and how to read the quota; until it does (and
// for signed-out people, family accounts that never need packs, or a server that can't say) the link is not shown.
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { usesLeft, type AiQuota } from '@coquina/core';
import { Button } from './components';
import { Text } from './typography';
import { space, useTheme } from './theme';

interface PacksLink {
  readonly open: () => void;
  readonly quota: () => Promise<AiQuota | null>;
}
let link: PacksLink | null = null;
/** App.tsx: how to open Your actions, and where the quota comes from. */
export const setPacksLink = (l: PacksLink | null): void => {
  link = l;
};

/** Family accounts (the allowlist) are never asked to buy packs, so they never see the link. */
const buys = (q: AiQuota | null): boolean => q !== null && q.plusSource !== 'FAMILY';

/**
 * "Get more advanced feature actions". Pass the quota a screen already has; leave it out and the link reads it once.
 * When none are left it is a button, otherwise a quiet link.
 */
export function GetActionsButton({ quota }: { quota?: AiQuota | null }) {
  const t = useTheme();
  const [read, setRead] = useState<AiQuota | null>(null);
  const given = quota !== undefined;
  useEffect(() => {
    if (given || link === null) return;
    let live = true;
    link
      .quota()
      .then((q) => live && setRead(q))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [given]);
  const q = given ? quota : read;
  if (link === null || !buys(q)) return null;
  const open = link.open;
  if (usesLeft(q!) <= 0) return <Button label="Get more advanced feature actions" onPress={open} />;
  return (
    <View style={{ paddingVertical: space.xs }}>
      <Pressable onPress={open} accessibilityRole="button" hitSlop={8}>
        <Text style={{ color: t.primary, fontWeight: '600' }}>Get more advanced feature actions</Text>
      </Pressable>
    </View>
  );
}
