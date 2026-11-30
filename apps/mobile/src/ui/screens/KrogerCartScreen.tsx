// Send a Kroger store's list to the person's Kroger cart (Flutter features/grocery/kroger_cart_screen.dart, app 1.0.46),
// over core KrogerCartController: every item gets a best-guess product; take any out, or tap it to search Kroger and
// pick another; then send. "Connect Kroger" signs the person in (browser, then back here), and the store row picks the
// Kroger whose prices and aisles the guesses show (saved on the server, so every device has it).
import {
  KrogerCartController,
  KrogerCartWords,
  KrogerLocations,
  type GroceryItem,
  type KrogerApi,
  type KrogerLocation,
  type KrogerProduct,
} from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, ToastAndroid, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { BackBar, Button } from '../components';
import { useStateFlow } from '../hooks';
import { navBarInset, radius, space, useTheme } from '../theme';
import { Icon } from '../icons';

const toast = (m: string): void => (Platform.OS === 'android' ? ToastAndroid.show(m, ToastAndroid.SHORT) : Alert.alert(m));

export function KrogerCartScreen({ api, items, onBack, onSent }: { api: KrogerApi; items: readonly GroceryItem[]; onBack: () => void; onSent: (sent: readonly GroceryItem[]) => void }) {
  const t = useTheme();
  const vm = useMemo(() => new KrogerCartController(api, items), [api, items]);
  useEffect(() => {
    void vm.start();
    return () => vm.dispose();
  }, [vm]);
  const s = useStateFlow(vm.state);
  const status = useStateFlow(api.state);
  const [searchFor, setSearchFor] = useState<GroceryItem | null>(null);
  const [pickingStore, setPickingStore] = useState(false);
  const ready = s.lines.filter((l) => !l.removed && l.product !== null).length;

  const send = async (): Promise<void> => {
    const sent = await vm.send();
    if (sent === null) return;
    onSent(sent);
    toast(KrogerCartWords.sent(sent.length));
    onBack();
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="Kroger cart" onBack={onBack} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xl, gap: space.sm }}>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13, paddingTop: space.sm }}>{KrogerCartWords.intro}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <Icon name="storefront_rounded" size={22} color={t.onSurfaceVariant} />
          <Text style={{ flex: 1, color: t.onSurface }}>{status.store === null ? KrogerCartWords.pickStore : KrogerLocations.line(status.store)}</Text>
          <Pressable onPress={() => setPickingStore(true)} accessibilityRole="button" style={{ padding: space.sm }}>
            <Text style={{ color: t.primary, fontWeight: '600' }}>{status.store === null ? 'Pick store' : 'Change'}</Text>
          </Pressable>
        </View>
        {(!status.connected || s.needsSignIn) && (
          <Button
            label={s.connecting ? 'Waiting for Kroger…' : 'Connect Kroger'}
            kind="outlined"
            onPress={() => {
              if (!s.connecting) void vm.connect().then((ok) => ok && toast(KrogerCartWords.connected));
            }}
          />
        )}
        {s.problem !== null && (
          <View style={[styles.note, { backgroundColor: t.tertiaryContainer }]}>
            <Text style={{ color: t.onSurface }}>{s.problem}</Text>
          </View>
        )}
        {s.lines.map((l) => (
          <Pressable key={`kroger-${l.item.id}`} onPress={() => !l.searching && setSearchFor(l.item)} disabled={l.searching} accessibilityRole="button" style={styles.line}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: l.removed ? t.onSurfaceVariant : t.onSurface, fontSize: 16, textDecorationLine: l.removed ? 'line-through' : 'none' }}>{l.item.name}</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{KrogerCartWords.sub(l)}</Text>
            </View>
            <Pressable onPress={() => vm.toggle(l.item.id)} accessibilityRole="button" accessibilityLabel={l.removed ? `Put ${l.item.name} back` : `Take ${l.item.name} out`} style={{ padding: space.sm }}>
              <Icon name={l.removed ? 'undo_rounded' : 'close_rounded'} size={24} color={t.onSurfaceVariant} />
            </Pressable>
          </Pressable>
        ))}
      </ScrollView>
      <View style={{ padding: space.lg }}>
        <Button label={s.sending ? 'Sending…' : KrogerCartWords.send(ready)} onPress={() => ready > 0 && !s.sending && void send()} />
      </View>
      {searchFor !== null && (
        <SearchSheet
          api={api}
          start={vm.searchTermOf(searchFor)}
          onClose={() => setSearchFor(null)}
          onPick={(p) => {
            vm.pick(searchFor.id, p);
            setSearchFor(null);
          }}
        />
      )}
      {pickingStore && (
        <StoreSheet
          api={api}
          onClose={() => setPickingStore(false)}
          onPick={(l) => {
            setPickingStore(false);
            void vm.chooseStore(l);
          }}
        />
      )}
    </View>
  );
}

