// The store the packs are bought through (Flutter services/billing/revenuecat_pack_store.dart): RevenueCat
// (react-native-purchases), which runs Google Play Billing on Android and StoreKit on iPhone. The RevenueCat app user
// id is the Firebase uid (identify), so the purchase webhook (functions/index.js revenueCatWebhook) knows whose ledger
// to credit. The app never credits anything itself.
//
// Keys: RevenueCat's PUBLIC SDK keys (not secrets) come from the build environment (REVENUECAT_ANDROID_KEY,
// REVENUECAT_IOS_KEY) through app.config.ts `extra`. Without the key for this phone nothing is on sale: the screen
// says packs aren't available yet, as a Flutter build without its dart-defines does.
import { ACTION_PACKS, PackWords, UnavailablePackStore, type ActionPack, type PackBuyResult, type PackOffer, type PackStore } from '@coquina/core';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import Purchases, { type PurchasesStoreProduct } from 'react-native-purchases';

class RevenueCatPackStore implements PackStore {
  readonly configured = true;
  private setup: Promise<void> | null = null;
  private uid: string | null = null;
  private products: PurchasesStoreProduct[] = [];

  constructor(private readonly apiKey: string) {}

  private ready(): Promise<void> {
    this.setup ??= (async () => {
      await Purchases.setLogLevel(Purchases.LOG_LEVEL.WARN);
      Purchases.configure({ apiKey: this.apiKey, appUserID: this.uid });
    })();
    return this.setup;
  }

  async identify(uid: string | null): Promise<void> {
    try {
      if (this.setup === null) {
        this.uid = uid;
        await this.ready();
        return;
      }
      await this.setup;
      if (uid === this.uid) return;
      this.uid = uid;
      if (uid !== null) await Purchases.logIn(uid);
      else if (!(await Purchases.isAnonymous())) await Purchases.logOut();
    } catch {
      // The next identify (or a purchase) tries again.
    }
  }

  async offers(): Promise<PackOffer[] | null> {
    try {
      await this.ready();
      const got = await Purchases.getProducts(
        ACTION_PACKS.map((p) => p.productId),
        Purchases.PRODUCT_CATEGORY.NON_SUBSCRIPTION,
      );
      this.products = got;
      const out: PackOffer[] = [];
      for (const p of ACTION_PACKS) for (const s of got) if (s.identifier === p.productId) out.push({ pack: p, priceText: s.priceString });
      return out.length === 0 ? null : out;
    } catch {
      return null;
    }
  }

  async buy(pack: ActionPack): Promise<PackBuyResult> {
    try {
      await this.ready();
      if (this.uid === null) return { kind: 'Failed', message: PackWords.signIn };
      let product = this.products.find((s) => s.identifier === pack.productId);
      if (product === undefined) {
        await this.offers();
        product = this.products.find((s) => s.identifier === pack.productId);
      }
      if (product === undefined) return { kind: 'Failed', message: PackWords.notAvailable };
      await Purchases.purchaseStoreProduct(product);
      return { kind: 'Bought', pack };
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      const codes = Purchases.PURCHASES_ERROR_CODE;
      if (code === codes.PURCHASE_CANCELLED_ERROR || (e as { userCancelled?: unknown }).userCancelled === true) return { kind: 'Cancelled' };
      if (code === codes.PAYMENT_PENDING_ERROR) return { kind: 'Pending' };
      if (code === codes.NETWORK_ERROR) return { kind: 'Failed', message: "Couldn't reach the store. Check your connection and try again. Nothing was charged." };
      if (code === codes.PURCHASE_NOT_ALLOWED_ERROR) return { kind: 'Failed', message: 'Purchases are turned off on this phone (Screen Time or parental controls).' };
      return { kind: 'Failed', message: PackWords.failed };
    }
  }
}

function keyForThisPhone(): string {
  const extra = (Constants.expoConfig?.extra ?? {}) as { revenueCatAndroidKey?: unknown; revenueCatIosKey?: unknown };
  const key = Platform.OS === 'android' ? extra.revenueCatAndroidKey : Platform.OS === 'ios' ? extra.revenueCatIosKey : '';
  return typeof key === 'string' ? key.trim() : '';
}

const key = keyForThisPhone();

/** The store for this phone, or the unavailable one when this build has no key for it. */
export const packStore: PackStore = key === '' ? UnavailablePackStore : new RevenueCatPackStore(key);
