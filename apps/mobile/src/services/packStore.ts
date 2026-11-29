// The store the packs are bought through (Flutter services/billing/revenuecat_pack_store.dart: RevenueCat over Google
// Play Billing and StoreKit; the RevenueCat app user id is the Firebase uid, so the purchase webhook knows whose ledger
// to credit, and the app never credits anything itself).
//
// Not connected yet in this app: react-native-purchases and the public SDK keys (REVENUECAT_ANDROID_KEY /
// REVENUECAT_IOS_KEY, the same ones the Flutter build takes from its dart-defines) still have to be added. Until then
// nothing is on sale here: the screen shows the balance and says packs aren't available to buy yet, exactly as a
// Flutter build without the keys does.
import { UnavailablePackStore, type PackStore } from '@coquina/core';

export const packStore: PackStore = UnavailablePackStore;