function Sheet({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const t = useTheme();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' }}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close" />
        <View style={{ height: '70%', backgroundColor: t.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: space.md, paddingBottom: navBarInset }}>{children}</View>
      </View>
    </Modal>
  );
}

function SearchSheet({ api, start, onPick, onClose }: { api: KrogerApi; start: string; onPick: (p: KrogerProduct) => void; onClose: () => void }) {
  const t = useTheme();
  const [q, setQ] = useState(start);
  const [found, setFound] = useState<KrogerProduct[]>([]);
  const [busy, setBusy] = useState(false);
  const search = async (term: string): Promise<void> => {
    setBusy(true);
    let f: KrogerProduct[];
    try {
      f = await api.search(term);
    } catch {
      f = [];
    }
    setFound(f);
    setBusy(false);
  };
  useEffect(() => {
    void search(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Sheet onClose={onClose}>
      <TextInput
        value={q}
        onChangeText={setQ}
        onSubmitEditing={() => void search(q)}
        returnKeyType="search"
        placeholder="Search Kroger"
        placeholderTextColor={t.onSurfaceVariant}
        style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface, marginHorizontal: space.lg }]}
      />
      {busy ? (
        <ActivityIndicator style={{ marginTop: space.xl }} />
      ) : found.length === 0 ? (
        <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', marginTop: space.xl }}>Nothing found.</Text>
      ) : (
        <ScrollView>
          {found.map((p) => (
            <Pressable key={p.productId} onPress={() => onPick(p)} accessibilityRole="button" style={{ paddingHorizontal: space.lg, paddingVertical: space.md }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>{p.description}</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{KrogerCartWords.result(p)}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </Sheet>
  );
}

function StoreSheet({ api, onPick, onClose }: { api: KrogerApi; onPick: (l: KrogerLocation) => void; onClose: () => void }) {
  const t = useTheme();
  const [zip, setZip] = useState('');
  const [found, setFound] = useState<KrogerLocation[] | null>(null);
  const [busy, setBusy] = useState(false);
  const search = async (): Promise<void> => {
    const z = zip.trim();
    if (!/^\d{5}$/.test(z)) {
      setFound([]);
      return;
    }
    setBusy(true);
    let f: KrogerLocation[];
    try {
      f = await api.locationsNear(z);
    } catch {
      f = [];
    }
    setFound(f);
    setBusy(false);
  };
  return (
    <Sheet onClose={onClose}>
      <TextInput
        value={zip}
        onChangeText={setZip}
        onSubmitEditing={() => void search()}
        autoFocus
        keyboardType="number-pad"
        returnKeyType="search"
        placeholder="ZIP code"
        placeholderTextColor={t.onSurfaceVariant}
        style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface, marginHorizontal: space.lg }]}
      />
      {busy ? (
        <ActivityIndicator style={{ marginTop: space.xl }} />
      ) : found === null || found.length === 0 ? (
        <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', marginTop: space.xl }}>{found === null ? KrogerCartWords.zipHint : KrogerCartWords.noStores}</Text>
      ) : (
        <ScrollView>
          {found.map((l) => (
            <Pressable key={l.locationId} onPress={() => onPick(l)} accessibilityRole="button" style={{ paddingHorizontal: space.lg, paddingVertical: space.md }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>{l.name}</Text>
              {l.address !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{l.address}</Text>}
            </Pressable>
          ))}
        </ScrollView>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  line: { flexDirection: 'row', alignItems: 'center', minHeight: 64 },
  note: { borderRadius: radius.md, padding: space.md },
  input: { borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
});
